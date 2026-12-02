// A second launch can request the same packaged GUI to quit through Electron's
// per-user-data single-instance lock. A moved/replaced or newly started copy
// must never receive a request originally intended for a different process.
export function upgradeQuitRequest(argv: readonly string[], executable: string): Record<string, unknown> | undefined {
  const value = argv.find(argument => argument.startsWith("--quit-for-upgrade="));
  if (!value) return undefined;
  const pid = value.slice("--quit-for-upgrade=".length);
  return { action: "quit-for-upgrade", pid: /^[1-9]\d*$/.test(pid) ? Number(pid) : 0, executable };
}

export function matchesUpgradeQuit(request: object, pid: number, executable: string): boolean {
  return "action" in request && request.action === "quit-for-upgrade" && "pid" in request && request.pid === pid &&
    "executable" in request && typeof request.executable === "string" && request.executable.toLowerCase() === executable.toLowerCase();
}
