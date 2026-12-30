# Module: Electron Desktop

## 2026-12-30 桌面会话栏宽度

工具栏下方会话栏右边的 10px 栅格间隙可拖动，不占列表的滚动条。默认 300px，范围 248–432px，左右方向键每次调整 16px，Home / End 到边界，双击或回车恢复默认宽度。宽度上限为窄窗口中的对话与文稿预留空间。拖动取消时恢复先前宽度，松手或键盘调整后才保存偏好。行首用带本地化提示和无障碍名称的图标显示状态，运行中的圆环遵从减少动态效果偏好。标题独占首行，日期在第二行，悬停和键盘焦点下让位给管理按钮。标题与摘要各自单行省略并保留完整提示。

## 2026-12-17 旧 Win10 命令行升级 V3

`scripts/windows/build-compat-upgrade.mjs` 现在生成命令行脚本。打包时写入 overlay 的 `Win10 Console Upgrade.cmd`。CMD 使用 certutil 核验 node.exe 自身的 SHA-256（与打包流程共用固定值），再用该 Node 提取升级器到本次临时目录。原清单、载荷、锁、日志和备份沿用原位置。Windows Script Host 运行 compat-idle.js 查询 WMI，只有确认本次 Node 且没有同安装的其他进程时，退出码 22 才表示可继续。管道输出不参与进程判定。脚本不自动停止任何程序，无法确认占用情况则退出。

## 2026-12-17 会话上下文细调

标题栏 `contextWindowStops` 在 32,768 与跟随端点之间列出整千值，保留外部精确值，常用值通过原生 datalist 提供刻度和吸附。数值大于百万时显示至千位。窗口弹层宽度 560px，按会话容器限制宽度和锚点位置。保持原来的上限来源、去抖和未收到保存回执时的保护。

## 2026-12-17 Windows 安装脚本

升级进程检测和桌面快捷方式共用 `scripts/windows/app/powershell-result.mjs`。PowerShell 将 JSON 按 UTF-8 字节直接写入一对 RS / US 分隔符，Node 严格接收唯一一段。升级包在载荷以外带一份辅助程序，便携版随 resources/app 更新。安装元数据允许 UTF-8 BOM，异常指出文件。单文件入口复用同一套源码，临时释放辅助文件，沿用原清单和载荷。

## LLM 重试状态（2026-12-11）

会话下方的 `#run-activity` 在等待重试时使用琥珀色显示次数与倒计时。第 10 次重试仍失败时显示红色 LLM 错误，恢复或停止时退出重试状态。桌面切换或重新连接后读取当前会话快照，文案沿用现有中英翻译表。

## 会话窗口滑块上限 = 设置里的压缩触发窗口（0.1.80）

- 运行时 `context` 快照新增 `configuredTriggerTokens`：开启自动压缩时为设置里的触发值（不受会话上限影响）；原 `triggerTokens` 仍是本会话实际压缩阈值 `min(触发值, 有效窗口 - 预留)`。桌面 `validation.ts` 校验该字段。
- `renderer.ts` 的 `contextWindowCeiling(context)`：触发值小于模型窗口时，滑块最右端 = 触发值（`follows: "settings"`，标签「{tokens} · 跟随设置」）；否则 = 模型窗口（「跟随模型」）。档位只取小于最右端的值；最右端发 `tokens: null`。存储的上限高于最右端时，滑块停在最右端，提示「当前上限 … 高于这里的最大值，拖动后会被替换」。设置或上限在别处变化且未在拖动/保存中时，面板按新值重填。
- 回归：`test/desktop/child-sessions.mjs` 断言最右端「100k · 跟随设置」、提示含触发值、档位数、按键防抖只保存一次、别处设的 120k 上限提示，以及触发值大于模型窗口时回到「跟随模型」；`test/integration/session-context-window.test.ts` 断言 `configuredTriggerTokens`。

## 存量会话历史补齐、标题旁子 Agent 与窗口滑块（0.1.78）

- 历史补齐：`renderer.ts` 的 `loadOlderHistory(automatic)` 用共享 `missingHistoryPage`（`src/ui/shared/protocol-state.ts`）计算缺页：有 `messageOffset` 时取其前一页；消息为空但 `messageCount` 更大时取尾页（兼容旧 Daemon 发来的空快照）。`renderConversation` 末尾调用 `fillShortTranscript`：所选会话缺历史且 `scrollTop < 240` 就自动拉取；消息为空且缺历史时显示 `.history-loading`「正在载入这段对话…」，不显示欢迎页。拉取失败后 `HISTORY_RETRY_MS`（4 秒）内不再拉取（滚动触发的也一样：切换会话替换内容时滚动位置会变，会触发 scroll 事件），计时到后重绘再试。`applyTranscriptPage` 对空会话接受到达末尾的页作为尾部。
- 标题行：`#session-title` 后的 `.session-title-actions` 含 `#session-spawn-button`（「子 Agent」，`uiIcon("spawn")`，父会话为所选视图的根）和 `#context-window-button`；状态组里不再有窗口标签。会话行操作恢复为重命名、置顶、删除三个，悬停留白 90px。
- 窗口滑块：`#context-window-popover`（标题行内绝对定位，按钮下方滑出，`prefers-reduced-motion` 时无动画）。档位 `contextWindowStops`：32768、常用十进制档（5 万至 800 万）中小于模型窗口的、CLI 设过的非档位值，最后一档是模型窗口=跟随模型（发 `tokens: null`）。`input` 实时显示，`change` 后 260 ms 防抖再发 `session.context-window`，保存串行；保存成功后等快照回声（`awaiting`）期间滑块不回跳。点外部、Esc、再点按钮关闭，关闭时把未发出的位置发出。旧 `#context-window-dialog` 已删除。
- 回归：`test/desktop/child-sessions.mjs` 新增三类缺历史会话（旧后台空快照、共享后的空窗口且首拉失败、只带最新 3 条），断言不出现欢迎页、请求页码、失败后不风暴重试；标题控件断言位置、子 Agent 父 id、滑块键盘防抖、点轨道起点、Esc、End 恢复跟随模型、点外部关闭；截图 00a/00b、07–09。

## 会话行「新建子 Agent」与上下文窗口标签（0.1.77；0.1.78 起入口移到标题旁，对话框改为滑块，见上节）

- 侧栏底部的 `#agent-compose-toggle` 与内嵌表单已删除。`createSessionActions` 在重命名前加 `.session-spawn`（`uiIcon("spawn")`），点击 `openAgentCompose(sessionId)` 打开 `#agent-compose-dialog`（显示「父会话：名称」，表单仍为 `#spawn-form`/`#spawn-objective`），`submitAgentCompose` 发送 `{ action: "agent.spawn", objective, parentId: 该行会话 }`。行内有四个按钮，悬停时 `.session-item` 右侧留 118px。
- `#context-window-button`（会话标题区，模型名之后）显示「窗口 {formatTokens(context.window)}」，有上限时加 `.capped`；点击打开 `#context-window-dialog`，目标是所选会话的根（子任务视图编辑其根会话）。保存时前端先按 32768 至模型窗口校验，再发 `session.context-window`；「跟随模型」发 `tokens: null`。IPC 解码见 `src/desktop/ipc-contract.ts`，快照校验允许 `rootSession.contextWindow` 和 `context.modelWindow`。
- 回归：`test/desktop/child-sessions.mjs` 断言无全局按钮、行操作 4 个 SVG、行内新建对话框派发的父 id、上下文窗口超出模型窗口时报错、保存后标签显示上限；截图 07–09。

