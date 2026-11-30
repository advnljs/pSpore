import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { adoptOnDemandChild } from "../../src/service/on-demand-ownership.js";
import { createAgentStartupDeadline, isStartupProgress } from "../../src/service/on-demand-startup.js";

test("Windows startup extends only for advancing work and keeps an absolute deadline", () => {
  const startup = createAgentStartupDeadline(0, 300, 600);
  const report = (phase: string, at: number, loadedModules?: number) => {
    const message = { type: "pspore:startup-progress", phase, ...(loadedModules === undefined ? {} : { loadedModules }) };
    assert.ok(isStartupProgress(message));
    startup.observe(message, at);
  };
  report("load-modules", 10);
  assert.equal(startup.deadline, 310);
  report("load-modules", 90);
  report("load-modules", 150, 2);
  report("load-modules", 170, 2);
  report("load-modules", 190, 1);
  assert.equal(startup.deadline, 450);
  report("initialize-home", 320, 2);
  report("load-modules", 370, 3);
  report("acquire-lock", 525, 3);
  assert.equal(startup.deadline, 600);
  assert.equal(startup.stage, "acquiring the Agent lock");
  report("publish-endpoint", 601);
  assert.equal(startup.stage, "acquiring the Agent lock");
});

test("a silent Agent cannot revive a lapsed startup or extend it with a heartbeat", () => {
  const startup = createAgentStartupDeadline(1_000, 300, 600);
  assert.equal(isStartupProgress({ type: "pspore:startup-progress", phase: "alive" }), false);
  assert.equal(isStartupProgress({ type: "pspore:startup-progress", phase: "load-modules", loadedModules: Infinity }), false);
  startup.observe({ type: "pspore:startup-progress", phase: "load-modules" }, 1_300);
  assert.equal(startup.deadline, 1_300);
  assert.equal(startup.stage, undefined);
});

test("Agent startup reports real module loading over the owned child channel", { timeout: 10_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "ps-startup-module-"));
  const fixture = join(directory, "fixture.mjs");
  const startupModule = new URL("../../src/service/on-demand-startup.ts", import.meta.url).href;
  const childSource = `
    (async () => {
      const { reportManagedAgentStartup } = await import(process.argv[1]);
      await reportManagedAgentStartup(message => process.send(message), () => {}, async report => {
        const fixture = await import(process.argv[2]);
        if (fixture.value !== 42) process.exitCode = 1;
        report("initialize-home");
        report("publish-endpoint");
      });
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `;
  try {
    await writeFile(fixture, "export const value = 42;\n");
    const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), "-e", childSource, startupModule, pathToFileURL(fixture).href], {
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    const messages: unknown[] = [];
    child.on("message", message => { messages.push(message); });
    assert.deepEqual(await once(child, "exit"), [0, null]);
    assert.deepEqual(messages, [
      { type: "pspore:startup-progress", phase: "load-modules" },
      { type: "pspore:startup-progress", phase: "initialize-home", loadedModules: 1 },
      { type: "pspore:startup-progress", phase: "publish-endpoint", loadedModules: 1 },
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("late progress cannot substitute for the child's adoption acknowledgement", { timeout: 5_000 }, async () => {
  const child = spawn(process.execPath, ["-e", `
    process.once("message", message => {
      if (message !== "pspore:startup-adopt") process.exit(1);
      process.send({type: "pspore:startup-progress", phase: "publish-endpoint", loadedModules: 10});
      process.send("pspore:startup-adopted");
      process.disconnect();
    });
  `], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const exit = once(child, "exit");
  try {
    await adoptOnDemandChild(child, AbortSignal.timeout(2_500));
    assert.deepEqual(await exit, [0, null]);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exit;
  }
});
