# Windows 10 portable desktop design

The first target is Windows 10 22H2 x64, build 19045, with an ordinary desktop account. The PC viewport for acceptance is 1920 × 1080.

Extract the portable ZIP into a new directory where your account can write. The archive creates its own `pSpore` folder. From 0.1.58, the Windows build checks the path lengths under File Explorer’s default `Downloads\<ZIP name>` destination for both packages. If your Downloads folder is redirected to a deeper location or Windows reports `0x80010135`, select a short, empty destination such as `D:\pSporeNew` and extract again.

If File Explorer’s **Extract All** is slow on an older PC, Windows 10 22H2 also includes `tar.exe`. For a fresh installation, open Command Prompt in the folder containing the download. Choose a new, empty destination on a drive you have and replace `VERSION` with the downloaded version number.

```cmd
mkdir D:\pSporeNew
tar.exe -xf "windows-x64-pspore-desktop-VERSION.zip" -C "D:\pSporeNew"
```

When the command finishes successfully, open `D:\pSporeNew\pSpore\pSpore.exe`. For an existing installation, use the overlay instructions below. You can also extract that ZIP with `tar.exe` to a separate empty folder before running the updater.

## Ownership and interfaces

Windows desktop downloads begin with `windows-x64-pspore-desktop-`. For an existing portable installation, extract the matching `-overlay.zip` in a separate directory. Open `Upgrade pSpore.cmd` in the extracted `upgrade` directory. The window lists detected installations and their versions. Choose the intended copy, or browse to the directory containing `pSpore.exe` if you moved an older portable copy. Start the upgrade to follow the current file and verification count. If the window reports that the chosen installation is still open, save your work and use the close-and-upgrade button. If an older tray app stays open, quit from the tray and retry. After saving your draft, you can also explicitly confirm closing that older desktop by force. The installer uses the existing console Node runtime. It checks the Electron and Node executable hashes and the application payload before replacing the managed files. The existing shortcut still points to the installed executable. Use the full ZIP when the runtime hashes do not match.

If the graphical updater reports a PowerShell or JSON error, try `Win10 Console Upgrade.cmd` in the extracted overlay. First quit the app from the tray, close its terminal clients and run `.\pspore.cmd service stop` in the existing installation. Drag the installation folder into the console, press Enter and check the target before pressing Y. This entry point uses Windows certutil and Windows Script Host with WMI. It stops if the runtime or running processes cannot be verified. It never closes applications automatically.

From 0.1.57, both Windows downloads carry the English (US and UK) and Chinese (Simplified and Traditional) Chromium UI resources. Upgrading keeps the previous installation’s language directory in the rollback backup. After a fresh install, only these four language files occupy disk space.

When the same version is already installed and all managed files and directories match, the updater verifies the extracted payload and finishes without creating a staging directory or backup. A changed or extra managed file still takes the normal repair path and is preserved in the backup.

| Caller | Boundary | Windows implementation | Existing Linux implementation |
| --- | --- | --- | --- |
| GUI, TUI, CLI | Per-home daemon lifecycle and launch specification | Start on demand with the packaged Node executable, poll the authenticated v1 handshake for readiness, shut down through the protocol, keep running across client exits | systemd user service, journal and linger |
| Protocol client and gateway | Connect, listen, close | Loopback-only mutually authenticated transport with per-instance discovery in the user's private home | Filesystem Unix domain socket |
| Storage | Private home, exclusive instance, durable replace | User-restricted NTFS data, kernel-owned instance guard, sync file and rename within its directory | POSIX permissions, PID/start-time guard and directory fsync |
| Agent and scheduler | Shared tool gate and ShellService | The Agent uses list/read/document/search/edit first. Its general command tool runs JavaScript in the bundled Node executable by default. The model must give a reason for a host-shell fallback. The Windows adapter accepts recognized system operations such as CIM queries or the interpreter explicitly requested in the current user message. Directory listing, sorting, file metadata and byte reads use the built-in tools or Node. Stored shell jobs retain their original interpreter semantics. An exit code, timeout, cancellation or access denial ends that attempt | Existing login shell, process groups and util-linux PTY |
| Desktop main | Open an existing local item or reveal it | Electron shell / Explorer and typed paths | xdg-open and FileManager1 |
| Packager | Windows x64 full and overlay ZIPs | The full archive includes pinned Electron and Node. The overlay carries the matching application files, updater and compatibility manifest. Both have SHA-256 checksums. | Linux full and overlay ZIPs and standalone CLI |