## emoji 字体与界面 SVG 标记（0.1.76）

- `src/desktop/assets/fonts/twemoji.woff2`：`twemoji-colr-font` 15.0.3（Mozilla twemoji-colr 构建的 COLR/CPAL Twemoji，Emoji 15.0），许可证与署名在同目录 `TWEMOJI-LICENSE.md`（字体 OFL-1.1，图形 CC-BY 4.0）。`scripts/copy-desktop-assets.mjs` 复制到 `dist/desktop/assets/fonts/`，随 `dist/**/*` 进 app.asar，因此 overlay 也携带。
- `styles.css` 顶部 `@font-face "pSpore Emoji"`（带 emoji 的 unicode-range，不含 ASCII），`--font-sans`/`--font-mono` 中排在 Noto Color Emoji / Segoe UI Emoji / Apple Color Emoji 之后；通知窗口同样声明并在 CSP 加 `font-src 'self'`。mac/Windows 仍用系统 emoji。
- `src/desktop/renderer/icons.ts` 的 `uiIcon(name)` 生成内联 SVG（pin、pencil、close、child、back、check、enter、external），替换原先依赖字体的 📌 ✎ ✕ ↳ ← ✓ ↵ ↗。英文文案键由「← 回到父会话」改为「回到父会话」。
- 验证：`test/desktop/child-sessions.mjs` 用 CDP `CSS.getPlatformFontsForNode` 读取 emoji 段落实际字体；验证工作流移除 `fonts-noto-color-emoji` 并设 `PSPORE_EXPECT_BUNDLED_EMOJI=1` 时断言由自带字体绘制。

## 子会话、派发记录与会话切换（0.1.76）

- `conversationRows(messages, offset, running, tasks)` 新增两类行：`brief`（子会话第 0 条消息，显示为「父 Agent 派发」，正文是任务目标，带「← 回到父会话」）和 `dispatch`（父会话里每个子任务一条记录，按 `parentMessageCount` 插在派发那一轮之后；锚点早于已加载窗口则跳过，恰在窗口前一条则放在窗口开头；没有 `parentMessageCount` 的任务不放在末尾，委派任务出现在其结果回送的位置，否则只在会话列表里）。
- 带 `<child-task-result>` 标签的回送消息不渲染；记录已删除的任务显示为不可点的「任务记录已不在」。
- `childTaskRows` 只取 `parentId` 为当前会话、且创建时间不早于根会话的子任务。卡片点击 `selectSession(agent.sessionId)`；子会话无视图时按钮禁用。
- 已结束的子会话（`retired` 或任务终态）禁用发送，占位提示改为只读说明，`submitComposer` 直接提示不提交。
- 会话切换：`motion.ts` 设置 `ticker.lagSmoothing(0)`，消息与 hero 入场只做位移不改透明度。原因是 autoAlpha 入场加 GSAP 默认 lagSmoothing（单帧超过 500 ms 只推进 33 ms），慢机器上内容长时间保持透明。
- 回归：`test/desktop/child-sessions.mjs`（Linux Electron，1920 × 1080；`PSPORE_DESKTOP_SHOTS` 指定目录时保存截图），由 `scripts/electron-smoke.mjs` 在 `task-controls.mjs` 之后运行。


## 子任务操作、工作区计数与对话宽度

已结束的子任务行提供「⋯ → 删除子任务」。确认前可以取消；当前查看的子任务结束或被删除时，桌面优先回到可用的父会话。删除其他子任务保留当前选择。工作区「运行中任务」合计正在运行的根会话、子任务和自动化运行；根会话单独执行压缩也计入。子任务和自动化的底层会话视图只计一次。「自动化运行」另显示排队或运行数与账本总数。

AgentRecord 是子任务状态的来源。子任务进入终态至底层会话关闭之间，列表、会话头、等待提示、取消操作和运行计数立即反映任务已经结束。

对话的标题、用户和助手消息、工具卡和输入框随中央面板宽度使用相同的横向留白。长表格与代码块可在自身区域横向滚动。对应样式在 `src/desktop/renderer/styles.css`。Electron 冒烟测试以历史消息的标识和相对视口的位置检查滚动稳定性，以适应虚拟列表重测高度。

## 2026-12-07 会话列表名称与摘要

根会话使用 `presentSessions` 提供的名称和摘要。第一行加粗，未命名时显示缩略 ID，悬停可见完整 ID。第二行显示压缩摘要或首条用户消息。两行可独立截断，日期、状态、置顶和管理按钮沿用原布局与行为。TUI 使用同一套优先级。

## Windows 桌面重新打开

再次运行 `pSpore.exe`、从托盘打开和点击离线横幅的「重试启动」，共用后台启动入口。原 `DaemonBridge`、历史和输入草稿留在当前窗口。重复请求共用一次服务启动。被动重连仍只尝试连接，明确停服后等用户再次打开或点击重试。发现文件缺失时显示可操作的离线状态。

## 计划任务列表

桌面收到带有 `jobsChanged` 的后台状态事件时单独重新加载 `jobs.list`，并丢弃旧连接或旧请求的列表响应。所有任务都在检查器的滚动区显示。初次连接、重连和手动刷新也复用同一取数逻辑。

## 2026-12-04 会话列表操作

根会话行提供重命名和置顶按钮。重命名使用支持键盘提交与取消的对话框。保存时校验当前对话框处于打开状态，取消后立即重新打开时，新会话 ID 由新一次打开操作设置。共享列表排序显示置顶根会话及其子会话，取消置顶恢复按创建时间排序。

## 2026-12-03 桌面语言切换与草稿

Windows 与 Linux 共用 Electron 实现。切换语言前，渲染器把选中会话、原会话记录 ID、未发正文、附件引用及光标选区交给当前窗口的主进程。新页面初始化时只取一次，按会话身份还原。离开已恢复的草稿时暂存在窗口内存中，切回时在空白输入框中恢复。原会话被删除或记录被替换时丢弃对应草稿。语言偏好单独保存；草稿与附件路径仅存在内存。

切换语言后初始化新页面时，复用原会话的草稿和选区，跳过冷启动的面板入场动画。动画会短暂隐藏会话面板，导致浏览器把已恢复的键盘焦点退回正文。普通首次打开窗口继续播放原有动效。桌面 smoke 在重载后等待绘制，再直接向当前焦点输入，检查替换选区的内容经过后台连接仍然保留。

## Windows 升级窗口与旧版托盘

图形升级器单独计时文件校验的实际进展。工作进程重复报告同一阶段、单位、计数、总量和路径时，连续 30 秒后在状态栏显示进度未变化的时长。文件或计数前进后复位，关闭进程和替换文件阶段使用各自的状态。此提示不干预升级事务。

