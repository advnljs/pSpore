/** A Windows client can read older conversations, but should only start new
 * model work on an Agent that implements the bundled Node tool policy. */
const WINDOWS_AGENT_TOOLS = [
    "windows.node-first-shell.v1", "windows.process-diagnostics.v1", "windows.desktop-shortcuts.v1",
    // A task step Node cannot do runs an existing local .ps1/.bat/.cmd through host-shell.
    "windows.script-fallback.v1",
];
export function platformAgentToolCapabilities(platform = process.platform) {
    return platform === "win32" ? WINDOWS_AGENT_TOOLS : [];
}
export function requiresAgentToolUpgrade(capabilities, platform = process.platform) {
    return platformAgentToolCapabilities(platform).some(capability => !capabilities?.includes(capability));
}
//# sourceMappingURL=agent-tool-contract.js.map