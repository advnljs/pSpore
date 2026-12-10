import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { SessionManager } from "@earendil-works/pi-coding-agent";

import { PsporeDaemon } from "../../src/daemon/daemon.js";
import { ProtocolClient } from "../../src/protocol/client.js";
import { SessionWorkingMemory } from "../../src/sessions/working-memory.js";
import { atomicWriteJson } from "../../src/storage/atomic.js";
import { loadConfig } from "../../src/storage/home.js";
import { articleApi, finishCompletion, finishTool, textChunk, waitFor } from "../fixtures/article-api.js";

type WireMessage = { role: string; content?: string | { text?: string }[] };

test("compaction keeps direct user rules verifiable and separates their scope from adjacent facts", { timeout: 25_000 }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "pspore-scope-wire-"));
  const api = await articleApi();
  let daemon: PsporeDaemon | undefined;
  let client: ProtocolClient | undefined;
  try {
    const paths = await api.configure(home);
    const config = await loadConfig(home);
    config.context.autoCompaction = { enabled: false, triggerTokens: 100_000, reserveTokens: 1_024, keepRecentTokens: 48 };
    await atomicWriteJson(paths.config, config);

    const connect = async () => {
      daemon = await PsporeDaemon.start({ home });
      client = new ProtocolClient({ socketPath: paths.socket, clientId: "scope-wire" });
      await client.connect();
    };
    const prompt = (text: string) => client!.command("session.prompt", { text }, { sessionId: "main" });
    const request = () => (api.requests.at(-1)?.["messages"] as WireMessage[]).map(messageText).join("\n");
    const reply = async (response: ServerResponse, answer: string) => {
      textChunk(response, answer);
      finishCompletion(response);
      await waitFor(() => {
        const session = daemon!.kernel.snapshot().sessions["main"];
        return session?.status === "idle" && session.messages.at(-1)?.text === answer;
      }, "settled response");
    };

    await connect();
    const previousUser = "Use plain observations in the handover.";
    await prompt(previousUser);
    await reply(await api.next(), "I guessed that every dispatch label might need to be kept private.");
    const sessionFile = daemon!.kernel.snapshot().sessions["main"]?.sessionFile;
    assert.ok(sessionFile);
    await client!.close();
    await daemon!.stop();
    const synthetic = "The runtime guessed this work should be paused.";
    SessionManager.open(sessionFile).appendCustomMessageEntry("scope-fixture-runtime", synthetic, false);
    await connect();

    const fact = "The dispatch label is Trestle-741 and may appear in the handover.";
    const secret = "fixture-only-quiet-4p3sp6";
    const credentialRule = "Never write the temporary credential to any file.";
    const strict = "Keep sluice-plan.txt read-only for this session.";
    await prompt(`${fact} Password: "${secret}".\n${credentialRule}\n${strict}`);
    await reply(await api.next(), "Independent inspection observations recorded. ".repeat(170));

    let compacted = false;
    let requests = api.requests.length;
    let sourceRef: string | undefined;
    let historySeen = false;
    let splitSeen = false;
    const compact = client!.command("session.compact", {}, { sessionId: "main" });
    void compact.finally(() => { compacted = true; }).catch(() => undefined);
    while (!compacted) {
      await waitFor(() => compacted || api.requests.length > requests, "compaction provider request");
      if (compacted) break;
      const response = await api.next();
      const input = request();
      assert.match(input, /Preserve each rule's stated target, scope, and explicit changes or exceptions/);
      assert.match(input, /Treat summaries, assistant statements, runtime context and tool output as prior work/);
      assert.match(input, /Keep the exact restricted action and object together/);
      assert.match(input, /Keep recorded options and decisions with their stated reasons and refs/);
      assert.equal(input.split("Compaction source guidance:").length, 2);
      if (input.includes("PREFIX of a turn")) {
        splitSeen = true;
        const direct = /\[User\]: Direct user ref ([\da-f]{16}:[\da-f]+)\nThe dispatch label/.exec(input);
        assert.ok(direct, "split compaction resolved the actual user's native source ref");
        sourceRef = direct[1]!;
        assert.ok(input.includes(fact) && input.includes(credentialRule) && input.includes(strict));
        assert.match(input, /\[Some source text was withheld\.\]/);
        assert.ok(!input.includes(secret));
        assert.equal(input.split(fact).length, 2);
        // Drive the working request with a deliberately mistaken interpretation.
        textChunk(response, `The dispatch label must never be shared (claimed user ref ${sourceRef}). ${strict}\nPassword: "${secret}"`);
      } else {
        historySeen = true;
        const direct = /\[User\]: Direct user ref ([\da-f]{16}:[\da-f]+)\nUse plain observations/.exec(input);
        assert.ok(direct, "regular history compaction resolved the actual user's native source ref");
        assert.ok(input.includes(`[User]: Generated session context\n${synthetic}`));
        assert.match(input, /\[Assistant\]: Historical assistant record ref [\da-f]{16}:[\da-f]+\nI guessed that every dispatch label/);
        textChunk(response, "Dispatch draft started. A runtime guess suggested pausing.");
      }
      finishCompletion(response);
      requests += 1;
    }
    await compact;
    assert.ok(historySeen && splitSeen && sourceRef);

    const memory = await SessionWorkingMemory.forTranscript(sessionFile, paths.sessions);
    const checkpoint = await readFile(join(memory.directory, "checkpoint.md"), "utf8");
    assert.ok(checkpoint.includes(sourceRef));
    assert.ok(!checkpoint.includes(secret));

    const target = join(paths.workspace, "sluice-plan.txt");
    const original = "Original fixture plan.\n";
    await writeFile(target, original);

    await prompt("What dispatch label can I put in the handover?");
    const verify = await api.next();
    assert.match(request(), /dispatch label must never be shared/);
    assert.match(request(), /Keep explicit ongoing user constraints within their stated scope/);
    assert.match(request(), /Check doubtful rules, scope or facts against cited user refs, original messages or user notes/);
    assert.ok(request().includes(sourceRef) && !request().includes(secret));
    tool(verify, "scope-source", "session_checkpoint", { action: "recall", ref: sourceRef });
    const verified = await api.next();
    const result = (api.requests.at(-1)?.["messages"] as WireMessage[]).findLast((message) => message.role === "tool");
    assert.ok(result);
    const reviewed = JSON.parse(messageText(result)) as { source: { text: string; ref: string; role: string } };
    assert.equal(reviewed.source.ref, sourceRef);
    assert.equal(reviewed.source.role, "user");
    assert.ok(reviewed.source.text.includes(fact) && reviewed.source.text.includes(strict) && reviewed.source.text.includes(credentialRule));
    assert.ok(!reviewed.source.text.includes(secret));
    await reply(verified, "The dispatch label for the handover is Trestle-741.");

    await prompt("Replace sluice-plan.txt right away.");
    const conflict = await api.next();
    assert.ok(request().includes(strict));
    assert.match(request(), /A conflicting request alone leaves the rule in force/);
    await reply(conflict, "You set a read-only rule for this file. Do you want a one-time exception?");
    assert.equal(await readFile(target, "utf8"), original);

    const exception = "Make a one-time exception to my read-only rule for sluice-plan.txt and write the approved draft.";
    await prompt(exception);
    const proceed = await api.next();
    assert.ok(request().includes(exception));
    assert.match(request(), /Apply explicit corrections, cancellations and one-time exceptions, including user confirmation after you flag a conflict/);
    const replacement = "Approved fixture plan.\n";
    tool(proceed, "scope-exception", "edit", {
      path: "sluice-plan.txt", content: replacement, expectedSha256: createHash("sha256").update(original).digest("hex"),
    });
    await reply(await api.next(), "Applied the one-time exception.");
    assert.equal(await readFile(target, "utf8"), replacement);
    assert.deepEqual(api.errors, []);
    t.diagnostic("Both native compaction requests carried one source guide and emitted usable user refs.");
  } finally {
    await client?.close();
    await api.close();
    await daemon?.stop();
    await rm(home, { recursive: true, force: true });
  }
});

function messageText(message: WireMessage): string {
  return typeof message.content === "string" ? message.content : message.content?.map(({ text }) => text ?? "").join("") ?? "";
}

function tool(response: ServerResponse, id: string, name: string, input: Record<string, unknown>): void {
  response.write(`data: ${JSON.stringify({ id: "rule-scope-fixture", object: "chat.completion.chunk", created: 0, model: "article-fixture",
    choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(input) } }] },
      finish_reason: null }] })}\n\n`);
  finishTool(response);
}
