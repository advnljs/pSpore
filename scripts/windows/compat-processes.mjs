import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

const runFile = promisify(execFile);

// Console upgrades never close applications. Check again before committing.
export async function inspectOverlayProcesses(target, { excludePid }) {
  console.log("[WMI] Checking the selected installation for open programs...");
  const host = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cscript.exe");
  const args = ["//nologo", "//B", "//E:JScript", join(import.meta.dirname, "compat-idle.js"), target, String(excludePid)];
  let code;
  try {
    await runFile(host, args, { windowsHide: true, timeout: 45_000 });
    code = 0;
  } catch (error) {
    code = error.signal ?? error.code;
  }
  if (code === 10) return { gui: [], agents: [], blockers: [{ kind: "terminal" }] };
  if (code !== 22) throw new Error("Windows could not verify running processes (WMI / cscript " + code + ").");
  return { gui: [], agents: [], blockers: [] };
}