`scripts/windows/overlay-gui.ps1` 负责选择、进度和显式关闭确认。找到原安装后先校验包内 Node 的摘要，再调用 `apply-overlay.mjs`。文件校验使用四条并行有界读取、真实计数和当前文件，窗口在慢文件和关闭进程时继续计时。`overlay-processes.mjs` 按执行路径、PID、创建时间、账号及登录会话识别进程。已有终端或另一个登录会话占用时给出对应操作提示。正常关闭失败的旧版托盘窗口可以另外确认强制退出，确认绑定当次展示的实例。回滚复用现有同卷备份与升级日志。

Windows 升级包的目录发现使用 Windows 自带接口读取运行实例和快捷方式。打开新版便携桌面后，路径记录位于 `%LOCALAPPDATA%\pSpore\PortableInstallations`。每次查找都重新验证程序结构和版本。桌面只对与当前执行文件及 PID 相符的升级退出请求执行正常关闭。

## 旧后台切换

`DaemonBridge` 从当前连接的握手判断工具兼容性。旧实例仍提供历史、流式输出、审批和取消。横幅的切换按钮在后台空闲时可用。点击后由主进程查询该实例的最新 `status.get`，核对连接、会话队列、运行、审批及子任务，随后使用当前安装的服务入口重启并等待不同实例。旧端保存设置时等显式切换后应用。正式入口的回归在 `test/integration/desktop-daemon-bridge.test.ts`。

## 2026-12-02 滚轮阅读过程组

`src/desktop/renderer/renderer.ts` 在工具过程结算时保留滚离底部、仍在视口中的展开过程组。焦点可以留在输入框，阅读无需先展开工具卡或选择文字。结算时处于底部的过程组默认收起。真实 Electron 回归在 `src/desktop/conversation-smoke.ts`，核对工具卡的屏幕位置与滚动位置。

## 2026-12-02 连续工具调用的阅读位置

`src/desktop/renderer/renderer.ts` 在每个已展开的过程组内按调用 ID 保留工具卡，活动栏按活动 ID 更新最近的项目。工具摘要默认收起，状态、输入与结果就地更新。用户展开的卡片和选中的内容在结算时仍可阅读；虚拟列表在当前会话内保留焦点行，并在下一帧统一测量。回归在 `src/desktop/conversation-smoke.ts` 与 `src/desktop/application.ts` 的 Electron 场景。

## 2026-12-02 唤醒进度条

`application.ts` 在工作区与后台连接步骤之间发送真实阶段，`renderer/renderer.ts` 复用稳定连接状态，显示有文字标签的进行中进度条。启用减少动态效果时显示静止的轨道标记。连接、启动失败和重试状态与现有草稿和发送逻辑独立；`scripts/electron-smoke.mjs` 的提前输入用例覆盖了连接前后进度。

Windows 升级包位于独立的 `upgrade` 目录。两个 CMD 入口选择原安装并调用其中的 Node。`scripts/windows/apply-overlay.mjs` 校验两套运行时的 SHA-256 和清单中每个程序文件，将新文件放到安装目录同一卷的暂存区。退出占用该安装的进程后才交换文件。安装目录中的事务记录用于恢复，备份位于 `.pspore-backup-*`。从升级包运行 `覆盖升级.cmd --rollback "原安装目录"` 可还原。正常用户数据位于独立 home，更新时继续沿用。回归用例由 `node --test scripts/windows/overlay.test.mjs` 执行。

Windows 0.1.57 完整和升级包携带相同的四个中英文 Chromium 语言文件。旧安装的整个 `locales` 随应用事务进入回滚备份。版本 2 的备份用 `.pspore-backup-v2-*` 目录，旧更新器仍能读取它自己的历史备份。新更新器同时识别两种事务，恢复旧事务时保留当时未受管理的语言目录。

重复应用同一版本时先比对已安装的受管目录和文件。全部匹配后，只读核对升级包的目录、清单摘要和包版本，校验成功后直接返回。同版本受管文件损坏或有多余项时走正常修复并保留备份。没有事务记录的历史暂存目录留在原处。

Windows 便携包构建时，`scripts/windows/package.mjs` 使用仓库锁定的 esbuild，将随包两份 TypeBox 各自的公开入口一起打包，共用的模块写入独立文件。各份库仍有自己的注册表，原有包路径、入口和声明文件保留。`scripts/windows/smoke.mjs` 使用成品中的两份库分别注册格式，并通过解释执行与编译执行验证同一规则。此步骤用于随包的独立 Node 减少 NTFS 上零散模块读取。

## 2026-12-01 冷启动工作区与草稿

桌面在显示工作区前注册经过来源校验的 IPC。渲染进程可以在准备私有 home、启动服务或等待认证连接时编辑草稿。发送仍须当前连接实例与内核快照一致。早按回车保留内容，不排队自动发送。服务启动失败时横幅显示原因，可在原窗口重试；设置、模型校验与文稿导出按需加载。Linux 与 Windows 复用此时序，各平台沿用原服务和权限实现。

Windows 的 `scripts/windows/shortcut-shell-link.cs` 封装系统 Unicode 接口 IShellLinkW 和 IPersistFile，随 ZIP 复制到 resources。Node 负责文件冲突检查和暂存，创建快捷方式时才调用该适配层。

Windows 便携包由随包的 Node 运行 `resources/desktop-shortcut.mjs`，通过 Windows PowerShell 和 Shell API 取得当前用户桌面目录并写入目标 `pSpore.exe`、安装目录和图标。再次运行可更新 pSpore 自己创建的链接，同名外来项目保留。桌面会话栏按会话 ID 持有行和按钮，增删或后台更新时保留其他行的鼠标、键盘焦点与点击目标。


Windows x64 便携包在隔离目录安装生产依赖。扫描 `node_modules` 时用 `package-lock.json` 的可选包 `os` / `cpu` 声明清理其他平台的变体，并验证保留的每个 `.node` 都是 Windows x64 PE。入口为 `scripts/windows/package.mjs`。


## Windows 便携桌面

`pSpore.exe` 与控制台 Node 共享 `resources/app/dist`。桌面主进程用 Electron shell 打开/定位通过校验的本地目标。Windows 成品自测通过 GUI 的鼠标事件、键盘输入与窗口捕获验证和 CLI 的连接，并输出指定视口的截图。

## 2026-11-30 共享 Electron 启动卡静态化

- `src/desktop/splash/styles.css` 将已有减少动态效果外观设为默认，移除等待期间三条圆点呼吸和一条轨道动画。启动阶段继续经 `DesktopStartup.setMessage` 更新状态文字，卡片保留 `role="status"` 的礼貌播报、不定进度语义及按钮和 Esc 取消。工作区动效由独立 renderer 管理，Linux 原生 GTK 使用独立 `native/startup.c`。
- Win10 x64 软件模拟器用同一 `f4ebfce` 和 home 先后对照默认动效与系统减少动态效果。Node 子进程创建后约 18–20 秒的累计采样，默认组 GPU 进程约 22.53 CPU 秒、Agent 1.88，静态组各 Electron 子进程约 0.61–2.81、Agent 18.33。静态组缓存较热，数据支持移除启动卡循环，整体启动耗时仍需同口径复测。

## Win10 与 Linux 的桌面设置路径

