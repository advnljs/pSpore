import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";

import { RESTORED_ROOT_SESSIONS } from "../../src/application/agent-application.js";
import { PsporeDaemon } from "../../src/daemon/daemon.js";
import { validateEventEnvelope, validateServerHello } from "../../src/desktop/validation.js";
import type { SessionView, TranscriptPage } from "../../src/domain/runtime.js";
import { ProtocolClient } from "../../src/protocol/client.js";
import { articleApi } from "../fixtures/article-api.js";

test("incomplete tool calls cannot block desktop startup or opening older Pi histories", async () => {
  const home = await mkdtemp(join(tmpdir(), "pspore-history-"));
  const api = await articleApi();
  let daemon: PsporeDaemon | undefined;
  let client: ProtocolClient | undefined;
  try {
    const paths = await api.configure(home);
    const sessions = Array.from({ length: RESTORED_ROOT_SESSIONS + 1 }, (_, index) => {
      const manager = SessionManager.create(paths.workspace, paths.sessions);
      manager.appendThinkingLevelChange("off");
      const at = new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString();
      if (index === 0 || index === RESTORED_ROOT_SESSIONS) {
        for (let turn = 0; turn < 57; turn++) manager.appendMessage(fauxAssistantMessage("Earlier message"));
        manager.appendMessage(fauxAssistantMessage([
          fauxToolCall("read", {}, { id: "" }),
          fauxText("Before interruption"),
          fauxToolCall("", {}, { id: "partial" }),
          fauxToolCall("list", {}, { id: "valid" }),
        ], { stopReason: "aborted" }));
        manager.appendMessage({ role: "toolResult", toolCallId: "", toolName: "", isError: true,
          content: [{ type: "text", text: "Unlinked result" }], timestamp: Date.now() });
        manager.appendMessage({ role: "toolResult", toolCallId: "valid", toolName: "list", isError: false,
          content: [{ type: "text", text: "Linked result" }], timestamp: Date.now() });
      } else {
        manager.appendMessage(fauxAssistantMessage("Other conversation"));
      }
      return { id: `session-history-${index}`, title: `History ${index}`, titleSource: "user", cwd: paths.workspace,
        sessionFile: manager.getSessionFile()!, createdAt: at, updatedAt: at };
    });
    await writeFile(paths.sessionCatalog, JSON.stringify({ version: 1, sessions }), { mode: 0o600 });
    const recent = sessions.at(-1)!;
    const older = sessions[0]!;
    const original = await readFile(older.sessionFile, "utf8");
    daemon = await PsporeDaemon.start({ home });
    client = new ProtocolClient({ socketPath: paths.socket, clientId: "tool-history" });
    const hello = await client.connect();
    const messages = hello.snapshot.sessions[recent.id]!.messages;
    assert.deepEqual(validateServerHello(hello), hello);
    assert.equal(messages.length, 60);
    assert.equal(messages[57]?.text, "Before interruption");
    assert.deepEqual(messages[57]?.toolCalls, [{ id: "valid", name: "list", input: "{}" }]);
    assert.equal(messages[58]?.toolCallId, undefined);
    assert.equal(messages[58]?.toolName, undefined);
    assert.equal(messages[58]?.text, "Unlinked result");
    assert.equal(messages[58]?.isError, true);
    assert.equal(messages[59]?.toolCallId, "valid");
    assert.equal(messages[59]?.toolName, "list");
    assert.equal(hello.snapshot.sessions[older.id]?.dormant, true);

    const events: unknown[] = [];
    client.subscribe((event) => events.push(event));
    const opened = await client.command<SessionView>("session.open", {}, { sessionId: older.id });
    assert.ok(events.map(validateEventEnvelope).some((event) => event.type === "session.snapshot"));
    assert.deepEqual(opened.messages[57]?.toolCalls, messages[57]?.toolCalls);
    const page = await client.command<TranscriptPage>("session.transcript", { from: 57, limit: 3 }, { sessionId: older.id });
    assert.deepEqual(page.messages, opened.messages.slice(57));
    assert.ok(await readFile(older.sessionFile, "utf8") === original);
    assert.equal(api.requests.length, 0);
  } finally {
    await client?.close();
    await daemon?.stop();
    await api.close();
    await rm(home, { recursive: true, force: true });
  }
});
