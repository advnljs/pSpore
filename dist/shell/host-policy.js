const POSIX_SHELL_POLICY = {
    syntaxRiskReasons: () => [],
};
const WINDOWS_SHELL_POLICY = {
    // A configured denial of process execution still covers an elevated shell command.
    generalDenyCapability: "process.exec",
    syntaxRiskReasons: (command) => {
        // PowerShell and cmd use different grammars from POSIX shells.
        const risks = ["Windows shell command requires review"];
        if (/\brunas(?:\.exe)?(?:\s|$|["'])|\bstart-process\b.*\s-verb\s+["']?runas\b/.test(command)) {
            risks.push("privilege escalation command");
        }
        return risks;
    },
};
export function shellHostPolicy(platform) {
    return platform === "win32" ? WINDOWS_SHELL_POLICY : POSIX_SHELL_POLICY;
}
//# sourceMappingURL=host-policy.js.map