- 桌面「保存」先顺序写入模型和索引设置，再重启一次后台 Agent。桥接继续自动重连，只有接入新实例后才报告已应用。保存部分失败或 Agent 重启失败时保留原始错误与实际的落盘结果。
- TUI 连接到重启后的新实例时刷新配置。配置已经保存但 Agent 未能重启时，终端仍显示保存结果与后台错误。桌面和 TUI 的凭据提示使用适用于 NTFS 与 POSIX 的私有目录表述。
- `scripts/windows/client-smoke.cmd` 在 1920 × 1080 的已登录 Win10 桌面与 160 × 45 的真实控制台中检查两个生产入口。它使用独立 Agent home 和回环占位模型，检查桌面保存引起的实例更新、TUI 创建的会话以及 TUI 退出后仍可由 CLI 访问的后台状态。
- Linux 实跑对照确认同一构建的 Electron 与不同目录内的 Node TUI 双向打开都复用活动实例。Linux GUI 1920 × 1080、TUI 160 × 45 实测共享会话、设置保存仅重启一次、保存后 Esc 关闭设置、外部停起后的两端重连，以及 TUI/托盘退出后后台仍在运行。Colima 的 Chromium OS 沙箱启动被环境拒绝，UI 验收使用其隔离显示会话，独立服务与测试进程已清理。

## 2026-11-24 0.1.45/0.1.46 界面美化与提示修正

- 压缩卡：图标改为三行“文本收拢”线条（仍沿用 `.compaction-sheet` 类与 `context-fold` 动画，reduced-motion 下为 none）；步骤改为编号徽标 + 文案的三列网格（完成 ✓、进行中脉冲）；耗时为胶囊；成功/失败/中止/无需压缩各有边框与色调。
- `compactionNotNeeded()`：Pi 的 “Nothing to compact” / “Already compacted” 显示为中性 `data-tone="quiet"` 的「暂时无需压缩」与说明，不再红色报错，也不显示耗时。手动压缩命令被用户中止或无需压缩时，提示行显示「压缩已停止」/「暂时无需压缩」。
- `perform()` 的失败提示去掉 Electron 的 `Error invoking remote method '…': Error:` 前缀。
- 排队行压缩为约 38px：三条排队消息完整显示不再被裁切；状态改为胶囊（继续排队为中性、直接发送为琥珀色并带左侧强调线）；按钮 hover 分别为蓝/红色调。
- 检查器「最近通知」的「进入会话」放进 `.notification-actions`，右对齐的描边胶囊按钮带 → 箭头。
- 新增文案已补英文：`暂时无需压缩`、`会话内容还不多，保留完整上下文即可`、`上下文刚刚精简过，新的对话积累后再压缩`。

## 2026-11-17 后台通知与托盘

- `application.ts` 创建 `DesktopNotifications` 并转发 bridge 事件；正常关闭窗口改为隐藏，托盘提供打开/退出。smoke 仍按已有关闭方式清理隔离 Daemon。
- `desktop-notifications.ts` 创建独立通知窗并处理主进程路由；`notification-model.ts` 负责通知去重、来源 session 解析与 workArea 定位；`notification/` 是隔离 preload 和 HTML/CSS/TS 卡片。
- `notification.open` 为 main→renderer 的界面帧，不新增 Daemon 命令。目标不存在则显示活动面板；历史通知也提供「进入会话」。主窗口 API 权限不扩大。
- 实测：`npm run test:notifications`，PC 内容视口 1920×1080，覆盖关闭保留、失焦显示、点击跳转、合并/旧按钮保护、悬停/超时、重连、双主题双语、长文本、reduced-motion、IPC 隔离。
- 完全退出桌面客户端后不弹窗；再次启动不重放已有通知。实现边界与维护位置详见 `module-notifications.md`。

## 2026-11-16 压缩进度与队列取消

- `renderer/compaction-panel.ts` 维护固定 DOM 的压缩状态卡：loading 叠页动画、不确定进度条、阶段提示、耗时、成功 token 对比、失败/中止结果；完成 8 秒后收起，失败可主动关闭。动画沿用 cobalt paper token/GSAP，CSS 只动 transform/opacity，并支持 reduced-motion。
- 压缩状态来自 `SessionMetadata.compaction`，不依赖 renderer 的短期 activity 列表；压缩按钮处理中禁用，避免重复请求。
- `queue.cancel` 对 follow-up/steering 都显示取消按钮；按队列签名复用 DOM，流式 token 不再重建按钮；仅收到后端状态才移除消息，发送失败保留并提示。
- `DaemonBridge.bootstrap()` 通过共享 reducer 跟随 durable 事件刷新状态，缓存最多 200 条 transcript；切换语言/重载窗口能恢复压缩状态和队列，避免带最新 cursor 返回启动时的旧快照。
- GUI 验收：`npm run test:context-queue`，真实 Electron + Daemon/UDS + 本机 HTTP/SSE 演示模型，真实鼠标点击/键盘输入，1920×1080；覆盖双主题/双语、队列取消（普通及压缩暂存）、刷新恢复、动画/reduced-motion、自动/手动压缩、成功/失败/中止。


## 2026-11-11 中英双语界面（0.1.44）

- 共享核心 `src/desktop/i18n.ts`（无 DOM/Node）：`DesktopLocale = "zh-CN" | "en"`、`localeFromLanguageTag`（仅 `zh*` 为中文）、`formatMessage`（`{name}` 占位）、`translateMessage`（缺词回落中文）。
- 渲染层 `src/desktop/renderer/i18n.ts`：`locale` 在模块加载时确定（localStorage `pspore.desktop.locale` > `navigator.language`；非浏览器环境即单元测试固定中文）；`t("中文原文", params)`；`translateStaticDocument` 按原文翻译 `index.html` 文本与 title/aria-label/placeholder，`data-i18n="原文#上下文"` 处理一词多义（文稿视图的「修订」→ Changes，顶栏「修订」→ Revision）；`LANGUAGE_SWITCH` 定义顶栏 EN/中 按钮（以目标语言书写）。0.1.44 的切换方式为保存偏好后调用 `location.reload()`。
- 英文词典 `src/desktop/renderer/messages-en.ts`（以中文原文为键，约 370 条）；主进程 `src/desktop/main-i18n.ts` 的 `mt()` 与 `MAIN_EN_MESSAGES`：对话框标题、设置/索引保存提示、本地路径与系统打开错误、导出提示。窗口每次 `bootstrap(locale)` 上报语言，主进程据此切换并写入 `<userData>/interface-locale`，下次 Electron 启动小窗（`splash.ts` 读 `?lang=`）沿用。原生 GTK 启动窗（C）未翻译。
- smoke 模式下 `--home` 存在时 userData 改为 `<home>/electron`，开发者自己的主题/语言偏好不再影响验收。`electron-smoke.mjs` 与 `article-stream-smoke.mjs` 固定 `--lang=zh-CN`。
- 同期修复：运行中自动展开的工具卡片在完成后不再保持展开（只记住用户点击，不记住程序打开触发的 toggle）；运行状态行不再把整轮 `run.*` 事件当工具显示成「执行 run」。
- 测试：`test/unit/desktop-i18n.test.ts`（词典覆盖 index.html 与全部 `t()`/`mt()` 键、英文无中文、占位符一致、渲染层无绕过 `t()` 的中文、主进程语言跟随）。README 截图脚本英文模式会在截图前扫描整个界面不得残留中文（语言按钮除外）。

