import type { WindowsHostInterpreter } from "./windows-shell.js";

interface WindowsProcessQuery {
  readonly interpreter: WindowsHostInterpreter;
  readonly command: string;
}

const processProperties = new Map([
  ["cpu", "CPU"], ["handles", "Handles"], ["id", "Id"], ["pid", "Id"], ["sessionid", "SessionId"],
  ["name", "Name"], ["processname", "ProcessName"],
  ["workingset", "WorkingSet64"], ["workingset64", "WorkingSet64"], ["ws", "WorkingSet64"],
  ["privatememorysize", "PrivateMemorySize64"], ["privatememorysize64", "PrivateMemorySize64"], ["pm", "PrivateMemorySize64"],
  ["virtualmemorysize", "VirtualMemorySize64"], ["virtualmemorysize64", "VirtualMemorySize64"], ["vm", "VirtualMemorySize64"],
  ["pagedmemorysize64", "PagedMemorySize64"], ["nonpagedsystemmemorysize64", "NonpagedSystemMemorySize64"],
]);

function processProperty(value: string): string | undefined {
  return processProperties.get(value.toLowerCase());
}

function propertyList(value: string): string | undefined {
  const properties = value.split(",").map(property => {
    const name = property.trim();
    // Rebuild this common display projection from constants.
    if (/^@\{\s*(?:n|name|l|label)\s*=\s*(['"])MB\1\s*;\s*(?:e|expression)\s*=\s*\{\s*\[int\]\s*\(\s*\$_\.WorkingSet64\s*\/\s*1MB\s*\)\s*\}\s*\}$/iu.test(name)) {
      return "@{Name='MB';Expression={[int]($_.WorkingSet64 / 1MB)}}";
    }
    return processProperty(name);
  });
  return properties.every(property => property !== undefined) ? properties.join(",") : undefined;
}

const processName = /^[\p{L}\p{N}_?*][\p{L}\p{N}_.?* -]{0,127}$/u;

function processNameLiteral(value: string): string | undefined {
  const quoted = /^(['"])([^'"]*)\1$/u.exec(value)?.[2];
  if (quoted === undefined && /\s/u.test(value)) return undefined;
  const name = quoted ?? value;
  return processName.test(name) ? `'${name}'` : undefined;
}

function processNames(value: string): string | undefined {
  const names = value.split(",").map(name => processNameLiteral(name.trim()));
  return names.every(name => name !== undefined) ? names.join(",") : undefined;
}

function getProcess(arguments_: string): string | undefined {
  const get = "Microsoft.PowerShell.Management\\Get-Process";
  if (!arguments_) return get;
  const ids = /^-Id[ \t]+([0-9]{1,10}(?:[ \t]*,[ \t]*[0-9]{1,10})*)$/iu.exec(arguments_)?.[1];
  if (ids) return `${get} -Id ${ids.replace(/[ \t]/gu, "")}`;
  // Process names are accepted positionally or with -Name. An option in
  // the first position cannot be reinterpreted as an ordinary name.
  if (/^-(?!Name[ \t])/iu.test(arguments_)) return undefined;
  const names = processNames(arguments_.replace(/^-Name[ \t]+/iu, ""));
  return names ? `${get} -Name ${names}` : undefined;
}

function whereProcess(arguments_: string): string | undefined {
  const comparison = arguments_.replace(/^\{[ \t]*\$_\.(.+?)[ \t]*\}$/u, "$1").replace(/^-Property[ \t]+/iu, "");
  const parts = /^([a-z]\w*)[ \t]+(-(eq|ne|gt|lt|ge|le|like|notlike))[ \t]+(.+)$/iu.exec(comparison);
  const property = parts ? processProperty(parts[1]!) : undefined;
  if (!parts || !property) return undefined;
  const operator = parts[2]!.toLowerCase(), value = parts[4]!;
  let literal: string;
  if (property === "Name" || property === "ProcessName") {
    if (!["-eq", "-ne", "-like", "-notlike"].includes(operator)) return undefined;
    const name = processNameLiteral(value);
    if (!name) return undefined;
    literal = name;
  } else {
    if (operator.endsWith("like") || !/^\d{1,15}(?:\.\d{1,6})?(?:[ \t]*(?:KB|MB|GB|TB))?$/iu.test(value)) return undefined;
    literal = value.replace(/[ \t]/gu, "");
  }
  return `Microsoft.PowerShell.Core\\Where-Object -Property ${property} ${operator} ${literal}`;
}

function sortProcesses(arguments_: string): string | undefined {
  const sort = /^(?:(-Descending)[ \t]+)?(?:-Property[ \t]+)?([a-z]\w*)(?:[ \t]+(-Descending))?$/iu.exec(arguments_);
  const property = sort ? processProperty(sort[2]!) : undefined;
  return sort && property ? `Microsoft.PowerShell.Utility\\Sort-Object -Property ${property}${sort[1] || sort[3] ? " -Descending" : ""}` : undefined;
}

function selectProcesses(arguments_: string): string | undefined {
  const first = /(?:^|[ \t]+)-First[ \t]+([1-9]\d{0,3})(?=$|[ \t])/iu.exec(arguments_);
  const properties = (first ? arguments_.replace(first[0], "") : arguments_).trim().replace(/^-Property[ \t]+/iu, "");
  const fields = properties ? propertyList(properties) : undefined;
  if ((!fields && properties) || (!fields && !first)) return undefined;
  return `Microsoft.PowerShell.Utility\\Select-Object${first ? ` -First ${first[1]}` : ""}${fields ? ` -Property ${fields}` : ""}`;
}

function formatProcesses(arguments_: string): string | undefined {
  const autoSize = /(?:^|[ \t]+)-AutoSize(?=$|[ \t])/iu.exec(arguments_);
  const properties = (autoSize ? arguments_.replace(autoSize[0], "") : arguments_).trim().replace(/^-Property[ \t]+/iu, "");
  const fields = properties ? propertyList(properties) : undefined;
  if (properties && !fields) return undefined;
  return `Microsoft.PowerShell.Utility\\Format-Table${fields ? ` -Property ${fields}` : ""}${autoSize ? " -AutoSize" : ""}`;
}

const transforms = new Map([
  ["where-object", whereProcess],
  ["sort-object", sortProcesses],
  ["select-object", selectProcesses],
  ["format-table", formatProcesses],
  ["convertto-json", (arguments_: string) => /^(?:-Compress)?$/iu.test(arguments_)
    ? `Microsoft.PowerShell.Utility\\ConvertTo-Json${arguments_ ? " -Compress" : ""}`
    : undefined],
]);

function powershellProcessQuery(source: string): WindowsProcessQuery | undefined {
  const [first, ...rest] = source.split("|").map(stage => stage.trim());
  const initial = /^Get-Process(?:[ \t]+(.+))?$/iu.exec(first!);
  const executable = initial ? getProcess(initial[1] ?? "") : undefined;
  if (!executable) return undefined;
  const command = [executable];
  for (const stage of rest) {
    const transform = /^([a-z]+-[a-z]+)(?:[ \t]+(.+))?$/iu.exec(stage);
    const compiled = transform && transforms.get(transform[1]!.toLowerCase())?.(transform[2] ?? "");
    if (!compiled) return undefined;
    command.push(compiled);
  }
  // Windows PowerShell 5.1 buffers its implicit table formatter. Materialize
  // the display inside the query before the shell bootstrap exits.
  if (!/^ConvertTo-Json(?:\s|$)/iu.test(rest.at(-1) ?? "")) command.push("Microsoft.PowerShell.Utility\\Out-String -Width 240");
  return { interpreter: "powershell", command: command.join(" | ") };
}

const tasklistArgument = /^[ \t]+(?:"([^"\r\n]*)"|([^\s"]+))(?=$|[ \t])/u;

function tasklistArguments(source: string): string[] | undefined {
  const args = [];
  for (let rest = source; rest;) {
    const found = tasklistArgument.exec(rest);
    if (!found) return undefined;
    args.push(found[1] ?? found[2]!);
    rest = rest.slice(found[0].length);
  }
  return args;
}

function tasklistFilter(value: string): boolean {
  return /^(?:memusage|pid|session) +(?:eq|ne|gt|lt|ge|le) +\d{1,10}$/iu.test(value)
    || /^cputime +(?:eq|ne|gt|lt|ge|le) +\d{1,8}:[0-5]\d:[0-5]\d$/iu.test(value)
    || /^status +(?:eq|ne) +(?:running|not responding|unknown)$/iu.test(value)
    || /^(?:imagename|sessionname|services|modules) +(?:eq|ne) +[\p{L}\p{N}_.?* -]{1,128}$/iu.test(value);
}

function tasklistProcessQuery(source: string): WindowsProcessQuery | undefined {
  const head = /^tasklist(?:\.exe)?(?=$|[ \t])/iu.exec(source);
  const args = head ? tasklistArguments(source.slice(head[0].length)) : undefined;
  if (!args) return undefined;
  const command = ['"%SystemRoot%\\System32\\tasklist.exe"'];
  const options = new Set<string>();
  let format = "table";
  for (let index = 0; index < args.length; index++) {
    const option = args[index]!.toLowerCase();
    if (option === "/fi") {
      const value = args[++index];
      if (!value || !tasklistFilter(value)) return undefined;
      command.push("/fi", `"${value}"`);
      continue;
    }
    if (options.has(option)) return undefined;
    options.add(option);
    if (option === "/fo") {
      format = args[++index]?.toLowerCase() ?? "";
      if (!["table", "list", "csv"].includes(format)) return undefined;
      command.push("/fo", format);
    } else if (option === "/nh" || option === "/v" || option === "/svc") {
      command.push(option);
    } else {
      return undefined;
    }
  }
  if ((options.has("/nh") && format === "list") || (options.has("/svc") && format !== "table")) return undefined;
  return { interpreter: "cmd", command: command.join(" ") };
}

/** Only compile local process queries with known arguments and pipeline stages. */
export function windowsProcessQuery(command: string): WindowsProcessQuery | undefined {
  const source = command.trim();
  if (source.length > 4_096) return undefined;
  return powershellProcessQuery(source) ?? tasklistProcessQuery(source);
}
