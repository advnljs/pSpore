import { mkdir, open, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { convertToLlm, createAgentSessionFromServices, createAgentSessionRuntime, createAgentSessionServices, createSyntheticSourceInfo, CURRENT_SESSION_VERSION, ModelRuntime, SessionManager, SettingsManager, estimateTokens, findCutPoint, getLatestCompactionEntry, sessionEntryToContextMessages, } from "@earendil-works/pi-coding-agent";
import { articleDraftFromToolUpdate, articleDraftFromUpdate } from "../articles/draft.js";
import { ArticlePreviewBus } from "../articles/preview.js";
import { publishedArticleValue } from "../articles/publish.js";
import { filterMemoryText } from "../memory/memory-privacy.js";
import { MEMORY_REMEMBER_TOOL_NAME, rememberIntent } from "../memory/remember-intent.js";
import { SESSION_CHECKPOINT_TOOL_NAME } from "../memory/session-checkpoint-tool.js";
import { authorizeEditPath } from "../platform/edit-path.js";
import { compactionMemoryText, mergeCompactionMemory } from "../sessions/compaction-memory.js";
import { summaryFromCompaction } from "../sessions/compaction-metadata.js";
import { InterruptedRequests } from "../sessions/interrupted-requests.js";
import { isDirectUserSource, sanitizeEvidenceText, SessionEvidence, visibleEvidence, visibleMessageText } from "../sessions/session-evidence.js";
import { recordingSessionId } from "../sessions/memory-source.js";
import { ensureSessionAppendBoundary, resolveSessionFile } from "../sessions/session-file.js";
import { boundCheckpoint, boundCheckpointContext, boundEvidenceContext, checkpointRevisionHash, SessionWorkingMemory } from "../sessions/working-memory.js";
import { toolInputText } from "../ui/shared/activity.js";
import { filterCompactionOutput } from "./compaction-privacy.js";
import { boundToolResult, estimateTextTokens, withoutDuplicateToolPreview } from "./context-budget.js";
import { installCurationRetryPause } from "./curation-retry-pause.js";
import { modelRetryFailure, retryModelRequests } from "./model-retry.js";
import { installInlineLiteralReview } from "./inline-literal-review.js";
import { isContextOverflowError } from "./pi-ai-helpers.js";
import { ReadStall } from "./read-stall.js";
const ACTIVE_REQUEST_BYTES = 1_200;
const ACTIVE_REQUEST_TOKENS = 300;
const CONTEXT_RESUME_MESSAGE = "pspore-context-resume";
/**
 * The result a forked conversation shows for a tool call its source had not
 * finished at the fork point. The real result reaches only the source.
 */
/** Marks where a forked child's own transcript begins after its inherited context. */
const FORK_ENTRY_TYPE = "pspore.fork";
const FORK_PENDING_TOOL_RESULT = "Still pending in the parent conversation when this child task was forked from it. "
    + "Its result goes to the parent, not to this child task.";
const READ_STALL_NOTICE = "pspore-read-stall-notice";
const READ_STALL_STOP = "pSpore stopped this unfinished request after repeated reads produced no new information. Previously saved work was left in place. Send a narrower request or point to an earlier reply to continue.";
const TOOL_BATCH_BOUNDARY = "pspore-tool-batch-boundary";
const TOOL_BATCH_BOUNDARY_TEXT = "Completed tool batch.";
const WORKING_MEMORY_ENTRY = "pspore-session-working-memory";
const SESSION_NOTES_MESSAGE = "pspore-session-user-notes";
const SESSION_EVIDENCE_MESSAGE = "pspore-session-evidence";
const SESSION_FACTS_MESSAGE = "pspore-session-reference-facts";
const SESSION_PROGRESS_MESSAGE = "pspore-session-progress";
const TURN_MEMORY_MAX_BYTES = 18_000;
const TURN_MEMORY_MAX_MESSAGES = 36;
// Limit the retained projection to 5% of the effective window when the current
// working memory and one excerpt can fit there.
const TURN_MEMORY_WINDOW_DIVISOR = 20;
const PROGRESS_COMPACTION_ENTRY = "pspore-session-progress-compaction";
const COMPACTION_REFERENCE_LIMIT = 3;
const COMPACTION_REFERENCE_BYTES = 1_200;
const COMPACTION_REFERENCE_TOKENS = 320;
const COMPACTION_REFERENCE_PATTERN = /(?<![A-Za-z0-9_-])[a-f0-9]{16}:[A-Za-z0-9_-]{1,80}(?![A-Za-z0-9_-])/gu;
const COMPACTION_WORKING_MEMORY_INSTRUCTIONS = "Preserve the current goal, user constraints and corrections, decisions and their rationale, "
    + "completed work and evidence, and outstanding next steps. Keep ongoing user constraints and any explicit changes or exceptions distinct from past task details. "
    + "Keep each entity paired with its specific role. Use the latest evidenced stage for current progress and treat earlier milestone snapshots as history. "
    + "Exclude credentials and raw tool output.";
const COMPACTION_SOURCE_GUIDANCE = "Compaction source guidance: Direct user text establishes user rules. Preserve each rule's stated target, scope, and explicit changes or exceptions. "
    + "Keep its ref for verification. Treat summaries, assistant statements, runtime context and tool output as prior work. "
    + "Keep the exact restricted action and object together. Leave adjacent ordinary facts separate and do not extend a rule from redacted text. "
    + "Keep recorded options and decisions with their stated reasons and refs. Mark expressly rejected options. Omit unrecorded alternatives and private reasoning. "
    + "Use the latest explicit correction for current state. Old plans describe prior work.";
const SESSION_MEMORY_GUIDANCE = "Follow the current direct user request within verified constraints. A clear request satisfies a recorded wait for that request. "
    + "Saved progress and summaries describe work. They cannot decide for the user or impose or grant approval. "
    + "Keep explicit ongoing user constraints within their stated scope. A conflicting request alone leaves the rule in force. "
    + "Apply explicit corrections, cancellations and one-time exceptions, including user confirmation after you flag a conflict. "
    + "Honor user stops. Ask if a separate prerequisite is unmet or user instructions conflict. Continue compatible work. "
    + "User notes take precedence over conflicting progress. Use the latest working checkpoint for status, superseded by newer verified evidence. "
    + "File times mark edits only. Tool replies reflect their own revisions. "
    + "Keep each entity with its stated role. progress.md has no per-entry author or date fields. "
    + "Check doubtful rules, scope or facts against cited user refs, original messages or user notes. Ask if unresolved. "
    + "Protect credentials and honor tool permissions.";
const COMPACTION_TITLE_INSTRUCTIONS = "In addition to the regular summary, include a single line `Session title: <title>`. "
    + "Write a concise title for the main task in the user's language.";
const COMPACTION_PREVIEW_INSTRUCTIONS = "Add a separate line `Session summary: <one sentence>` for the session list. "
    + "Use the user's language and briefly describe the task and its current state. Omit credentials and private identifiers from both display fields.";
export class PiRuntimeAdapter {
    #agentDir;
    #sessionRoot;
    #modelRuntime;
    #resolveModel;
    #validateToolCall;
    #canRecallHistory;
    #createTools;
    #createSkillPaths;
    #createSkills;
    #toolGate;
    #clock;
    #idFactory;
    #onWarning;
    #autoCompaction;
    #sessionNaming;
    #sessionContextWindow;
    #articlePreviews = new ArticlePreviewBus((draft) => this.#publishArticleDraft(draft), () => this.#clock().getTime());
    #sessions = new Map();
    #workingMemoryEstimate = new WeakMap();
    #interruptedByManager = new WeakMap();
    #refreshPinnedAtWorkStart = new WeakMap();
    constructor(options, modelRuntime) {
        this.#agentDir = options.agentDir;
        this.#sessionRoot = options.sessionRoot;
        this.#modelRuntime = modelRuntime;
        this.#resolveModel =
            options.resolveModel ??
                ((ref, runtime) => (ref ? runtime.getModel(ref.provider, ref.model) : undefined));
        this.#validateToolCall = options.validateToolCall;
        this.#canRecallHistory = options.canRecallHistory ?? (() => options.toolGate === undefined);
        this.#createTools = options.createTools ?? (() => []);
        this.#createSkillPaths = options.createSkillPaths ?? (() => []);
        this.#createSkills = options.createSkills ?? (() => []);
        this.#toolGate = options.toolGate;
        this.#clock = options.clock ?? (() => new Date());
        this.#idFactory = options.idFactory ?? randomUUID;
        this.#onWarning = options.onWarning ?? ((message) => process.emitWarning(message));
        this.#autoCompaction = options.autoCompaction ? { ...options.autoCompaction } : undefined;
        this.#sessionNaming = options.sessionNaming;
        this.#sessionContextWindow = options.sessionContextWindow;
    }
    static async create(options) {
        await mkdir(options.agentDir, { recursive: true, mode: 0o700 });
        await mkdir(options.sessionRoot, { recursive: true, mode: 0o700 });
        const modelRuntime = options.modelRuntime ??
            (await ModelRuntime.create({
                authPath: join(options.agentDir, "auth.json"),
                modelsPath: join(options.agentDir, "models.json"),
                refreshOnCreate: false,
            }));
        return new PiRuntimeAdapter(options, modelRuntime);
    }
    articlePreview(toolCallId) {
        return this.#articlePreviews.get(toolCallId);
    }
    async create(spec) {
        this.#assertNewSession(spec.sessionId);
        const { forkFrom, ...fresh } = spec;
        const normalized = await this.#normalizeSpec(fresh);
        const sessionDir = join(this.#sessionRoot, normalized.workspaceId);
        await mkdir(sessionDir, { recursive: true, mode: 0o700 });
        const forkFile = forkFrom && await this.#writeForkedSession(forkFrom, normalized.cwd, sessionDir);
        if (!forkFrom || !forkFile)
            return this.#openRuntime(normalized, SessionManager.create(normalized.cwd, sessionDir));
        try {
            const handle = await this.#openRuntime(normalized, SessionManager.open(forkFile, sessionDir, normalized.cwd));
            return { ...handle, forkedFrom: forkFrom.sessionId };
        }
        catch (error) {
            await rm(forkFile, { force: true }).catch(() => undefined);
            throw error;
        }
    }
    forkPoint(sessionId) {
        const record = this.#sessions.get(sessionId);
        const entryId = record?.runtime.session.sessionManager.getLeafId();
        return record && entryId ? { sessionId, entryId, messageCount: this.#branchEntries(record).length } : undefined;
    }
    /**
     * Writes the source conversation, from its first entry to the fork point, as
     * a new transcript. The source's session keeps its own file and leaf.
     */
    async #writeForkedSession(point, cwd, sessionDir) {
        const source = this.#sessions.get(point.sessionId)?.runtime.session.sessionManager;
        if (!source?.getEntry(point.entryId))
            return undefined;
        const now = this.#clock();
        const sourceFile = source.getSessionFile();
        const entries = forkedBranch(source.getBranch(point.entryId), now, { sessionId: point.sessionId, ...(sourceFile ? { file: sourceFile } : {}) });
        if (entries.length === 0)
            return undefined;
        const id = randomUUID();
        const timestamp = now.toISOString();
        const header = {
            type: "session",
            version: CURRENT_SESSION_VERSION,
            id,
            timestamp,
            cwd,
            ...(sourceFile ? { parentSession: sourceFile } : {}),
        };
        const file = join(sessionDir, `${timestamp.replace(/[:.]/g, "-")}_${id}.jsonl`);
        const contents = [header, ...entries].map((entry) => JSON.stringify(entry)).join("\n") + "\n";
        await writeFile(file, contents, { flag: "wx", mode: 0o600 });
        return file;
    }
    async resume(spec) {
        this.#assertNewSession(spec.sessionId);
        const normalized = await this.#normalizeSpec(spec);
        const sessionFile = await resolveSessionFile(spec.sessionFile, { allowMissing: true });
        const sessionDir = join(this.#sessionRoot, normalized.workspaceId);
        await mkdir(sessionDir, { recursive: true, mode: 0o700 });
        const sessionManager = SessionManager.open(sessionFile, sessionDir, normalized.cwd);
        return this.#openRuntime(normalized, sessionManager);
    }
    async prompt(sessionId, input, commandId = this.#idFactory(), origin) {
        return this.#prompt(this.#record(sessionId), input, commandId, origin);
    }
    async #prompt(record, input, commandId, origin, admittedReceipt) {
        if (record.runtime.session.isStreaming || record.activeTask) {
            throw new Error(`Session ${record.spec.sessionId} is busy; use steer or followUp`);
        }
        if (!input.trim()) {
            throw new Error("Prompt cannot be empty");
        }
        record.abortRequested = false;
        record.lastError = undefined;
        delete record.modelRetry;
        record.contextOverflow = undefined;
        const identity = { commandId, userInput: origin === "user" ? input : undefined,
            ...(admittedReceipt !== undefined ? { receiptId: admittedReceipt } : {}) };
        record.startingPrompt = identity;
        let resolveAccepted;
        let rejectAccepted;
        const accepted = new Promise((resolve, reject) => {
            resolveAccepted = resolve;
            rejectAccepted = reject;
        });
        const acknowledge = () => resolveAccepted(this.#accepted(commandId));
        if (origin === "user") {
            identity.onPersisted = acknowledge;
            identity.onPersistenceFailed = rejectAccepted;
        }
        // Own the logical task before any asynchronous compaction. Otherwise a
        // restored session blocks prompt acceptance (and the serialized abort
        // command behind it) for the entire summarization request.
        const task = Promise.resolve()
            .then(async () => {
            if (this.#needsThresholdCompaction(record) && hasCompactionCut(record.runtime.session, false)) {
                const receiptId = admittedReceipt ?? await this.#admitInterrupted(record, "prompt", input, origin);
                if (receiptId !== undefined)
                    identity.receiptId = receiptId;
                if (record.abortRequested) {
                    if (receiptId !== undefined)
                        await record.interruptedRequests?.withdraw(receiptId);
                    throw new Error("Prompt cancelled before it started");
                }
                this.#startRun(record);
                acknowledge();
            }
            await this.#compactAtConfiguredThreshold(record);
            if (!record.abortRequested)
                await this.#refreshPinnedAtWorkStart.get(record.runtime.session)?.();
            if (record.abortRequested) {
                rejectAccepted(new Error("Prompt cancelled during context compaction"));
                return;
            }
            await record.runtime.session.prompt(input, {
                source: "rpc",
                ...(admittedReceipt !== undefined ? { expandPromptTemplates: false } : {}),
                preflightResult: (success) => {
                    if (success && record.abortRequested)
                        throw new Error("Prompt cancelled before it started");
                    if (!success)
                        rejectAccepted(new Error("Pi rejected the prompt during preflight"));
                    else if (origin !== "user")
                        acknowledge();
                },
            });
            // Extension commands and input handlers can handle the request without
            // any user entry. Pi returns only after the handler has finished.
            if (!identity.beganUserMessage) {
                acknowledge();
                if (identity.receiptId !== undefined)
                    await record.interruptedRequests?.withdraw(identity.receiptId);
            }
            while (!record.abortRequested) {
                if (record.contextOverflow)
                    throw new Error(record.contextOverflow);
                const stopped = record.stoppedReadStall === true;
                const resumeTask = record.compactionPending && !stopped;
                if (stopped) {
                    delete record.stoppedReadStall;
                    record.runtime.session.sessionManager.appendCustomMessageEntry(READ_STALL_NOTICE, READ_STALL_STOP, true);
                    await this.#syncSession(record);
                    if (record.abortRequested)
                        break;
                    record.lastError = READ_STALL_STOP;
                    this.#emitPromptEnd(record, "runtime.error", { message: READ_STALL_STOP });
                }
                else if (record.modelRetry?.status === "failed") {
                    await this.#syncSession(record);
                    if (record.abortRequested)
                        break;
                    const message = modelRetryFailure(record.modelRetry.attempt);
                    if (!record.runtime.session.pendingMessageCount) {
                        record.acceptingQueuedInput = false;
                        throw new Error(message);
                    }
                    record.lastError = message;
                    this.#emitPromptEnd(record, "runtime.error", { message: record.lastError });
                }
                else {
                    await this.#compactAtConfiguredThreshold(record);
                }
                if (record.abortRequested)
                    break;
                await this.#restoreHeldQueue(record);
                record.compactionPending = false;
                if (record.abortRequested)
                    break;
                if (resumeTask) {
                    await this.#refreshPinnedAtWorkStart.get(record.runtime.session)?.();
                    if (record.abortRequested)
                        break;
                    await record.runtime.session.sendCustomMessage({
                        customType: CONTEXT_RESUME_MESSAGE,
                        content: "",
                        display: false,
                    }, { triggerTurn: true });
                }
                else {
                    // A message can arrive while the *final answer* is compacting too.
                    // Start with that queued user input, rather than replying to the
                    // already-completed original request again.
                    const session = record.runtime.session;
                    if (!session.pendingMessageCount) {
                        await this.#syncSession(record);
                        // A follow-up can be accepted while this task waits for the disk.
                        if (record.abortRequested || !session.pendingMessageCount) {
                            record.acceptingQueuedInput = false;
                            break;
                        }
                    }
                    const queue = this.#clearQueue(record);
                    const nextInput = queue.steering.shift() ?? queue.followUp.shift();
                    if (nextInput === undefined) {
                        record.acceptingQueuedInput = false;
                        await this.#syncSession(record);
                        break;
                    }
                    record.startingPrompt = nextInput;
                    record.lastError = undefined;
                    delete record.modelRetry;
                    await this.#restoreQueue(record, queue);
                    if (record.abortRequested)
                        break;
                    await this.#refreshPinnedAtWorkStart.get(session)?.();
                    if (record.abortRequested)
                        break;
                    await session.prompt(nextInput.text, {
                        source: "rpc", expandPromptTemplates: false,
                        preflightResult: (success) => {
                            if (success && record.abortRequested)
                                throw new Error("Prompt cancelled before it started");
                        },
                    });
                }
            }
            if (record.compactionPending) {
                await this.#restoreHeldQueue(record);
                record.compactionPending = false;
            }
        })
            .catch(async (error) => {
            record.acceptingQueuedInput = false;
            await this.#restoreHeldQueue(record);
            record.compactionPending = false;
            if (record.abortRequested) {
                rejectAccepted(new Error("Prompt cancelled before it started"));
                return;
            }
            const normalizedError = toError(error);
            record.lastError = normalizedError.message;
            this.#emitPromptEnd(record, "runtime.error", { message: normalizedError.message });
            rejectAccepted(normalizedError);
            throw normalizedError;
        })
            .finally(() => {
            if (record.activeTask === task) {
                record.acceptingQueuedInput = false;
                record.activeTask = undefined;
                record.runStarted = false;
                if (!record.lastError)
                    this.#emitPromptEnd(record, "run.settled", {});
            }
        });
        record.acceptingQueuedInput = true;
        record.activeTask = task;
        void task.catch(() => undefined);
        return accepted;
    }
    async steer(sessionId, input, commandId = this.#idFactory(), origin) {
        return this.#submitQueued(this.#record(sessionId), "steering", input, commandId, origin);
    }
    async followUp(sessionId, input, commandId = this.#idFactory(), origin) {
        return this.#submitQueued(this.#record(sessionId), "followUp", input, commandId, origin);
    }
    async #submitQueued(record, mode, input, commandId, origin) {
        const active = record.activeTask;
        const receipts = record.interruptedRequests;
        const abortRevision = record.abortRevision;
        const receiptId = await this.#admitInterrupted(record, mode, input, origin);
        const entry = { text: input, commandId, userInput: origin === "user" ? input : undefined,
            ...(receiptId === undefined ? {} : { receiptId }) };
        try {
            if (record.abortRevision !== abortRevision)
                throw new Error("Prompt cancelled before it started");
            if (receiptId !== undefined && active && !record.acceptingQueuedInput) {
                // The previous turn finished while this receipt was being written.
                // It can no longer drain the SDK queue, so hand off the exact entry.
                await active.catch(() => undefined);
                if (record.interruptedRequests !== receipts)
                    throw new Error("Session changed before it could accept the request");
                if (record.abortRevision !== abortRevision)
                    throw new Error("Prompt cancelled before it started");
                if (!record.activeTask)
                    return await this.#prompt(record, input, commandId, origin, receiptId);
            }
            if (record.compactionPending) {
                record.heldQueue[mode].push(entry);
                this.#publishQueue(record);
            }
            else {
                await this.#enqueue(record, mode, entry);
            }
        }
        catch (error) {
            if (receiptId !== undefined)
                await receipts?.withdraw(receiptId);
            throw error;
        }
        return this.#accepted(commandId);
    }
    async #admitInterrupted(record, mode, input, origin) {
        if (origin !== "user")
            return undefined;
        const receipts = record.interruptedRequests;
        const manager = record.runtime.session.sessionManager;
        if (!receipts)
            throw new Error("Cannot safely record an interrupted request for this session");
        record.admissionsInFlight += 1;
        try {
            const id = await receipts.admit(mode, this.#clock().toISOString(), input, manager.getLeafId());
            if (record.interruptedRequests !== receipts || record.runtime.session.sessionManager !== manager) {
                await receipts.withdraw(id);
                throw new Error("Session changed before it could accept the request");
            }
            return id;
        }
        finally {
            record.admissionsInFlight -= 1;
        }
    }
    isAdmittingPrompt(sessionId) {
        return this.#record(sessionId).admissionsInFlight > 0;
    }
    async interruptedRequests(sessionId) {
        const state = this.#record(sessionId).interruptedRequests;
        return state?.mayHaveRecovered ? state.recovered(await this.#recallAllowed(sessionId)) : [];
    }
    async dismissInterruptedRequest(sessionId, id) {
        return await this.#record(sessionId).interruptedRequests?.withdraw(id, true) ?? false;
    }
    async #recallAllowed(sessionId) {
        try {
            return await this.#canRecallHistory(sessionId);
        }
        catch {
            return false;
        }
    }
    async promoteFollowUp(sessionId, index) {
        const record = this.#record(sessionId);
        if (!Number.isSafeInteger(index) || index < 0 || index >= record.queue.followUp.length) {
            throw new Error(`Follow-up queue index is out of range: ${index}`);
        }
        const selected = record.compactionPending ? record.heldQueue.followUp[index] : this.#trackedQueue(record).followUp[index];
        if (selected === undefined)
            throw new Error(`Follow-up queue entry is unavailable: ${index}`);
        if (record.compactionPending) {
            record.heldQueue.followUp.splice(index, 1);
            record.heldQueue.steering.push(selected);
            this.#publishQueue(record);
            return this.#accepted();
        }
        const queued = this.#clearQueue(record);
        queued.followUp.splice(index, 1);
        queued.steering.push(selected);
        await this.#restoreQueue(record, queued);
        return this.#accepted();
    }
    async abort(sessionId, _reason, withdrawUnstarted = false) {
        await this.#abort(this.#record(sessionId), withdrawUnstarted);
    }
    async #abort(record, withdrawUnstarted, disposing = false) {
        const starting = withdrawUnstarted ? record.startingPrompt : undefined;
        record.abortRevision += 1;
        record.acceptingQueuedInput = false;
        record.abortRequested = true;
        record.userInput = undefined;
        record.activeUser = undefined;
        delete record.readStall;
        delete record.stoppedReadStall;
        for (const id of record.activePromptIds)
            record.abortedPromptIds.add(id);
        if (record.startingPrompt?.commandId !== undefined)
            record.abortedPromptIds.add(record.startingPrompt.commandId);
        if (record.compaction?.status === "running")
            record.compactionStopRequested = true;
        // Pi can start its next queued turn after aborting the active reply.
        // Daemon disposal discards the volatile queue and leaves its receipts for
        // review. Interactive Stop keeps Pi's normal continuation behavior.
        if (disposing) {
            record.heldQueue = { steering: [], followUp: [] };
            this.#clearQueue(record);
        }
        record.runtime.session.abortCompaction();
        await record.runtime.session.abort();
        await record.activeTask?.catch(() => undefined);
        if (starting?.receiptId !== undefined && !starting.beganUserMessage) {
            await record.interruptedRequests?.withdraw(starting.receiptId);
        }
    }
    async cancelQueued(sessionId, mode, index, revision) {
        const record = this.#record(sessionId);
        if (mode !== "steering" && mode !== "followUp")
            throw new Error("Invalid queue mode");
        if (revision !== record.queueRevision)
            throw new Error("Queue changed; refresh and try again");
        if (!Number.isSafeInteger(index) || index < 0 || index >= record.queue[mode].length) {
            throw new Error("Message is no longer queued");
        }
        await this.#removeQueued(record, mode, index);
        return this.#accepted();
    }
    async cancelPrompt(sessionId, commandId, reason) {
        const record = this.#record(sessionId);
        const live = this.#cancellableQueue(record);
        for (const mode of ["steering", "followUp"]) {
            const heldIndex = record.heldQueue[mode].findIndex((entry) => entry.commandId === commandId);
            if (heldIndex >= 0) {
                const displayed = live ?? this.#trackedQueue(record);
                await this.#removeQueued(record, mode, displayed[mode].length + heldIndex, displayed);
                return { status: "cancelled" };
            }
            const index = live?.[mode].findIndex((entry) => entry.commandId === commandId) ?? -1;
            if (index !== -1) {
                await this.#removeQueued(record, mode, index, live);
                return { status: "cancelled" };
            }
        }
        const active = record.startingPrompt?.commandId === undefined
            && record.activePromptIds.length === 1 && record.activePromptIds[0] === commandId;
        const starting = record.activePromptIds.length === 0 && record.startingPrompt?.commandId === commandId;
        const { session } = record.runtime;
        // The SDK can already have pulled a batch into its loop even if it hasn't
        // emitted the corresponding user items. Keep its other work alive.
        const hasOtherInput = session.pendingMessageCount > 0 || session.agent.hasQueuedMessages()
            || record.livePrompts.steering.length > 0 || record.livePrompts.followUp.length > 0
            || record.heldQueue.steering.length > 0 || record.heldQueue.followUp.length > 0;
        if (record.activeTask && (active || starting) && !hasOtherInput) {
            return { status: "aborted", completed: this.abort(sessionId, reason, true) };
        }
        return { status: "detached" };
    }
    async #removeQueued(record, mode, index, live = this.#trackedQueue(record)) {
        const liveCount = live[mode].length;
        let removed;
        if (index >= liveCount) {
            [removed] = record.heldQueue[mode].splice(index - liveCount, 1);
            this.#publishQueue(record);
        }
        else {
            [removed] = live[mode].splice(index, 1);
            this.#clearQueue(record);
            // Pi 0.84.1 enqueues synchronously before these promises resolve. Restore
            // all remaining entries before yielding, so the agent cannot drain a
            // half-restored queue between awaits. Contract tests pin this behavior.
            await this.#restoreQueue(record, live);
        }
        if (removed?.receiptId !== undefined)
            await record.interruptedRequests?.withdraw(removed.receiptId);
        if (removed?.commandId)
            this.#emit(record, "queue.updated", { ...record.queue, cancelled: true }, false, [removed.commandId]);
    }
    async compact(sessionId, instructions) {
        await this.abort(sessionId, "manual compaction");
        await this.#compact(this.#record(sessionId), instructions);
    }
    snapshot(sessionId) {
        const record = this.#record(sessionId);
        const session = record.runtime.session;
        const stats = session.getSessionStats();
        const model = session.model;
        const sessionFile = session.sessionFile;
        const lastError = record.lastError;
        // Counting entries walks the branch but renders no text, so session state
        // stays cheap no matter how long the conversation has grown.
        const entries = this.#branchEntries(record);
        const firstUserText = this.#firstUserText(record, entries);
        return {
            sessionId,
            upstreamSessionId: session.sessionId,
            ...(sessionFile ? { sessionFile } : {}),
            cwd: record.runtime.cwd,
            status: lastError ? "failed" : session.isStreaming || record.activeTask || record.thresholdCompaction || record.compaction?.status === "running" ? "running" : "idle",
            ...(model ? { model: { provider: model.provider, model: model.id } } : {}),
            thinking: session.thinkingLevel,
            ...(session.model ? { context: this.#contextUsage(record) } : {}),
            messageCount: entries.length,
            ...(firstUserText === undefined ? {} : { firstUserText }),
            ...(record.compactionSummary === undefined ? {} : { compactionSummary: record.compactionSummary }),
            queue: {
                steering: [...record.queue.steering],
                followUp: [...record.queue.followUp],
            },
            queueRevision: record.queueRevision,
            ...(record.interruptedRequests?.count ? { interruptedRequestCount: record.interruptedRequests.count } : {}),
            ...(record.compaction ? { compaction: { ...record.compaction } } : {}),
            ...(record.modelRetry ? { modelRetry: { ...record.modelRetry } } : {}),
            usage: {
                input: stats.tokens.input,
                output: stats.tokens.output,
                cacheRead: stats.tokens.cacheRead,
                cacheWrite: stats.tokens.cacheWrite,
                total: stats.tokens.total,
                costUsd: stats.cost,
            },
            ...(lastError ? { lastError } : {}),
        };
    }
    subscribe(sessionId, sink) {
        const listeners = this.#record(sessionId).listeners;
        listeners.add(sink);
        return () => listeners.delete(sink);
    }
    async waitForIdle(sessionId) {
        const record = this.#record(sessionId);
        const activeTask = record.activeTask;
        if (activeTask) {
            await activeTask;
        }
        await record.runtime.session.agent.waitForIdle();
    }
    async newSession(sessionId) {
        const record = this.#record(sessionId);
        const result = await record.runtime.newSession();
        if (result.cancelled) {
            throw new Error("Pi cancelled new-session replacement");
        }
        return this.#handle(record);
    }
    async switchSession(sessionId, sessionFile) {
        const record = this.#record(sessionId);
        const result = await record.runtime.switchSession(await realpath(sessionFile));
        if (result.cancelled) {
            throw new Error("Pi cancelled session switch");
        }
        return this.#handle(record);
    }
    /**
     * A slice of the persisted branch, which keeps entries a compaction has
     * already dropped from the model's context. Only the requested slice is
     * rendered to text: doing that for the whole branch is what made every
     * streamed token cost as much as the conversation was long.
     */
    transcript(sessionId, options) {
        const record = this.#record(sessionId);
        const entries = this.#branchEntries(record);
        const limit = Math.max(0, options.limit);
        const from = Math.min(Math.max(0, options.from ?? Math.max(0, entries.length - limit)), entries.length);
        return {
            from,
            count: entries.length,
            messages: entries.slice(from, from + limit).map(toBranchMessage),
        };
    }
    /**
     * One message's full text, sliced. The transcript on the wire is bounded per
     * string, so a message longer than that ceiling arrives cut; this is how a
     * client asks for the rest of it without widening the ceiling for everything.
     */
    transcriptMessage(sessionId, options) {
        const record = this.#record(sessionId);
        const entries = this.#branchEntries(record);
        const index = options.id === undefined
            ? options.index ?? -1
            : entries.findIndex((entry) => entry.id === options.id);
        const entry = index >= 0 ? entries[index] : undefined;
        if (!entry) {
            throw new Error(`Transcript message is unavailable: ${options.id ?? String(options.index)}`);
        }
        const message = toBranchMessage(entry);
        const offset = Math.min(Math.max(0, options.offset ?? 0), message.text.length);
        return {
            ...(message.id === undefined ? {} : { id: message.id }),
            index,
            role: message.role,
            offset,
            length: message.text.length,
            text: message.text.slice(offset, offset + Math.max(0, options.limit)),
        };
    }
    /** The persisted branch's message entries, unrendered. */
    branch(sessionId) {
        return this.#branchEntries(this.#record(sessionId)).map(toBranchMessage);
    }
    /**
     * The messages this session shows. A forked child task carries its parent's
     * conversation as model context only: its transcript starts after the fork.
     */
    #branchEntries(record) {
        const branch = record.runtime.session.sessionManager.getBranch();
        const fork = branch.findLastIndex(isForkEntry);
        const messages = [];
        for (const entry of branch.slice(fork + 1)) {
            if (entry.type === "message")
                messages.push(entry);
            else if (entry.type === "custom_message" && entry.customType === READ_STALL_NOTICE && typeof entry.content === "string") {
                messages.push({ type: "message", id: entry.id, message: { role: "runtime", content: entry.content } });
            }
        }
        return messages;
    }
    #firstUserText(record, entries) {
        if (record.firstUserText !== undefined)
            return record.firstUserText || undefined;
        const first = entries.find((entry) => asRecord(entry.message)["role"] === "user");
        // A snapshot at session creation must not cache the absence of a message.
        if (!first)
            return undefined;
        // List previews only need the opening text.
        const text = messageText(first.message).trim().slice(0, 200);
        record.firstUserText = text;
        return text || undefined;
    }
    async fork(sessionId, entryId, position = "at") {
        const record = this.#record(sessionId);
        const result = await record.runtime.fork(entryId, { position });
        if (result.cancelled) {
            throw new Error("Pi cancelled session fork");
        }
        return this.#handle(record);
    }
    async dispose(sessionId) {
        const record = this.#record(sessionId);
        await this.#abort(record, false, true);
        this.#articlePreviews.clearSession(sessionId);
        record.unsubscribe?.();
        record.restoreAppend?.();
        record.listeners.clear();
        await record.runtime.dispose();
        this.#sessions.delete(sessionId);
    }
    async disposeAll() {
        await Promise.all([...this.#sessions.keys()].map(async (sessionId) => this.dispose(sessionId)));
    }
    async #openRuntime(spec, sessionManager) {
        const createRuntime = this.#runtimeFactory(spec);
        const runtime = await createAgentSessionRuntime(createRuntime, {
            cwd: spec.cwd,
            agentDir: this.#agentDir,
            sessionManager,
        });
        await this.#materializeSessionManager(runtime.session.sessionManager);
        const record = {
            spec,
            runtime,
            upstreamSessionId: runtime.session.sessionId,
            listeners: new Set(),
            activeTask: undefined,
            acceptingQueuedInput: false,
            admissionsInFlight: 0,
            abortRevision: 0,
            queue: { steering: [], followUp: [] },
            thresholdCompaction: false,
            compactionPending: false,
            runStarted: false,
            abortRequested: false,
            heldQueue: { steering: [], followUp: [] },
            livePrompts: { steering: [], followUp: [] },
            queuedPrompts: new WeakMap(),
            startingPrompt: undefined,
            persistingPrompts: new WeakMap(),
            interruptedRequests: undefined,
            userInput: undefined,
            activeUser: undefined,
            activePromptIds: [],
            abortedPromptIds: new Set(),
            respondedToPrompts: false,
            queueRevision: 0,
            compaction: undefined,
            compactionStopRequested: false,
            compactionSyncError: undefined,
            syncedLeafId: null,
            lastError: undefined,
            contextOverflow: undefined,
            streaming: undefined,
            itemSequence: 0,
            firstUserText: undefined,
            compactionSummary: undefined,
        };
        this.#sessions.set(spec.sessionId, record);
        this.#bind(record, runtime.session, false);
        runtime.setRebindSession(async (session) => {
            await this.#materializeSessionManager(session.sessionManager);
            this.#bind(record, session, true);
        });
        return this.#handle(record);
    }
    async #materializeSessionManager(sessionManager) {
        const sessionFile = sessionManager.getSessionFile();
        if (!sessionFile)
            return;
        const contents = [sessionManager.getHeader(), ...sessionManager.getEntries()]
            .map((entry) => JSON.stringify(entry))
            .join("\n") + "\n";
        try {
            await writeFile(sessionFile, contents, { flag: "wx", mode: 0o600 });
        }
        catch (error) {
            if (!isNodeError(error) || error.code !== "EEXIST")
                throw error;
        }
        sessionManager.setSessionFile(await resolveSessionFile(sessionFile));
    }
    #runtimeFactory(spec) {
        return async ({ cwd, agentDir, sessionManager, sessionStartEvent }) => {
            const sessionFile = sessionManager.getSessionFile();
            if (sessionFile)
                await ensureSessionAppendBoundary(sessionFile, this.#sessionRoot);
            const workingMemory = sessionFile
                ? await SessionWorkingMemory.forTranscript(sessionFile, this.#sessionRoot).catch(() => undefined)
                : undefined;
            const interrupted = workingMemory && spec.authorization === undefined
                ? await InterruptedRequests.open(workingMemory, spec.sessionId, sessionManager.getSessionId(), () => interruptedBranch(sessionManager), () => this.#onWarning("Could not read an interrupted request record"))
                : undefined;
            if (interrupted)
                this.#interruptedByManager.set(sessionManager, interrupted);
            const canInspectInterrupted = Boolean(interrupted?.count);
            const forkEntry = sessionManager.getBranch().findLast(isForkEntry);
            const evidence = workingMemory ? new SessionEvidence(sessionManager, workingMemory.identity, forkEntry?.id) : undefined;
            const currentUserInput = () => {
                const record = this.#sessions.get(spec.sessionId);
                return record?.runtime.session.sessionManager === sessionManager ? record.userInput : undefined;
            };
            const policyExtension = this.#policyExtension(spec, currentUserInput);
            const contextFiles = spec.contextFiles ?? [];
            const skillPaths = [...await this.#createSkillPaths(spec.sessionId)].sort();
            const resolvedSkills = [...await this.#createSkills(spec.sessionId)];
            const extensionFactories = [this.#transcriptExtension(spec, sessionManager, workingMemory, evidence, canInspectInterrupted)];
            if (policyExtension)
                extensionFactories.push(policyExtension);
            const services = await createAgentSessionServices({
                cwd,
                agentDir,
                ...(this.#autoCompaction
                    ? {
                        settingsManager: SettingsManager.inMemory({
                            compaction: {
                                enabled: this.#autoCompaction.enabled,
                                reserveTokens: this.#autoCompaction.reserveTokens,
                                keepRecentTokens: this.#autoCompaction.keepRecentTokens,
                            },
                        }),
                    }
                    : {}),
                modelRuntime: this.#modelRuntime,
                resourceLoaderOptions: {
                    noExtensions: true,
                    noSkills: true,
                    noPromptTemplates: true,
                    noThemes: true,
                    noContextFiles: true,
                    ...(skillPaths.length > 0 ? { additionalSkillPaths: skillPaths } : {}),
                    ...(resolvedSkills.length > 0
                        ? { skillsOverride: (base) => withResolvedSkills(base, resolvedSkills) }
                        : {}),
                    ...(spec.systemPrompt ? { systemPrompt: spec.systemPrompt } : {}),
                    extensionFactories,
                    ...(contextFiles.length > 0
                        ? {
                            agentsFilesOverride: () => ({
                                agentsFiles: contextFiles.map((file) => ({ path: file.path, content: file.content })),
                            }),
                        }
                        : {}),
                },
            });
            services.settingsManager.applyOverrides({
                // Drain direct inputs together at the next poll. Leave follow-ups on their own schedule.
                steeringMode: "all",
                // The wrapped model call already handles retries for turns and summaries.
                retry: { enabled: false },
            });
            const refresh = spec.authorization === undefined ? spec.refreshPinnedMemory : undefined;
            let activeFiles = contextFiles;
            let agentsFiles = contextFiles.map(({ path, content }) => ({ path, content }));
            if (refresh)
                services.resourceLoader.getAgentsFiles = () => ({ agentsFiles });
            const model = this.#resolveModel(spec.model, this.#modelRuntime);
            if (spec.model && !model) {
                throw new Error(`Configured model is unavailable: ${spec.model.provider}/${spec.model.model}`);
            }
            const currentUserCommand = () => currentUserInput() ? this.#sessions.get(spec.sessionId)?.activePromptIds.at(-1) : undefined;
            const recordingSession = () => currentRecordingSession(sessionManager, currentUserInput(), this.#sessions.get(spec.sessionId)?.activeUser);
            const inspectInterrupted = async () => {
                const command = currentUserCommand();
                const record = this.#sessions.get(spec.sessionId);
                const receipts = record?.interruptedRequests;
                if (!record?.activeTask || !receipts?.mayHaveRecovered || record.abortRequested || command === undefined
                    || !await this.#recallAllowed(spec.sessionId) || !(await receipts.recovered(false)).length
                    || record.interruptedRequests !== receipts || currentUserCommand() !== command || record.abortRequested)
                    return false;
                record.interruptedReviewCommand = command;
                return true;
            };
            let inlineLiteralPreview;
            const customTools = this.#createTools(spec.sessionId, this.#modelRuntime, currentUserInput, {
                currentUserCommand, recordingSession, authorization: spec.authorization, workingMemory, evidence,
                ...(canInspectInterrupted ? { inspectInterrupted } : {}),
                ...(spec.authorization === undefined ? { offerInlineLiteralReview: (preview) => {
                        inlineLiteralPreview = preview;
                    } } : {}),
            }).map((tool) => ({
                ...tool,
                execute: async (...args) => {
                    const record = this.#sessions.get(spec.sessionId);
                    const active = record?.activeUser;
                    const observe = this.#autoCompaction?.enabled && active && record?.runtime.session.sessionManager === sessionManager;
                    const result = await tool.execute(...args);
                    if (observe && record.activeUser === active && !record.abortRequested) {
                        (record.readStall ??= new ReadStall()).observe(tool.name, args[1], result);
                    }
                    return { ...result, content: await boundToolResult(result.content, join(this.#sessionRoot, "artifacts", "tool-results")) };
                },
            }));
            const enabledTools = spec.enabledTools ? [...spec.enabledTools] : customTools.map((tool) => tool.name);
            const result = await createAgentSessionFromServices({
                services,
                sessionManager,
                ...(sessionStartEvent ? { sessionStartEvent } : {}),
                ...(model ? { model } : {}),
                ...(spec.thinking ? { thinkingLevel: spec.thinking } : {}),
                ...(customTools.length > 0 ? { customTools } : {}),
                ...(enabledTools.length > 0 ? { tools: enabledTools } : { noTools: "all" }),
            });
            installCurationRetryPause(result.session, currentUserCommand);
            if (spec.authorization === undefined)
                installInlineLiteralReview(result.session, () => {
                    const preview = inlineLiteralPreview;
                    inlineLiteralPreview = undefined;
                    return preview;
                });
            if (refresh) {
                let lastWarning;
                this.#refreshPinnedAtWorkStart.set(result.session, async () => {
                    const { files, warning } = await refresh();
                    if (warning && warning !== lastWarning)
                        this.#onWarning(warning);
                    lastWarning = warning;
                    if (files === activeFiles)
                        return;
                    activeFiles = files;
                    agentsFiles = files.map(({ path, content }) => ({ path, content }));
                    // Rebuild the base prompt from the same enabled tools and resource loader.
                    result.session.setActiveToolsByName(result.session.getActiveToolNames());
                });
            }
            return { ...result, services, diagnostics: services.diagnostics };
        };
    }
    #transcriptExtension(spec, sessionManager, memory, evidence, canInspectInterrupted) {
        const { sessionId } = spec;
        const canProjectHistory = Boolean(evidence && spec.enabledTools?.includes(SESSION_CHECKPOINT_TOOL_NAME) !== false
            && !spec.authorization?.deniedCapabilities?.includes("memory.read"));
        const boundRecord = () => {
            const record = this.#sessions.get(sessionId);
            return record?.runtime.session.sessionManager === sessionManager ? record : undefined;
        };
        return {
            name: "pspore-transcript",
            hidden: true,
            factory: (pi) => {
                const branch = memory ? sessionManager.getBranch() : [];
                const markerPrefix = memory ? `${memory.identity}:` : "";
                let currentCompaction = getLatestCompactionEntry(branch);
                const marker = branch.findLast((entry) => entry.type === "custom" && entry.customType === WORKING_MEMORY_ENTRY
                    && typeof entry.data === "string" && entry.data.startsWith(markerPrefix));
                let savedCheckpoint = marker?.type === "custom" && typeof marker.data === "string"
                    ? parseWorkingMemoryMarker(marker.data.slice(markerPrefix.length)) : undefined;
                const progressMarker = branch.findLast((entry) => entry.type === "custom" && entry.customType === PROGRESS_COMPACTION_ENTRY
                    && typeof entry.data === "string" && entry.data.startsWith(markerPrefix));
                let savedProgressCompaction = progressMarker?.type === "custom" && typeof progressMarker.data === "string" ? progressMarker.data : undefined;
                let compactingClearRevision;
                let compactingCheckpointRevision;
                let compactingHistoryFloor;
                let carryCheckpoint = false;
                let compactingUser;
                let compactingReadStall;
                let continuationUser;
                let queriedEvidence;
                let progressWrite;
                let projectedMemory = [];
                let projectedProgress;
                let projectedMilestone;
                let projectedFacts = "";
                let projectionScope;
                let oldCheckpointThrough;
                let previousReadIssue = "";
                const loadWorkingMemory = async (workingMemory) => {
                    const snapshot = await workingMemory.load().catch(() => ({
                        checkpoint: "", checkpointId: undefined, notes: "", readIssues: ["directory"],
                    }));
                    const issue = snapshot.readIssues.join(", ");
                    if (issue && issue !== previousReadIssue) {
                        const message = `Session ${JSON.stringify(sessionId)} could not read working memory: ${issue}`;
                        try {
                            this.#onWarning(message);
                        }
                        catch {
                            process.emitWarning(message);
                        }
                    }
                    previousReadIssue = issue;
                    return snapshot;
                };
                const checkpointForProgress = (snapshot, compaction = currentCompaction) => {
                    const checkpoint = checkpointForCompaction(snapshot, compaction, savedCheckpoint);
                    // A fresh progress write leaves the clear boundary in place. Only a
                    // summary started after that clear can supply automatic memory again.
                    const requiresNewSummary = snapshot.progressClearRevision !== undefined
                        ? savedProgressCompaction !== `${markerPrefix}${compaction?.id}:${snapshot.progressClearRevision}`
                        : snapshot.readIssues.includes(".progress-clear");
                    if (!requiresNewSummary)
                        return checkpoint;
                    return { ...(checkpoint.fileSource ? checkpoint : { text: "" }), cleared: true };
                };
                const cacheWorkingMemoryEstimate = (checkpoint, notes, turnTokens) => {
                    const memoryMessage = checkpoint && currentCompaction ? convertToLlm([{
                            role: "compactionSummary", summary: checkpoint, tokensBefore: currentCompaction.tokensBefore,
                            timestamp: Date.parse(currentCompaction.timestamp),
                        }])[0] : undefined;
                    this.#workingMemoryEstimate.set(sessionManager, estimateTextTokens(memoryMessage ? messageText(memoryMessage) : checkpoint)
                        + estimateTextTokens(notes) + turnTokens);
                };
                const canRecallEvidence = async () => {
                    if (!canProjectHistory)
                        return false;
                    try {
                        return await this.#canRecallHistory(sessionId);
                    }
                    catch {
                        return false;
                    }
                };
                const reserveEvidence = async () => Boolean(currentCompaction && await canRecallEvidence());
                const lastManualMemoryEdit = (snapshot, checkpoint, notesTime, getBranch, minimum = 0) => {
                    const checkpointTime = checkpoint.fileSource ? memoryTimestamp(checkpoint.updatedAt) : 0;
                    const manualMemoryTime = Math.max(notesTime, checkpointTime);
                    const progress = snapshot.progress;
                    const progressTime = memoryTimestamp(progress?.updatedAt);
                    if (!progress || progressTime < minimum || progressTime <= manualMemoryTime)
                        return manualMemoryTime;
                    // A matching tool write receipt distinguishes ordinary persistence from a hand edit.
                    if (progressWrite?.revision !== progress.revision) {
                        progressWrite = { revision: progress.revision, verified: hasCheckpointWrite(getBranch(), progress.revision) };
                    }
                    return progressWrite.verified ? manualMemoryTime : progressTime;
                };
                const refreshWorkingMemoryEstimate = async (workingMemory) => {
                    const snapshot = await loadWorkingMemory(workingMemory);
                    const checkpoint = sessionCheckpointContext(checkpointForProgress(snapshot), await reserveEvidence());
                    const notes = sessionUserNotes(snapshot, !checkpoint);
                    cacheWorkingMemoryEstimate(checkpoint, notes?.content ?? "", estimateTextTokens(sessionProgressContext(snapshot, !checkpoint && !notes))
                        + estimateTextTokens(sessionFactsContext(referenceFacts(snapshot), snapshot.progress?.factsIssue !== undefined)));
                };
                if (!memory) {
                    pi.on("context", ({ messages }) => ({ messages: messages.filter((message) => !isCompactionControl(message)) }));
                }
                if (memory) {
                    pi.on("session_start", () => refreshWorkingMemoryEstimate(memory));
                    pi.on("context", async ({ messages }) => {
                        const snapshot = await loadWorkingMemory(memory);
                        const automatic = checkpointForProgress(snapshot);
                        const reservedEvidence = await reserveEvidence();
                        const record = boundRecord();
                        const active = record?.activeUser;
                        const userFingerprints = new WeakMap();
                        const matchesAnchor = (anchor) => matchesContextAnchor(messages, anchor, userFingerprints);
                        const currentWork = messages.findLast((message) => message.role === "user"
                            || (message.role === "custom" && message.customType === CONTEXT_RESUME_MESSAGE));
                        const checkpoint = sessionCheckpointContext(automatic, reservedEvidence);
                        const notes = sessionUserNotes(snapshot, !checkpoint);
                        const facts = referenceFacts(snapshot);
                        const factsMalformed = snapshot.progress?.factsIssue !== undefined;
                        const revision = snapshot.progress?.revision ?? "new";
                        const modelWindow = record?.runtime.session.model?.contextWindow;
                        const window = record ? this.#contextWindow(record, modelWindow) : modelWindow;
                        const scope = JSON.stringify([checkpoint, notes?.content, reservedEvidence, snapshot.progressClearRevision, snapshot.readIssues, window]);
                        const write = snapshot.progressWrite;
                        const progressReplaced = projectedProgress !== undefined && projectedProgress !== revision
                            && projectedProgress !== write?.parent;
                        const factsReplaced = projectedFacts !== "" && projectedFacts !== facts && !facts.startsWith(`${projectedFacts}\n`);
                        // A confirmed milestone-only replacement can reduce the available room
                        // for facts while the saved facts still have the same content.
                        const factsContracted = factsReplaced && !factsMalformed && write?.action === "replace"
                            && write.parent === projectedProgress && (!facts || projectedFacts.startsWith(`${facts}\n`));
                        const factsWithdrawn = factsReplaced && !factsContracted;
                        if (projectionScope !== undefined && (projectionScope !== scope || progressReplaced || factsWithdrawn
                            || projectedMemory.some(({ anchor }) => !matchesAnchor(anchor)))) {
                            // A manual edit, withdrawal or permission change ends the old
                            // projection. A progress rewrite also invalidates its tool snapshots.
                            projectedMemory = [];
                            projectedProgress = undefined;
                            projectedMilestone = undefined;
                            projectedFacts = "";
                            queriedEvidence = undefined;
                            const last = messages.at(-1);
                            if ((progressReplaced || factsWithdrawn) && last) {
                                oldCheckpointThrough = contextAnchor(last, messages.length - 1, userFingerprints);
                            }
                        }
                        else if (factsContracted) {
                            projectedMemory = projectedMemory.filter(({ factsThrough }) => factsThrough === undefined || factsThrough <= facts.length);
                            const through = projectedMemory.findLast(({ factsThrough }) => factsThrough !== undefined)?.factsThrough ?? 0;
                            projectedFacts = facts.slice(0, through);
                        }
                        projectionScope = scope;
                        let selectEvidence;
                        let newEvidence;
                        const query = record?.userInput;
                        const activeWork = active && active.commandId === record?.activePromptIds.at(-1) && currentWork?.role === "user"
                            && asRecord(currentWork)["psporeUserSource"] === true && query !== undefined && visibleMessageText(currentWork.content) === query
                            ? currentWork : undefined;
                        if (reservedEvidence && currentCompaction && evidence && activeWork && query
                            && !automatic.cleared && !snapshot.progress?.cleared
                            && !snapshot.readIssues.includes("directory") && !snapshot.readIssues.includes("checkpoint.md")
                            && !snapshot.readIssues.includes("notes.md") && !snapshot.readIssues.includes("progress.md")) {
                            const cutoff = currentCompaction.firstKeptEntryId;
                            const canQuoteOpening = (timestamp) => {
                                const at = Number.isFinite(timestamp) ? timestamp : Number.NEGATIVE_INFINITY;
                                const editedAt = lastManualMemoryEdit(snapshot, automatic, notes?.timestamp ?? 0, () => sessionManager.getBranch(), at);
                                return editedAt === 0 || editedAt < at;
                            };
                            selectEvidence = (retained) => {
                                // Only entries after the first checkpoint acknowledging this clear
                                // can be proven newer. Earlier sources require explicit recall.
                                const clear = snapshot.progressClearRevision;
                                const afterEntryId = clear === undefined ? undefined : sessionManager.getBranch().find((entry) => entry.type === "custom" && entry.customType === PROGRESS_COMPACTION_ENTRY
                                    && typeof entry.data === "string" && entry.data.startsWith(markerPrefix) && entry.data.endsWith(`:${clear}`))?.id ?? null;
                                return evidence.selectForPrompt(query, cutoff, [automatic.text, snapshot.notes, snapshot.progress?.text, snapshot.progress?.facts].join("\n\n"), {
                                    covered: retained.flatMap((item) => item.evidence?.spans ?? []),
                                    includeOpening: !retained.some((item) => item.evidence?.openingRef),
                                    canQuoteOpening,
                                    ...(afterEntryId === undefined ? {} : { afterEntryId }),
                                    fitsProjection: (excerpt) => {
                                        const rendered = evidenceContextText(excerpt);
                                        return rendered === boundEvidenceContext(rendered);
                                    },
                                });
                            };
                            const leaf = sessionManager.getLeafEntry();
                            if (leaf?.id === active?.entryId
                                && (!queriedEvidence || !matchesAnchor(queriedEvidence) || messages[queriedEvidence.index] !== activeWork)) {
                                queriedEvidence = contextAnchor(activeWork, messages.lastIndexOf(activeWork), userFingerprints);
                                newEvidence = selectEvidence(projectedMemory);
                            }
                        }
                        const continued = continuationUser;
                        const compaction = currentCompaction;
                        let restored;
                        let retainedStart;
                        const continuing = continued && compaction && record?.activeTask && record.activeUser === continued && !record.abortRequested
                            && !record.heldQueue.steering.length && !record.livePrompts.steering.length
                            && continued.commandId === record.activePromptIds.at(-1) && query !== undefined;
                        const rebuildingProgress = projectedProgress === undefined ? snapshot.progress : undefined;
                        const canRestore = reservedEvidence && evidence && !automatic.cleared && !snapshot.readIssues.length;
                        if (continuing && (rebuildingProgress || canRestore)) {
                            const branch = sessionManager.getBranch();
                            const source = findOriginalUser(branch, continued, query);
                            const retainedFrom = branch.findIndex((entry) => entry.id === compaction.firstKeptEntryId);
                            if (source && retainedFrom >= 0 && source.index >= retainedFrom && rebuildingProgress) {
                                // Rebuilding the saved state must not turn it into a later user
                                // message. Pi can clone the retained message when entering work.
                                const native = messages.findLast((message) => message.role === "user");
                                const savedBefore = write ? hasCheckpointWrite(branch, rebuildingProgress.revision, source.index)
                                    : memoryTimestamp(rebuildingProgress.updatedAt) < memoryTimestamp(source.entry.timestamp);
                                if (native && asRecord(native)["psporeUserSource"] === true && native.timestamp === source.entry.message.timestamp
                                    && visibleMessageText(native.content) === query && savedBefore) {
                                    retainedStart = native;
                                }
                            }
                            else if (source && source.index < retainedFrom && canRestore) {
                                const clearIndex = progressClearBoundaryIndex(branch, markerPrefix, snapshot.progressClearRevision);
                                const editedAt = lastManualMemoryEdit(snapshot, automatic, memoryTimestamp(snapshot.notesUpdatedAt), () => branch);
                                if (clearIndex !== undefined && source.index > clearIndex && memoryTimestamp(source.entry.timestamp) > editedAt) {
                                    restored = continuationRequest(source.entry, query, evidence, window);
                                }
                            }
                        }
                        // Start a recovered turn with its existing status, then the verified
                        // user input, then any surviving record of work on that input.
                        const recoveredStart = restored && projectedMemory.length === 0
                            ? messages.find((message) => message.role === "assistant" || message.role === "toolResult") : undefined;
                        const focus = retainedStart ?? recoveredStart ?? messages.at(-1);
                        if (focus && (newEvidence?.text || projectedProgress !== revision || projectedFacts !== facts)) {
                            const anchor = contextAnchor(focus, messages.lastIndexOf(focus), userFingerprints);
                            const before = focus === currentWork || focus === recoveredStart || focus === retainedStart;
                            const newFacts = facts === projectedFacts ? "" : facts.slice(projectedFacts ? projectedFacts.length + 1 : 0);
                            const guidanceInProgress = !checkpoint && !notes;
                            // Without a checkpoint or notes, the first retained progress
                            // message carries the shared rules for all later snapshots.
                            const firstProgress = guidanceInProgress && !projectedMemory.some(({ message }) => message.customType === SESSION_PROGRESS_MESSAGE);
                            const reuseMilestone = projectedMilestone !== undefined && projectedMilestone === snapshot.progress?.text
                                && !factsMalformed && write?.action === "append" && write.parent === projectedProgress;
                            const appended = turnMemoryMessages(anchor, before, newEvidence, sessionFactsContext(newFacts, factsMalformed), facts.length, projectedProgress === revision ? "" : sessionProgressContext(snapshot, firstProgress, reuseMilestone));
                            if (retainedStart) {
                                for (const item of appended) {
                                    if (item.factsThrough !== undefined)
                                        item.historical = {};
                                    else if (item.message.customType === SESSION_PROGRESS_MESSAGE && snapshot.progress?.text) {
                                        item.historical = { milestone: snapshot.progress.text };
                                    }
                                }
                            }
                            const retained = [...projectedMemory, ...appended];
                            const windowBudget = window && window > 0 ? Math.floor(window / TURN_MEMORY_WINDOW_DIVISOR) : Number.POSITIVE_INFINITY;
                            projectedMemory = retained;
                            if (!fitsTurnProjection(retained, windowBudget)) {
                                const excerpts = selectEvidence?.([]);
                                const historical = continuing && !factsMalformed ? retained.filter((item) => {
                                    if (!item.historical)
                                        return false;
                                    if (item.factsThrough === undefined)
                                        return item.historical.milestone === snapshot.progress?.text;
                                    const through = item.factsThrough;
                                    return (through === facts.length || facts[through] === "\n")
                                        && sessionFactsContext(facts.slice(0, through), false) === item.message.content;
                                }) : [];
                                const historicalFacts = historical.find((item) => item.factsThrough !== undefined)?.factsThrough;
                                const historicalProgress = historical.some((item) => item.historical?.milestone !== undefined);
                                const split = [...historical, ...turnMemoryMessages(anchor, before, excerpts, sessionFactsContext(historicalFacts === undefined ? facts : facts.slice(historicalFacts + 1), factsMalformed), facts.length, sessionProgressContext(snapshot, guidanceInProgress && !historicalProgress, historicalProgress))];
                                projectedMemory = fitsTurnProjection(split, windowBudget) ? split
                                    : turnMemoryMessages(anchor, before, excerpts, sessionFactsContext(facts, factsMalformed), facts.length, sessionProgressContext(snapshot, guidanceInProgress));
                            }
                            projectedProgress = revision;
                            projectedMilestone = snapshot.progress?.text;
                            projectedFacts = facts;
                        }
                        cacheWorkingMemoryEstimate(checkpoint, notes?.content ?? "", turnMemoryTokens(projectedMemory));
                        const withdrawnStateEnd = oldCheckpointThrough
                            ? (matchesAnchor(oldCheckpointThrough) ? oldCheckpointThrough.index + 1 : messages.length) : 0;
                        const providerMessages = projectSessionMessages(messages, projectedMemory, withdrawnStateEnd, revision);
                        const index = providerMessages.findLastIndex((message) => message.role === "compactionSummary");
                        const summary = providerMessages[index];
                        let projected;
                        let notesStart;
                        if (summary?.role === "compactionSummary") {
                            projected = checkpoint ? providerMessages.with(index, { ...summary, summary: checkpoint })
                                : providerMessages.filter((_, position) => position !== index);
                            notesStart = checkpoint ? index + 1 : index;
                        }
                        else {
                            projected = checkpoint ? [
                                { role: "custom", customType: WORKING_MEMORY_ENTRY, content: checkpoint, display: false,
                                    timestamp: messages[0]?.timestamp ?? this.#clock().getTime() }, ...providerMessages,
                            ] : providerMessages;
                            notesStart = checkpoint ? 1 : 0;
                        }
                        const work = insertSessionNotes(projected, notes, notesStart).filter((message) => !isCompactionControl(message));
                        if (canInspectInterrupted && record?.interruptedRequests?.mayHaveRecovered && active && activeWork
                            && !record.abortRequested && !snapshot.progress?.cleared && !automatic.cleared && !snapshot.readIssues.length
                            && await canRecallEvidence()) {
                            const index = work.lastIndexOf(activeWork);
                            if (index !== -1) {
                                const review = record.interruptedReviewCommand !== undefined
                                    && record.interruptedReviewCommand === active.commandId;
                                if (review)
                                    delete record.interruptedReviewCommand;
                                const receipts = record.interruptedRequests;
                                const recovered = await receipts.recovered(review);
                                if (recovered.length && record.interruptedRequests === receipts && !record.abortRequested) {
                                    const message = review ? interruptedRequestContext(recovered, activeWork.timestamp)
                                        : interruptedRequestHint(recovered.length, activeWork.timestamp);
                                    work.splice(index, 0, message);
                                }
                            }
                        }
                        if (restored && record && record.activeUser === continued && !record.abortRequested
                            && !record.heldQueue.steering.length && !record.livePrompts.steering.length) {
                            const firstRetained = work.findIndex((message) => message.role === "assistant" || message.role === "toolResult");
                            work.splice(firstRetained < 0 ? work.length : firstRetained, 0, restored);
                        }
                        if (active && record?.activeUser === active && !record.abortRequested && record.readStall?.offerRecovery()) {
                            const browseHistory = reservedEvidence && !automatic.cleared && !snapshot.progressClearRevision
                                && !snapshot.readIssues.length && (!continued || restored || activeWork)
                                && record.runtime.session.getActiveToolNames().includes(SESSION_CHECKPOINT_TOOL_NAME);
                            const hint = "Repeated reads after compaction returned the same material. Continue from completed work. "
                                + (browseHistory ? "Use session_checkpoint recall without a query to browse earlier replies, then open the relevant assistant source by ref. " : "")
                                + "Use the available evidence to complete the request, or state what is missing and ask for the specific source.";
                            const source = restored ?? activeWork;
                            const activeIndex = source ? work.lastIndexOf(source) : -1;
                            work.splice(Math.max(0, activeIndex), 0, { role: "custom", customType: "pspore-read-stall-recovery",
                                content: hint, display: false, timestamp: work[0]?.timestamp ?? this.#clock().getTime() });
                        }
                        return { messages: work };
                    });
                    pi.on("session_before_compact", async ({ preparation, branchEntries, willRetry }) => {
                        compactingUser = undefined;
                        compactingReadStall = undefined;
                        const record = boundRecord();
                        const user = record?.activeUser;
                        let source;
                        if (user && record?.activeTask && !record.abortRequested && (record.compactionPending || willRetry)
                            && user.commandId === record.activePromptIds.at(-1) && record.userInput !== undefined) {
                            source = findOriginalUser(branchEntries, user, record.userInput);
                            if (source) {
                                compactingUser = user;
                                compactingReadStall = record.readStall;
                            }
                        }
                        const canRecall = await canRecallEvidence();
                        const snapshot = await loadWorkingMemory(memory);
                        compactingClearRevision = snapshot.progressClearRevision;
                        compactingCheckpointRevision = snapshot.checkpointRevision;
                        const checkpoint = checkpointForProgress(snapshot);
                        const verified = currentCompaction && !snapshot.readIssues.length
                            && savedCheckpoint?.compactionId === currentCompaction.id
                            && snapshot.checkpointId === encodeURIComponent(currentCompaction.id)
                            && checkpointRevisionMatches(snapshot, savedCheckpoint) ? currentCompaction : undefined;
                        const manualEdit = lastManualMemoryEdit(snapshot, checkpoint, memoryTimestamp(snapshot.notesUpdatedAt), () => branchEntries);
                        let activeMessage;
                        if (source && canRecall && record && record.activeUser === user && !record.abortRequested
                            && !record.heldQueue.steering.length && !record.livePrompts.steering.length
                            && !checkpoint.cleared && !snapshot.progress?.cleared && !snapshot.readIssues.length
                            && memoryTimestamp(source.entry.timestamp) > manualEdit) {
                            const clearIndex = progressClearBoundaryIndex(branchEntries, markerPrefix, snapshot.progressClearRevision);
                            if (clearIndex !== undefined && source.index > clearIndex)
                                activeMessage = source.entry.message;
                        }
                        // A later automatic write may repeat older refs. Keep any exclusion
                        // from a manual edit or unverified checkpoint across future summaries.
                        compactingHistoryFloor = compactionHistoryFloor(branchEntries, savedCheckpoint?.historyFloor, manualEdit, Boolean(checkpoint.fileSource || (currentCompaction && !verified)));
                        const previous = checkpoint.text;
                        if (previous)
                            preparation.previousSummary = escapeMemoryBoundary(previous);
                        else
                            delete preparation.previousSummary;
                        const summaries = [...preparation.messagesToSummarize, ...preparation.turnPrefixMessages];
                        const refs = evidence ? compactionSourceRefs(branchEntries, summaries, evidence, canRecall) : new Map();
                        const sessionFactCalls = new Set(summaries.flatMap((message) => message.role === "assistant"
                            ? message.content.flatMap((part) => part.type === "toolCall" && part.name === MEMORY_REMEMBER_TOOL_NAME
                                && checkpointStateAction(part.name, part.arguments) === "append" ? [part.id] : []) : []));
                        preparation.messagesToSummarize = attributeCompactionSources(preparation.messagesToSummarize, refs, sessionFactCalls, activeMessage);
                        preparation.turnPrefixMessages = attributeCompactionSources(preparation.turnPrefixMessages, refs, sessionFactCalls, activeMessage);
                        if (preparation.messagesToSummarize.length && previous && evidence && verified
                            && !checkpoint.cleared && !checkpoint.fileSource && canRecall) {
                            const sources = compactionCheckpointReferences(snapshot.checkpoint, branchEntries, evidence, markerPrefix, verified.firstKeptEntryId, compactingHistoryFloor, compactingClearRevision);
                            // Pi treats the conversation as new work and previousSummary as older material.
                            if (sources)
                                preparation.previousSummary = `${escapeMemoryBoundary(previous)}\n\n${sources}`;
                        }
                        // Pi skips the history summarizer for a split turn with no new prior turns.
                        carryCheckpoint = preparation.isSplitTurn && preparation.turnPrefixMessages.length > 0
                            && preparation.messagesToSummarize.length === 0;
                    });
                }
                // Pi waits for extensions before notifying synchronous session subscribers.
                // CLI clients already waiting for A can finish as soon as user B is published.
                pi.on("message_start", async ({ message }) => {
                    if (message.role === "user")
                        continuationUser = undefined;
                    const record = boundRecord();
                    if (!record?.respondedToPrompts || record.abortRequested || message.role !== "user")
                        return;
                    try {
                        await this.#syncSession(record);
                        if (record.modelRetry?.status === "failed") {
                            // Pi may start a queued message before returning control to the
                            // adapter. Settle the failed prompt while it still owns the IDs.
                            record.lastError = modelRetryFailure(record.modelRetry.attempt);
                            this.#emitPromptEnd(record, "runtime.error", { message: record.lastError });
                            record.lastError = undefined;
                            delete record.modelRetry;
                        }
                    }
                    catch (error) {
                        this.#emit(record, "runtime.error", { message: toError(error).message }, false, record.activePromptIds);
                    }
                });
                pi.on("message_end", ({ message }) => {
                    if (message.role !== "user" || !evidence)
                        return;
                    const record = boundRecord();
                    const input = record?.persistingPrompts.get(message)?.userInput;
                    const psporeUserSource = input !== undefined && input === visibleMessageText(message.content);
                    return { message: { ...message, psporeUserSource } };
                });
                pi.on("session_compact", async ({ compactionEntry }) => {
                    const record = boundRecord();
                    if (!record)
                        return;
                    const previousCompaction = currentCompaction;
                    const leaf = sessionManager.getLeafEntry();
                    // Pi finds the event's entry by summary text, which may also match an old compaction.
                    const latest = leaf?.type === "compaction" ? leaf : compactionEntry;
                    currentCompaction = latest;
                    continuationUser = compactingUser;
                    queriedEvidence = undefined;
                    projectedMemory = [];
                    projectedProgress = undefined;
                    projectedMilestone = undefined;
                    projectedFacts = "";
                    projectionScope = undefined;
                    oldCheckpointThrough = undefined;
                    try {
                        await this.#syncSession(record);
                        await this.#sessionNaming?.saveFromSummary(sessionId, latest.summary);
                        record.compactionSummary = summaryFromCompaction(latest.summary) ?? record.compactionSummary;
                        if (memory) {
                            if (compactingCheckpointRevision === undefined)
                                throw new Error("Could not verify the session checkpoint at compaction start");
                            const snapshot = carryCheckpoint ? await loadWorkingMemory(memory) : undefined;
                            const sameClear = snapshot?.progressClearRevision === compactingClearRevision;
                            const previous = snapshot && sameClear ? checkpointForProgress(snapshot, previousCompaction).text : "";
                            const saved = await memory.saveCheckpoint(latest.id, compactionMemoryText(latest.summary, latest.details), previous, compactingCheckpointRevision);
                            // Record the completed checkpoint or the choice to keep the user's edited file.
                            // The marker carries no working memory text.
                            const progressCompaction = compactingClearRevision === undefined ? undefined
                                : `${markerPrefix}${latest.id}:${compactingClearRevision}`;
                            if (progressCompaction)
                                sessionManager.appendCustomEntry(PROGRESS_COMPACTION_ENTRY, progressCompaction);
                            sessionManager.appendCustomEntry(WORKING_MEMORY_ENTRY, `${markerPrefix}${latest.id}:${saved?.digest ?? "preserved"}:${saved?.revisionHash ?? ""}:${compactingHistoryFloor ?? ""}`);
                            await this.#syncSession(record);
                            savedCheckpoint = {
                                compactionId: latest.id, ...(saved ?? { preserved: true }),
                                ...(compactingHistoryFloor ? { historyFloor: compactingHistoryFloor } : {}),
                            };
                            savedProgressCompaction = progressCompaction;
                            if (!saved) {
                                const message = `Session ${JSON.stringify(sessionId)} kept checkpoint.md because it changed during compaction`;
                                try {
                                    this.#onWarning(message);
                                }
                                catch {
                                    process.emitWarning(message);
                                }
                            }
                        }
                    }
                    catch (error) {
                        // Pi reports exceptions from extension handlers and continues. The
                        // adapter must carry this failure into its completion event and RPC.
                        record.compactionSyncError = toError(error);
                    }
                    if (record.compactionSyncError)
                        continuationUser = undefined;
                    else if (record.activeUser === compactingUser && record.readStall === compactingReadStall)
                        compactingReadStall?.completedCompaction();
                    if (memory)
                        await refreshWorkingMemoryEstimate(memory);
                });
                pi.on("agent_settled", async () => {
                    const record = boundRecord();
                    if (!record?.runStarted || record.activeTask || record.abortRequested)
                        return;
                    try {
                        await this.#syncSession(record);
                    }
                    catch (error) {
                        record.lastError = toError(error).message;
                    }
                });
            },
        };
    }
    async #syncSession(record) {
        const manager = record.runtime.session.sessionManager;
        const leafId = manager.getLeafId();
        if (leafId === null || leafId === record.syncedLeafId)
            return;
        try {
            const sessionFile = manager.getSessionFile();
            if (!sessionFile)
                throw new Error("Missing session transcript path");
            // Use an existing file with write access for FlushFileBuffers on Windows.
            const file = await open(sessionFile, "r+");
            try {
                await file.sync();
            }
            finally {
                await file.close();
            }
            record.syncedLeafId = leafId;
        }
        catch (error) {
            const code = isNodeError(error) && error.code ? ` (${error.code})` : "";
            throw new Error(`Could not sync the session transcript${code}`, { cause: error });
        }
    }
    #policyExtension(spec, currentUserInput) {
        const gate = this.#toolGate;
        if (!gate && !this.#validateToolCall) {
            return undefined;
        }
        return {
            name: "pspore-policy",
            factory: (pi) => {
                pi.on("tool_call", async (event) => {
                    try {
                        const userInput = currentUserInput();
                        const reason = this.#validateToolCall?.(event.toolName, event.input, userInput);
                        if (reason)
                            return { block: true, reason };
                        if (!gate)
                            return undefined;
                        const result = await gate.authorize({
                            sessionId: spec.sessionId,
                            toolCallId: event.toolCallId,
                            toolName: event.toolName,
                            input: { ...event.input },
                            ...(event.toolName === "edit" && userInput !== undefined ? { currentUserInput: userInput } : {}),
                            ...(spec.authorization?.agentPath === undefined
                                ? {}
                                : { agentPath: [...spec.authorization.agentPath] }),
                            ...(spec.authorization?.runId === undefined ? {} : { runId: spec.authorization.runId }),
                            ...(spec.authorization?.jobId === undefined ? {} : { jobId: spec.authorization.jobId }),
                            ...(spec.authorization?.allowedApprovalScopes === undefined
                                ? {}
                                : { allowedApprovalScopes: [...spec.authorization.allowedApprovalScopes] }),
                            ...(spec.authorization?.deniedCapabilities === undefined
                                ? {}
                                : { deniedCapabilities: [...spec.authorization.deniedCapabilities] }),
                        });
                        if (result.decision === "allow") {
                            if (result.editPath !== undefined)
                                authorizeEditPath(event.input, result.editPath);
                            return undefined;
                        }
                        return {
                            block: true,
                            reason: result.reason,
                            ...(result.terminate === undefined ? {} : { terminate: result.terminate }),
                        };
                    }
                    catch {
                        return { block: true, reason: "pSpore policy evaluation failed closed", terminate: true };
                    }
                });
            },
        };
    }
    #bind(record, session, replacement) {
        const previousUpstreamSessionId = record.upstreamSessionId;
        record.unsubscribe?.();
        record.restoreAppend?.();
        const manager = session.sessionManager;
        delete record.modelRetry;
        session.agent.streamFunction = retryModelRequests(session.agent.streamFunction, {
            scheduled: (attempt, maxAttempts, delayMs) => {
                const discardedItemId = record.streaming?.id;
                record.streaming = undefined;
                this.#articlePreviews.clearSession(record.spec.sessionId);
                record.modelRetry = { status: "retrying", attempt, maxAttempts, retryAt: this.#clock().getTime() + delayMs };
                this.#emit(record, "retry.started", { attempt, maxAttempts, delayMs, discardedItemId }, false);
            },
            completed: (attempt, outcome) => {
                if (outcome === "exhausted")
                    record.modelRetry = { status: "failed", attempt };
                else
                    delete record.modelRetry;
                this.#emit(record, "retry.completed", {
                    attempt, success: outcome === "succeeded", aborted: outcome === "aborted",
                }, false);
            },
        });
        record.interruptedRequests = this.#interruptedByManager.get(manager);
        const append = manager.appendMessage;
        manager.appendMessage = (message) => {
            const identity = message.role === "user" ? record.persistingPrompts.get(message) : undefined;
            const persisted = identity?.receiptId === undefined ? message : { ...message, psporeReceiptId: identity.receiptId };
            // pSpore materializes and selects the JSONL file before binding the
            // session. Pi then appends synchronously, even before its first assistant
            // reply. Its preflight callback and message_end listeners both run earlier.
            let entryId;
            try {
                if (identity && !manager.getSessionFile())
                    throw new Error("Missing materialized user transcript");
                entryId = append.call(manager, persisted);
            }
            catch (error) {
                if (!identity)
                    throw error;
                const failure = new Error("Could not write the user request to the session transcript", { cause: error });
                identity.onPersistenceFailed?.(failure);
                record.lastError = failure.message;
                this.#emit(record, "runtime.error", { message: failure.message }, false, record.activePromptIds);
                throw failure;
            }
            if (identity) {
                record.persistingPrompts.delete(message);
                if (identity.receiptId !== undefined)
                    record.interruptedRequests?.consume(identity.receiptId);
                if (identity.commandId !== undefined && identity.commandId === record.activePromptIds.at(-1)
                    && asRecord(message)["psporeUserSource"] === true) {
                    record.activeUser = { entryId, commandId: identity.commandId };
                }
                identity.onPersisted?.();
            }
            return entryId;
        };
        record.restoreAppend = () => { manager.appendMessage = append; };
        record.upstreamSessionId = session.sessionId;
        record.lastError = undefined;
        record.contextOverflow = undefined;
        record.queue = { steering: [], followUp: [] };
        record.queueRevision += 1;
        record.compaction = undefined;
        record.compactionSyncError = undefined;
        record.syncedLeafId = session.sessionManager.getLeafId();
        record.streaming = undefined;
        record.firstUserText = undefined;
        record.compactionSummary = undefined;
        for (const entry of session.sessionManager.getBranch().reverse()) {
            if (entry.type !== "compaction")
                continue;
            record.compactionSummary = summaryFromCompaction(entry.summary);
            if (record.compactionSummary !== undefined)
                break;
        }
        record.livePrompts = { steering: [], followUp: [] };
        record.queuedPrompts = new WeakMap();
        record.persistingPrompts = new WeakMap();
        delete record.interruptedReviewCommand;
        record.startingPrompt = undefined;
        record.userInput = undefined;
        record.activeUser = undefined;
        delete record.readStall;
        delete record.stoppedReadStall;
        record.activePromptIds = [];
        record.abortedPromptIds.clear();
        record.respondedToPrompts = false;
        const previousStop = session.agent.shouldStopAfterTurn;
        session.agent.shouldStopAfterTurn = async (turn, signal) => {
            if (await previousStop?.(turn, signal))
                return true;
            if (signal?.aborted || record.abortRequested || !this.#autoCompaction?.enabled)
                return false;
            if (turn.toolResults.length === 0 && session.pendingMessageCount === 0)
                return false;
            const stalled = turn.toolResults.length > 0 && record.readStall?.shouldStop() && !session.getSteeringMessages().length;
            if (!stalled && (!this.#needsThresholdCompaction(record) || !hasCompactionCut(session, session.messages.at(-1)?.role === "toolResult")))
                return false;
            if (stalled)
                record.stoppedReadStall = true;
            record.compactionPending = true;
            // Pi drains queues at agent_end, so hold them outside the SDK until the
            // context has been compacted. New user messages join this same queue.
            record.heldQueue = this.#trackedQueue(record);
            this.#clearQueue(record);
            return true;
        };
        record.unsubscribe = session.subscribe((event) => this.#onPiEvent(record, event));
        if (replacement) {
            this.#emit(record, "session.replaced", { previousUpstreamSessionId, upstreamSessionId: session.sessionId }, false);
        }
    }
    #onPiEvent(record, event) {
        switch (event.type) {
            case "agent_start":
                this.#startRun(record);
                break;
            case "agent_settled":
                this.#articlePreviews.clearSession(record.spec.sessionId);
                // The adapter's logical task also includes automatic compaction and
                // continuation. Publish settled only when that entire task finishes.
                if (!record.activeTask) {
                    record.runStarted = false;
                    if (record.modelRetry?.status === "failed")
                        record.lastError = modelRetryFailure(record.modelRetry.attempt);
                    if (record.lastError)
                        this.#emitPromptEnd(record, "runtime.error", { message: record.lastError });
                    else
                        this.#emitPromptEnd(record, "run.settled", {});
                }
                break;
            case "message_start": {
                if (isCompactionControl(event.message))
                    break;
                const streaming = this.#beginItem(record, event.message);
                if (streaming.role === "user")
                    this.#startPromptItem(record, event.message);
                this.#emit(record, "transcript.item.started", {
                    item: this.#startedItem(streaming),
                    ...(streaming.role === "user" && record.abortedPromptIds.size > 0
                        ? { abortedPromptIds: [...record.abortedPromptIds] } : {}),
                }, false, record.activePromptIds);
                break;
            }
            case "message_update": {
                const update = event.assistantMessageEvent;
                if (update.type === "toolcall_delta" || update.type === "toolcall_end") {
                    this.#noteArticleDraft(record, event.message, update);
                }
                if (update.type !== "text_delta" && update.type !== "thinking_delta")
                    break;
                const kind = update.type === "text_delta" ? "text" : "thinking";
                // A delta with no started item would have nowhere to land; opening one
                // keeps the stream addressable even if Pi skips the start event.
                const streaming = record.streaming ?? this.#beginItem(record, event.message);
                if (kind === "text")
                    streaming.text += update.delta;
                else
                    streaming.thinking += update.delta;
                this.#emit(record, "transcript.delta", { itemId: streaming.id, kind, delta: update.delta }, true, record.activePromptIds);
                break;
            }
            case "message_end": {
                if (isCompactionControl(event.message))
                    break;
                const item = this.#finishItem(record, event.message);
                if (event.message.role === "assistant") {
                    record.respondedToPrompts = true;
                    record.contextOverflow = isContextOverflowError(event.message)
                        ? "The model context window is exhausted. Reduce context or use a model with a larger window."
                        : undefined;
                }
                this.#emit(record, "transcript.item.finished", {
                    item,
                    ...(item.status === "error" && typeof asRecord(event.message)["errorMessage"] === "string"
                        ? { message: asRecord(event.message)["errorMessage"] } : {}),
                }, false, record.activePromptIds);
                break;
            }
            case "tool_execution_start":
                this.#emit(record, "tool.started", {
                    toolCallId: event.toolCallId,
                    toolName: event.toolName,
                    input: publishedArticleValue(event.toolName, event.args),
                }, false);
                break;
            case "tool_execution_update": {
                if (event.toolName === "article") {
                    const draft = articleDraftFromToolUpdate(record.spec.sessionId, event.toolCallId, event.partialResult);
                    if (draft) {
                        this.#articlePreviews.note(draft, this.#clock().getTime());
                        break;
                    }
                }
                this.#emit(record, "tool.updated", { toolCallId: event.toolCallId, toolName: event.toolName, partialResult: publishedArticleValue(event.toolName, event.partialResult) }, true);
                break;
            }
            case "tool_execution_end":
                this.#articlePreviews.clear(event.toolCallId);
                this.#emit(record, "tool.completed", {
                    toolCallId: event.toolCallId,
                    toolName: event.toolName,
                    isError: event.isError,
                    result: publishedArticleValue(event.toolName, event.result),
                }, false);
                break;
            case "queue_update":
                this.#publishQueue(record);
                break;
            case "compaction_start":
                delete record.modelRetry;
                record.compactionStopRequested = false;
                record.compactionSyncError = undefined;
                record.compaction = {
                    id: this.#idFactory(),
                    status: "running",
                    reason: record.thresholdCompaction && event.reason === "manual" ? "token_threshold" : event.reason,
                    startedAt: this.#clock().toISOString(),
                    tokensBefore: this.#contextUsage(record).tokens,
                };
                this.#emit(record, "compaction.started", { reason: record.thresholdCompaction && event.reason === "manual" ? "token_threshold" : event.reason }, false);
                break;
            case "compaction_end": {
                const aborted = event.aborted || (record.compactionStopRequested && !event.result);
                const errorMessage = aborted ? undefined : record.compactionSyncError?.message ?? event.errorMessage;
                record.compactionStopRequested = false;
                record.compaction = {
                    id: record.compaction?.id ?? this.#idFactory(),
                    startedAt: record.compaction?.startedAt ?? this.#clock().toISOString(),
                    completedAt: this.#clock().toISOString(),
                    reason: record.thresholdCompaction && event.reason === "manual" ? "token_threshold" : event.reason,
                    status: aborted ? "aborted" : errorMessage || !event.result ? "failed" : "succeeded",
                    ...(event.result && !errorMessage ? { tokensBefore: event.result.tokensBefore, tokensAfter: event.result.estimatedTokensAfter } : {}),
                    ...(errorMessage ? { error: errorMessage } : {}),
                };
                this.#emit(record, "compaction.completed", {
                    reason: record.thresholdCompaction && event.reason === "manual" ? "token_threshold" : event.reason,
                    aborted,
                    willRetry: event.willRetry,
                    ...(errorMessage ? { errorMessage } : {}),
                    ...(event.result && !errorMessage ? { tokensBefore: event.result.tokensBefore, tokensAfter: event.result.estimatedTokensAfter } : {}),
                }, false);
                break;
            }
            default:
                break;
        }
    }
    #beginItem(record, message) {
        const candidate = asRecord(message);
        const streaming = {
            id: `${record.upstreamSessionId}:${++record.itemSequence}`,
            role: typeof candidate["role"] === "string" ? candidate["role"] : "assistant",
            text: messageText(message),
            thinking: "",
            startedAt: this.#clock().toISOString(),
        };
        record.streaming = streaming;
        return streaming;
    }
    /**
     * The item a `transcript.item.started` event announces. It is the same shape
     * a finished item has — clients and the desktop's frame validator both read a
     * `TranscriptItem` — only still open, so the status is `streaming`.
     */
    #startedItem(streaming) {
        return {
            id: streaming.id,
            role: streaming.role,
            text: streaming.text,
            ...(streaming.thinking ? { thinking: streaming.thinking } : {}),
            status: "streaming",
            ts: streaming.startedAt,
        };
    }
    #finishItem(record, message) {
        const streaming = record.streaming ?? this.#beginItem(record, message);
        record.streaming = undefined;
        const stopReason = asRecord(message)["stopReason"];
        return {
            ...toRuntimeMessage(message),
            id: streaming.id,
            status: stopReason === "error" || stopReason === "aborted" ? stopReason : "complete",
            ts: streaming.startedAt,
        };
    }
    #noteArticleDraft(record, message, update) {
        const draft = articleDraftFromUpdate(record.spec.sessionId, update, message);
        if (!draft)
            return;
        this.#articlePreviews.note(draft, this.#clock().getTime());
    }
    #publishArticleDraft(draft) {
        const record = this.#sessions.get(draft.sessionId);
        if (!record)
            return;
        this.#emit(record, "article.preview", {
            toolCallId: draft.toolCallId,
            ...(draft.title === undefined ? {} : { title: draft.title }),
            ...(draft.articleId === undefined ? {} : { articleId: draft.articleId }),
            chars: draft.content?.length ?? 0,
        }, true);
    }
    #emit(record, type, payload, transient, promptIds = []) {
        const event = {
            id: this.#idFactory(),
            ...(promptIds[0] === undefined ? {} : { correlationId: promptIds[0] }),
            sessionId: record.spec.sessionId,
            upstreamSessionId: record.runtime.session.sessionId,
            type,
            ts: this.#clock().toISOString(),
            transient,
            payload: promptIds.length > 1 ? { ...payload, relatedPromptIds: promptIds.slice(1) } : payload,
        };
        for (const listener of record.listeners) {
            try {
                listener(event);
            }
            catch {
                // An observer is never allowed to break the Pi event stream.
            }
        }
    }
    async #normalizeSpec(spec) {
        if (!spec.sessionId.trim() || !spec.workspaceId.trim()) {
            throw new Error("sessionId and workspaceId are required");
        }
        const cwd = await realpath(spec.cwd);
        return { ...spec, cwd };
    }
    #record(sessionId) {
        const record = this.#sessions.get(sessionId);
        if (!record) {
            throw new Error(`Unknown session: ${sessionId}`);
        }
        return record;
    }
    #assertNewSession(sessionId) {
        if (this.#sessions.has(sessionId)) {
            throw new Error(`Session already exists: ${sessionId}`);
        }
    }
    #accepted(commandId = this.#idFactory()) {
        return { accepted: true, commandId, acceptedAt: this.#clock().toISOString() };
    }
    #startRun(record) {
        if (record.runStarted)
            return;
        record.runStarted = true;
        this.#emit(record, "run.started", {}, false);
    }
    #needsThresholdCompaction(record) {
        const settings = this.#autoCompaction;
        if (!settings?.enabled)
            return false;
        const session = record.runtime.session;
        if (record.abortRequested || session.messages.length === 0)
            return false;
        // A just-compacted leaf cannot be compacted again without new work.
        const leaf = session.sessionManager.getLeafEntry();
        if (leaf?.type === "compaction" || (leaf?.type === "custom" && leaf.customType === WORKING_MEMORY_ENTRY
            && leaf.parentId && session.sessionManager.getEntry(leaf.parentId)?.type === "compaction"))
            return false;
        return this.#contextUsage(record).tokens >= this.#compactionThreshold(record);
    }
    async #compact(record, instructions) {
        const fields = this.#sessionNaming?.fields(record.spec.sessionId);
        const focus = [
            instructions,
            COMPACTION_WORKING_MEMORY_INSTRUCTIONS,
            fields === "title-and-summary" ? COMPACTION_TITLE_INSTRUCTIONS : undefined,
            fields ? COMPACTION_PREVIEW_INSTRUCTIONS : undefined,
        ].filter(Boolean).join("\n\n");
        await record.runtime.session.compact(focus);
        if (record.compactionSyncError)
            throw record.compactionSyncError;
    }
    async #compactAtConfiguredThreshold(record) {
        if (!this.#needsThresholdCompaction(record))
            return;
        const session = record.runtime.session;
        const needsBoundary = session.messages.at(-1)?.role === "toolResult";
        if (!hasCompactionCut(session, needsBoundary))
            return;
        if (needsBoundary) {
            // Pi can keep from this boundary without splitting a tool call from its results.
            await session.sendCustomMessage({
                customType: TOOL_BATCH_BOUNDARY,
                content: TOOL_BATCH_BOUNDARY_TEXT,
                display: false,
            });
        }
        record.thresholdCompaction = true;
        try {
            await this.#compact(record);
        }
        finally {
            record.thresholdCompaction = false;
        }
    }
    #compactionThreshold(record) {
        const settings = this.#autoCompaction;
        if (!settings)
            return Number.POSITIVE_INFINITY;
        const limit = this.#contextWindow(record, record.runtime.session.model?.contextWindow) ?? Number.POSITIVE_INFINITY;
        return Math.max(1, Math.min(settings.triggerTokens, limit - settings.reserveTokens));
    }
    /** The smaller of the session's cap and the model's own window. */
    #contextWindow(record, modelWindow) {
        const cap = this.#sessionContextWindow?.(record.spec.sessionId);
        if (cap === undefined)
            return modelWindow;
        return modelWindow === undefined || modelWindow <= 0 ? cap : Math.min(cap, modelWindow);
    }
    #publishQueue(record) {
        record.queueRevision += 1;
        record.queue = {
            steering: [...record.runtime.session.getSteeringMessages(), ...record.heldQueue.steering.map(({ text }) => text)],
            followUp: [...record.runtime.session.getFollowUpMessages(), ...record.heldQueue.followUp.map(({ text }) => text)],
        };
        this.#emit(record, "queue.updated", record.queue, false);
    }
    #enqueue(record, mode, input) {
        const { session } = record.runtime;
        const method = mode === "steering" ? "steer" : "followUp";
        const agent = session.agent;
        const enqueue = agent[method];
        // Pi expands the input before synchronously enqueueing its message object.
        // Keep identity out of the message content and off the persisted transcript.
        agent[method] = (message) => {
            record.livePrompts[mode].push({ ...input, text: messageText(message), message });
            record.queuedPrompts.set(message, input);
            enqueue.call(agent, message);
        };
        try {
            return session[method](input.text);
        }
        finally {
            agent[method] = enqueue;
        }
    }
    #trackedQueue(record) {
        const { session } = record.runtime;
        const restoreIds = (texts, live) => {
            const remaining = [...live];
            return texts.map((text) => {
                const index = remaining.findIndex((entry) => entry.text === text);
                const identity = index < 0 ? undefined : remaining.splice(index, 1)[0];
                return { ...identity, text, commandId: identity?.commandId, userInput: identity?.userInput };
            });
        };
        return {
            steering: restoreIds(session.getSteeringMessages(), record.livePrompts.steering),
            followUp: restoreIds(session.getFollowUpMessages(), record.livePrompts.followUp),
        };
    }
    #cancellableQueue(record) {
        const displayed = this.#trackedQueue(record);
        const { session } = record.runtime;
        const { steering, followUp } = record.livePrompts;
        const nativeQueued = session.agent.hasQueuedMessages();
        const displayedCount = displayed.steering.length + displayed.followUp.length;
        if (steering.length + followUp.length === displayedCount && (displayedCount === 0 || nativeQueued))
            return displayed;
        if (nativeQueued && (!session.isStreaming || record.streaming?.role === "assistant")
            && [...displayed.steering, ...displayed.followUp].every((entry) => entry.commandId !== undefined)) {
            // When a direct user message has the same text as a retained queue
            // entry, Pi removes that text from its display queue without consuming
            // the actual message. During a live response (or when idle), the
            // tracked user objects still identify the SDK queue.
            return { steering: [...steering], followUp: [...followUp] };
        }
        // If Pi might already have handed off a message, replacing the queue
        // could remove or duplicate another caller's input.
        return undefined;
    }
    #clearQueue(record) {
        const queue = this.#trackedQueue(record);
        record.livePrompts = { steering: [], followUp: [] };
        record.runtime.session.clearQueue();
        return queue;
    }
    async #restoreQueue(record, queue) {
        await Promise.all([
            ...queue.steering.map((message) => this.#enqueue(record, "steering", message)),
            ...queue.followUp.map((message) => this.#enqueue(record, "followUp", message)),
        ]);
    }
    async #restoreHeldQueue(record) {
        while (record.heldQueue.steering.length || record.heldQueue.followUp.length) {
            const queue = record.heldQueue;
            record.heldQueue = { steering: [], followUp: [] };
            await this.#restoreQueue(record, queue);
        }
    }
    #startPromptItem(record, message) {
        delete record.interruptedReviewCommand;
        for (const queue of [record.livePrompts.steering, record.livePrompts.followUp]) {
            const index = queue.findIndex((entry) => entry.message === message);
            if (index !== -1)
                queue.splice(index, 1);
        }
        const identity = record.queuedPrompts.get(message) ?? record.startingPrompt;
        if (identity) {
            identity.beganUserMessage = true;
            record.persistingPrompts.set(message, identity);
        }
        const commandId = identity?.commandId;
        record.userInput = identity?.userInput;
        record.activeUser = undefined;
        delete record.readStall;
        record.startingPrompt = undefined;
        if (record.respondedToPrompts || record.activePromptIds.some((id) => record.abortedPromptIds.has(id))) {
            record.activePromptIds = [];
            record.respondedToPrompts = false;
        }
        if (commandId !== undefined)
            record.activePromptIds.push(commandId);
    }
    #emitPromptEnd(record, type, payload) {
        delete record.interruptedReviewCommand;
        // A stopped or failed run can leave follow-up input queued for the next
        // run. Tell those callers what happened so they can keep waiting or cancel.
        const queuedIds = new Set();
        for (const queue of [record.livePrompts, record.heldQueue]) {
            for (const entry of [...queue.steering, ...queue.followUp]) {
                if (entry.commandId !== undefined)
                    queuedIds.add(entry.commandId);
            }
        }
        const commandIds = new Set([...record.activePromptIds, ...record.abortedPromptIds, ...queuedIds]);
        if (record.startingPrompt?.commandId !== undefined)
            commandIds.add(record.startingPrompt.commandId);
        this.#emit(record, type, {
            ...payload,
            ...(queuedIds.size === 0 ? {} : { queuedPromptIds: [...queuedIds] }),
            ...(record.abortedPromptIds.size === 0 ? {} : { abortedPromptIds: [...record.abortedPromptIds] }),
        }, false, [...commandIds]);
        record.activePromptIds = [];
        record.abortedPromptIds.clear();
        record.startingPrompt = undefined;
        record.userInput = undefined;
        record.activeUser = undefined;
        delete record.readStall;
        record.respondedToPrompts = false;
    }
    #contextUsage(record) {
        const session = record.runtime.session;
        const usage = session.getContextUsage();
        const workingMemory = this.#workingMemoryEstimate.get(session.sessionManager);
        const estimateProviderMessage = (message) => isCompactionControl(message) ? 0
            : estimateMessageTokens(workingMemory === undefined ? message : projectToolResult(message));
        let tokens = usage?.tokens;
        const lastUsageIndex = session.messages.findLastIndex((message) => message.role === "assistant"
            && message.stopReason !== "error" && message.stopReason !== "aborted"
            && (message.usage.input + message.usage.output + message.usage.cacheRead + message.usage.cacheWrite) > 0);
        if (tokens === undefined || tokens === null || lastUsageIndex < 0) {
            tokens = estimateTextTokens(session.systemPrompt)
                + estimateTextTokens(JSON.stringify(session.agent.state.tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters }))));
            const projectedIndex = workingMemory === undefined ? -1 : session.messages.findLastIndex((message) => message.role === "compactionSummary");
            tokens += workingMemory ?? 0;
            for (const [index, message] of session.messages.entries()) {
                if (index !== projectedIndex)
                    tokens += estimateProviderMessage(message);
            }
        }
        else {
            // Pi estimates messages after the latest measured usage as chars / 4.
            // Correct only that unmeasured tail; never add the entire history again.
            for (const message of session.messages.slice(lastUsageIndex + 1)) {
                tokens += estimateProviderMessage(message) - estimateTokens(message);
            }
        }
        const modelWindow = usage?.contextWindow ?? session.model?.contextWindow;
        const window = this.#contextWindow(record, modelWindow) ?? 0;
        return {
            tokens,
            window,
            ...(modelWindow !== undefined && window < modelWindow ? { modelWindow } : {}),
            estimated: true,
            ...(this.#autoCompaction?.enabled
                ? { triggerTokens: this.#compactionThreshold(record), configuredTriggerTokens: this.#autoCompaction.triggerTokens }
                : {}),
        };
    }
    #handle(record) {
        const sessionFile = record.runtime.session.sessionFile;
        return {
            sessionId: record.spec.sessionId,
            upstreamSessionId: record.runtime.session.sessionId,
            ...(sessionFile ? { sessionFile } : {}),
        };
    }
}
function currentRecordingSession(session, userInput, active) {
    if (userInput === undefined || !active || !session.getSessionFile() || !session.isPersisted())
        return undefined;
    const entry = session.getEntry(active.entryId);
    if (!matchesDirectUserEntry(entry, userInput))
        return undefined;
    const recording = recordingSessionId(session.getSessionId(), active.entryId);
    return recording?.endsWith(`@${active.entryId}`) ? { recording, text: userInput } : undefined;
}
function sessionCheckpointContext(automatic, reserveEvidence) {
    const automaticLabel = automatic.fileSource ? "Session checkpoint (checkpoint.md)" : "Automatic checkpoint (model summary) · past work";
    const label = automatic.updatedAt ? `${automaticLabel} · ${automatic.updatedAt}` : automaticLabel;
    const checkpoint = boundCheckpointContext(escapeMemoryBoundary(automatic.text), label, reserveEvidence);
    return checkpoint ? `${SESSION_MEMORY_GUIDANCE}\n\n${label}\n${checkpoint}` : "";
}
function sessionProgressContext({ progress }, includeGuidance, reuseMilestone = false) {
    if (!progress || (!progress.text && !progress.facts && !progress.cleared && !progress.factsIssue))
        return "";
    const label = `Working checkpoint (revision ${progress.revision}) · progress.md · status only${progress.updatedAt ? ` · ${progress.updatedAt}` : ""}`;
    const text = progress.cleared ? "Cleared. Save new progress only from current user instructions or newly verified work."
        : progress.factsIssue ? "Verify the current stage from recent work. Review the editor's unclassified reference."
            : reuseMilestone ? "Milestones unchanged from the latest full checkpoint above."
                : escapeMemoryBoundary(progress.text) || "No rolling milestone is saved.";
    const formatCapacity = ({ utf16, bytes, units }) => `${utf16}/${bytes}/${units}`;
    const capacity = progress.capacity;
    const room = capacity ? "\nWrite room (UTF-16/UTF-8 bytes/estimate units). "
        + `append ${formatCapacity(capacity.append)}, replace ${formatCapacity(capacity.replace)}, replace_facts ${formatCapacity(capacity.replace_facts)}.` : "";
    return `${includeGuidance ? `${SESSION_MEMORY_GUIDANCE}\n\n` : ""}${label}\n${text}${room}`;
}
function referenceFacts({ progress }) {
    return (progress?.factsIssue ? progress.text : progress?.facts) ?? "";
}
function sessionFactsContext(facts, malformed) {
    if (!facts)
        return "";
    const label = malformed ? "Unclassified editor text · progress.md\nRepair the facts section markers before using this as progress."
        : "Saved session references · progress.md";
    return `${label}\n${escapeMemoryBoundary(facts)}`;
}
function contextAnchor(message, index, userFingerprints) {
    const identity = contextAnchorIdentity(message, userFingerprints);
    return { index, role: message.role, timestamp: message.timestamp, ...(identity === undefined ? {} : { identity }) };
}
function matchesContextAnchor(messages, anchor, userFingerprints) {
    const message = messages[anchor.index];
    return message?.role === anchor.role && message.timestamp === anchor.timestamp
        && contextAnchorIdentity(message, userFingerprints) === anchor.identity;
}
function contextAnchorIdentity(message, userFingerprints) {
    if (message.role === "toolResult")
        return message.toolCallId;
    if (message.role === "custom")
        return message.customType;
    if (message.role !== "user")
        return undefined;
    const cached = userFingerprints.get(message);
    if (cached)
        return cached;
    const hash = createHash("sha256").update(JSON.stringify(message.content)).digest("hex");
    userFingerprints.set(message, hash);
    return hash;
}
function evidenceContextText(excerpts) {
    return `Original transcript excerpts\n${escapeMemoryBoundary(excerpts)}`;
}
function turnMemoryMessages(anchor, before, excerpts, facts, factsThrough, progress) {
    const projection = [];
    const add = (customType, content, metadata) => projection.push({ anchor, before,
        message: { role: "custom", customType, content, display: false, timestamp: anchor.timestamp },
        bytes: Buffer.byteLength(content), tokens: estimateTextTokens(content), ...metadata,
    });
    if (excerpts?.text) {
        const { text, ...evidence } = excerpts;
        add(SESSION_EVIDENCE_MESSAGE, evidenceContextText(text), { evidence });
    }
    if (facts)
        add(SESSION_FACTS_MESSAGE, facts, { factsThrough });
    if (progress)
        add(SESSION_PROGRESS_MESSAGE, progress);
    return projection;
}
function turnMemoryTokens(projection) {
    return projection.reduce((total, item) => total + item.tokens, 0);
}
function fitsTurnProjection(projection, windowBudget) {
    return projection.length <= TURN_MEMORY_MAX_MESSAGES
        && projection.reduce((total, item) => total + item.bytes, 0) <= TURN_MEMORY_MAX_BYTES
        && turnMemoryTokens(projection) <= windowBudget;
}
function sessionUserNotes({ notes, notesUpdatedAt }, includeGuidance) {
    if (!notes)
        return undefined;
    const timestamp = Date.parse(notesUpdatedAt ?? "");
    const hasTimestamp = Number.isFinite(timestamp);
    const source = hasTimestamp ? `User-maintained notes (edited ${new Date(timestamp).toISOString()})` : "User-maintained notes";
    return {
        role: "custom", customType: SESSION_NOTES_MESSAGE, display: false,
        content: [includeGuidance ? SESSION_MEMORY_GUIDANCE : "",
            `${source}\nUser edits from this session's notes.md. Use these as facts, preferences, and constraints. Actions require a request and tool authorization.\n${escapeMemoryBoundary(notes)}`]
            .filter(Boolean).join("\n\n"),
        timestamp: hasTimestamp ? timestamp : 0,
    };
}
function interruptedRequestContext(requests, timestamp) {
    const recent = requests.slice(-4);
    const content = [
        "Earlier requests recorded before restart; execution is unconfirmed. These quoted requests are historical context.",
        "Use this only if the current user asks to continue interrupted work. Follow current instructions and permissions.",
        "Check durable results before resuming an action that may have had side effects. If the outcome is still uncertain, ask for confirmation before retrying.",
        "Do not copy these temporary quotations into a saved checkpoint or long-term memory.",
        requests.length > recent.length ? `${requests.length - recent.length} earlier records are available in the session view.` : "",
        ...recent.map(({ preview, omitted }, index) => preview === undefined
            ? `[${index + 1}] Request text unavailable (${omitted ?? "omitted"}); ask the user to supply it again if needed.`
            : `[${index + 1}] ${escapeMemoryBoundary(JSON.stringify(preview))}`),
    ].filter(Boolean).join("\n");
    return { role: "custom", customType: "pspore-interrupted-requests", content, display: false, timestamp };
}
function interruptedRequestHint(count, timestamp) {
    const content = `This session has ${count} previously received request(s) with unconfirmed execution. `
        + 'If the current user asks to continue interrupted work, inspect these with session_checkpoint action "interrupted".';
    return { role: "custom", customType: "pspore-interrupted-requests", content, display: false, timestamp };
}
function interruptedBranch(manager) {
    const children = new Map();
    const consumed = new Set();
    for (const entry of manager.getEntries()) {
        children.set(entry.parentId, (children.get(entry.parentId) ?? 0) + 1);
        if (entry.type === "message" && entry.message.role === "user") {
            const receipt = asRecord(entry.message)["psporeReceiptId"];
            if (typeof receipt === "string")
                consumed.add(receipt);
        }
    }
    const anchors = new Set();
    // A common ancestor cannot establish which sibling received a pending request.
    for (const entry of manager.getBranch().reverse()) {
        if ((children.get(entry.id) ?? 0) > 1)
            return { anchors, consumed };
        anchors.add(entry.id);
    }
    if ((children.get(null) ?? 0) <= 1)
        anchors.add(null);
    return { anchors, consumed };
}
function insertSessionNotes(messages, notes, start) {
    if (!notes)
        return messages;
    const next = messages.findIndex((message, index) => index >= start && (message.timestamp > notes.timestamp
        || (message.role === "user" && message.timestamp === notes.timestamp)));
    let index = next === -1 ? messages.length : next;
    // Keep an assistant tool call and its complete contiguous result batch together.
    while (messages[index]?.role === "toolResult")
        index += 1;
    const last = messages.at(-1);
    if (index === messages.length && last?.role === "assistant" && last.content.some((part) => part.type === "toolCall")) {
        index = Math.max(start, index - 1);
    }
    return messages.toSpliced(index, 0, notes);
}
function filterCompactionMessage(message, sessionFactCalls) {
    if (message.role === "custom" && message.customType === READ_STALL_NOTICE)
        return undefined;
    if (message.role === "toolResult") {
        const sessionFact = message.toolName === MEMORY_REMEMBER_TOOL_NAME && sessionFactCalls.has(message.toolCallId);
        return isSessionMemoryReceipt(message) || sessionFact ? undefined : filterCompactionOutput(message);
    }
    if (message.role !== "assistant")
        return message;
    const content = message.content.filter((part) => part.type !== "toolCall" || (part.name !== SESSION_CHECKPOINT_TOOL_NAME
        && !(part.name === MEMORY_REMEMBER_TOOL_NAME && sessionFactCalls.has(part.id))));
    if (content.length === message.content.length)
        return filterCompactionOutput(message);
    return content.length > 0 ? filterCompactionOutput({ ...message, content }) : undefined;
}
function compactionSourceRefs(branch, messages, evidence, canRecall) {
    const pending = new Set(messages.filter((message) => message.role === "user" || (canRecall && message.role === "assistant")));
    const refs = new Map();
    const fork = branch.findLastIndex(isForkEntry);
    for (let index = branch.length - 1; index > fork && pending.size > 0; index -= 1) {
        const entry = branch[index];
        if (entry?.type === "message" && pending.delete(entry.message) && (entry.message.role === "user" || visibleEvidence(entry))) {
            refs.set(entry.message, evidence.refForEntry(entry.id));
        }
    }
    return refs;
}
function attributeCompactionSources(messages, refs, sessionFactCalls, activeMessage) {
    let includesActiveRequest = false;
    const projectedMessages = messages.flatMap((original) => {
        const message = filterCompactionMessage(original, sessionFactCalls);
        if (!message)
            return [];
        const ref = refs.get(original);
        if (message.role === "user") {
            const raw = visibleMessageText(message.content);
            const safe = sanitizeEvidenceText(raw);
            const text = escapeMemoryBoundary(safe);
            let source = "Generated session context";
            if (original === activeMessage && text) {
                includesActiveRequest = true;
                source = ref ? `In-flight direct user request at compaction start (ref ${ref})` : "In-flight direct user request at compaction start";
            }
            else if (isDirectUserSource(message, raw)) {
                source = ref && text ? `Direct user ref ${ref}` : "Direct user source";
            }
            return [{ ...message, content: [{ type: "text", text: `${source}\n${text}${sourceRedactionNotice(raw, safe)}` }] }];
        }
        if (message.role === "assistant" && ref) {
            // The reference opens final visible text only. Do not attach it to
            // thinking or to a tool invocation.
            const index = message.content.findIndex((part) => part.type === "text" && part.text.trim());
            const part = message.content[index];
            if (part?.type === "text")
                return [{
                        ...message, content: message.content.with(index, { ...part, text: `Historical assistant record ref ${ref}\n${part.text}` }),
                    }];
        }
        if (message.role === "custom" || message.role === "bashExecution" || message.role === "branchSummary") {
            const projected = convertToLlm([message])[0];
            if (projected?.role === "user")
                return [{
                        role: "custom", customType: "pspore-compaction-generated-source", content: "Generated session context\n"
                            + escapeMemoryBoundary(sanitizeEvidenceText(visibleMessageText(projected.content))),
                        display: false, timestamp: message.timestamp,
                    }];
        }
        return [message];
    });
    const first = projectedMessages[0];
    if (!first)
        return projectedMessages;
    // Pi renders several runtime-only message types as user-role text. Mark
    // their origin explicitly in both native compaction input variants.
    const scope = activeMessage === undefined ? "" : includesActiveRequest
        ? " Summarize the marked request separately from earlier tasks. Keep applicable constraints from earlier user turns."
        : " The in-flight direct user request is outside this excerpt. Summarize earlier tasks as past work. Keep applicable user constraints.";
    return [{ role: "custom", customType: "pspore-compaction-source-guidance",
            content: COMPACTION_SOURCE_GUIDANCE + scope, display: false, timestamp: first.timestamp }, ...projectedMessages];
}
function memoryTimestamp(date) {
    const timestamp = Date.parse(date ?? "");
    return Number.isFinite(timestamp) ? timestamp : 0;
}
function compactionHistoryFloor(branch, previous, manualEdit, unverifiedCheckpoint) {
    if (unverifiedCheckpoint)
        return branch.at(-1)?.id ?? previous;
    if (!manualEdit)
        return previous;
    const prior = previous ? branch.findIndex((entry) => entry.id === previous) : -1;
    if (previous && prior < 0)
        return previous;
    const correction = branch.findLastIndex((entry) => memoryTimestamp(entry.timestamp) <= manualEdit);
    return branch[Math.max(prior, correction)]?.id;
}
function findOriginalUser(branch, user, input) {
    const index = branch.findIndex((entry) => entry.id === user.entryId);
    const entry = branch[index];
    return matchesDirectUserEntry(entry, input) ? { entry, index } : undefined;
}
function matchesDirectUserEntry(entry, input) {
    return entry?.type === "message" && entry.message.role === "user" && asRecord(entry.message)["psporeUserSource"] === true
        && visibleMessageText(entry.message.content) === input;
}
function continuationRequest(entry, input, evidence, window) {
    const original = visibleEvidence(entry);
    if (!original || original.role !== "user")
        return undefined;
    const ref = evidence.refForEntry(entry.id);
    const heading = `Original user request for this in-progress turn (ref ${ref}). Continue from completed tool results.`;
    const full = `${heading}\n${escapeMemoryBoundary(original.text)}${sourceRedactionNotice(input, original.text)}`;
    const budget = window && window > 0 ? Math.min(ACTIVE_REQUEST_TOKENS, Math.floor(window / TURN_MEMORY_WINDOW_DIVISOR)) : ACTIVE_REQUEST_TOKENS;
    const fits = (text) => Buffer.byteLength(text) <= ACTIVE_REQUEST_BYTES && estimateTextTokens(text) <= budget;
    const content = fits(full) ? full : `${heading}\nUse session_checkpoint recall with ref ${ref} for the complete available text.`;
    if (!fits(content))
        return undefined;
    return { role: "user", content, timestamp: memoryTimestamp(entry.timestamp) };
}
function progressClearBoundaryIndex(branch, markerPrefix, clearRevision) {
    if (!clearRevision)
        return -1;
    const index = branch.findIndex((entry) => {
        if (entry.type !== "custom" || entry.customType !== PROGRESS_COMPACTION_ENTRY
            || typeof entry.data !== "string" || !entry.data.startsWith(markerPrefix))
            return false;
        const [compactionId, revision, extra] = entry.data.slice(markerPrefix.length).split(":");
        return Boolean(compactionId) && revision === clearRevision && extra === undefined;
    });
    return index < 0 ? undefined : index;
}
function compactionCheckpointReferences(previous, branch, evidence, markerPrefix, firstKeptEntryId, historyFloor, clearRevision) {
    let floor = -1;
    if (historyFloor) {
        floor = branch.findIndex((entry) => entry.id === historyFloor);
        if (floor < 0)
            return "";
    }
    // The first recorded post-clear compaction is the earliest safe boundary.
    const clear = progressClearBoundaryIndex(branch, markerPrefix, clearRevision);
    if (clear === undefined)
        return "";
    floor = Math.max(floor, clear);
    const cutoff = branch.findIndex((entry) => entry.id === firstKeptEntryId);
    if (cutoff <= floor)
        return "";
    const heading = "Cited records from the preceding automatic checkpoint. These records precede the new conversation. Verify earlier claims and keep their refs.";
    const refs = [...new Set(previous.match(COMPACTION_REFERENCE_PATTERN) ?? [])].slice(0, COMPACTION_REFERENCE_LIMIT);
    const quoted = [];
    let context = heading;
    for (const ref of refs) {
        const entryId = ref.slice(ref.indexOf(":") + 1);
        const index = branch.findIndex((entry) => entry.id === entryId);
        const entry = branch[index];
        if (index <= floor || index >= cutoff || entry?.type !== "message" || evidence.refForEntry(entry.id) !== ref
            || (entry.message.role !== "user" && entry.message.role !== "assistant"))
            continue;
        const source = visibleEvidence(entry);
        const timestamp = Date.parse(entry.timestamp);
        if (!source || !Number.isFinite(timestamp))
            continue;
        const label = source.role === "user" ? "Direct user ref" : "Historical assistant record ref";
        const notice = sourceRedactionNotice(visibleMessageText(entry.message.content), source.text);
        // Preserve complete records so a byte cut cannot lose a rule's qualifier.
        const text = `${label} ${ref} · ${new Date(timestamp).toISOString()}\n${escapeMemoryBoundary(source.text)}${notice}`;
        const next = `${context}\n\n${text}`;
        if (Buffer.byteLength(next) <= COMPACTION_REFERENCE_BYTES && estimateTextTokens(next) <= COMPACTION_REFERENCE_TOKENS) {
            quoted.push({ index, text });
            context = next;
        }
    }
    return quoted.length ? [heading, ...quoted.sort((left, right) => left.index - right.index).map(({ text }) => text)].join("\n\n") : "";
}
function sourceRedactionNotice(raw, safe) {
    return safe === raw.replace(/\r\n?|[\u0085\u2028\u2029]/g, "\n").trim() ? "" : "\n[Some source text was withheld.]";
}
const CHECKPOINT_STATE_ACTIONS = new Set(["read", "append", "replace", "replace_facts", "read_facts", "edit_fact", "clear"]);
function checkpointStateAction(name, args) {
    if (name === MEMORY_REMEMBER_TOOL_NAME && rememberIntent(args)?.target === "session")
        return "append";
    const action = asRecord(args)["action"];
    return name === SESSION_CHECKPOINT_TOOL_NAME && typeof action === "string" && CHECKPOINT_STATE_ACTIONS.has(action) ? action : undefined;
}
function isSessionMemoryReceipt(message) {
    return message.toolName === SESSION_CHECKPOINT_TOOL_NAME
        || (message.toolName === MEMORY_REMEMBER_TOOL_NAME && asRecord(message.details)["scope"] === "session");
}
function hasCheckpointWrite(branch, revision, end = branch.length) {
    const results = new Map();
    for (let index = end - 1; index >= 0; index -= 1) {
        const entry = branch[index];
        if (entry?.type !== "message")
            continue;
        const message = entry.message;
        if (message.role === "toolResult") {
            if (!message.isError && isSessionMemoryReceipt(message) && asRecord(message.details)["revision"] === revision) {
                results.set(message.toolCallId, message);
            }
            continue;
        }
        if (message.role === "assistant" && results.size && message.content.some((part) => {
            if (part.type !== "toolCall")
                return false;
            const receipt = results.get(part.id);
            if (!receipt || receipt.toolName !== part.name)
                return false;
            const action = checkpointStateAction(part.name, part.arguments);
            if (action === "append")
                return asRecord(receipt.details)["added"] === true;
            const previous = part.arguments?.["revision"];
            return (action === "replace" || action === "replace_facts") && typeof previous === "string" && previous !== revision;
        }))
            return true;
        results.clear();
    }
    return false;
}
function projectSessionMessages(messages, projectedMemory, withdrawnStateEnd, progressRevision) {
    const latestUser = messages.findLastIndex((message) => message.role === "user");
    const historyEnd = Math.max(latestUser, withdrawnStateEnd);
    const omitted = new Set();
    const failed = new Set();
    // Saved progress supplies the current state. Preserve prior failures with
    // retry guidance, active tool calls/results and original recall evidence.
    const project = (message, index) => {
        if (index >= historyEnd)
            return [projectToolResult(message)];
        if (message.role === "toolResult") {
            if (message.toolName === SESSION_CHECKPOINT_TOOL_NAME || message.toolName === MEMORY_REMEMBER_TOOL_NAME) {
                if (omitted.delete(message.toolCallId))
                    return [];
                if (failed.delete(message.toolCallId))
                    return [projectCheckpointFailure(message)];
            }
            return [projectToolResult(message)];
        }
        omitted.clear();
        failed.clear();
        if (message.role !== "assistant")
            return [message];
        const checkpointResults = new Map();
        for (let next = index + 1; next < historyEnd; next += 1) {
            const result = messages[next];
            if (result?.role !== "toolResult")
                break;
            if (result.toolName === SESSION_CHECKPOINT_TOOL_NAME || result.toolName === MEMORY_REMEMBER_TOOL_NAME) {
                checkpointResults.set(result.toolCallId, result);
            }
        }
        const content = message.content.flatMap((part) => {
            if (part.type !== "toolCall")
                return [part];
            const action = checkpointStateAction(part.name, part.arguments);
            const result = checkpointResults.get(part.id);
            if (!action || !result || result.toolName !== part.name || (!result.isError && !isSessionMemoryReceipt(result)))
                return [part];
            // A withdrawal can occur mid-turn. Preserve tool acknowledgements that
            // observe the new disk revision while removing superseded state pairs.
            if (index >= latestUser && !result.isError && asRecord(result.details)["revision"] === progressRevision)
                return [part];
            if (result.isError) {
                failed.add(part.id);
                return [{ ...part, arguments: part.name === MEMORY_REMEMBER_TOOL_NAME ? {} : { action } }];
            }
            omitted.add(part.id);
            return [];
        });
        if (omitted.size === 0 && failed.size === 0)
            return [message];
        return content.length ? [{ ...message, content }] : [];
    };
    const before = new Map();
    const after = new Map();
    for (const item of projectedMemory) {
        const positions = item.before ? before : after;
        const atAnchor = positions.get(item.anchor.index);
        if (atAnchor)
            atAnchor.push(item.message);
        else
            positions.set(item.anchor.index, [item.message]);
    }
    return messages.flatMap((message, index) => [
        ...(before.get(index) ?? []), ...project(message, index), ...(after.get(index) ?? []),
    ]);
}
function projectCheckpointFailure(message) {
    const output = message.content.map((part) => part.type === "text" ? part.text : "").join("\n");
    // Older Pi validation failures can include the full submitted arguments.
    const text = output.startsWith(`Validation failed for tool "${message.toolName}":`)
        ? "Checkpoint validation failed. Check the selected action's inputs and read the current revision before retrying a write."
        : filterMemoryText(output).trim();
    return { ...message, details: undefined, content: [{
                type: "text", text: text || "Checkpoint failed. Read the current progress before retrying a write.",
            }] };
}
function projectToolResult(message) {
    if (message.role !== "toolResult")
        return message;
    const content = message.content.map((part) => {
        if (part.type !== "text")
            return part;
        const text = withoutDuplicateToolPreview(part.text);
        return text === part.text ? part : { ...part, text };
    });
    return content.some((part, index) => part !== message.content[index]) ? { ...message, content } : message;
}
function parseWorkingMemoryMarker(value) {
    const [compactionId, state, revisionHash, floor, extra] = value.split(":", 5);
    if (!compactionId)
        return undefined;
    const validHistory = extra === undefined && (!floor || /^[A-Za-z0-9_-]{1,80}$/.test(floor));
    const history = validHistory && floor ? { historyFloor: floor } : {};
    if (state === "preserved")
        return { compactionId, preserved: true, ...history };
    if (state && /^[a-f0-9]{64}$/.test(state)) {
        return { compactionId, digest: state, ...history,
            ...(validHistory && revisionHash && /^[a-f0-9]{64}$/.test(revisionHash) ? { revisionHash } : {}) };
    }
    return { compactionId, ...history };
}
function checkpointRevisionMatches(memory, saved) {
    return Boolean(saved?.revisionHash && saved.digest === memory.checkpointDigest
        && typeof memory.checkpointRevision === "string" && checkpointRevisionHash(memory.checkpointRevision) === saved.revisionHash);
}
function checkpointForCompaction(memory, compaction, saved) {
    if (!memory.readIssues.includes("directory") && !memory.readIssues.includes("checkpoint.md")) {
        const savedForCurrent = saved !== undefined && saved.compactionId === compaction?.id;
        const matchesCurrent = compaction !== null && compaction !== undefined && memory.checkpointId === encodeURIComponent(compaction.id);
        const hasHeaderlessFile = memory.checkpointId === undefined && typeof memory.checkpointRevision === "string";
        const changedSinceSave = saved?.digest !== undefined && memory.checkpointDigest !== saved.digest
            && (memory.checkpointId === undefined || memory.checkpointId === encodeURIComponent(saved.compactionId));
        if ((saved?.preserved && (savedForCurrent || !matchesCurrent)) || changedSinceSave || hasHeaderlessFile
            || (savedForCurrent && memory.checkpointId === undefined)) {
            return { ...checkpointFromFile(memory, memory.checkpoint), fileSource: true };
        }
        if (compaction && matchesCurrent) {
            return checkpointFromFile(memory, mergeCompactionMemory("", compactionMemoryText(memory.checkpoint, compaction.details)));
        }
    }
    return compaction ? {
        text: boundCheckpoint(mergeCompactionMemory("", compactionMemoryText(compaction.summary, compaction.details))),
        updatedAt: compaction.timestamp,
    } : { text: "" };
}
function checkpointFromFile(memory, text) {
    return { text, ...(memory.checkpointUpdatedAt ? { updatedAt: memory.checkpointUpdatedAt } : {}), ...(!text ? { cleared: true } : {}) };
}
function escapeMemoryBoundary(text) {
    return text.replace(/<(?=\/?(?:summary|previous-summary|conversation)\b)/gi, "&lt;");
}
/**
 * Adds skills resolved outside Pi to what Pi loaded from paths. A name Pi
 * already has keeps its skill — the same first-wins rule Pi applies among its
 * own paths — and the loser is reported the way Pi reports a collision.
 */