## 2026-11-11 折叠过程排版与标题修复

- `renderMessage` 的顺序固定为「角色标签 → 思考 → 正文」。此前思考框插在标签之前且 `.settled-thinking` 无外边距，标签直接压在思考框下沿（用户反馈的折叠内挤压）。
- `.process-body` 改为 `flex` 列 + `gap: 10px`，子项外边距归零，步骤间距统一；过程内助手步骤隐藏重复的「PSPORE」标签，正文 14.5px；思考框后接内容时留 10px。
- 工具行：名称不再 `overflow-wrap: anywhere`（窄栏会折成单字竖列），改为单行省略、最多 45%，`title` 显示全名；展开箭头改为同一个 `›` 旋转 90°，不再用基线不同的 `⌄`。
- 页头标题：`max-width: min(70%, …)` 以自身内容宽度为基准，任何标题都被截掉约三成。现在标题列 `flex: 1 1 0`、h2 `max-width: 100%`，模型名随之完整显示；`#session-title` 带完整 `title` 提示。
- 任务列表复选框以列表项行高居中：注册 `@property --md-task-line`（`<length>`）在 `li` 上取 `1lh`，避免在复选框内用 `lh` 量到自身 11px 字形。
- `conversation-smoke.ts` 新增断言：过程内可见步骤间距 ≥ 8px、思考框与后续内容间距 ≥ 8px；短标题 `scrollWidth <= clientWidth`。

## 2026-11-11 工具过程与 token 指标

- `conversation.ts` 把连续工具调用、中间思考及过程回复组合为一组；运行时展开，完成后默认折叠，最终回复独立。手动展开状态、虚拟列表与搜索穿透保持协同；内容按需挂载。
- 工具标题显示工具名与命令、路径等关键参数，详情分别显示脱敏输入和输出，失败状态保留。Pi adapter 映射历史调用关联，旧消息仍可展示。
- 页头分别显示当前上下文估算（≈）与累计用量，提示中可见窗口和有效压缩阈值；自动压缩期间显示进行中状态。
- `conversation-smoke.ts` 由真实 Electron smoke 调用，以 1920×1080 验证过程折叠、展开、失败、输入搜索、无横向溢出，以及 16k 当前上下文/280k 累计用量的区分。2026-11-11 发布验收另加入超长中文路径/命令、输入换行无溢出及标题/状态几何分离断言。

## 2026-10-12 loading 尽早可见

- 入口 `main.ts` 不静态导入业务模块；`showStartupWindow` 完成首帧、原生显示及页面就绪后，才 `import("./application.js")`。
- `application.ts` 接管主窗口、IPC、工作区与 systemd 初始化、smoke 和业务退出；仅测试需要的 `DaemonSupervisor` 使用动态导入，避免生产 GUI 额外加载完整 Pi SDK。
- `window-security.ts` 共用会话/窗口安全策略；`renderer-diagnostics.ts` 共用受限诊断缓冲和页面就绪等待，不依赖业务或第三方模块。
- 关闭 loading / Escape 可在业务模块载入前直接退出；载入后走已有 bridge/owned-daemon 清理。重复启动在轻量入口唤回现有窗口。
- `scripts/electron-smoke.mjs` 的 `verifyEarlyStartup` 将最小启动依赖复制到隔离目录；替身业务模块在求值瞬间验证 splash 已可见且页面 ready，业务依赖缺失也不影响 loading 出现。
- 后续修改须保持首屏静态依赖足够小：业务依赖放到 `application.ts` 或更晚的位置，避免将模型、服务或工作区初始化重新带入入口依赖图。

## 2026-10-12 淡色品牌、启动窗与任务栏入口

- `assets/pspore.svg` 为可编辑图标源，`pspore.png` 为同源 512×512 系统窗口图标；renderer、startup、桌面菜单统一使用。PNG 可用 `gdk-pixbuf-thumbnailer -s 512 src/desktop/assets/pspore.svg src/desktop/assets/pspore.png` 重生成（仅维护资源时需要，正常 build 不需要额外工具）。
- `splash/{index.html,styles.css,splash.ts}` 是 512×332 的透明无边框窗口，包含 480×300 淡色卡片、取消按钮与减弱动画支持。无 preload / Node 权限，沿用导航与会话安全边界。
- main 在初始化 home/服务前显示 splash，按启动阶段更新文案，renderer 的 ready 标志完成后显示主界面并销毁 splash；启动失败显示错误，取消启动关闭窗口。
- Linux `app.setDesktopName("pSpore.desktop")` + `--class=pSpore` 对齐已有 Desktop Entry 与 `StartupWMClass`；Linux 启动窗使用原生 `type: splash`，供窗口管理器和任务栏识别为临时启动界面；Electron 43 的 `skipTaskbar` 仅在 macOS/Windows 实现，不依赖它隐藏 Linux 启动窗。生产进程 single-instance lock 将二次启动路由到已有窗口并恢复最小化。
- 快捷方式安装器将 PNG/SVG 安装到 XDG hicolor 目录，Desktop Entry 用稳定 `Icon=pspore`。electron-builder `extraResources` 将图标放在 `resources/icons`，full 与 overlay 均携带；升级更新快捷方式时同步更新图标。
- 测试：`scripts/electron-smoke.mjs` 检查 splash 首屏/安全/资源/无溢出及切换后销毁；release-scripts 集成测试检查图标落地、应用标识和移动安装路径后固定入口不变。

## 模块职责

提供 Linux Electron 43 桌面客户端，同时保持 Daemon 为唯一权威状态 owner。main process 连接私有 UDS；preload 暴露最小 API；sandboxed renderer 负责可丢弃状态归并与 DOM 展示。

## 入口文件

- CLI：`node dist/cli/main.js desktop`
- npm：`npm run desktop`
- Electron main：`src/desktop/main.ts`
- renderer：`src/desktop/renderer/index.html`、`renderer.ts`、`article-panel.ts`、`composer-file-references.ts`、`store.ts`、`styles.css`
- preload：`src/desktop/preload.cjs`

## 关键文件

