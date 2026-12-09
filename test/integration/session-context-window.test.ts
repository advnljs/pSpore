import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { PsporeDaemon } from "../../src/daemon/daemon.js";
import type { RootSessionMetadata, SessionView } from "../../src/domain/runtime.js";
import { ProtocolClient } from "../../src/protocol/client.js";
import { atomicWriteJson } from "../../src/storage/atomic.js";
import { loadConfig } from "../../src/storage/home.js";
import { articleApi, waitFor } from "../fixtures/article-api.js";

test("a session's context window cap drives its usage window and compaction threshold, persists, and can follow the model again", { timeout: 30_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "pspore-context-window-"));
  const api = await articleApi();
  let daemon: PsporeDaemon | undefined;
  let client: ProtocolClient | undefined;
  try {
    const paths = await api.configure(home);
    const config = await loadConfig(home);
    config.context.autoCompaction = { enabled: true, triggerTokens: 900_000, reserveTokens: 4_096, keepRecentTokens: 2_000 };
    await atomicWriteJson(paths.config, config);
    const start = async (): Promise<void> => {
      daemon = await PsporeDaemon.start({ home });
      client = new ProtocolClient({ socketPath: paths.socket, clientId: "context-window-test" });
      await client.connect();
    };
    const context = () => daemon!.kernel.snapshot().sessions["main"]?.context;
    await start();
    // Opening the session gives it a model, and so a context usage entry.
    await client!.command<SessionView>("session.snapshot", {}, { sessionId: "main" });
    await waitFor(() => context() !== undefined, "initial context usage");
    const modelWindow = context()!.window;
    assert.ok(modelWindow > 40_000, `fixture model window ${modelWindow} leaves room for a cap`);
    assert.equal(context()!.modelWindow, undefined);
    assert.equal(context()!.triggerTokens, modelWindow - 4_096);

    const capped = await client!.command<RootSessionMetadata>("session.context-window", { tokens: 40_000 }, { sessionId: "main" });
    assert.equal(capped.contextWindow, 40_000);
    await waitFor(() => context()?.window === 40_000, "capped window");
    assert.equal(context()!.modelWindow, modelWindow);
    assert.equal(context()!.triggerTokens, 40_000 - 4_096, "automatic compaction starts below the cap");
    assert.equal(daemon!.kernel.snapshot().sessions["main"]?.rootSession?.contextWindow, 40_000);

    // A cap above the model's own window never widens it.
    await client!.command("session.context-window", { tokens: modelWindow + 50_000 }, { sessionId: "main" });
    await waitFor(() => context()?.window === modelWindow, "cap above the model window");
    assert.equal(context()!.modelWindow, undefined);

    for (const tokens of [1_000, 32_767, 10_000_001, 40_000.5, "40000"]) {
      await assert.rejects(client!.command("session.context-window", { tokens }, { sessionId: "main" }), /payload\.tokens/);
    }
    await assert.rejects(client!.command("session.context-window", {}, { sessionId: "main" }));

    await client!.command("session.context-window", { tokens: 40_000 }, { sessionId: "main" });
    await client!.close();
    client = undefined;
    await daemon!.stop();
    daemon = undefined;

    // The cap is stored with the session and survives a restart.
    await start();
    await client!.command<SessionView>("session.snapshot", {}, { sessionId: "main" });
    await waitFor(() => context()?.window === 40_000, "cap after restart");
    assert.equal(daemon!.kernel.snapshot().sessions["main"]?.rootSession?.contextWindow, 40_000);

    const cleared = await client!.command<RootSessionMetadata>("session.context-window", { tokens: null }, { sessionId: "main" });
    assert.equal(cleared.contextWindow, undefined);
    await waitFor(() => context()?.window === modelWindow, "window follows the model again");
    assert.equal(context()!.modelWindow, undefined);
    assert.equal(daemon!.kernel.snapshot().sessions["main"]?.rootSession?.contextWindow, undefined);
  } finally {
    await client?.close();
    await daemon?.stop();
    await api.close();
    await rm(home, { recursive: true, force: true });
  }
});
