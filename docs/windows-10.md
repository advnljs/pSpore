# Windows 10 portable desktop design

The first target is Windows 10 22H2 x64, build 19045, with an ordinary desktop account. The PC viewport for acceptance is 1920 × 1080.

## Ownership and interfaces

| Caller | Boundary | Windows implementation | Existing Linux implementation |
| --- | --- | --- | --- |
| GUI, TUI, CLI | Per-home daemon lifecycle and launch specification | Start on demand with the packaged Node executable, poll the authenticated v1 handshake for readiness, shut down through the protocol, keep running across client exits | systemd user service, journal and linger |
| Protocol client and gateway | Connect, listen, close | Loopback-only mutually authenticated transport with per-instance discovery in the user's private home | Filesystem Unix domain socket |
| Storage | Private home, exclusive instance, durable replace | User-restricted NTFS data, kernel-owned instance guard, sync file and rename within its directory | POSIX permissions, PID/start-time guard and directory fsync |
| Agent and scheduler | Shared tool gate and ShellService | Embedded Node for structured operations. Select an available interpreter before an explicit shell operation, PowerShell first, then cmd. An exit code, timeout, cancellation or access denial ends that attempt | Existing login shell, process groups and util-linux PTY |
| Desktop main | Open an existing local item or reveal it | Electron shell / Explorer and typed paths | xdg-open and FileManager1 |
| Packager | Windows x64 portable ZIP | Official pinned Electron and console Node, Windows-native dependencies from the lockfile, launchers and checksums | Existing Linux ZIPs, SEA and overlay |

The kernel, event reducer, model sessions, job scheduler, approvals, documents, memory and desktop renderer share their existing contracts. A PowerShell script is appropriate for NTFS security operations that Node cannot express. Runtime paths and user text are passed as data. Explicit shell requests keep their interpreter's syntax. A backend cannot replay a potentially mutating command under another interpreter.

## Lifecycle

1. Resolve the selected home and validate its private storage boundary before writing configuration, endpoint metadata or credentials.
2. CLI and desktop construct the launch specification from their own installation. The portable desktop selects its sibling console Node. Reopening either client first probes the authenticated per-home endpoint.
3. On a cold start Node launches the existing CLI daemon directly, with its workspace as the working directory. The instance guard arbitrates simultaneous launches. The caller waits for the matching ready/degraded instance and reports an error if startup fails.
4. The on-demand service runs in the current user session. Closing the window or TUI leaves it available. Explicit stop/restart uses the existing graceful shutdown protocol. Windows status reports the on-demand lifecycle. Boot-time startup and crash supervision remain Linux-specific for this iteration.
5. Moving an extracted installation is supported after stopping its running daemon. The next launch uses the new installation path and the same private home.

## Acceptance

- Run the portable aliases and GUI from an extracted directory with spaces and Unicode, using an isolated home. Confirm the embedded runtime, both aliases, private persistence, native dependency architecture and the absence of host-specific binaries.
- Start twice concurrently, reconnect from CLI/GUI, compare instance IDs, restart and stop, then verify a fresh session can load its state. Check a second home runs independently. Test access rejection and cleanup after abnormal exit.
- Exercise Node file operations and search, explicit shell output/exit code, interpreter discovery and cancellation. Verify that the absence of optional PTY or a Linux-only indexer leaves the rest of the agent usable.
- Exercise the production desktop entry on Windows and check session interaction at 1920 × 1080. Record the actual OS build and distinguish native Win10 observations from runner tests or cross-build inspection.
- Run Linux npm checks on the project's Linux VM. For a published update, perform clean-prefix installation and verify versions, aliases, isolated daemon and registry integrity per AGENTS.md.

## Run the portable candidate

Extract the ZIP into a short path, for example `D:\Apps`. The archive has a single `pSpore` directory. Compare the ZIP against its adjacent SHA-256 file before extraction.

| Entry in the extracted directory | Operation |
| --- | --- |
| `pSpore.exe` | Open the production desktop. |
| `pspore.cmd tui`, `p-spore.cmd status` | Open the terminal client or inspect its daemon. |
| `windows-smoke.cmd --cli-only --output D:\pSporeEvidence` | Run from a terminal or SSH session. Exercise both aliases, concurrent startup, session persistence, restart and graceful stop. |
| `windows-smoke.cmd --output D:\pSporeEvidence` | Run in a signed-in test desktop. Exercise pSpore window input and capture its 1920 × 1080 workspace and settings. |
| `windows-sandbox.cmd` | On a Windows host with Sandbox enabled, launch an offline disposable desktop, share the extracted package read-only and write evidence into a new sibling directory. |

The smoke creates a fresh, private home under the test account's profile. The Windows CLI and desktop use the same localhost transport without any inbound firewall rule for pSpore. An SSH session can transfer the package and retrieve the evidence. Interactive desktop acceptance needs a signed-in desktop session.
