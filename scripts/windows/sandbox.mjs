import { execFile, spawnSync } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { access, mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const guestPackage = "C:\\pSporePackage";
const guestEvidence = "C:\\pSporeEvidence";

function escapeXml(text) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

export function sandboxConfiguration(bundle, evidence) {
  const command = `${guestPackage}\\resources\\node\\node.exe ${guestPackage}\\resources\\test\\windows-sandbox.mjs --guest`;
  return `<?xml version="1.0" encoding="utf-8"?>
<Configuration>
  <Networking>Disable</Networking>
  <VGpu>Disable</VGpu>
  <ClipboardRedirection>Disable</ClipboardRedirection>
  <AudioInput>Disable</AudioInput>
  <VideoInput>Disable</VideoInput>
  <PrinterRedirection>Disable</PrinterRedirection>
  <MappedFolders>
    <MappedFolder>
      <HostFolder>${escapeXml(bundle)}</HostFolder>
      <SandboxFolder>${guestPackage}</SandboxFolder>
      <ReadOnly>true</ReadOnly>
    </MappedFolder>
    <MappedFolder>
      <HostFolder>${escapeXml(evidence)}</HostFolder>
      <SandboxFolder>${guestEvidence}</SandboxFolder>
      <ReadOnly>false</ReadOnly>
    </MappedFolder>
  </MappedFolders>
  <LogonCommand><Command>${escapeXml(command)}</Command></LogonCommand>
</Configuration>
`;
}

async function runInSandbox() {
  const log = openSync(join(guestEvidence, "sandbox.log"), "w");
  try {
    const run = spawnSync(join(guestPackage, "resources", "node", "node.exe"), [
      join(guestPackage, "resources", "test", "windows-smoke.mjs"), guestPackage, "--output", guestEvidence,
    ], { cwd: guestPackage, stdio: ["ignore", log, log], windowsHide: true });
    if (run.error) throw run.error;
    await writeFile(join(guestEvidence, "sandbox-result.json"), `${JSON.stringify({ exitCode: run.status })}\n`);
    process.exitCode = run.status ?? 1;
  } catch (error) {
    await writeFile(join(guestEvidence, "sandbox-result.json"), `${JSON.stringify({ exitCode: 1, error: error.message })}\n`);
    process.exitCode = 1;
  } finally {
    closeSync(log);
  }
}

async function openSandbox() {
  const bundle = await realpath(resolve(import.meta.dirname, "../.."));
  await access(join(bundle, "pSpore.exe"));
  const session = await mkdtemp(join(dirname(bundle), "pSpore Sandbox "));
  const evidence = join(session, "Evidence");
  await mkdir(evidence);
  const config = join(session, "pSpore Windows Test.wsb");
  await writeFile(config, sandboxConfiguration(bundle, evidence));
  console.log(`Sandbox configuration: ${config}\nWindows evidence directory: ${evidence}`);
  const system = process.env.SystemRoot ?? "C:\\Windows";
  await promisify(execFile)(join(system, "System32", "cmd.exe"), [
    "/d", "/s", "/c", 'start "" "%PSPORE_WINDOWS_SANDBOX_CONFIG%"',
  ], { env: { ...process.env, PSPORE_WINDOWS_SANDBOX_CONFIG: config }, windowsVerbatimArguments: true, windowsHide: true });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.platform !== "win32") throw new Error("Windows Sandbox is available only on Windows.");
  if (process.argv[2] === "--guest") await runInSandbox();
  else await openSandbox();
}
