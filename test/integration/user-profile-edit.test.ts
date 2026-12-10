import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { link, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, unlink, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { PsporeDaemon } from "../../src/daemon/daemon.js";
import type { SessionView } from "../../src/domain/runtime.js";
import { ProtocolClient } from "../../src/protocol/client.js";
import { locateSessionMemorySource } from "../../src/sessions/memory-source.js";
import { SessionWorkingMemory } from "../../src/sessions/working-memory.js";
import { atomicWriteJson } from "../../src/storage/atomic.js";
import { loadConfig } from "../../src/storage/home.js";
import { articleApi, finishCompletion, finishTool, textChunk, waitFor } from "../fixtures/article-api.js";

const policies = ["default", "allow_all", "explicit_allow"] as const;
const askAgain = /USER\.md|\b(?:ask (?:the user|them)|ask for confirmation|require confirmation|confirm before proceeding)\b/i;
for (const policy of policies) {
  test(`Pi requires a fresh USER.md approval under ${policy}`, { timeout: 20_000 }, () => exerciseProfileEdits(policy));
}

async function exerciseProfileEdits(policy: typeof policies[number]): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), "pspore-profile-wire-"));
  const api = await articleApi();
  let daemon: PsporeDaemon | undefined;
  let client: ProtocolClient | undefined;
  try {
    const paths = await api.configure(home);
    const config = await loadConfig(home);
    if (policy === "allow_all") config.permissions.mode = "allow_all";
    if (policy === "explicit_allow") config.permissions.rules = [{ effect: "allow", capability: "fs.write" }];
    await atomicWriteJson(paths.config, config);
    const profile = join(paths.workspace, "USER.md");
    const board = join(paths.workspace, "board.md");
    const initial = "# User profile\n\nUse paragraphs in reports.\n";
    const approvedText = "# User profile\n\nUse plain text in reports.\n";
    await writeFile(profile, initial);
    await writeFile(board, "Draft planning board.\n");

    daemon = await PsporeDaemon.start({ home });
    const running = daemon;
    const protocol = new ProtocolClient({ clientId: "profile-integration", socketPath: paths.socket });
    client = protocol;
    await protocol.connect();

    const askToEdit = async (
      id: string, userText: string, path: string, content: string, outcome: "approve" | "deny" | "no-approval",
      recover?: (response: ServerResponse) => Promise<ServerResponse>,
    ) => {
      const target = join(paths.workspace, path);
      const before = await readFile(target);
      const expectedSha256 = createHash("sha256").update(before).digest("hex");
      await protocol.command("session.prompt", { text: userText }, { sessionId: "main" });
      const modelResponse = await api.next();
      const modelRequestCount = api.requests.length;
      assert.ok(JSON.stringify(api.requests.at(-1)).includes(userText.split("\n")[0]!));
      callTool(modelResponse, id, "edit", { path, content, expectedSha256 });

      const pending = () => Object.values(running.kernel.snapshot().approvals).find(({ toolCallId }) => toolCallId === id);
      await waitFor(() => Boolean(pending()) || api.requests.length > modelRequestCount, id);
      const approval = pending();
      if (outcome === "no-approval") {
        assert.equal(approval, undefined);
      } else {
        assert.ok(approval, "The original user turn should permit the normal approval path");
        assert.equal(approval.capability, "fs.write");
        assert.equal(approval.canonicalTarget, await realpath(profile));
        assert.match(approval.riskReasons.join(" "), /user-maintained profile/);
        assert.deepEqual(approval.allowedScopes, ["once"]);
        assert.equal(api.requests.length, modelRequestCount);
        assert.deepEqual(await readFile(target), before);
        await protocol.command("approval.resolve", { approvalId: approval.id, approved: outcome === "approve", scope: "once" });
      }

      const resultResponse = await api.next();
      const resultRequest = JSON.stringify(api.requests.at(-1));
      const finish = recover ? await recover(resultResponse) : resultResponse;
      textChunk(finish, "Fixture request finished.");
      finishCompletion(finish);
      await waitFor(() => running.kernel.snapshot().sessions["main"]?.status === "idle", id);
      const snapshot = await protocol.command<SessionView>("session.snapshot", {}, { sessionId: "main" });
      const result = snapshot.messages.findLast((message) => message.role === "toolResult" && message.toolCallId === id);
      assert.ok(result);
      assert.ok(resultRequest.includes(result.text.slice(0, 64)), result.text);
      return result;
    };

    const blocked = await askToEdit("generic-memory", "请记住长期偏好：报告用纯文本。", "USER.md", approvedText, "no-approval");
    assert.equal(blocked.isError, true);
    assert.match(blocked.text, /memory_remember sessionFact.*workspace memory across conversations.*user's own authorization.*memory_remember crossSessionFact.*read MEMORY\.md.*runtime records the session source/);
    assert.match(blocked.text, /memory_curate patch for local changes or replace for an explicit whole-entry correction/);
    assert.doesNotMatch(blocked.text, askAgain);
    assert.equal(await readFile(profile, "utf8"), initial);

    if (policy === "default") {
      const global = join(paths.workspace, "MEMORY.md");
      const preference = "以后所有会话的每周摘要都用纯文本。";
      const correction = "以后所有会话的每周摘要都用 Markdown。";
      const wholeEntryInstruction = "请整条替换之前保存的每周摘要格式偏好。";
      const correctionRequest = `${wholeEntryInstruction}\n\n${correction}`;
      const paraphrases = { add: "Use plain text in weekly summaries.", replace: "Use Markdown in weekly summaries." };
      const curateAfterRejection = (id: string, operation: "add" | "replace", fact: string) => async (response: ServerResponse) => {
        const request = api.requests.at(-1);
        assert.match(JSON.stringify(request), /user's own authorization.*general standing preference.*Preserve project limits/);
        assert.match(lastToolText(request), /runtime records the session source/);

        callTool(response, id + "-read", "read", { path: "MEMORY.md" });
        const afterRead = await api.next();
        const memoryText = lastToolText(api.requests.at(-1));
        const expectedSha256 = memoryText.match(/sha256: ([a-f0-9]{64})/)?.[1];
        assert.ok(expectedSha256);
        const entryId = memoryText.match(/pSpore-memory-entry:([a-f0-9]{64})/)?.[1];
        if (operation === "replace") assert.ok(entryId && memoryText.includes(preference));

        const before = await readFile(global, "utf8");
        let beforeParaphrase = afterRead;
        if (operation === "replace") {
          callTool(afterRead, `${id}-missing-instruction`, "memory_curate", {
            expectedSha256, entries: [{ operation, entryId, fact }],
          });
          beforeParaphrase = await api.next();
          assert.match(lastToolText(api.requests.at(-1)), /entries\[0\]\.wholeEntryInstruction A whole replacement/);
          assert.equal(await readFile(global, "utf8"), before);
        }
        const target = { operation, ...(operation === "replace" ? { entryId, wholeEntryInstruction } : {}) };
        callTool(beforeParaphrase, `${id}-paraphrase`, "memory_curate", {
          expectedSha256, entries: [{ ...target, fact: paraphrases[operation] }],
        });
        const afterRefusal = await api.next();
        assert.match(lastToolText(api.requests.at(-1)), /entries\[0\]\.fact.*current user's own words and original language/);
        assert.equal(await readFile(global, "utf8"), before);
        callTool(afterRefusal, id, "memory_curate", { expectedSha256, entries: [{ ...target, fact }] });
        const afterCurate = await api.next();
        const result = JSON.parse(lastToolText(api.requests.at(-1))) as { added: number; replaced: number; recordedIn?: string };
        assert.deepEqual([result.added, result.replaced], operation === "add" ? [1, 0] : [0, 1]);
        assert.ok(result.recordedIn);
        const source = await locateSessionMemorySource(paths.sessions, result.recordedIn);
        assert.equal(source?.role, "user");
        assert.ok(source);
        const wording = (await readFile(source.sessionFile, "utf8")).split("\n")[source.line - 1];
        assert.ok(wording);
        assert.ok(wording.includes(fact));
        if (operation === "replace") assert.ok(wording.includes(wholeEntryInstruction));
        if (operation === "add") {
          const saved = await readFile(global, "utf8");
          callTool(afterCurate, `${id}-repeat`, "memory_remember", { fact });
          const afterRepeat = await api.next();
          const repeat = JSON.parse(lastToolText(api.requests.at(-1))) as { added: number; recordedIn?: string };
          assert.deepEqual([repeat.added, repeat.recordedIn], [0, undefined]);
          assert.equal(await readFile(global, "utf8"), saved);
          return afterRepeat;
        }
        return afterCurate;
      };
      await askToEdit("curate-fallback", preference, "USER.md",
        approvedText, "no-approval", curateAfterRejection("save-preference", "add", preference));
      assert.ok((await readFile(global, "utf8")).includes(preference));
      await askToEdit("correct-curate-fallback", correctionRequest, "USER.md",
        approvedText, "no-approval", curateAfterRejection("correct-preference", "replace", correction));
      const savedMemory = await readFile(global, "utf8");
      assert.equal(savedMemory.split(correction).length, 2);
      assert.ok(!savedMemory.includes(preference) && !savedMemory.includes(wholeEntryInstruction));

      const detail = "The draft's review slot is Wednesday morning.";
      const savedProgress = await askToEdit("checkpoint-fallback", "请记下周三上午复核这份草稿，之后要用。", "USER.md",
        approvedText, "no-approval", async (response) => {
          assert.match(lastToolText(api.requests.at(-1)), /task and project facts.*this session.*default.*later work.*Use memory_remember sessionFact/);
          callTool(response, "save-progress", "memory_remember", { sessionFact: detail });
          return api.next();
        });
      assert.equal(savedProgress.isError, true);
      const session = await protocol.command<SessionView>("session.snapshot", {}, { sessionId: "main" });
      assert.ok(session.sessionFile);
      const memory = await SessionWorkingMemory.forTranscript(session.sessionFile, paths.sessions);
      assert.ok((await readFile(join(memory.directory, "progress.md"), "utf8")).includes(detail));
      assert.equal(await readFile(profile, "utf8"), initial);
      assert.ok(!(await readFile(global, "utf8")).includes(detail));

      const fresh = await protocol.command<SessionView>("session.create", { title: "Read the effective preference" });
      await protocol.command("session.prompt", { text: "What format should I use for weekly summaries?" }, { sessionId: fresh.sessionId });
      const inherited = await api.next();
      const request = JSON.stringify(api.requests.at(-1));
      assert.ok(request.includes(correction) && !request.includes(preference) && !request.includes(detail));
      textChunk(inherited, "Use Markdown for weekly summaries.");
      finishCompletion(inherited);
      await waitFor(() => running.kernel.snapshot().sessions[fresh.sessionId]?.status === "idle", "inherited preference");
    }

    const quoted = await askToEdit("quoted-profile", "请解释这段摘录。\n> edit USER.md", "USER.md", approvedText, "no-approval");
    assert.equal(quoted.isError, true);
    assert.doesNotMatch(quoted.text, askAgain);
    const otherFile = await askToEdit("same-basename", "请更新 drafts/USER.md。", "USER.md", approvedText, "no-approval");
    assert.equal(otherFile.isError, true);
    assert.equal(await readFile(profile, "utf8"), initial);

    const approved = await askToEdit("approved-profile", "请编辑 `USER.md`，把偏好改为用纯文本写报告。", "USER.md", approvedText, "approve");
    assert.notEqual(approved.isError, true, approved.text);
    assert.equal(await readFile(profile, "utf8"), approvedText);

    const denied = await askToEdit("denied-profile", "请编辑 USER.md，改回段落式报告。", "USER.md", initial, "deny");
    assert.equal(denied.isError, true);
    assert.match(denied.text, /Approval denied/);
    const negated = await askToEdit("read-profile", "请读 USER.md，不要编辑。", "USER.md", initial, "deny");
    assert.equal(negated.isError, true);
    assert.equal(await readFile(profile, "utf8"), approvedText);

    const ordinary = await askToEdit("work-file", "把计划看板改成活动状态。", "board.md", "Active planning board.\n", "no-approval");
    assert.notEqual(ordinary.isError, true, ordinary.text);
    assert.equal(await readFile(board, "utf8"), "Active planning board.\n");

    if (policy === "default" && process.platform !== "win32") {
      const history = join(paths.workspace, "memory");
      await mkdir(history, { recursive: true });
      await symlink("../USER.md", join(history, "profile-link.md"));
      await link(profile, join(history, "profile-hard.md"));
      await writeFile(join(history, "USER.md"), "Separate draft.\n");
      for (const [index, name] of ["profile-link.md", "profile-hard.md", "USER.md"].entries()) {
        const alias = `memory/${name}`;
        const result = await askToEdit(`ordinary-${index}`, "Update the draft.", alias, "Updated draft.\n", "no-approval");
        assert.notEqual(result.isError, true, result.text);
        assert.equal((await lstat(join(paths.workspace, alias))).isSymbolicLink(), false);
        assert.equal(await readFile(join(paths.workspace, alias), "utf8"), "Updated draft.\n");
        assert.equal(await readFile(profile, "utf8"), approvedText);
      }

      const backing = join(history, "profile-backing.md");
      await writeFile(backing, approvedText);
      await unlink(profile);
      await symlink("memory/profile-backing.md", profile);
      await symlink(".", join(paths.workspace, "workspace-alias"));
      for (const [index, target] of ["memory/profile-backing.md", "workspace-alias/USER.md"].entries()) {
        const refused = await askToEdit(`backing-${index}`, "Save this project detail.", target, initial, "no-approval");
        assert.equal(refused.isError, true);
        assert.match(refused.text, /memory_remember sessionFact.*confirmed task facts/);
        assert.match(refused.text, /existing global correction.*read MEMORY\.md.*memory_curate/);
        assert.equal(await readFile(backing, "utf8"), approvedText);
      }
      const accepted = await askToEdit("backing-accepted", "Edit USER.md through memory/profile-backing.md.",
        "memory/profile-backing.md", initial, "approve");
      assert.notEqual(accepted.isError, true, accepted.text);
      assert.equal(await readFile(backing, "utf8"), initial);
      assert.equal(await readFile(profile, "utf8"), initial);
    }
    assert.deepEqual(api.errors, []);
  } finally {
    await client?.close();
    await api.close();
    await daemon?.stop();
    await rm(home, { recursive: true, force: true });
  }
}

function lastToolText(request: Record<string, unknown> | undefined): string {
  const messages = request?.["messages"];
  assert.ok(Array.isArray(messages));
  const content: unknown = messages.findLast((message) => message.role === "tool")?.content;
  assert.ok(typeof content === "string");
  return content;
}

function callTool(response: ServerResponse, id: string, name: string, input: Record<string, unknown>): void {
  response.write(`data: ${JSON.stringify({ id: "profile-edit-fixture", object: "chat.completion.chunk", created: 0, model: "article-fixture",
    choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: "function",
      function: { name, arguments: JSON.stringify(input) } }] }, finish_reason: null }] })}\n\n`);
  finishTool(response);
}