The kernel, event reducer, model sessions, job scheduler, approvals, documents, memory and desktop renderer share their existing contracts. The npm package and portable ZIP ship the same reproducibly built x64 private-storage verifier. Node checks its SHA-256 and starts it by absolute path. The native verifier uses Win32 APIs to validate the current user SID, owners, DACLs, fixed NTFS volumes and reparse points. It applies the protected DACL during directory creation. A missing, blocked, invalid or timed-out verifier fails the operation. Explicit shell requests keep their interpreter's syntax, and each request runs at most once.

## Open the desktop at sign-in

Press `Win + R` and run `shell:startup` to open the current user’s Startup folder. Add a shortcut whose target is the installed `pSpore.exe`. Windows opens the GUI at sign-in and the GUI starts its normal on-demand Agent. A separate Task Scheduler registration is available when the background Agent is needed independently.

## Lifecycle

1. Resolve the selected home and validate its private storage boundary before writing configuration, endpoint metadata or credentials.
2. CLI and desktop construct the launch specification from their own installation. The portable desktop selects its sibling console Node. Reopening either client first probes the authenticated per-home endpoint.
3. On a cold start Node launches the existing CLI daemon directly, with its workspace as the working directory. The instance guard arbitrates simultaneous launches. The caller waits for the matching ready/degraded instance and reports an error if startup fails.
4. Closing either client leaves the Agent running. Explicit stop and restart use the shared shutdown protocol. Windows can start on demand or the user can register a visible Task Scheduler task with `service install` or `service enable`. This task uses the current user's interactive token at sign-in. Its enable state belongs to the selected home. `service uninstall` removes the registration. Linux boot before login depends on systemd lingering.
5. Stop the running Agent before moving an extracted installation. With on-demand startup, the next launch uses the new installation and the same private home. With a registered login task, use `service enable` from the new location to update the stored launch command.

Open desktop and terminal clients reconnect when their Agent becomes available. If they stay offline, run `pspore --home "<your existing home>" service start`. On the Windows 10 22H2 test machine, Task Scheduler observed a nonzero exit for both a manually started test action and a clock-triggered test action. Neither action ran a second time during the observation period with a one-minute retry interval configured. The packaged Agent's explicit stop, start and session recovery passed separately.

## Acceptance

- Run the portable aliases and GUI from an extracted directory with spaces and Unicode, using an isolated home. Confirm the embedded runtime, both aliases, private persistence, native dependency architecture and the absence of host-specific binaries.
- Start twice concurrently, reconnect from CLI/GUI, compare instance IDs, restart and stop, then verify a fresh session can load its state. Check a second home runs independently. Test access rejection and cleanup after abnormal exit.
- Exercise Node file operations and search, explicit shell output/exit code, interpreter discovery and cancellation. Verify that the absence of optional PTY or a Linux-only indexer leaves the rest of the agent usable.
- Exercise the production desktop entry on Windows and check session interaction at 1920 × 1080. Record the actual OS build and distinguish native Win10 observations from runner tests or cross-build inspection.
- Run Linux npm checks on the project's Linux VM. For a published update, perform clean-prefix installation and verify versions, aliases, isolated daemon and registry integrity per AGENTS.md.

### Compare the same operations on both systems

