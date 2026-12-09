/** A Windows client can read older conversations, but should only start new
 * model work on an Agent that implements the bundled Node tool policy. */
const WINDOWS_AGENT_TOOLS = [
  "windows.node-first-shell.v1", "windows.process-diagnostics.v1", "windows.desktop-shortcuts.v1",
  // A task step Node cannot do runs an existing local .ps1/.bat/.cmd through host-shell.
  "windows.script-fallback.v1",
] as const;

export function platformAgentToolCapabilities(platform: NodeJS.Platform = process.platform): readonly string[] {
  return platform === "win32" ? WINDOWS_AGENT_TOOLS : [];
}

export function requiresAgentToolUpgrade(capabilities: readonly string[] | undefined, platform: NodeJS.Platform = process.platform): boolean {
  return platformAgentToolCapabilities(platform).some(capability => !capabilities?.includes(capability));
}
