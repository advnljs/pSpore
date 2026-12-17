import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";

const runFile = promisify(execFile);
const shellDirectory = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0");

// RS and US cannot occur unescaped in JSON. Ignore unrelated console output
// outside the record, but never guess between replies or repair a partial one.
export function readShellResult(bytes, operation) {
  const start = bytes.indexOf(0x1e);
  const end = bytes.indexOf(0x1f);
  if (start < 0 || end <= start || start !== bytes.lastIndexOf(0x1e) || end !== bytes.lastIndexOf(0x1f)) {
    throw new Error(`${operation}: expected a single complete Windows PowerShell reply.`);
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(start + 1, end)));
  } catch {
    // JSON.parse diagnostics can include parts of private process arguments.
    throw new Error(`${operation}: invalid UTF-8 JSON in the Windows PowerShell reply.`);
  }
}

// Only fixed scripts are evaluated. Paths and other values travel in the
// Unicode environment. Write bytes directly instead of changing the code page.
export async function runWindowsShell(operation, script, variables = {}, timeout = 30_000) {
  const source = `
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    try {
      $result = & {
        ${script}
      }
      $json = ConvertTo-Json -InputObject $result -Depth 4 -Compress
      $bytes = [Text.Encoding]::UTF8.GetBytes("$([char]30)$json$([char]31)")
      [Console]::OpenStandardOutput().Write($bytes, 0, $bytes.Length)
    } catch {
      $bytes = [Text.Encoding]::UTF8.GetBytes($_.Exception.Message)
      [Console]::OpenStandardError().Write($bytes, 0, $bytes.Length)
      exit 1
    }
  `;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PSMODULEPATH"));
  const args = ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-EncodedCommand", Buffer.from(source, "utf16le").toString("base64")];
  let stdout;
  try {
    ({ stdout } = await runFile(join(shellDirectory, "powershell.exe"), args, {
      env: { ...env, PSModulePath: join(shellDirectory, "Modules"), ...variables },
      windowsHide: true, encoding: "buffer", timeout, maxBuffer: 2 ** 20,
    }));
  } catch (error) {
    const detail = error.stderr?.toString("utf8").trim() || error.signal || error.code;
    throw new Error(`${operation}: Windows PowerShell failed (${detail}).`);
  }
  return readShellResult(stdout, operation);
}