- `ipc-contract.ts`：离散 `DesktopCommand` union、严格 decoder 与 protocol mapping。
- `daemon-bridge.ts`：UDS owner、cursor、gap/reconnect、snapshot、连续 delta coalescing。
- `src/service/system-service.ts`：生产桌面/TUI 共用；自动注册、启用并连接 systemd user service，窗口退出不停止服务。
- `src/daemon/supervisor.ts`：只用于 Electron smoke 的隔离临时 Daemon；`src/desktop/daemon-supervisor.ts` 保留测试兼容导出。
- `src/settings/llm-settings*.ts`、`compaction-settings.ts`：GUI/TUI/CLI 共用严格设置 decoder/service；验证并原子持久化 Provider、模型、Base URL、自动 compact 阈值、自定义兼容 API 与私有 API Key 引用，保存前用 Pi `ModelRuntime` 验证模型可解析。
- `src/ui/shared/virtual-list.ts`：GUI 变高历史窗口索引；Fenwick tree 提供 `O(log n)` 视口定位与测量更新，`isScrollNearEnd` 统一判定是否恢复尾部跟随。
- `validation.ts`：snapshot/event/result 的结构、类型、深度、节点和 string 上限。
- `src/ui/shared/activity.ts`：与 TUI 共享的 cowork 活动归一、工具事件合并、语义摘要、结果/耗时与脱敏详情。
- `src/desktop/renderer/composer-file-references.ts`：拖入路径校验、去重/数量限制、短名称展示与路径引用消息序列化；不访问文件内容。
- `security.ts`：BrowserWindow security flags、严格 CSP 与 exact local navigation 检查。
- `smoke-fixture.ts`：只由显式 `--smoke-fixture` 使用的长内容、agent、run、MCP/resource 和审批视觉状态。
- `scripts/copy-desktop-assets.mjs`：构建时复制 CJS preload、HTML 与 CSS。
- `scripts/electron-smoke.mjs`：真实 Daemon + Electron + Xvfb 自包含验收。

## 对外接口

preload 仅暴露：

- `bootstrap()`：读取 connection、authoritative snapshot、cursor 与版本。
- `dispatch(command)`：发送严格 allowlisted action；不接受 channel 名或协议 type。
- `getSettings()`：只返回模型设置和 `hasApiKey` / `hasCookie` 布尔状态，不返回 secret。
- `saveSettings(settings)`：发送严格解码的模型设置；owned Daemon 自动重启应用，external Daemon 只保存并提示用户重启。
- `getPathForFile(file)`：仅调用 Electron `webUtils.getPathForFile` 解析用户从操作系统拖入的 `File`；不接受路径字符串、不读取文件或目录。
- `subscribe(listener)`：订阅 main 已校验的 connection/snapshot/event/delta frame。
- `exportArticle(request)`：把当前会话已保存的文稿版本导出为 txt、md、docx 或 pdf。转换在 main process，见 `module-articles.md`。

支持根 session create/delete/auto-prompt/queue-send-now/abort/compact、approval resolve、job/run、subagent、MCP 与 trusted resource 操作。所有 session 动作携带 renderer 当前选中的严格 sessionId；resource IPC 只接受单层 staging name，renderer 不能提交任意绝对路径。

## 内部依赖

`ProtocolClient`、Kernel snapshot/event types、已有 Application UDS commands、resource staging root。renderer 不依赖 Electron、Node 或 Daemon implementation。

## 外部依赖

仅使用已锁定的 dev toolchain `electron@43.3.0`；renderer 无新增 framework/runtime dependency。自动视觉验收依赖 Linux `xvfb-run`。

## 注意事项