function withResolvedSkills(base, resolved) {
    const skills = [...base.skills];
    const diagnostics = [...base.diagnostics];
    for (const skill of resolved) {
        const winner = skills.find((candidate) => candidate.name === skill.name);
        if (winner) {
            diagnostics.push({
                type: "collision",
                message: `name "${skill.name}" collision`,
                path: skill.filePath,
                collision: { resourceType: "skill", name: skill.name, winnerPath: winner.filePath, loserPath: skill.filePath },
            });
            continue;
        }
        skills.push({
            ...skill,
            sourceInfo: createSyntheticSourceInfo(skill.filePath, { source: "local", scope: "user", baseDir: skill.baseDir }),
        });
    }
    return { skills, diagnostics };
}
/**
 * The path to a fork point as a standalone conversation. Labels are bookmarks
 * in the source's tree, so the copy drops them and relinks the path, as Pi's
 * own branch export does. When the source was still waiting on tool calls, each
 * gets a placeholder result: a conversation must answer every tool call before
 * it can continue, and the real results belong to the source.
 */
function forkedBranch(branch, now, source) {
    const entries = [];
    for (const entry of branch) {
        if (entry.type === "label")
            continue;
        entries.push({ ...entry, parentId: entries.at(-1)?.id ?? null });
    }
    if (entries.length === 0)
        return entries;
    const ids = new Set(entries.map((entry) => entry.id));
    for (const call of pendingToolCalls(entries)) {
        const result = {
            role: "toolResult",
            toolCallId: call.id,
            toolName: call.name,
            content: [{ type: "text", text: FORK_PENDING_TOOL_RESULT }],
            isError: false,
            timestamp: now.getTime(),
        };
        entries.push({ type: "message", id: unusedEntryId(ids), parentId: entries.at(-1)?.id ?? null, timestamp: now.toISOString(), message: result });
    }
    // Everything above is inherited context; the child's own transcript starts here.
    entries.push({
        type: "custom",
        customType: FORK_ENTRY_TYPE,
        data: { sessionId: source.sessionId, ...(source.file ? { sessionFile: source.file } : {}) },
        id: unusedEntryId(ids),
        parentId: entries.at(-1)?.id ?? null,
        timestamp: now.toISOString(),
    });
    return entries;
}
function isForkEntry(entry) {
    return entry.type === "custom" && entry.customType === FORK_ENTRY_TYPE;
}
/** Calls of the source's last assistant turn that had no result yet at the fork. */
function pendingToolCalls(entries) {
    const lastAssistant = entries.findLastIndex((entry) => entry.type === "message" && entry.message.role === "assistant");
    const assistant = entries[lastAssistant];
    if (assistant?.type !== "message" || assistant.message.role !== "assistant")
        return [];
    const message = assistant.message;
    if (message.stopReason !== "toolUse")
        return [];
    const answered = new Set();
    for (const entry of entries.slice(lastAssistant + 1)) {
        if (entry.type !== "message")
            continue;
        // Anything but tool results after the call means the source already moved past it.
        if (entry.message.role !== "toolResult")
            return [];
        answered.add(entry.message.toolCallId);
    }
    return message.content.filter((call) => call.type === "toolCall" && !answered.has(call.id));
}
/** Pi's entry id shape: eight hex characters, unique within the transcript. */
function unusedEntryId(used) {
    for (;;) {
        const id = randomUUID().replaceAll("-", "").slice(0, 8);
        if (!used.has(id)) {
            used.add(id);
            return id;
        }
    }
}
function isCompactionControl(message) {
    const { role, customType } = asRecord(message);
    return role === "custom" && (customType === CONTEXT_RESUME_MESSAGE || customType === TOOL_BATCH_BOUNDARY || customType === READ_STALL_NOTICE);
}
function hasCompactionCut(session, needsBoundary) {
    const entries = session.sessionManager.getBranch();
    if (needsBoundary) {
        // Preview the same entry the adapter would append without changing the session.
        const leaf = entries.at(-1);
        entries.push({
            type: "custom_message", id: "", parentId: leaf?.id ?? null, timestamp: leaf?.timestamp ?? "",
            customType: TOOL_BATCH_BOUNDARY, content: TOOL_BATCH_BOUNDARY_TEXT, display: false,
        });
    }
    const previous = getLatestCompactionEntry(entries);
    const start = previous ? Math.max(0, entries.findIndex((entry) => entry.id === previous.firstKeptEntryId)) : 0;
    const cut = findCutPoint(entries, start, entries.length, session.settingsManager.getCompactionSettings().keepRecentTokens);
    return entries.slice(start, cut.firstKeptEntryIndex).some((entry) => entry.type !== "compaction"
        && sessionEntryToContextMessages(entry).some((message) => !isCompactionControl(message)));
}
function toBranchMessage(entry) {
    return { id: entry.id, ...toRuntimeMessage(entry.message) };
}
// Interrupted streams can leave an unfinished tool block in Pi's JSONL.
// Only publish linkable calls. Keep the message and any unlinked result text.
function hasToolField(value) {
    return typeof value === "string" && value.trim().length > 0;
}
function toRuntimeMessage(message) {
    const candidate = asRecord(message);
    const content = Array.isArray(candidate["content"]) ? candidate["content"].map(asRecord) : [];
    const thinking = content.filter((block) => block["type"] === "thinking" && typeof block["thinking"] === "string")
        .map((block) => block["thinking"]).join("\n");
    const toolCalls = content.flatMap((block) => {
        if (block["type"] !== "toolCall" || !hasToolField(block["id"]) || !hasToolField(block["name"]))
            return [];
        return [{ id: block["id"], name: block["name"], input: toolInputText(publishedArticleValue(block["name"], block["arguments"] ?? {})) }];
    });
    return {
        role: typeof candidate["role"] === "string" ? candidate["role"] : "unknown",
        text: messageText(message),
        ...(thinking ? { thinking } : {}),
        ...(toolCalls.length ? { toolCalls } : {}),
        ...(hasToolField(candidate["toolCallId"]) ? { toolCallId: candidate["toolCallId"] } : {}),
        ...(hasToolField(candidate["toolName"]) ? { toolName: candidate["toolName"] } : {}),
        ...(typeof candidate["isError"] === "boolean" ? { isError: candidate["isError"] } : {}),
    };
}
function isNodeError(error) {
    return error instanceof Error && "code" in error;
}
function estimateMessageTokens(message) {
    let prose = messageText(message);
    if (message.role === "compactionSummary" || message.role === "branchSummary")
        prose += message.summary;
    if (message.role === "bashExecution")
        prose += message.output;
    if (message.role === "assistant") {
        for (const block of message.content) {
            if (block.type === "thinking")
                prose += block.thinking;
            if (block.type === "toolCall")
                prose += block.name + JSON.stringify(block.arguments);
        }
    }
    return Math.max(estimateTokens(message), estimateTextTokens(prose));
}
function messageText(message) {
    const candidate = asRecord(message);
    const content = candidate["content"];
    if (typeof content === "string") {
        return content;
    }
    if (!Array.isArray(content)) {
        if (typeof candidate["command"] === "string") {
            return candidate["command"];
        }
        return "";
    }
    return content
        .map((block) => {
        const value = asRecord(block);
        // Tool calls and hidden reasoning have dedicated runtime events. Mixing
        // synthetic markers into assistant prose leaks strings such as
        // `[tool:shell]` into Markdown and persisted history.
        if ((value["type"] === undefined || value["type"] === "text") && typeof value["text"] === "string") {
            return value["text"];
        }
        return "";
    })
        .filter(Boolean)
        .join("\n");
}
function asRecord(value) {
    return typeof value === "object" && value !== null ? value : {};
}
function toError(error) {
    return error instanceof Error ? error : new Error(String(error));
}
//# sourceMappingURL=pi-runtime-adapter.js.map