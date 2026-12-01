import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";

import { modelValidatorIdleMs, type ModelValidationRequest, type ModelValidationResponse, type ModelValidator } from "./llm-model-validation.js";

const entry = fileURLToPath(new URL("./llm-model-validator-child.js", import.meta.url));
const DEFAULT_VALIDATION_MS = 90_000;

interface IdleDeadline {
  wallDeadline: number;
  elapsedDeadline: number;
}

interface PendingValidation {
  id: number;
  deadline: number;
  idleDeadline: IdleDeadline;
  timer: NodeJS.Timeout;
  resolve: (found: boolean) => void;
  reject: (error: Error) => void;
}

interface ValidatorProcess {
  child: ChildProcess;
  terminated: Promise<void>;
  pending?: PendingValidation;
  idle?: IdleDeadline & { timer: NodeJS.Timeout };
  shutdown?: Error;
}

/** Reuse the SDK import only while desktop settings are being edited. */
export function createProcessModelValidator(
  launch: { executable: string; environment?: NodeJS.ProcessEnv },
  timing: { validationMs?: number; idleMs?: number; idleClock?: () => number } = {},
): { validate: ModelValidator; close: () => Promise<void> } {
  const validationMs = timing.validationMs ?? DEFAULT_VALIDATION_MS;
  const idleMs = timing.idleMs ?? modelValidatorIdleMs;
  const idleClock = timing.idleClock ?? Date.now;
  let current: ValidatorProcess | undefined;
  let closing = false;
  let nextId = 0;

  function remainingIdle({ wallDeadline, elapsedDeadline }: IdleDeadline): number {
    return Math.min(wallDeadline - idleClock(), elapsedDeadline - performance.now());
  }

  function terminate(process_: ValidatorProcess, reason: Error): Promise<void> {
    if (!process_.shutdown) {
      process_.shutdown = reason;
      clearTimeout(process_.idle?.timer);
      clearTimeout(process_.pending?.timer);
      process_.child.ref();
      process_.child.channel?.ref();
      process_.child.kill("SIGKILL");
    }
    return process_.terminated;
  }

  function start(): ValidatorProcess {
    const child = spawn(launch.executable, [entry], {
      env: { ...process.env, ...launch.environment },
      windowsHide: true,
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    const process_: ValidatorProcess = {
      child,
      terminated: new Promise(resolve => {
        child.once("close", () => {
          clearTimeout(process_.idle?.timer);
          if (current === process_) current = undefined;
          const pending = process_.pending;
          if (pending) {
            clearTimeout(pending.timer);
            pending.reject(process_.shutdown ?? new Error("Model validator exited before confirming validation"));
            delete process_.pending;
          }
          resolve();
        });
      }),
    };
    child.on("error", error => { void terminate(process_, error); });
    child.once("disconnect", () => {
      void terminate(process_, new Error("Model validator disconnected before confirming validation"));
    });
    child.on("message", (response: unknown) => {
      if (process_.shutdown) return;
      const pending = process_.pending;
      if (!pending || !isResponse(response) || response.id !== pending.id) {
        void terminate(process_, new Error("Invalid or uncorrelated response from model validator"));
        return;
      }
      if (performance.now() >= pending.deadline) {
        void terminate(process_, new Error("Model validation timed out"));
        return;
      }
      clearTimeout(pending.timer);
      delete process_.pending;
      child.channel?.unref();
      child.unref();
      process_.idle = {
        ...pending.idleDeadline,
        timer: setTimeout(() => { void terminate(process_, new Error("Idle model validator released")); },
          Math.max(0, remainingIdle(pending.idleDeadline))).unref(),
      };
      if (response.ok === true) pending.resolve(response.found);
      else pending.reject(new Error(response.error));
    });
    current = process_;
    return process_;
  }

  return {
    async validate({ authPath, modelsPath, provider, model }) {
      const previous = current;
      const idle = previous?.idle;
      if (previous?.shutdown) await previous.terminated;
      else if (previous && idle && remainingIdle(idle) <= 0) {
        // The timer and IPC EOF may still be queued when the desktop resumes.
        // Wall time includes suspend, while elapsed time covers clock rollback.
        await terminate(previous, new Error("Idle model validator released"));
      }
      if (closing) throw new Error("Model validator is closed");
      const process_ = current ?? start();
      if (process_.pending) throw new Error("A model validation is already running");
      const id = ++nextId;
      clearTimeout(process_.idle?.timer);
      delete process_.idle;
      process_.child.ref();
      process_.child.channel?.ref();
      return new Promise<boolean>((resolve, reject) => {
        const sentAt = performance.now();
        process_.pending = {
          id, deadline: sentAt + validationMs, resolve, reject,
          // A reply may be processed after the child has already become idle
          // and exited. Bound reuse from before the request reached the child.
          idleDeadline: { wallDeadline: idleClock() + idleMs, elapsedDeadline: sentAt + idleMs },
          timer: setTimeout(() => { void terminate(process_, new Error("Model validation timed out")); }, validationMs),
        };
        const request: ModelValidationRequest = { id, authPath, modelsPath, provider, model };
        try {
          process_.child.send(request, error => {
            if (error && process_.pending?.id === id) void terminate(process_, error);
          });
        } catch (error) {
          void terminate(process_, error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
    async close() {
      closing = true;
      if (current) await terminate(current, new Error("Model validator closed"));
    },
  };
}

function isResponse(response: unknown): response is ModelValidationResponse {
  return typeof response === "object" && response !== null && "id" in response && typeof response.id === "number" &&
    "ok" in response && ((response.ok === true && "found" in response && typeof response.found === "boolean") ||
      (response.ok === false && "error" in response && typeof response.error === "string"));
}