- 窗口初始尺寸由 `desktopInitialSize()` 按主显示器 work area 收敛（上限 1920×1080，下限 1180×720），首次显示时 `maximize()`；smoke 路径不走该分支，仍用显式 `setContentSize`。
- `.app-shell` 是 flex column 而非固定行 grid：连接横幅 `display:none` 时固定模板会留下空轨道与 gap，导致首屏底部留白。
- BrowserWindow 固定 `contextIsolation=true`、`sandbox=true`、`nodeIntegration=false`、`webviewTag=false`、`webSecurity=true`。
- main 拒绝权限请求、下载、外部/非 exact-file 导航、新窗口、webview 和 HTTP(S)/WS 请求；HTML CSP 不允许 remote content、inline script、object、form 或 frame。
- renderer 所有动态内容都通过 `textContent`/Text node 写入，不使用 `innerHTML`；Markdown 也走 `src/ui/shared/markdown.ts` 解析 + `markdown-view.ts` 建 DOM 的两段式，绝不拼 HTML 字符串。
- Markdown 支持标题、围栏代码（含 streaming 未闭合围栏）、引用、有序/无序/任务列表、分隔线、GFM 表格与行内标记。外部链接仍是可复制的惰性文本；本地绝对路径、`file://`、本地 Markdown 链接与仅含路径的行内代码渲染为打开按钮，紧随其后有一个文件夹图标，点击即在文件管理器中定位该路径。左键打开，右键可选择打开或在文件管理器中选中。`src/desktop/local-path.ts` 校验路径存在且为普通文件或目录；直接打开仍拒绝可执行文件和 `.desktop`，定位目录允许它们。实际启动交给 `src/desktop/system-open.ts` 的 `xdg-open`（不等待应用退出）和 `FileManager1.ShowItems`，不再使用会一直不返回的 `shell.openPath`。页面导航限制不变。
- 当前会话搜索：会话标题栏的搜索按钮或 Ctrl/Cmd+F 打开。匹配针对已加载消息正文和正在生成的草稿，而不是只扫虚拟列表里看得见的节点；Enter / Shift+Enter / F3 在结果间跳转，Esc 关闭。命中用语义色标出，当前一处更亮。
- 设置弹层含“权限”区，写入共享 `permissionMode` → `config.permissions.mode`；选择 `allow_all` 时必须显示 bypass 风险告警，保存结果文案也会复述该风险。
- 设置弹层含“自动压缩”区，配置 `enabled/reserveTokens/keepRecentTokens`；旧客户端未发送这些可选 IPC 字段时保持当前值，避免 overlay 升级窗口重置配置。
- transcript 只创建变高虚拟窗口中的消息节点，完成消息 DOM 使用 128 项 LRU 缓存；streaming frame 合并到下一 animation frame。renderer/store 返回不可变当前引用，不在每个 delta 上 `structuredClone` 全历史。
- **transcript 的子节点只能用 `reconcileChildren()` 更新，不得用 `replaceChildren`**。`replaceChildren` 即使把同一批节点原样挂回去也会先全部摘下，读者的选区随之塌陷——流式期间每帧都会发生，于是"回复还在写的时候复制不了任何东西"。`reconcileChildren` 必须**先删后排**：先摘掉不再需要的子节点，再按顺序归位；反过来在一个将被删除的节点前插入，会把它后面的每个节点都搬移一次，代价与整棵重建相同。虚拟 padding 是两个常驻元素，只改高度。
- 流式气泡建一次、就地更新（`createStreamingView`）。思考正文写进同一个 Text 节点；正文走 `createMarkdownSurface`，按 `src/ui/shared/markdown-stream.ts` 的块 key 公共前缀只重建解析结果真正变了的块，所以已经写出来的段落连同其中的选区都留在原地。思考区与正文区用 `hidden` 开关而不是增删——smoke 探针因此要用 `:not([hidden])` 选择它们。
- 读者按住选区时，贴底跟随让位，虚拟窗口也会保住那条消息（`VirtualHeightIndex.range(..., keep)`）；超出 40 条的旧滚动历史仍然放手，否则要把中间几千条一起渲染。
- transcript 使用显式 `followTail` 状态：首次进入/切换 session 默认贴底，滚离底部 24px 以上即暂停；浏览历史期间普通 render、异步高度测量与 streaming delta 都不得修改用户滚动位置，重新到达底部后才恢复自动跟随。高度测量回调必须读取最新状态，不能捕获上一帧的贴底布尔值。
- reasoning 流式时使用独立面板，完成后通过 `RuntimeMessage.thinking` 保留在过程组，仍不混入最终正文。`conversation.ts` 按连续工具步骤分组，结束后默认折叠，最终回复独立显示；展开状态有界缓存。已折叠组按需挂载内部节点，搜索会展开所有祖先 details。
- 工具调用通过 `toolCalls` / `toolCallId` 配对，标题显示工具名与命令/路径等参数，展开显示输入和输出；输入沿用活动面板脱敏及长度限制，article 继续使用正文发布裁剪。结果缺少调用历史时保留旧格式工具输出卡。
- `conversation-smoke.ts` 在真实 Electron 中验证执行、结束折叠、展开状态保留、失败标记、输入搜索与横向溢出。`PSPORE_SMOKE_KEEP_OPEN=1` 可在显式 smoke 模式验收后保留隔离预览窗口；关闭窗口仍会清理自有 Daemon。
- snapshot 是权威恢复点；renderer event gap 不猜状态，main bridge 断开并重新获取 snapshot。
- 桌面启动先以 create-only 方式初始化 home，再安装/更新 systemd user unit 并 `enable --now`；renderer 只连接 UDS。退出只关闭 bridge，不停止服务。smoke 路径显式绕过 systemd，防止测试污染真实用户服务。
- systemd directive 必须按各自语法生成：`ExecStart`/`Environment` 可逐参数加引号，`WorkingDirectory` 不得用同一个整值 quoting helper；systemd 245 会把该引号当成路径字节并报“path is not absolute”。路径保留合法空格，只对 `%` specifier 做 `%%` 转义。
- renderer 通过语义色变量提供持久化深色/浅色主题，默认浅色（白天模式），localStorage 键 `pspore.desktop.theme` 可覆盖；正文/消息/输入分别不低于 `15/15.5/15px`，设置字段不低于 `14px`，辅助标签不低于 `11.5px`。
- 视觉语言为 "cobalt paper"（2026-08-22 重构，替代旧 "spore print"）：浅色为默认主题——冷白纸面 `#f4f7fb` + 白面板 + 深藏青墨字 `#16243d`，主强调色是钴蓝 `#2563eb`（仅用于主按钮、焦点环、选中态、链接、用户消息）；深色是去饱和板岩藏青 `#0b1119` 底 + 分层表面 + 发丝级边框，单一克制蓝 `#5f8dff`，无渐变光晕（避免廉价感/广告感）。语义色：`--live` 存活/成功、`--honey` 等待与审批告警、`--rust` 失败、`--lichen` 用户消息。标识符（session id、会话标题、指标、状态、代码）统一用 mono，人类语句用 sans。topbar 无卡片化（透明浮于 canvas），panel 用发丝边框替代重阴影。
- composer 键盘行为：Enter 直接发送；Ctrl/Cmd+Enter、Shift+Enter、Alt+Enter 插入换行；`event.isComposing` 时忽略（中文输入法合成回车不发送）。发送按钮 kbd 提示为 `↵`。
- composer 拖拽行为：文件/目录 drop 只加入最多 32 个按绝对路径去重的可移除引用，保留现有文字且不触发 submit；目录不递归展开，renderer 不读取/复制/上传内容。发送时把引用追加为带 JSON 引号的绝对 `@` path token，成功后清空、失败时保留。
- 动效由 GSAP 3.15 驱动（`src/desktop/renderer/motion.ts` 封装）：应用入场编排（topbar/三栏 stagger expo.out）、会话切换消息 stagger 入场、新消息单条滑入（流式 delta 不重复触发）、设置/审批弹层出入场（含退出动画后置 `hidden` 与状态守卫防竞态）、连接徽章状态切换弹性脉冲、发送按钮按压微动效。所有动效在 `prefers-reduced-motion: reduce` 或引擎缺失时立即降级为直接显示。
- GSAP 以 UMD 构建 vendored 进产品：`node_modules/gsap/dist/gsap.min.js` 由 `scripts/copy-desktop-assets.mjs` 复制到 `dist/desktop/renderer/vendor/gsap.min.js`，index.html 以 classic script 加载（CSP `script-src 'self'` 允许同源）；renderer 通过 `import type { gsap } from "gsap"` 取类型、运行时读 `window.gsap`，不引入 bundler。安全测试 `desktop-security.test.ts` 已显式放行且仅放行 `./vendor/gsap.min.js` 与 `./renderer.js` 两个本地脚本路径，内联与其它 src 仍被拒绝。
- 会话正文测量宽度固定 `820px`，长代码块在自身容器内横向滚动；消息 meta 用 mono 小写标签加细线分隔；左栏用缩进 + `└` 型连接线呈现 agent 树（`--session-depth`），右侧标记显示会话状态。
- 左栏 `＋` 创建独立持久根会话并立即切换；composer 只有普通发送，运行中由服务端自动 follow-up。每条 follow-up 以“继续排队”标识并提供“直接发送消息”按钮。
- 消息队列同时渲染 `followUp` 与已提升的 `steering` 状态：后者继续以用户术语“直接发送消息”显示，并提示会在当前工具步骤结束后发送；不能因为从 follow-up 队列移出就在 tool 完成前消失。
- 所有桌面宽度上右侧检查器默认关闭，可从顶栏手动展开。`<=1320px` 检查器为覆盖抽屉；`<=1160px` 会话栏也转为抽屉。左栏底部常驻 `工作区` 摘要（运行/MCP/资源/待批准），与 TUI 的 WORKSPACE 块保持同一组指标。
- GUI 文案统一中文（含 notice、错误与空状态）；只有 `src/ui/shared/activity.ts` 的 cowork label/summary 保持英文，因为 TUI/CLI 要求英文且两端共用同一归一层。
- activity inspector 对 started/updated/completed 工具事件只保留一张持续更新的卡片，使用与 TUI 一致的 cowork label、状态点、目标、结果与脱敏详情；其他运行/系统活动保持可见。
- 布局为 conversation-first：左侧会话常驻，右侧 activity/automation/integration/resource 共用一个按需检查器；`<=1320px` 使用覆盖抽屉，不压缩主会话，未实现 mobile layout。文稿面板例外：任何尺寸都是对话旁的可拖动分屏列（见 `module-articles.md`）。
- Provider 下拉精确提供 DeepSeek、OpenAI、自定义 OpenAI。只有自定义 OpenAI 开放 Base URL 和 Chat/Responses 选择，预设 Provider 使用固定默认 endpoint/API。
- API Key 与 Cookie 保存到 `credentials/<provider>.api-key` 与 `<provider>.cookie` 且 mode `0600`；`models.json` 只存私有文件读取引用，Cookie 写入 `headers.Cookie`。renderer 始终只看见 `hasApiKey` / `hasCookie`。
- smoke 使用 2048×1200 Xvfb screen 承载 `1920×1080` 主视口，并补测 `1440×900`、`1180×720`；1007 条历史 fixture 断言实际 message DOM 少于 40，并实测上滚后静置不回底、streaming delta 不抢位置、回到底部后新消息恢复尾随。CDP 真实拖入一个文件和一个目录，断言 active overlay、两个路径引用、草稿保留且 submit 次数为零。工具完成 frame 发出前即断言“直接发送消息”队列可见，并确认 follow-up 可并存。报告同时覆盖 thinking/正文分区及完成后隐藏、旧三模式 composer 不存在、外部/拥有 Daemon、双主题、compact 设置、计算后字号、响应式收纳、overflow、焦点、隔离、重连与 IPC allowlist。虚拟 transcript 固定 `scroll-behavior:auto`：平滑滚动会让 1000+ 条历史的自动尾随在采样时仍停在中段，导致 streaming 尾消息不可见。
- GitHub GUI 发行产物使用全量 `pspore-desktop-<version>-linux-x64.zip`（含可点击的 `创建桌面快捷方式.sh`）与 overlay `pspore-desktop-<version>-linux-x64-overlay.zip`（完整应用 payload，不含 Electron/Chromium）；版本与 npm/package 对齐。快捷方式先安装 `XDG_DATA_HOME/pspore/bin/pspore-desktop-launcher`，安装路径单独保存并将 stdout/stderr 追加到 `XDG_STATE_HOME/pspore/desktop-launcher.log`，Desktop Entry 不再写错误的带引号 `Path`。
- overlay 携带 `overlay-manifest.json`、`payload/resources/{app.asar,app.asar.unpacked,app-update.yml}` 与 updater；只接受 manifest 中 Electron 精确版本和 Linux `x64|arm64` 架构匹配的完整安装，使用目标 Electron-as-Node 计算目录 SHA-256、执行升级前后 CLI 自检、保留 `.pspore-backup-*`，并重启 ExecStart 指向同一安装目录的 pSpore systemd user unit。
- 打包入口是 `npm run package:desktop`（当前原生架构）或 `scripts/package-desktop.sh <version> <x64|arm64>`；SEA 必须复制同架构 Node，跨架构请求会在下载/写产物前拒绝。脚本会生成 CLI、全量 zip、overlay zip 及三份 SHA-256。`Package Linux ARM64` 使用 ARM runner + glibc 2.31 容器执行完整检查、PC Electron smoke、ELF/运行时验证；`main`/手动运行上传 14 天预览 artifact，正式 tag workflow 把它作为 ARM release producer，与 x64 producer 都成功后统一创建不可变双架构 Release。12 项资产按 `ARM64 / Kylin V10` 与 `x86_64` display label 分类，Release notes 同步提供两个架构章节。
- 主工作区使用 `body` flex + `.app-shell` 纵向拉伸，初始加载即铺满窗口高度。

