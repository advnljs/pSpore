# p-spore

[English](README.md) · [简体中文](https://github.com/advnljs/pSpore/blob/main/README.zh-CN.md)

**A local-first, cross-platform AI agent for Linux and Windows.** Desktop builds are available for Linux x86_64 and ARM64, and in preview for Windows 10 x64. pSpore runs a small background service on your own
machine. The service keeps your sessions, memory, scheduled jobs and child agents, and you
work with it from a desktop app, a terminal UI, or one-line CLI commands. Everything lives
under `~/.pspore`: there is no hosted backend and no account.

Built on [Pi](https://github.com/earendil-works/pi) (pinned to `v0.84.1`). MIT licensed.

If pSpore is useful to you, a [star on GitHub](https://github.com/advnljs/pSpore) helps other people find it.

![pSpore desktop app in the light theme](https://raw.githubusercontent.com/advnljs/pSpore/main/docs/images/desktop-light.png)

<sub>The Linux desktop app at 1920 × 1080, showing demonstration data. More screenshots are in the [Terminal UI](#terminal-ui) and [Desktop app](#desktop-app) sections.</sub>

## Highlights

- **Keeps working after you close the window.** Sessions, scheduled jobs and child agents run in a
  background service for your account. The desktop app and the TUI reconnect to the same service.
- **Reads your files.** Plain text, Word, Excel, PowerPoint and PDF are turned into text the agent
  can quote and summarize. Text is decoded as UTF-8, UTF-16 or GB18030.
- **Shows its work.** Each tool call shows its name, input and output. When a run finishes, its
  steps fold into one line and the answer stays in view.
- **Writes long documents** in a side panel, with versions, a diff against the previous version,
  and export to TXT, Markdown, DOCX and PDF.
- **Asks before risky actions.** One approval policy covers file edits, shell commands, `sudo`
  and MCP calls.
- **Works with your own model.** It supports DeepSeek, OpenAI, and any OpenAI-compatible endpoint
  that speaks Chat Completions or Responses.

## Contents

- [Quick start](#quick-start)
- [Windows 10 x64 preview](#windows-10-x64-preview)
- [Terminal UI](#terminal-ui)
- [Desktop app](#desktop-app)
- [Configure a model](#configure-a-model)
- [Approvals](#approvals)
- [Everyday use](#everyday-use)
- [Automation and extensions](#automation-and-extensions)
- [Where your data lives](#where-your-data-lives)
- [Security model](#security-model)
- [Development](#development)

## Windows 10 x64 preview

In the release assets, choose the [Windows 10 x64 portable ZIP (`windows-x64-pspore-desktop-VERSION.zip`)](https://github.com/advnljs/pSpore/releases/latest), extract it, and open `pSpore.exe`. To add a desktop icon, double-click `Create Desktop Shortcut.cmd`. Run it again after moving the extracted folder. The package includes Electron and a console Node runtime. From its folder, `.\pspore.cmd tui` opens the terminal client and `.\pspore.cmd service stop` stops the shared background process. Use an ordinary Windows account with a private home on a local NTFS volume. The bundled native Windows helper verifies NTFS permissions through Win32 APIs. Explicit pipe commands can use PowerShell or cmd. When one step of a task needs something the bundled Node cannot do, such as WPS or Office automation, the Agent can run an existing local `.ps1`, `.bat` or `.cmd` with separate arguments. Approval shows the exact invocation, Windows execution policy still applies, and a refusal is reported as such rather than as the script's result. Interactive shell PTY and the optional Aegis indexer binary are Linux features in this preview.

**Upgrade an existing Windows installation.** Download `windows-x64-pspore-desktop-VERSION-overlay.zip` and extract it to a separate short folder. Double-click `Upgrade pSpore.cmd` in the extracted `upgrade` folder. Check the detected installation path and version. If there are several copies, select one from the list. If the folder is missing, click **Browse** and choose the directory containing `pSpore.exe`. Click **Upgrade** to see which file is being verified and how many have finished. If the installation is in use, save your work and use the button to close its running pSpore processes and continue. If an older tray application refuses to quit, exit from its tray menu and retry, or save your draft and explicitly choose to force-close the selected older desktop. Reopen your usual shortcut. The updater checks the installed runtimes and keeps a backup. Your conversations and settings stay in your pSpore home. To restore the previous installation, run `"Upgrade pSpore.cmd" --rollback "D:\Apps\pSpore"` from the upgrade folder in Command Prompt. If the runtimes do not match, use the full ZIP.

When a newer desktop app finds an older Agent, you can still read conversations and resolve approvals. Once its tasks finish, use the button in the connection banner to switch to the updated Agent and send new prompts. In the terminal, run `.\pspore.cmd service restart` from the updated portable folder.

**Open the pSpore window at sign-in.** Press `Win + R`, enter `shell:startup`, and place a shortcut to the installed `pSpore.exe` in that folder. The desktop starts the Agent on demand.

**Start the background Agent independently.** The Agent stays available after closing a client, until you stop it or sign out. To register an independent sign-in task, run `.\pspore.cmd service enable` from the extracted folder. When the Agent is already running on demand, enabling it keeps the current connection and applies at the next sign-in. Run `service restart` to switch immediately. If the desktop is still running after the Agent stops, reopen pSpore or choose **Retry startup** to start it again. Remove the registration with `.\pspore.cmd service uninstall`. To build both ZIPs, run `npm ci` and `npm run package:windows`. For screenshots and a test report, run `windows-smoke.cmd` in a signed-in Windows desktop. [Windows design and acceptance](docs/windows-10.md)

## Quick start

For the Linux CLI and TUI you need:

- Linux, x86_64 or ARM64
- Node.js 24 (`>=24.0.0 <25`)
- systemd user services (`systemctl --user`). WSL and minimal containers have to enable these first.
- Optional: `ripgrep`, which file search uses. Run `p-spore doctor` to check your setup.

```bash
npm install --global p-spore   # installs the `p-spore` and `pspore` commands
p-spore setup                  # pick a provider and model, then enter the API key
p-spore tui                    # open the terminal client
```

`p-spore` and `pspore` are the same program, so use whichever you prefer. To look around
without installing anything, run `npx p-spore --help`.

On Linux, the first `p-spore tui` creates `~/.pspore` and installs, enables and starts the `pSpore` user
service. It also tries to enable user lingering, so the service can start at boot without an
interactive login. Leaving the TUI does not stop the service.

Once the service is running (the TUI starts it, or run `p-spore service install`), you can
also send a task without opening a client:

```bash
p-spore prompt "summarize the notes in ~/notes/this-week.md"
```

## Terminal UI

`p-spore tui` opens a full-screen client for the same background service. It reconnects by itself
if the service restarts, and leaving it never stops a running task.

![The pSpore terminal UI at 160 × 45](https://raw.githubusercontent.com/advnljs/pSpore/main/docs/images/tui.png)

- **Layout.** Sessions and workspace status sit on the left. The conversation fills the middle, with
  the current run's work steps below it, and you type at the bottom. Terminals narrower than 104
  columns get a single-column layout.
- **Sending.** Type a message and press Enter to send it to the selected session. While the session
  is busy, new messages wait in a queue; `/send-now N` sends queued message N at the next safe point.
- **Keys.** PgUp/PgDn scroll through history, Esc or `/back` closes a panel, and Ctrl+C stops the
  running task. With nothing running, press Ctrl+C twice to exit.

| Command | What it does |
|---|---|
| `/help` | List every command |
| `/new [TITLE]` · `/select ID` · `/delete [ID]` | Create, switch to or delete a session |
| `/rename TITLE` · `/pin [ID]` · `/unpin [ID]` | Rename the current session or pin and unpin a session |
| `/window TOKENS\|model` | Cap the current session's context window, or follow the model again |
| `/abort` · `/compact` | Stop the current run · compact the context now |
| `/cancel-queued N [direct]` | Cancel pending message N; add `direct` for a message waiting to send now |
| `/work [STEP_ID]` | Work history, or the redacted details of one step |
| `/config` · `/config wizard` | Show the model settings · run the guided setup |
| `/approve [ID] [once\|session\|job]` · `/deny [ID]` | Answer an approval request |
| `/agents` · `/jobs` · `/runs` · `/skills` · `/mcp` | Child agents, automation, skills and MCP servers |
| `/quit` | Leave the TUI; the service keeps running |

## Desktop app

The desktop ZIP includes Electron and the terminal client. The npm package provides the CLI and TUI.

| Platform | Desktop download | Start after extraction |
|---|---|---|
| Linux x86_64 / AMD64 | [Linux release](https://github.com/advnljs/pSpore/releases/latest), full `linux-x64` ZIP | Run `创建桌面快捷方式.sh` once |
| Linux ARM64 / AArch64 | [Linux release](https://github.com/advnljs/pSpore/releases/latest), full `linux-arm64` ZIP | Run `创建桌面快捷方式.sh` once |
| Windows 10 x64 (preview) | [Windows portable ZIP and checksum](https://github.com/advnljs/pSpore/releases/latest) | Open `pSpore.exe` or run `Create Desktop Shortcut.cmd` |

**Linux desktop setup**

1. Extract the full ZIP. It includes the Electron/Chromium runtime.
2. Run `创建桌面快捷方式.sh` ("create desktop shortcut") once. It installs the desktop and menu
   entry and the icon.
3. Launch pSpore from the desktop or the application menu. To keep it in the taskbar, right-click
   its icon and choose **Pin to taskbar** or **Add to favorites** (the wording depends on your
   desktop).

Launching it a second time brings the open window to the front. While the workspace loads, a
small startup window appears, and you can close it with its × button or Escape.

**Linux overlay upgrades.** Later versions also ship a smaller *overlay* ZIP. Run its
`./覆盖升级.sh /path/to/install` ("overlay upgrade"). It checks that the installed runtime and
architecture match, replaces the application files, keeps a rollback copy, and leaves
`~/.pspore` alone. If the runtime does not match, it stops and asks you to use the full ZIP.
Every release asset comes with a SHA-256 checksum, and published releases are never replaced.

![pSpore desktop app in the dark theme](https://raw.githubusercontent.com/advnljs/pSpore/main/docs/images/desktop-dark.png)

The desktop app uses the same service as the TUI. It also adds a few things of its own:

- **English or Chinese.** The interface follows your system language. To switch, click the
  **EN** / **中** button in the top bar; the app remembers your choice.

- **Desktop notifications.** While the window is minimized, hidden in the tray, or out of focus,
  a card appears when a reply is ready or an agent or scheduled task sends a notification. You
  also see updates from other conversations while reading the current one. The card leaves
  focus where it is. Click **Open session** to go to its conversation, or hover to keep it visible.
  Agent and scheduled-task notifications remain in the Activity panel. Closing the window keeps
  pSpore in the tray. **Quit pSpore** stops desktop popups while the background service continues.

- **Tool steps you can open.** While a run is in progress, its thinking and tool calls stay
  open. When it finishes they fold into one summary line, and you can open them again whenever
  you like.

  ![Thinking and tool calls expanded in the desktop app](https://raw.githubusercontent.com/advnljs/pSpore/main/docs/images/desktop-process.png)

- **File references by drag and drop.** Drop files or folders onto the message box to reference
  them. Dropping records only the absolute path: nothing is read, uploaded or sent until you send
  the message.
- **Clickable local paths.** Absolute paths and `file://` links in a reply open with a click. The
  folder icon next to a path shows the file in your file manager. The app checks first that the
  target exists and is a regular, non-executable file or a directory.
- **Search the current session** with <kbd>Ctrl</kbd>+<kbd>F</kbd>. The search also finds text
  inside folded tool steps.
- **Resize the session sidebar** by dragging its right edge or focusing the divider and using the
  left and right arrow keys. The app remembers the width. Double-click the divider to reset it.
  Hover over the icon beside a session to check its status. The inspector starts closed. Use the
  top bar to open it.
- **Rename and pin sessions** using the controls on each root session row. Pinned sessions appear
  first. Context compaction can update the session's automatic title and preserves names you set.
- **Keep as many sessions as you like.** The service loads pinned sessions and the 50 most
  recently used when it starts, and loads any other session when you open it. The list shows the
  newest 1,000; older sessions stay saved on disk.
- **Start a child agent or cap the context window from the title.** Right after the conversation's
  title, **Child agent** starts a child task under that session, and the **Window** button shows the
  session's context window. Drag the slider or use the arrow keys to adjust the cap in 1,000-token
  increments. The far right clears the cap and follows the automatic compaction trigger or the model limit.
- **Long histories load as you open them.** A conversation that arrives without its messages, which
  can happen in a home with many long sessions, shows that it is loading and fetches its history
  instead of looking empty.

## Configure a model

No model is configured out of the box. The service still starts, so you can check its health,
but prompts return `model_not_configured` until you set one up. The quickest way is the guided
`p-spore setup` (also `/config wizard` in the TUI, or the **Settings** button in the desktop app).
When a model ID is missing from the built-in list, saving an OpenAI or DeepSeek preset checks the provider’s current model list using your configured credentials. A listed model can then be used directly.

You can also configure everything directly:

```bash
p-spore config show                                     # current settings, secrets hidden
p-spore config set deepseek deepseek-v4-flash off       # provider, model, thinking level
p-spore config set openai gpt-5.6-terra low
p-spore config set custom-openai my-model https://gateway.example.com/v1 responses off
p-spore config key                                      # hidden input, or piped from stdin
p-spore service restart                                 # apply to a running service
```

| Provider | Use it for |
|---|---|
| `deepseek` | DeepSeek's API |
| `openai` | OpenAI's API |
| `custom-openai` | Any OpenAI-compatible endpoint. Choose `chat` or `responses` compatibility. |

API keys are written to `~/.pspore/credentials/<provider>.api-key` with mode `0600`. They are never
stored in `config.json`, sessions or logs. If your model sits behind a proxy, `config cookie` stores an
optional `Cookie` header in the same way, and `config header NAME` stores any other request header.
Use `config clear-key`, `config clear-cookie` and `config clear-header NAME` to remove them.

**Automatic context compaction** is on by default. When a conversation gets long, older turns are
summarized so that the run can continue.

```bash
p-spore config compact on 16384 20000 100000   # RESERVE  KEEP  TRIGGER  (tokens)
```

- `TRIGGER` compacts once the current context reaches this many tokens.
- `RESERVE` compacts when the context comes within this many tokens of the model's limit.
- `KEEP` sets how many recent tokens stay verbatim after compaction.

Compaction runs as soon as either `TRIGGER` or `RESERVE` is reached. The same settings are under
**Settings** in the desktop app and `/config compact` in the TUI.

Each session can also have its own **context window cap**, never larger than the model's window.
The cap sets the window shown for context usage and moves the automatic compaction point down with
it; child tasks follow the cap of the session they came from. Set it from the **Window** slider beside
the title in the desktop, with `/window TOKENS|model` in the TUI, or `p-spore session window ID TOKENS|model`. The
smallest cap is 32768 tokens.

The desktop shows an animated progress card and elapsed time while summarizing, then the token count before and after compaction. Your full chat history stays available. The progress bar is indeterminate while the model works; it does not estimate a percentage.

## Approvals

For local memory rankings, pSpore returns the ten largest resident processes with their PIDs, names and measured memory. Linux reads procfs through Node. Windows queries the system process API. When an executable path is needed and the OS denies access, pSpore requests one-time approval for a read-only retry. Cancelling preserves the original ranking.

Windows administrator diagnostics use UAC and require an administrator-controlled `Program Files\pSpore` installation and a PowerShell policy permitting the diagnostic worker. The protected, verified Node runtime can participate in that query. Linux runs a fixed system ps query. It uses sudo in a local foreground terminal or with the system-configured graphical askpass. An active, unlocked local desktop can also use its registered polkit agent when those sudo channels are unavailable. An unavailable authentication channel is reported to the session. File tools also report the blocked system operation and target.

One service-wide policy decides which tool calls need your approval:

| Mode | Behaviour |
|---|---|
| `ask_risky` *(default)* | Asks only before operations that look risky |
| `ask_all` | Asks before every tool call that changes something |
| `allow_all` (alias `bypass`) | Automatically approves ordinary tool calls, subject to configured rules. A protected process-path query still requires one-time confirmation. |
| `deny` | Refuses every tool call that changes something |

```bash
p-spore config permissions ask_risky
p-spore service restart
```

The same setting is `/config permissions MODE` in the TUI and **Settings → 权限** in the desktop app.
A running service picks up the change after a restart. pSpore is not a sandbox, so turn approvals
off only for work you already trust.

## Everyday use

```bash
p-spore status                     # service and session status
p-spore doctor                     # check Node, config, model, shell, ripgrep, MCP and the service
p-spore sessions                   # list sessions
p-spore session new "Research"     # create a session
p-spore session rename ID "Notes"  # set a session name
p-spore session pin ID             # move the session to the top
p-spore session unpin ID           # restore normal ordering
p-spore session window ID 64000    # cap the session's context window; "model" removes the cap
p-spore prompt --session ID "..."  # send to a specific session
p-spore session delete ID          # delete a session and its transcript
p-spore service logs               # recent service log
p-spore service restart            # restart the background service
p-spore help                       # every command
```

- **Sessions** are saved and restored when the service restarts. Create one with `＋` in the desktop
  app, or with `/new [TITLE]` and `/select ID` in the TUI.
- **Messages sent while a session is busy** wait in a queue and run one at a time. Choose
  `直接发送消息` ("send now") in the desktop app or `/send-now N` in the TUI to move a message ahead.
  At the next safe point, the model receives all pending “send now” messages together in order.
- **Cancel pending messages** with the `Cancel` button next to a queued or send-now message. Messages already delivered to the model are no longer in the queue.
- **Documents.** The built-in `document` tool reads `.docx`/`.doc`, `.xlsx`/`.xls`, `.pptx`/`.ppt`,
  PDF and text files. It recognizes the format from the file's contents, so a renamed file still
  works. WPS's own `.wps`/`.et`/`.dps` formats are not supported, so save those as `.docx`, `.xlsx` or
  `.pptx` first. A scanned PDF contains images rather than text and comes back empty.
- **Another home directory.** Add `--home PATH` to any command, or set `PSPORE_HOME`, to use a
  directory other than `~/.pspore`.

## Automation and extensions

### Scheduled jobs

A job is a five-field cron definition in `workspace/jobs/<job-id>.json`. Every run is recorded,
and you can trigger or cancel a run yourself. There is an example in
[`examples/jobs/heartbeat.json`](examples/jobs/heartbeat.json).

Each run of an agent job (`"kind": "agent"`) opens a new session. The desktop folds these
sessions under **Scheduled tasks**, collapsed by default, where you can read a run, reply to it
or pin it. Like any session, it compacts its context as it grows, so an agent job needs no
`budget`; `timeoutMs` bounds the whole run. If you do set a budget, its token limits add up every
model request of the run, so an agent job below 200,000 input or 32,000 output tokens is refused.
An older job file set lower still loads and runs without that budget, and the service log says so.
The newest 20 run sessions of each job, and 100 in all, are kept; a session you pinned or replied
to is yours and is never removed. Run records stay in the ledger.

```bash
p-spore schedule put job.json      # create or update a job from a file
p-spore jobs                       # loaded jobs
p-spore run <job-id>               # run one now and wait
p-spore runs                       # run history
p-spore cancel <run-id>
p-spore notifications
```

### Child agents

A child agent works on one bounded task, with its own budget and read access shared with its
parent. Like a fork, it starts with a copy of the conversation it was started from, so it already
knows the context; afterwards it works on its own as a separate session. That session opens with the
brief its parent sent and shows only the child's own work, and it stays readable after the task ends.
The parent shows one record for each task it dispatched; select it to open the child. When an agent
delegated the task, only the final result returns to that agent; a task you start yourself reports to
you in its own session. A conversation you are working in dispatches child tasks on its own, without
asking first, whenever parts of the work can run in parallel; each child still asks before protected
operations, and the budget still limits how many start. Child tasks and scheduled jobs ask before
starting further agents. To start one yourself, use **Child agent** beside the conversation's title. You can
message a running task, wait for it, or cancel it along with any agents it started. In the desktop session list, open the **⋯** menu on a finished child task and choose **Delete child task**. Confirm to remove that task and its transcript. The parent keeps the result it received, and sibling tasks remain available.

```bash
p-spore agent spawn "inspect the workspace API"
p-spore agent send <agent-id> "focus on error handling"
p-spore agents
p-spore agent join <agent-id>
p-spore agent cancel <agent-id>
```

### MCP servers

MCP servers are declared in `config.json`. Secrets are referenced indirectly through
`envRefs`/`headerRefs`, so they never appear in the file itself. Only servers marked `trusted-local`
are started, and only when they are first needed.

```bash
p-spore mcp list                   # configured servers and health, without connecting
p-spore mcp discover <server-id>   # connect and activate one trusted server
p-spore mcp tools                  # tools active in this service process
p-spore mcp ping <server-id>
```

### Skills and plugins

Put your own skills in `~/.pspore/workspace/skills/`. Each skill is a directory with a `SKILL.md`,
and nested suites such as `office/excel/SKILL.md` work too. Skills are available in every new
session. Adding a `name` and `description` in the frontmatter is recommended. Only the name,
description and path go into the prompt, and the model reads the rest when it needs to. When the
model edits a file in this directory, it asks first, because these instructions shape every later
session.

```bash
p-spore skills    # every skill, and why any one of them is not loaded
```

Host plugins, and skills that you want pinned to an exact content digest, go through a staging
directory instead. Staged content is inspected without being run (schema, paths, dependencies and
syntax only). To install it, you repeat the exact SHA-256 that the inspection showed you.

```bash
p-spore resource inspect <staging-path>
p-spore resource install <staging-path> <sha256>
p-spore resources
p-spore resource disable <skill|host-plugin> <name> <sha256>
```

## Where your data lives

| Path under `~/.pspore` | Contents |
|---|---|
| `config.json` | All settings. The desktop Settings dialog edits this file too. |
| `credentials/` | API keys, cookies and headers, each in a `0600` file |
| `workspace/` | Your skills, jobs and staging area |
| `state/` | Sessions and their transcripts, runs, approvals, notifications and audit records |
| `run/` | The local socket that clients use to talk to the service |

### View or correct memory

Run `p-spore sessions` to find a root session ID, then `p-spore session memory ID` while the service is running. It prints the paths for that conversation and for the shared `MEMORY.md`. New root sessions have an editable `notes.md` before their first prompt. For an older session, run `p-spore session memory ID --init-notes` to create missing notes. After the first successful compaction, open `checkpoint.md` to see the working summary. Use `notes.md` for corrections you want the next turn to pick up. Each session has its own notes. The same command also locates `progress.md`, where the agent can record a multi-stage task's goal, decisions and remaining work before compaction. Edit `workspace/MEMORY.md` for facts that should carry into future sessions.

## Security model

- **Single user, local only.** pSpore opens no network ports. Clients reach the service through a Unix
  domain socket. If you use a remote model, your conversation is sent to that model provider.
- **Not a sandbox.** Tools run as the user who started pSpore. With `allow_all`, the model can do
  anything that user can do, including reaching root through passwordless or cached `sudo`.
- **Code is trusted explicitly.** Pi extensions, host plugins and local MCP servers load only after
  you trust them. Skills in `workspace/skills/` count as trusted because you put them there. The model
  needs approval to edit that directory, but a shell command can still get around that check.
- **The desktop app is locked down.** The window has no Node.js or file system access and cannot
  navigate to other sites, open new windows, download files or make network requests. Every
  privileged action goes through a fixed, validated channel to the main process.

## Development

```bash
git clone https://github.com/advnljs/pSpore.git
cd pSpore
npm install
npm run check          # strict typecheck, all tests, production build
npm run desktop        # build, then open the Electron app
npm run test:electron  # desktop end-to-end checks on Linux (needs xvfb-run)
```

The developer guide (in Chinese) is [docs/project-overview.md](docs/project-overview.md). It covers the
architecture, source layout, tests and the release process. The full design is in
[docs/detailed-design.md](docs/detailed-design.md).

- [Repository](https://github.com/advnljs/pSpore) · [Issues](https://github.com/advnljs/pSpore/issues) · [Releases](https://github.com/advnljs/pSpore/releases)

## License

[MIT](LICENSE). Third-party dependencies keep their own licenses. The desktop app ships [Twemoji](https://github.com/twitter/twemoji) as a colour emoji font (graphics CC-BY 4.0, font OFL-1.1; see `src/desktop/assets/fonts/TWEMOJI-LICENSE.md`) for systems without one.
