import { win32 } from "node:path";

/**
 * A local PowerShell or batch script the agent runs for one task step that
 * needs a Windows capability the bundled Node does not have, such as Office
 * or WPS automation. The interpreter follows the file extension. Approval
 * shows the invocation; the host runs it inside a launcher that only turns a
 * Windows refusal into a failed exit.
 */
export interface WindowsScriptCall {
  readonly path: string;
  readonly args: readonly string[];
  readonly interpreter: "powershell" | "cmd";
  /** The script and its arguments, as approval shows them. */
  readonly command: string;
  /** What the host runs. */
  readonly launch: string;
}

/**
 * PowerShell reports a script that execution policy (or a signature check)
 * blocks as an error but still finishes with exit code 0. Say who refused and
 * fail, so a refusal is never read as the script's own result.
 */
export const WINDOWS_SCRIPT_REFUSED = "Windows refused to run the script:";

export const MAX_WINDOWS_SCRIPT_ARGS = 64;
export const MAX_WINDOWS_SCRIPT_ARG_CHARS = 4_096;

/** A bare `-Name` (or `-Name:`) argument binds a PowerShell parameter; everything else is a literal string. */
const POWERSHELL_PARAMETER = /^-[A-Za-z_][A-Za-z0-9_]*:?$/u;
/** PowerShell also closes a single-quoted string on these typographic quotes. */
const POWERSHELL_QUOTES = /['\u2018\u2019\u201A\u201B]/gu;

/** Returns undefined when the input names no script, and throws for an invalid one. */
export function windowsScriptCall(input: Readonly<Record<string, unknown>>): WindowsScriptCall | undefined {
  const script = input["script"];
  if (script === undefined) return undefined;
  if (typeof script !== "string" || !script.trim()) throw new Error("script must be the absolute path of an existing .ps1, .bat or .cmd file");
  const path = win32.normalize(script.trim());
  if (!/^[a-z]:\\/iu.test(path) || /[\0\r\n]/u.test(path)) {
    throw new Error(`script must be an absolute drive path such as C:\\jobs\\pack.ps1, not ${JSON.stringify(script)}`);
  }
  const extension = win32.extname(path).toLowerCase();
  const interpreter = extension === ".ps1" ? "powershell" : extension === ".bat" || extension === ".cmd" ? "cmd" : undefined;
  if (!interpreter) throw new Error(`script must be a .ps1, .bat or .cmd file, not ${extension || "a file without an extension"}`);
  const args = scriptArguments(input["args"]);
  if (interpreter === "cmd") {
    // Command Prompt has no escape for a quote inside a quoted argument, and
    // expands %NAME% even there; such values would change the command itself.
    for (const value of [path, ...args]) {
      if (/["%]/u.test(value)) throw new Error(`A batch script argument cannot contain " or %: ${JSON.stringify(value)}`);
    }
  }
  const command = interpreter === "powershell"
    ? ["&", powershellLiteral(path), ...args.map(value => POWERSHELL_PARAMETER.test(value) ? value : powershellLiteral(value))].join(" ")
    : [path, ...args].map(value => `"${value}"`).join(" ");
  const launch = interpreter === "powershell"
    ? `try { ${command} } catch [System.Management.Automation.PSSecurityException] { [Console]::Error.WriteLine('${WINDOWS_SCRIPT_REFUSED} ' + $_.Exception.Message); exit 1 }`
    : command;
  return { path, args, interpreter, command, launch };
}

function scriptArguments(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("args must be an array of strings, one per argument");
  if (value.length > MAX_WINDOWS_SCRIPT_ARGS) throw new Error(`A script takes at most ${MAX_WINDOWS_SCRIPT_ARGS} arguments`);
  return value.map((item, index) => {
    if (typeof item !== "string") throw new Error(`args[${index}] must be a string`);
    if (item.length > MAX_WINDOWS_SCRIPT_ARG_CHARS) throw new Error(`args[${index}] exceeds ${MAX_WINDOWS_SCRIPT_ARG_CHARS} characters`);
    if (/[\0\r\n]/u.test(item)) throw new Error(`args[${index}] cannot contain a line break or NUL`);
    return item;
  });
}

function powershellLiteral(value: string): string {
  return `'${value.replace(POWERSHELL_QUOTES, "$&$&")}'`;
}
