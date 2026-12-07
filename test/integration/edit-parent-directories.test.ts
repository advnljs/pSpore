import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { PsporeDaemon } from "../../src/daemon/daemon.js";
import { ProtocolClient } from "../../src/protocol/client.js";
import { atomicWriteJson } from "../../src/storage/atomic.js";
import { loadConfig, type PsporePaths } from "../../src/storage/home.js";
import { articleApi, finishCompletion, finishTool, textChunk, waitFor } from "../fixtures/article-api.js";

type EditInput = { path: string; content: string; expectedSha256: string };

test("edit creates missing workspace parents and reports the result to the user", { timeout: 20_000 }, async () => {
  await withEditDaemon(async ({ paths, edit }) => {
    await edit(newFile("reports/drafts/new.txt"), /Updated .*new\.txt/, "I created the synthetic report.");
    assert.equal(await readFile(join(paths.workspace, "reports", "drafts", "new.txt"), "utf8"), "synthetic report\n");
  });
});

test("edit rejects denied and invalid directories and still returns actionable results", { timeout: 20_000 }, async () => {
  await withEditDaemon(async ({ paths, edit, daemon }) => {
    await edit(newFile("restricted/more/new.txt"), /Denied by pSpore policy/, "The directory is restricted.");
    await assert.rejects(stat(join(paths.workspace, "restricted")), { code: "ENOENT" });
    assert.deepEqual(Object.values(daemon.kernel.snapshot().approvals), []);

    await writeFile(join(paths.workspace, "ordinary.txt"), "Existing file.\n");
    await edit(newFile("ordinary.txt/child/new.txt"), /Cannot resolve edit target/, "The requested parent is a file.");
    assert.equal(await readFile(join(paths.workspace, "ordinary.txt"), "utf8"), "Existing file.\n");

    await edit(
      { ...newFile("absent/more/new.txt"), expectedSha256: "f".repeat(64) },
      /Edit conflict .*current missing/,
      "The destination does not exist. I can create it as a new file.",
    );
    await assert.rejects(stat(join(paths.workspace, "absent")), { code: "ENOENT" });
  }, async (paths) => {
    const config = await loadConfig(paths.home);
    const root = await realpath(paths.workspace);
    config.permissions.rules = [
      { capability: "fs.write", effect: "allow", target: join(root, "restricted", "more", "new.txt") },
      { capability: "fs.write", effect: "deny", target: join(root, "restricted") },
    ];
    await atomicWriteJson(paths.config, config);
  });
});

test("a file-only allow cannot create missing parents in deny mode", { timeout: 20_000 }, async () => {
  await withEditDaemon(async ({ paths, edit }) => {
    await edit(newFile("file-only/more/new.txt"), /Denied by pSpore policy/, "The parent directories are not permitted.");
    await assert.rejects(stat(join(paths.workspace, "file-only")), { code: "ENOENT" });
    await edit(newFile("allowed/more/new.txt"), /Updated .*new\.txt/, "I created the report in the permitted directories.");
    assert.equal(await readFile(join(paths.workspace, "allowed", "more", "new.txt"), "utf8"), "synthetic report\n");
  }, async (paths) => {
    const config = await loadConfig(paths.home);
    const root = await realpath(paths.workspace);
    config.permissions.mode = "deny";
    config.permissions.rules = [
      { capability: "fs.write", effect: "allow", target: join(root, "file-only", "more", "new.txt") },
      ...["allowed", join("allowed", "more"), join("allowed", "more", "new.txt")].map(
        (path) => ({ capability: "fs.write" as const, effect: "allow" as const, target: join(root, path) }),
      ),
    ];
    await atomicWriteJson(paths.config, config);
  });
});

test("edit resolves linked parents before approval and refuses a changed destination", { timeout: 25_000 }, async () => {
  await withEditDaemon(async ({ paths, edit, approve }) => {
    const outside = join(paths.home, "external");
    await mkdir(outside);
    const approvedRoot = await realpath(outside);
    const linkPath = join(paths.workspace, "linked");
    const linkType = process.platform === "win32" ? "junction" : "dir";
    await symlink(outside, linkPath, linkType);

    await edit(newFile("linked/refused/more/new.txt"), /Approval denied/, "I left the external folder untouched.",
      () => approve(join(approvedRoot, "refused", "more", "new.txt"), false));
    await assert.rejects(stat(join(outside, "refused")), { code: "ENOENT" });

    await edit(newFile("linked/allowed/more/new.txt"), /Updated .*new\.txt/, "I created the report in the approved folder.",
      () => approve(join(approvedRoot, "allowed", "more", "new.txt"), true));
    assert.equal(await readFile(join(outside, "allowed", "more", "new.txt"), "utf8"), "synthetic report\n");

    const other = join(paths.home, "alternate");
    await mkdir(other);
    await edit(newFile("linked/changed/more/new.txt"), /Edit target changed/, "The destination changed, so I did not write.",
      () => approve(join(approvedRoot, "changed", "more", "new.txt"), true, async () => {
        await rename(linkPath, join(paths.workspace, "old-link"));
        await symlink(other, linkPath, linkType);
      }));
    await assert.rejects(stat(join(outside, "changed")), { code: "ENOENT" });
    await assert.rejects(stat(join(other, "changed")), { code: "ENOENT" });
  });
});