## 常见修改点

新增用户动作时同时修改 `DesktopCommand` decoder、protocol mapping、renderer 控件和测试；不得增加通用 `send(channel, payload)`。模型设置改动同时检查 shared decoder/service、desktop IPC alias、TUI/CLI、owned/external restart 语义与 secret 回读。新增 Kernel 顶层字段或 event type 时优先修改 shared protocol reducer，再同步 main validation。修改视觉布局后运行 `npm run test:electron`，并用 `PSPORE_KEEP_SMOKE=1` 检查深色、浅色、设置、响应式和审批截图。


## 2026-09-07：GSAP 动效层与 overlay 整包升级

- `src/desktop/renderer/motion.ts` 扩展为完整动效词汇表：`setReconnectingPulse`（重连呼吸循环）、`tweenMetric`（修订/上下文/缓存/计数数字 tween）、`revealListItems`（会话与活动列表 stagger，超出上限只淡入）、`revealPanel`（检查器 tab 切换）、`toggleBannerMotion`（离线横幅滑入滑出）、`popChips`（拖入文件引用）、`flipStatusChip`（会话状态变化）、`crossfadeText`（状态行）。全部只动 transform/opacity，遵守 `prefers-reduced-motion`，vendored GSAP 缺失时每个 helper 立即降级为直接赋值。
- 高频渲染保护：会话列表与活动列表用签名比较，只有集合真正变化才重放动画，流式增量不会每帧重启 stagger。
- 连接呈现改用 `stableConnection`，`document.documentElement.dataset.reconnecting` 与徽标 `data-reconnecting` 供样式和 smoke 断言使用；smoke 新增 `reconnectMasked`，要求短暂掉线先被遮蔽、随后真实掉线仍会显示。
- overlay payload 从“仅 `resources/`”改为“完整安装目录减去 Electron/Chromium 运行时清单”，updater 在安装根目录整体替换、备份到 `<install>/.pspore-backup-*`、输出 `[ NN%] …` 进度、升级后重跑随包的 `创建桌面快捷方式.sh` 使已有桌面快捷方式指向本次升级目录。`scripts/linux/overlay-upgrade-gui.sh` 提供 zenity/kdialog 的目录选择与进度条，无对话框工具时回落终端模式。

## 输入框的文件与目录引用（2026-09-22）

- 三条入口走同一条 `addComposerFileReferences()`：拖拽（`webUtils.getPathForFile`）、「选择文件」按钮、「选择文件夹」按钮。渲染器自己没有任何路径来源，只有这些。
- **文件和目录必须是两个按钮、两次调用**：Linux 的 GTK 选择器只认 `openFile` 与 `openDirectory` 其中一个，同时给两个时静默按目录处理，于是「选文件」永远选不到文件。`pspore:desktop:composer:attach` 因此带 `kind` 参数。返回时仍用 `stat` 判定实际类型，因为符号链接可能答出另一种。
- 只发送路径，不读内容。
- bootstrap 多了一个 `places` 字段（`desktop` / `home`），由 Electron 主进程用 `app.getPath()` 解析——本地化的目录名（例如「桌面」）因此不需要渲染器去猜。字段是可选的：`DaemonBridge` 不知道 Electron，只有主进程能填。
- 首页第三条示例点击后会把桌面目录挂成引用，让"把目录交给它"这件事在被解释之前就出现在屏幕上。

## 0.1.40 原生启动入口

- 桌面/任务栏稳定 launcher 先进入 GTK3 原生 loading，再启动 Electron；详见 `module-native-startup.md`。Electron 轻量 `main.ts` 支持原生 IPC 接管与 HTML splash 回退。
- loading 的显示顺序为：原生首帧 → Electron → 业务/后台 → 主窗口可见 → 隐藏 loading。原生 ELF 随 overlay 的 `resources/` 更新，固定入口身份不变。
- x64 原生启动器以旧工具链构建，最高 GLIBC 符号需求为 2.10；打包统一拒绝高于 2.17 的 helper。稳定 launcher 捕获进入 C main 之前的动态加载错误并回退 Electron，正常退出和取消不触发重新启动。

## Windows 桌面冒烟验收

便携包的 `src/desktop/windows-smoke.ts` 在 1920 × 1080 CSS 像素下，检查 renderer 隔离、CLI 创建的会话、已加载的设置弹层、返回焦点及输入框实际响应。在发布验收中还需查看设置和工作区两张原图。物理桌面分辨率和 Windows 缩放比例单独记录。

普通桌面在 bootstrap、排队事件处理和第一帧界面完成后标记可交互。作业、资源、子 agent、MCP、工具及技能列表随后在后台刷新。连接新实例会重新取数；过期回复不覆盖当前连接的列表或用户最新的提示。Linux 与 Windows 使用同一个 renderer。
