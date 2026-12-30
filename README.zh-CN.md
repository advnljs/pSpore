# p-spore

[English](README.md) · 简体中文

**pSpore 是一款面向 Linux 和 Windows 的多平台本地 AI 工作助手。** 桌面版支持 Linux x86_64 和 ARM64，Windows 10 x64 目前为预览版。 你可以从桌面 GUI、终端 TUI 或一行 CLI 命令连接同一个后台服务。会话、长期记忆、定时任务和子 Agent 的数据都保存在你电脑的 `~/.pspore` 目录。

项目基于 [Pi](https://github.com/earendil-works/pi)（锁定 `v0.84.1`），采用 [MIT 许可证](LICENSE)开源。

如果 pSpore 对你有用，欢迎在 [GitHub 上点个 star](https://github.com/advnljs/pSpore)，这能帮更多人发现它。

**pSpore 非常适合用于信创 PC**：面向 Linux 桌面办公，提供 x86_64 和 ARM64 发行包，ARM64 构建以银河麒麟 V10、飞腾平台的 glibc 2.31 环境为适配目标。可连接自建的 OpenAI 兼容模型服务，处理本机文档、文件和日常工作任务。

![pSpore 桌面客户端（浅色主题）](docs/images/desktop-light.zh-CN.png)

<sub>截图来自实际运行的桌面客户端，使用演示数据，分辨率 1920 × 1080。更多截图见[桌面版](#桌面版)和[终端界面](#终端界面tui)两节。</sub>

## 主要功能

- **关掉窗口，任务照常进行**。会话、定时任务和子 Agent 都在当前用户的后台服务里运行。桌面版和 TUI 可以随时重连。
- **读懂本机文件**：支持纯文本、Word、Excel、PowerPoint 和 PDF；文本按 UTF-8、UTF-16 或 GB18030 自动解码。
- **过程看得见**：每次工具调用都显示名称、输入和输出；任务结束后，过程自动折叠成一行，最终回复保持在视线内。
- **长文写作**：独立文稿面板，支持流式正文、多版本、与上一版对照，导出 TXT、Markdown、DOCX、PDF。
- **高风险操作先问你**：改文件、执行命令、`sudo`、MCP 调用统一经过审批策略。
- **使用你自己的模型**：支持 DeepSeek、OpenAI，以及任何兼容 Chat Completions 或 Responses 协议的 OpenAI 兼容端点。

## 目录

- [桌面版](#桌面版)
- [Windows 10 x64 试用版](#windows-10-x64-试用版)
- [终端版快速开始](#终端版快速开始)
- [终端界面（TUI）](#终端界面tui)
- [配置模型](#配置模型)
- [审批策略](#审批策略)
- [日常使用](#日常使用)
- [自动化与扩展](#自动化与扩展)
- [数据存放位置](#数据存放位置)
- [安全边界](#安全边界)
- [参与开发](#参与开发)

## 桌面版

桌面 ZIP 内含 Electron 和终端客户端。npm 包提供 CLI 和 TUI。

| 系统与架构 | 桌面版下载 | 解压后启动 |
|---|---|---|
| Linux x86_64 / AMD64 | [Linux 发行版](https://github.com/advnljs/pSpore/releases/latest)中的 `linux-x64` 完整包 | 运行一次 `创建桌面快捷方式.sh` |
| Linux ARM64 / AArch64（如飞腾平台） | [Linux 发行版](https://github.com/advnljs/pSpore/releases/latest)中的 `linux-arm64` 完整包 | 运行一次 `创建桌面快捷方式.sh` |
| Windows 10 x64（预览） | [Windows 便携包与校验文件](https://github.com/advnljs/pSpore/releases/latest) | 双击 `pSpore.exe` 或运行 `创建桌面快捷方式.cmd` |

**Linux 桌面安装步骤**

1. 解压完整 ZIP，其中已带 Electron/Chromium 运行时。
2. 运行一次 `创建桌面快捷方式.sh`，安装桌面图标和应用菜单入口。
3. 从桌面或应用菜单启动 pSpore。想固定到任务栏时，右键任务栏图标，选择「固定到任务栏」或「加入收藏」（不同桌面环境的叫法略有不同）。

再次启动会把已打开的窗口带到前台。工作区加载期间会先显示一个启动小窗，可以点 × 或按 Esc 取消。

**Linux 覆盖升级**。之后的版本还会提供体积更小的 overlay 升级包，运行其中的 `./覆盖升级.sh /原安装目录` 即可。升级程序会先检查运行时和架构是否匹配，再替换应用文件并保留回滚备份；`~/.pspore` 中的数据不受影响。运行时不匹配时会停止并提示改用完整包。每个版本的下载资产都附有 SHA-256 校验文件，已发布的版本不会被覆盖。

![pSpore 桌面客户端（深色主题）](docs/images/desktop-dark.zh-CN.png)

桌面版与 TUI 使用同一个后台服务，另外提供：

- **中英文界面**：默认跟随系统语言；点顶栏的 **EN** / **中** 按钮即可切换，选择会被记住。

- **桌面通知**。窗口最小化、收进托盘或切到其他应用时，普通回复完成、Agent 通知和定时任务通知都会显示在桌面右下角。在前台阅读一个对话时，也会看到其他对话的提醒。提示出现时保留当前焦点，点「进入会话」才会切到对应对话，鼠标悬停可延长显示时间。Agent 和定时任务的通知可在「活动」面板回看。关闭窗口后 pSpore 留在托盘，选择「退出 pSpore」会停止桌面弹窗，后台服务继续运行。

- **可展开的执行过程**：运行中，思考与工具调用保持展开；完成后折叠为一行摘要，随时可以再展开查看输入和输出。

  ![桌面版中展开的思考与工具调用](docs/images/desktop-process.zh-CN.png)

- **拖入文件作为引用**：把文件或文件夹拖进输入框即可引用。拖入时只记录绝对路径，不会读取、上传或自动发送，直到你点发送。
- **点击打开本地路径**：回复里的绝对路径和 `file://` 链接可以直接点开；路径后面的文件夹图标会在文件管理器中定位该文件。打开前会检查目标存在，并且是普通的非可执行文件或目录。
- **搜索当前会话**：按 <kbd>Ctrl</kbd>+<kbd>F</kbd>，也能搜到已折叠的工具过程里的内容。
- **调整会话栏宽度**。拖动会话栏右侧分隔条，或将焦点移到分隔条后按左右方向键。桌面版会记住宽度，双击分隔条可恢复默认宽度。将鼠标移到会话名前的图标可查看状态。右侧检查器默认收起，点顶栏按钮即可展开。
- **重命名和置顶会话**。将鼠标移到根会话行即可操作。置顶的会话优先显示，上下文压缩会根据摘要更新自动名称，手动名称会保留。
- **会话数量不设上限**。服务启动时只载入置顶会话和最近使用的 50 个会话，其他会话在打开时再载入。列表显示最新的 1000 个，更早的会话仍保存在磁盘上。
- **在标题旁新建子 Agent、调整上下文窗口**。点击「子 Agent」可在当前会话下启动子任务。点击「窗口」后拖动滑块，或用方向键按 1,000 tokens 微调上限。拖到最右端可清除会话上限，跟随自动压缩触发窗口或模型窗口。
- **长历史打开即载入**。会话很多、历史很长时，个别会话可能先不带消息到达；打开它会显示「正在载入」并读取历史，不会显示成空会话。
- **文稿分屏**：文稿面板与对话左右分屏，分隔线可以拖动。

## Windows 10 x64 试用版

首次安装时，下载文件名为 `windows-x64-pspore-desktop-版本号.zip` 的 [Windows 10 x64 便携包](https://github.com/advnljs/pSpore/releases/latest)，解压后双击 `pSpore.exe`。双击 `创建桌面快捷方式.cmd` 即可添加桌面图标。移动解压目录后再运行一次，即可更新图标指向。包内带有 Electron 和控制台 Node 运行时，在解压目录执行 `.\pspore.cmd tui` 可打开终端客户端，执行 `.\pspore.cmd service stop` 可停止共用的后台进程。使用普通账户，将 pSpore 数据目录放在本机 NTFS 私有目录。随包的 Windows 原生程序通过 Win32 API 核验 NTFS 权限。显式 shell 命令支持 PowerShell 和 cmd 的管道模式。任务中某一步需要随包 Node 做不到的能力（如 WPS 或 Office 自动化）时，Agent 可以带独立参数运行本机已有的 `.ps1`、`.bat` 或 `.cmd`。审批显示完整调用，Windows 执行策略照常生效，被 Windows 拒绝时会如实报告为拒绝，不会当成脚本结果。交互式 PTY 和可选 Aegis 原生索引器目前仅支持 Linux。

**升级已有 Windows 版**。下载 `windows-x64-pspore-desktop-版本号-overlay.zip`，单独解压到较短的目录。双击升级包 `upgrade` 目录里的 `覆盖升级.cmd`，核对窗口列出的安装路径和版本。如果有多份安装，从列表中选择；若未找到，可点「浏览」选择含 `pSpore.exe` 的文件夹。点击「升级」后可看到正在校验的文件和已完成数量。如果提示应用仍在运行，先保存工作，再点「关闭运行中应用并升级」。如果旧版托盘拒绝退出，可以从托盘菜单退出后重试，也可以在确认已保存草稿后选择「强制关闭旧版并继续」。完成后继续使用原桌面快捷方式。升级程序会检查运行时并保留备份，对话和设置仍在原用户目录。如需还原，在升级包目录的命令提示符中运行 `覆盖升级.cmd --rollback "D:\Apps\pSpore"`，将示例路径换成实际安装目录。若提示运行时不匹配，请用完整包升级。

打开新版本后，如果窗口提示旧后台仍在运行，可以继续查看已有会话、处理审批。任务结束后点击「切换到新版后台」即可继续发新消息。终端用户也可以在新解压目录运行 `.\pspore.cmd service restart`。

**登录后打开 pSpore 窗口**。按 `Win + R`，输入 `shell:startup`，在打开的启动文件夹中放入指向实际 `pSpore.exe` 的快捷方式。登录后桌面会按需启动后台。

**单独启动后台 Agent**。关闭窗口后后台继续运行，手动停止或注销用户后结束。需要在登录时独立启动后台，可在解压目录运行 `.\pspore.cmd service enable`。后台已按需运行时，启用服务会保留当前连接，由下次登录接管。需要立即切换时可运行 `service restart`。后台停下时，重新打开 pSpore 或点击「重试启动」即可在原窗口恢复连接。运行 `.\pspore.cmd service uninstall` 可移除注册。从源码运行 `npm ci` 和 `npm run package:windows` 可生成完整包和升级包。在已登录的 Windows 桌面运行包内的 `windows-smoke.cmd`，终端会打印截图与报告目录。[详细设计与验收](docs/windows-10.md)

## 终端版快速开始

在 Linux 上使用 CLI 和 TUI 需要以下环境。

- Linux（x86_64 或 ARM64）
- **Node.js 24**（`>=24.0.0 <25`）
- 可用的 systemd 用户服务（`systemctl --user`）；WSL 或精简容器需要先启用
- 可选：`ripgrep`（文件搜索使用）。可以用 `p-spore doctor` 检查环境。

```bash
npm install --global p-spore   # 安装 p-spore 和 pspore 两个等价命令
p-spore setup                  # 引导选择模型服务、模型并输入 API Key
p-spore tui                    # 打开终端客户端
```

只想先看看用法，可以不安装直接运行 `npx p-spore --help`。

在 Linux 上首次运行 `p-spore tui` 会创建 `~/.pspore`，并安装、启用、启动用户级 `pSpore` 服务，同时尽量开启 linger，让服务开机即可启动、无需先登录桌面。退出 TUI 不会停止服务。

服务运行后（启动过 TUI，或执行过 `p-spore service install`），也可以不打开任何客户端，直接提交任务：

```bash
p-spore prompt "整理 ~/notes/本周记录.md 里的待办"
```

> npm 包只有 CLI/TUI，**不包含 Electron 运行时**。需要图形界面请下载上面的完整桌面 ZIP。

## 终端界面（TUI）

`p-spore tui` 打开一个全屏的终端客户端，连接同一个后台服务。服务重启后会自动重连；退出 TUI 不会中断正在运行的任务。TUI 的界面文字为英文。

![pSpore 终端界面（160 × 45）](docs/images/tui.png)

- **布局**：左侧是会话列表和工作区状态，中间是对话，下方列出本轮的工作步骤，最底部是输入行。终端宽度不足 104 列时自动改为单栏。
- **发送**：输入消息后按 Enter，发给当前选中的会话。会话忙碌时，新消息会进入队列；`/send-now N` 让第 N 条排队消息在下一个安全时机发出。
- **按键**：PgUp/PgDn 翻看历史，Esc 或 `/back` 关闭面板，Ctrl+C 中止正在运行的任务；没有任务运行时，连按两次 Ctrl+C 退出。

| 命令 | 作用 |
|---|---|
| `/help` | 列出全部命令 |
| `/new [标题]` · `/select ID` · `/delete [ID]` | 新建、切换或删除会话 |
| `/rename 标题` · `/pin [ID]` · `/unpin [ID]` | 重命名当前会话，置顶或取消置顶 |
| `/window TOKENS\|model` | 设置当前会话的上下文窗口上限，或恢复跟随模型 |
| `/abort` · `/compact` | 中止当前任务 · 立即压缩上下文 |
| `/cancel-queued N [direct]` | 取消第 N 条排队消息；加 `direct` 则取消正在等待直接发送的消息 |
| `/work [步骤ID]` | 工作历史，或某一步脱敏后的详情 |
| `/config` · `/config wizard` | 查看模型设置 · 运行设置向导 |
| `/approve [ID] [once\|session\|job]` · `/deny [ID]` | 回应审批请求 |
| `/agents` · `/jobs` · `/runs` · `/skills` · `/mcp` | 子 Agent、定时任务、执行记录、Skills 与 MCP |
| `/quit` | 退出 TUI，后台服务继续运行 |

## 配置模型

使用 OpenAI 或 DeepSeek 预设时，若内置目录没有填写的模型，保存设置时会用当前凭据查询服务端模型列表。服务端列出该型号后即可直接使用。

默认没有配置模型。后台服务仍会正常启动，方便检查状态，但在配置模型之前发出的任务会返回 `model_not_configured`。

最简单的方式是运行引导式的 `p-spore setup`；也可以在 TUI 中输入 `/config wizard`，或在桌面版右上角点「设置」。直接用命令配置也可以：

```bash
p-spore config show                                     # 查看当前设置（不显示密钥）
p-spore config set deepseek deepseek-v4-flash off       # 服务商、模型、思考强度
p-spore config set custom-openai my-model https://gateway.example.com/v1 chat off
p-spore config key                                      # 隐藏输入 API Key，也可从 stdin 读取
p-spore service restart                                 # 让运行中的服务应用新设置
```

| 服务商 | 适用场景 |
|---|---|
| `deepseek` | DeepSeek 官方 API |
| `openai` | OpenAI 官方 API |
| `custom-openai` | 任意 OpenAI 兼容端点，例如自建模型网关；可选 `chat` 或 `responses` 协议 |

API Key 保存在 `~/.pspore/credentials/<服务商>.api-key`（权限 `0600`），不会写入 `config.json`、会话或日志，也不要放进命令参数、项目文件或 Git。模型服务需要代理认证时，可用 `config cookie` 以同样的方式保存 Cookie，或用 `config header 名称` 保存其他请求头；对应的 `config clear-key`、`config clear-cookie`、`config clear-header 名称` 用于删除。

**自动压缩上下文**默认开启：对话变长时，较早的内容会被总结，任务可以继续进行。

```bash
p-spore config compact on 16384 20000 100000   # 预留  保留  触发（单位：token）
```

- **触发**：当前上下文达到这个长度就压缩。
- **预留**：距离模型上限只剩这么多 token 时也会压缩。
- **保留**：压缩后原样保留的近期内容长度。

两个条件先到哪个就按哪个触发。桌面版「设置」和 TUI 的 `/config compact` 中有相同选项。界面上「上下文」显示当前上下文长度，「累计用量」显示整个会话消耗的 token，两者分开统计。

每个会话还可以单独设置**上下文窗口上限**，不会超过模型自身的窗口。上限决定「上下文」显示的窗口大小，自动压缩的触发点也随之降低；子任务沿用它所属会话的上限。在桌面版用标题旁的「窗口」滑块、在 TUI 用 `/window TOKENS|model`，或运行 `p-spore session window ID TOKENS|model` 设置。上限最小为 32768 token。

压缩时，桌面版会显示动态进度卡片、阶段提示和耗时；完成后显示压缩前后的 token 数。模型生成摘要时使用不确定进度条，不虚构百分比；完整聊天记录仍可查看。

## 审批策略

查询本机内存占用前十的进程时，pSpore 直接返回 PID、进程名和内存用量。Linux 用 Node 读取 `/proc`，Windows 使用系统进程接口。任务需要受保护的程序路径、且实际读取遇到权限拒绝时，pSpore 才针对本次只读复查申请批准。取消后仍可查看普通权限取得的排名。

Windows 的管理员复查使用 UAC，需要受保护的 `Program Files\pSpore` 安装和允许执行诊断程序的 PowerShell 策略；符合完整性要求的包内 Node 可参与该次执行。Linux 通过系统的 `ps` 执行固定查询。前台终端或已配置图形 askpass 的桌面使用 sudo；缺少这两个入口时，已解锁且活跃的本地图形会话可使用系统注册的 polkit 认证窗口。桌面后台缺少认证入口时会显示具体原因。文件工具也会报告系统拒绝的操作和路径。

整个服务使用同一套审批策略：

| 模式 | 行为 |
|---|---|
| `ask_risky`（默认） | 只在看起来有风险的操作前请求批准 |
| `ask_all` | 每个会修改内容的工具调用都请求批准 |
| `allow_all`（别名 `bypass`） | 常规工具调用按配置的规则自动批准。受保护进程路径的复查仍须单次确认 |
| `deny` | 拒绝所有会修改内容的工具调用 |

```bash
p-spore config permissions ask_risky
p-spore service restart
```

TUI 中用 `/config permissions 模式`，桌面版在「设置 → 权限」。修改后需要重启服务才会生效（桌面版自己启动的服务会自动重启）。pSpore 不是沙箱，只在你信任的工作环境里关闭审批。

## 日常使用

```bash
p-spore status                       # 服务与会话状态
p-spore doctor                       # 检查 Node、配置、模型、Shell、ripgrep、MCP 与服务
p-spore sessions                     # 会话列表
p-spore session new "工作计划"        # 新建会话
p-spore session rename ID "研究笔记"    # 重命名会话
p-spore session pin ID               # 置顶会话
p-spore session unpin ID             # 取消置顶
p-spore session window ID 64000      # 设置会话上下文窗口上限；写 model 恢复跟随模型
p-spore prompt --session ID "..."    # 发给指定会话
p-spore session delete ID            # 删除会话及其记录
p-spore service logs                 # 服务日志
p-spore service restart              # 重启后台服务
p-spore help                         # 全部命令
```

- **会话**会持久保存，服务重启后自动恢复。桌面版点「＋」新建；TUI 用 `/new [标题]` 新建、`/select ID` 切换。
- **会话忙碌时发送的消息**会自动排队，按顺序逐条处理。点「直接发送消息」（TUI 中用 `/send-now N`）可以提前发送。多条等待直接发送的消息会在下一个安全时机按顺序一起交给模型。
- **取消排队消息**：点击消息旁的「取消」。普通排队消息和等待直接发送的消息都可取消；已经发送给模型的消息不再属于队列。
- **文档读取**：内置 `document` 工具支持 `.docx`/`.doc`、`.xlsx`/`.xls`、`.pptx`/`.ppt`、PDF 和纯文本，并按文件内容而不是扩展名判断格式，改过扩展名也能读。WPS 私有的 `.wps`、`.et`、`.dps` 不支持，请先另存为标准 Office 格式；扫描版 PDF 只有图片，需要先做 OCR。
- **使用其他数据目录**：任何命令加 `--home 路径`，或设置环境变量 `PSPORE_HOME`。

## 自动化与扩展

### 定时任务

在 `workspace/jobs/<任务ID>.json` 中用五段式 cron 定义任务，示例见 [`examples/jobs/heartbeat.json`](examples/jobs/heartbeat.json)。每次执行都有记录，也可以手动触发或取消。

agent 任务（`"kind": "agent"`）每次执行都会新建一个会话。桌面端把这些会话折叠在“定时任务”分组里，默认收起；展开后可以查看执行过程、继续回复或置顶。它和普通会话一样会随上下文增长自动压缩，所以 agent 任务不需要设置 `budget`，整次执行的时长由 `timeoutMs` 限制。如果设置了 budget，其中的 token 上限会累计整次执行中的每一次模型请求，所以低于 20 万输入或 3.2 万输出 token 的 agent 任务会被拒绝。更早写入的任务文件若低于该值，仍可加载，执行时不使用这个 budget，并在服务日志中说明。每个任务保留最近 20 个执行会话，全部任务合计保留 100 个；置顶过或回复过的会话归你所有，不会被清理。执行记录始终保留。

```bash
p-spore schedule put job.json      # 从文件创建或更新任务
p-spore jobs                       # 已加载的任务
p-spore run <任务ID>                # 立即执行一次并等待完成
p-spore runs                       # 执行记录
p-spore cancel <执行ID>
p-spore notifications              # 通知
```

### 子 Agent

子 Agent 独立处理一项有边界的任务，拥有自己的预算，并与上级共享读取权限。它像 fork 一样从派生它的会话复制一份当前对话，开始时就了解上下文；之后作为独立会话工作：这个会话以父 Agent 派发的任务说明开头，只显示子任务自己的工作，任务结束后仍可查看。父会话里每个派出的子任务只显示一条记录，点击即可打开对应的子会话。由 Agent 委派的子任务只把最终结果交回该 Agent；你自己发起的子任务在它自己的会话里汇报。你正在使用的会话遇到可以并行的独立工作时，会主动派发子任务，无需先审批；子任务执行受保护操作前仍会请求批准，预算仍限制派发数量。子任务和定时任务再派发 Agent 时仍需审批。想自己发起，点对话标题旁的「子 Agent」。运行中可以给它发消息、等待它完成，或连同它派生的子 Agent 一起取消。任务结束后，在桌面会话列表打开该行的「⋯」，选择「删除子任务」并确认，即可删除该子任务和它的聊天记录。父会话收到的结果和其他子任务会保留。

```bash
p-spore agent spawn "检查工作区的 API"
p-spore agent send <agent-id> "重点看错误处理"
p-spore agents
p-spore agent join <agent-id>
p-spore agent cancel <agent-id>
```

### MCP 服务

MCP 服务在 `config.json` 中声明，凭据通过 `envRefs`/`headerRefs` 间接引用，不直接写进配置文件。只有标记为 `trusted-local` 的服务会启动，而且只在第一次用到时才连接。

```bash
p-spore mcp list                   # 已配置的服务及状态（不会主动连接）
p-spore mcp discover <server-id>   # 连接并启用一个受信服务
p-spore mcp tools                  # 当前服务进程中可用的工具
p-spore mcp ping <server-id>
```

### Skills 与插件

自己的 Skill 放在 `~/.pspore/workspace/skills/`：每个 Skill 是一个带 `SKILL.md` 的目录，也支持 `office/excel/SKILL.md` 这样的嵌套结构，新会话即可使用。建议在 frontmatter 中写好 `name` 和 `description`。提示词里只放名称、描述和路径，模型需要时再读取全文。模型修改这个目录里的文件前会先请求批准，因为这些说明会影响之后的每个会话。

```bash
p-spore skills    # 列出所有 Skill，以及未加载的原因
```

Host 插件，以及需要按内容摘要固定版本的 Skill，要先放进 staging 目录：检查只看结构、路径、依赖和语法，不会执行其中的代码；安装时必须回填检查时显示的 SHA-256。

```bash
p-spore resource inspect <staging-path>
p-spore resource install <staging-path> <sha256>
p-spore resources
p-spore resource disable <skill|host-plugin> <name> <sha256>
```

## 数据存放位置

| `~/.pspore` 下的路径 | 内容 |
|---|---|
| `config.json` | 全部设置；桌面版「设置」修改的也是这个文件 |
| `credentials/` | API Key、Cookie 和请求头，每项一个 `0600` 私有文件 |
| `workspace/` | 你的 Skills、定时任务和 staging 目录 |
| `state/` | 会话及其记录、执行记录、审批、通知与审计 |
| `run/` | 客户端连接后台服务使用的本机 socket |

### 查看和修正记忆

后台运行时，用 `p-spore sessions` 找到根会话 ID，再执行 `p-spore session memory ID` 查看该会话和全局记忆的实际路径。新建根会话在首次提问前就能编辑笔记。旧会话可用 `p-spore session memory ID --init-notes` 创建缺失的笔记。首次成功压缩后，打开 `checkpoint.md` 可查看工作摘要。在 `notes.md` 中添加或修正内容，下一轮工作就能读到。命令也会列出 `progress.md` 的路径，Agent 可在首次压缩前把多阶段任务的目标、决定和待办记在这里。希望未来的其他会话也继承的事实，写入 `workspace/MEMORY.md`。

## 安全边界

- **单用户、仅本机**：pSpore 不监听任何网络端口，客户端通过 Unix domain socket 连接服务。使用远端模型时，对话内容会发送给所配置的模型服务。
- **不是沙箱**：工具以启动 pSpore 的用户身份运行。`allow_all` 意味着模型可以做该用户能做的任何事；如果有免密或已缓存的 `sudo`，影响可能扩大到 root。
- **代码需要显式信任**：Pi 扩展、Host 插件和本地 MCP 服务只有在你信任后才会加载。`workspace/skills/` 中的 Skill 由你自己放入，视为已信任；模型修改该目录需要审批，但 Shell 命令仍可能绕过这项检查。
- **桌面窗口权限受限**：页面没有 Node.js 和文件系统权限，不能跳转外部网站、打开新窗口、下载或发起网络请求；所有需要权限的操作都经由固定且经过校验的通道交给主进程处理。

## 参与开发

```bash
git clone https://github.com/advnljs/pSpore.git
cd pSpore
npm install
npm run check          # 严格类型检查、全部测试、生产构建
npm run desktop        # 构建并打开 Electron 桌面版
npm run test:electron  # Linux 桌面端到端检查（需要 xvfb-run）
```

- [开发者指南](docs/project-overview.md)：架构、目录结构、测试与发布流程
- [详细设计](docs/detailed-design.md)：完整设计与 v1 验收契约
- [源码仓库](https://github.com/advnljs/pSpore) · [桌面版下载](https://github.com/advnljs/pSpore/releases) · [npm 包](https://www.npmjs.com/package/p-spore) · [问题反馈](https://github.com/advnljs/pSpore/issues)

本项目采用 [MIT 许可证](LICENSE)。第三方依赖遵循各自的许可证。桌面版内置 [Twemoji](https://github.com/twitter/twemoji) 彩色 emoji 字体（图形 CC-BY 4.0，字体 OFL-1.1，见 `src/desktop/assets/fonts/TWEMOJI-LICENSE.md`），供没有彩色 emoji 字体的系统使用。