function newFile(path: string): EditInput {
  return { path, content: "synthetic report\n", expectedSha256: "missing" };
}

async function withEditDaemon(
  run: (fixture: {
    paths: PsporePaths;
    daemon: PsporeDaemon;
    edit: (input: EditInput, expectedToolResult: RegExp, answer: string, atApproval?: () => Promise<void>) => Promise<void>;
    approve: (target: string, approved: boolean, beforeResolve?: () => Promise<void>) => Promise<void>;
  }) => Promise<void>,
  configure?: (paths: PsporePaths) => Promise<void>,
): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), "pspore-edit-parent-"));
  const api = await articleApi();
  let daemon: PsporeDaemon | undefined;
  let client: ProtocolClient | undefined;
  try {
    const paths = await api.configure(home);
    await configure?.(paths);
    const activeDaemon = daemon = await PsporeDaemon.start({ home });
    const connected = client = new ProtocolClient({ socketPath: paths.socket, clientId: "edit-parent" });
    await connected.connect();

    const approve = async (target: string, approved: boolean, beforeResolve?: () => Promise<void>) => {
      const pending = () => Object.values(activeDaemon.kernel.snapshot().approvals).find((item) => item.canonicalTarget === target);
      await waitFor(() => pending() !== undefined, "approval for " + target);
      const request = pending();
      assert.ok(request);
      assert.equal(request.capability, "fs.write");
      assert.ok(request.riskReasons.includes("target is outside the configured workspace"));
      assert.match(request.display.summary, /creates missing parent directories/);
      await beforeResolve?.();
      await connected.command("approval.resolve", { approvalId: request.id, approved, scope: "once" });
    };

    const edit = async (input: EditInput, expectedToolResult: RegExp, answer: string, atApproval?: () => Promise<void>) => {
      const requestsAtStart = api.requests.length;
      let unsubscribe = () => {};
      const settled = new Promise<undefined>((resolve) => {
        unsubscribe = connected.subscribe((event) => {
          if (event.type === "run.settled") resolve(undefined);
        });
      });
      try {
        await connected.command("session.prompt", { text: `Edit the synthetic report at ${input.path}.` }, { sessionId: "main" });
        editCall(await api.next(), `edit-${requestsAtStart}`, input);
        await atApproval?.();
        const continuation = await Promise.race([settled, api.next()]);
        assert.ok(continuation, "the tool result must reach the model before the turn settles");
        const messages = api.requests[requestsAtStart + 1]?.["messages"];
        assert.ok(Array.isArray(messages));
        const toolResult = messages.findLast((message) => message.role === "tool");
        assert.match(JSON.stringify(toolResult), expectedToolResult);
        textChunk(continuation, answer);
        finishCompletion(continuation);
        await settled;
        const state = activeDaemon.kernel.snapshot().sessions["main"];
        assert.equal(state?.status, "idle");
        assert.equal(state?.messages.at(-1)?.text, answer);
      } finally {
        unsubscribe();
      }
    };

    await run({ paths, daemon, edit, approve });
    assert.deepEqual(api.errors, []);
  } finally {
    await client?.close();
    await api.close();
    await daemon?.stop();
    await rm(home, { recursive: true, force: true });
  }
}

function editCall(response: ServerResponse, id: string, input: EditInput): void {
  response.write(`data: ${JSON.stringify({
    id: "chatcmpl-article-fixture", object: "chat.completion.chunk", created: 0, model: "article-fixture",
    choices: [{
      index: 0,
      delta: { tool_calls: [{ index: 0, id, type: "function",
        function: { name: "edit", arguments: JSON.stringify(input) } }] },
      finish_reason: null,
    }],
  })}\n\n`);
  finishTool(response);
}