| Path | Observable result and evidence |
| --- | --- |
| Cold start and client handoff | Record the OS build, package digest, desktop viewport, terminal size and Agent instance. Open GUI then TUI, then repeat in reverse order. Each second client sees the same instance and sessions. |
| Desktop input | From a CLI-created session, use keyboard search and Esc, select a sample file, edit a multiline draft and inspect the settings dialog. Capture the workspace and dialog at 1920 × 1080. |
| Settings and reconnect | Change thinking level, save once, record the old and new Agent IDs, then inspect the setting from TUI. Stop and restart the Agent while the clients are open. Both clients recover their sessions. |
| Terminal and tray | In a real 160 × 45 terminal, create a named session, inspect config and help, return to the composer and quit. Check that the GUI sees the new session. Close the window, reopen it from the tray and quit. Query the same Agent again from CLI. |
| Model and approvals | Use a loopback model fixture with a streamed reply and a write to a fresh sample file. Check the pending approval from another client, approve once and verify the bytes. Repeat with denial and verify the file remains absent. Record the actor and outcome without credential values. |
| Text and search | Read a Unicode path and edit a UTF-16LE/BOM/CRLF fixture. Verify line numbers, SHA-256 of file bytes, duplicate-edit conflict and search after the edit. Exercise UTF-8 and external search roots. |
| Shell | Check executable selection, quoted paths, stdout, stderr, Unicode, nonzero exit, output limits and cancellation. On Windows exercise PowerShell and cmd separately. Record the returned status and whether the test child exits. |
| Home and transport | Check concurrent cold starts, recovery of an abandoned lock, unauthorized or malformed discovery, credential directory junctions and private file permissions. Confirm a second home has independent state. |
| Lifecycle and cleanup | Compare opt-in login/start, explicit stop, subsequent login/start, uninstall and abnormal exit separately. Record task settings and observed launches, stop the test instances and verify removal of their registration. |
| Install and upgrade | Distinguish the portable ZIP from the npm CLI. Use a clean install location and isolated data, compare both aliases, reopen persistent sessions and verify the registry tarball checksum after publication. |

## Run the portable candidate

Double-click `创建桌面快捷方式.cmd` or `Create Desktop Shortcut.cmd` to create a shortcut in the current user’s Windows desktop folder. The bundled Node runtime uses Windows PowerShell and the Shell API to create the shortcut and shows the result in the command window. Moving the extracted bundle and running the creator again updates the shortcut.

Extract the ZIP into a short path, for example `D:\Apps`. The archive has a single `pSpore` directory. Compare the ZIP against its adjacent SHA-256 file before extraction.

| Entry in the extracted directory | Operation |
| --- | --- |
| `pSpore.exe` | Open the production desktop. |
| `pspore.cmd tui`, `p-spore.cmd status` | Open the terminal client or inspect its daemon. |
| `windows-smoke.cmd --cli-only --output D:\pSporeEvidence` | Run from a terminal or SSH session. Exercise both aliases, concurrent startup, session persistence, restart and graceful stop. |
| `windows-smoke.cmd --output D:\pSporeEvidence` | Run in a signed-in test desktop. Exercise pSpore window input and capture its 1920 × 1080 workspace and settings. |
| `windows-sandbox.cmd` | On a Windows host with Sandbox enabled, launch an offline disposable desktop, share the extracted package read-only and write evidence into a new sibling directory. |

The smoke creates a fresh, private home under the test account's profile. The Windows CLI and desktop use the same localhost transport without any inbound firewall rule for pSpore. An SSH session can transfer the package and retrieve the evidence. Interactive desktop acceptance needs a signed-in desktop session.

To check the normal desktop and a real terminal together, close any open pSpore desktop from its tray menu, then run `client-smoke.cmd` from the extracted package. To choose the evidence directory, run `client-smoke.cmd "D:\Apps\pSpore" "D:\pSporeEvidence"`. Use a 1920 × 1080 desktop and a 160 × 45 terminal. The script prints the keyboard and settings checks, opens the packaged desktop, and runs the TUI in the current console. It records the Agent instance and confirms that the TUI-created session and desktop settings are visible to the CLI after exiting TUI.

For a slow test VM, run `windows-smoke.cmd --timeout-scale 8 --output D:\\pSporeEvidence`. The optional multiplier accepts integers from 1 to 10. It scales the CLI and Electron acceptance waits and defaults to 1. For an unattended test account, set `PSPORE_WINDOWS_SMOKE_TIMEOUT_SCALE` to the same integer. An explicit command-line value takes precedence. The launcher logs each command's elapsed time, and `windows-desktop.log` records the Electron startup and interaction steps. Normal Agent startup keeps its standard time budget.
