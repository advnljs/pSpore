import { once } from "node:events";
import { appendFileSync, existsSync } from "node:fs";

if (!process.send) throw new Error("Expected the validator child IPC channel");

process.on("message", ({ id, model }) => {
  appendFileSync(process.env.PSPORE_TEST_VALIDATION_LOG, JSON.stringify({ id, model, pid: process.pid }) + "\n");
  if (model === "fixture-crash") process.exit(23);
  if (model === "fixture-delayed") {
    const wait = setInterval(() => {
      if (existsSync(process.env.PSPORE_TEST_VALIDATION_RELEASE)) {
        clearInterval(wait);
        process.send({ id, ok: true, found: true });
      }
    }, 10);
    return;
  }
  if (model !== "fixture-wait") process.send({ id, ok: true, found: model !== "fixture-missing" });
});

// Replace the child module during the test without needing compiled artifacts.
await once(process, "disconnect");
process.exit(0);
