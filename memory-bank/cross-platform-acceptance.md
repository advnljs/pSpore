# 实体 Win10 与 Linux 验收

### 0.1.67 候选桌面与安装

产品提交 `0a2a7cf`。0.1.66 的正式 Linux x64 桌面双向切换中英文时，原会话、草稿和反向选区都保留，但随后五个原生按键落到页面正文。0.1.67 跳过这次重载的入场动效。独立 Ubuntu 验收在正式 0.1.66 桌面包中仅替换已核过摘要的候选 renderer，使用 X11 键盘从原选区直接编辑，按回车只向原会话发送一次；外部终端先取得焦点时仍能在那里完整输入。内容视口为 1920 × 1080。完整候选的 Electron 回归也已通过。[正式版复现](https://github.com/advnljs/pSpore/actions/runs/47109848941) · [独立输入及外部焦点验证](https://github.com/advnljs/pSpore/actions/runs/47111602173) · [完整桌面回归](https://github.com/advnljs/pSpore/actions/runs/47110942262)

| 候选环境 | 已完成的验证 |
| --- | --- |
| Windows 托管构建机 | 完整 ZIP 为 212,246,088 字节，覆盖包为 40,894,281 字节。实际解压后用包内 Node 跑 CLI，启动 Electron，再应用覆盖包并重开。两次工作区与设置页截图均为 1920 × 1080。原始记录位于 `0.1.67/windows-packaged-smoke/`。[构建与升级验证](https://github.com/advnljs/pSpore/actions/runs/47110969174) |
| Linux ARM64 | 独立 CLI、完整包和升级包构建及该架构的桌面 smoke 均通过。[ARM64 构建](https://github.com/advnljs/pSpore/actions/runs/47111040309) |
| Ubuntu x64 | 完整包、升级包及 CLI 的摘要在构建和实装两个作业分别通过。对正式 0.1.66 安装覆盖升级后，5 个会话保留，4 个已有对话的历史逐字节不变。用户文件、原运行时及备份均经过核对。1920 × 1080 真实桌面切换中→英→中，反向选区保持，直接键入替换后向原会话成功发送一次。这份无凭据预览包缺少可选的 Aegis 搜索原生程序。[原生构建](https://github.com/advnljs/pSpore/actions/runs/47112410209) · [实际升级与键入](https://github.com/advnljs/pSpore/actions/runs/47112744546) |
| Ubuntu x64 与 Windows Server 2022 x64 | 两端分别从空 prefix 安装同一份冻结 npm 包，核对 704 个文件、两个命令入口、隔离后台及其重启后的会话。Windows 使用 runner 的既有高完整性令牌。归档为 915,474 字节，SHA-256 为 `4ce6411adcfa31e8f80dac2fe076b4c4545887162545e0a39afbb38a90849a88`。Ubuntu 的 `npm run check` 共 476 项，462 通过、14 项平台跳过，编译产物与 Git 一致。[冻结包两端实装](https://github.com/advnljs/pSpore/actions/runs/47111112318) |

本次产品修改涉及共享桌面和版本号。两个版本的进程诊断、权限判断及审批源码相同。Mac 宿主重跑权限错误、进程诊断和审批的 29 项测试，26 通过、3 项原生平台跳过。实体 Win10 的 0.1.66 候选在普通桌面返回 10 行、9 条可读路径，即便一条路径被操作系统拒绝，单纯排名也没有触发授权。该测试机的便携安装缺少受保护的诊断程序，有效 PowerShell 策略为 Restricted，UAC 同意与取消均未在该机验收。Linux 正式包已验证系统 sudo 窗口取消，实际 Polkit 弹窗仍待有本地图形登录和认证代理的环境。两端通用文件工具遇到原生权限错误会报告操作和目标，详见下节；已接入单次管理员复查的操作是查询受保护进程路径。

Windows 完整包和升级包已取回本机，并独立运行 `scripts/windows/verify-archives.py`。两份归档中的 9,817 个应用文件及两个运行时与清单一致，renderer 与候选编译产物逐字节一致。两份 ZIP 的 SHA-256 分别为 `05f682bc34ce46dd150d6ded1a1e8437825fb34c2c074d228399bb3a1831c3db` 和 `189e154650455da1c8c1b03a0403d39cface22c12d4a8d8e15837ce5c49bf9e2`。下载证据在 `0.1.67/windows-download-proof.json`。

在同一实体控制台，另对正式 0.1.66 与 0.1.67 候选进行了语言切换对照。0.1.66 中每次先用键盘选中草稿末尾三个字符，再用鼠标切换语言，双向切换后的首批键入均未改动草稿。0.1.67 中使用相同动作，随后直接键入便能精确替换原三个字符，反向切换同样成功。最后按回车一次，回环模型只收到一次编辑后的正文，原会话落盘一问一答，其他会话无新增消息。本项通过实际字符替换核验 Windows 选区，Ubuntu 另有选区索引读回。Windows 候选使用正式 0.1.66 的独立副本，并从已核摘要的 0.1.67 覆盖包应用五项差异，其余 9,812 项与运行时相同。四张窗口截图均为 3840 × 2066，见 `0.1.67/physical-win10/verified-language-native-win10.json`。

### 实体 Win10 开机首次输入（0.1.65）

12 月 3 日 19:30 CST 系统重启，21:22 正常登录。在登录后 23.172 秒通过 ShellExecute 打开 pSpore.exe，以打开应用为计时起点。4.039 秒看到启动卡，5.412 秒看到工作区，7.174 秒开始实际键入，7.379 秒从可编辑控件完整读回，10.113 秒观察到 Agent 就绪。控制台为普通权限会话，探针启动前未读取应用文件；不能读取系统预取记录。此前暖启动读回为 3.206 秒，两轮窗口几何不同。该次开机首开达到 10 秒内输入要求。报告、图片和任务清理回执在 `0.1.64/low-overhead-startup/physical-065-cold-2/`。

### 正式 0.1.66

同会话排队用 Linux x64 公开包的 GUI 和 160 × 45 TUI 交叉操作。A 输出期间 B、C、D 依序进入队列；桌面选中 C 立即发送，终端取消 D。C 运行时 B 仍在等待。模型实际处理 A、C、B 各一次，D 未出现在模型上下文或磁盘转录里。Agent 重启后实例更换、队列为空、转录 SHA-256 不变，原 GUI 的新问题读到三轮历史。X11 桌面为 1920 × 1080，窗口内容为 1920 × 1061；终端截图的右侧被裁切，操作及回执可见。报告在 `0.1.66/public-linux-queue/47109532421/`。[跨客户端队列验收](https://github.com/advnljs/pSpore/actions/runs/47109532421)

同一公开 Linux 包通过两个只读子任务的汇总实测。使用与 0.1.61 实体 Win10 相同的合成输入清单，模型沿用 0.1.61 Linux 夹具。两个子任务各读取一次、完成一次，向同一父会话各递交一份结果（78 和 222），汇总为 300。两次派发及一次汇合均由实际的 1920 × 1080 Electron 桌面单次批准，160 × 45 TUI 显示两个结果。重启后父转录摘要保持，新问题读到两份回执与汇总。报告在 `0.1.66/github/public-p4-47109705905/native/`。[子任务汇总与恢复](https://github.com/advnljs/pSpore/actions/runs/47109705905)

2026-12-03 19:57 CST 公开。已从公开端点读取并核对 8 个负载、8 个校验文件、GitHub digest、名称以及对应标签 d2ab0bd。Linux x64 和 ARM64 的独立 CLI、完整包和 0.1.65→0.1.66 覆盖安装均通过。4 次桌面实测都是 1920 × 1080，切换中英文保留草稿，显式点击后输入、发送并收到合成回复。两次覆盖升级均保留 5 个会话。四个安装均在已发布 ASAR 中取得降序排列的十个进程，6 个路径被实际拒绝。[正式包独立验收](https://github.com/advnljs/pSpore/actions/runs/47100981334)

Windows 完整包与 overlay、Linux x64/ARM64 的 ASAR、最终 npm 候选和标签提交共六个来源。逐文件比对的 173 个应用脚本（171 个 JS、2 个 CJS）全部相同，覆盖共享 Agent、协议和 GUI/TUI/CLI。Windows 覆盖包保留并校验原安装的运行时，两种 Linux 架构使用对应的原生启动器。报告在 `0.1.66/shared-runtime-parity/verified-files.json`。[共享代码验收](https://github.com/advnljs/pSpore/actions/runs/47102470386)

Linux x64 公开包的图形 sudo 取消另做了一次实测。Ubuntu 的 1920 × 1080 X11 测试桌面配置了随系统安装的 GNOME askpass。在只读查询实际遇到 9 个路径拒绝后，测试通过产品审批服务批准一次，并通过窗口所属进程和父进程核对了真正的 sudo 密码窗口。只发送 Esc，产品返回 `authorization-incomplete`，原始十行数据逐项保持，待批为零。该轮覆盖 sudo/askpass 的系统取消；Polkit 窗口和输入真实密码未测。报告在 `0.1.66/linux-system-askpass-cancel/`。[系统窗口取消验收](https://github.com/advnljs/pSpore/actions/runs/47102696032)

在同一 Linux x64 正式 Agent 上，A 从 GUI 读到十行普通数据后等待一次审批，B 通过 CLI 同时完成了自己的任务。从正式 TUI 中止 A 后，审批数降为零，两个会话都回到空闲。审计记录一次会话中止；A 先前拿到的数据逐字节保留，B 的历史不变。A、B 均可继续对话，后台重启后原历史仍是各自新历史的精确前缀。窗口截图为 1920 × 1080，报告在 `0.1.66/public-lifecycle/47103874683/`。[跨客户端审批中止验收](https://github.com/advnljs/pSpore/actions/runs/47103874683)

托管 Ubuntu x64 从公开包运行长程夹具。主流单调计时 1,200.100 秒，共 121 段。第 2 段后断线，第 3 至 5 段在离线期间生成；重连恢复前 5 段再收到 116 段。原始流、重组、磁盘和后台重启后的 SHA-256 均为 `aae1d98a22574ccd5af09622b0639931856c036c7d0856d5ffac989424fae41d`。会话 B 在第 6 段完成且只执行一次。UTC 定时任务在 12:11 触发，一次写入审批后生成 52 字节文件；重启后其内容、修改时间、任务定义、审计和转录均保留。RSS 峰值为 205.7 MiB，逐段递送 p95 为 1 ms。本次 Linux 独立选取时槽，实体 Windows 同版对照待测。报告在 `0.1.66/sustained-remote-ubuntu/remote-47102596473/result.json`。[正式包长程验收](https://github.com/advnljs/pSpore/actions/runs/47102596473)

在 macOS 宿主另用正式提交的共享 Pi 运行时和 `process_details` 检查审批归属。对 Linux 和 Windows 两个适配器入口分别注入合成的进程样本和审批结果。同一会话的 B 在 A 等待时排队；工具收到的第一次审批属于 A，轮到 B 时才收到 B 的独立审批。恢复磁盘会话后，内部任务只返回普通样本。另在请求中止或身份已经切换后送达旧批准，两种情况的管理员适配器调用数均为零。六个场景与模块摘要在 `0.1.66/approval-command-ownership/result.json`。此项检验共享调度和工具逻辑，系统窗口结果另见上文。

Windows Server 2022 x64 用空 npm prefix 和空缓存正常安装 0.1.66 最终候选归档，SHA-256 为 `f8a9fca4fca1efe85b248be17fe2989d891a05bd0205e09a1ce1d8c73a16ab30`。704 个归档文件与安装结果逐字节匹配，`p-spore.cmd` 与 `pspore.cmd` 均指向该 prefix 并报告 0.1.66。通过两个入口启动并重启独立 Agent，实例更换、会话 ID 和原对话字节保留；第二次模型请求读到了第一次的对话。系统使用 runner 既有的高完整性令牌。该结果覆盖冻结归档，公开 npm 安装待发布后验证。报告在 `0.1.66/windows-npm-frozen/47107201688/report.json`。[Windows 安装与重启](https://github.com/advnljs/pSpore/actions/runs/47107201688)

Linux x64 公开完整桌面包的通知通过五项实际交互。前台当前会话普通回复保持安静；另一会话普通回复显示正文并保持原选择。显式通知在三行内省略，结算时未重复出卡。两个最小化用例分别覆盖其他会话和当前会话。当前会话用例实际点击 Openbox 标题栏的最小化按钮，回复到达时选中会话和外部焦点都保持，鼠标点击卡片后原工作区恢复到同一会话并显示完整回复。X11 屏幕为 1920 × 1080，装饰窗口的内容区为 1920 × 1061。初次测试的指针移动等待在相同坐标超时，修正测试动作后保留全部用例。原始报告及九张截图在 `0.1.66/public-linux-notifications/47108521297/`。[公开桌面交互验收](https://github.com/advnljs/pSpore/actions/runs/47108521297)

### 0.1.66 候选的实际权限检测

产品提交 `8d970c5`，已跟踪的 704 个 npm 文件逐字节复核，候选 tarball SHA-256 为 `8367047e124212f040c0652f2fa3eb9192bf4f0c38202974fed308c33c3d3274`。隔离 prefix 安装后，两个命令、真实 systemd 用户服务、PTY 重新连接与一次审批通过。此记录对应候选 tarball，registry 实装另行验收。[npm 作业](https://github.com/advnljs/pSpore/actions/runs/47097307577)

| 场景 | 结果 |
| --- | --- |
| Ubuntu 权限与全量回归 | `npm run check` 共 476 项，462 通过、14 项平台跳过，dist 与 Git 一致。两个合成进程排名第 1、第 3。普通查询后固定的 sudo 查询补回 6 个相同 PID 的路径。后台缺少认证入口时返回普通结果和错误原因。托管环境已有 sudo 策略，未测试实际用户输入密码。[Linux 作业](https://github.com/advnljs/pSpore/actions/runs/47097288796) |
| Windows 托管原生探针 | PowerShell 5.1，26 项全部通过。实际命令输出 `Id ProcessName MB` 和 10 行数据。另行检查三段脚本解析、固定 Node、命名管道两端身份与普通排名的 3 个实际权限拒绝。Runner 已有高权限令牌，实体机 UAC 单列。[Windows 作业](https://github.com/advnljs/pSpore/actions/runs/47097288905) |
| 实体 Windows 10 普通桌面 | 初版候选 `20729d1` 的正常会话，用真实点击和键盘发出中文请求后 15.167 秒读到十行不同 PID 的排名，有受限路径但此次无需 UAC。该便携安装缺少 Program Files 中的受保护辅助程序，PowerShell 有效策略为 Restricted，无法在该安装验收系统 UAC 同意及取消。本机报告在 `0.1.66/physical-win10/`。 |
| Ubuntu 桌面审批 | 1920 × 1080 的 Electron 使用默认审批模式。普通排名返回十行，无应用审批；下一次请求需要程序路径，实际读取被拒绝的两个 PID 出现在审批框。点击拒绝后，仍得到十行和八个可用路径。审计与当前 Electron PID 一致。[桌面验收](https://github.com/advnljs/pSpore/actions/runs/47097892247) |
| 最终候选 npm 包 | `d2ab0bd` 仅调整 README 和验收记录，产品与上表相同。最终 tarball SHA-256 为 `f8a9fca4fca1efe85b248be17fe2989d891a05bd0205e09a1ce1d8c73a16ab30`，704 项与 Git 一致。两个命令、隔离 systemd、真实终端重连和卸载通过。[最终包实装](https://github.com/advnljs/pSpore/actions/runs/47098235802) |
| 文件访问拒绝 | Ubuntu 和 Windows 均能列出合成文件，读取分别由系统返回 EACCES/open 和 EPERM/open。缺失路径均为 ENOENT。普通程序向 stderr 打印 access denied 后退出 7，两端均按普通命令结果处理。恢复测试文件权限后可再次读取。[Ubuntu 作业](https://github.com/advnljs/pSpore/actions/runs/47098250216) · [Windows 作业](https://github.com/advnljs/pSpore/actions/runs/47098250633) |

### 正式 0.1.65 的 20 分钟流式任务

实体 Win10 与 GitHub 托管 Ubuntu x64 使用相同夹具、同一 UTC 触发时间和作业摘要。流分别持续 1,200.115 秒、1,200.101 秒，均有 121 行。第 2 行断开，重连补回 5 行再收 116 行。两端的侧会话均在第 6 行完成，独立运行了一次。定时作业各经一次授权写出相同的 52 字节；Agent 重启前后核验了文件与账本。峰值 RSS 分别为 168.2 MiB、209.0 MiB，逐行递送 p95 分别为 2 ms、1 ms。共同时槽严格比对通过，记录在 `0.1.65/sustained-with-schedule/both-platforms.json`。[Linux 验收作业](https://github.com/advnljs/pSpore/actions/runs/47087967804)

### 2026-12-03 正式 0.1.65

远程 Ubuntu 24.04 x64 对 GitHub 的 8 个公开文件逐字节计算 SHA-256，并核对 8 个校验文件、操作系统和架构命名与标签提交。实际下载的 8 个文件合计 947,033,567 字节。证据在 `0.1.65/github/public-assets.json`。[公开发行](https://github.com/advnljs/pSpore/releases/tag/v0.1.65)

Linux x64 正式全量包与从 0.1.64 覆盖升级的安装均通过真实桌面和用户服务测试。1920 × 1080 窗口在双向切换语言后仍显示测试主会话和草稿，点击输入框、按回车后收到预期回复；覆盖升级恢复 5 个已有会话。同一轮实测中窗口保持激活，切换语言后键盘焦点落在页面正文，点击输入框后可继续输入。升级测试分别验证替换与服务重启，两项自动操作（升级脚本重启服务和更新快捷方式）在该 Linux 场次跳过。证据在 `0.1.65/linux-public-install/{full,overlay}/`。[正式包验收](https://github.com/advnljs/pSpore/actions/runs/47087536668)

实体 Win10 从独立 .64 安装经正式 Windows GUI 升级到 .65。公开 ZIP 经 Mac 中转，Windows 复核 ZIP 与公开校验文件；SHA-256 为 `a55708f5ebe40932c6f09edb13eec01dd3a1fc524990f3f5eef8424f78f92928`。第一次点击后旧桌面和 Agent 仍运行。单独确认后约 213 秒校验完 9,804 项，247.17 秒完成，CMD 退出码 0。随后正常重开并用新 Agent 连接。普通窗口测试中双向切换语言，鼠标显式发送一次，原非主会话收到一条完整回复；输入框清空，原会话共两条消息。图形升级报告与正式发送后的 3840 × 2066 截图分别位于 `0.1.64/physical-win10/official-gui/physical-gui-public-065-overlay/` 和 `physical-gui-locale-public-065/`。

正式 .65 在同一台 Win10 的 3840 × 2066、144 DPI 环境中，暖启动卡片出现 0.502 秒，工作区 1.169 秒，原生点击和键入 1.447 秒，完整正文读回 1.853 秒，首次观察到 Agent ready 为 2.615 秒。以单独校准的点位发出输入后才查询 UI Automation。该轮为同次开机的暖启动；前一次 .64 开机首次测量另见下表。原始报告在 `0.1.64/low-overhead-startup/physical-065-warm-1/report.json`。

### 2026-12-03 切换界面语言时的草稿

实体 Win10 上从正式 0.1.64 新建独立会话，用鼠标点击输入框并通过键盘输入测试草稿。切换中文到英文后，同一窗口、Agent 和会话仍处于活动状态；输入框空白，两次读回结果一致，会话消息数仍为零。切换前后截图与原始记录在 `0.1.64/physical-win10/official-gui/physical-gui-locale-stock-3/`，汇总见 `verified-locale-draft-baseline.json`。

远程 Ubuntu 24.04 x64 在 1920 × 1080 的 Electron 工作区也复现 0.1.64 的草稿和附件丢失，该样本还跳回了 `main`。0.1.65 候选双向切换语言后保持原会话、两行中英正文与文件引用，按 Enter 只产生一次原会话提交。`main` 转录哈希前后一致。第二份草稿切到 `main` 后输入框和附件为空，按 Enter 没有提交；切回原会话仍能读到原文及附件。复验记录在 `0.1.65/linux-locale/{baseline,candidate}/`。安装中英文字体后又独立复验了一轮，待窗口绘制稳定才抓取的 1920 × 1080 截图位于 `0.1.65/linux-locale-settled/{baseline,candidate}/`。[远程截图和断言](https://github.com/advnljs/pSpore/actions/runs/47083558987)

同一候选在远程 Linux 通过 `npm run check`、构建与 Git 比对，以及 npm 独立 prefix 的 CLI、TUI、审批、重连历史和 systemd 测试。Linux runner 所制 npm 包与 Mac 上从同一提交冻结的 679 个归档文件逐字节相同，SHA-256 为 `456549eb684bf08029aa857d342ff4ca0bca18d21c0641a61296b201a334ea80`。证据在 `0.1.65/linux-npm-preflight/`。 [GitHub 验收作业](https://github.com/advnljs/pSpore/actions/runs/47082952713)

实体 Win10 候选在核过哈希的 .64 完整包独立副本内换入 .65 应用代码。同一实体窗口鼠标操作中→英→中、读回完整草稿后单击发送。回环收到精确正文一次，原会话显示全部回复，输入框清空。只有原会话持久化了两条消息。原始截图（3840 × 2066）、单次模型回执和 `continuation-report.json` 位于 `0.1.64/physical-win10/official-gui/physical-gui-locale-candidate-64292d9/`。

实体 Win10 使用普通完整性令牌、全新 npm prefix 与隔离 Agent 安装同一候选。679 项文件与归档逐一匹配，`pspore.cmd` 与 `p-spore.cmd` 均可运行。验证正常停服、更换 Agent 实例和会话恢复后已清理测试注册。报告为 `0.1.65/physical-win10/npm-clean-install/candidate65-report.json`。

### 2026-12-03 正式 0.1.64 的 Windows 图形输入

| 环境与入口 | 操作与可复核的结果 |
| --- | --- |
| 实体 Win10，已登录的普通权限桌面 | 用 ShellExecute 打开正式完整包，0.450 秒显示启动卡，1.164 秒显示工作区。用 Windows SendInput 键入样本文字，1.630 秒从输入框完整读回，2.631 秒完成后台握手。显示器为 1920 × 1080，应用窗口截图为 1920 × 1001。见 `0.1.64/physical-win10/official-gui/physical-startup-warm/`。 |
| 同一实体机，操作系统重启后的首次启动 | 17:05:58 CST 重启，17:34:45 正常登录，17:34:55 通过 ShellExecute 打开正式应用。启动卡 3.960 秒，工作区 6.834 秒，UI Automation 发现可编辑 9.437 秒，SendInput 发起 10.329 秒，完整文字读回 10.780 秒；10 秒输入目标本次未达到。隔离后台发布就绪 22.689 秒，实际握手 23.635 秒。截图为 3840 × 2066。启动前未发现运行中的 pSpore，普通权限无法读取 Prefetch。本条记录重启后的首次受控启动。见 `0.1.64/physical-win10/official-gui/physical-startup-cold/`。 |
| 实体 Win10，正常桌面收发 | 在公开版隔离窗口点击编辑框并键入唯一标记，3.513 秒完整读回。鼠标点击发送后，实体机回环模型记录 1 次匹配请求。相同前台窗口显示同文 USER 行、对应的完整回复及请求完成状态。截图为 3840 × 2066。该轮后续的最小化检查失败，单独记录；收发证据在 `0.1.64/physical-win10/official-gui/physical-gui-direct-6/`。 |
| 实体 Win10，最小化和恢复未发送的草稿 | 原生鼠标点入输入框，Win32 键入唯一标记。仅对该隔离窗口执行 `SW_MINIMIZE`，Win32 确认 `IsIconic=true` 和 `showCmd=2`。从同一个配置目录再次正常打开程序，原 HWND 和 PID 恢复，`IsIconic=false`、`showCmd=3`。UI Automation 完整读回原草稿。此轮恢复入口为再次打开程序，实体任务栏按钮点击未确认。见 `0.1.64/physical-win10/official-gui/physical-gui-direct-10/`。 |
| 单独的 Win10 x64 虚拟机，1920 × 1080 控制台 | 正式 ZIP 内 9,825 个文件（520,244,802 字节）与挂载到来宾的测试光盘逐一相同。在后台连接期间点击编辑框并键入 `pSpore GUI draft 6417`，通过窗口按钮最小化，再点击任务栏恢复。连接就绪后 `main` 仍显示完整草稿。截图、版本和校验见 `0.1.64/vm-console/`。 |

### 2026-12-02 Windows 升级校验复现与复验

| 场景 | 实体 Win10 结果 |
| --- | --- |
| 官方 0.1.62，完整校验同版，首次测量 | 9,794 个安装文件和 9,794 个升级文件，238.922 秒，最长 121.141 秒没有提示 |
| 同一安装，缓存后按新版、旧版、新版顺序 | 分别为 11.269、17.855、11.292 秒；新版两轮最长反馈间隔 1.064 和 1.039 秒 |
| 故意损坏 payload 中的文件 | 校验返回非零并报告相对路径，原安装完整保留 |
| 自动发现 | Windows PowerShell 5.1 识别中文及特殊字符路径、多副本与失效记录；安装不完整时拒绝选择 |
| 真正运行中的后台 | 选中安装的 0.1.61 Agent 经过身份核对后正常退出，另一份 0.1.62 Agent 持续运行。选中安装内有额外命令行占用，或运行实例属于另一个 Windows 登录会话时保留原进程 |
| 成品从 0.1.62 升级后重开 | 无参数 CMD → 原生窗口 → 确认关闭 → 成功，旧 Agent 退出。升级后 pSpore 0.1.63 在 1920×1080 打开并连接到新实例。跨版本时实际截到 4,804 / 9,804、已用 99 秒和对应文件名 |
| 同版与回滚 | 19,608 / 19,608 后显示已是当前版本，保留单一备份。随后从带空格及符号的原路径运行 CMD 回滚，文件、可执行版本、运行时哈希和样例工作区均复核 |
| 进度是否代表实际读盘 | 实体同版测试到达 19,608 / 19,608 后又过 10.565 秒才转到关闭阶段。原生窗口独立更新已用时间，同一计数也会收到心跳。另在 Mac 上对正式载荷人为阻塞一次读取 9 秒，计数保持 3 / 9,804，恢复读盘后升级完成。判断读盘进展可对比同一阶段的 MiB、文件数和当前路径。详见 `0.1.63/windows-overlay-stall-audit/{observed-timings,delayed-read}.json` |
| 受损升级和取消 | 单个文件内容发生变化时原生窗口显示该文件和退出码 1，未创建交换日志，安装保持原版本。运行时损坏时窗口支持重新浏览目标目录 |
| npm 候选 | Linux 与实体 Windows 标准账号，对最后的 679 个归档文件逐个比对，两个 CLI 名称、配置与 Agent 重启后的会话恢复均通过。SHA-256 为 `3d69895d578d6686a52c19e6ed661cc812964e95d60de278deda3dbea554078a` |


从 0.1.58 正式版建立基线，后续正式包验证至 0.1.64。Windows 使用 Win10 Pro 22H2 x64 实体机，Linux 使用 ARM64。两端均使用合成文件和回环模型，桌面主基准为 1920 × 1080。表中路径相对于本机 `.cache/win10-gui/evidence/`。报告保留了场景使用的版本、平台、协议事件和落盘结果。

| 场景与责任模块 | Windows | Linux | 修复与复验证据 |
| --- | --- | --- | --- |
| 0.1.64 发布物 | Windows x64 正式全量、升级包及校验文件通过 | 两种架构的完整、升级、独立 CLI 及校验文件通过；ARM64 独立 CLI 在来宾执行，x64 独立 CLI 的版本和帮助在原生发布作业中执行 | 所有 16 个资产的名称、实际下载摘要和 tag 提交均已核验。三个正式桌面包、Git 提交和待发布 npm 包中的 167 个程序脚本逐字节一致。见 `0.1.64/github/public-assets.json`、`0.1.64/shared-runtime-parity/verified-files.json` |
| Windows 校验在同一文件停滞 | 在真实 1920 × 1080 升级窗口，以受控文件进度和运行时字节进度分别等待约 30 秒，并观察提示 | Windows 平台适配项 | 心跳不重置计时。仅改变文件路径或文件计数均清除提示，运行时字节前进也清除提示，最后正常完成。见 `0.1.64/physical-win10/overlay-stall/verified-overlay-stall-win10.json` |
| 0.1.63 → 0.1.64 正式桌面与会话 | 从无参数 CMD 打开升级器，原桌面和 Agent 保持到用户确认。确认后 22.42 秒首次显示文件计数，174.24 秒进入关闭阶段，207.34 秒进入替换，209.52 秒后完成。升级后再次打开至连接为 2.04 秒 | ARM64 完整包及从 .63 升级的覆盖包均在 1920 × 1080 收到预期回复；恢复 5 个会话。4 个有消息的转录逐字节一致，空白转录保留原前缀并追加两条模型设置元数据 | `0.1.64/physical-win10/official-gui/verified-official-gui.json`、`0.1.64/linux-public-readiness/official-install/{full-installed,overlay-installed}/report.json` |
| 同一场长程流、侧会话与定时写盘，正式 0.1.63（递送延迟按夹具单调时钟） | 1,200.115 秒、121 行，峰值 167.5 MiB，逐行递送 p95 为 1 ms。计划在第 28 行完成 | 1,200.104 秒、121 行，峰值 195.9 MiB，逐行递送 p95 为 4 ms。计划在第 30 行完成 | 两端运行相同夹具，第 2 行断开、恢复前 5 行再收到 116 行；B 在 A 运行时独立完成。同一 UTC 时点真实审批一次并写出 52 字节文件，SHA-256 均为 `70c6caddabbf4344ec5a33b007600a811241cea323dc4f5d7bd291d08ef70e5a`。重启后两端各自的原始文件、任务定义、三次状态迁移、审批流水和工具调用转录均逐字节保持。见 `0.1.63/sustained-with-schedule/{verified-parity-root,verified-original-disk-root}.json` |
| 正式包共享实现 | 0.1.63 Windows x64 完整包 | 0.1.63 Linux ARM64 完整包 | 从两份公开 ZIP、冻结的 npm 候选和发布提交各自读取 `dist/` 下的 167 个程序脚本（不含附带 skills）。四处逐文件 SHA-256 完全一致，包括 Agent、协议、GUI、TUI、CLI 与平台适配器。见 `0.1.63/shared-runtime-parity/verified-files.json` |
| 共享会话与文件工具。多文件搜索、编辑冲突、Unicode、BOM、CRLF、320 行输出及手动压缩 | 0.1.58 通过 | 0.1.58 通过 | 两端输入、最终文件、分行正文、完整工具产物和二次重启逐项核对，见 `0.1.58/physical-win10/files/compare-linux.json` |
| 共享运行时。按阈值压缩、排队回复归属、中止及下一轮发问、重启后检索记忆 | 0.1.58 通过 | 0.1.58 通过 | 同一夹具，见 `0.1.58/physical-win10/shared-core/extended-report.json` 和旁边的 `linux-reference/extended/report.json` |
| 共享存储。已结算后强制终止 Agent，重启、追加后再次强制终止 | 0.1.61 正式包三组均通过 | 0.1.61 正式包三组均通过 | 正常末行、合法但无换行的末行、截断 JSON 加 40,295 个 NUL。原前缀逐字节保留，三轮模型分别收到 1、3、5 条消息，最终三问三答。操作只终止测试进程。见 `0.1.61/session-recovery/verified-parity.json` |
| 共享调度与模型发现。定时执行、审批中取消、跨重启去重；模型列表识别及实际请求 | 0.1.60 通过 | 0.1.60 通过 | 同一 UTC 计划，核对运行 ID、实际文件和模型请求。首次发现查询一次，重复保存复用；见 `streaming-reconnect/automation-discovery/parity.json` |
| 共享子任务。父任务派发两个只读子任务、审批、汇总并在重启后继续提问 | 0.1.61 正式包 CLI 和协议通过；拒绝写入后哨兵文件原样保留 | 0.1.61 正式包真实 GUI 和终端通过，GUI 完成三次单次批准 | 独立子任务各返回 78、222，父任务得到 300。重启后父转录字节保持，两端模型收到两份回执和汇总。见 `0.1.61/physical-win10/parent-children/raw/report.json` 和 `0.1.61/p4-linux-independent/native/p4-restart-report.json` |
| 共享协议。突发大分片、同时有正常和慢读客户端 | 旧实现丢第二片，修订通过 | 修订通过 | 合并突发分片后按序交付 33,802 字符；只暂停的客户端丢弃瞬态事件并在持续积压后断开。见 `streaming-reconnect/windows-backpressure-independent/parity.json` |
| 跨层 20 分钟。A 持续生成，中途断开并重连；另开 B 实际提问并取得回复 | 正式 0.1.61，A 运行 1200.109 秒，B 在 A 的第 7 行完成。A 所在进程峰值 152.3 MiB，逐行递送 p95 为 2 ms | 正式 0.1.61，A 运行 1200.107 秒，B 在 A 的第 6 行完成。峰值 190.3 MiB，逐行递送 p95 为 3 ms | 第 2 行断开，重连一次恢复前 5 行，再收到 116 行。两端均为 121 行且正文 SHA 相同。B 在同一 Agent 上只执行一次，重启前后各会话原始转录保持，恢复后的模型分别收到自己的历史。见 `0.1.61/sustained-parallel/verified-parity-root.json` |
| 共享 GUI、TUI。停服后草稿保留在原会话；主动删除后切换 | 独立复验通过 | 独立复验通过 | 停服时保留选择，重连按权威快照恢复。分别见 `streaming-reconnect/shutdown-selection/independent/windows-report.json` 和 `linux-report.json` |
| 桌面通知。最小化、其他会话、正文省略、点击跳转 | 0.1.58 实体桌面验证最小化和点击恢复；0.1.59 公开包另验证前台的跨会话普通回复和显式通知 | 0.1.58 Electron/X11 验证最小化与同会话静默；0.1.59 组件级 Electron 测试验证正文，显式通知由通知服务注入 | Windows 实测见 `0.1.58/physical-win10/client/client-report.json` 和 `0.1.59/physical-win10/official-install/notification-interactive/report.json`；Linux 见 `0.1.58/physical-win10/linux-reference/gui-v2/p3-report.json` 和 `0.1.59/notification-preview-linux/report.json` |
| 共享桌面。连续工具调用、详情焦点、上翻阅读与底部跟随 | 0.1.61 正式包通过；28 次工具调用，阅读位置位移 0 像素 | 0.1.61 正式包通过 | 复用工具卡节点，结算时保留正在阅读的过程组。上翻和保持在底部分别验收，见 `0.1.61/physical-win10/official-wheel-reading/verified-official-wheel-reading.json` 和 `public-linux-dec2/0.1.61/published-gui.json` |
| Windows 工具选择与平台适配 | 正式 0.1.61 的新后台对只含 command 的输入使用包内 Node，但桌面能连接旧后台；显式系统解释器加任意理由也能执行普通盘点 | 共享文件工具通过 | 旧后台单独见 `windows-version-compatibility/old61/report.json`；三个显式回退的失败基线及修订件的实体进程观察见 `physical-win10/host-shell-directory-policy/verified-host-shell-guard.json`。两项使用不同复现条件 |
| 新窗口连接仍在工作的旧后台 | 0.1.61 对照将新问题送至旧实例；0.1.63 候选保留原回复、草稿及审批，旧端不接收新问题，点击切换与显式 CLI 重启均通过 | 兼容协议及现有命令通过全量回归；1920 × 1080 Electron 以旧端模拟检查提示和草稿 | 实机原始数据及四张截图见 `windows-version-compatibility/verified-candidate.json`，Linux 桌面的合成对端证据见 `desktop-agent-upgrade-20261202/renderer-report.json` |
| 0.1.62 正式包 | Win10 桌面完成 28 次工具调用，保持上翻位置和输入焦点，另测底端正常收起 | Linux ARM64 正式完整包与覆盖包均实装，启动及带三会话重启后的即时状态、新提问及上下文一致 | `0.1.62/physical-win10/official-desktop/verified-official-wheel-reading.json`、`0.1.62/linux-public-readiness/{full-installed,overlay-installed}/report.json`；公开下载核验见 `0.1.62/github/public-assets.json` |
| 命令执行。分别写入 stdout、stderr，成功或以非零状态结束 | 覆盖升级后的正式 0.1.61 使用包内 Node，退出码分别为 0、7 | 正式 0.1.61 使用系统 shell 调用 Node，退出码分别为 0、7 | 两端的实际模型均收到相同的程序结果和换行符，随后完成本轮；Linux 就绪修订通过同一测试。见 `0.1.61/command-exit/parity.json` |
| 服务生命周期。显式启动或重启一返回就立即查询状态和发问 | 正式 0.1.61 四次即时查询全部通过 | 正式 0.1.61 四次即时查询均找不到端点；使用修订模块后四次均连接到预期实例，首次提问成功 | `systemd` 报告程序进程活跃和 Agent 开始接受请求之间存在时间差。显式启动现等待协议握手；GUI 和 TUI 继续使用已有的自动连接方式。基线和独立复验见 `0.1.61/service-readiness/{linux-baseline,windows-baseline,linux-candidate}/report.json` |
| npm 全新安装、两个命令入口、独立后台停启与会话保留 | 普通用户从公开 registry 安装 0.1.54，647 个文件逐一匹配；0.1.61 冻结候选 659 个文件逐一匹配 | 公开 0.1.54 和冻结 0.1.61 的独立 prefix、真实 TUI 均通过 | Windows 证据 `0.1.61/physical-win10/npm-clean-install/{public54,candidate61}-report.json`。Linux 证据在相邻的 `../build/qa-contracts/5057cfe/linux-registry-installed-evidence.json`、`../build/qa-contracts/8ffac3f/installed-evidence.json`。当前新版的公开 registry 实装仍待发布 |
| 平台更新器。覆盖升级、回滚与再次升级，保留用户数据 | 正式 0.1.60 → 0.1.61 → 0.1.60 → 0.1.61 通过，分别耗时 83.021、60.850、75.204 秒，各阶段逐项对照 9,815 个程序文件。普通用户只读目录拒绝升级，旧安装完整。旧、新两种事务记录均能恢复 | 正式包通过；切换后注入文件权限设置失败，自动还原旧版，旧 Agent 读回原会话。正常升级、从备份恢复和使用兼容的旧版覆盖包均通过 | Windows 原装更新器提供 `--rollback`；Linux 通过三个备份目录做显式恢复。Linux 替换托管目录时其中自加的文件可从备份取回。见 `0.1.61/physical-win10/official-overlay-rollback/verified-overlay-rollback.json` 和 `public-linux-dec2/upgrade-rollback-independent/report.json` |

正式 0.1.64 实体机开机后首次受控启动的完整输入读回为 10.780 秒，见本页首表。0.1.58 在实体机已开机四小时的条件下，普通启动到工作区可见为 1.232 秒；另有空工作区守护进程唤醒的同机对照，计时口径见 `overall-progress.md`。
