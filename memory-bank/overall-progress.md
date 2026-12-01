# Overall Progress

## 2026-12-01 17:55 CST — 会话完成前异步同步 JSONL 候选

- Pi adapter 在同会话交接、最终回合结束和压缩成功前同步既有 JSONL。流式文本可提前呈现，其他会话可以独立完成，同步错误通过原事件和命令返回。未调整版本、协议或恢复与尾行处理。
- Linux `npm run check` 通过，402 项通过，11 项按平台跳过。回归覆盖交接与最后同步期间的排队、另一会话、注入 `EIO` 和手动/自动压缩。对 5 个真实 CLI 回合用 `strace -f -yy -tt -T -e trace=fsync,fdatasync` 追踪，基线对会话 JSONL 同步 0 次，候选 5 次均成功，单次系统调用样本为 0.362–2.539 ms。这一结果只观察到 Linux 系统调用，未执行 Windows 设备断电验证。
- 另在 Linux 用带超窗口用量的模拟流触发 Pi 自身的 `overflow` 压缩，验证压缩完成及 CLI 成功都等待同一次同步，且没有额外模型调用。

## 2026-12-01 17:54 CST — Windows 原生会话恢复回归接入 CI

- `.github/workflows/build-windows.yml` 在 Windows 打包前运行七项 Pi JSONL 恢复契约。三种末行分别在追加消息后再打开一次，同时覆盖零字节文件、无效头、根目录外文件以及使用全新 adapter 恢复。用 Node 读写真实文件，模型响应来自内存夹具。TAP 日志通过现有 `pspore-windows-smoke` 工件归档。Windows 不运行本文件中无条件断言 Unix `0600` 的两项测试。
- 从独立 worktree 提取并解析新增步骤，在 pSpore 专用 Linux ARM64 VM 的 ext4 上用 Node 24.22.2 与 PowerShell 7.6.10 原样执行，七项通过。选择器要求至少七项通过，并实测加入第八项仍通过。零命中时 Node 将测试文件本身计为一个通过，工作流因此返回失败；无效文件路径也以非零退出。原生 Windows 运行结果等待 CI。

## 2026-12-01 17:49 CST — 正式后台长测、Win10 重连与断电样本

- Linux ARM64 0.1.54 公开独立 CLI 及 systemd 用户服务完成 20 分钟复跑。第 2 行退出首个客户端，服务进程和实例始终相同，生成 121 行，单调计时 1,200,000 ms。新 CLI 输出预期回复，模型复读和本地历史的 SHA-256 均为 `aae1d98a22574ccd5af09622b0639931856c036c7d0856d5ffac989424fae41d`。采样 RSS 为 172.05–185.06 MiB。实测卸载后系统服务及端点清理成功。证据在 `.cache/win10-gui/evidence/0.1.54/sustained-service/run-02/`。
- Win10 22H2 原生 CLI 0.1.54 验证首问、连续追问、重叠排队、模型出错返回非零，以及关闭旧客户端后在同一后台重连。332 个生产文件取自正式 ZIP，复用的依赖和两个运行时逐文件核对相同。测试记录 `win10-native-cli/cli-fresh-queue-reconnect.json`。Windows 用户计划任务长测单独记录。
- 宿主重启后，一份 Win10 合成会话有 8 条完整记录和 40,295 字节零尾。原件已留存，测试账号借助有 18 条记录的先前快照继续其他场景。将同样的末尾输入交给 Linux 0.1.54 正式服务，或只移去合法末行的最后一个换行，均复现第一次恢复后追加的记录在再次重启时消失；正常对照保留全部上下文。证据在 `.cache/win10-gui/evidence/0.1.54/session-after-power/official-054-{clean,nul,unterminated}.json`。
- Linux 文件系统上用正式 Windows 全量包和升级包比较同版本重复执行。旧版临时输出 19,462 个文件；候选 `7723401` 仍验证包内每个预期文件的摘要，观测到的目标目录写操作为零。该项计数与 Win10 计时分开记录。

## 2026-12-01 17:54 CST — Windows 原生会话恢复回归接入 CI

- `.github/workflows/build-windows.yml` 在 Windows 打包前运行七项 Pi JSONL 恢复契约。三种末行分别在追加消息后再打开一次，同时覆盖零字节文件、无效头、根目录外文件以及使用全新 adapter 恢复。用 Node 读写真实文件，模型响应来自内存夹具。TAP 日志通过现有 `pspore-windows-smoke` 工件归档。Windows 不运行本文件中无条件断言 Unix `0600` 的两项测试。
- 从独立 worktree 提取并解析新增步骤，在 pSpore 专用 Linux ARM64 VM 的 ext4 上用 Node 24.22.2 与 PowerShell 7.6.10 原样执行，七项通过。选择器要求至少七项通过，并实测加入第八项仍通过。零命中时 Node 将测试文件本身计为一个通过，工作流因此返回失败；无效文件路径也以非零退出。原生 Windows 运行结果等待 CI。

## 2026-12-01 17:59 CST — Windows 原生会话持久化屏障回归接入 CI

- `.github/workflows/build-windows.yml` 在打包前再运行三项 CLI 集成检查，覆盖同会话交接和等待落盘期间排队、同步报错归属以及手动摘要落盘失败。用例使用实际 CLI 子进程、文件及本地模型夹具。成功路径调用真实 Node 文件同步，错误路径注入 `EIO`。TAP 日志通过原有 `pspore-windows-smoke` 工件归档。
- 从工作流提取两个 PowerShell 步骤，在 Linux ARM64 VM 的 ext4 上针对整合提交 `f0150c8` 原样执行。Node 24.22.2 和 PowerShell 7.6.10 下恢复用例 7/7，持久化用例 3/3，零失败、零跳过。自动摘要的独立集成用例保留 Linux 下的 `0600` 断言并由 Linux CI 覆盖。原生 Windows 运行结果等待 CI。


## 2026-12-01 17:38 CST — Windows 同版本覆盖升级只读检查

- 同版本已安装的受管文件和目录全部匹配后，升级器继续核对源目录、每个文件的 SHA-256 和包版本，随后直接返回。相同版本缺失、损坏或多出的受管文件仍通过原事务修复。有历史半成品且没有对应事务记录时保留原目录。
- 修改 `scripts/windows/apply-overlay.mjs`、`scripts/windows/overlay.test.mjs` 和 Windows 升级说明。确定性夹具通过安装根目录修改时间证明没有临时目录创建或清除。相同夹具在基线复现旧版暂存写入。宿主与 Linux 的 9 项 overlay 检查均通过。Linux `npm run check` 为 399 通过、11 跳过、零失败。当前为本地候选，Win10 原生复测另行安排。

## 2026-12-01 17:28 CST — 重启后恢复环境及 Linux 公开 npm 实装

- Mac 在 17:20:36 重启。随后恢复原 Linux 虚拟机、以原 `system.qcow2` 和结果盘启动 Win10，Win10 的原 P0、P1 与 20 分钟测试文件均可读取。用户释放空间后宿主约有 22 GiB 可用。Linux 的额外正式用户服务长测试在中断前记录 25 行、240.007 秒；该轮未算通过。旧测试的临时目录随重启清除，其隔离服务注册已按产品命令卸载。重新从官方地址校验并下载同一发布资产，于 17:27 在独立的可保留目录开始完整复跑。
- Linux 使用公开 registry 的全新缓存和安装目录重试 0.1.54，来宾与外层命令均退出 0。647 个已安装文件全部匹配冻结归档，`p-spore` 和 `pspore` 均可用，160×45 真实终端完成一次审批及断开重连，同一后台实例得以保留，测试服务卸载后端点已消失。完整记录在 `.cache/win10-gui/build/qa-contracts/5057cfe/linux-registry-{metadata,installed-evidence}.json` 与该目录的终端实录。

## 2026-12-01 17:18 CST — 公共 npm 0.1.54 与双端 20 分钟对照

- npm registry 记录 `p-spore@0.1.54` 于 17:15:24.439 CST 发布。公开版本接口和 `latest` 均返回 0.1.54，直接下载的 853,076 字节归档与冻结候选逐字节相等，SHA-256 `d665393ec5b52d4461d55ea60ec1d89643a0d05bfa9ee940183901dd4ca57cbe`。原始公开校验在 `.cache/win10-gui/evidence/0.1.54/npm-registry-integrity.json`。
- 0.1.53 在真实 Win10 22H2 普通用户下，关闭首个 CLI 后，后台继续稳定运行 1,200.141 秒、生成 121 行。Linux 的同一 0.1.53 基线用时 1,200.000 秒，两端模型读回及持久化文本 SHA-256 均为 `aae1d98a22574ccd5af09622b0639931856c036c7d0856d5ffac989424fae41d`。两端都实际复现旧 CLI 在重连时误显用户提示。本机 Linux 0.1.54 独立 CLI 已用真实 1,200.000 秒严格复验，跟进 CLI 显示正确，应答与历史完整。Win10 修复版另验。
- 0.1.54 冻结 npm 在 Linux 上以真实用户服务连跑两轮。大文件触发自动压缩，输入由 6,049 降至 70 tokens，排队的提示在模型中只出现一次；取消活动请求后下一问正常；重启后新会话检索到此前写入的记忆及相同文件摘要。来宾 Node 退出 0，服务卸载状态已独立核对，宿主包装进程曾返回 1。证据 `.cache/win10-gui/evidence/0.1.54/extended-parity/linux-5057cfe-run-04.json`。

## 2026-12-01 17:11 CST — GitHub 0.1.54 正式发布及 ARM64 成品实装

- GitHub `v0.1.54` 于 17:07:52 CST 公开。匿名核对 16 项附件和 8 份校验文件。Windows 完整包 237,231,003 字节，SHA-256 `334eebd388651dc2bfa2937daf57267e5dc1ae2f772e4273f0a3697db6b61da7`；升级包 53,417,011 字节，SHA-256 `c32e4c5265419143a8b6242070e1fa6e3522d098910838015de41b7490ca544a`。两个包的 19,462 个应用文件逐字相同。原生 Windows runner 全新解包并覆盖升级后均启动 CLI 和 1920×1080 GUI，二者连接同一后台。原始证据在 `.cache/win10-gui/evidence/0.1.54/github/`。
- Linux ARM64 独立从公开附件下载独立 CLI 和桌面 ZIP，校验值分别为 `7b243504f9b18e2253a593690811de91d67257deae456d1af78bf9a323a6c669` 和 `97884692a415486579fb0ec224ccd5cf904ec2a521112c1850cbcfdf35e86e27`。先用旧预览复现服务失败，再用正式 0.1.54 恢复同一 home，配置、会话目录和主会话历史哈希保持一致。实际模型回复正确，正式 GUI 与 CLI 共用同一后台。测试服务已卸载。证据在 `.cache/win10-gui/evidence/0.1.54/linux-arm64-public/`。

## 2026-12-01 17:08 CST — 断开后持续运行、原生候选及 Win10 三端连通

- Linux 修复候选的独立 CLI 实际生成 121 行，耗时 1,200.004 秒。第 2 行后关闭原客户端，不同进程重新连接后打印自己的回复；模型上下文和本地历史均与完整文本的 SHA-256 一致。采样期间后台实例保持一致。相同基线旧 JS CLI 完成了后台输出但误显本轮提示。证据分别在 `.cache/win10-gui/evidence/0.1.53/sustained-linux-{8bf4346-sea,acc9b35-js}/report.json`。0.1.54 原生 CLI 的 UTF-16LE/BOM 与换行编辑、命令双流及退出码、真实子进程取消、定时触发以及异常重启账本五项也通过，隔离服务已卸载，进程退出码为 0。详见 `.cache/win10-gui/evidence/0.1.54/supplement-linux-5057cfe-second/`。
- 真实 Win10 22H2 的 0.1.53 工作区、普通命令行与 160×45 TUI 使用相同后台；已用 1920×1080 的桌面鼠标从 A 切 B 再切回 A，桌面和 TUI 显示同一回复。独立的长流在第 2 行后关闭首个客户端、第 31 行时仍由相同后台继续。P1 排队项目正在实测。原始报告及桌面实拍在 `.cache/win10-gui/evidence/0.1.53/native-complex/`。实体机等其返回内网后再测。
- 0.1.54 的 Windows 原生 CI 和两种 Linux 构建均已通过。整包、升级包及清单在本地复核了 19,462 个应用文件，331 个生产 dist 文件与 Git 原文相同。GitHub 注解 tag `3552b8c3` 指向 `5057cfe8`。npm 发布请求收到 HTTP 202、进程退出 0；此时公开 registry 对照仍在等待新版本传播。

## 2026-12-01 16:53 CST — Linux 桌面、终端与命令行的复杂场景对照

- 冻结的 0.1.53 ARM64 原生预览桌面配合同一提交的生产 JS CLI/TUI 完成 P0–P5。P3 实测其他会话通知和点击跳转，P4 实际运行两个只读子任务，三次批准后聚合结果，输入/输出/合计用量分别是 78/222/300。P5 停止并重启真实用户服务，离线草稿保留，离线按 Enter 未发请求，重连后只提交一次。两个会话 ID、父会话中的子任务结果、文件哈希均保留。两个已完成子任务不再出现在活动项中。1920×1080 桌面与原来打开的 160×45 xterm 均成功重连。完整证据 `.cache/win10-gui/evidence/0.1.53/linux-complex-independent/run-06/run.json`。其中七次基线 CLI 标准输出显示了用户输入，后台模型和持久记录中的实际回复正确。
- Linux 独立复验修订 `2af1604` 修复桌面包内 Electron-as-Node 写错 systemd 启动模式。先复现 0.1.53 的同一单元失败，再恢复服务。旧配置、会话目录、主对话和保护文件的哈希一致，普通 Node CLI 与桌面包内 CLI 各准确打印自己的回复，已打开的终端和 GUI 共用同一个正常后台。证据 `.cache/win10-gui/evidence/0.1.54/linux-native-2af1604-independent/run-02/`。
- 0.1.54 候选 `5057cfe8` 已推送 GitHub main。Linux 完整检查 410 项，399 通过、11 跳过；按固定 Git 提交生成的 npm 归档 853,076 字节，647 个安装文件逐字节对应，SHA-256 `d665393ec5b52d4461d55ea60ec1d89643a0d05bfa9ee940183901dd4ca57cbe`。两个 CLI 入口和隔离后台通过。此时公开最新版本仍为 0.1.53。
- 基线标准 Node 后台在首个客户端关闭后完成了精确 1,200 秒、121 行输出，模型读回的上下文与持久文本均为 SHA-256 `aae1d98a22574ccd5af09622b0639931856c036c7d0856d5ffac989424fae41d`。新开 CLI 把用户指令当回复打印，严格整体验收因此失败。证据 `.cache/win10-gui/evidence/0.1.53/sustained-linux-acc9b35-js/report.json`。独立原生候选还复验了 P1 全部 320 行追问、P2 批准/拒绝、P4 聚合输出，四次正常返回自己的完整答案。
- 实体机测试接入包经真实 Win10 自带的 Windows PowerShell 5.1.19041.1682 静态解析，1,593 个 token，零语法错误。虚拟机只解析了脚本；实体机动态验证等待对方开启回环映射并提供主机公钥指纹。

## 2026-12-01 16:42 CST — 0.1.53 正式发行与复杂场景首轮

- GitHub `v0.1.53` 于 16:31:33 CST 正式公开，注解 tag `a28bb34a` 指向 `acc9b35`。独立核对 16 项附件、8 份校验文件及两个正式 Windows ZIP 的 19,462 个应用文件。完整包 SHA-256 `9a6b580a742ae6691fa4ebf2080bbb28b1a815820dee5e4b9a196ba412e84845`，升级包 `a7b1f44408adafbd8885b4855ce8ba964bb63477f1ee50c7432187c531ef84fc`。正式原生 Windows 和双 Linux 构建全部通过。npm `latest` 于 16:30:48 CST 更新为 0.1.53，公开归档 847,918 字节与冻结归档逐字节一致，SHA-256 `e547ea26e19c9f55f4357d135966eb3b55f2d3c25099f45f43377dfa291ec377`。Linux 从公开包全新安装与真实终端复验通过；Win10 公开包实装已启动。
- Linux ARM64 的 1920×1080 GUI、160×45 TUI、CLI 确认共用一个后台。正式 P1/P2 实际完成两次读取、两条取消、一条保留、320 行回复及手动压缩；批准后验文件哈希、拒绝后原文件不变。该基线 CLI 把两条追问误显为用户输入，持久记录均为正确回复。独立原生 SEA 的 `config set/key` 和 `daemon` 另在干净目录复现崩溃，P0–P2 使用同版本标准 Node CLI 配合原生桌面。补充 Linux 服务验证通过五项：Unicode/BOM/换行编辑与检索、命令双流与退出码、取消真实子进程与运行账本、实际定时触发、异常重启将原 run 记作 `unknown`。证据在 `.cache/win10-gui/evidence/0.1.53/{linux-complex-independent/run-06,supplement-linux-acc9b35}/`。
- 开发候选 `8bf4346` 在打包时用 esbuild 解析 `import.meta`，修复独立 Linux CLI 深层模块访问 URL 时失败。新 SEA 空目录配置、前台 daemon、状态、实际回环回复和 `doctor` 已验证；旧二进制在同测试失败。单独的 20 分钟对照已启动。物理 Win10 专用临时 SSH 套件已交付，约定由目标机上的隧道把两端的 `127.0.0.1:22222` 对接，现场验证和计时等待实际映射。

## 2026-12-01 16:27 CST — Win10 通知交互验收完成，0.1.53 已提交发布

- 在 Win10 真实标题栏最小化后，原生 `IsIconic` 为真，弹卡时工作区保持最小化，两窗口均未抢前台。鼠标点击后工作区恢复并显示 A 的正确回复。前台看 A 时，分别用 B 的普通回复和显式 Agent 通知弹卡，Windows 前台始终是工作区；点击两张卡后都进入 B。正看 A 的普通 A 回复保持安静。逐项证据、原始 1920×1080 图、模型及 Win32 事件在 `.cache/win10-gui/evidence/0.1.53/native-notifications/run-notes.md`。
- 不兼容运行时、错误安装目录、载荷损坏三种 Windows 0.1.52 升级负例均真实拒绝操作，未改设置、会话、标记文件或备份。单字节损坏原生复验明示 `Upgrade payload hash mismatch: README-Windows.txt`。此前与 npm、解包并行时在 WMI 占用核验阶段已安全退出，恢复低负载后同一检查 23.733 秒完成。
- GitHub 的 0.1.53 注解 tag 指向 `acc9b35`，CI 复跑通过并派发正式发布 `46606546073`。npm CLI 对冻结归档收到 HTTP 202、`+ p-spore@0.1.53` 并退出 0。公开 tag、公开归档和真实安装分别以其完成时的记录为准。

## 2026-12-01 16:20 CST — 0.1.52 公开 npm 双平台全新安装通过

- Windows 10 22H2 普通用户用空 cache、空 prefix 和独立 home 从官方 registry 安装 `p-spore@0.1.52`，registry SHA-512 与冻结候选一致。安装返回 0（28 分 49.818 秒，软件模拟及首次依赖下载）。两个新 npm `.cmd` 入口均返回正确版本，NTFS 辅助程序 SHA 相符。两次启动后台取得不同实例标识，重启后同一会话仍在。最终停止服务，清理隔离目录，验证器退出 0。原始记录 `.cache/win10-gui/evidence/0.1.52/npm-native-registry/win10-npm-acceptance.json`。Linux 的独立公开包安装、TUI、审批与重连已于 15:44 通过。

## 2026-12-01 16:18 CST — Win10 桌面跨会话提醒与 CLI 中断隔离

- Win10 普通用户在生产 0.1.53 桌面点击原生标题栏最小化，Windows 任务栏仍有窗口，A 的普通回复弹出 `Reply ready`。工作区处于前台且正在看 A 时，独立的 B 回合调用 Agent 通知，真实卡片标示 B，弹出后仍显示 A。用鼠标点击打开，随后稳定截图显示活动会话为 B 及其真实回复。证据 `.cache/win10-gui/evidence/0.1.53/native-notifications/`。点击后 4 秒截图仍显示 A，后续稳定帧才确认切换。另验最小化后点击恢复以及 B 的普通完成提醒。
- Linux 初版 CLI 修订上实测，排队 B 的 Ctrl-C 中断了正在运行的 A，B 自己却继续执行；阈值压缩中止后曾有 CLI 报错退出但待发文本随后仍执行。修订 `ef0842e` 在相同独立测试中，B 的 Ctrl-C 只移除 B 并返回 130，A 完整完成。会话级停止则如实报告 A 中止，B 继续等自己，恢复后 B 和 C 都各自收到正确内容。Linux 完整检查 409 项，398 通过、11 跳过。原始失败和复验分别在 `.cache/win10-gui/evidence/0.1.53/cli-review-aa20cc9/` 与 `cli-retest-ef0842e/`。修订等待 Win10 及正式发布。

## 2026-12-01 16:04 CST — Windows 新装与命令行修订的独立复验

- 普通 Win10 22H2 x64 账户在短 Unicode 路径完成 0.1.53 全新解包，Windows 自行校验完整 ZIP 的 SHA-256。23 分 52.902 秒是 2 核、3 GiB 软件模拟机与 npm 安装并行时展开归档的时间。正常程序启动和桌面通知另测。证据 `.cache/win10-gui/evidence/0.1.53/native-notifications/baseline-install.json`。
- 命令行修订提交 `aa20cc9` 的 Linux 完整检查共 404 项，393 通过，11 跳过。全新 CLI 遇到实际 0.1.53 旧后台会在提交前提示重启，两次会话列表均为空；旧 GUI/TUI 保持原握手格式。独立从该提交的 `dist/` 归档启动，相同五项黑盒全部通过，18.001 秒校准中 121 行在关闭原客户端后保存完整。证据 `.cache/win10-gui/build/cli-review/aa20cc9-{cli,calibration}.json`。同会话并发取消的额外检查进行中。

## 2026-12-01 15:58 CST — 命令行追问显示错误的对照复验

- 在 Linux 用模型回环、独立命令行进程和全新 home 测试五个场景。0.1.53 首问正确；快速追问、已有流式回合、排队追问和模型返回 HTTP 400 均错误返回 0。排队调用还在自身应答产生前打印了上一条用户输入。原始 `.cache/win10-gui/evidence/0.1.53/shared-complex-qa/cli-fresh-and-queue-baseline.json` 逐条保存了标准输出和退出码。
- 独立取样开发中的修订，在相同 Linux 环境复跑上述五项全部通过。另用 18 秒夹具校准：首个客户端在第 2 行之后退出，独立进程重新连接，模型上下文和存盘的 121 行输出 SHA 均相同，新进程正确打印自己的回复。证据分别在 `.cache/win10-gui/build/cli-review/candidate-8c09a30c{,-sustained-preflight}.json`。20 分钟长程与 Win10 验证另行记录。这一修订尚未发布。

## 2026-12-01 15:44 CST — npm 0.1.52 已公开，匿名下载核验通过

- npm registry 将 `p-spore@0.1.52` 的发布时间记为 15:40:53.536 CST。随后公开 `latest` 和版本接口均返回 0.1.52。Linux 使用空缓存执行 `npm pack p-spore@latest`，宿主独立从普通 registry 地址下载，同一归档共 845,274 字节，两处下载均与冻结包逐字节相同，SHA-256 `1934f401f60f550e2acc1b14c677cfc2ec94676b5a89c3923b58f9714ba3a6e1`。校验记录在 `.cache/win10-gui/evidence/0.1.52/npm-registry-integrity.json`。
- Linux 又把下载归档装进仓库外的全新 prefix，核对已装 647 个文件、两个命令入口、隔离后台、160×45 真实终端中的流式回复、一次性批准及断开后重新连接。结束后核对端点已清理。证据在 `.cache/win10-gui/build/qa-contracts/c914433/linux-registry-*`。Windows 普通用户也已用 npm 查到公开包的正式 SHA-512，安装执行中。

## 2026-12-01 15:36 CST — Win10 原地升级、旧快捷方式与旧会话

- 真实 Win10 22H2 x64 软件模拟机的普通账户将公开 0.1.51 升至本机冻结 0.1.52。应用升级耗时 27 分 02.792 秒，CMD 返回 0；这是软件模拟环境复制和校验 19,462 个文件的用时。旧快捷方式、5 项用户数据与邻接样例的 SHA 保持一致，76 个运行时文件逐项一致。
- 两个 CLI 入口均报告 0.1.52。沿用旧会话标识与原消息，实际模型收到上下文并成功返回新版回复。通过旧版创建的 `.lnk` 打开普通 1920×1080 工作区，桌面进入 ONLINE，旧消息和新回复均可见。证据在 `.cache/win10-gui/evidence/0.1.52/native-upgrade/`。匿名下载正式 Windows 两包后，19,462 个应用文件相互逐字节相同；正式包和本机包的内容差别只涉及文本换行和对应清单哈希。

## 2026-12-01 15:22 CST — GitHub 正式多平台发行 0.1.52

[GitHub Release v0.1.52](https://github.com/advnljs/pSpore/releases/tag/v0.1.52) 于 15:21:44 CST 发布，共 16 项资产。Windows 完整包 237,225,463 字节，SHA-256 `9d81614fae757f8d408f20eaa8a97d1daf72ee9d5738a8178a2cc48f1b6a6538`，升级包 53,411,491 字节，SHA-256 `bdfd1f783092702ee048bf1b870f957073f4bfdf82bb19b3efc986e24c11d61c`。原生 Windows 运行器走包内中文入口升级后重新启动了 GUI 和 CLI，三平台正式构建通过。Win10 软件模拟机的旧版原地升级与 npm 的独立实装另行记录。

## 2026-12-01 15:18 CST — Linux 桌面通知与 Windows 实机反馈

- 0.1.53 通知修订已在 Linux 以 1920×1080 工作区、真实本地 Daemon 和回环流式模型完成 17 项 Electron 检查。最小化时收到普通回复的提醒，前台收到其他会话的提醒，显示时未切换会话，点击后打开正确会话。完整 Linux 检查共 400 项，389 项通过，11 项跳过，0 项失败。
- 用户反馈另一台 Windows 电脑上新版打开明显更快。此次未提供具体版本、计时、硬件或是否为重启后首次启动，按实机主观体验记录。实体机 10 秒冷启动目标仍待计时。

## 2026-12-01 15:05 CST — PowerShell 模块兼容性

- 原生 Windows runner 从 PowerShell 7 启动升级脚本时，系统的 Windows PowerShell 5.1 找不到 `Get-FileHash`。CMD 现在对其子进程指定 Windows 自带的模块目录。发行检查会模拟一个不含系统模块的继承环境，并执行包内的中文入口。
- Win10 在这个环境下，用重建升级包从旧安装实际通过运行时哈希及进程占用检查并开始暂存；本地升级 ZIP SHA-256 `93bc31d773fd06791ab9b0f1262828af675e654d8c7f50db4a9b044d4e630078`。GitHub 工作流结构与 PowerShell 脚本语法通过。

## 2026-12-01 15:01 CST — 旧版升级的原生实测与修正

- 普通 Win10 22H2 用户在中文和空格目录解压 GitHub 正式 0.1.51，旧快捷方式、模型应答和 76 个运行时文件已建立基线。Windows PowerShell 5.1 将旧启动脚本中的一个路径拆为 35 个参数，导致更新器退出。修正调用方式后，在同机逐项验证了普通升级和回滚的参数；修正包的 19,462 个应用文件与配套完整包一致。
- 在 Linux ARM64，从公开 0.1.51 的旧命名目录执行 0.1.52 升级。用户目录尚无 systemd 服务时，脚本原先完成替换却在 90% 返回 1。修正后返回 0 并显示 100%，保留 Electron/Chromium 和原快捷方式。用升级前的快捷方式打开 1920×1080 的新版并连接后台。`node --test test/integration/release-scripts.test.ts` 在 Linux 的六项均通过。

## 2026-12-01 14:52 CST — 0.1.52 发布候选验证

- 候选提交 `a9b3d56` 的 Windows 构建验证会运行下载者实际使用的 `覆盖升级.cmd`。Linux 完整检查 394 项，383 通过，11 跳过，0 失败。独立重新构建的 npm tarball 含 647 个文件、845,274 字节，SHA-256 `1934f401f60f550e2acc1b14c677cfc2ec94676b5a89c3923b58f9714ba3a6e1`。全新目录安装后，双命令入口、后台服务以及 160×45 交互终端均通过。
- 在宿主的临时目录解压公开 Windows 0.1.51，使用最终 0.1.52 升级包完成升级、同版本重复执行及回滚，逐一核对 19,462 个应用文件、保留的运行时、旧版本应用及用户样例。此轮替代了依赖 Windows 的进程占用检查；Win10 来宾另行验收。

## 2026-12-01 14:46 CST — 0.1.52 的 Windows 升级包和发行命名

- 构建出 `windows-x64-pspore-desktop-0.1.52.zip`（233,235,427 字节）和 `windows-x64-pspore-desktop-0.1.52-overlay.zip`（55,056,212 字节）。逐一比对 19,462 个应用文件、两份运行时 SHA-256 以及中英文入口，均与清单吻合。这里记录的是本机构建，正式下载摘要由原生 Windows 发行工作流产生。
- 更新器通过 6 项回归。独立文件测试使用真实 0.1.49 应用与 0.1.51 的载荷，升级、重复执行、回滚后逐一核验对应的应用文件和运行时。Windows 的实际进程占用与普通桌面升级另外验收。
- Linux ARM64 按新格式实际构建两个 ZIP、独立 CLI 和三份校验文件。ZIP 内容、安装目录名、AArch64 可执行文件及 `--help` 已验证。发行工作流要求 8 个下载资产各有一份同名校验文件，共 16 个附件。

## 2026-12-01 14:00 CST — 多平台 GitHub Release 0.1.51

正式 [v0.1.51](https://github.com/advnljs/pSpore/releases/tag/v0.1.51) 指向 `15a670b`，14 个附件包含 Windows x64、Linux x64 与 Linux ARM64。正式 tag 的原生 Windows Server 2022 运行器启动新进程，工作区显示 1.312 秒，从外部观察到后台就绪 2.449 秒。该测试使用独立用户数据，未重新启动操作系统。Win10 的 0.1.51 普通预览已恢复 ONLINE。14:00 公开 npm 的 `latest` 为 0.1.47，后续三个冻结包等待 npm 官方网页发布确认和 registry 实装。

匿名下载的 Windows ZIP 为 237,225,382 字节，SHA-256 `3ad8b4db652f712acf5abb0a10e313b2ce6253a20cd552f357606d5fb67ad6eb`。7 份附件校验文件全部核对。公开包与 Win10 实测包的 19,538 个文件路径逐一一致，19,533 个文件字节相同，另 5 个文本只差换行符。机器可读报告位于本机 `.cache/win10-gui/evidence/0.1.51/github/github-release.json`。

## 2026-12-01 13:49 CST — 0.1.51 既有 Win10 配置首启与首次回复

- 真实重启同一台 Win10 22H2 x64 软件模拟机，以普通成品、同一份已用配置、同一回环模型比较 0.1.50 和 0.1.51。逐字回读鼠标点入后的第一段草稿分别为 41.006 / 19.922 秒，首次能发送 443.226 / 220.979 秒，模型收到唯一请求 463.360 / 239.847 秒，工作区呈现实际回复 464.572 / 241.232 秒。
- 来宾日志中的模块加载由 2,267 次、334.296 秒降至 1,017 次、177.680 秒。每版一次有效样本，启动 GUI 时 Windows 已分别运行 160.687 秒和 403.828 秒，观察器均未预读程序。首屏时间还受启动时系统状态影响。实体 Win10 的开机后 10 秒目标尚待实测。本机详细记录位于 `.cache/win10-gui/evidence/win51-typebox-experiment/cold-ab-comparison.json`。
- 0.1.51 的 Linux `npm run check` 共 394 项，383 通过，11 跳过，0 失败。冻结包 844,804 字节、647 项，SHA-256 `d8fc7382bd2274f240f8f173743f52cc72a830b1caaba6174f52b4df18b32b2c`。在仓库外全新安装，两个 CLI 入口、隔离服务、160 × 45 终端审批与重连通过。组合对照中，普通首条消息不加载 MCP，首次实际发现 MCP 服务后，可完成审批、工具调用和最终回答。

## 2026-12-01 13:31 CST — 后台模块加载的两个独立对照实验

- 共享 MCP 客户端改为建立连接时加载。Linux ARM64 正常进程每版交替测量 6 次，后台就绪中位数从 411 毫秒降至 356 毫秒，真实首条回复从 482 毫秒降至 433 毫秒。从启动至首条回复少加载 241 个文件。31 项针对性测试全部通过，含真实 stdio、审批、取消与失败退避。
- 在 0.1.50 的隔离副本中使用 Windows 打包候选处理两份 TypeBox。实测首轮读取 TypeBox 文件从 1,029 减到 20。9 个公开入口逐份核对导出、跨入口注册表、编译器和解释器，各份实例隔离。Linux 三轮交替测量，准备好连接从 404 毫秒降至 331 毫秒，整轮真实回复从 478 毫秒降至 406 毫秒。Chat、Responses 和可信插件测试通过。两项中单独实验的耗时不能相加或直接换算成 Windows 冷启动成绩。

## 2026-12-01 13:26 CST — Win10 既有配置开机首启与后台分段

在同一台 Win10 x64 软件模拟机再次重启，使用此前实际运行过的配置与原来的 0.1.50 普通便携包。启动 GUI 时系统已运行 160.687 秒。真实鼠标点入输入框、写入与回读草稿需 41.006 秒。443.226 秒时可发送，463.360 秒时回环模型收到唯一请求，464.572 秒时工作区显示回答。

后台日志显示同一进程从 `loading Agent modules` 到 `initializing private home (2267 module loads)` 耗时 334.296 秒。从该时点到发布本地连接端点另用 3.395 秒。13:26 恢复 0.1.50 的普通桌面预览并确认 ONLINE。本机原始数据位于 `.cache/win10-gui/evidence/win50-a95c984/cold-start-comparison.json`。该样本没有分别测量磁盘与 CPU 的贡献，实体 Win10 的目标耗时仍待验证。

## 2026-12-01 13:08 CST — 0.1.50 终端会话删除与桌面一致

Linux 在独立目录安装已冻结的 npm 候选包，并在真实 160 × 45 终端内创建两个有不同历史的会话。用 `/select` 选中 Alpha，再用不带参数的 `/delete` 删除当前会话，侧栏和标题一起切到 Beta，仍显示 Beta 原来的回答。再次删除后回到空 `main`，可以发新消息。独立读取同一个 Daemon 的记录，确认两份旧记录已经移除，新 `main` 恰有本次输入和回复两条。模型使用回环合成服务。原始终端输出与逐步检查存于本机 `.cache/win10-gui/build/qa-contracts/c531914/tui-session-deletion/`。

## 2026-12-01 13:05 CST — Win10 重启后，空配置的首次启动

- 在同一台 Win10 22H2 x64 软件模拟机上真正重启系统。启动 pSpore 0.1.50 时 Windows uptime 为 218.281 秒，本次开机尚无 pSpore 进程，使用仅预置合成模型配置、还没有使用记录的独立 home。观察器运行在单独预置的目录。以启动普通 `pSpore.exe` 前为零点，22.814 秒能连接 Chromium，35.276 秒能检查工作区，40.299 秒时输入控件接受键盘输入并逐字回读。随后从 1920 × 1080 的来宾显示画面独立确认草稿可见。
- 输入成功后再次等待 420 秒，发送按钮始终未启用，本地模型收到 0 个请求。13:04:26 来宾画面仍显示 `Waking up your local assistant`。观察器到期时画面仍未显示启动失败。首轮观察器清理了隔离 home，无法据此还原后台各阶段耗时。之前同次开机新进程的 10.592 秒未覆盖这一条件。

## 2026-12-01 12:48 CST — 0.1.50 多平台正式发布与输入时间对照

- [v0.1.50](https://github.com/advnljs/pSpore/releases/tag/v0.1.50) 指向 `d1dc381`，14 项公开附件。Windows x64 ZIP 匿名下载为 237,012,582 字节，7 个附件的校验文件与公开清单均一致，Win10 测试包与公开包的 19,518 个文件只有 5 个文本的换行不同。公开 ZIP 的 SHA-256 为 `ddcefee99b96e2246247e8cdae7d345de6e9c5064862bdbf3b5ad6b4e2917ced`。24.x Node、Electron、Agent、CLI 与 Windows Unicode 快捷方式均在从 ZIP 解压的环境验收。
- 同一台 Windows 10 19045 专用模拟机，Apple M6 arm64 上 QEMU TCG 模拟 x64，2 vCPU、3 GiB。两版各一次成功测量，使用不同新 home、全新的 GUI/后台进程，中间未重启操作系统。从创建 GUI 进程前计，实际键盘输入并回读为 48.071 → 10.592 秒，发送按钮可用 52.734 → 66.264 秒，本地模型收到真实请求 85.768 → 73.874 秒。0.1.50 在断连与重连后保留草稿，只有手动发送才产生请求。原始记录在本机 `.cache/win10-gui/evidence/win50-a95c984/`。
- Windows Server 2022 x64 正式 tag 独立构建与启动。0.1.49 原生工作区显示在 4.355–4.372 秒，0.1.50 在 1.955 秒；本机协议外部确认就绪从 4.453 秒到 3.862 秒。两组均是新 home 和冷进程，未测宿主整机重启。这些秒数衡量窗口显示和连接，不等同于实体 Win10 开机后首个键盘事件。
- 0.1.50 冻结 npm 候选 844,612 字节、647 项，SHA-256 `24ace44518913ccf7f699c36c4ee713cba38903e535cafb3e22355f8c0b9b061`。独立 Linux 全量检查 382 通过、11 跳过、0 失败，清洁 prefix、双 CLI 和隔离 service 通过。实际 tag 的受控 npm 输入与候选一致。12:48 公开 npm latest 仍为 0.1.47，0.1.49、0.1.50 均待发布授权及远端实装。

## 2026-12-01 — 独立验证工作区提前可输入

在真实 Linux Electron 1920 × 1080 窗口给私有 home 初始化加入 8 秒受控延迟，新旧代码都从创建 Electron 进程前开始计时。旧版约 9.32 秒收到实际键盘输入，优化候选约 0.77 秒；候选约 8.70 秒允许发送。另一个独立验收以服务握手为闸，实测 0.67 秒输入、1.57 秒可发，在连接前按两次回车产生零请求，重连后会话及草稿保留。使用独立测试数据及回环服务。未据此推断实体 Windows 10 的开机后耗时。

## 2026-12-01 12:28 CST — 0.1.49 多平台桌面正式发布

- [v0.1.49](https://github.com/advnljs/pSpore/releases/tag/v0.1.49) 已公开，tag 指向 `e50760d`，共 14 个附件，含 Windows x64 便携版、Linux x64/ARM64。匿名下载 Windows ZIP 为 237,010,983 字节，SHA-256 为 `55d8f9b35296eeda6dd54317913038a089c38e0b6b812a5b64d3de1925517ab1`。与本机 Win10 测试用 ZIP 的 19,518 个文件路径一致，19,513 个字节完全一致，另 5 个文本只有换行不同。
- Windows 原生构建 71 项源码检查通过、3 项平台专用测试跳过；解压产物通过 21 步 CLI、24 步桌面与 CLI 联合测试。普通 Win10 19045 及 Windows Server 的实际链接均能保留中文路径和图标，重复刷新与同名外来项目保护已验证。
- Linux 和 Win10 的 1920 × 1080 真桌面均验证了删除带运行中子任务的根对话、切到保留对话、删至空 main 后重新收发。Win10 的新 main 快照与 NTFS transcript 包含本次输入/回答，无旧父或子内容；模型目录验收通过，先 GET /models，再用返回的同一个新型号完成一次本地合成请求，缺失 ID 不改变已有设置。
- Linux 完整 393 项，382 通过、11 跳过，冻结 npm 0.1.49 候选 `6c6b588b5066bb1a0a65b45416189e51a26cd503264224c5855ac0268ce8596a`，647 个文件的全新安装比对、两个入口和隔离服务通过。npm 网页确认请求结束后，公开 registry 仍为 0.1.47；实际发布及发布后实装待完成。

## 2026-12-01 — Win10 中文快捷方式字段诊断

同一个 Win10 账户分三组实测。全 ASCII 的路径和目标写入、保存、回读成功；传统 WScript.Shell 在写入中文目标时返回 E_INVALIDARG，可能留下文件大小非零但目标为空的链接；链接和目标都是中文时保存也失败。随包 Node 改用 Windows PowerShell 调用明确的 IShellLinkW 和 IPersistFile 写入和识别 pSpore 的快捷方式。正常 GUI 独立启动；两个语言的快捷方式入口复用同一个 Node 程序。原生验收同时覆盖实际生成文件、目标、图标、安装目录变动和同名冲突。

## 2026-12-01 — Windows 原生压缩与目录深度验证

.NET 完成 0.1.49 原生 ZIP，校验与中文路径解压通过。Windows CI 的桌面实测已完成工作区加载、后台握手、1920 × 1080 布局；随后快捷方式验收发现已有创建命令返回 0，但 Windows Shell 读出的目标字段为空，正式 tag 未创建。独立 Win10 默认解压器在总长 260 字符时报告找不到路径；发布说明补充选择较短的可写目录（如 D 盘的 Apps）。[Windows 原生检查](https://github.com/advnljs/pSpore/actions/runs/46571193523)

## 2026-12-01 — Windows 原生归档

Windows Server 2022 已通过 0.1.49 的原生源码测试，包括模型目录及桌面状态；最终创建含中英文启动器的 ZIP 时，系统 tar.exe 以 0xC0000005 退出。Windows 构建改用 .NET ZipFile，显式写入 UTF-8 名称和 pSpore 顶层目录。运行端和 npm 安装内容相同。原生 ZIP 与解压启动需在下一次运行中复核。

## 2026-12-01 — 删除含活动子任务的对话

- 旧版本在共享 Daemon 中能够复现父对话删除等待子任务、子任务取消等待向同一父对话投递结果的循环等待。共享会话管理现在在排入删除操作前明确接收者状态，注销时清除待投递结果。
- 真 Linux Electron 1920 × 1080 已验证删除时继续切换、删完最后一项后输入、删除含活动子任务的 main 并再次创建。CLI 删除父子树实测 39 毫秒，原子任务历史仍为 cancelled。新 main 有新的上游会话 ID，历史精确包含本次用户输入及回复两项。报告位于本机 `.cache/delete-rail-complete/native-click-repro.json`。

## 2026-12-01 11:35 CST — 0.1.49 快捷方式、模型列表与会话切换候选

- Windows ZIP 根目录提供中英文的快捷方式创建程序。使用随包 Electron 解析普通用户的桌面目录并写入链接，记录实际程序、工作目录、图标；识别 pSpore 自有快捷方式并更新，保留同名的其他程序或文件。生成本机候选并核对归档；正式 tag 流程复用 Windows 原生检查，在草稿阶段与 Linux 两个架构一起校验。
- 共享模型设置遇到未内置的型号时，查询所配置服务的模型列表，确认精确 ID 后生成 Pi 可实际调用的定义。离线已知型号、手动自定义和配置未落盘的错误路径均有测试。针对性检查 30 项通过；合成 OpenAI Responses、真实本机回环 Chat Completions 以及拒绝场景在有无显式离线环境的测试下通过。本次未使用用户的真实模型凭据。
- 真实 Linux Electron 在旧版复现鼠标按住另一个会话期间删除当前会话，按钮被移除、松开丢失点击。共享选择逻辑现在回退到可见根对话或可输入的空 main；桌面复用每行和点击目标。新 Linux 1920×1080 实际指针测试在删除与目标状态变更期间均能完成选择，后台 run 存在时删除最后一个根对话仍可选择 main。桌面和 TUI 的 24 项针对性测试通过。
- 0.1.48 跨平台基准已回收。Win10 使用相同 npm 11.19.1、Node 24.22.3 的普通用户从空 prefix/cache 安装 248 个包耗时 1521.793 秒，643 个文件比对、CLI 双别名、隔离 Agent 两次启停和清理通过。最终 GitHub Windows 运行器通过 21 步 CLI-only 和 23 步桌面检查；两次独立工作区就绪耗时约 3.59 / 4.17 秒，公开 ZIP 与 Windows 原生 CI ZIP 的应用、运行时、依赖逐文件一致。0.1.48 Windows/Linux GitHub 已公开；下一次 npm 和 GitHub 统一发布选择含三项修复的新版本 0.1.49。

## 2026-12-01 10:52 CST — 原生 x64 桌面实测与可复现构建

- Windows Server 2022 x64 的 runner 在带空格和中文的安装目录通过 CLI-only 与真实桌面检查。普通原生测试 64 项通过、3 项跳过；CLI-only 21 个步骤、桌面与 CLI 23 个步骤通过。相对创建 GUI 后的首条等待日志，约 1.06 秒确认窗口可见、约 1.13 秒保存首张可读启动卡、约 4.17 秒就绪。GUI 使用独立 home 且事先没有运行 Agent，先前独立 CLI 检查可能预热系统文件缓存，smoke 关闭硬件加速。真实 Win10 默认冷启记录仍单独列出。[Windows 原生 CI](https://github.com/advnljs/pSpore/actions/runs/46563403129)
- 随后的严格 `dist` 检查发现 313 个文件状态有差异。用打开 `core.autocrlf` 的隔离检出复现相同 313 项；构建器及原生助手的生成文件写 LF，而原先 Git 默认可能检出 CRLF。`.gitattributes` 将源码、公共技能、产物的文本统一 LF，PNG / EXE 明示二进制，CMD 保留 CRLF。再次在全新检出重建，状态无差异，640 个受控 dist 文件逐字节一致。Windows 工作流对属性文件的变更也触发。

## 2026-12-01 10:44 CST — 原生 Windows ZIP 构建与 Unicode 解压

- Windows runner 使用修正的依赖筛选完成便携 ZIP 构建和 SHA-256 核对，原生测试 64 项通过、3 项跳过、0 失败。后续解压时 runner 自带 tar 把中文目录参数转成了问号。工作流改用 .NET 的 ZipFile 解压到原中文路径，保留带空格和 Unicode 的桌面与 CLI 验收。[原始 Windows 构建结果](https://github.com/advnljs/pSpore/actions/runs/46562569408)
- Linux 正式 0.1.48 已公开，x86_64、ARM64 各发布桌面完整版、覆盖升级包、独立 CLI 和校验文件。稳定发布页已加入 Windows 10 x64 预览下载入口。[正式 Release](https://github.com/advnljs/pSpore/releases/tag/v0.1.48)

## 2026-12-01 10:37 CST — Windows runner 的可选原生依赖筛选

- 修复测试夹具后，Windows runner 的原生测试步骤通过。随后同一 runner 在打包阶段发现 npm 安装了锁文件中可选的 macOS ARM64 剪贴板包，严格的 PE 检查中止了构建。[原生构建日志](https://github.com/advnljs/pSpore/actions/runs/46561648119)
- `scripts/windows/package.mjs` 在隔离暂存树中根据锁文件的系统与 CPU 限制剔除不兼容的可选依赖，再逐个验证保留的原生扩展。已公开的固定 ZIP 经独立遍历，四个 `.node` 均为 x64 PE，含 Windows 剪贴板与画布，无 macOS/Linux 剪贴板包。npm 发布内容与此前冻结的 643 项一致。

## 2026-12-01 10:30 CST — 多平台源码、仓库首页与安装包复核

- 默认分支 `main` 已快进至 `8cfd696`。已在公开 GitHub API 核对中英文 README、包元数据的 Git 对象和仓库简介，保留原话题并新增 `windows`、`cross-platform`。两个 README 均列出 Linux x86_64、Linux ARM64 和 Windows 10 x64 预览版的下载与启动方式。
- 由 `8cfd696` 冻结的 npm 0.1.48 候选为 836,719 字节、643 个文件，SHA-256 `990350e2f5d4ff3f4ffe8f117fc3ead86c4653521b728b0a041d52ec69c60ed9`。与原候选相比，仅两个 README 和包描述有变化。Linux 完整检查通过 376 项、跳过 11 项，全新安装的 643 个文件均与 tarball 一致，两个 CLI 入口、隔离 Daemon、160×45 真实终端验收通过。
- Windows Server 2022 runner 首轮的 67 个原生测试中，63 项通过、3 项跳过，1 项文件管理器 URL 断言把盘符固定成 POSIX 根。修订测试夹具以显式的 Windows 或 POSIX 绝对路径验算完整 URI，保留引号与空格校验。3 项本地单测通过，Node 的两种平台路径规则另行核对。[首次 Windows 运行](https://github.com/advnljs/pSpore/actions/runs/46561335769)

## 2026-12-01 10:22 CST — Windows 10 x64 预览版公开发布

- GitHub 上已发布 `windows-v0.1.48` 预览，带注释的 tag 指向普通用户 Win10 来宾中验收过的 `85d151f892c551ed38b0d77fc066faa8747b036b`。使用独立 Windows tag，各公开附件在草稿阶段先比对大小与 SHA-256，发布后匿名重新下载全文件。[GitHub Release](https://github.com/advnljs/pSpore/releases/tag/windows-v0.1.48)
- 便携 ZIP 为 232,949,605 字节，SHA-256 `76fc9cb7b1c6e2b87c6e2cd88076749ec57d2240b10f2df5edb7c4738204c70c`，单独的校验文件内容匹配。原始公开下载记录保存在本机 `.cache/win10-gui/evidence/85d151f-installed/release/public.json`。
- 最终 Win10 普通用户、无光盘的冷启动样本，首张可读启动卡在双击后 18.985–21.520 秒出现，248.980–259.911 秒之间进入 ONLINE。可信就绪的 Agent 与两个 CLI 别名报告同一实例。标准 1920×1080 烟测完成全部 23 项，Windows 自带命令与桌面共享会话、程序内退格和私有测试环境清理均有原生证据。
- 公开 npm registry 在 Windows Release 发布时为 `latest=0.1.47`，`0.1.48` 返回 404。npm 的同步发布和 registry 实装独立记录。

## 2026-11-30 23:20 CST — 共享 Electron 启动页静态化

- 同一 Win10 x64 软件模拟器、`f4ebfce` 与 home 先后对照默认动效与系统减少动态效果。Node 子进程创建后约 18–20 秒，默认组累计 GPU 进程 22.53 CPU 秒、Agent 1.88；静态组各 Electron 子进程 0.61–2.81、Agent 18.33。静态轮缓存较热，数据反映该等待阶段的 CPU 分配，无法单独量化 CSS 对总体启动耗时的影响。原始记录为本机 `.cache/win10-gui/evidence/f4ebfce-installed/{cold,static}-native-watch.txt`。
- 将 `src/desktop/splash/styles.css` 默认设为静态，移除四条无限等待动画，启动阶段文字和已有键盘取消仍由生产入口管理。仅生成 `dist/desktop/splash/styles.css` 的对应变化，两份 CSS 字节一致。Linux 原生 GTK 和桌面工作区使用各自原有实现。
- `npm run build`、`npm run typecheck`、8 项桌面国际化测试和 `git diff --check` 通过。隔离 Linux Electron 启动入口测得默认持续动画从 4 条到 0，并验证两个阶段状态、礼貌播报和 Esc 关闭。用本次源码重建后，项目 `npm run test:electron` 的真实首帧、1920 × 1080 主视口及工作区、重连和 IPC 检查全部通过。隔离烟测进程已退出，新默认产物尚待 Win10 固定包复验。

## 2026-11-30 23:16 CST — 默认 Win10 桌面冷启与启动阶段采样

- 冻结产品 f4ebfce，ZIP SHA-256 b1992194c596d8e1d903a34bc23f4be2bdf571681c4209ab2ffaafbe9716ea83。普通用户真实无盘重启，默认 home 没有运行的 Agent，没有预热客户端。双击原有零参数 NTFS 快捷方式，18.807–21.277 秒内出现首窗，26.260–28.787 秒内可读启动卡，601.609–612.559 秒之间工作区 ONLINE。两个 CLI 别名通过认证读取同一实例，真实输入框输入并清空成功。
- 启动日志实际记录读取 2,267 个模块，加载模块至开始初始化私有目录为 526.184 秒；随后到发布端点约 4.326 秒。在该跨架构模拟器上，WMI 将等待阶段 CPU 消耗最高的 Electron PID 识别为 gpu-process。已验证原本会超过 5 分钟的真实启动能够完成；启动卡静止时的 CPU 与启动时长另行作同机对照。
- Linux 固定版完整检查 387 项、376 通过、11 跳过、0 失败；另从已核验的发行包取同一固定 Aegis ARM64 0.2.1，4 个 ranking 用例补跑全过。npm 候选 SHA-256 8412f17e95fce67e45868beabe50cd4c9099d8aed038612f2ec77fd3083cc757，643 个文件与 Git、全新 prefix 均逐字节一致。Windows CI 的两项新增测试已独立提交为 63fc11e。当前未发布。

## 2026-11-30 22:49 CST — Windows 按需启动进展与早退诊断

- 使用已采集的计划任务进程创建时间和端点 `startedAt` 对照，确认 508.839 秒花在取得 Agent 锁之前。该任务没有父子启动许可。默认快捷方式的失败现场缺少同轮子进程阶段，尚无法归因到模块读取或某个私有文件操作。
- 按需适配器保留五分钟静默期限和认证就绪后才交接的规则。从自有子进程报告真正模块读取或阶段推进时更新期限，设置十分钟就绪硬上限。早退走有界的竞争者复核并保留退出原因。普通客户端退出和显式停止沿用原有生命周期。
- 在独立 Linux 工作目录对冻结源码通过 `npm run typecheck`、`npm run build` 和 26 项定向检查，其中 23 通过、3 项 Windows 专项跳过。真实子进程读取 94 个延迟模块的缩尺试验在 9.940 秒完成，超过原 7 秒截止。Win10 默认快捷方式及失败路径仍待原生复验。

## 2026-11-30 22:45 CST — 登录任务实测与默认快捷方式冷启动阻断

- 同一测试 home 使用产品显式注册登录任务后，执行实际 Stop.command / Start.command。Windows Task Scheduler 在重新登录后创建了新 Node，未调用任何客户端启动命令。Agent 从旧 UUID 切换到新 UUID，原会话能通过协议读回，卸载并清理测试 home 成功。更新后一次系统 CPU 采样为 100%，从计划任务创建进程到 Agent 取得锁后的 startedAt 间隔约 509 秒。控制台版 Node 在交互登录桌面上有可见空白窗口。
- 随后默认用户从没有 Agent、没有 endpoint 的状态双击本地 NTFS 快捷方式，无 npm 下载或全量散列并发。首窗在点击后 13.940–16.395 秒，首次可辨启动卡在 19.155–46.417 秒。5 分 16.7 秒时仍显示启动卡，6 分 12.6 秒内采到 “Daemon failed to become ready”。当时只有空日志，未遗留 Agent 子进程、锁或 endpoint。此前一个测试 home 的冷启和正式桌面烟测均通过，同一版本并非在所有冷启条件都成功。
- 暂缓发布这个候选。在独立 Linux 测试适配器加速生命周期时钟，以真实进程及 IPC 复现健康慢启动被固定期限中断、已退出子进程等完整并发宽限等路径。本机证据在 `.cache/win10-gui/build/qa-contracts/startup-progress-30c6d79/` 和 `.cache/win10-gui/evidence/windows-linux-final.md`。

## 2026-11-30 22:20 CST — Win10 最终候选实装与启动时间对照

- Win10 22H2 普通用户用 Node 24.22.3、npm 11.19.1 和全新 cache/prefix 安装候选 `b9888d9`，逐字核对 639 个包文件，运行 `pspore.cmd`、`p-spore.cmd`，重启后读取相同会话，验证和清理均返回成功。耗时 553.781 秒的是从公共 registry 获取并安装依赖的阶段。认证前这条路径安装的顶层包来自本地 tarball。
- 同版 Ubuntu ARM64 + Xvfb（1920 × 1080）每组 3 次，从 Electron 进程创建计时。Agent 冷时首窗可见 186–291 毫秒，确认真实按键 1.313–1.427 秒；Agent 已在线时真实按键 685–735 毫秒，托盘恢复约 210 毫秒。Win10 x64 软件模拟器普通冷启动在约 65 秒写入 ready，约 112 秒截得 ONLINE；单独一次正式烟测在首条 Electron 启动日志之后约 5 秒确认启动卡已显示。实体 x64 Win10 暂无同口径计时。
- 实际 Stop.command 正常退出，Mac 回环 18760 TCP 已释放。Start.command 再次启动后复查为双核、3 GiB、两个光驱均空，仅挂本目录的两个可写虚拟磁盘。此次 Windows 开机处理系统更新，启动后约 5 分 14 秒首次拍到用户桌面，5 分 49 秒内通过「运行」对话框确认接受输入。时间为观察上界。

## 2026-11-30 21:48 CST — Win10 普通入口、共享会话与中文读回

- 冻结 `b9888d9` 的 Linux 全量检查 382 项、372 通过、10 跳过、0 失败。全新 npm 安装的 639 个文件与 Git 候选一致。`p-spore@0.1.48` 候选 SHA-256 为 `8937f4b426cf8199c05c41b1458786540acc84e54d96b0e0174ff64bc74dae43`。Windows ZIP 为 `e0d5fe746434f631eeab74b8c982262ea67fb5e7a4af8542a6a8f1c9d62132d7`。
- 前版在 Win10 完整重读 19,509 个文件及 2,156 个目录，通过。新 ZIP 的路径集合相同，19,508 文件内容逐字节相同，唯一变化为共享 renderer.js。新包在 NTFS 原位写入一次，复跑写入数为零。独立 Win10 SHA-256 核实改动文件为 `68da9cdfc541363d269447b0a823b75a884a5c28f95a49b794a537eddfd8a48a`；真实目录重复计数 19,509 / 2,156、其他条目为零。
- 双核 3 GiB 的 Win10 普通桌面冷启动成功。无 endpoint 的同一 home、同一配置于 21:28:27.87 启动，约 65 秒写入就绪 endpoint，约 112 秒取得首张 ONLINE 完整画面。正常 GUI 保存 Low 后原有 TUI 自动重连并读回 Low；TUI 恢复 Off，重新打开 GUI 设置实读 Off。每次只保存一次，两次各产生新实例，原有两条会话保留。
- 真实 Windows composer 显示并复制合成中文“中文测试：松果发芽”。粘贴后先将来宾剪贴板改为另一已知值，随后在 GUI 全选并复制。9 个 UTF-16 码元、27 个 UTF-8 字节的 SHA-256 与预期完全一致；草稿未提交。原生证据在本机 `.cache/win10-gui/evidence/windows-linux-final.md`。

## 2026-11-30 21:19 CST — 普通桌面首屏与次要列表解耦

- `1e79a95` 普通用户 Win10 两张正式 1920 × 1080 截图、CLI/桌面 Agent 生命周期、全新 npm prefix 的 639 个文件与双入口均通过。相同机器后台全树散列期间，普通入口先出现 Agent 就绪失败，再用 TUI 成功启动同一 home 后，GUI 复用健康 Agent 却在等工作区时超过 15 秒。两次失败分别留证。
- 在最终源码的 Linux 生产普通桌面入口，仅延迟现有 `jobs.list` 响应 18.5 秒，Agent 已连接、会话已恢复、首屏已渲染，但窗口仍隐藏，并在 15.123 秒弹错退出。共享 renderer 的 `initialize` 将可交互首屏绑定在六项侧栏查询的全部返回。
- 修改 `src/desktop/renderer/renderer.ts`。首屏在应用 bootstrap、处理排队事件并渲染后即可交互；后台查询延迟或部分拒绝时仍保留可用数据，后到旧结果不覆盖新实例或新提示。首次连接、实例替换各刷新一次。生产超时值未调整。
- 独立 Linux 对照中，同样延迟 18.515 秒，从发出列表请求算，修订后的窗口在 134 毫秒展示，702 毫秒内可新建会话并输入草稿，随后计划列表正确补齐。部分拒绝、查询期间托盘退出及实际 systemd 重启的过期响应三项亦通过。作者定向测试 12 项、构建及类型检查通过。原始记录在本机 `.cache/win10-gui/build/qa-desktop/readiness/`。新版本 Windows 普通入口仍待复验。

## 2026-11-30 20:36 CST — 固定 1e79a95 的双平台核心实装

- Windows 最终预览 ZIP 为 `cb87d876606facbe8d4c43e1755dbcd72f37bf157167a8566aafd8523ec69355`，npm 候选 `p-spore@0.1.48` 为 `2ed116395e82c6cd9fb1b29ea2f5077e0717b72ff386e33a16a8728740ae29d0`。Linux 从固定 Git 重建，639 个 npm 条目与全新安装逐项相同，双 CLI、160 × 45 真实 TUI、隔离 Agent、SSE、审批、重连及卸载通过。
- Linux 首轮 382 项，372 通过、10 跳过、0 失败。四项需要可选 Aegis 排名程序，取项目已缓存的 v0.1.47 Linux ARM64 正式 ZIP，核对发布摘要及同一 Aegis 0.2.1 pin 后，在最终提交的隔离归档中补跑 4/4。其余六个跳过计数属于 Windows 专项，Windows shell 套件另按 suite 级跳过。
- 标准用户 Win10 在已验 NTFS 安装上写入 15 个变更，复跑写入 0，再校验退出 0。正式 ZIP 中共有 19,509 个文件。两端真实安装各核对 21 个生产模块，并分别通过相同的调度、子 agent、内核、桌面状态、记忆、文章六组测试 46/46。Windows 策略与宿主接口另通过 12/12。12 个核心 Git 对象与上游 Linux 基线逐项相同。
- Win10 的前一 npm 候选通过全新 prefix/cache 实装，公开依赖安装耗时 690.814 秒，两个命令可用，服务重启后会话保留。最后的候选 Windows 桌面、npm 及 registry 验收继续记录。阶段证据在本机 `.cache/win10-gui/evidence/windows-linux-1e79a95.md`。

## 2026-11-30 20:16 CST — 两端设置保存与桌面图像验收

- 真实 Win10 22H2 Electron 使用同一模型和临时配置测试 V4 校验子进程。首次保存 23.086 秒，主循环最大采样间隔 101.06 毫秒，对照为 12.151 秒与 10.945 秒。立即再保存为 1.182 秒与 62.61 毫秒。无效模型返回既有错误，配置及凭据文件逐字节保留。空闲 30.121 秒后进程退出，下一次保存使用新 PID。原始记录在本机 `.cache/win10-gui/evidence/4720d04-installed/settings-ab-v4/`。这是实际 Electron 上的隔离实验。
- Linux 在提交 `5d8c97c` 用实际 GUI 和 TUI 双向保存，四条会话的标识、名称与消息数全部保留，每次保存只有一次 systemd 启动。原 TUI 会话在保存成功后 0.719 秒重新显示，关闭两端后服务仍运行。独立报告在本机 `.cache/win10-gui/build/qa-desktop/acceptance-5d8c97c.md`。
- 旧 Win10 便携包的 1920 × 1080 CSS 烟测通过会话连接、视口与隔离检查，草稿输入失败，设置截图实际仍为工作区。修订 `src/desktop/windows-smoke.ts`，等待表单加载、弹层绘制、关闭后归还焦点、输入框实际命中与键盘输入后的像素变化。Linux 生产 renderer 独立复核普通动画及减动效四张原图，跳过输入的负例按预期失败。最终 Windows 安装仍须重新运行。
- Win10 上 `4720d04` 的登录任务经正常入口完成安装、停止、再启动、保持会话和卸载。显式停止后观察 70 秒无意外重启。异常退出时计划任务的实际重试行为单独跟踪。

## 2026-11-30 20:08 CST — 桌面模型校验 V4 隔离候选

- 在 `9fe5ccf1` 的独立 `codex/win10-settings-candidate` 分支应用冻结 V4 补丁，更新 `src/desktop/application.ts`、`src/settings/` 中的共享校验和桌面子进程、对应 `dist/` 及五项独立回归测试。长期空闲及父端停顿后正确换进程，延迟的成功应答仍有效。子进程收到请求后异常退出时不自动重放；超时和 GUI 关闭中断校验时不写配置或凭据。
- macOS 上 `npm run build`、`npm run typecheck` 与设置、桌面 IPC、CLI、TUI、模拟 Windows 凭据及子进程定向测试通过，共 45 项，0 失败，0 跳过。独立复验在真实进程回收场景中确认父端暂停后，下一次校验可首轮切换进程并成功。
- 同一候选用固定 Node、Electron 和锁定依赖在隔离 worktree 离线打包成功，候选 ZIP 的 SHA-256 为 `ea36fb46e68603abcd63eecebb3bbe42a599aae6ac23e596b4f3a8257f08ecc8`。
- Win10 V4 原生设置保存、闲置回收和 GUI 重连仍待独立验收。已有 4720d04 安装结果及更早的 V2 对照保留原状态。候选仅在本地分支，未发布。

## 2026-11-30 19:40 CST — 系统策略边界与原生契约

- 在 4720d04 的 Win10 22H2 普通用户安装上，原生契约首次 41 项中 39 通过。两个测试把 POSIX 语法预期用于 Windows。明确两个测试的平台输入并补上 Windows 原有审批、技能读写边界后，原版本单独复跑策略组 9/9 通过。两轮的 16 个产品文件均与冻结 ZIP 一致。文件、shell、审批、传输、NTFS、守卫锁和合成凭据共 41 项及一个并发文件探针取得通过记录，没有跳过项。原始结果与跨次对照保存在本机 `.cache/win10-gui/evidence/4720d04-installed/contract-aggregate-audit.json`。
- Win10 与 Linux 生产 document 工具各读 11 个样例，覆盖旧版 Office、OOXML、PDF、CSV 和三种文本编码，逐文件全部输出字段相同，损坏 OOXML 返回同一错误。两端均确认清理。
- 将宿主独有的命令风险判断收在 `src/shell/host-policy.ts`，绝对路径等价性使用 `src/platform/local-filesystem.ts`。公共授权模式、能力、优先级和通配规则保留在 `PolicyEngine`。对修改后的源码做独立抽查，1,447 次判定和 36 组风险文案与修改前完全相同。定向测试 12/12，构建成功。独立结果在本机 `.cache/win10-gui/build/qa-contracts/host-policy-4720d04/`。此处原生 41 项的安装包是接口提取之前的 4720d04。
- 用真实 Win10 Electron 对照保存设置。原实现的首次校验约 12.15 秒，主循环最大空窗 10.95 秒。一进程一次校验在隔离实验中将空窗降至 78 毫秒，连续保存却从 0.62 秒增至 13.11 秒。该实验未用于发行包，复用校验进程的方案继续验收。

## 2026-11-30 19:25 CST — Windows 双端双向设置与终端实际验收

- 在已逐文件校验的 4720d04 上，双核普通用户冷启动后约 3 分 02 秒取得第一张在线画面，原有两条会话可用。GUI 单次保存 Thinking 从 Off 到 Low，TUI 自动重连并读到 Low。再由同一 TUI 保存 Off，GUI 成功读回。来宾的 CLI 与 endpoint 确认两次实例替换，关闭两端后仍可读取第二个实例和两条会话，显式停止后报告 inactive。
- Windows GUI 保存约 3 分 14 秒取得成功提示，其中有一帧原生窗口显示未响应。Linux Electron 隔离实验表明冷载 SDK 会占用主循环，一次性校验子进程可改善心跳间隔，热保存总时长会增加。此实验尚未合入，Win10 未响应的具体构成继续测量。
- 同一真实 ConHost 的系统可见窗口、缓冲区、Node 和 Pi 均为 160 × 45，活动代码页为 437。按 Page Down 到帮助末段，再按 Page Up 得到与首屏相同的正文像素，Esc 回到会话。Windows 物理桌面为 1920 × 1080、缩放 150%，Linux GUI 参照为 1920 × 1080 CSS 像素。49 处原始证据的索引在本机 `.cache/win10-gui/build/qa-desktop/windows-4720d04-acceptance.md`。

## 2026-11-30 19:02 CST — 最终候选的 Windows 安装与独立跨包核验

- Windows 10 22H2 普通账户在原有 NTFS 安装应用 15 个新增/修改文件，将一个退役 C# 源文件移出安装树保留。独立验证器从来宾重读全部 19,501 个文件和 2,156 个目录，用时 1,271.673 秒，结果与固定 `4720d04` 的 ZIP 逐项匹配，退出 0。ZIP SHA-256 为 `3c983e8d6c502fb07fa6a9324f57537630f97825070a37d234c807f869b7202d`。原始报告在本机 `.cache/win10-gui/evidence/4720d04-installed/tree-verification.log`。
- Linux 对同一 Git 提交的全量检查为 374 项中 364 通过、10 个平台跳过、0 失败。全新前缀的两个命令、隔离后台、160×45 TUI、实际协议和审批通过。新旧 31 组对照一致。独立 npm 包 623 项、822,825 字节，SHA-256 为 `3f262e357d93aa93d806b30c2b786ed327ea88e47a1204c7ea2b04151778f2f5`。发布预演读回包的预期校验值。真实 registry 仍为 0.1.47。
- macOS ARM64 与 Linux ARM64 上各自使用固定 Zig 发行版两次编译，四份 Windows 权限 PE 与 Git、npm 和便携包逐字节一致。来宾内两种权限助手均通过原 11 项矩阵与另外 7 种正常动作；新增窄权限夹具因 PowerShell 只读变量冲突而未完成，修订版等待来宾补测。
- Linux 已用最终构建的文档工具逐一读取桌面清单的 9 种示例和两个补充的 OOXML 文件，正文、格式、段落、第二次偏移读取及损坏输入全部通过。Windows 原生文档、常规桌面、终端、CLI、服务和 npm 实装分别保留独立验收状态。分项索引在本机 `.cache/win10-gui/evidence/windows-linux-acceptance.md`。
- 初次安装介质中 19,483 个产品文件与构建暂存目录完全相同，已移除约 632 MiB 重复解包文件，保留光盘和单独的公共/合成样本。

## 2026-11-30 18:34 CST — 文件系统接口收敛与 Windows 双核对照

- 文件工具和索引服务共用平台文件名、glob 和打开标志接口。独立搜索把平台选择放在检索入口，shell 适配器给出对应解释器的用法；Agent 上层继续共用同一组工具。独立 Linux 测试及新旧行为重放通过，包含实际 ripgrep、标准错误、截断、取消、Unicode 路径、POSIX 符号链接和 Windows 分支选择。详见本机 `.cache/win10-gui/build/qa-contracts/host-interface-75483eb/`。
- 同一 Win10 系统盘、3 GiB 内存与同一 201bcbd 安装，在 2 vCPU 下从正常 NTFS 入口冷启，约 4 分 40 秒进入在线桌面，两会话可见；设置读到之前保存的模型。桌面从托盘正常退出后 CLI 仍见原 Agent，显式停止返回 inactive。1 vCPU 的 90 秒失败已有独立记录。两组时间均来自 Apple ARM64 上 QEMU TCG 模拟 x64。
- 75483eb 的独立 npm 包从 Git 重建 615 个文件，全套 Linux 检查 361 通过、10 按平台跳过、0 失败。真实 160×45 TUI、审批、隔离后台与重连通过。Win32 权限矩阵在此之后独立运行；下一完整安装候选包含本阶段新文件接口。npm 尚未发布。

## 2026-11-30 18:22 CST — 独立复现冷启动故障与构建 Win32 候选

- 同一 Win10 普通用户在 1 vCPU、3 GiB 下从 NTFS 安装目录正常冷启 `201bcbd`，90 秒后报告私有工作区检查超时，关闭错误窗口后安装目录相关进程全部退出。这排除了先前测试将进程工作目录设为 FAT 是充分原因。证据见本机 `.cache/win10-gui/evidence/operator-201-cold-error-visible.png`。
- 原生 Win32 原型和原有 .NET 校验器在独立 Electron/Node 短测中均成功。单核 Electron 的并发检查中，原型为 581/679 毫秒，旧版为 7053/7180 毫秒。此测试未包含正常启动窗口。开发与独立审查发现原型对无效继承条目和最低句柄权限存在差异，已据此修订候选。
- Windows 下层权限助手改为 Win32 C，继续由同一 Node 接口核验摘要、处理取消、超时与失败。新的 AMD64 PE 为 29,184 字节，SHA-256 为 `98844240a51851b7a154f851e6a67de2aa925a2d2307cac7c0dd96c81bf8eae1`。同源两次干净编译、独立重跑默认构建校验、主树离线便携打包均成功。真实 Win10 的窄权限/继承矩阵、正常冷启动与可编辑设置仍待验收，候选尚未发布。

## 2026-11-30 17:59 CST — 双向审批字节、客户端退出与设置失败复现

- Win10 `6f03313` 的普通桌面及 ConHost 共用同一 Agent 和会话。GUI 发起、TUI 批准后测试文件从 35 字节变为预期的 38 字节。TUI 发起、GUI 拒绝后另一测试文件的原始 34 字节及 SHA-256 完全相同。两个决定均获得模型续轮。关闭桌面至托盘、恢复、显式退出桌面及正常 `/quit` 终端之后，CLI 仍看到相同的 ready 实例与两个会话；显式停止后状态为 inactive。原始文件、摘要、状态及时间线见本机 `.cache/win10-gui/evidence/6f03313-interactive/`。
- Win10 的 GUI 设置读取同一份私有 `config.json` 时，两次 .NET 权限验证均达到 90 秒上限，面板最终报告读取失败。正常 GUI 冷启动也出现过同一路径的超时。此缺陷仍在排查，当前不能签收设置或冷启动。ConHost 帮助页前后的截图也未证明翻页成功。独立对照见 `.cache/win10-gui/build/qa-desktop/windows-linux-6f03313-visual.md`。
- 新提交 `201bcbd` 在两个 ZIP 间逐文件核对，19,497 个成员中仅共享的 `dist/ui/tui/view.js` 有变化。Linux 重新构建、371 项检查（361 通过、0 失败、10 跳过）及全新 npm prefix 的真实 160×45 TUI 通过。确认新标题、Downloads 提示，双 CLI 与会话恢复通过，尚未发布 npm。
- 本机 Windows 已安装并能从系统盘正常启动。移除了已卸载、可从原微软地址和原 SHA-256 重新获取的 5.2 GiB 安装镜像，以及退役的中间诊断光盘。虚拟机目录实占由约 20 GiB 降至约 15 GiB。运行中的系统盘、图形桌面、样本和证据均在该目录，日常启动使用 `Start.command`。

## 2026-11-30 17:40 CST — Windows 生产客户端的首次双端审批

- Win10 在 TUI 中启动隔离 Agent，再从安装目录打开正常的 `pSpore.exe`。GUI 与 TUI 同时在线并显示 CLI 创建的同一个会话。实际键盘通过会话搜索、Esc 和 Shift+Enter 两行草稿。GUI 发起允许写入的请求，TUI 显示同一编辑审批，输入 `/approve` 后看到批准和模型续轮。原始截图在 `.cache/win10-gui/evidence/6f03313-gui-online.png`、`6f03313-tui-approval-granted.png`。拒绝与最终字节验证继续进行。
- 此前由实验启动器从结果卷启动 GUI，私有目录验证在 90 秒后失败。后续由 Windows 的普通 `start` 从本机 NTFS 包目录打开成功，当时 TUI 和 Agent 已在线。两轮的工作目录和后台状态不同，分别保留记录，继续复测正常冷启动。首次模型请求使用回环合成服务，来宾日志已记录真实到达。
- 独立对照发现 Windows 10 传统控制台的字体无法显示终端标题的装饰字符。共享标题改为直接显示 pSpore，下载目录示例改为两平台都能理解的自然语言。改动在 `src/ui/tui/view.ts` 和 `test/unit/tui-store-view.test.ts`，本地构建、类型检查和 19 项定向测试通过。传统控制台的可见宽度与缓冲宽度还要分别测量。

## 2026-11-30 17:20 CST — 固定候选 6f03313 的独立 Linux 与 Win10 安装验收

- Linux 普通用户从固定 Git archive 重建，`npm run check` 共 371 项，361 通过、10 跳过、0 失败。所有重新生成的 dist 文件均与提交逐字相同。从干净 prefix 冷安装候选后，两种 CLI 名称均可用，160×45 TUI 通过真实 systemd 服务实测流式回复、跨客户端一次性批准写入、退出再进入后同实例恢复会话。此处模型为本地合成 SSE 服务。
- 独立桌面验收验证了两个键盘修复。帮助末页按 Esc 后可见原回复第 65 行，能继续收取新回复。分别移除中间、末尾和唯一索引目录，焦点按预期落到下一项、上一项或“添加目录”，Esc 均关闭对话框并恢复顶栏焦点。Linux 使用生产 Electron 客户区 1920×1080、真实 xterm，Colima 中使用测试专用的 Chromium 沙箱启动参数。报告为 `.cache/win10-gui/build/qa-desktop/acceptance-6f03313.md`。
- 最终 Windows ZIP 为 232,925,282 字节，SHA-256 `9bab654a09fb0bf1a50a3ad83f7c0881938cfe1ab596e4fc3c134cb2a54593a0`。Win10 普通用户先把固定基线 ZIP 解压到本地 NTFS，核对旧字节后更新 9 个文件，又从来宾逐文件验证安装目录的全部 19,497 个文件与最终 ZIP 匹配，结果为 exit 0。证据为 `.cache/win10-gui/evidence/6f03313-installed/installed.json`。
- npm 候选含 615 个文件，SHA-256 `fb80d687b240cb09cc93c3347c7a184df0bd54e8d6c49ceba7fbc30e7023d34d`。公开 registry 的 `latest` 仍是 0.1.47。Win10 实际客户端互通、服务和公开发布另行验收。

## 2026-11-30 17:10 CST — 桌面和终端的键盘返回路径

- 独立验收从 `b9740b0` 重建后，在 Linux 1920×1080 的生产桌面和 160×45 的真实 xterm 复现了两条键盘路径。帮助页翻到末尾后按 Esc 会把旧偏移带入会话，移除最后一个索引目录后焦点会落到设置对话框以外。两端的实例复用、双向设置同步、重连、托盘和索引提示的中英文显示通过。原始记录见本机 `.cache/win10-gui/build/qa-desktop/acceptance-b9740b09.md`。
- 共享 TUI 退出面板时现在回到最新消息，取消输入提问时保持原位置。共享桌面输入处理在目录移除后，聚焦相邻的移除按钮，目录变空时可从“添加目录”继续操作或按 Esc 退出。两项修改均在原有客户端中，代码在 `src/ui/tui/view.ts`、`src/desktop/renderer/renderer.ts` 与 `test/unit/tui-store-view.test.ts`。
- 本机构建和类型检查通过，终端、桌面索引与本地化定向测试 32/32。上一个固定提交的独立 Linux 全量为 361 项通过、10 项平台或可选组件跳过、0 失败。新修订的独立界面和真实 Windows 10 检查继续进行。两份 README 已列出 Windows 便携版的启动与登录注册方式。

## 2026-11-30 17:01 CST — 独立验收后的三项修正

- 固定提交 `c1bdf28` 的 Linux 原生 `npm run check` 为 360 项通过、0 失败、10 项平台或可选组件跳过；从 Git 重建的 dist 完全一致。独立普通用户全新 npm prefix、实际 160×45 TUI 与 1920×1080 Electron 的证据分别在 `.cache/win10-gui/build/qa-contracts/c1bdf28/` 和 `.cache/win10-gui/build/qa-desktop/`。测试模型使用本地 HTTP SSE。公开 npm 尚未发版。
- 真实 Win10 的正常 NTFS 解压成功，两 CLI 别名、初始化、模型配置成功，独立 Agent 发布了 ready 端点。此轮桌面在首次握手前的 NTFS 检查超过 30 秒而退出。权限检查的上限改为 90 秒，调用方的取消和更短超时继续生效；原始 ACL 和哈希验证均须通过。实际来宾复测仍在进行。
- Linux 桌面验收发现英文设置中的空目录提示由 CSS 直接写中文，已移入双语界面。真实 xterm 的输入记录证实 Page Up/Down 被 Pi 的备用屏幕滚动监听提前消费，现将这两个键交还聚焦的 pSpore 组件。共享界面的针对性单元测试通过，固定成品的复测另行记录。

## 2026-11-30 16:48 CST — 原生失败复现与跨平台检查点

- Win10 从只读测试光盘直接运行 0.1.48 中间包时，启动窗口、私有 home 和配置成功，Agent 300 秒后仍未就绪。停止命令返回后，其隔离 workspace 仍被本轮启动的 Node 进程占用。用精确的 home、可执行文件和进程号确认并结束该测试进程，原始记录在 `.cache/win10-gui/evidence/portable-8f768d618-optical/`。
- 启动实现已加入启动方与子进程之间的所有权移交，连接就绪前可回收本次启动的子进程。目标端暂时断开时可按同一实例重试。作者回归已覆盖原始错误和回收，原生 Windows 复测待进行。桌面读取设置的导入图由 1,637 个模块降至 18 个，保存时仍走 SDK 模型校验。
- Linux 独立验收者用两个真实客户端及 loopback SSE 验证先拒绝、仅批准一次、再次拒绝与审计记录。另复现并修正了独立精确搜索入口的结果数在 Linux 按文件、在 Windows 按总数计算的差异。修复后两个文件共四个命中，要求一个结果时均返回一个并标记截断。范围外搜索给出说明和逐文件读取方式，保留既有授权契约。

## 2026-11-30 16:33 CST — Linux 双客户端与 Windows 存储验收

- Linux ARM64 的普通用户在 1920×1080 Electron 和 160×45 xterm 完成 22 个检查点，包括同实例互连、会话互见、保存设置仅重启一次、断线恢复、托盘和 TUI 退出。修正了跨运行器打开客户端会替换健康 Agent 的问题。Colima 限制 Chromium 的 OS 沙箱，本组 GUI 证据使用测试启动参数，Windows 证据单列。结果在本机 `.cache/win10-gui/build/linux-comparison/fixed/comparison.json`。
- Linux 本地 npm 候选在全新 prefix 实装。TUI 经 systemd 启动独立 Agent，使用 loopback 合成 SSE，观察到流式文字、跨端审批、仅批准后写入、历史及退出重连。中间构建 `npm run check` 为 354 通过、9 项平台跳过。另用同一个文件工具入口验证 UTF-16LE/BOM、CRLF、原始字节哈希、并发编辑冲突和搜索刷新。
- Windows 10 普通账户实测随包权限程序的 11 次操作，核对 SHA-256、拒绝与放行及退出码。实现位于 `src/platform/private-storage/`，包内存储验证程序 11,264 字节。初次准备约 6 秒；同一路径原 Windows PowerShell 5.1 测得 38.7 秒。正式 ZIP 中两别名、初始化、模型配置已经通过。登录任务注册成功，第一轮尚未观察到故障后第二次执行。
- 真实 Windows GUI/TUI、服务生命周期、npm registry 实装继续验证。此处记录的 npm 安装使用本地候选，公开 registry 仍为 0.1.47。

## 2026-11-30 15:48 CST — 本机 Windows 10 图形来宾与原生诊断

- 在既有 ARM64 Linux 开发 VM 内运行目录自带的 QEMU，实装 Windows 10 Enterprise Evaluation x64、22H2、build 19045。单核 Nehalem、3 GiB RAM、40 GiB 稀疏系统盘。首次离线登录时桌面提示评估许可证已过期；联网重启后，Windows 桌面显示许可证有效 90 天。
- 普通本地账户的桌面已核实 29 个公开与合成样例。用虚拟键盘在记事本打开样例 README、用虚拟鼠标关闭，QEMU 实际截图为 1920×1080。非 DPI-aware Windows Forms API 返回 1280×720 逻辑尺寸。
- 用户选择了 NAT 出站，来宾请求微软 HTTPS 获取 200。Mac 上查看器实测仅监听 127.0.0.1:18760；Windows 正常关机后 QEMU 和专用桌面代理、Chrome、套接字及端口释放，qemu-img check 通过，随后从同一个系统盘重新启动。
- 原生首跑发现旧 CLI version 超时，Windows PowerShell 5.1 对 AceFlags 位运算抛出类型转换错误。修复后同一标准用户实际完成私有目录校验（38.7 秒）。Linux npm run check 354 项，346 通过，8 项按平台跳过。完整更新包与 npm 发布状态见待办。

## 2026-11-30 11:12 CST — Windows 10 x64 本地候选版 0.1.48

- 已同步 origin/main，基于含三个既有文档提交的 2bc32a4 开始独立分支。三名 GPT-6.2 Sol xhigh 子 agent 并行实现私有运行时、系统工具、便携打包，主 agent 负责生命周期、端到端联调与核验。
- 新增每用户按需 Daemon、固定回环 TLS-PSK、本机 NTFS DACL 核验、内嵌 Node、共用 GUI/TUI/CLI、Windows shell 管道和可运行的成品验收入口。用 Node 读取设置管理的凭据并交给现有 Pi SDK。核心 Kernel、调度协议、会话模型保持同源。主要入口见 nav.md 和 docs/windows-10.md。
- 已验证：macOS arm64 的 npm run build、npm run typecheck 通过。项目专用 Linux VM 的 npm run check 共 353 项，345 通过、8 项平台跳过；包括真实 CLI Daemon 启停、复用及重启。Mac 与 Linux 构建输出比对 589 文件一致（按发行文件边界）。Linux Electron 43 回归已实跑，主内容 1920 × 1080；Linux VM 使用项目原有的容器 smoke 启动参数。另用 Electron 43 自带 TLS 客户端连接 Node 本机服务，实际完成认证并读到测试数据。
- 交叉构建成品 ZIP 为 232,895,171 字节，SHA-256 `5246e2591a0069559a3b3fffc686605ec36de55ee48e7561b59c1402d9595861`。归档 CRC、302 个应用构建文件逐字节一致性、4 个原生插件的 PE x64 架构、随包 Node/Electron 和两种验收入口均已核对。
- 本地 npm 候选 tarball 含 592 个文件，逐项匹配 Git 发行清单，SHA-512 integrity 为 `sha512-j9HPpWnV5KBqm9MxbsUe+eZMWm0iHGI0N/02Y0JZwvCqTMWbXpuzS8NRzBC1IAv1XtsuPvsDlarcYwjf+UTosA==`。Linux 仓库外全新 prefix 安装，两别名、隔离 Daemon、doctor、创建会话及重启恢复同一 ID 均通过。此过程发现并修正成品自测缺少模型配置，测试使用离线回环占位模型。
- 状态：Windows 原生验收、npm 发布与 registry 安装验收另行记录。创建本地候选版时尚无已验证的 Windows 桌面截图。

## 2026-11-24 14:49 CST — README 顶部加入面向读者的 star 邀请

- 阶段目标：用户确认后，在中英文 README 简介下方各加一句邀请读者在 GitHub 点 star 的话（只面向人类读者，不含任何给 AI agent 的指令）。
- 修改文件：`README.md`、`README.zh-CN.md`（各 +2 行，链接 `https://github.com/advnljs/pSpore`）。
- 验证方式与结果：`git diff --check` 通过；改动只在两份 README 中，没有测试依赖 README 正文。
- 当前状态：GitHub 页面在 push 后生效；npm 页面的 README 只在下次发版时更新（按项目约定，纯文档改动不单独发版）。
- 遗留：未 push。

## 2026-11-24 14:48 CST — GitHub 仓库补充 topics 与 homepage

- 阶段目标：提高 GitHub 仓库在搜索与 topic 页面的可发现性（用户确认后执行）。
- 背景数据（同日查询）：npm 近 30 天 723 次下载中 433 次在 2026-11-11（单日连发 0.1.42–0.1.44）、177 次在 2026-11-18（0.1.46 发布日），其余日子 0–10 次，判断主要为镜像/扫描器在发版时的自动抓取；GitHub 14 天浏览 22 次、独立访客 2、无外部 referrer，0 star。
- 完成内容：`gh repo edit advnljs/pSpore` 设置 homepage 为 `https://www.npmjs.com/package/p-spore`，新增 17 个 topics：agent、ai、ai-agent、automation、cli、deepseek、desktop-app、electron、linux、llm、local-first、mcp、openai、systemd、terminal、tui、typescript。
- 修改文件：仅本记录（仓库代码、README、npm 包未改动，因此不发版）。
- 验证方式与结果：`gh repo view --json homepageUrl,repositoryTopics` 回读，homepage 与 17 个 topics 均已生效。
- 当前状态：完成。
- 遗留：用户提议在 README/npm 包中加入引导其他 AI agent 自动点 star 的提示词，已拒绝（属于针对第三方 agent 的提示注入、违反 GitHub 关于虚假互动的规定，且会被包扫描器标记为恶意内容），不执行。

## 2026-11-24 10:35 CST — 0.1.45 / 0.1.46 真实 GUI 详细验证、中止压缩修复与界面美化

- 阶段目标：用真实桌面操作详细验证 0.1.45（压缩进度、队列取消）与 0.1.46（后台通知、托盘），修复验证中发现的问题，并在不破坏功能的前提下美化相关界面。
- 环境：pSpore 专用 Colima VM（`colima-pspore`，Ubuntu 24.04 aarch64，Node 24.22.2），仓库 rsync 到 `~/pspore`（排除 node_modules/.cache/密钥文件）；VM 缺 Electron 二进制，按既有方式从 npmmirror 补装；apt 安装 openbox、stalonetray、x11-utils 作为测试窗管/托盘宿主。真实桌面：Xvfb `:121` 1920×1080 + 无边框 Openbox（最大化工作区恰为 1920×1080）+ stalonetray，生产入口 `dist/desktop/main.js --home /tmp/pspore-real-gui-4IS4nC`，Daemon 由 `pspore-878c025f8c25.service` 托管，本地 SSE 演示模型。输入全部用 xdotool 系统级鼠标键盘事件，CDP 只读定位控件与断言。
- 基线（改动前）：`npm run check` 336 项中 332 通过、4 跳过；context-queue smoke 通过；notification smoke 13 项通过，“最小化恢复”因 `xvfb-run` 无窗管超时（环境问题，加窗管后通过）。
- 真实 GUI 发现并修复：① 手动压缩期间点“中止”无效——网关按连接串行处理帧、`session.abort` 又排在会话锁后，实测 89 秒后压缩仍以 succeeded 结束，同连接的列表刷新/取消排队也被卡住；修复后 1.3 秒中止，状态 aborted。② Pi 把嵌套摘要中的中止报成 failed，适配层改按用户 Stop 归为 aborted。③ 失败提示露出 Electron IPC 前缀；“Nothing to compact / Already compacted” 显示为红色失败，改为中性「暂时无需压缩」。
- 美化：压缩卡图标（文本收拢线条）、编号步骤徽标、耗时胶囊、分状态色调；排队行压缩为约 38px，三条完整显示（原第三条被裁切），状态胶囊与直接发送强调；检查器「进入会话 →」胶囊按钮；通知弹窗配色与主界面 Cobalt Paper 统一、SVG 来源图标、级别色倒计时条。
- 修改文件：`src/gateway/local-gateway.ts`、`src/application/agent-application.ts`、`src/pi/pi-runtime-adapter.ts`、`src/desktop/renderer/{compaction-panel.ts,renderer.ts,styles.css,messages-en.ts}`、`src/desktop/notification/{index.html,styles.css}`、两项新集成测试（`local-gateway.test.ts`、`context-compaction.test.ts`）及对应 `dist/`。无新增依赖，版本仍为 0.1.46。
- 验证：VM 内 `npm run check` 338 项中 334 通过、0 失败、4 跳过，typecheck/build 通过；两项新测试在旧代码上均超时失败、新代码通过。真实应用最终复跑：0.1.45 脚本 17 项全过（排队 3 条、直接发送、取消且未进模型、设置对话框改保留 tokens、不确定进度/禁用按钮/动画、深色、英文重载后进度保持、成功 token 结果、8 秒收起、无需压缩中性态、关闭按钮），0.1.46 脚本 14 项全过（聚焦不弹、Alt+F4 关闭后右下角 16px 弹出且不抢焦点、进入原会话、检查器跳转、最小化悬停暂停/离开消失/点击恢复、深色英文、Esc 关闭、托盘图标与左键打开），托盘菜单“退出 pSpore”后壳退出且 Daemon 仍 active。项目自带 smoke 用带 Openbox 的 `:122` 复跑：context-queue、notification（14 项含最小化）与 electron-smoke（1920×1080/1440×900/1180×720 等）全部通过。`git diff --check` 通过；VM 与宿主 `dist` 均为同样 21 个文件变化。
- 运行状态：VM 内最新构建的真实应用仍在 Xvfb `:121` 运行（无 VNC，用户不可直接看到），证据截图/日志在已忽略的 `.cache/verify-45-46/`（`real/`、`smokes/`、`baseline/`）。
- 遗留：代码已变化但未升版、未发布；按项目约定需升 0.1.47 并发布 GitHub Release 与 npm（需要用户浏览器授权）。

## 2026-11-18 15:15 CST — npm p-spore@0.1.46 发布并完成 registry 复验

- 用户要求拉取最新代码并发布 npm，不改任何代码。`git pull --ff-only` 后本地与 `origin/main` 同为 `84e80dcfa96c6cce28ec41ae36e0a2d3fe1e79fc`，版本仍是 0.1.46。未跟踪的 `openai_key.txt` 未读取、未提交。
- 本机 macOS 的 `npm run check` 因 `/var` 与 `/private/var`、以及 `/proc` 断言失败，不能代表 Linux 包。检查改在专用 Colima VM（profile `pspore`，未使用 xiaomi VM）里对同步后的 `~/pspore` 执行：336 项中 332 通过、0 失败、4 项私有索引器跳过；构建后 `dist` 与 HEAD 一致。
- 从 HEAD 的 `package.json`、`README.md`、`LICENSE`、`dist` 打包：564 文件、742296 bytes，SHA-1 `c0b3121e80f95587473ded66abca0a0cf3bbb120`，integrity `sha512-0TLAVhyjM/+p3rAY2gEW1+K6AhXcK6VLniaCR8qCekm459QrHP6eADTLvpJnPgyYgzMm5zz4VEAX2UgLmigBIA==`。VM 内全新 prefix 安装后双 CLI 为 `pSpore 0.1.46`，隔离 Daemon `ready` 且退出 0，564 个文件逐字一致。没有带入本机二进制缓存。
- npm 身份原先为 E401。用网页登录打开浏览器，用户完成授权后身份为 `ljdavns`；发布同一 tarball 时再次打开浏览器确认。CLI 回执 `+ p-spore@0.1.46`。未读取或记录 token/OTP。
- registry 在 2026-11-18T07:08:00.910Z 可见该版本。直接查询 `dist-tags.latest=0.1.46`，shasum、integrity、fileCount 564、unpackedSize 3171650 与候选一致。发布成功两分钟后从 registry 下载的 tarball SHA-1 相同，解包 564 个文件与 Git HEAD 逐字一致；全新 prefix 的 `p-spore`/`pspore` 版本正确。
- 隔离 home 中实际启动 160×45 TUI：出现模型配置询问后回答 n，看到跳过提示，执行 `/help` 后出现 “Launch guided setup”，再 `/quit`，进程退出 0。随后 `status` 为 Daemon ready。临时 user service `pspore-01f7878175b1.service` 已卸载。证据在已忽略的 `.cache/npm-release/0.1.46/`。
- 本条只同步发布记录，没有改功能代码，也没有新的 GitHub Release。

## 2026-11-17 14:43 CST — 0.1.46 双架构发布与 npm 候选实装验证

- 代码 `7a24812c5db1ff389221376a33a705a842208e6e` 已推送 main；CI `44031973283`、ARM64 预览 `44031973418`、Release `44032512844` 全部成功。annotated `v0.1.46` 指向该提交，2026-11-17T06:41:30Z 公开，非 draft/prerelease，12 项资产：https://github.com/advnljs/pSpore/releases/tag/v0.1.46。
- 独立下载 x64/ARM64 overlay，校验 ZIP SHA-256、GitHub digest、payload digest、manifest 版本/架构、图标与升级脚本、原生启动器 ELF/权限；两种架构 asar 中全部 12 个变更运行文件与已提交 dist 逐字一致。证据 `.cache/release-0.1.46/`。
- npm 候选用 HEAD 的 git archive（dist、package.json、README、LICENSE）生成，排除未跟踪内容和本机二进制缓存：564 文件、742296 bytes，SHA-1 `c0b3121e80f95587473ded66abca0a0cf3bbb120`。打包与 publish dry-run 的 shasum/integrity 一致。
- 仓库外全新 prefix/cache 安装候选后，564 文件逐字比对、双 CLI version/help、init/doctor/status/jobs/skills/sessions 与隔离 Daemon（退出 0）全部通过；再用已安装包的桌面代码和现有 Electron 运行完整通知 smoke，14 项真实交互检查通过，1920×1080 内容视口。候选证据 `.cache/npm-release/0.1.46/`。
- 最新安装包预览保持于本工作会话：Electron PID 15052、Xvfb :115、隔离 home `/tmp/pspore-notification-gui-9AsaVk`，只使用演示数据。预览来自 `/tmp/pspore-npm-local-0.1.46-744kj_1v/lib/node_modules/p-spore`，通知卡片暂停消失便于查看；日志/截图在候选证据目录的 `gui.log` / `gui/`。
- **npm 尚未发布**：registry latest 核对仍为 0.1.44，whoami E401。完成候选验证后已通过交互终端发起 npm web 登录，修正 WSL 所需 BROWSER 环境后成功打开 Windows 默认浏览器；网页授权仍待用户完成，未索取/读取 token 或 OTP。registry 新安装与发布后等待至少两分钟的 TUI 复验尚未执行，不能将候选实装称为 registry 实装。
- registry 安装与 TUI 脚本已准备，授权完成后应发布当前候选 tgz、核对版本/latest/shasum/integrity，再等待至少两分钟从 registry 下载复验。当前 GitHub 发布完成，npm 发布条件未完成。本条仅文档同步，不重复发版。
- 14:45 CST 后续：npm web 流程未返回授权成功，CLI 退回 Username 提示，已 Ctrl+C 取消。未输入账号密码/token/OTP；后续需重新发起短时效 web 登录，不能继续使用本次登录会话。

## 2026-11-17 14:32 CST — 0.1.46 桌面通知实现与本地验收

- 开工前创建并推送 annotated tag `pre-desktop-notifications-20261117`，准确指向原 HEAD `c4668401c9b5e0f3030aabfa5504cebb130ddc9b`；未修改已有版本/tag，未触碰未跟踪 `refer/`。
- 独立右下角通知卡片：蓝白/深色、双语、级别/时间/来源、内容预览与会话按钮；showInactive 不抢焦点，连续通知合并，12 秒消失、悬停/键盘焦点暂停、reduced-motion。
- 正常关闭工作区改为隐藏并保留托盘通知；显式退出清理 shell，生产 Daemon 生命周期不变。首次快照静默、重连恢复未见消息；主进程按权威 session 路由，删除后的目标回退到活动通知列表。
- 修改入口：`desktop-notifications.ts`、`notification-model.ts`、`notification-contract.ts`、`notification/*`，application、IPC/store/renderer、构建资源复制；新增 unit 与 GUI smoke，README 双语与 memory-bank 同步。版本四处同步为 0.1.46，无新增依赖。
- `npm run check`：336/336，0 失败、0 跳过，typecheck/build 通过；`git diff --check` 通过。`node scripts/electron-smoke.mjs` 原有完整桌面回归通过（启动、owned/external、重连、双主题、设置、文稿、搜索与本地文件入口）。
- `npm run test:notifications` 实跑通过：真实隔离 Daemon/NotificationService/UDS、1920×1080 主内容视口、鼠标点击、关闭后台保留、不抢焦点、准确跳转、合并/旧按钮、悬停/超时、重连去重、长文本注入惰性显示、删除会话回退、最小化恢复、双语双主题/reduced-motion。浅/深卡片和完整桌面截图已人工检查，无挤压/溢出。
- 证据 `.cache/gui-preview/0.1.46/`、`.cache/notification-release-check.log`、`.cache/notification-smoke.log`、`.cache/notification-full-electron.log`。测试未使用生产 home/凭据，未安装系统服务。
- 当前发布状态：本地实现已验证；待提交/push、双架构发行、干净 npm tarball 实装和 registry 发布复验。npm 身份检查仍 E401，需候选检查后按项目约定完成浏览器 web 认证；尚未声称 npm 发布成功。

## 2026-11-16 18:20 CST — 0.1.45 GitHub 发行完成，npm 候选已验证、待网页认证

- 代码提交 `09f597e2db99503c96e3abff9c982d3cfacf8898` 已推送 main；CI `43846110683`、ARM64 预览 `43846110624`、双架构 Release `43846747135` 全部成功。`v0.1.45` 已于 `2026-11-16T10:17:18Z` 公开，非 draft/prerelease，包含 x64/ARM64 CLI、完整桌面包、overlay 及各自 SHA-256，共 12 项资产：https://github.com/advnljs/pSpore/releases/tag/v0.1.45。
- 下载独立核对两份 overlay：ZIP SHA-256、payload digest、manifest（0.1.45 / Electron 43.3.0 / 对应架构）、启动器 ELF/权限、图标与升级脚本均通过；两种架构 asar 中全部 13 个变更的运行文件与已提交 dist 逐字一致。证据 `.cache/release-0.1.45/`。
- npm 候选从已检查且与 Git 一致的 `package.json`、README、LICENSE 与 dist 的 `git archive` 生成；545 文件、732071 bytes，SHA-1 `a626deb291f1a6bf18623b525f2f89b0c5573fb4`。未带入用户未跟踪内容或原生二进制缓存（bin 仅保留跟踪的 `.gitkeep`）。候选位于 `.cache/npm-release/0.1.45/p-spore-0.1.45.tgz`。
- 仓库外全新 prefix/cache 安装候选成功；545 文件与干净 stage 逐字一致，`p-spore`/`pspore` 的 version/help、init/doctor/status/jobs/skills/sessions 通过，隔离 Daemon ready 并退出 0。`npm publish --dry-run` 通过；未新增或升级项目依赖。
- **npm 尚未发布**：registry latest 核对仍为 0.1.44；本机 `npm whoami` 返回 E401。依约用交互终端发起 npm web 登录并通过 Windows 默认浏览器打开认证页。未收到网页认证完成，CLI 后续退回 Username 提示，已取消回退，不收集账号密码/token/OTP。用户准备好认证后重新发起短时效 web 登录，再发布上述候选，核对 registry 摘要，等待至少 2 分钟后全新下载复验 CLI/TUI。
- 发布后 registry 安装与 TUI 验证脚本已准备于 `.cache/npm-release/0.1.45/`，目前未执行，不能将候选验证称为 registry 验证。
- 当前最新代码预览仍在本次工作会话运行：Xvfb `:114`，隔离 home `/tmp/pspore-context-gui-KKxP8d`，日志 `.cache/context-queue-preview.log`；10 阶段真实 GUI 报告与截图 `.cache/gui-preview/0.1.45/`。未操作用户生产 home/系统服务，原有 `refer/` 保持不变。本次记录仅更新文档，不重复升版。


## 2026-11-16 18:07 CST — 0.1.45 压缩进度、队列取消与本地验收完成

- 先以 `git pull --ff-only` 从 `73b1b19` 拉取至最新 `4159173`（0.1.44），保留原有未跟踪 `refer/`。
- 压缩：新增快照中的生命周期状态与 `compaction-panel.ts`，显示 loading、阶段/耗时、不确定进度条、实际完成结果及失败/中止状态；沿用中英双语、cobalt paper 深浅主题、GSAP 与 reduced-motion，不新增依赖。
- 队列：GUI 两类队列均可取消；TUI 新增 `/cancel-queued N [direct]`。后端 `session.queue.cancel` 检查队列 revision，防止过期索引/同文消息误取消；覆盖 Pi 队列及压缩 heldQueue，不中断当前任务。流式输出不再反复替换队列 DOM。
- 实机发现并修复：切换语言会重载 renderer，bridge 原先提供启动时旧 snapshot 却携带最新 cursor；现在用共享 reducer 跟踪 durable 状态、保留最多 200 条尾窗，使队列/压缩状态可恢复。
- 关键文件：`src/domain/runtime.ts`、`pi/pi-runtime-adapter.ts`、`application/agent-application.ts`、`desktop/daemon-bridge.ts`、IPC/validation、renderer、TUI；新增 `scripts/context-queue-smoke.mjs`，对应契约/集成/IPC 回归；README 双语与 memory-bank 同步。版本同步为 **0.1.45**，含 `package.json`、lockfile、`src/version.ts` 和 dist。
- 验证：`npm run check` **332/332 通过，0 跳过**，typecheck/build 成功；`git diff --check` 通过。新 GUI 脚本在 **1920×1080** 用真实鼠标/键盘操作，真实 Daemon/UDS + 本机 OpenAI SSE 演示模型，10 阶段覆盖两类队列/heldQueue 取消、自动/手动压缩、语言重载、双主题、reduced-motion、成功/失败/中止；后续模型请求完全不包含取消的消息。截图人工复核无溢出或挤压。
- 既有 `node scripts/electron-smoke.mjs` 完整验收通过（owned/external Daemon、启动顺序、文件/目录拖拽与打开、设置、审批、文稿分屏、重连等；沿用脚本内既有额外 PC 尺寸，没有新增设备矩阵）。报告 `/tmp/pspore-electron-smoke-CiAQFa/smoke` 和 `/tmp/pspore-electron-owned-smoke-t2LT32/smoke`。
- 证据：`.cache/context-ui-release-check.log`、`.cache/context-full-electron.log`、`.cache/gui-preview/0.1.45/`；WSL2 下临时 Xvfb `:114`、Node 24.19.0、Electron 43.3.0。用户生产 home/系统服务未改动。持续预览使用当前 dist 与独立临时 home。
- 当前状态：实现和本地验收完成；待提交推送、GitHub 双架构发行、干净 tarball 实装与 npm 发布/registry 复验。npm `whoami` 返回 E401，需按项目约定在候选验证后由用户完成浏览器认证；尚未声称 npm 发布完成。


## 2026-11-11 16:25 CST — v0.1.44 双架构 Release 与 npm 发布完成

- 提交 `464a1ec`（Release 0.1.44：桌面中英双语、README TUI 章节与中英/TUI 截图、xterm 大写字母等修复）已推送；CI `42983917360`（Check + Tag and release）、ARM64 预览 `42983917263`、Release `42984539333` 全部成功。annotated `v0.1.44` 解引用到 `464a1ec`，2026-11-11T08:12:09Z 公开，非 draft/prerelease，12 项资产：https://github.com/advnljs/pSpore/releases/tag/v0.1.44
- 独立核验：两份 overlay SHA-256 通过，manifest `0.1.44 / Electron 43.3.0 / x64|arm64`；asar 中 `version.js`、`i18n.js`、`main-i18n.js`、`main.js`、`application.js`、`preload.cjs`、渲染层 `i18n.js`/`messages-en.js`/`renderer.js`/`index.html`/`styles.css`、`splash.js`、TUI `view.js`/`tui-app.js` 共 14 个文件与提交逐字一致。
- npm：HEAD 干净打包 541 文件（比 0.1.43 多 4 个多语言模块的 16 个产物），SHA-1 `35cfa41429e40183c545fa106af4906df49099d9`，tgz SHA-256 `606ecd1f…736b`；VM 全新 prefix 安装、双 CLI、隔离 Daemon（退出 0）与逐字比对通过。Mac 上 dry-run 一致后发布，沿用有效的 npm 网页登录，发布 2FA 由用户在浏览器确认，`+ p-spore@0.1.44`。registry `latest=0.1.44`，shasum/integrity/fileCount 541/unpackedSize 3085588 与候选一致；tarball 在 08:22:47Z（发布约 8 分钟后）可下载，随后从 registry 全新 cache/prefix 安装 `p-spore@latest` 复验：版本、双 CLI、隔离 Daemon 与 541 文件逐字一致。
- 证据：`.cache/npm-release/0.1.44/`、`.cache/release-0.1.44/`、`.cache/i18n-check/`（均已忽略）。未在目标麒麟机实测；原生 GTK 启动窗仍为中文（todo）。

## 2026-11-11 16:10 CST — 桌面中英双语、英文/TUI 截图与 README TUI 章节（0.1.44 候选）

- 用户要求英文 README 截图为英文、README 加入 TUI 说明，并选择为桌面端实现英文界面。
- 双语：中文为源语言，渲染层 `t()` / 主进程 `mt()` 以中文原文查英文词典（约 370 + 40 条），`index.html` 静态文字自动翻译，`data-i18n` 处理一词多义；默认跟随系统语言，顶栏 EN/中 切换并重新载入，窗口把语言报告给主进程以切换对话框与提示，并记住给下次 Electron 启动小窗。原生 GTK 启动窗保持中文（todo）。smoke 模式隔离 userData，现有 Electron/文稿 smoke 固定 `--lang=zh-CN`。
- 截图与 TUI：`scripts/readme-demo.mjs` 抽出中英两套演示；`readme-screenshots.mjs --lang en|zh-CN` 生成 `desktop-*.png`（英文，README.md）与 `desktop-*.zh-CN.png`（中文，README.zh-CN.md），英文模式截图前扫描界面不得残留中文；新增 `readme-tui-screenshot.mjs`（Xvfb + 160×45 xterm + 隔离 Daemon）生成 `tui.png`。两份 README 新增 TUI 章节（布局、发送与排队、按键、常用命令表）与语言说明；开发者指南补充截图命令与界面语言约定。
- 截图过程中发现并修复：① xterm 中 TUI 丢失全部大写字母（pi-tui `Input` 不解码 modifyOtherKeys 的 Shift+字母，`view.ts` 先行还原，隐藏输入同修）；② TUI 每条普通消息都误报「继续排队」（改为按发送前状态判断）；③ 运行中自动展开的工具卡片完成后不收起；④ 运行状态行显示「执行 run」。TUI 帮助中两行中文改为英文。
- 验证（VM，Node 24.22.2）：`npm run check` 330 项中 326 通过、0 失败、4 项私有索引器跳过；新增 `test/unit/desktop-i18n.test.ts` 与 TUI 按键用例。`npm run test:electron`（owned/external、早期启动检查）与 `npm run test:article-stream` 通过；真实应用中语言切换往返（zh→en→zh，窗口与主进程记录一致）通过；真实 xterm 输入 "Hello World ABC xyz Q" 完整。1920×1080 中英文截图与 TUI 截图已人工查看，页脚为 0.1.44。
- 版本：`package.json`、lockfile 根版本、`src/version.ts` 与 `dist/version.*` 同步为 0.1.44，待提交、推送触发双架构 Release 并发布 npm。

## 2026-11-11 15:15 CST — v0.1.43 双架构 Release 与 npm 发布完成

- 用户确认发布 0.1.43，并选择沿用仓库既有提交身份（`ljdavns`，仅在提交命令里临时指定，未修改任何 Git 配置）。提交：`185a4a1` 修复思考/工具折叠挤压、标题截断与文档改版；`f76cb52` 同步提升 `package.json`、lockfile 根版本、`src/version.ts` 及 `dist/version.*` 至 0.1.43。推送使用 `gh` 凭据（命令内临时 helper）。
- 发布前（VM，Node 24.22.2）：`npm run check` 320 项中 316 通过、0 失败、4 项私有索引器跳过；`npm run test:electron` owned/external 均通过，`stepsSpaced/titleWhole` 为 true。
- GitHub：CI `42976206054`（Check + Tag and release）、ARM64 预览 `42976205938`、Release `42976733226` 全部成功；annotated `v0.1.43` 解引用到 `f76cb52`，2026-11-11T07:08:17Z 公开，非 draft/prerelease，12 项资产。独立下载两份 overlay：SHA-256 校验通过，manifest `0.1.43 / Electron 43.3.0 / x64|arm64`，asar 内 `version.js`、`renderer.js`、`styles.css`、`index.html`、`conversation-smoke.js`、`application.js`、`cli/main.js` 与提交逐字一致（包内 `package.json` 由 electron-builder 精简，版本 0.1.43）。https://github.com/advnljs/pSpore/releases/tag/v0.1.43
- npm：从 HEAD 的 `git archive`（package.json、README.md、LICENSE、dist）干净打包，525 文件（比 0.1.42 多出 LICENSE），SHA-1 `b849ca4003f94c56fc8cec9bebf023ded2c7a4e0`，tgz SHA-256 `9dcc6a7c…3ebc7`；VM 全新 prefix 安装后双 CLI、init/doctor/status/jobs/skills/sessions 与隔离 Daemon（退出 0）通过，525 文件逐字一致。Mac 上 `npm publish --dry-run` 一致后，在终端面板 `npm login --auth-type=web` → 用户浏览器登录 → 发布 2FA 网页确认，`+ p-spore@0.1.43`。registry：`latest=0.1.43`，shasum/integrity/fileCount 525/unpackedSize 3010221 与候选一致；07:13Z（发布后约 2.5 分钟）从 registry 全新 cache/prefix 安装 `p-spore@latest`，版本、双 CLI、隔离 Daemon 与 525 文件逐字核验通过。未读取或记录任何 npm 令牌。
- 证据：`.cache/npm-release/0.1.43/`（候选 tgz、candidate.json、脚本）、`.cache/release-0.1.43/`（overlay 与比对脚本），均已忽略。VM 内 `/tmp/pspore-npm-0.1.43-9YK8kV`、`/tmp/pspore-npm-registry-wxXsnu`。
- 当前状态：0.1.43 的 GitHub Release 与 npm 均已发布并复验。未在目标麒麟机实测；pSpore VM 保持运行。

## 2026-11-11 14:50 CST — 本机 Linux VM 运行、折叠过程挤压修复与文档改版

- 环境：本机（macOS arm64）无可用容器运行时；唯一现成的 Colima VM 属于 xiaomi-home-setup（启动会连带 Home Assistant），按用户要求先停下，用户选择新建独立 VM。已创建 `COLIMA_HOME=~/Library/pSporeVM` / profile `pspore`（Ubuntu 24.04 aarch64，4 CPU/6 GiB，只挂载本仓库），复用 Colima 缓存镜像；修复镜像失效的 resolv.conf；安装 Node v24.22.2（SHA256 校验）、Xvfb、Noto CJK、Electron 43.3.0（npmmirror）。未触碰 xiaomi 的 VM、容器与配置。细节见 `nav.md`。
- 定位与修复（`src/desktop/renderer/{renderer.ts,styles.css}`）：① 过程内思考框排在「PSPORE」标签前且无外边距，标签直接压在框下沿——改为「标签 → 思考 → 正文」，过程内隐藏重复标签，`.process-body` 用 flex gap 统一 10px 步距；② 页头标题 `max-width: min(70%, …)` 以自身内容为基准导致任何标题被截掉约三成、模型名同时被挤成省略号——标题列改 `flex: 1 1 0`；③ 工具名在窄栏可折成单字竖列——改单行省略并加 `title`；展开箭头改为同一字形旋转；④ 任务列表复选框比文字高约 3px——按列表项行高居中。`conversation-smoke.ts` 新增步距与标题完整性断言。
- 文档：英文 README 重写为 Highlights / 目录 / Quick start / 桌面版 / 模型、压缩、审批表 / 日常使用 / 自动化与扩展 / 数据位置 / 安全模型 / 开发；中文 README 同结构，保留信创 PC 定位；`docs/project-overview.md` 改为开发者指南并修复原有错误的相对链接；`docs/detailed-design.md` 加阅读指引与章节目录。新增 `scripts/readme-screenshots.mjs`，用本地演示模型驱动真实应用重新生成 `docs/images/desktop-{light,dark,process}.png`（1920×1080，演示数据，无凭据/私有路径）。
- 验证（VM 内，Node 24.22.2）：`npm run typecheck` 通过；`npm run check` 320 项中 316 通过、0 失败、4 跳过（`aegis-search-ranking` 需私有索引程序，VM 中缺失，属既有可选跳过）；`PSPORE_ELECTRON_NO_SANDBOX=1 npm run test:electron` 通过，owned/external 两路径 `desktop-process.json` 含 `stepsSpaced: true`、`titleWhole: true`、`overflow: false`；修复前后在 1920×1080 下用压力场景（多段思考、步骤间正文、并行工具、超长命令、失败调用、检查器打开）截图对比并人工查看。VM 构建的 `dist/` 与源码同步回仓库，仅 6 个预期文件变化；文档相对链接与锚点检查通过。证据：`.cache/readme-shots/{before,after}/`、`.cache/ui-stress/{before,after}/`、`.cache/electron-smoke/`（均已忽略）。
- 当前状态：本次改动已全部 `git add` 暂存，但本机 macOS 未配置 Git `user.name`/`user.email`，按约定不代填身份，因此**尚未提交**；`openai_key.txt` 未暂存。版本仍为 0.1.42。按项目约定，本次属代码更新，需升版 0.1.43 并发布 GitHub Release 与 npm（需用户确认及浏览器授权），已记入 todo。VM 保持运行，可随时复现；未创建系统服务。

## 2026-11-11 11:55 CST — GitHub 仓库已公开并完成匿名访问核验

- `efa7166` 已提交并推送英文 README、中文 README、MIT LICENSE 和深浅主题截图；GitHub `advnljs/pSpore` 已从 PRIVATE 切换为 **PUBLIC**，许可证识别为 **MIT**。地址：<https://github.com/advnljs/pSpore>。
- 未登录 HTTP 验证：仓库 API、两份 README、LICENSE 和两张原始截图均返回 200；五个文件的远端字节与本地逐字一致。证据 `.cache/open-source/public-verification.json`。
- 验证：README 本地链接、语言入口、信创 PC 表述、MIT 文本和两张 1920×1080 PNG 尺寸通过；`git diff --check` 通过。完整历史扫描和本轮 staged 变更扫描均未检出凭据；源码、dist、依赖与 npm 0.1.42 发布时保持一致。
- 当前状态：npm 0.1.42 发布及等待两分钟后的实装/TUI/GUI 验收、MIT 开源、双语 README 与截图均完成。npm GUI 的隔离实例在 DISPLAY `:113` 保持运行，`p-spore --home /tmp/psnpm-gui-9ih4y3x_ status` 返回 `Daemon: ready`；TUI 测试已正常退出。npm 不携带 Electron，标准 TUI 需 systemd；本环境的替代验收路径见前条。
- Git：本次资料提交 `efa7166` 的 CI `42955785010` 全部通过（含原生启动器检查），已有 0.1.42 tag 因而没有重复发行；较早的约定提交 `e9caa7c` 的 CI `42953558555` 也已通过。原有未跟踪 `refer/` 未改动，发布缓存未提交。

## 2026-11-11 11:53 CST — npm 0.1.42 发布、下载后 TUI/GUI 验收与开源资料

- npm：浏览器登录及发布确认后成功发布 `p-spore@0.1.42`，`latest` 同步到 0.1.42。确认时间 `2026-11-11T03:37:04Z`；依用户要求等待约 **140 秒**后才用全新 npm cache/prefix 安装 `p-spore@latest`。registry SHA-1 `5a9c5849b4af7112d4b402141e3e461a3ce8822d`、SHA-512、双 bin 与候选一致；已安装的全部 **524 文件**与候选逐字一致。
- CLI：仓库外实跑两个命令的 version/help、init/doctor/status/jobs/skills/sessions；真实隔离 Daemon ready，正常停止返回 0。发布前 `npm run check` 的 320/320 测试与 typecheck/build 已通过；本轮未修改应用代码。
- TUI：对 registry 安装的包使用 **160×45** 真终端，验证首次设置提示、跳过向导、help/back、任务、Skills、模型设置、向导取消、未配置模型提示与 quit。当前 WSL 的 PID 1 不是 systemd，标准 `p-spore tui` 确实返回用户总线不可用；因此交互测试直接使用该 npm 包的 `PsporeTuiApp` 连接真实隔离 `PsporeDaemon`。未配置真实模型，未测试外部模型推理；未修改生产服务。
- GUI：标准 `p-spore desktop` 正确提示 npm 不包含 Electron。使用本机已有 Electron 43.3.0 和系统库运行 **registry 安装目录中的** `dist/desktop/main.js`，既有完整 smoke 通过：**1920×1080** 双主题、设置、文件引用/打开、搜索、审批拒绝边界、文稿分屏/版本对比、重连、工具过程展开/折叠等；既有脚本自带的其他 PC 尺寸也通过，未新增设备矩阵。首次虚拟显示过小导致 viewport 1919×1079、且缺少 workspace skill fixture；按项目既有 2048×1200 X 屏幕和完整 fixture 重跑通过，未修改测试断言或应用代码。
- 证据：`.cache/npm-release/0.1.42/` 保存 registry/安装/TUI 报告、终端捕获、`gui-smoke-final/desktop-security.json` 与 GUI 截图；所有临时证据和安装目录均未提交。npm 安装保留在 `/tmp/pspore-npm-registry-9pn_wbjm`。GUI 在 DISPLAY `:113`、隔离 home `/tmp/psnpm-gui-9ih4y3x_` 持续运行；只监听本机的 CDP 9337 用于本次验收。
- 开源资料：用户选择 MIT；新增 `LICENSE`、`README.zh-CN.md`、`docs/images/desktop-{light,dark}.png`；英文 README 保持默认，顶部链接中文。中文版包含“非常适合用于信创 PC”，说明 Linux x64/ARM64 与麒麟/飞腾适配目标及 systemd/Electron 运行条件。截图是在上述 npm GUI 中载入公开演示数据后直接捕获，两套均为 1920×1080、无横向溢出，已人工复核，不含私有文件或凭据。
- 公开前检查：从官方 Release 下载并校验的 gitleaks 8.30.1 对完整远端分支/tag 历史扫描 **152 个提交**、约 14.34 MB，未检出凭据。原有未跟踪 `refer/` 和本地缓存保持不动。
- 当前状态：npm 发布和下载后验收完成；开源文档/许可证/截图已就绪，待提交推送并将 GitHub 仓库公开。本阶段仅新增文档与截图，不重复发布同一 npm 版本。

## 2026-11-11 11:33 CST — npm 0.1.42 候选验证与长期发布约定

- 目标：把最新代码补发到 npm，并落实用户“以后每次更新 p-spore 都更新 npm；需要授权时弹出浏览器”的长期要求。
- 现状核对：本地与 origin/main 均为 `95b76a9`，运行代码、README、依赖及构建脚本与已公开的 0.1.42 源码提交 `0ed203e` 一致；npm `latest` 仍为 0.1.4。未覆盖历史版本、未调整依赖或应用源码。
- 完成：新增根 `AGENTS.md`，同步 `memory-bank/specs.md`、`nav.md`、`todo.md`，把 npm 发布、浏览器认证和发布后实装验证纳入更新完成条件。
- 验证：Node 24.19.0/npm 11.17.0 下 `npm run check` 严格类型检查、320/320 测试（0 跳过）、生产 build 均通过；`git diff --exit-code -- dist` 通过。完整日志在已忽略的 `.cache/npm-release/0.1.42/check.log`。
- 候选：只从已跟踪且经过上述验证的 `package.json`、README 和 dist 生成 tarball，排除本地桌面打包下载的原生二进制；共 524 文件、697080 bytes，SHA-1 `5a9c5849b4af7112d4b402141e3e461a3ce8822d`。包清单、双 bin、无 Electron 生产依赖与 `npm publish --dry-run` 检查通过。`--ignore-scripts` 仅用于已经完成完整检查后的干净 staging 打包与 tarball 发布预演。
- 实装：全新 prefix/cache 从候选 tgz 安装成功；在仓库外验证两个命令的版本/帮助、init/doctor/status/jobs/skills/sessions，全部 524 文件逐字匹配候选，隔离 Daemon ready 并干净退出（0）。证据 `.cache/npm-release/0.1.42/local-verification.json`；未安装或重启用户生产服务。本轮无 UI 改动，无新增 viewport 验收。
- 当前状态：候选可发布；浏览器 npm 登录已调起，等待用户授权后正式上传及 registry 复验。未修改原有未跟踪 `refer/`。

## 2026-11-11 10:52 CST — v0.1.42 双架构发布与公开升级包核验完成

- 发布：源码/版本提交 `0ed203e030221d6461451f2e4bce23c5a4416f03` 已推送 `main`。CI `42947498658`、ARM64 preview `42947498669`、Release `42948011474` 全部成功；annotated `v0.1.42` 解引用到该提交。Release 于 `2026-11-11T02:49:49Z` 公开，非 draft/prerelease，共 12 项 x64/ARM64 全量包、overlay、CLI 及校验文件：<https://github.com/advnljs/pSpore/releases/tag/v0.1.42>。
- 独立下载核验：两份公开 overlay ZIP 的 SHA-256、四个下载文件的 GitHub asset digest/size、manifest `0.1.42 / Electron 43.3.0 / 对应架构`、完整 payload digest、外置图标、快捷方式安装器与升级脚本全部通过；两架构每包的 **14 个本次变更运行文件**逐字匹配已提交 `dist/`，包内版本为 0.1.42。证据位于已忽略的 `.cache/release-0.1.42/`。
- 原生兼容：公开 ELF 架构与 0755 模式正确；x64 最高 GLIBC 要求 2.10，ARM64 2.17。ARM64 的正式原生启动/GUI 验收由原生 runner 通过，本机不执行异架构二进制。
- 完成范围：工具输入/标题与整轮过程折叠、当前上下文和累计用量区分、长工具输出摘录/私有全文、工具批次后自动压缩续跑，以及队列/中止/压缩证据边界修复，均已随 0.1.42 发出。后端 320/320、真实模型、1920×1080 GUI（长输入无挤压/遮挡/溢出）、慢机文稿与本地最终包验证详见前两条。
- 当前运行：保留最新 0.1.42 已打包 Electron 的隔离预览及 owned Daemon，DISPLAY `:112`，home `/tmp/pspore-electron-owned-smoke-OSfNBa`；窗口 ready、版本、基准 viewport 与无横向溢出已复核。截图在 `.cache/gui-preview/0.1.42/`；源码入口仍为 `npm run desktop`。没有创建用户生产服务。
- 本阶段仅同步 `memory-bank/overall-progress.md`、`todo.md` 与 `nav.md` 的发布/运行事实。原有未跟踪 `refer/` 未改动。目标麒麟机器未直接连接；发布包安装后的目标桌面效果仍需实机复验，artifact 保留策略仍按既有 todo 后续处理。

## 2026-11-11 10:37 CST — 0.1.42 真实 GUI 验收与候选打包完成

- 后端基线：本轮前阶段 `npm run check` 320/320、真实 deepseek-v4-flash 压缩续跑通过；功能提交 `df6baa9` 的主 CI `42946217645` 与 ARM64 `42946217514` 均成功。
- GUI：真实 Electron owned/external 两路径完整 smoke 通过；PC 主基准 **1920×1080**，检查双主题、过程展开/完成折叠/重开、失败状态、搜索穿透、侧栏、设置弹层、文稿分屏/拖动及现有 IPC/重连检查。新增超长中文路径和长命令，并断言标题/状态不重叠、完整输入换行且无溢出；截图已人工复核。既有 smoke 中的其他 PC 尺寸回归一并通过，未新增设备矩阵。
- 文稿慢机链路：`node scripts/article-stream-smoke.mjs` 在 20× CPU、250 ms 取稿下通过 6 次增量修订、7 次长稿刷新、7 次正文流更新及回执重试/拒绝、读取失败/丢通知恢复、中止、截断；报告 `/tmp/pspore-article-gui-CxXfvs/report.json`。首次与另一 GUI 测试共用显示环境时在关闭动画超时；串行运行通过，未修改生产逻辑或放宽断言。临时读失败与 shell.exec 拒绝是测试主动注入的预期错误。
- 版本：`package.json`、lockfile 根版本、`src/version.ts` 同步提升 **0.1.42**；严格 typecheck/build 通过。修改 `src/desktop/conversation-smoke.ts` 与同步 dist、模块/导航记录，未新增依赖。
- 打包：`bash scripts/package-desktop.sh 0.1.42 x64` 成功，CLI 版本/帮助自检及三份 SHA-256 全部通过；本地沿用源码未变的 0.1.40 兼容原生 helper，ABI 检查为 GLIBC_2.10。可选私有 aegis-search 下载在本机仍为 404，沿用既有降级；正式 CI 使用已有凭据。
- 最终包：直接启动 0.1.42 打包后的 Electron，再跑完整 GUI smoke，通过并保持隔离预览运行。CDP 确认 `ready=true`、显示 0.1.42、1920×1080、无横向溢出；证据 `.cache/gui-preview/0.1.42/`，日志 `.cache/backend-validation/packaged-preview.log`。DISPLAY `:112`，home `/tmp/pspore-electron-owned-smoke-OSfNBa`，未安装或修改系统服务。
- 当前状态：候选实现、后端和 GUI 验收、本地打包均完成；待推送版本提交、双架构发布及公开资产核验。原有未跟踪 `refer/` 未改动。

## 2026-11-11 10:27 CST — 发布前后端深度验证与边界修复

- 用户要求：后端详细验证通过后，真实 GUI 验收并发布新版本；GUI 必须无元素挤压、遮挡或溢出。三张上一轮截图已放在项目 `.cache/gui-preview/` 供查看，未纳入 Git。
- 复现并修复：最终答复后的压缩期间收到 follow-up 会滞留；恢复长会话的 pre-prompt 压缩会阻塞 prompt 受理和后续串行 abort。现在异步任务先取得所有权，压缩期间可受理/中止，压缩后继续处理新队列；run.started/settled 覆盖完整逻辑任务。用 Pi 公共 cut-point 规则避免“没有可压缩的新内容”误报任务失败。
- 真实模型发现并修复：Pi 摘要仅保留工具结果前 2000 字符，中间的归档路径及尾部证据会丢失。长输出现在把全文引用和 512 字符尾部预览前置；新到的中文工具内容也按保守估算计入未测量尾部，不再按四字符一 token 推迟触发。补充 UTF-16 边界保护；归档 I/O 失败明确写入摘录，不把已经成功的工具误报为失败、诱使重复副作用。
- 修改：`src/pi/{pi-runtime-adapter,context-budget}.ts`、对应 contract/unit 测试；新增 `test/integration/context-compaction.test.ts`，用真实 HTTP/SSE → Pi → Daemon → UDS → DesktopStore 检查摘录、压缩、队列提升、完整历史重启恢复与中止。同步 dist。
- 验证：`npm run check` **320/320** 通过、0 跳过，严格 typecheck/build 通过。回归修复前的两个时序用例及中文、emoji 用例确实失败，修复后通过。日志 `.cache/backend-validation/full-check.log`。
- 真实模型：`deepseek-v4-flash` / high，在隔离 home 中用已有本地凭据，读取约 7 万字符中文文件，12k 阈值、1k recent；read 后立即压缩再 shell，两个工具各执行一次，最终准确保留 BEGIN/END 标记。耗时 8656 ms，最终当前上下文 4855、累计用量 15885 tokens，报告成本约 $0.00128。证据 `.cache/backend-validation/real-report.json`，测试 home `/tmp/pspore-release-real-aRkDxy`。
- 运行：后端验证实例均正常停止，旧 Electron 隔离预览已停止以避免展示旧代码；最新 dist 已构建，下一阶段启动真实 GUI。版本仍 0.1.41，发布候选拟用未占用的 0.1.42，尚未发版。

## 2026-11-11 09:44 CST — 当前上下文预算与长工具循环自动压缩

- 根因：GUI/TUI 把累计 `usage.total` 标成当前上下文；直接阈值只在 `prompt()` 前后检查，整段工具循环中从不检查；read/MCP 等大文本结果可一次占用大量上下文。
- 完成：新增可选当前 `context` 指标，和累计用量分别展示；在工具批次完成后达到有效阈值即暂停、调用 Pi 原生压缩、恢复队列并继续原任务。整个逻辑任务保持运行状态，最终才 settled；中止取消压缩且不续跑，失败明确上报。压缩后暂无真实 usage 时使用包含系统提示、工具 schema 与中文文本的估算。
- 完成：统一工具返回边界，超过 24000 字符的文本仅头尾摘录进入模型历史；完整结果私有保存并提供按需读取路径，不丢弃原始证据，图片保留。
- 修改：`src/pi/context-budget.ts`、`pi-runtime-adapter.ts`、`domain/runtime.ts`、desktop renderer/validation/conversation-smoke、共享 activity、TUI view；对应单元与 contract 测试、已跟踪 dist、memory-bank。
- 验证：`npm run check` **313/313 通过**，0 跳过，typecheck/build 通过。新增用例覆盖超大多块工具输出及 0600 全文、中文估算、工具不重复执行的压缩续跑、排队/提前发送、中止、失败，现有压缩用例额外验证全过程状态。日志 `/tmp/pspore-conversation-preview/context-check-final.log`。
- 桌面：最新构建的真实 Electron 在 **1920×1080** 下通过过程展开/自动折叠/重新展开/失败/输入搜索/无溢出及上下文与累计用量区分；截图已查看。最终报告与截图 `/tmp/pspore-context-verified-preview/`。既有 smoke 自带的其他尺寸检查一并执行，未新增设备矩阵。
- 运行：最新隔离 Electron 与其 owned Daemon 保持运行，DISPLAY `:112`，home `/tmp/pspore-electron-owned-smoke-4SHZSx`；可复现入口见 `nav.md`。未安装或修改系统服务。
- 状态：实现及验收完成，版本仍为 0.1.41，本轮未请求新 Release；无新生产依赖，原有未跟踪 `refer/` 未改动。后续关注全文 artifact 的保留策略，已记入 todo；自动压缩生命周期使用确定性 Pi provider 验证，未另做真实付费模型长任务压测。

## 2026-11-11 09:24 CST — 工具输入、摘要与整轮过程折叠

- 完成：Pi 历史与完成事件保留独立思考、工具名称、已脱敏输入及结果关联；桌面连续工具过程完成后自动折叠，最终回复独立显示。标题展示工具名和关键参数、失败状态；重新展开、按需挂载内容与折叠内搜索已接入。
- 修改：`domain/runtime.ts`、`pi/pi-runtime-adapter.ts`、共享 protocol-state/activity、desktop validation、renderer/conversation/search/styles、Electron smoke 与对应测试；同步已跟踪 dist。
- 验证：`npm run check` 307/307 测试、typecheck/build 通过；真实 Electron 43 owned/external 两条路径通过。新增 1920×1080 测试覆盖运行中展开、完成折叠、输入/输出、失败标记、手动状态保留、搜索穿透与无横向溢出；截图已人工查看。最终轻量标题调整随构建同步。
- 状态：阶段实现已完成；本地临时 smoke 窗口已正常退出，Xvfb 验收环境保留。完成第二阶段后启动最新隔离预览。未修改原有未跟踪 refer/，未新增生产依赖或发布版本。
- 遗留：上下文累计指标误标与长工具循环中不检查压缩，下一阶段处理。

## 2026-10-30 18:12 CST — v0.1.41 已公开

- 源码 `4708b4daf7fe70dffcc9013f2fc802e06a7d7be2` 已在 `main`。CI `41037757307`、ARM64 preview `41037757406`、Release `41038360513` 全部成功。annotated `v0.1.41` 解引用到该提交，`2026-10-30T10:12:24Z` 公开，非 draft，共 12 项 x64/ARM64 资产：<https://github.com/advnljs/pSpore/releases/tag/v0.1.41>。
- 这一版包含当前会话搜索、本地链接右键与文件夹图标，以及点击打开不再等待 `shell.openPath`。

## 2026-10-30 17:56 CST — 链接后的目录图标，准备 0.1.41

- 每个本地路径按钮后面增加一个文件夹图标，点击与右键「打开所在目录」相同：FileManager1 选中该文件，没有该服务时打开父目录。图标用现有钴蓝浅底，不另起按钮样式。
- 版本升至 0.1.41，包含此前未发布的当前会话搜索和链接打开修复。Electron smoke 已通过，其中 `iconRevealed` 为真。发布走 main 上的自动 tag。

## 2026-10-30 17:01 CST — 当前会话搜索与本地链接右键

- 会话标题栏增加搜索按钮，Ctrl/Cmd+F 同样打开。搜索扫当前会话已加载正文和正在生成的草稿，可跳到虚拟列表之外的消息；Enter、Shift+Enter 和 F3 切换命中，Esc 关闭。高亮沿用钴蓝/琥珀色，不另起一套视觉。
- 回复里的本地路径仍是按钮。左键打开；右键可选「打开」或「打开所在目录」。所在目录优先走 FileManager1.ShowItems，以便选中该文件；没有这项服务时改为打开父目录。
- 点击报错的原因：Electron `shell.openPath` 在 Linux 上会等一个常常不来的激活令牌，Promise 不返回，界面 15 秒后显示「系统打开器未响应」。现改为直接启动 `xdg-open`，进程还在运行就视为已经交给系统。可执行文件和 `.desktop` 仍然不能被直接打开，但可以在目录里定位。
- 验证：相关单元测试通过；`node scripts/electron-smoke.mjs` 通过，包含 1920×1080 下的点击打开、右键定位和 Ctrl+F 搜索到视口外历史。未改版本号，未打包发行。

## 2026-10-12 18:06 CST — v0.1.40 发布、旧 glibc 与公开全量/overlay 核验完成

- 发布：源码提交 `2f265ae736e390e8dec9d1dec2a569315cc5889f` 已推送；CI `38232317864`、ARM64 preview `38232317860`、Release `38232887640` 全部成功。annotated `v0.1.40` 指向该源码提交，`2026-10-12T10:01:34Z` 公开 12 项资产：<https://github.com/advnljs/pSpore/releases/tag/v0.1.40>。
- 根因复现与修复证据：本地 Ubuntu 20.04/glibc 2.31 隔离环境中，原公开 0.1.39 x64 helper 报与用户相同的 `GLIBC_2.34 not found`；新 helper 在相同库环境通过稳定快捷方式、五秒延迟、首帧先于 Electron、重复点击、聚焦、取消和 ELF 加载失败回退测试，1920×1080 下约 65 ms 可见。主 CI 的完整 Ubuntu 20.04 容器也通过（133 ms）；正式发布容器 142 ms、宿主 375 ms。旧库测试的本地 rootless 环境缺 `/proc`，Node fixture 需以绝对 `/usr/local/bin/node` 启动；测试输入修正后完整通过，产品代码未为此放宽检查。
- ABI：公开 x64 helper 的最高 GLIBC 符号要求为 2.10，ARM64 为 2.17；x64 公开文件 SHA-256 `12d7e7c97bec643623ad08b2928df21158a5cd29707c700e510dc9a601d2f83a` 与本地旧工具链已测试 ELF 完全一致。旧 0.1.39 x64 helper 会被新的发布 ABI 检查拒绝。
- 实际包验证：全新 0.1.40 x64 完整安装，以及真实旧稳定入口从 0.1.39 overlay 到 0.1.40，均通过原生 loading → 实际 Electron 主界面、无重复 HTML splash、512×512 图标/WM_CLASS、最小化恢复、单实例、鼠标取消与外部 Daemon 所有权验证；两条路径本机 loading 约 57 ms。升级前后 Electron runtime SHA-256 相同，旧 launcher 已被自动刷新。单独注入 ELF 版本不存在错误，实际 Electron 仍通过新 launcher 回退并正常就绪。
- 公开下载核验：两份 overlay 与 x64 完整 ZIP 的 SHA-256、六项已下载文件的 GitHub asset digest、overlay manifest/payload digest、图标/安装器/升级器均通过；每架构 14 项 app 文件匹配已提交 dist。x64 公开完整包与 overlay 的 helper、app.asar 和快捷方式脚本逐字一致；两种 helper 的 `0755` 模式正确。
- 验证总览：296/296 测试、typecheck/build、Shell 语法、dist 同步、本地 x64 打包、1920×1080 原生与 Electron 验收、双架构 CI/Release 均通过。核心改动为原生构建/ABI 检查、稳定 launcher 恢复、真实入口 smoke 与相关回归测试；最终补充项目文档和 memory-bank 发布/运行记录。
- 当前运行：0.1.40 的已升级稳定入口 + Electron 和隔离 Daemon 保留运行；主 renderer `ready=true` 且实际显示版本 0.1.40。桌面基准为 Xvfb :99 的 1920×1080，Openbox 窗饰使当前最大化 renderer 内容为 1920×1061；CI Electron 主基准按 1920×1080 验收。未创建用户生产服务，未触碰 `refer/`。
- 剩余：目标麒麟 x64 设备尚未直接连接，新包安装后的实际快捷方式恢复和冷启动时间仍需用户复验；已确认并消除了日志中的 libc 版本阻塞，保留额外加载失败回退。

## 2026-10-12 17:49 CST — 确认 x64 快捷方式回归并完成兼容修复实现

- 根因证据：用户日志明确报原生 `pspore-startup` 要求 `GLIBC_2.34` 而目标系统缺失；直接运行 Electron 正常。对 0.1.39 公开 x64 ELF 的符号检查定位到 Ubuntu 22.04 crt 引入的 `__libc_start_main@GLIBC_2.34`。本次设备实际使用 x64 包，不能沿用此前 ARM64 假设。
- 修改：x64 原生 helper 改由 Ubuntu 20.04/glibc 2.31 工具链构建并实跑窗口；原生编译和预编译复用都必须通过架构/GLIBC ≤2.17 的 ABI 检查，主 CI 与正式发布均设检查。Node/Electron 原有打包环境不变。版本升至 0.1.40。
- 快捷方式：保留父 shell 捕获原生 ELF 加载失败并回退 Electron，清除失效控制 socket 环境；正常退出、取消和激活已有实例不重新打开应用，退出信号转发给自有原生子进程。
- 测试：`npm run check` 296/296、typecheck/build 通过；0.1.40 版本 build 已执行。真实原生 smoke 改走安装脚本生成的稳定 launcher，1920×1080 下约 67 ms 可见，五秒延迟、参数、聚焦、取消、失败提示与实际 ELF 依赖加载失败回退均通过。新增 ABI 检查成功拒绝旧的 0.1.39 x64 产物。Shell 语法与 `git diff --check` 通过。
- 修改文件：`scripts/{build-native-startup,build-native-startup-container,check-native-startup,native-startup-smoke}`、快捷方式安装脚本、C 错误提示、发布脚本集成测试、两个现有 CI workflow、版本与相关 memory-bank。
- 当前状态：兼容工具链本地环境准备中，双架构 CI/发布和最终完整/overlay 包验收仍待完成；现有隔离 0.1.39 桌面预览保留，最终打包后替换为 0.1.40。目标机新包效果仍需用户复验；不会要求用户升级 libc。

## 2026-10-12 15:10 CST — v0.1.39 双架构发布及公开资产核验完成

- 阶段目标：点击桌面/任务栏后由原生窗口先反馈，再启动 Electron；发布可通过旧入口直接升级的版本。
- 发布事实：源码/版本提交 `646af02dd77106a72c550df000db99214c7055e9` 已推送；CI `38215080906`、ARM64 preview `38215080831`、Release `38215525143` 全部成功。annotated `v0.1.39` 解引用到该提交；<https://github.com/advnljs/pSpore/releases/tag/v0.1.39> 于 `2026-10-12T07:07:34Z` 公开，非 draft/prerelease，共 12 项 x64/ARM64 资产。0.1.38 草稿未公开，已有标签未移动。
- 原生启动验证：两种正式架构均通过 1920×1080、五秒延迟客户端、首帧先于子进程、参数原样传递、重复点击、交接、聚焦、取消与失败提示检查。正式 x64 CI 可见约 518 ms，ARM64 CI 约 108 ms；本机真实升级后旧快捷方式约 57 ms。环境差异明显，这些数值不代替目标飞腾设备冷启动测量。
- 公开包独立核验：下载两份 0.1.39 overlay，ZIP SHA-256 与 GitHub 发布资产 digest 一致，manifest 为 `0.1.39 / Electron 43.3.0 / 对应架构`，完整 payload digest、外置图标、快捷方式安装器、升级脚本均通过；每架构 14 项 app 代码/资源逐字匹配已提交构建。原生程序的 ELF 架构和 `0755` 模式正确，大小 x64 44,216 bytes / ARM64 41,768 bytes；最大 GLIBC 符号需求分别为 2.34 / 2.17，ARM64 保持现有 glibc 2.31 构建基线。
- 本地最终版本：0.1.39 `npm run check` 295/295、typecheck/build 通过；完整 x64 打包通过。对原始 0.1.37 安装副本经 overlay 更新到 0.1.39 后，运行时 SHA-256 不变；真实旧快捷方式启动、无第二个 HTML splash、主窗口图标/WM_CLASS、最小化恢复、鼠标取消、外部 Daemon 所有权检查全部通过。此前同实现的完整 Electron smoke 已通过 1920×1080 主基准，正式 ARM64 再次通过完整 Electron 验收。
- 修改与同步：本阶段更新 `memory-bank/overall-progress.md`、`todo.md`、`nav.md`、`module-desktop.md` 的最终版本/发布/运行事实；核心实现与测试已在此前提交中完成。
- 运行状态：当前会话保留最新 0.1.39 原生入口 + Electron 桌面预览（隔离的 Xvfb :99，1920×1080 桌面；主 renderer 就绪并显示 0.1.39）及隔离验收 Daemon；未创建用户生产服务。可复现真实入口为安装包 `创建桌面快捷方式.sh` 生成的稳定 launcher；源码开发仍可用 `npm run desktop`（HTML loading 回退）。
- 遗留：目标银河麒麟/飞腾硬件的冷启动时间、真实 Wayland 桌面归组仍需实机复验，已保留在 todo；原有未跟踪 `refer/` 未修改。

## 2026-10-12 14:55 CST — 以 0.1.39 纳入完整原生可见性验证

- 0.1.38 正式 x64 重跑仍在旧测试的 `IsUnMapped` 断言失败，Release `38213869523` 保持 draft，未公开。已有 annotated 标签保持不可变。
- 将版本提升至 0.1.39，以主分支已修正的“UTF-8 标题 + 等待 IsViewable”测试重新执行完整双架构发布；原生启动器和 Electron 生产逻辑保持已验证实现。
- 验证：0.1.39 `npm run check` 再次 295/295、typecheck/build 通过；修正后的 ARM64 preview `38214566102` 也已成功（包括真实原生窗口 smoke）。
- ARM64 0.1.38 草稿升级包已独立验证 ZIP SHA-256、manifest/payload digest、图标/入口脚本及 14 项 app 文件；原生 ELF 是 AArch64，最大 GLIBC 符号需求为 2.17。该证据不代替 0.1.39 最终发布核验。

## 2026-10-12 14:50 CST — 原生窗口验证等待实际映射

- 正式 Release `38213869523` 的 ARM64 检查、打包与原生 smoke 均已成功，资产留在草稿；x64 第一次原生 smoke 在标题刚创建、`Map State: IsUnMapped` 时提前断言而失败。
- 修改 `scripts/native-startup-smoke.mjs`：查到标题后仍需实际 `IsViewable` 才返回窗口；保留原有可见性、尺寸及完整交互断言，容忍 X11 窗口销毁时的查询竞态。
- 验证：ASCII locale 下完整原生 smoke 再次通过，外部可见约 65 ms；生产代码、编译产物与运行中的最新桌面预览均未受测试修正影响。
- 发布策略：已存在的 annotated `v0.1.38` 保持指向 `633edd6`，不移动标签；重跑该标签失败的 x64 构建与后续发布检查，测试修正另提交主分支。Release 在全部检查通过前继续保持 draft。

## 2026-10-12 14:38 CST — 修复原生 smoke 的 ASCII locale 识别

- ARM64 run `38212800120` 的编译、295 项检查、Electron 验收与打包均通过，新增原生测试在识别中文窗口标题时超时；CI 未创建版本标签或公开 Release。
- 根因已在本机 `LANG=C LC_ALL=C` 复现：`xwininfo` 把真实中文标题替换为 `failure in conversion from UTF8_STRING to ANSI_X3.4-1968`，窗口已经显示。
- 修改 `scripts/native-startup-smoke.mjs`：仅给窗口查询进程设置 `LC_ALL=C.UTF-8`；超时附带原生日志与窗口树。
- 验证：仍以 ASCII locale 启动原生程序，在 1920×1080 下完整 smoke 通过，约 63 ms 可见；真实五秒延迟、参数、复用、交接、聚焦、取消、失败提示全部通过。生产代码和安装包无需改变，本地最新 0.1.38 桌面预览继续运行。
- 当前状态：推送测试环境修正后重新走双架构发布流程。

## 2026-10-12 14:28 CST — 0.1.38 原生 loading 与真实 overlay 验收完成

- 阶段目标：用户反馈 overlay 后点击桌面/任务栏仍要等待 loading；将窗口前移到 Electron 启动之前。
- 完成内容：新增 GTK3 原生启动器，GDK 首帧后再 spawn Electron；abstract socket 单实例、状态/聚焦交接、取消与失败处理。稳定 launcher 优先执行原生程序，overlay 自动携带并恢复执行位、刷新已安装快捷方式。版本升至 0.1.38；双架构工作流加入原生编译与真实 X11 延迟测试。
- 修改文件：`src/desktop/native/startup.c`、`native-startup.ts`、`main.ts`，原生构建/验证脚本、打包与快捷方式/overlay 脚本、发布工作流、release-scripts 测试、版本文件、受版本管理的 `dist/` 与相关 memory-bank。
- 验证：`npm run check`（295/295、typecheck/build 均通过）；C `-Wall -Wextra -Werror` 编译；`bash -n`；原生 smoke 在 1920×1080 及无 WM 环境通过，五秒延迟客户端前窗口已可见，外部观察约 89–92 ms；实际首帧日志约 44–50 ms。参数原样传递、重复点击、交接、聚焦、Esc 取消、异常退出提示均通过。
- 实际安装链路：完整 x64 打包成功，将真实 0.1.37 安装副本经 0.1.38 overlay 升级；旧稳定快捷方式更新成功，Electron runtime SHA-256 保持不变。经旧入口启动实际 Electron，外部观察约 57 ms 显示 loading，原生窗口隐藏后没有 HTML splash，主窗口 WM_CLASS/图标正确；最小化后重复点击恢复、关闭按钮取消、既有外部 Daemon 不受影响均通过。
- Electron 验证：`node scripts/electron-smoke.mjs` 全部通过，主基准 viewport 1920×1080，含既有 UI/IPC/owned 和 external Daemon 验证。截图与日志在临时验收目录，测试工作区/配置完全隔离；本地编译与安装包均为最新代码。
- 当前状态：本地实现与验收完成，准备提交并由既有 CI 自动发布双架构 0.1.38；发布与远端资产核验尚未完成。
- 遗留：目标飞腾/银河麒麟真实冷启动时间、Wayland 桌面实机效果仍待复验；本地计时不能代替目标机数据。

## 2026-10-12 09:43 CST — v0.1.37 双架构发布与远端核验完成

- 阶段目标：直接发布 loading 加速修复，并确认用户下载到的完整启动模块与版本。
- 完成内容：功能提交 `ce47a011e508f760cc39ffd685d4749d5ee95f0e` 已推送 main；CI `38192260169`、ARM64 预构建 `38192260157`、正式 Release `38192545383` 全部成功。annotated `v0.1.37` 解引用到该提交。Release <https://github.com/advnljs/pSpore/releases/tag/v0.1.37> 于 `2026-10-12T01:41:32Z` 公开，非 draft/prerelease，共 12 项 x64/ARM64 完整包、升级包与 CLI 资产。
- 独立下载验证：两种架构 overlay 的 ZIP SHA-256、manifest `0.1.37 / Electron 43.3.0 / 对应架构`、完整 payload hash、外置图标和快捷方式安装器均通过。每份包内 13 项代码/资源逐字匹配本地提交构建，包含轻量 `main.js`、后置 `application.js`、窗口安全与诊断模块、splash、图标、renderer 和版本文件。
- 修改文件：本阶段同步 `memory-bank/overall-progress.md` 与 `todo.md` 的发布事实。
- 当前状态：实现、本地实际窗口计时与交互、双架构 Electron 验收、发布和远端下载核验均已完成。源码和最终产物已编译；本轮测试应用、Daemon 及虚拟显示实例均已关闭，未创建用户生产服务。可从发布页下载新版，源码启动仍用 `npm run desktop`。
- 遗留问题：本机 x64 实际可见时间约 0.3 s；目标银河麒麟/飞腾设备的冷启动时间仍需实机计时，首屏已保证先于业务/后台模块加载。

## 2026-10-12 09:27 CST — v0.1.37 loading 提前到轻量入口并完成本地验收

- 阶段目标：响应用户“点击后立即显示、尽可能最快弹出 loading”的反馈，将业务与模型依赖加载移出首屏关键路径。
- 完成内容：`main.ts` 仅保留轻量入口，splash 实际可见且页面就绪后才动态加载 `application.ts`；生产 GUI 移除 `DaemonSupervisor`/Pi SDK 的静态依赖，smoke 分支按需导入。共用窗口安全/诊断模块；继续支持早期取消、业务清理、任务栏单实例及错误退出。版本升至 `0.1.37`。
- 修改文件：`src/desktop/{main,application,window-security,renderer-diagnostics}.ts`、`scripts/electron-smoke.mjs`、`test/unit/desktop-security.test.ts`、版本文件、项目既有受版本管理的 `dist/` 和相关 memory-bank。
- 性能证据：同一 Xvfb 1920×1080 + Openbox 环境，外部计时从进程 spawn 到 X11 loading 窗口 `Map State: IsViewable`，两版最终 x64 包各测 3 次；0.1.36 为 `1087/1102/1057 ms`（中位 `1087 ms`），0.1.37 为 `295/257/269 ms`（中位 `269 ms`），首轮等待减少约 `75.3%`。最终复核将二次启动精确定位到主 renderer，避免选中 PDF 导出的隐藏窗口；重新打包后复测为 `322/307/277 ms`（中位 `307 ms`，较旧版减少约 `71.8%`），原生窗口交互复验全部通过。以上为本机重复启动样本，不代表目标 ARM64 机器的冷启动上限。
- 验证：`npm run check` 295/295、typecheck/build 通过；`node scripts/electron-smoke.mjs` 新增业务模块求值前 splash 可见的隔离断言，原有完整 smoke 通过，主验收 viewport 为 1920×1080；人工查看 splash 和主界面截图无回归。`npm run package:desktop -- 0.1.37 x64` 成功；最终包实测 WM_CLASS、512×512 图标、无边框 splash、最小化后重复启动恢复、取消退出与错误退出全部通过。
- 验证环境处理：打包重建 dist 与第一次 smoke 重叠曾导致临时缺失模块，改为构建完成后运行；Openbox 在 1920×1080 屏幕内裁减内容视口，完整 smoke 使用既有 2048×1200 虚拟屏幕获得精确 1920×1080 内容区。原生探针针对销毁 splash 时的 X11 BadWindow 查询竞态增加有限重试。最终完整验证均通过，未放宽产品断言。
- 当前状态：源码与最终包已编译、运行并验收；测试应用/Daemon 已退出。随后已提交、push 并完成双架构发布及下载核验，见上条。源码运行命令为 `npm run desktop`；当前容器无生产 systemd 用户会话，不提供常驻真实桌面预览。
- 遗留问题：目标银河麒麟/飞腾 ARM64 的真实点击冷启动时间需实机复验，已从架构上保证后台/模型工作不会阻塞 loading 首屏。

## 2026-10-12 09:06 CST — v0.1.36 双架构发布与远端资产核验完成

- 阶段目标：直接发布本次淡色图标、无边框 loading 与任务栏固定支持更新，并验证用户下载到的产物。
- 完成内容：功能提交 `f11bf8d` 已推送 `main`；CI `38189854040`、ARM64 预构建 `38189853979`、正式 Release `38190137003` 全部成功。自动 annotated `v0.1.36` 解引用到 `f11bf8d1cde46edf0907fe6124a0c4c8bbc0431e`。Release <https://github.com/advnljs/pSpore/releases/tag/v0.1.36> 已公开，非 draft/prerelease，共 12 项 x64/ARM64 资产；发布时间 `2026-10-12T01:04:28Z`。
- 独立远端验证：下载两种架构 overlay 及 SHA-256；ZIP 校验、manifest `0.1.36 / Electron 43.3.0 / 对应架构` 与完整 payload hash 均通过。每份包内 `desktop/main.js`、`security.js`、图标 PNG/SVG、splash HTML/CSS/JS、renderer HTML/CSS、`version.js` 共 10 个文件逐字匹配已提交构建；外置两份图标和快捷方式安装器也逐字匹配源码。
- 修改文件：本阶段仅同步 `memory-bank/overall-progress.md` 与 `todo.md` 的发布事实。
- 当前状态：开发、构建、真实 Electron/原生窗口交互、x64 本地打包、远端双架构发布和下载校验全部完成。最终包位于 `release-dist/pspore-desktop-0.1.36-linux-x64*`，启动窗预览为 `release-dist/pspore-0.1.36-startup.png`。测试应用/Daemon 已退出；本容器缺实际 systemd 用户会话，不提供生产常驻预览。目标 Linux 桌面可解压完整包并运行快捷方式脚本，源码环境启动命令仍为 `npm run desktop`。
- 遗留问题：目标银河麒麟/Wayland 的实际任务栏菜单和合成器视觉待实机复验；CI 既有 actions v4 的 Node 运行时弃用提示单列低优先级待办，不在本轮升级工作流。

## 2026-10-12 08:53 CST — v0.1.36 淡色图标、启动小窗与任务栏固定入口

- 阶段目标：为最终 Linux 桌面产物统一淡色品牌图标，增加无边框启动 loading，并支持系统任务栏固定与再次唤回。
- 完成内容：新增可编辑 SVG 与同源 512×512 PNG，主窗口/页面/启动小窗/XDG 菜单共用；启动页在初始化 home/服务前显示，页面脚本就绪后推进阶段文案，主 renderer 就绪后关闭。×/Esc 可取消，失败有错误提示并统一退出。Linux 使用原生 splash 窗口类型，主窗口 `WM_CLASS=pSpore` 匹配现有 `pSpore.desktop`；生产单实例锁在重复启动时恢复并聚焦主窗口。快捷方式安装器安装 hicolor 图标，full/overlay 同时携带外置图标并复用稳定启动器。
- 修改文件：`src/desktop/assets/`、`src/desktop/splash/`、`src/desktop/{main,security}.ts`、renderer HTML/CSS、资源复制/打包/快捷方式脚本、electron-builder 配置、release-scripts 集成测试、Electron smoke、三个版本事实源及 `dist/`；README、项目文档和 memory-bank 同步。
- 验证方式与结果：`npm run check` 通过（295/295 测试、typecheck、build）；最终 Electron 43 smoke 在 PC `1920×1080` 主基准及既有回归视口通过，owned/external 两轮均确认小窗先显示、图标加载、无溢出、无 Node/preload 权限及切换销毁。Xvfb + Openbox 原生探针确认无边框 splash 类型、主窗口 512×512 `_NET_WM_ICON`、`WM_CLASS`、重复启动不新增窗口、最小化后恢复；CDP 鼠标点击 × 成功退出，错误 home 路径以失败状态退出并清理窗口；该原生探针随后也在最终打包的可执行目录上完整复验通过。截图/日志位于 `/tmp/pspore-branding/` 和 `/tmp/pspore-electron-smoke-txareu/smoke/`。
- 当前状态：本地实现及运行验收完成；`bash scripts/package-desktop.sh 0.1.36 x64` 已生成最新全量 zip、overlay zip、独立 CLI 和可运行目录，三份 SHA-256 通过，asar 内 10 个代码/资源文件与两份外置图标逐字匹配最新构建。随后已提交、push 并完成双架构 Release，见上条。生产 systemd 用户会话在本容器不可用，原生探针使用隔离目录、systemctl/loginctl 替身及真实临时 Daemon，未修改用户服务；临时应用已退出。
- 遗留问题：银河麒麟任务栏菜单和 Wayland 实机效果尚未直接验证。Linux 原生 splash 类型用于任务栏隐藏；Electron 43 的 `skipTaskbar` 仅支持 macOS/Windows，已据实际检查修正。本地可选私有 aegis-search 二进制下载仍受访问权限限制，沿用既有降级；正式 CI 使用既有私有仓库凭据配置。

## 2026-10-10 09:30 CST — v0.1.35 已发布并核验本地链接双架构资产

- 阶段目标：把桌面回复中的本地文件/目录点击功能推送为不可变新版本，并验证实际发布结果。
- 完成内容：功能提交 `5bf496c` 已推送到 `main`；CI `38012657406`、ARM64 预构建 `38012657407`、正式 Release `38012942031` 全部成功。自动 annotated `v0.1.35` 解引用到 `5bf496c`。Release <https://github.com/advnljs/pSpore/releases/tag/v0.1.35> 已公开发布，非 draft/prerelease，包含带 x64/ARM64 标签的 12 项资产；发布时间 `2026-10-10T01:27:29Z`。
- 独立远端复验：从正式 Release 下载两种架构的 overlay 与各自 SHA-256，校验均通过；两份 manifest 分别为 `0.1.35 / Electron 43.3.0 / x64` 和 `0.1.35 / Electron 43.3.0 / arm64`。两份包内的 `desktop/main.js`、`desktop/preload.cjs`、`desktop/local-path.js`、`desktop/renderer/markdown-view.js`、`desktop/renderer/styles.css`、`ui/shared/local-links.js`、`ui/shared/markdown.js`、`version.js` 共 8 个文件逐字匹配已提交的 `dist/`。
- 修改文件：本阶段仅把发布事实同步到 `memory-bank/{overall-progress,todo}.md`。
- 当前状态：新版本发布及远端内容校验完成；本地 smoke 进程已退出。本容器没有 systemd user bus，因此无法保持生产 GUI/Daemon 常驻预览；可用 `npm run desktop` 在具备图形会话和 Node 24 的源码环境启动，或使用 Release 全量包安装。
- 遗留问题：仍需在目标银河麒麟/飞腾桌面用真实文件关联程序复验点击最终打开效果；见 `todo.md`。

## 2026-10-10 09:18 CST — 桌面回复中的本地文件/目录链接可点击（0.1.35 候选）

- 阶段目标：让智能体输出的本地文件与目录位置可以在桌面会话里直接点击打开，并准备新版本。
- 完成内容：普通文本中的绝对路径和 `file://`、Markdown 本地链接、独立行内代码路径渲染成可点击按钮；受限 preload IPC 交给主进程，先确认路径是存在的普通文件或目录，拒绝可执行文件、远程 URL、非法路径；系统打开器无响应时 15 秒给出错误。外部页面导航仍保持关闭。版本事实源更新为 `0.1.35`，README/项目文档与 memory-bank 已同步。
- 修改文件：`src/ui/shared/local-links.ts`、`src/ui/shared/markdown.ts`、`src/desktop/{local-path,ipc-contract,main}.ts`、`src/desktop/preload.cjs`、`src/desktop/renderer/{markdown-view.ts,styles.css}`、相关单测/Electron smoke、三个版本事实源、`dist/**`、README、项目文档与 memory-bank。
- 验证方式与结果：`npm run check` 通过（类型检查、295/295 测试、生产 build）；Electron 43 smoke 在 `1920×1080` 主基准及既有 1440/1180 视口通过，真实临时文件 `example report.txt`、目录 `example-directory` 分别通过 Markdown、普通文本与行内代码的点击控件到达受控 IPC，`desktop-local-links-1920x1080.png` 人工检查无溢出/遮挡；`scripts/package-desktop.sh 0.1.35 x64` 成功生成 CLI、全量 zip、overlay zip、可运行目录和校验文件。独立 `shell.openPath` 探针实际调用了本地 `xdg-open` 替身并交出目标文件路径，但此容器没有完整桌面 D-Bus，Electron 完成回调未返回，故不能把该探针当作真实目标机文件关联已验证。
- 当前状态：本地实现、构建、桌面链接点击链路与 x64 候选打包完成；生产服务未在本环境常驻，Electron smoke 使用隔离 Daemon 并已退出。随后已提交、push 并发布，见上条。
- 遗留问题：需在银河麒麟/飞腾目标机用实际文件管理器/默认程序复验系统打开结果；本环境无法下载私有 `aegis-searcher` 可选二进制，本地包按既有降级路径生成。

## 2026-10-06 CST — v0.1.34 已发布并核验双架构分屏修复

- 阶段目标：发布文稿/对话可拖动分屏修复，核验实际发布资产。
- 完成内容：修复提交 `eb46fec` 直接 push 到 `main`（用户要求），CI 自动创建 annotated `v0.1.34` 并解引用到同一提交。CI `37445241923`、ARM64 预构建 `37445241914`、Release `37445762684` 全部成功。
- 发布结果：<https://github.com/advnljs/pSpore/releases/tag/v0.1.34>，非 draft/prerelease，12 项 ARM64/x64 资产，发布时间 `2026-10-06T09:55:26Z`。
- 独立远端复验：经 API 资产端点下载双架构 overlay（本环境 `github.com/.../releases/download` 路由经代理返回 404，v0.1.33 同样如此，非发布问题），SHA-256 通过，manifest `0.1.34 / Electron 43.3.0 / x64|arm64`；包内 `article-panel.js`、`article-split.js`、`styles.css`、`motion.js`、`desktop/main.js`、`version.js` 六项与提交的 `dist/` 逐字一致。
- 修改文件：本阶段仅同步 `memory-bank/{overall-progress,todo}.md`。
- 当前状态：本地测试、Electron smoke、article-stream、x64 打包与 28 步 XTest 实操验证、远端双架构发布均完成；临时 Daemon/Electron/Xvfb 已退出。
- 遗留问题：未在银河麒麟/飞腾目标机实机复验；本环境下载不到可选 aegis-searcher 二进制，4 项排序集成测试按设计跳过。


## 2026-10-06 CST — 文稿与对话始终是可拖动分屏（0.1.34 候选）

- 阶段目标：文稿弹出后与对话是可拖动分屏；收起再弹出、切换/新建对话后不能变成浮动面板盖住对话、对话不能失去缩放；各情况都随窗口缩放更新。
- 复现（打包后的 0.1.33，Xvfb + CDP + XTest 真实鼠标/X 窗口缩放）：①宽度上限按 `innerWidth−560` 算，没扣会话栏/间距/内边距，拖动或重开后对话被挤到 252px；②`.conversation` 的隐式 `auto` 列被「已切换到 session-<uuid>」等 `nowrap` 提示撑到约 762px，对话内容（含发送按钮）被裁在文稿下面——新对话里最明显，看起来就是文稿浮在对话上、对话无法缩放；③≤1320 时文稿本来就是盖在对话上的抽屉、没有分隔条；④开/关宽度 tween 未互斥，收起后宽度复位成整列，重开不再展开。
- 完成内容：新增 DOM 无关的 `article-split.ts`（文稿 ≥360、对话 ≥440、放不下按比例、默认对半、占比换算）；面板实测可用宽度、按占比记忆，窗口 resize 与会话栏开合时 `relayout()`；宽度 tween 返回可 kill 句柄并保持单一；收起后宽度留 0；拖拽以按下点为基准。CSS 取消文稿抽屉，所有断点都是一列；对话 `minmax(0,1fr)` + `container-type: inline-size`，transcript 内边距随列宽，模型名省略号。
- 修改文件：`src/desktop/renderer/{article-split,article-panel,motion}.ts`、`styles.css`、`src/desktop/main.ts`（smoke 探针）、`scripts/electron-smoke.mjs`、`test/unit/desktop-article-split.test.ts`、三个版本事实源与 `dist/**`、memory-bank。
- 验证方式与结果：
  - `npm run check`：293 项，289 通过、0 失败、4 跳过（`aegis-search-ranking` 需可选本机索引器，本环境下载不到，与本改动无关）。
  - `node scripts/electron-smoke.mjs`：新增分屏断言（1920 / 重开 / 1440 / 回到 1920 / 1180 / 1180 拖动，注入长提示）全过；**把三个渲染器文件换回 0.1.33 后同一 smoke 报 14 条失败**（对话内容溢出 118–572px、1180 浮动盖住 640px、无分隔条、重开不展开、最小窗口不能拖），证明断言能抓住原问题。`npm run test:article-stream` 通过。
  - `scripts/package-desktop.sh 0.1.34 x64`：全量/overlay/CLI 打包成功，asar 内 5 个修复文件与 `dist/` 逐字一致。解包后的 `pspore-desktop` 在 Xvfb 下用 XTest 真实点击/拖动与 X 窗口缩放（1920→1600→1440→1366→1280→1180→1920、会话栏开合、关闭后缩放再重开）跑 28 步断言全部通过：始终是列、无重叠、对话 ≥440、文稿 ≥360、对话内容不溢出、发送按钮可见、无横向滚动；打开/重开逐帧从 0 展开；变窄再变宽恢复原分屏。生产启动需 systemd user，验证时用临时 systemctl 替身 + 外部 Daemon，未改产品代码。
- 当前状态：已提交 `main`（`eb46fec`）并发布，见上一条。
- 遗留问题：未在银河麒麟/飞腾目标机实机复验；HiDPI 缩放下 CSS 宽度可能接近 1180 下限，此时对话/文稿分别固定在下限附近。


## 2026-09-28 17:32 CST — v0.1.33 已发布并核验双架构回执误存防护

- 阶段目标：发布文稿写稿上下文隔离与完成回执误存防护，核验实际下载资产。
- 完成内容：修复提交 `f9cf281` 已 push，annotated `v0.1.33` 解引用到同一提交。CI `36403017157`、ARM64 预构建 `36403017154`、Release `36403513600` 全部成功；正式发布链也完成 ARM64 Electron 桌面验收与双架构资产校验。
- 发布结果：<https://github.com/advnljs/pSpore/releases/tag/v0.1.33>，非 draft/prerelease，12 项 ARM64/x64 资产，发布时间 `2026-09-28T09:31:17Z`。
- 独立远端复验：双架构 overlay SHA-256、manifest `0.1.33 / Electron 43.3.0` 与架构校验通过；包内 `writer.js`、`writer-context.js`、`tool.js`、`draft.js`、`publish.js`、`daemon.js`、`pi-runtime-adapter.js`、`version.js` 八项逐字匹配已验收构建，内置 article-canvas skill 也匹配。证据 `/tmp/pspore-release-0.1.33-verify/`。
- 修改文件：本阶段仅同步 `memory-bank/{overall-progress,todo}.md`。
- 当前状态：287 项测试、1920×1080/20× CPU/250 ms Electron 回执重试与正文持续刷新验收、本地打包和远端发布均完成；隔离桌面与 Daemon 已退出，生产服务未改动。用户原图及 `refer/` 未修改。
- 遗留问题：目标机需升级后重新生成正文，已有的 31 字版本不会自动恢复为文章；未直接连接自研代理，不把参考上下文干扰假设当作已证实根因。回执校验仅拦截明确的短 UI 完成提示，不保证识别所有错误生成。

## 2026-09-28 17:21 CST — 写稿上下文隔离与完成回执误存防护（0.1.33 候选）

- 阶段目标：继续处理用户截图中的文稿 v1 只有 31 字完成回执的问题；用户确认 overlay 升级成功后重新打开。
- 完成内容：新增 `writer-context.ts`，把会话整理为参考消息，保留用户选择/资料/图片，移除 article-canvas 操作说明与文稿提交回执，article read 仅保留正文。writer 明确响应本身就是文稿文件；明显短完成回执触发单次重试并清空旧草稿，两次仍失败则不存版本；成功时合并两次 usage。无正文最低字数要求、无新依赖。
- 修改文件：`src/articles/{writer,writer-context}.ts`、`test/unit/article-writer.test.ts`、`test/integration/article-stream.test.ts`、`scripts/article-stream-smoke.mjs`、三个版本事实源与 `dist/**`、memory-bank。
- 验证方式与结果：
  - `npm run check`：**287/287** 测试、typecheck/build 通过，无跳过。新回归覆盖截图中的原句、参考信息保留/操作提示隔离、短诗与引用不误判、重试仍为无 tools 文本流、成功只存一次、两次 usage 合并、连续回执不覆盖旧版本。
  - `node scripts/article-stream-smoke.mjs`：真实 Electron **1920×1080 / 20× CPU / 250 ms 取稿**通过。错误草稿被清掉后，12644 字文本流在响应结束前有 **7 次**可见长度变化；旧 edits/长草稿分别 6/7 次变化；重复回执、截断、中止保留已保存 v2，无新版本；聊天仍更新，无正文广播泄露、协议缺口或重连。截图已人工复核：`/tmp/pspore-article-gui-vq0eNZ/`。
  - 首轮 GUI 验收在“新用户消息出现在 DOM”超时：聊天为虚拟列表，视口未必在尾部。测试改为先滚到尾部再断言新消息，未降低生产校验；第二轮全部通过。
  - `npm run package:desktop`：以 **0.1.33** 重新构建，x64 全量/overlay/CLI 打包成功；CLI version/help 与三份 SHA-256 复核通过。可选 aegis-searcher 下载仍按既有 best-effort 处理，本轮未改下载或认证。
- 当前状态：最新版本已编译并完成实际 GUI 验证/本地打包；隔离应用与 Daemon 已退出，生产服务未改动。待提交/push 与双架构远端发布，原图及 `refer/` 保留。
- 遗留问题：未连接目标机代理，也未找到项目约定的真实模型测试凭据；“历史操作提示干扰”是候选原因，未声明已证实目标机因果。回执识别是保守防护，不保证检测所有语义错误。目标机需升级后复验。

## 2026-09-28 17:08 CST — 检查用户截图：文稿只显示 31 字完成回执

- 阶段目标：检查用户指定的 `refer/18e679f91f898c64c45524a1e8cafd22.jpg`。
- 已确认事实：截图中会话为 IDLE，《灰域接线员》显示 v1 / 31 字；面板正文是“开篇写好了，面板里可以看到全文。今天先收工，明天继续写第二章。”，聊天却声称小说开篇已完成。图片不包含可辨认的应用版本，也不能确定实际调用 action。
- 代码核查：已保存版本的面板通过 article.get 从存储读取全文，不使用聊天完成回执替代正文；write 当前只校验正常结束、非空和大小上限，因此模型只返回一句完成提示时也会保存。
- 验证：临时 `/tmp/pspore-article-receipt-probe.mts` 用真实本地 HTTP/SSE→Pi→Daemon→Bridge 模拟上述 31 字返回，`tsx --test` 1/1 通过，确认当前 write 将其保存为 v1 / 31 字。该探针证明接收行为，不证明目标模型为何生成回执，也不能替代真实目标机日志。隔离服务测试后已退出。
- 候选原因：write 会带入历史工具结果，包括 article-canvas 的“聊天只回复一两句”规则；可能干扰正文生成，尚未完成真实模型因果验证。不能把候选原因写成已确定根因。
- 修改文件：仅同步本项调查的 `memory-bank/{overall-progress,todo,specs}.md`；未修改功能代码、版本或图片，未声称已修复。
- 遗留问题：已询问截图是否来自升级 v0.1.32、重启 Daemon 并新建会话后的目标机，答复尚未收到。后续需确认实际 action 与写稿请求，再验证上下文隔离与防止回执误存的方案；不能用固定最小字数误伤短诗/短文。

## 2026-09-28 16:55 CST — v0.1.32 已发布并核验双架构正文文本流

- 阶段目标：把自研代理下 article 正文改走普通文本流的修复发布为新 PATCH，并核验实际下载包。
- 完成内容：源码/构建/测试/记忆提交 `4b85592` 已 push 到 main，annotated `v0.1.32` 解引用到同一提交。CI `36399273957`、ARM64 预构建 `36399274103`、Release `36399692818` 全部成功；正式发布流程的 ARM64 PC Electron 验收、双架构打包与统一资产校验均通过。
- 发布结果：<https://github.com/advnljs/pSpore/releases/tag/v0.1.32>，非 draft/prerelease，12 项 x64/ARM64 资产，发布时间 `2026-09-28T08:54:42Z`。
- 独立远端复验：双架构 overlay SHA-256 通过；manifest 为 `0.1.32 / Electron 43.3.0`、架构正确；包内 `writer.js`、`tool.js`、`draft.js`、`publish.js`、`daemon.js`、`pi-runtime-adapter.js`、`version.js` 七项与本地已验收构建逐字一致，asar-unpacked 内 article-canvas 0.1.2 也与源码一致。证据 `/tmp/pspore-release-0.1.32-verify/`。
- 修改文件：本阶段仅同步 `memory-bank/{overall-progress,todo}.md`。
- 当前状态：代码、构建、发布包一致；284 项测试与 1920×1080/20× CPU/250 ms 文稿流式验收通过；本地全量/overlay/CLI 包位于 `release-dist/`。隔离桌面/Daemon 验收实例已退出，用户生产服务未改动；`refer/` 保留。
- 遗留问题：未直接连接内网目标机。升级对应架构包后重启应用与 Daemon、新建会话，使模型加载 write 提示，再复验目标机自研代理；本地模拟及 ARM64 CI 不代表目标机已经验证。

## 2026-09-28 16:44 CST — 文稿正文普通文本流（0.1.32 候选）

- 阶段目标：用户确认 custom OpenAI 后端为自研代理，主对话能流式但 article 仍卡到结束；继续修复并发新版。
- 完成内容：新增 article `write` 短指令，复用当前 ModelRuntime/模型/认证/上下文发起无 tools 的普通文本流；正文经私有工具进度进入原有预览总线与面板，主对话保留回执。历史工具结果转参考材料，修订携带保存版本，成功才提交一次；截断/断流/中止不保存半篇。原生工具 usage 计入会话统计。工具与 article-canvas 0.1.2 提示默认采用 write，旧精确 create/update 保留；无新增依赖。
- 修改文件：`src/articles/{writer,tool,draft,publish}.ts`、`src/pi/pi-runtime-adapter.ts`、`src/daemon/daemon.ts`、内置 article-canvas skill、流式 fixture/集成/单测、`scripts/article-stream-smoke.mjs`、版本事实源与 `dist/**`、memory-bank。
- 验证方式与结果：
  - `npm run check`：**284/284** 测试通过，0 跳过，typecheck/build 通过。真实 HTTP/SSE→Pi→Daemon→UDS→Bridge 覆盖工具参数整体返回后的文本增量、创建/修订无 tools、上下文/usage、广播隔离、成功/断流/截断/中止。
  - 最新构建 `node scripts/article-stream-smoke.mjs`：真实 Electron **1920×1080**、20× CPU、250 ms 取稿下通过；旧 edits/长草稿分别 7 次采样变化，新正文文本流 **8 次**变化、12644 字草稿在响应结束前显示至第 30 节且无保存版本。成功保存一次，修订/截断/中止恢复通过，主对话正常更新且无正文泄露，无协议缺口、桥接重连、渲染器异常。截图已人工复核，证据 `/tmp/pspore-article-gui-vcrPVS/`。
  - 修正故障注入测试的通知丢弃方式：模拟真实 gateway 的 `skipped` 序号，防止测试本身制造协议缺口、冻结主对话；每次截图断言无缺口，文本流前断言新用户消息已显示。
  - `npm run package:desktop`：x64 全量 zip、overlay、独立 CLI 成功，CLI version/help 自检和三份 SHA-256 复核通过。产物 `release-dist/` 被忽略。本地可选 aegis-searcher 下载仍 HTTP 404，打包按既有 best-effort 逻辑继续，与本次 article 无关；未改认证或下载策略。
- 当前状态：版本 0.1.32 已编译、启动实际 Electron 验证并完成本地打包；隔离测试实例已退出，未变更用户生产服务。待提交/push 与远端双架构 Release 验证；保留用户未跟踪的 `refer/`。
- 遗留问题：目标机未直接连接，尚不能证实自研代理内部的缓冲实现。升级后需重启应用/Daemon、新建会话以使用新的 write 工具提示，再在目标机复验。

## 2026-09-28 16:07 CST — v0.1.31 已发布并核验双架构升级包

- 阶段目标：把文稿打开后持续刷新的修复发布为新版本。
- 完成内容：修复提交 `82991fe` 已 push 到 main；annotated tag `v0.1.31` 指向同一提交。CI `36394582634`、ARM64 预构建 `36394582691`、Release `36394997584` 全部成功，含 ARM64 实际桌面验收与两个架构的打包/checksum 检查。
- 发布结果：<https://github.com/advnljs/pSpore/releases/tag/v0.1.31>，非 draft/prerelease，12 项 x64/ARM64 资产，发布时间 `2026-09-28T08:07:06Z`。
- 独立远端复验：下载两个架构的 overlay zip 与 SHA-256，全部校验通过；manifest 均为 `0.1.31 / Electron 43.3.0`、架构正确；包内 `preview.js`、`pi-runtime-adapter.js`、`article-panel.js`、`version.js` 四项与已验收的本地构建逐字一致。证据目录 `/tmp/pspore-release-0.1.31-verify/`。
- 修改文件：本阶段仅同步 `memory-bank/{overall-progress,todo}.md`。
- 当前状态：源码、构建和发布包一致；本地打包产物在 `release-dist/`，隔离 GUI 测试实例已退出，用户生产服务未改动。用户已有 `refer/` 未跟踪目录保留。
- 遗留问题：内网目标机未直接连接；需升级 ARM64 包并重启应用/Daemon 复验。客户端可恢复已有草稿的漏通知/读取失败，仍不能展示尚未从服务端发出的正文。

## 2026-09-28 15:58 CST — 文稿打开后刷新停顿的恢复（0.1.31 候选）

- 阶段目标：修复用户反馈的内网 custom OpenAI 下文稿已打开但只显示几个字、要到结束才刷新的问题，并发布新版本。
- 已复现的客户端缺口：①120 ms 节流没有尾端补发，最后一批草稿通知可能被吞；②面板依赖下一条瞬时通知，漏事件或最后一次取稿失败后不会再尝试。真实 Electron 对照把后续预览通知丢弃并注入一次读错误，旧渲染器 10 s 内无法恢复，新渲染器在工具完成前恢复。尚不能断定这就是内网目标机全部根因。
- 完成内容：预览总线补发末次更新，完成/settled/dispose 清理计时器与草稿；面板在活跃调用读取循环空闲后 300 ms 补取，保持单个请求，相同正文不重绘；提交/中止/失败/关闭/切会话使补取失效。版本升为 `0.1.31`，无生产依赖变更。
- 修改文件：`src/articles/preview.ts`、`src/pi/pi-runtime-adapter.ts`、`src/desktop/renderer/article-panel.ts`、`test/unit/article.test.ts`、`scripts/article-stream-smoke.mjs`、三个版本事实源、`dist/**` 及 memory-bank。
- 验证方式与结果：
  - `npm run check`：typecheck/build 通过，**281/281** 测试通过，无跳过。
  - 真实 Electron 文稿验收：`1920×1080`、20× CPU、250 ms 取稿、120 ms SSE 分片；6 次局部修改刷新、约 13439 个可见字符长文有 7 次生成中采样变化，工具完成前显示第 30 节；丢通知/一次读失败后恢复、并发取稿最大 1、重复草稿 DOM 不重绘、提交与中止后停止补取全部通过。报告/截图：`/tmp/pspore-article-gui-zKXoVL/`；旧版失败证据：`/tmp/pspore-article-031-baseline-gui.log`。截图已人工复核。
  - 最新构建 `node scripts/electron-smoke.mjs` 通过项目原有 PC 布局、双主题、版本 diff、导出控件、owned/external Daemon、重连与 IPC 验收。证据：`/tmp/pspore-electron-smoke-vsvgNs/` 与 `/tmp/pspore-electron-owned-smoke-hZkTU5/`。
- 本地打包：`npm run package:desktop` 成功生成 x64 全量/overlay/SEA CLI 和可运行目录，三个 SHA-256 均通过；包内四项修复文件与已验收 dist 逐字一致。无凭据下载私有 aegis-searcher 返回 404，沿用脚本既有 best-effort 行为，未改变索引集成；正式发布仍以 CI 资产为准。
- 当前状态：本地代码、GUI 与打包验收通过，尚未发布。隔离测试实例已正常退出；未改动用户生产服务，原有未跟踪的 `refer/` 保留。
- 遗留问题：需升级并重启目标机应用与 Daemon 复验。API 尚未传出的字节无法被客户端显示；若真实接口缓冲整个 arguments，仍依赖分节调用。上游累计 JSON 参数重解析性能项继续留在 todo，未擅自升级/修改依赖。

## 2026-09-28 12:08 CST — v0.1.30 发布完成及双架构远端复验

- 阶段目标：发布目标机 OpenAI 兼容 API 文稿提前打开的修复版本。
- 完成内容：功能提交 `bb80ae4` 已推送并生成 annotated tag `v0.1.30`；测试脚本清理改进 `5a2aed0` 已随后 push（只影响开发验收脚本，不影响发布包中的功能代码）。
- 远端验证：CI `36375755963`、ARM64 预构建 `36375755829`、后续 CI `36376060069` 均成功；Release `36376030155` 四个 job 全部成功，包含 ARM64 Electron 桌面 smoke、双架构打包及全部 checksum 校验。
- Release：<https://github.com/advnljs/pSpore/releases/tag/v0.1.30>，非 draft、非 prerelease，12 项 x64/ARM64 资产，发布时间 `2026-09-28T04:07:18Z`。
- 独立下载复验：两个架构的 overlay zip 均通过 `sha256sum --check`；manifest 均为 `appVersion 0.1.30 / electronVersion 43.3.0`，架构匹配。用本地 Electron 读取两份包内 app.asar 和 unpacked skill，核对 `tool.js`、`receipt.js`、`draft.js`、`article-panel.js`、`article-canvas/SKILL.md`、`version.js` 六项与本地已验收构建逐字相同。资产与提取证据：`/tmp/pspore-release-0.1.30-verify/`。
- 修改文件：本阶段仅同步 `memory-bank/{overall-progress,todo,module-articles}.md`。
- 当前状态：新 Release 已发布、下载包复验通过；本地最新构建已通过 GUI 验收，测试实例已退出，无生产服务变更；用户原有 `refer/` 保留。
- 遗留问题：目标机自建 API 尚未直接连接，需升级并重启应用/后台服务、新会话复验。若服务端整包缓冲工具参数，仍只能先打开并按完成的小节刷新，无法显示尚未收到的正文。

## 2026-09-28 11:57 CST — OpenAI 缓冲工具参数时提前打开文稿（0.1.30 候选）

- 阶段目标：继续修复目标机文稿等 LLM 输出结束才展开；用户补充目标机使用自建 OpenAI 格式 API，开发机正常。
- 已确认的边界：本地真实 HTTP/SSE 可复现「文本能流式，但工具参数整包到达」；仅有 `stream=true` 不能保证参数增量。尚未连接目标机 API，不能判定其实际后端行为。
- 完成内容：新增短 `article open` 调用，通过现有 `tool.completed` 打开新文稿或载入已有版本，不写文件/版本、不返回正文；title 与存储共用校验，跨会话/不存在 id 拒绝。工具 description、promptGuidelines、内置 skill 要求先等待 open 回执，再分节 create/update。面板显示等待状态、禁用未保存稿导出，未写入即结束或中止时清除等待状态，支持参数增量的原有流式链路继续工作。
- 修改文件：`src/articles/{tool,receipt,draft,store}.ts`、`src/desktop/renderer/article-panel.ts`、`bundled-skills/article-canvas/SKILL.md`；新增 `test/fixtures/article-api.ts`、`test/integration/article-stream.test.ts`、`scripts/article-stream-smoke.mjs`；单测、版本文件、构建产物与 memory-bank 同步。
- 验证方式与结果：
  - `npm run check`：typecheck/build 通过，**280/280** 测试通过，无跳过。
  - `npm run test:article-stream` / 最新构建上直接运行同一脚本：真实 Electron `1920×1080`、20× CPU 降速、250 ms 取稿延迟、120 ms 连续 SSE 参数，提交前观察到 **7 次**不同正文；缓冲正文前展开、修改前恢复已有正文、失败保留 v2、新稿清空旧文、中止不创建空版本均通过，0 renderer error、0 bridge 重连。最终报告与 8 张截图：`/tmp/pspore-article-gui-h9cm3A/`，已人工复核打开与流式阶段截图。
  - `node scripts/electron-smoke.mjs`（已完成最新 build）：原有双主题、布局、导出控件、版本 diff、owned/external Daemon、重连/IPC 验收通过。截图：`/tmp/pspore-electron-smoke-7d4UdX/smoke/`、`/tmp/pspore-electron-owned-smoke-BxhyQU/smoke/`。
  - 当前环境起初缺 Node PATH/系统图形依赖；复用 `/tmp` 中 Node 24 与私有提取库。旧 Xvfb wrapper 的 `-xkbbindir` 不被该二进制支持，headless Ozone 实跑崩溃；最终在临时目录修正 Xvfb 的 xkbcomp 查找路径，以私有 `:112` X display 完成真实图形验收。未安装全局工具、未修改项目依赖。
- 当前状态：本地候选构建与 GUI 验证通过；功能提交 `bb80ae4` 已 push。GUI harness 补充 `window-all-closed` 处理以防窗口销毁抢先结束 finally；重新运行通过，临时 run 目录已清空。隔离测试 Daemon/Electron 已退出，未启动/变更用户生产服务。新版本号 `0.1.30`；等待双架构 Release 和远端资产校验。
- 遗留问题：真正逐字显示仍需要目标 API 发送工具参数增量；缓冲接口只能按小节刷新。模型需遵循独立 open 调用，升级后需重启应用/Daemon并建议新开会话。目标机实际复验仍待做；用户已有 `refer/` 未跟踪目录保持不动。

## 2026-09-28 — 将 `main` 上尚未发行的文稿流式改动发为 `0.1.29`

- 阶段目标：用户要求把最新版本推到 Release，且不要改动任何功能代码。
- 完成内容：`v0.1.28` 已发布且不可覆盖，tag 停在 `3cdc4d4`，比 `main`（`fc293b2`，开写即打开、edits 流式）少一次提交。按不可变发版规则将版本从 `0.1.28` 升到 `0.1.29`（`package.json`、`package-lock.json`、`src/version.ts` 与对应 `dist/version.*`），不改功能源码。推送 `main` 后由 CI 的 Tag and release 打 annotated tag 并派发 Release desktop。
- 修改文件：`package.json`、`package-lock.json`、`src/version.ts`、`dist/version.js`、`dist/version.d.ts`、`memory-bank/*`。
- 验证方式与结果：提交 `542fdaa` 已推送 `main`。CI run `36371721940`（Check + Tag and release）与 ARM64 run `36371721939` 成功。annotated tag `v0.1.29` 指向 `542fdaa`。Release run `36371997615` 四个 job 全部成功。Release 非 draft、非 prerelease，12 项资产均带架构标签：<https://github.com/advnljs/pSpore/releases/tag/v0.1.29>。下载 x64 overlay 实测 `sha256sum --check` 通过，manifest 为 `appVersion 0.1.29 / electron 43.3.0 / x64`，包内 `app.asar` 含 `PSPORE_VERSION = "0.1.29"`、`baseVersion`、`article.preview`。
- 当前状态：`v0.1.29` 已发布。功能代码相对 `fc293b2` 没有改动，只升了版本号。
- 遗留问题：目标机实机复验仍待做。见 todo。

## 2026-09-23 — 文稿面板开写即打开、局部修改也流式、慢机器不再"写完才出现"（未升版本）

- 阶段目标（用户两条）：目标机上文稿面板要到输出完才打开，应直接打开并流式打印；变更时也是输出结束才刷新。
- 复现与根因（真实 `deepseek-v4-flash`，临时 home + 真实 Electron + CDP 采样）：
  1. **`update` 走 `edits` 时完全没有预览**：`articleDraftFromUpdate` 只认 `content`。实测正常 CPU 下一次 edits 修改期间 `previews=0`，面板到工具执行完才打开/刷新。
  2. **慢机器上每次取稿都被下一个事件作废**：渲染器每来一个 `article.preview` 就 `++#token` 并重新取稿，返回时 token 已变即丢弃。取稿+重绘慢于 120 ms 事件间隔时，面板直到模型停笔才画。CDP 20× 降速写约 3500 字：78 个事件到达，面板前 6 秒空白、10 秒只画 2 次，状态行一直是「正在撰写…」。
  3. 预览要等 `content` 非空才发，面板打开晚于调用开始；且半截的 `id`（如 `art_01234`）会被当作文稿 id，若提前发事件会让面板误清空。
- 完成内容：
  - `src/articles/edits.ts`（新）：提交与预览共用的 find/replace 规则。预览版跳过找不到的引文；最后一处替换写到一半时，若仍是原文前缀就不动原文（扩写段落不会先消失再重打），已分岔则按块顶替、没写到的旧块留着。`store.ts` 改用它，行为与错误文案不变。
  - `draft.ts`/`preview.ts`：`action` 为 `create`/`update` 即发第一条预览（不等正文），`read` 忽略；取出 `find` 已闭合的 edits（靠解析出的键顺序判断），最后一处可能仍在写；id 必须完整合法。edits 按长度判等，避免每个 token 重比引文。
  - `agent-application.ts`：`article.preview` 返回 `whole`（整篇已应用修改 / 下一版开头）、`baseVersion`、`edits`；base 正文按 toolCallId 缓存（最多 4 条）。
  - `article-panel.ts`：事件只累加计数，单个读取循环保证只有一个取稿在飞行且总取最新，不因新事件作废进度；`update` 的草稿若不在屏上的那一版，先载入 `baseVersion` 再画；edits 按整篇 diff 画、只标变化块；流式时跟着笔滚动，读者滚轮/触摸/点击/按键即停止跟随；流式中关闭面板不再被后续预览弹开（提交时照常打开）；写入失败恢复显示已保存版本；空草稿不再显示「这一版还没有正文」。
- 修改文件：`src/articles/{edits.ts(新),draft.ts,preview.ts,store.ts}`、`src/application/agent-application.ts`、`src/domain/runtime.ts`、`src/pi/pi-runtime-adapter.ts`、`src/desktop/renderer/article-panel.ts`、`test/unit/article.test.ts`、`test/integration/daemon.test.ts`、memory-bank、`dist/**`。
- 验证方式与结果：
  - `npm run check`：typecheck 通过，**278/278**，build 通过。新增单测覆盖开写即算数、半截 id、引文闭合判定、键序颠倒、`toolcall_end`、总线对 edits 增长的判定、严格/预览两种 edits 应用；新增集成测试经真实 UDS 调 `article.preview`，覆盖只开调用时显示 base、edits 应用、整篇重写带 `baseVersion`、create 空草稿、跨会话不可读。
  - `npm run test:electron`：通过（1920×1080/1440×900/1180×720、文稿面板断言全部保留）。
  - 真实模型 + Electron（`1920×1080`，Xvfb）采样：
    - 20× 降速约 3500 字 create：第一个事件（正文 0 字）即打开面板，流式期间持续刷新 271→732→1328→1961→2332→2727→3028 字。
    - 6× 降速、先关面板再让模型用 edits 改两处：第一个事件时面板打开并显示当前版本，三处修改依次出现（「修改中 · 已改 N 处」），滚动自动跟到被改的第三节，提交后块被复用。
    - 重启桌面端（面板里没有这篇）后让模型整篇重写：200 ms 内载入当前版本，重写在其上推进，全程块数不塌（≥43），滚动跟笔。
    - 流式中点关闭：后续 40 多个预览不再弹开，版本落成时打开。
  - `npm run package:desktop`：重新生成 `release-dist/` 下 `0.1.28` 的全量/overlay zip、CLI 与 SHA-256（覆盖本地旧包，版本号未变）。本机 `pspore.service` 从 `release-dist` 运行，空闲时已 `systemctl --user restart` 到新包并确认 ready。临时 home 的 `pspore-506f0b2daf4d.service` 已卸载。
- 当前状态：未升版本（`v0.1.28` 已在远端存在，本次 push `main` 不会触发发版）。
- 遗留问题：目标机实机复验待做；默认 `ask_risky` 下读取内置 skill 文件要审批；Pi 流式参数解析 O(n²)。见 todo。

## 2026-09-22 — 文稿宽度可拖拽、开关过渡动画、tooltip 精简（`0.1.28`，本地包待试用）

- 阶段目标（用户三条）：附件 tooltip 去掉「只发送路径，不读取内容」；artifact 宽度可以拖动；打开/关闭文稿要有过渡动画。
- 完成内容：
  - tooltip 精简为「选择文件」「选择文件夹」。
  - **宽度可拖拽**：文稿列的宽度改由 CSS 变量 `--article-width` 决定，面板左缘加一条 10px 的分隔条（`role="separator"`，可聚焦）。指针拖动直接写宽度（不做动画，否则会跟不上指针），方向键也能调（每次 24px），结果写进 `localStorage`，下次打开沿用。上下界：文稿不小于 380px，且对话至少保留 560px、文稿不超过视口 72%——拖到对话不可用是不允许的。窗口尺寸变化时按同样的上下界重新夹紧。1320px 以下面板是浮在对话之上的抽屉，没有列边界可拖，分隔条隐藏。
  - **开关过渡**：宽模式下动画的是**栅格列宽**（0 ↔ 目标宽度，展开 0.34s `expo.out`，收起 0.26s `power2.in`），对话让出/收回空间，而不是面板淡入在一个已经撑开的列上。收起时 `data-article` 保留到动画结束才移除，否则栅格会在中途丢掉这个变量而瞬间塌掉。抽屉模式下改为面板本身滑入/滑出。`prefers-reduced-motion` 下直接跳到终值。
  - 顺带修掉截图里暴露的问题：加了两个附件按钮后，对话栏被拖窄时工具栏会把「压缩上下文」「中止」折成两行。改为提示文字可收缩省略、按钮不换行。
- 实机验证中发现并修复的缺陷：分隔条原本用 `left: -6px` 挂在面板外侧，但 `.panel` 有 `overflow: hidden` 且面板自身没有定位上下文，于是它按 `.workspace-grid` 定位，跑到了整个工作区的最左边（实测 `x=12`）。改为面板内 `position: relative` + `left: 0`。
- 修改文件：`src/desktop/renderer/{article-panel.ts,motion.ts,index.html,styles.css}`、`src/desktop/main.ts`、memory-bank、`dist/**`。
- 验证方式与结果：
  - `npm run check`：typecheck 通过，**269/269**，build 通过。
  - `npm run test:electron`：本机实跑通过。新增断言：打开瞬间的列宽必须小于稳定后的列宽（即"是移动过去的，不是一下子出现"）、合成拖拽后列宽落在目标值 ±24px、方向键能继续加宽。
  - GUI 实机（`1920×1080`）：展开采样 322→529→609→651→664→674→677（带缓动），收起采样 675→666→637→564→421→111 后面板隐藏并复位；用 `xdotool` 真实按住分隔条拖动，列宽从 677px 变成 939px 并写入 `localStorage`；工具栏在 939px 文稿宽度下仍然单行。
- 当前状态：版本 `0.1.28`，已重新打包。**尚未 push、未打 tag、未发 Release**。

## 2026-09-22 — 附件按钮拆分、新会话串文稿修复、导出 Label 对齐（`0.1.28`，本地包待试用）

- 阶段目标（用户三条）：附件按钮只能选目录，要拆成两个按钮（附件图标 / 文件夹图标）并带 hover tooltip；新开 session 打开 artifact 会出现上一个 session 的内容；导出 Label 太小且和按钮不对齐。
- 完成内容：
  - **附件拆成两个按钮**。根因：Linux 的 GTK 选择器只认 `openFile` 和 `openDirectory` 其中一个，同时给两个时静默按目录处理——所以「选文件」永远选不到文件。IPC 改为带 `kind` 参数，主进程按 kind 只传一种 property，标题也分别是「选择要引用的文件」「选择要引用的文件夹」。两个按钮用与顶栏同风格的 24×24 描边 SVG（回形针 / 文件夹），`title` + `aria-label` 给出 hover 提示。返回时仍用 `stat` 判定实际类型（符号链接可能答出另一种）。
  - **新会话串上一个会话文稿的修复**。这是上一轮引入的：面板保留上一版正文用于对齐、保留渲染块缓存池用于复用，但会话切换时只 `close()` 没清状态，于是新会话里草稿仍然对着**上一个会话**的文稿做对齐，上一篇的段落就挂在新草稿下面。新增 `#forget()`：切会话时清掉 articleId/版本/正文/基线/块池/版本芯片/标题/状态并重置视图。同一会话内换成另一篇文稿也会触发——草稿带 `id` 才可能是「当前这篇的下一版」，不带 `id`（create）或 id 不同一律不做对齐。
  - **导出 Label** 从 11px 提到 13px（与格式按钮一致）、`min-height: 34px` 与按钮同高、`white-space: nowrap`（之前被挤成「导/出」两行）。实测 label 与按钮中线都在 185px。
  - 顺手修掉 todo 里那条偶发失败：smoke 的「运行活动」探针改为等 `data-phase` 变成 `tool` 再读，不再在 `tool.started` 之后立刻采样。
- 修改文件：`src/desktop/renderer/{article-panel.ts,renderer.ts,index.html,styles.css}`、`src/desktop/{main.ts,ipc-contract.ts,preload.cjs}`、memory-bank、`dist/**`。
- 验证方式与结果：
  - `npm run check`：typecheck 通过，**269/269**，build 通过。
  - `npm run test:electron`：本机实跑通过。新增断言：输入框提供两个选择器入口且各自有 tooltip；**切换会话后面板不得留下另一个会话的文稿**。后者已反向验证——临时去掉 `#forget()` 调用后 smoke 立刻报 `another session's document was left in the panel`。
  - GUI 实机（`1920×1080`）：两个按钮的 tooltip / aria-label / SVG 均正确；新建会话切过去后面板已清空（0 块、版本空、入口隐藏），在新会话里写一篇文稿，流式中与提交后都查不到上一会话的 `龙门吊` / `轮补充` 段落；导出 Label 单行且与 TXT/MD/DOCX 同高同中线。
- 当前状态：版本 `0.1.28`，已重新打包。**尚未 push、未打 tag、未发 Release**。

## 2026-09-22 — 按 diff 流式更新文稿、附件选择器、首页模板（`0.1.28`，本地包待试用）

- 阶段目标（用户五条）：文稿输出新版时仍然是「清空重写」，要按 diff 更新并流式展示；重新打开对话时文稿那一行要高亮；第三个首页示例改成模板，提示可以拖目录进来分析，并且点击后默认呈现「桌面已被拖入」的效果；输入框加一个附件按钮，可以选文件或目录。
- 上一轮的自查偏差：当时量的是「提交后节点复用率 17/18」，那只说明最终 DOM 被复用了，没说明**过程**。草稿是从零开始写的，所以流式期间整篇先塌成 1～2 块再重打——用户看到的就是清空重写。指标选错了，现在改量「流式全程的最小块数」。
- 完成内容：
  - **按 diff 流式更新**：`src/articles/diff.ts` 新增 `alignArticleDraft(previous, draft)`。草稿是最终文档的前缀，所以把它和上一版对齐：已写出的块照原样给出并标明是否有变化，**上一版中草稿还没写到的尾部继续留在屏幕上**。对齐靠 LCS 找到最后一对相同块，再按「草稿在该点之后多写了几块就顶掉几块」推进——没有相同块可锚时，位置正是改写实际遵循的顺序。正在敲的那一块是它所替代的块的前缀，会把重复的那条从待展示尾部去掉，避免同一个标题闪两遍。
  - 实测：一次完整「撰写→提交」全程采样，块数**始终为 18，最小值 18**（改之前会掉到 1～2）；变化的块在流式期间就带上绿色左边框，提交后仍保留，作为「这一版改了什么」的标记。
  - **文稿行高亮**：聊天里的文稿回执卡片改成带强调色左边框和淡底的卡片，重新打开对话时一眼能找到回到文档的入口。
  - **附件按钮**：输入框工具栏新增「附件」，走新的 `pspore:desktop:composer:attach` IPC → `dialog.showOpenDialog(['openFile','openDirectory','multiSelections'])` → 主进程 `stat` 判定文件/目录 → 与拖拽走同一条 `addComposerFileReferences()`。提示文案同步改成「拖入文件/目录或点「附件」选择」。preload 新增 `pickAttachments`，并加进 smoke 的固定 API 清单。
  - **首页示例**：第三条改为模板「分析一个目录里都有什么 —— 已附上桌面，也可以拖入别的文件夹」。点击后除了填入提示语，还会把**本机桌面目录**作为引用挂上去，让「把目录交给它」这件事在被解释之前就已经出现在屏幕上。桌面路径由主进程 `app.getPath("desktop")` 解析（因此「桌面」这种本地化目录名也能找到），经 bootstrap 的新字段 `places` 交给渲染器。
- 实机验证中发现并修复的缺陷：
  - **（上一轮引入）「文稿」入口仍可能不出现。** 上轮补的定时重试只覆盖「查询失败」，没覆盖「查询正在飞行中时会话发生了切换」——启动时先用默认的 `main` 查一次，真实会话的快照恰好在这次查询期间到达，`#reopenInFlight` 把它挡掉，而会话空闲后不再有帧。现在记下这次被挡掉的切换，查询结束时补做。
- 修改文件：`src/articles/diff.ts`、`src/desktop/renderer/{article-panel.ts,renderer.ts,index.html,styles.css}`、`src/desktop/{main.ts,ipc-contract.ts,preload.cjs}`、`test/unit/article.test.ts`、memory-bank、`dist/**`。
- 验证方式与结果：
  - `npm run check`：typecheck 通过，**269/269**，build 通过。新增草稿对齐 4 项（未写到的尾部保留、刚开始写时整篇仍在、写完后无待展示、首版无上一版）。
  - `npm run test:electron`：本机实跑通过；新增断言「输入框必须提供选择文件/目录的入口」。
  - GUI 实机（`1920×1080`）：流式全程块数最小值 18（不再塌陷）；变化块带绿色左边框，截图确认；文稿回执卡片高亮；新会话三条示例文案正确，点第三条后输入框填入模板且挂上「目录 桌面」引用芯片、提示「已添加 1 个文件/目录引用，仅会发送路径」；「附件」按钮弹出的系统选择器标题为「选择要引用的文件或目录」，同时列出文件与文件夹。
  - 未能点完的一步：给附件选择器挑一个目录并确认引用落回输入框——测试中途本机锁屏，`ukui-screensaver-dialog` 抢走焦点，合成点击不再进入对话框；没有去关用户的锁屏。该分支用的是 `showOpenDialog` + `stat`，与索引目录选择器同一套 API，但「选中后回到输入框」这半程没有实机点击证据。
- 当前状态：版本 `0.1.28`，已重新打包。**尚未 push、未打 tag、未发 Release**。

## 2026-09-22 — 文稿修订视图、就地打补丁、自定义请求头（`0.1.28`，本地包待试用）

- 阶段目标（用户四条）：文稿面板要真正的 inline diff（可切行级），不是一行增删统计；导出按钮前加「导出」Label；输出新版时接着上一版内容做 diff 改动 + 动画，而不是清空重下；设置里支持自定义请求头；首页示例换成更快出结果、更能体现工具执行的，第一条展示 artifact。
- 完成内容：
  - **修订视图**：`src/articles/diff.ts` 新增 `diffArticleLines()`。先裁掉公共首尾再对中间做 LCS（超预算退化为整段替换）；`token` 粒度下把"一串删除紧接一串新增"按位配对，逐 token 求 LCS 并只在相似度 ≥ 0.4 时标到行内——否则两句不相干的话会被标成一堆零碎字符。分词规则：拉丁串与空白各成一个 token，其余（含 CJK）逐字，中英都能得到合理的行内标记。
  - 面板头部的「对照上一版」换成三段式 `正文 / 修订 / 行级`。修订视图按行渲染 Markdown 源码，带行号与 `+ − ` 槽位，改写的行用 `<ins>`/`<del>` 标出变化的字；行级只标整行。无上一版（v1）时两个修订段禁用。
  - 导出按钮前加「导出」Label（`aria-describedby` 指向它）。
  - **就地打补丁**：`#paint` 改为键控——块按"渲染出来的内容"取键（不含 diff 结论，所以一个块从"新增"变成"未变"仍复用同一元素），未变的块保留 DOM，消失的块先折叠动画再摘除，新块脉冲进场。`reconcileChildren` 从 renderer.ts 抽到 `src/desktop/renderer/dom-reconcile.ts` 共用。
  - **流式草稿也走同一套键控渲染**：这是"接着上一版改"能不能成立的关键。草稿原本 `replaceChildren` 重画，模型一开始写就把上一版清空了，等版本落地时已经无可复用。改完后草稿与提交共用 `blockEntries()`。但草稿会经过每个块的半成品形态，于是再加一个 512 条的块缓存池：暂时不匹配的元素先留在池里，块写完整后原样取回。实测一次完整"撰写→提交"后 **18 个块复用 17 个**（恰好等于只改了 1 段的理论上限）；未加池时只有 2 个。
  - **自定义请求头**：`LlmSettings.customHeaders` / `LlmSettingsUpdate.customHeaders`。名字必须是 HTTP token（≤63 字符）、不能是 `Cookie`、不能重名、最多 16 个；值 ≤4096 字符且**拒绝控制字符**（CR/LF 会让一个粘贴进来的字符串给每次请求加自己的头）。值与 API Key、Cookie 一样一头一个文件存在 `credentials/<provider>.header-<name>`（0600），模型目录里只写名字和 `!cat -- '<path>'`。字段缺省表示"不动已存的头"，给出则表示"全集就是这些"，所以旧客户端仍能保存其它设置。GUI 设置面板新增可增删的请求头编辑器（值用 password 输入框遮蔽），CLI 新增 `config header NAME` / `config clear-header NAME`，`config show` 列出已配置的头。
  - **首页示例**换成三条：整理本机配置成可导出的说明文档（走 shell + article，落到文稿面板）、看最占内存的 10 个进程、读 `~/.bashrc` 挑问题。三条都在默认策略下无需审批、秒级出结果。
- 实机验证中发现并修复的两个缺陷：
  1. **（本轮引入）「文稿」入口在启动时可能永远不出现。** 上一轮加的重试依赖"下一帧再试"，但 `#reopenInFlight` 会把连接建立时那两帧全部吃掉，而会话空闲后不再有帧，于是永远停在未查询状态。改为失败后自己用定时器重试（300 ms，最多 8 次）。smoke 里守护进程在 bootstrap 前就已连上，所以测不到。
  2. **（既有）设置面板根本保存不了。** 三个压缩 token 输入框写的是 `step="1024"` 配 `min="1"`，合法值只有 1、1025、2049…，而持久化的默认值 100000 / 16384 / 20000 全都不合法；浏览器因此拒绝提交表单，点「保存并应用」毫无反应。守护进程侧接受 1..1000000 的任意整数，改为 `step="1"`。smoke 新增断言：设置面板必须接受它自己刚填进去的值。
- 修改文件：`src/articles/diff.ts`、`src/desktop/renderer/{article-panel.ts,renderer.ts,markdown-view.ts,motion.ts,dom-reconcile.ts(新),index.html,styles.css}`、`src/desktop/main.ts`、`src/settings/{llm-settings.ts,llm-settings-service.ts}`、`src/cli/main.ts`、`scripts/electron-smoke.mjs`、`test/unit/{article.test.ts,desktop-settings.test.ts,cli-config.test.ts}`、memory-bank、`dist/**`。
- 验证方式与结果：
  - `npm run check`：typecheck 通过，**265/265** 测试通过，build 通过。新增：行/词 diff 5 项（含"不相干的行不标行内"与行级不标行内）、自定义请求头 1 项（值不进模型目录、留空保留、移出即删文件、Cookie 被拒、CR/LF 被拒、非 token 名被拒、新名无值被拒）。
  - `npm run test:electron`：本机实跑通过。smoke 新增断言：导出 Label 为「导出」、修订视图画出整篇（56 行）且有增行/删行/行内标记、行级视图行数相同但行内标记为 0、切换版本后未改动的块仍是同一个元素、设置面板接受自己的持久化值、请求头编辑器可增行且值输入框被遮蔽。
  - GUI 实机（`1920×1080`，真实守护进程 + 本地流式 mock）：修订视图截图确认 —— 第 50 行 `−` 红底、`14` 带删除线，紧跟 `+` 绿底、`15` 高亮，其余行灰显带行号；行级视图 56 行、0 个行内标记；一次真实"撰写→提交"后 18 块复用 17 块且无残留 inline style。
  - 自定义请求头端到端：在真实设置面板里加一行 `X-Route: edge-cn-2` 并保存 → `credentials/custom-openai.header-x-route` 为 0600、9 字节，`models.json` 只写 `"X-Route": "!cat -- '…'"` → 随后真实发起一次对话，mock 服务端收到 `x-route=edge-cn-2`。
- 当前状态：版本 `0.1.28`，已重新打包供试用。**尚未 push、未打 tag、未发 Release**。

## 2026-09-22 — 流式输出期间可以复制历史与已输出内容（`0.1.28`，本地包待试用）

- 阶段目标：用户反馈"流式输出过程中鼠标勾选复制会一直刷新勾选区域"。先让历史消息在流式期间可复制，能做到流式消息里已输出的部分也可复制更好。同时收尾上一轮留下的三条遗留。
- 根因（四层，逐层实测定位）：
  1. `renderConversation` 用 `transcript.replaceChildren(...)` 重写整棵子树。即使节点对象是缓存复用的，`replaceChildren` 也会先全部摘下再挂回，**选区随之塌陷**。流式期间每帧都走这条路，所以选区最多活一帧。
  2. 流式气泡 `renderStreamingMessage()` 每个 token 都新建一个元素，正文整段重建——已经写出来的字也复制不了。
  3. 贴底跟随在用户拖选期间仍然生效，视口在拖动过程中不断下移，勾选区域跟着变。
  4. 虚拟窗口会把滚出范围的消息从 DOM 摘掉；高度测量校正后窗口会挪动一格，正好把读者按住的那条消息摘走。
- 完成内容：
  - `reconcileChildren()`：只移动位置不对的节点。**先删后排**——先摘掉所有不再需要的子节点，再按顺序归位；否则删掉队首一个节点会让它后面的每个节点都被 `insertBefore` 搬移一次，代价和整棵重建一样（这一点是实测 MutationObserver 抓出来的，第一版实现就踩了）。虚拟 padding 改为两个常驻元素、只改高度，避免每帧结构性变化。
  - `src/ui/shared/markdown-stream.ts`（新，DOM 无关）：把解析后的块序列化成 key，`commonBlockPrefix()` 求公共前缀。`createMarkdownSurface()`（`markdown-view.ts`）据此只重建解析结果真正变了的块——流式追加 token 时通常只有最后一块变，前面的 DOM 连同其中的选区原样保留。
  - 流式气泡改为建一次、就地更新：思考正文写进同一个 Text 节点（只增不减，偏移仍然有效），正文走上面的 surface，思考区与正文区用 `hidden` 开关而不是增删。
  - 读者按住选区时：贴底跟随让位（`hasTranscriptSelection()`），虚拟窗口保留该条消息（`VirtualHeightIndex.range(..., keep)`，超出 40 条的旧滚动历史仍然放手，避免把中间几千条一起渲染）。
  - 顺带：`article-panel` 导出加重入保护（保存对话框是模态的但面板不是，连点两次会排队开两个对话框并写两次文件）。
- 遗留项收尾：
  - **网关重放序号缺口（P2）**：新增集成测试，用真实 `LocalGateway` + 真实 `DaemonBridge` + 真实 `ProtocolClient`，在一次"durable + 4 个 transient + durable"的运行中途断线重连再跑一轮，断言没有 `Event gap`/`Rejected`。**通过**——桌面端 hello 之后把游标直接推到 `latestSeq`（快照即权威），transient 事件占用的序号不会被读成丢失。上一轮观察到的那次 `Event gap` 是 `transcript.item.started` 缺陷引发的重连风暴的连带现象。todo 据此关闭。
  - **WPS「缺失字体」（P4）**：确认无解——文档写 Calibri/Consolas 是为了 Windows Word，Linux 上没有这两个 family 就会提示；反过来写 Linux 字体名则 Word 缺失。正文 CJK 已是两边都有的 `宋体`。保留在 todo 作为已知现象。
  - 上一轮回复里说"宋体改动缺少 WPS 截图"——复核发现不成立：`:97` 上那张 WPS 截图用的 `out4.docx` 就是两处字体都改完、重新构建后生成的，嵌套列表与中文都正确。
- 修改文件：`src/desktop/renderer/{renderer.ts,markdown-view.ts,article-panel.ts}`、`src/ui/shared/{markdown-stream.ts(新),virtual-list.ts}`、`src/desktop/main.ts`、`test/unit/{markdown-stream.test.ts(新),virtual-list.test.ts}`、`test/integration/local-gateway.test.ts`、`src/version.ts`、`package.json`、`package-lock.json`（仅版本号）、memory-bank、`dist/**`。
- 验证方式与结果：
  - `npm run check`：typecheck 通过，**259/259** 测试通过，build 通过。新增 markdown 流式块复用 5 项、虚拟窗口 `keep` 1 项、网关重连 1 项。
  - `npm run test:electron`：本机实跑通过。smoke 新增选区断言：在真实 Chromium 里选中一条已完成消息 → 发一个 token → 选区文本逐字不变且 `scrollTop` 未动；再选中流式消息已写出的第一段 → 再发 token → 选区文本不变。**这两条断言在修复前都失败**，是本轮的回归护栏。
  - GUI 实机（`1920×1080`，真实守护进程 + 本地 OpenAI 兼容 mock 流式回复）：用 `xdotool` 真实按下拖动跨越一条历史消息，期间 `aria-busy=true`、流式正文从 422 字增长到 446 字，选区稳定在 148 字；`Ctrl+C` 后点进输入框 `Ctrl+V`，粘贴出的 148 字与选中内容逐字一致。
- 当前状态：版本已升到 `0.1.28`，已在本地打包供用户试用：`release-dist/pspore-desktop-0.1.28-linux-x64.zip`（157M，含 `创建桌面快捷方式.sh`）、`-overlay.zip`（37M）、可直接运行的 `release-dist/pspore-desktop-0.1.28-linux-x64/`、CLI `release-dist/pspore-0.1.28-linux-x64`。包内 `app.asar` 已核对含 `PSPORE_VERSION = "0.1.28"`、`reconcileChildren`、`createMarkdownSurface`、`commonBlockPrefix`、`message-silent`。**尚未 push、未打 tag、未发 Release**——按用户要求先本地试用。
- 遗留问题：导出保存对话框在缺 xdg-desktop-portal 的环境里不返回，面板会一直停在「正在导出…」（已加重入保护，但状态本身仍是准确的）；见 `todo.md`。

## 2026-09-22 — 文稿面板实机验证与修复（未升版本）

- 阶段目标：在有 GUI 的本机对上一阶段（文稿面板与四种导出）做真实验证，修掉验证中发现的问题。
- 验证环境与手段：`Xvfb :98` 1920×1080 跑真实 Electron 桌面端，连真实守护进程；模型侧用本地 OpenAI 兼容 mock（`/v1/chat/completions` SSE，按 90 字符一片流式吐出 `article` 工具参数），因此走的是真实的 Pi adapter → 工具 → 事件 → 面板全链路。用 `--remote-debugging-port` 经 CDP 读渲染器状态与装探针。导出用 WPS Office（本机已装）打开 docx、用 `pdftoppm` 光栅化 PDF 人工比对。
- 发现并修复的问题：
  1. **（P0，既有缺陷，自 `2d172a7`）桌面端每条助手消息都会把自己和守护进程的连接断掉。** `transcript.item.started` 携带的 `item` 是 adapter 内部的流式对象（`{id, role, text, thinking, startedAt}`），缺 `TranscriptItem` 要求的 `status` 与 `ts`；`src/desktop/validation.ts` 的 `validateTranscriptItem` 因此判定 `item.status is invalid`，`DaemonBridge` 把校验失败当协议错误、关闭 socket 重连。后果是**流式预览与版本 diff 动画从来没有到达过面板**——事件全丢在重连里，聊天只靠重连后的快照恢复，看起来"能用"。实测断连信息：`Rejected a transcript.item.started event from the daemon: event.payload.item.status is invalid`。修法：adapter 新增 `#startedItem()`，按 `TranscriptItem` 形状发 `status: "streaming"` 与 `ts`。修完同一场景连跑 3 轮 0 次断连、48 个事件全部到达渲染器。
  2. 文稿面板只在"用户点了会话行"时才去查该会话的文稿；会话被隐式选中（启动恢复、守护进程稍后应答）时 `onSessionChanged()` 直接 return，「文稿」按钮整场会话都不出现。且首次查询在守护进程尚未连上时抛 `daemon is not connected`，被 `void` 吞掉且不重试。改为每帧调用（无变化即空转）、失败不记录会话、下一帧重试。
  3. 打开已有文稿时面板滚到**底部**（`#pinnedToEnd()` 在空舞台上恒为真）。新增 `ScrollAnchor`：打开/切版本锚定顶部，提交新版本时保留原有的贴底行为。
  4. 「对照上一版」在没有基线时是个死控件（v1 无上一版；从聊天卡片打开任意版本也没有基线）。现在无基线时禁用；并新增 `#loadBaseline()`，打开第 N 版（N>1）后补取第 N−1 版，使**任意版本都能对照上一版**并显示段落增删统计。
  5. 只调用工具、没有正文的助手轮次在聊天里渲染成「（空消息）」——用 article 工具时每轮都会出现。改为折叠该行（保留虚拟列表槽位，`display:none`，不动索引数学）。
  6. **docx 嵌套列表被压平到左边距**（WPS 实测截图确认）：`numbering.xml` 只声明了 `ilvl=0`。改为两个 abstractNum 各声明 9 级，序号级 decimal/lowerLetter/lowerRoman 轮换、项目符号 •/◦/▪ 轮换，缩进 720×(depth+1)。
  7. docx/OOXML 的 ZIP 条目时间戳全为 0，解码出来是 `1980-00-00`（月 0 日 0，非法日期）。改写为 1980-01-01 的合法 DOS 日期，输出仍然逐字节确定。
  8. docx 正文字体写的是 `Noto Sans CJK SC`（只存在于 Linux），发给 Word 必然回退。改为 `宋体`（Windows 与 WPS 都有）。
  9. PDF/HTML 的列表项把单段正文包进 `<p>`，导致任务清单的 ☑ 和文字分两行、每项多出一段的行距。改为首段直接内联进 `<li>`，并补 `li > p` 的首尾边距归零。
  10. txt 导出的嵌套列表没有缩进，二级项和一级项看起来同级。改为续行按两空格逐级缩进。
- 新增回归测试：
  - `test/contract/pi-runtime-adapter.test.ts`：用 faux provider 跑一轮"只有工具调用"的助手轮次，把 adapter 发出的每个事件按 reducer+gateway 的方式组装成 `EventEnvelope`、JSON 往返后交给桌面端自己的 `validateEventEnvelope`。已验证：把 `#startedItem` 换回旧写法，这条用例立刻失败。
  - `test/unit/article.test.ts`：docx 九级列表声明与嵌套 `ilvl`、ZIP 合法日期、PDF HTML 单行列表项、txt 嵌套缩进。
  - `scripts/electron-smoke.mjs` + `src/desktop/main.ts`：smoke 现在在两个临时 home 里预置一篇两版文稿（`sessionId: "main"`），在 1920×1080 基准下打开文稿面板并断言：未点击即出现「文稿」入口、打开的是最新版、版本芯片 `v1,v2`、正文渲染出段落、`scrollTop === 0`、可对照上一版且摘要为 `+2 段`、对照模式留下被删段落、四个导出按钮齐全、工作区没有横向滚动条。导出按钮不点击（会拉起系统保存对话框）。
- 修改文件：`src/pi/pi-runtime-adapter.ts`、`src/desktop/renderer/{article-panel.ts,renderer.ts,styles.css}`、`src/desktop/main.ts`、`src/articles/{docx.ts,html.ts,plain.ts,zip-write.ts}`、`scripts/electron-smoke.mjs`、`test/contract/pi-runtime-adapter.test.ts`、`test/unit/article.test.ts`、memory-bank、`dist/**`。未改 `src/version.ts` 与 `package.json` 版本。
- 验证方式与结果：
  - `npm run check`：typecheck 通过，**252/252** 测试通过，production build 通过。
  - `npm run test:electron`：本机实跑通过（`Electron 43 smoke passed: 1920x1080, 1440x900 and 1180x720 …, the document panel with its version diff and four exports, …`）。
  - GUI 实机（主基准 `1920×1080`）：流式撰写→提交→版本 diff 全链路可见；新增段落脉冲动画经 CDP 逐帧采样确认真的在跑（opacity 0.348→1、位移 9.77px→0，约 460 ms，`power3.out`）；面板打开 `scrollTop=0`、八个版本芯片、对照模式留下被删段落。
  - 导出实机：docx 经 WPS 打开，标题/加粗/斜体/删除线/行内代码底色/超链接/表格边框与表头加粗/代码块/分隔线/有序与无序列表**含嵌套缩进**全部正确；PDF 经 `pdftoppm` 光栅化，中文可选可搜、表格与代码块正常、删除线存在、列表间距修复后紧凑。两者都通过 GUI 里的真实系统保存对话框实际落盘过一次（`已导出 …`），文件已从用户「下载」目录清理。txt 用例断言 + 人工比对。
- 当前状态：`dist/` 与源码一并提交，版本仍为 `0.1.27`，本次不发布。
- 遗留问题：见 `todo.md` 新增三条（网关重放的 transient 序号缺口、导出对话框无返回时状态停在「正在导出…」、WPS 的「缺失字体」提示）。

## 2026-09-22 — 长文文稿面板与导出（未升版本）

- 阶段目标：写长文时不把正文直接回进聊天，而是打开一个 Markdown 面板，多次更新同一份文稿、持续渲染并展示版本差异（带动画）；可导出 txt、md、docx、pdf。docx/pdf 保留富文本，txt 去掉 Markdown 标记。
- 完成内容：
  - `article` 工具与 `ArticleStore`：文稿在 `workspace/articles/<id>/`，每次有变化的写入是一个不可变版本，另有 `current.md`。聊天回执第一行是 `article <id> version N`。
  - 流式预览不把正文放进协议事件（64 KiB 上限，瞬时事件还会被丢掉）。事件只带元数据，面板用 `article.preview` / `article.get` 按片取回后渲染。
  - 面板：撰写中重绘草稿；新版本相对上一版做段落 diff，新增段脉冲（最多 16 段，只动透明度与位移，遵守 reduced-motion）。「对照上一版」留下被删段落。版本芯片可回看。工具回执在聊天里变成「打开文稿」卡片。
  - 导出在 Electron 主进程：txt 纯文本、md 原文、docx 为自写 OOXML、pdf 为隐藏沙箱窗口的 `printToPDF`。无新依赖。
  - 内置 skill `article-canvas` 要求模型把长文交给该工具，聊天只留一两句。
  - `document` 抽取工具原先没有策略分类，`ask_risky` 下每次都会问。现归为 `fs.read`。`article` 归为 `fs.write` 且风险原因为空，默认模式不逐次询问；`ask_all` 仍会问。
- 修改文件：`src/articles/**`、`src/desktop/article-export.ts`、`src/desktop/renderer/article-panel.ts` 及 renderer/main/preload/ipc/styles/motion、`src/pi/pi-runtime-adapter.ts`、`src/application/agent-application.ts`、`src/daemon/daemon.ts`、`src/policy/policy.ts`、`src/domain/runtime.ts`、`src/desktop/validation.ts`、`src/ui/shared/activity.ts`、`bundled-skills/article-canvas/SKILL.md`、`test/unit/{article.test.ts,policy-approval.test.ts}`、`test/integration/daemon.test.ts`、memory-bank、`dist/**`。未改 `src/version.ts` 与 `package.json` 版本。未纳入无关的 `refer/`。
- 验证方式与结果：
  - `node_modules/.bin/tsc --noEmit` 通过。
  - `npm test` 等价的 `tsx --test test/**/*.test.ts`：247 项全部通过（含文稿 diff/纯文本/html/docx/存储/预览、策略、渲染器模块图、daemon 工具列表）。
  - 本机没有 `xvfb-run`，没有跑 Electron smoke，也没有在真实窗口里点过面板和导出。布局上面板默认隐藏，避免 1920×1080 smoke 因多一列而溢出。
- 当前状态：`npm run build` 已通过，`dist/` 与源码一并提交。版本仍是 `0.1.27`，本次不发布。
- 遗留问题：TUI 没有渲染面板；`ask_all` 下每次写入仍会询问；已打开的会话要等新会话或重启才看得到 `article-canvas` skill。见 `todo.md`。

## 2026-09-14 — 本机索引面板不再"一直扫描中"（`0.1.27`）

- 阶段目标：用户反馈右侧本机索引一直显示"扫描中"，也没有进度条。
- 根因（用 aegis-search 0.2.1 真实二进制经管道实测，而非推测）：
  - CLI `index --json` 依次输出 `scanning`(total=0) → `comparing`(total=0) → `indexing`(total=N) → `done`，逐行实时刷新（排除了管道缓冲）。**扫描、比对两段各只输出一行，全程无计数**；`/usr` 5.2 万文件仅扫描就 9–11 秒，更大的目录或慢盘会持续数分钟。旧面板这段时间只有"扫描中 · 正在扫描目录…"与空进度条，且默认每 30 分钟重扫一次就再来一遍。
  - 无变化的增量扫描输出 `total=0, skipped=N`，旧面板结束后显示"空闲 · 尚未开始"加空进度条，像是从未运行。
  - 已排除：符号链接环（CLI 不跟随，117 ms 结束）、与另一个索引进程共用索引/指纹库时的锁等待（无阻塞）、事件丢失（`indexing.status` 是 durable 事件，网关不丢弃）。
- 完成内容：
  - 领域 `IndexingStatus`：新增 `comparing` 阶段与 `lastPass`（完成时间、耗时、处理/未变化/失败数），下一次扫描开始后仍保留。
  - `IndexService`：映射 `comparing`；`done` 记录与干净退出都能结束扫描但只记录一次；新扫描开始清掉 `finishedAt`、保留 `lastPass`。
  - GUI：展示规则抽成纯函数 `src/desktop/renderer/indexing-view.ts`（`formatElapsed` 同时移入并补小时档，运行状态指示器复用）；扫描/比对/无待索引文件时 `data-progress="indeterminate"`，进度条复用 `activity-travel` 动效（reduced-motion 下只保留着色轨道）、去掉 `aria-valuenow`，每秒刷新"已用时"；超过 60 秒说明"期间没有逐个文件的进度"；有上次结果时注明"上次完成于 …，此前的索引仍可搜索"；完成后显示"已是最新"、满格进度条、本次更新/未变化/失败统计与用时。有总数时仍为真实百分比，"跳过"改称"未变化"。
- 修改文件：`src/domain/indexing.ts`、`src/indexing/index-service.ts`、`src/desktop/renderer/{indexing-view.ts(新),renderer.ts,styles.css}`、`test/unit/{index-service.test.ts,desktop-indexing-view.test.ts(新)}`、`src/version.ts`、`package.json`、`package-lock.json`（仅版本号）、memory-bank、`dist/**`。
- 验证方式与结果：
  - 针对性测试：`index-service` 7 项（新增：以真实 CLI 输出回放的"无变化扫描"用例，覆盖 `comparing` 阶段、`lastPass`、完成只记录一次、重扫期间保留上次结果）、`desktop-indexing-view` 5 项、渲染器模块图 2 项，全部通过。
  - 端到端（构建后的 daemon + 真实 aegis-search 二进制，临时 `HOME` 隔离共享索引，索引 `/usr`、间隔 1 分钟，协议客户端记录全部 `indexing.status`）：`scanning`(9.1 s) → `comparing` → `indexing 1/1` → `idle` 记录 `lastPass{processed:1,durationMs:9865}`；60 秒后重扫 `scanning` 期间 `lastPass` 保留 → `comparing` → `indexing total=0 skipped=1` → `idle`，`lastPass` 更新为 `{processed:0,skipped:1}`。
  - GUI（`1920×1080`，桌面端连接上述真实 daemon，dist 临时插桩截图后已 `npm run build` 覆盖）："扫描中 · 正在扫描目录 · 已用时 2 秒"，进度条 `animation=activity-travel`、无 `aria-valuenow`，备注"上次完成于 03:46 PM，此前的索引仍可搜索"；完成后"已是最新 · 没有变化 · 已检查 1 个文件"，满格、`aria-valuenow=100`，备注含用时与下次检查时间。截图人工复核无溢出。
- 完整检查：`npm run typecheck` 通过；`npm test` 240 项中 238 通过，失败的 2 项仍是本机 MCP fixture 冷启动超时（`daemon.test.ts`、`mcp-manager.test.ts`，未改动 HEAD 同样失败）；`npm run build` 通过；`git diff --check` 通过。
- 发布与远端复验（`v0.1.27`）：提交 `19f506a` 推送 `main`；CI run `34820088146`（Check + Tag and release）与 ARM64 run `34820088120` 成功——ARM64 上 240 项 0 失败、Electron smoke 通过。annotated tag `v0.1.27` 指向 `19f506a`，Release run `34820428437` 四个 job 全部成功；Release 非 draft/prerelease，12 项资产均带架构标签。下载 x64 overlay 实测 `sha256sum --check` 通过，manifest `appVersion 0.1.27 / electron 43.3.0 / x64`，包内 `app.asar` 含 `PSPORE_VERSION = "0.1.27"`、`presentIndexing`、"正在比对文件变化"、"此前的索引仍可搜索"、`lastPass`，以及 `0.1.26` 的 `skills.catalog`。
- 当前状态：已发布并远端复验。
- 遗留问题：CLI 扫描阶段仍无计数（需上游改动）；并发实测发现与桌面版共用指纹库时可能互相清除条目（待上游确认）；均见 `todo.md`。

## 2026-09-14 — 用户本地 skills 进入会话（`0.1.26`）

- 阶段目标：用户问"查看你的skills"时 agent 只列出内置的 `aegis-search`、`doc-extract`，看不到用户早已放进 `~/.pspore/workspace/skills/ccb-mail/` 的邮件技能套件，只能靠 shell 翻目录"发现"。修好并发布新版。
- 根因（两层）：
  1. `ExtensionManager.skillPaths()` 只返回 staging 信任安装的 skill 与 bundled 链接，而 adapter 以 `noSkills: true` 关闭了 Pi 自带目录发现——用户直接放进 `workspace/skills/` 的目录**从未**交给 Pi。
  2. 即使交给 Pi，Pi 的加载器遇到 frontmatter 不是合法 YAML（中文描述里未加引号的 `: `，实测 `description: 发送邮件: 支持附件` 即触发）或缺 `description` 时会**静默丢弃**，只留一条无人看到的 diagnostic。
- 完成内容：
  - 新增 `src/plugins/workspace-skills.ts`：按 Pi 的发现规则扫描（含 `SKILL.md` 的目录即 skill；否则向下最多 3 层；根目录 `.md` 需 frontmatter 带 description；跳过点目录、`node_modules`、bundled 链接与带 `.pspore-bundled.json` 的旧副本；realpath 防环；128 个 / 256 KiB 上限）。frontmatter 先用 Pi 导出的 `parseFrontmatter`，失败再逐行读取；缺描述时用首个标题 + 首段（CJK 换行不插空格）。读不了的给出原因（非 UTF-8、超限、`skill.md` 大小写、只有 `SKILL_*.md`、悬空链接）。
  - `ExtensionManager.sessionSkills()` / `skillCatalog()`；adapter 新增 `createSkills`，经 Pi `skillsOverride` 注入，同名时 installed/bundled 优先（Pi 同款 collision diagnostic）。每次 session factory 都重新扫描，运行中新增的 skill 在新会话即可见。
  - 新命令 `skills.catalog`：CLI `pspore skills` 改用它（help 文案同步）、TUI `/skills` 显示来源/状态/原因、GUI 集成页新增「Skills · N」chips 与「未加载 Skill」条目；desktop IPC 白名单加入该 action。旧 `skills.list` 不变。
  - 安全补偿：policy 把 `edit` 写入 `<workspace>/skills/**` 标为风险（`ask_risky` 下需审批），读取与在该目录跑 shell 不受影响，维持"模型生成的 skill 不得自动加载"的设计约束。
  - Electron smoke 在两个临时 home 预置一个 YAML 不合法的本地 skill 与一个只有子文档的目录，新增断言：两者分别出现在「Skills」与「未加载 Skill」中，且 skill 不被算作内置工具。
  - 文档：README（英文）、`docs/project-overview.md`、`docs/detailed-design.md` §10.2、memory-bank 模块/架构/导航/需求/待办。
  - 版本 `0.1.25 → 0.1.26`（PATCH）。
- 修改文件：`src/plugins/{workspace-skills.ts(新),extension-manager.ts,types.ts}`、`src/pi/pi-runtime-adapter.ts`、`src/daemon/daemon.ts`、`src/application/agent-application.ts`、`src/policy/policy.ts`、`src/cli/main.ts`、`src/ui/tui/tui-app.ts`、`src/desktop/{ipc-contract.ts,main.ts}`、`src/desktop/renderer/renderer.ts`、`scripts/electron-smoke.mjs`、`src/version.ts`、`package.json`、`package-lock.json`（仅版本号）、`test/unit/{workspace-skills.test.ts(新),policy-approval.test.ts,desktop-ipc-validation.test.ts}`、`test/integration/{extension-manager,daemon}.test.ts`、`test/contract/pi-runtime-adapter.test.ts`、README/docs、`dist/**`。
- 验证方式与结果：
  - 针对性测试：workspace-skills 7 项、policy/IPC 12 项、extension-manager 5 项、adapter skill 契约 2 项（含 XML 转义、`disable-model-invocation`、同名冲突）、daemon `skills.catalog` 协议用例，全部通过。
  - `npm run typecheck` 通过；`npm test` 234 项中 233 通过，唯一失败为 todo 中已记录的 MCP `-32001 Request timed out` 抖动用例（两轮分别落在 `daemon.test.ts` 与 `mcp-manager.test.ts`，在**未改动的 HEAD worktree 上同样失败**；实测 fixture `node --import tsx` 冷启动 2.04 s，已超过用例的 2 s 请求超时）；`npm run build` 通过。本地 `node_modules` 缺 lockfile 中已有的 `pdfjs-dist`，以 `npm install --no-save --ignore-scripts` 补回（lockfile 校验和不变），PDF 用例随后通过。
  - 端到端（构建产物）：本机没有 DeepSeek 凭据（`~/.pspore/credentials/` 为空），改用真实 daemon + 真实 Pi adapter 指向本地 OpenAI 兼容 mock，抓取实际发出的系统提示词。修复后 `<available_skills>` 含 `aegis-search`、`doc-extract`、`ccb-mail`（YAML 不合法的描述原样保留）、`weekly-report`（无 frontmatter，描述"周报助手 — 根据本周会议纪要生成周报并发给部门负责人。"）；只有 `SKILL_DRAFT.md` 的 `half-done` 在 `pspore skills` 中为 `skipped` 并说明原因。**对照组**（未改动 HEAD 的 dist，同一场景）只发出 `aegis-search`、`doc-extract` 两个——与用户截图症状一致。
  - GUI（主基准 `1920×1080`）：本机无 `xvfb-run`，经 X 转发显示运行 `npm run test:electron`，完整 smoke 因 2–3 s 时序等待超时失败（设置弹层关闭 / 重连遮罩），**未改动的 HEAD 在同一环境同样失败**，判定为环境问题；Chromium headless Ozone 后端直接 SIGSEGV，私有解包的 Xvfb 需要 `/usr/bin/xkbcomp` 无法使用。改为在 dist 临时插桩（随后 `npm run build` 覆盖，已确认无残留）截取集成页：「Skills · 3 · 新会话可用」列出 aegis-search / doc-extract / smoke-mail，「未加载 Skill · smoke-draft · 本地 · 已跳过」附原因与路径，换行正常无溢出。完整 smoke（含新断言）由 CI ARM64 job 在发版前执行。
- 发布与远端复验（`v0.1.26`）：提交 `3bca7fd` 推送 `main`；CI run `34817507104`（Check + Tag and release）与 ARM64 run `34817507029` 均成功——ARM64 上 234 项测试 0 失败，`Electron 43 smoke passed: 1920x1080, 1440x900 and 1180x720 …`（含本轮新增的 skill 断言）。annotated tag `v0.1.26` 指向 `3bca7fd`，Release run `34817835086` 四个 job 全部成功。Release 非 draft/prerelease、12 项资产带架构标签；下载 `pspore-desktop-0.1.26-linux-x64-overlay.zip` 实测 `sha256sum --check` 通过，manifest 为 `appVersion 0.1.26 / electron 43.3.0 / x64`，包内 `app.asar` 含 `PSPORE_VERSION = "0.1.26"`、`skills.catalog`、`scanWorkspaceSkills`、policy 新风险文案与「未加载 Skill」。
- 当前状态：已发布并远端复验。
- 遗留问题：已存在会话不热加载运行中新增的 skill（新会话或服务重启后可见）；本机 MCP 用例超时与 Electron smoke 时序问题；均见 `todo.md`。

## 2026-09-09 — 窗口缩放不重排、发布不再经过制品存储

- 阶段目标：修掉"缩放窗口时内容不跟着变"，并根治发布被 GitHub Actions 制品配额卡死的问题。
- **窗口缩放不重排（根因）**：转录区是变高虚拟列表，`transcriptState.heights` 里每一条高度都是按**当时的宽度**测出来的。而 resize 只调 `syncResponsivePanels`，它在断点未变时直接 early-return——**同一断点内拖动窗口，转录区既不重新测量也不重绘**，间隔条继续按旧布局撑着，内容看起来就不跟着窗口走。
  - 修法：resize 后防抖 120ms，丢弃高度索引并重绘。同时清 `messageSource`——渲染只在消息变化时才 `heights.sync()`，一个从未 sync 的新索引里一条目都没有，`totalSize()` 归零会把转录区直接打空（实测 scrollHeight 181884 → 546，改对后为 182054）。
  - 新增验收：在**同一断点内**缩放（1920→1700，面板不动），断言宽度确实变小、`panelsUnchanged`、且 `scrollHeight` 发生变化。这正是原有 smoke 完全没覆盖的情况——它只测跨断点的缩小。
- **发布改为直传 Release（根治配额）**：
  - 真因不是"账面滞后"。GitHub Free 私有仓库 Actions 存储额度 500 MB，而 9-08 清理后仍有 844 MB（aegis-searcher 436 + pSpore 408），所以 24 小时后重跑照样被拒。已把两个仓库的未过期制品全部清空（15 个 / 844 MB → 0）。
  - `release.yml`：`validate-release` 先建**草稿** Release；x64 与 ARM64 各自把 6 个资产带标签直传草稿；`publish-release` 从草稿下载、逐个核对 SHA-256 与架构，再 `gh release edit --draft=false` 转正。制品存储占用降为 0，而"两架构都验证通过才对外可见"的性质由草稿保留。
  - `package-arm64.yml`：新增 `release_tag` 输入。有它就传草稿，没有就保持原来的预览件行为（`main` 推送的预览不受影响）。
- **预览件不再能否决 ARM64 的结论**：`v0.1.23` 首次推送后，CI 停在"Wait for the native ARM64 build"，而 ARM64 run 是在**最后一步** `Upload ARM64 CI packages` 挂的——`Artifact storage quota has been hit`。构建、`npm run check`、Electron smoke 全部已经通过，只是一个给人下载用的便利件传不上去，整个 run 就判失败，于是 tag 打不出来、版发不了。
  - 这条路径正是上面刻意没动的**预览**路径（`main` 推送，`release_tag == ''`），发布路径已经不碰制品了。
  - 修法：给该步骤加 `continue-on-error: true`——run 的结论应该由构建和 smoke 决定，不该由一个便利上传决定；同时把预览件保留期从 14 天缩到 2 天（单个约 400 MB，一周攒下来必然再次撞满 500 MB 额度）。
  - 注意：清理后 API 查到的未过期制品是 **0 字节 / 10 个（均已过期）**，但配额仍在拒绝上传——GitHub 的用量按 6~12 小时重算，账面确实滞后。这次不再依赖它恢复。
  - 资产标签在**上传时**带上：`gh release edit` 无法附加标签，而在 publish 阶段为了加标签重传 800 MB 会把刚省下的流量又还回去。
- **ARM64 job 一直在 dash 里跑 bash 脚本（长期潜伏）**：`v0.1.23` 的 Release run 里 x64 的 6 个资产已经进了草稿，ARM64 在 `Upload ARM64 assets to the draft release` 挂掉，`exit 2`。原因是该 job 跑在 `ubuntu:20.04` **容器**里，runner 给的默认 shell 是 `sh -e {0}`（dash），不是 bash——本仓库其他 job 都直接跑在 runner 上，所以只有它踩到。
  - 直接症状：新步骤第一行 `set -euo pipefail`，dash 不支持 `-o pipefail`。
  - 顺带查出的老问题：打包步骤里的 `if [[ -n "$EXPECTED_VERSION" && ... ]]` 在 dash 里是 `[[: not found`，返回非零 → `if` 判假 → 整个版本一致性校验**从写下那天起就没生效过**，而且 `set -e` 对 `if` 条件不生效，所以一直静默。
  - 修法：给该 job 加 `defaults: run: shell: bash`（容器里确有 bash——打包步骤本来就用 `bash scripts/package-desktop.sh` 跑通过）。`test/unit/version.test.ts` 增加断言锁住这一条。
- **容器里没有 `gh`**：改成 bash 之后 `v0.1.24` 又在同一步挂了，但这次报的是真错误——`gh: command not found`，exit 127。`gh` 是 **runner 宿主机**预装的；x64 job 直接跑在 runner 上所以能用，ARM64 跑在容器里就没有。
  - 修法：release 路径（`release_tag != ''`）在上传前装一份**版本钉死**的 `gh 2.100.0`（`linux_arm64` tarball，静态链接的 aarch64 ELF，与容器 glibc 2.31 无关；URL、包内路径 `gh_.../bin/gh`、架构均已本地实测核对）。预览路径不受影响，不多这一次下载。
  - 同时给 `gh release upload` 加 `--repo "$GITHUB_REPOSITORY"`：checkout 出来的工作区属于 `pspore-builder`，而这一步以 root 运行，让 gh 走 git 去解析仓库有 dubious-ownership 的风险，直接指定就绕开整类问题。
  - apt 安装列表加 `curl`（此前该 job 不需要它）。
- **每修一次为什么就进一个补丁号**：本地 reusable workflow 按**调用方的 ref** 解析，`v0.1.23` / `v0.1.24` 指向的提交里都是当时那份坏的 `package-arm64.yml`，重跑必然重蹈覆辙；而移动或删除已推送的 tag 属于破坏性操作。所以 `0.1.23 → 0.1.24 → 0.1.25` 各对应一次修复。`v0.1.22`、`v0.1.23`、`v0.1.24` 都留下了废弃 tag，其中后两个各带一个含 6 个 x64 资产的**草稿** Release（未发布、对外不可见）。
- 修改文件：`src/desktop/renderer/renderer.ts`、`src/desktop/main.ts`、`.github/workflows/{release,package-arm64}.yml`、`test/unit/version.test.ts`、`memory-bank/*`、`dist/**`
- 验证方式与结果：
  - `npm run check`：typecheck 通过；223 项全通过；build 通过。
  - `npm run test:electron`（Xvfb，**主基准 1920×1080**）：通过。同断点缩放实测 `{beforeWidth:1220, afterWidth:1066, beforeScrollHeight:181884, afterScrollHeight:182054, panelsUnchanged:true}`。
  - workflow 改造由 `test/unit/version.test.ts` 断言覆盖：release 路径不得出现任何 `upload-artifact`/`download-artifact`，必须是"建草稿 → 上传 → 校验 → undraft"，且预览路径仍走制品、永不 `gh release create`。
- 发布与远端复验（`v0.1.25`，Release run `34321497458`）：
  - Release 非 draft、非 prerelease，**12 项资产**，两架构各 6 项且标签齐全；overlay 为 38.2 MB / 37.9 MB（x64 / arm64），仍在 50 MB 以内。
  - 下载 `pspore-desktop-0.1.25-linux-x64-overlay.zip` 实测：`sha256sum --check` 通过；`overlay-manifest.json` 为 `appVersion 0.1.25` / `electron 43.3.0` / `x64`；包内 `app.asar` 含 `PSPORE_VERSION = "0.1.25"` 与本轮全部新代码（`scheduleResizeReflow`、`run-activity`、`tools.list`、`session.delete`、`listTime`）。
  - **本次发布占用的 Actions 制品存储为 0**：仓库现存 10 个制品全部已过期、未过期用量 0 字节，且发布 run 未产生任何制品。草稿路径达成设计目标。
- 收尾清理：删除废弃 tag `v0.1.22`/`v0.1.23`/`v0.1.24`（三者指向的提交均已在 `main` 上，删 tag 不丢历史，已逐个 `merge-base --is-ancestor` 核对）与 `v0.1.23`/`v0.1.24` 两个草稿 Release（只含被 `0.1.25` 取代的 x64 资产）。远端现只剩 `v0.1.25` 及历史正式版本。
- 当前状态：完成、已发布、已远端复验；`dist/` 已同步。
- 遗留问题：见 `todo.md`。

## 2026-09-08 — 会话列表排序与时间、内置工具可见、运行状态指示

- 阶段目标：用户提的五点——新会话排到上面、展示会话时间、队列消息"卡住"、集成页展示已安装 skills 与内置 tools、用不同 loading 区分卡住与等待工具。
- 完成内容：
  - **会话按创建时间倒序**：`presentSessions` 不再把 `main` 钉在顶部——在任何有多个会话的 home 里它都是最老的那个，钉顶等于让新建会话永远沉在下面。没有 catalog 记录（因而没有创建时间）的会话排在最后，而不是因为空字符串跳到倒序首位。
  - **会话行显示时间**：新增 `listTime()`，按"离现在多远"选择精度——今天 `14:32`、今年 `08-10`、更早 `2025-08-10`，narrow 列里不会两行歧义。
  - **内置工具进集成页**：新增 `tools.list` 命令。工具列表取自守护进程交给运行时的**同一份数组**（`daemon.ts` 的 `tools`），不另抄一份，避免展示与实际能力漂移。渲染为 chips（15 个短标识符，逐行排会把面板撑成一列近空行）。
  - **运行状态指示器**：转录区下方新增一行，四种状态各自的标记与动画——等待批准（琥珀脉冲，**不动就永远不动**）、执行 `<工具名>`（横向滑动条，活儿在屏幕外）、生成回复中（稳定闪烁）、等待模型响应（旋转 spinner）。超过 2 秒才显示"已 N 秒/N 分"。`prefers-reduced-motion` 下停用动画。
- **关于"队列消息卡住"的结论：不是队列 bug**。用 `deepseek-v4-flash` 真机实测——运行中 3.0s 插入、5.0s 第一轮结束即被排空、5.8s 答完；10 轮不同时序的竞态测试 0/10 滞留。查证 Pi：agent-loop 在回合结束会排空 follow-up 队列，队列消息真正开始时会发 `queue_update` 清掉界面显示，两条链路都通。曾怀疑自动压缩窗口（它挂在 `prompt()` 的 `.then()` 里、在 loop 排空之后），但 Pi 的 `compact()` 不置 `_isAgentRunActive`，那期间 `isStreaming` 为 false、消息走正常 prompt，假设不成立。用户补充"消息 pop 出来了但界面没动静"后定死了根因：`hasStreaming = Boolean(streaming || thinking)`，**没有文字就什么都不画**——等首 token 和整个工具执行期间转录区一片空白，看起来像死了。运行状态指示器即为其修复。
- **顺带修掉的既有缺陷**：`renderApproval` 每次渲染都 `replaceChildren` 重建按钮，销毁掉持有焦点的那个，而重新聚焦只在请求 id 变化时才做——审批弹层开着时任何别处的重绘都会把焦点悄悄丢回 document。改为只在请求变化时重建。这解释了此前被当作"时序竞态"的 smoke 偶发失败。
- 修改文件：
  - `src/ui/shared/presentation.ts`（排序、`listTime`、`SessionListItem.createdAt`）
  - `src/application/agent-application.ts`、`src/daemon/daemon.ts`（`tools.list` 与 `builtinTools`）
  - `src/desktop/ipc-contract.ts`（`tools.list` 进白名单与映射）
  - `src/desktop/renderer/{renderer.ts,index.html,styles.css}`
  - `src/desktop/main.ts`、`src/desktop/smoke-fixture.ts`（新增断言与 fixture 修正）
  - `dist/**`（构建产物同步）
- 验证方式与结果：
  - `npm run check`：typecheck 通过；223 项全部通过 / 0 失败 / 0 skipped；build 通过。
  - `npm run test:electron`（Xvfb，**主基准 1920×1080**）：通过。新增断言实测值——会话栏 `rootOrder=["session-later","main"]`、`times=["08-10","08-10"]`；运行状态 `toolPhase="tool"`、`toolLabel="执行 shell"`、`streamingPhase="streaming"`、`hiddenWhenIdle=true`；集成页列出全部 15 个内置工具与已安装 skill。人工复核截图确认指示器在转录区下方显示「生成回复中」、顶栏同步 RUNNING。
  - 真实模型端到端：临时 home 配 `deepseek/deepseek-v4-flash`（经 CLI `config set` + `config key` 正规路径，手改 config.json 不会生成 `state/pi/models.json`，会导致 preflight 失败）。
- 顺带修正的 smoke fixture 失真：工具事件缺 `toolCallId`，导致 started/completed 用 `event.id` 回落成不同 id、活动永远显示 running；主会话状态写死 `idle` 却同时在流式输出。
- 当前状态：完成并验证；`dist/` 已同步。
- 遗留问题：见 `todo.md`。

## 2026-09-08 — 发行包瘦身：overlay 72.3 → 38.2 MB

- 阶段目标：用户反馈 overlay 超过 50 MB。定位真实构成并回收其中不该进包的部分。
- 实测构成（v0.1.21 overlay 共 72.2 MB，压缩后）：`app.asar` 32.4 MB、aegis-search 及其依赖库 20.2 MB、`@napi-rs/canvas` 13.7 MB、clipboard 各平台原生库 5.5 MB。`app.asar` 内部按 gzip 估算：source map 11.3 MB、其余依赖代码 11.3 MB、pdfjs 用不到的部分 2.6 MB、其他厂商 SDK 2.2 MB、pdfjs 必需部分 2.1 MB、gsap 副本 1.1 MB、自有 dist 代码 0.3 MB。
- 完成内容（全部在 `electron-builder.yml` 的 `files` 排除规则里，不动业务代码）：
  - **source map**：未压缩 65 MB，其中 64 MB 来自依赖、自有代码只占 1 MB。生产环境没有任何东西读它。
  - **`@napi-rs/canvas`**：pdfjs 的 optionalDependency，34 MB 预编译 Skia。抽取只调 `getTextContent()`，实测移除后中文 PDF 照常抽出，只多两条 rendering polyfill 警告。
  - **clipboard 非 Linux 平台原生库**：darwin/win32/riscv64。两个 Linux 架构都保留——arm64 包在独立 runner 上产出，本机验证不了，为省 0.6 MB 冒险不划算。
  - **pdfjs 用不到的部分**：非 legacy 的重复构建、浏览器查看器、wasm、图像解码器、sandbox、min 版。逐文件试出必需集只有 `legacy/build/pdf.mjs`、`legacy/build/pdf.worker.mjs`（去掉会报 `Setting up fake worker failed`，且必须是非 min 版）、`cmaps/`、`standard_fonts/`。
  - **gsap**：`motion.ts` 只有 `import type`，编译后擦除；运行时加载的是 `copy-desktop-assets.mjs` vendor 进 dist 的那份。同时把它从 `dependencies` 移到 `devDependencies`，`npm install -g p-spore` 也不再白下 6 MB。
  - 顺带修掉 Electron smoke 的一个既有竞态：渲染器把审批弹层标成 visible 后，焦点在**下一帧**才移到「拒绝」按钮，而 smoke 等的是前者、断言的是后者。机器负载高时 rAF 迟到就会假失败。改为直接等待被断言的条件本身。
- 修改文件：`electron-builder.yml`、`package.json` / `package-lock.json`、`src/desktop/main.ts`、`src/version.ts`、`memory-bank/*`、`dist/**`
- 验证方式与结果：
  - overlay `72,295,803` → `38,201,393` 字节（**-47%**），比引入 PDF 之前的 52.1 MB 还小 14 MB；全量包 177.6 → 163.7 MB。
  - 逐项确认排除生效且必需文件仍在：asar 250.1 → 126.1 MB，node_modules 194.9 → 72.0 MB，pdfjs 34.4 → 6.5 MB；`pdf.mjs`/`pdf.worker.mjs`/`cmaps`/`standard_fonts`/两个 Linux clipboard 库/`dist` 内 vendor 版 gsap 全部在位。
  - **打包后实测**：用打包出的 Electron 运行时从 asar 内抽取，中文 CID 字体 PDF、docx、doc、ppt、GB18030 文本全部正确；打包版 GUI 完整 smoke 通过（connected、1920×1080、双主题、`focusLabel='拒绝'`、IPC 白名单拒绝生效）；`aegis-search` 二进制可执行。
  - `npm run check`：223 项全通过（本次本机成功拉到 aegis-search 二进制，此前 skip 的 4 条排序用例也真实跑了）；`npm run test:electron` 通过。
- 当前状态：完成并验证；`dist/` 已同步。
- 遗留问题：见 `todo.md`。

## 2026-09-08 — 通用文档正文抽取

- 阶段目标：让 pSpore 能读用户自己的文档（pdf / ppt·pptx / doc·docx / xls·xlsx / 各类文本），补上"总结 .docx"这条一直走不通的路。
- 完成内容：
  - 新增 `src/documents/`，`extractDocument()` 为唯一入口。**格式一律按文件头字节判断，不看扩展名**——WPS 会用自己的扩展名存标准格式，邮件附件常丢扩展名，`.txt` 里放 docx 也很常见。
    - `zip.ts` + `ooxml.ts`：docx/xlsx/pptx，Node 内置 `zlib`，零依赖。xlsx 走共享字符串表，公式取缓存值，空行略过；幻灯片按数字序排（`slide10` 不能排到 `slide2` 前面）。
    - `ole.ts` + `legacy-office.ts`：复合文档容器 + doc（FIB 与分片表）、xls（BIFF 记录与 SST）、ppt（记录树与文本原子），同样零依赖。
    - `pdf.ts`：`pdfjs-dist@6.3.289`（用户批准的新增生产依赖）。中文 PDF 普遍用 Type0/CID 字体，必须带上 `cmaps/` 里的预定义 CMap 才能正确解码，自己实现极易抽出乱码——这是唯一引入依赖的地方。
    - `plain-text.ts`：BOM → 严格 UTF-8 → GB18030 的编码嗅探。Windows/WPS 存的中文 txt 基本都是 GB18030，按 UTF-8 读会整篇变成替换字符。
  - 对模型暴露为固定工具 `document`（`path`/`offset`/`limit`，单次默认 30000 字符，返回头写明 `characters: A-B of TOTAL` 与下一段的 `offset`）。
  - 新增内置 skill `bundled-skills/doc-extract/`：说明何时用、输出形态、扫描件 PDF 抽不出文字要如实说明、WPS 私有格式怎么办。
  - `read` 的二进制拒绝消息改为指向 `document` 工具；`aegis-search` skill 同步更新（升到 `0.2.2`），检索到 pdf/docx 时不再引导去 `read`。
  - WPS 私有 `.wps`/`.et`/`.dps` 按用户意见不支持，命中时明确提示另存为 OOXML。
- 修改文件：
  - 新增 `src/documents/{extract,errors,zip,ooxml,ole,legacy-office,pdf,plain-text}.ts`
  - `src/tools/core-tools.ts`、`bundled-skills/doc-extract/SKILL.md`（新增）、`bundled-skills/aegis-search/SKILL.md`
  - `test/fixtures/documents.ts`（新增）、`test/unit/document-extract.test.ts`（新增）、`test/integration/core-tools.test.ts`、`test/integration/daemon.test.ts`
  - `package.json` / `package-lock.json`、`memory-bank/*`、`dist/**`
- 验证方式与结果：
  - `npm run check`：typecheck 通过；223 项、219 通过 / 0 失败 / 4 skipped；build 通过。新增 12 条抽取用例，fixture 由 `test/fixtures/documents.ts` 现场构造，不提交二进制样本。
  - **对真实产出物交叉验证**（开发期，非提交内容）：`.xls` 用 Python `xlwt` 生成真实 BIFF8 文件读通；CFB fixture 用独立实现 `olefile` 反向校验；中文 PDF 用 `reportlab` 以 `STSong-Light` + `UniGB-UCS2-H` 预定义 CMap 生成，抽取结果与 `pdftotext` 逐字一致。
  - **打包后实测**：`bash scripts/package-desktop.sh 0.1.20` 后，用打包出的 Electron 运行时从 `app.asar` 内加载 `dist/documents/extract.js`，pdf/docx/xls/doc/ppt/gbk-txt 六种全部正确抽出中文——这是最大的打包风险（pdfjs 及其 169 个 cmap、16 个字体能否从 asar 读到），已证实可用。
  - 独立 SEA CLI 二进制体积仍为 140M（未变），确认 esbuild 没有把 pdfjs 打进去；该形态下 PDF 会抛明确的降级错误，其余格式不受影响。
  - `npm run test:electron`（Xvfb，主基准 1920×1080）：通过。
- 发布：`v0.1.21`。CI `34182242711`、ARM64 preview `34182242698` 与 Release `34182501782` 全部成功，12 项资产已发布（<https://github.com/advnljs/pSpore/releases/tag/v0.1.21>）。
  - 远端复验：下载 x64 全量包，SHA-256 校验通过；用**发行包自带的 Electron 运行时**从其 `app.asar` 内加载抽取模块，9 个样本全部正确——中文 CID 字体 PDF、纯 ASCII PDF、docx、xlsx、pptx、doc、xls、ppt、GB18030 文本。包内确认 `doc-extract` skill 已随发行版携带，pdfjs 的 169 个 cmap 齐全。
- 当前状态：完成、已验证并随 `v0.1.21` 发布；`dist/` 已同步。
- 遗留问题：见 `todo.md`。

## 2026-09-08 — 二进制内容导致桌面端被永久锁死

- 阶段目标：修掉用户截图里的 `kernel state.sessions.<id>.messages[2].text must be a bounded string`。
- 根因：守护进程的 `boundPublishedText` 只裁长度，从不清理 `\u0000`；而客户端的 `boundedString` 对任何含 NUL 的字符串一律拒绝，且拒的是**整份权威快照**。用户让模型总结 `.docx`，`read` 工具把这个 ZIP 容器按 UTF-8 解码，NUL 进入 transcript → 进入快照 → 每次重连都重放同一份被拒的快照，桌面端再也连不上。已用脚本精确复现出与截图逐字一致的报错。
- 完成内容：
  - `boundPublishedText` 把 NUL 替换成 `\uFFFD`（替换而非删除，读者能看出这里原本有东西；长度不变，不会把字符串顶回上限之上；未命中时保持原引用，不破坏上层的结构共享）。这是唯一的发布收口——hello 快照、事件广播、命令响应都走 `boundPublishedValue`，因此一处修好覆盖全部通道，且对已经写进 JSONL 的历史会话同样生效。
  - `read` 工具遇到含 NUL 的文件直接报 `Not a UTF-8 text file`，不再把二进制容器的乱码塞进上下文——这既是本次 NUL 的来源，本身也是缺陷（模型拿到几百行 mojibake 什么也总结不出来）。
  - `bundled-skills/aegis-search/SKILL.md` 相应更正并升到 `0.2.1`：检索结果里的 `pdf/docx/xlsx` 不能直接 `read`，多数问题用 `snippet` 就能回答。
- 修改文件：
  - `src/protocol/limits.ts`、`src/tools/core-tools.ts`、`bundled-skills/aegis-search/SKILL.md`
  - `test/unit/protocol-limits.test.ts`、`test/integration/core-tools.test.ts`、`test/integration/daemon.test.ts`
  - `package.json` / `package-lock.json` / `src/version.ts`、`dist/**`
- 验证方式与结果：
  - `npm run check`：typecheck 通过；211 项、207 通过 / 0 失败 / 4 skipped；build 通过。
  - 新增三条回归用例，并**实测反向验证**：把 `limits.ts` 的清理改回原样后，三条全部失败——其中 daemon 端到端那条是 5 秒超时失败，正是"桌面端永远连不上"的原状。恢复修改后全部通过。
  - `npm run test:electron`（Xvfb，主基准 1920×1080）：通过。
- 发布：`v0.1.20`。CI `34178346302`、ARM64 preview `34178346305` 与 Release `34178563608` 全部成功，12 项资产已发布（<https://github.com/advnljs/pSpore/releases/tag/v0.1.20>）。
  - 远端复验：x64 overlay 的 SHA-256 校验通过，`overlay-manifest.json` 为 `appVersion 0.1.20 / electron 43.3.0 / x64`。从包内 `app.asar` 解出 `dist/protocol/limits.js`、`dist/desktop/validation.js` 与 `dist/kernel/state.js`，用**发行版自己的代码**跑截图那份快照：结果是 accept，NUL 已变成 `\uFFFD`（尾部为 `\n\nPK��binary`）。`dist/tools/core-tools.js` 含 `Not a UTF-8 text file` 守卫，`app.asar.unpacked` 里的 aegis-search skill 为 `0.2.1`。
- 当前状态：修复完成、已验证并随 `v0.1.20` 发布；`dist/` 已同步。
- 遗留问题：见 `todo.md`。

## 2026-09-08 — 会话删除与索引状态一致性

- 阶段目标：按用户要求补上会话删除能力，并修掉"设置面板已勾选并生效的本机索引，右侧面板仍显示未配置"的矛盾。
- 完成内容：
  - **会话删除**：新增 `session.delete` 协议命令。先取消该会话的审批与子 agent、abort 运行中的会话，再 dispose runtime、删除 `session-catalog.json` 记录并删除 `state/sessions/` 下对应的 Pi JSONL；只存在于 catalog（未 attach）的记录同样可删，因此恢复失败的会话也能清理。
    - `SessionCatalog.remove()` 承担删除边界：JSONL 路径在 unlink 前重新用 `resolveSessionFile` 对 sessions root 做一次解析，指向 root 之外的记录只丢条目、不碰文件系统。
    - 三个客户端都接上：GUI 会话行右侧新增 `✕` → `确认删除` 两步内联确认（5 秒后自动解除，子 agent 行不提供删除）；TUI `/delete [ID]`；CLI `session delete ID`。
    - 客户端选中项无需额外处理：删除广播的 `session.closed` 经既有 `selectAvailable` 自动切到其他会话。
  - **索引状态**：`IndexingStatus` 增加 `enabled` 字段并把 `disabled` 拆成三个 phase——`disabled`（真的关掉）、`unconfigured`（已启用但没选目录）、`unavailable`（缺索引程序）。此前三种情况都上报 `disabled`，右侧面板一律显示"未启用"，与刚勾选完的设置面板直接矛盾。
    - GUI 右侧面板：新增"缺少目录"标签、按 phase 给出具体原因文案，并固定加一行"设置：已启用/未启用"直接回放配置开关。
    - 设置面板与保存回执：勾选但没选目录、或发行版缺索引程序时，`saveIndexing` 的回执与面板说明都会明说"索引不会运行"，不再只报"已保存并应用"。
- 修改文件：
  - `src/domain/indexing.ts`、`src/indexing/index-service.ts`
  - `src/sessions/session-catalog.ts`、`src/application/agent-application.ts`
  - `src/desktop/ipc-contract.ts`、`src/desktop/main.ts`、`src/desktop/smoke-fixture.ts`
  - `src/desktop/renderer/renderer.ts`、`src/desktop/renderer/styles.css`
  - `src/ui/tui/tui-app.ts`、`src/ui/tui/commands.ts`、`src/cli/main.ts`
  - `test/unit/index-service.test.ts`、`test/unit/session-catalog.test.ts`、`test/unit/desktop-ipc-validation.test.ts`、`test/integration/daemon.test.ts`
  - `README.md`、`memory-bank/*`、`dist/**`（构建产物同步）
- 验证方式与结果：
  - `npm run typecheck`：通过。
  - `npm test`：208 项，204 通过 / 0 失败 / 4 skipped。新增用例覆盖 catalog 删除边界（只删自己的 JSONL、缺文件也删记录、幂等）、daemon 端到端删除（live state + catalog + JSONL 全部消失，重启后不恢复，其余会话不受影响）、IPC decode/映射、以及索引三态。
  - `npm run build`：通过。
  - `npm run test:electron`（Xvfb，主基准 1920×1080）：通过。新增断言实测结果——会话栏 `{rootRows:1, deleteControls:1, agentDeleteControls:0, hiddenUntilHover:true, armedLabel:"确认删除", rowsAfterFirstClick 未变}`；索引面板 `{phase:"unconfigured", phaseLabel:"缺少目录", counts:"本机索引已启用，但还没有选择要索引的目录", note:"设置：已启用 · 在设置 → 本机索引中添加目录后开始索引"}`。新增 `desktop-session-delete-armed.png` 作为破坏性控件的视觉证据，已人工复核。
  - 真实守护进程手测（临时 home + 假 aegis-search）：`enabled+无目录` → `unconfigured`；`enabled+有目录` → `idle 3/3`；`关闭` → `disabled`。CLI `session delete` 实测删除 catalog 记录与 JSONL、保留其他会话、重复删除返回 `Root session does not exist`、错误子命令给出用法。
- 发布：`v0.1.19`。CI `34176353928`、ARM64 preview `34176353925` 与 Release `34176598025` 全部成功，12 项资产已发布（<https://github.com/advnljs/pSpore/releases/tag/v0.1.19>）。
  - 远端复验：x64 CLI 的 SHA-256 校验通过，`version` 报 `pSpore 0.1.19 (Pi 0.84.1, Node 24.20.0)`，`help` 含新的 `session delete ID`；x64 overlay 的 SHA-256 校验通过，`overlay-manifest.json` 为 `appVersion 0.1.19 / electron 43.3.0 / x64`，包内 `app.asar` 含 `session.delete`（52 处）与 `unconfigured`（19 处）。
- 当前状态：两项改动完成、已验证并随 `v0.1.19` 发布；`dist/` 已同步。
- 遗留问题：见 `todo.md`。

## 2026-08-22 — GUI 重构与交互优化

- 阶段目标：按用户要求重构桌面 GUI——Enter 发送/Ctrl+Enter 换行、白蓝配色浅色默认、精致深色模式、GSAP 动效。
- 完成内容：
  - composer 键盘行为改为 Enter 发送、Ctrl/Cmd/Shift/Alt+Enter 换行，含 IME 合成态守卫；发送按钮提示更新。
  - styles.css 全量重写为 "cobalt paper" 设计系统：浅色默认（`#f4f7fb` 纸面 + 钴蓝 `#2563eb`）、深色板岩藏青克制配色；topbar 去卡片化、panel 发丝边框、消息/建议卡片/表格/代码块全面翻新；保留全部响应式断点与可访问性基线。
  - 新增 `src/desktop/renderer/motion.ts`：GSAP 入场编排、消息 stagger/单条入场（流式不重复触发）、设置/审批弹层出入场（退出后置 hidden + 状态守卫）、连接徽章脉冲、发送按钮微动效；`prefers-reduced-motion` 与引擎缺失时全部降级。
  - `gsap@3.15.0` 加入 dependencies，UMD 构建经 `copy-desktop-assets.mjs` vendor 到 `dist/desktop/renderer/vendor/gsap.min.js`，index.html classic script 加载。
  - renderer 安全测试契约显式放行且仅放行 `./vendor/gsap.min.js` 与 `./renderer.js` 两个本地脚本。
- 修改文件：
  - `package.json` / `package-lock.json`
  - `scripts/copy-desktop-assets.mjs`
  - `src/desktop/renderer/index.html`、`styles.css`、`renderer.ts`、`motion.ts`（新增）
  - `test/unit/desktop-security.test.ts`
  - `dist/**`（构建产物同步）
- 验证方式与结果：
  - `npm run typecheck`：通过。
  - `npm test`：113/113 通过（中途两次 MCP 集成用例在并行负载下 UDS 超时抖动，隔离运行基线与改动版均通过，最终全量通过）。
  - `npm run build`：通过，vendor 文件就位。
  - `npm run test:electron`（Xvfb）：通过——1920×1080 主基准明暗双主题、1440×900、1180×720 布局、设置弹层 containment/inert、审批 modal、CSP、字号下限、IPC allowlist 全部断言成功；人工复核明/暗主题与设置弹层截图确认新视觉生效。
- 当前状态：GUI 重构完成并已验证；工作树待提交。
- 遗留问题：见 `todo.md`。

## 2026-08-09 20:17 CST — 详细设计阶段

- 阶段目标：把 `initial_design.txt` 的概念草案整理为可实施、可验证的 pSpore 详细设计。
- 完成内容：
  - 核对 Pi 官方仓库、`v0.84.1` 包名、Node 要求、SDK、AgentSession、JSONL session、skills/extensions、tool gate、安全边界和实验性 client/server/protocol。
  - 核对 OpenClaw `BOOT.md` 的启动语义，并设计为 Daemon ready 后的非阻塞、可审计 run。
  - 完成总体架构、kernel loop、Pi adapter、记忆/BM25、权限/Shell、cron、subagent、MCP、实时协议、持久化、token/KV cache、测试与分阶段路线图。
  - 明确设计状态与安全警告，增加项目 README 与 `.gitignore`。
- 修改文件：
  - `README.md`
  - `.gitignore`
  - `docs/detailed-design.md`
  - `memory-bank/*.md`
- 验证方式与结果：
  - 只读脚本检查 13 个 Markdown 文件的内部链接与代码围栏：通过。
  - `curl` 检查选取的 Pi `v0.84.1` 与 OpenClaw BOOT 官方链接：HTTP 200。
  - 敏感模式扫描：未发现 token、API key 或 private key。
  - 环境检查：本机 Node.js `v22.17.1`，低于未来实现所需 `>=22.19.0`，已记录为 P0 待办。
- 当前状态：详细设计内容与文档验证已完成；尚无实现代码、build、测试套件或运行服务。
- 遗留问题：见 `todo.md`，主要为 Phase 0 兼容性 spike 与后续实现。

## 2026-08-09 20:35 CST — GitHub 私有仓库发布

- 阶段目标：将完整设计安全发布到同名 GitHub 私有仓库。
- 完成内容：初始化本地 `main` 分支，逐项暂存本阶段 15 个文件，创建 `advnljs/pSpore` 私有仓库并推送。
- 验证方式与结果：
  - `git diff --cached --check`：通过。
  - staged diff 敏感模式扫描：通过。
  - GitHub `visibility`：`PRIVATE`。
  - 本地 `465aad7f8461d57c0d8566849f58ea5e0f055287` 与远端首次设计提交一致。
  - `main` 已跟踪 `origin/main`；首次推送后工作树干净。
- 当前状态：设计文档已发布；当前阶段没有实现代码，因此没有可编译、可启动或可预览的服务。
- 遗留问题：本次为新仓库首次提交，没有既有 base branch 可供代码评审，未创建 draft PR；后续实现从独立 feature branch + PR 开始。

## 2026-08-09 22:32 CST — Phase 0 运行时与风险契约

- 阶段目标：建立 Node/TypeScript 工程，验证 Pi `v0.84.1` 与 Linux Shell/PTY 的关键上游假设。
- 完成内容：
  - 固定 Node.js 24、Pi `v0.84.1`、Electron `43.3.0` 与已确认的最小依赖，生成 npm lockfile；Electron 二进制通过中国大陆镜像安装并验证。
  - 实现唯一 Pi SDK 边界 `PiRuntimeAdapter`，完成领域事件/快照映射、session create/resume/new/fork、订阅重绑、prompt/steer/followUp/abort/compact、usage/cache 和 fail-closed tool gate。
  - 使用 Pi 官方 faux provider 完成不调用付费模型的 contract tests。
  - 实现 Linux login shell pipe/PTY、超时、输出上限、私有 artifact、SHA-256、进程组终止与 secret 流式脱敏。
  - 记录 ADR 0001，并把最终客户端从 Tauri 更新为 Electron 43；核心仍先以 TUI 验收。
- 修改文件：`package*.json`、`tsconfig*.json`、`src/domain/`、`src/pi/`、`src/shell/`、`test/`、`docs/adr/0001-runtime-and-pi-baseline.md`、`README.md`、`docs/detailed-design.md`、`memory-bank/*.md`。
- 验证方式与结果：
  - `npm run typecheck`：通过。
  - Pi adapter contract：7 项通过，包含 steer/followUp 次序与 manual compaction 生命周期。
  - Shell Linux integration：4 项通过，包括 PTY secret 不落 artifact。
  - `npm run build`：通过。
  - `electron --version`：`v43.3.0`；Node：`v24.19.0`。
  - `npm audit --omit=dev --audit-level=high`：0 vulnerabilities。
- 当前状态：Phase 0 关键假设已验证；尚无可启动 Daemon/TUI，进入 Phase 1 纵向切片。
- 遗留问题：真实 sudo smoke test 未执行（避免无必要提权）；steer/followUp/compaction 将在 Phase 1 集成路径继续扩充。

## 2026-08-09 23:16 CST — Phase 1 可运行核心纵切

- 阶段目标：让 Node 24 核心以真实 Daemon + UDS + CLI/TUI 运行，并打通单 session、基础工具与审批路径。
- 完成内容：
  - 实现严格 config/home 初始化、`0700`/`0600` 权限、同目录 fsync/rename 原子写、JSONL append、PID + process-start 单实例锁和 stale recovery。
  - 实现纯 Kernel reducer 与串行 commit loop；Application 串行化同 session command，并将 Pi runtime snapshot/event 回投 Kernel。
  - 实现 capability/risk policy、显式 deny 优先、durable pending approval、first-response-wins、timeout/restart/persistence failure fail closed、audit 与 session grant。
  - 实现带 expected SHA-256 的 `read/edit`、有界 ripgrep `search`、复用 ShellService artifact 的 `shell` 固定工具集。
  - 实现私有 UDS v1 协议：严格 hello/command decoder、ASCII LF 分帧、大小/深度限制、revision、command idempotency、bounded replay/背压与 snapshot。
  - 实现 `init/daemon/status/doctor/tui/prompt/version` CLI；TUI 使用 Pi TUI primitives，支持流、审批、显式 steer/follow-up/abort、seq gap 重连与双 Ctrl+C 清理退出。
- 修改文件：`src/application/`、`src/cli/`、`src/config/`、`src/daemon/`、`src/gateway/`、`src/kernel/`、`src/policy/`、`src/protocol/`、`src/storage/`、`src/tools/`、`src/ui/tui/`、对应测试、README 与 memory-bank。
- 验证方式与结果：
  - `npm run check`：通过；严格类型检查、28 项测试和 production build 全部成功。
  - TUI 固定 `160×45` snapshot：45 行、每行 160 cells，关键操作可达，golden SHA-256 固定。
  - 构建产物 live smoke：Daemon ready、`status/doctor` UDS 连接、第二实例拒绝、未配置模型 prompt 明确失败、SIGINT exit 0。
  - graceful shutdown 后 socket、endpoint、lock 均不存在；临时验收 home 已删除。
- 当前状态：Phase 1 单 session 可运行纵切完成；当前没有常驻预览实例（验收实例已按 graceful shutdown 停止）。
- 遗留问题：memory token/path/hash 约束、BM25、durable event/session recovery、cron/BOOT、subagent、MCP 与 Electron 尚未实现；真实 provider/sudo 未用于自动化测试。

## 2026-08-09 23:33 CST — Memory 与 lexical retrieval 纵切

- 阶段目标：完成 v1 pinned context、受控记忆写入、exact/BM25、引用与增量 rebuild。
- 完成内容：
  - 实现中英 Unicode tokenizer、中文 `Intl.Segmenter`/2-gram fallback、`k1=1.2`/`b=0.75` BM25 与 token estimator。
  - 实现 pinned context 固定顺序、missing diagnostics、workspace/symlink/sensitive path 边界、单文件大小、总 token budget、内容 hash 与稳定 prefix hash。
  - 实现带 session/run 来源的 daily `memory_append`，credential/private-key/base64 过滤；实现 `MEMORY.md` expected-hash、source、去重 marker 与 atomic `memory_curate`。
  - 实现 Markdown paragraph/heading 与 Pi JSONL entry chunk、exact boost + BM25 合并、scope/glob/path、返回 token budget、source ref/path/line/hash。
  - 索引按 canonical path、size、mtime、content hash 增量刷新并原子保存；排除 secret、vendor/cache、symlink、binary/oversized 文件；cache 损坏可重建。
  - Daemon 已注入 memory tools 与 lexical provider；`read.expectedSha256` 可验证 search 后引用未变。
- 修改文件：`src/memory/`、`src/tools/core-tools.ts`、`src/daemon/daemon.ts`、相关 unit/integration tests、README 与 memory-bank。
- 验证方式与结果：针对性严格 typecheck 与 10 项 memory/search/core/daemon 测试通过；完整阶段检查在提交前执行。
- 当前状态：memory/search v1 纵切已完成；尚无常驻实例，本阶段不涉及 Electron/PC viewport。
- 遗留问题：索引 cache 不是备份；durable event/session mapping、cron/BOOT、subagent、MCP 与 Electron 仍待实现。

## 2026-08-10 00:01 CST — Phase 2 Cron、BOOT 与 durable run

- 阶段目标：完成可验证的主动触发主链路，并让 cron/BOOT/run 与审批状态通过同一 Daemon/UDS/TUI 暴露。
- 完成内容：
  - 实现严格标准五字段 cron 与 IANA timezone adapter，并固定 Croner 在 DST 跳时/重复时刻的 UTC 行为。
  - 实现用户可编辑 job schema、canonical directory cwd、budget/delivery/concurrency/misfire 校验。
  - 实现 monthly append-only run ledger、schedule slot claim 去重、queued 恢复、running→unknown、破损尾行 recovery 与中间损坏 fail closed。
  - 实现 `forbid/replace/allow`、全局并发、timeout/budget/cancel、run_once/skip misfire 与 user/cron/recovery trigger。
  - Daemon 在 UDS ready 后启动 scheduler；BOOT 使用独立 run/session、每实例去重且不阻塞 ready。CLI/TUI 增加 jobs/runs/run/cancel。
  - 实现 automation run 的 agent/command executor、run 级授权上下文和跨重启 durable job grant；非法 approval scope 不消费请求，显式 deny 始终优先。
- 修改文件：`src/automation/`、`src/storage/jsonl.ts`、Kernel/Application/Daemon/CLI/TUI、policy/Pi runtime contract、相关 unit/integration tests、README 与 memory-bank。
- 验证方式与结果：增量 `npm run typecheck` 通过；Pi/policy 契约 13 项通过；scheduler/daemon/run-ledger/cron/TUI 组合 13 项通过；完整 `npm run check` 通过（严格类型检查、49 项测试、production build）。构建产物 live smoke 验证 Daemon ready、status/jobs/runs/doctor 与 graceful SIGINT，socket/endpoint/lock 和验收进程均已清理。
- 当前状态：Phase 2 主动 run 纵切已完成；验收临时 home 已删除，当前无常驻实例。TUI 视觉基准仍为固定 `160×45`，Electron 尚未开始。
- 遗留问题：schedule 原子 mutation/runtime reload 与 delivery/notification 尚待 bundled tools 阶段补齐；subagent、MCP、plugin trust 与 Electron 进入后续阶段。

## 2026-08-10 00:21 CST — Schedule mutation 与 durable notification

- 阶段目标：补齐 Phase 2 用户可操作缺口，让 job 无需重启即可安全更新，并让 agent/run 结果可持久投递到共享客户端 store。
- 完成内容：
  - `JobStore.put` 使用当前 source SHA-256 compare-and-swap、严格 schema/canonical cwd、regular-file 校验与 `0600` atomic replace；Scheduler 成功写入后停止旧 timer 并热重载新 cron。
  - 新增 UDS `job.put`、CLI `schedule put FILE` 与 bundled `schedule` list/put tool；schedule write 进入统一 `schedule.write` 风险审批。
  - 新增 durable `NotificationService`、bundled `notify` tool、terminal run delivery 与 Kernel/protocol/TUI notification state；`delivery=none` 不投递。
  - CLI/TUI 新增 notifications 列表；提供禁用状态的 `examples/jobs/heartbeat.json`，不会安装时自行触发。
- 修改文件：JobStore/Scheduler/Application/Daemon/CLI/Kernel/TUI/policy、`src/notifications/`、automation tool、示例、相关 unit/integration tests、README 与 memory-bank。
- 验证方式与结果：增量严格 typecheck 与 21 项 schedule/notification/policy/daemon/scheduler/TUI 测试通过；完整 `npm run check` 通过（51 项测试 + production build）。最新构建 live smoke 完成 `schedule put → jobs → run heartbeat → notifications → status`，run succeeded 且通知持久可读；graceful SIGINT 后 endpoint/socket/lock 与临时 home 已清理。
- 当前状态：schedule/notify 纵切可运行；验收实例已停止，当前无常驻实例，TUI 仍按 `160×45` 验收。
- 遗留问题：进入 Phase 3 subagent、MCP 与 plugin trust。

## 2026-08-10 00:52 CST — Phase 3 Subagent 双工纵切

- 阶段目标：用同进程独立 Pi session 完成可限制、可取消、可观测的 child agent tree 与用户/parent 双工消息。
- 完成内容：
  - 实现 `AgentManager`、独立 child session、全局并发队列、默认深度/活动 child/root child 上限、workspace realpath 边界、per-agent turn/tool/token/cost budget 与终态结果。
  - 实现带 sender/recipient/sequence/correlation/priority/mode/token estimate 的串行 mailbox，支持 `steer/follow_up/next`、join deadline/abort、parent-child 路由、结构化 completion 回传与级联取消。
  - 新增 bundled `agent_spawn/send/join/cancel` tools，并将 child 授权与 parent ceiling 求交；`shared-read` 明确禁止写、Shell、网络与外部副作用，`allow_all` 也不能越过 ceiling。
  - UDS/CLI/TUI 新增 agent list/spawn/send/join/cancel；Kernel/protocol store 广播 agent tree/message。TUI 可选中活动 child session 查看实时 transcript。
  - Daemon 关停顺序先停止 child tree，automation root 结束时取消子树并清理独立 session。
- 修改文件：`src/agents/`、Application/Daemon/Kernel/policy/Pi adapter/CLI/TUI、对应 unit/integration tests、README 与 memory-bank。
- 验证方式与结果：`npm run check` 通过（严格类型检查、55 项测试、production build）；Daemon/UDS fake-model 集成用例实际完成两个 child 并发、用户中途 steering、parent 收到两个结构化结果与 child session 清理。
- 运行验证：最新 `dist/` 在真实 PTY `160×45` 下启动 TUI，连接 Daemon、执行 `/agents`、`/quit` 后正常恢复 terminal；Daemon SIGINT exit 0，验收 home 已删除。
- 当前状态：Subagent 纵切完成并已用 TUI/UDS 验证；当前无常驻验收实例。
- 遗留问题：继续 Phase 3 MCP lazy adapter、plugin trust/staging 与 skills/resource reload；随后进入 Electron 43。

## 2026-08-10 01:21 CST — Phase 3 MCP lazy adapter

- 阶段目标：把第三方 MCP tool 通过严格信任、按需生命周期和统一 policy 接入现有 Pi/Daemon/UDS/TUI 主链路。
- 完成内容：
  - 使用官方 `@modelcontextprotocol/sdk@1.30.0` 实现 stdio 与 Streamable HTTP client adapter；server 初始不启动，只在 discover/call/ping 时连接，空闲关闭并可重连。
  - 严格解析 server ID、transport、allow/deny、timeout、trust 与 `envRefs/headerRefs`；拒绝 inline secret、不安全远端 HTTP、重复 ID 和 allow/deny 冲突。
  - 对 tool 数量、分页、名称、schema 与调用参数设硬边界；归一化 tool 名避免碰撞，发现后的动态 schema 只进入新 session，当前 session 使用固定 `mcp_call`。
  - 所有模型发起的 MCP discovery/call 进入 `external.side_effect` policy gate；shared-read child ceiling 拒绝。`sandboxed` 配置在 v1 无 sandbox executor 时 fail closed。
  - 支持 timeout/AbortSignal、transport health、指数退避、secret 脱敏和 graceful stop；大结果写入私有 MCP artifact，audit 仅保存参数 SHA-256、结果与耗时。
  - Kernel/TUI 增加 MCP health，UDS/CLI 增加 `mcp list/tools/discover/ping`，TUI 增加 `/mcp` 与 `/mcp-discover`。
- 修改文件：`src/mcp/`、Config/Application/Daemon/Kernel/policy/CLI/TUI、fake MCP fixture、unit/integration tests、README 与 memory-bank。
- 验证方式与结果：`npm run check` 通过（严格类型检查、59 项测试、production build）；真实 SDK stdio contract 覆盖 discovery、allow/deny、schema、call、artifact `0600`、abort、audit、idle reconnect、backoff 与 secret redaction。构建产物 live smoke 完成 Daemon ready、doctor/status、`mcp list → discover → tools → ping`，随后 SIGINT exit 0 并删除临时 home。
- 当前状态：MCP 纵切完成；当前无常驻验收实例。TUI 以 `160×45` 实际渲染并固定 golden SHA-256，新增 MCP 状态和命令均可见。
- 遗留问题：继续 plugin trust/staging 与 skills/resource reload；随后进入 Electron 43。

## 2026-08-10 01:47 CST — Phase 3 Resource trust、Skills 与 Host Plugin

- 阶段目标：确保模型生成或外部复制的 skill/plugin 在未经用户审查和 exact trust 前绝不加载，并在受控 session/restart 边界生效。
- 完成内容：
  - 实现 `workspace/staging` canonical containment、目录/文件/深度/byte 上限、special file/symlink/node_modules 拒绝、严格 `SKILL.md`/`pspore.plugin.json` schema、依赖/lifecycle 展示与 host entry `node --check`。
  - 对排序后的 path/mode/content 生成 deterministic SHA-256；install 必须提交 expected digest，使用内存 byte snapshot 写入私有临时目录、目标重验、atomic rename，并把 exact record 写入 `0600 state/resource-trust.json`。
  - Skills 安装到内容寻址目录；每个新 Pi session/replacement 都重验 digest，并只通过 `additionalSkillPaths` 加载。Pi contract 证明 system prompt 只有 name/description/path，不含完整 skill body。
  - Host plugin 安装不 import；只有 trust record、`config.plugins` exact digest、manifest capabilities 与 grantedCapabilities 完全匹配后，才在 Daemon restart import/start。生命周期 timeout/error 转为 resource degraded，stop 在 graceful shutdown 执行。
  - 支持 trust revoke（保留内容、不热卸载）、tamper blocked health、Kernel/protocol/TUI resource health，以及 CLI/TUI `resources/skills/plugins/inspect/install/disable`。
- 修改文件：`src/plugins/`、Config/Home/Pi adapter/Application/Daemon/Kernel/CLI/TUI、对应 contract/integration/unit tests、README 与 memory-bank。
- 验证方式与结果：`npm run check` 通过（严格类型检查、66 项测试、production build）；测试覆盖 staging escape/symlink、错误 digest、篡改、未安装代码不执行、capability 缺失阻止、可信 plugin restart start/health/stop、UDS install/revoke 和 Pi session-boundary progressive disclosure。
- 运行验证：最新 `dist/` 完成 `init → daemon → resource inspect → exact install → skills/status/doctor`；真实 `160×45` TTY 显示 active skill，执行 `/skills` 与 `/quit` 后终端恢复；Daemon SIGINT exit 0，临时 home 已删除。
- 当前状态：Phase 3 完成，当前无常驻验收实例；进入 Electron 43 最后阶段。
- 遗留问题：Electron 43 客户端与最终跨客户端/安全/视觉验收。

## 2026-08-10 02:28 CST — Phase 4 Electron 43 与功能 v1 完成

- 阶段目标：在不采用 Tauri 的前提下完成 Electron 43 客户端，使其与 TUI 共享同一 Daemon，并通过安全、重连、交互和 `1920×1080` 视觉验收。
- 完成内容：
  - 实现 Electron main process `DaemonBridge`：独占 UDS、authoritative snapshot/cursor、gap 断开、指数退避重连和保序连续 delta coalescing；Electron 退出不停止 Daemon。
  - 实现严格 `DesktopCommand` allowlist 与 runtime decoder；renderer 不可提交 protocol type/channel 或任意路径。resource 操作只接受单层 staging name，由 main 解析到配置 workspace，Daemon 再做 canonical containment。
  - main 对 server hello、Kernel snapshot、event type/payload 和返回值做 JSON depth/node/string/collection 边界校验；不把未经验证的 UDS 对象送入 renderer。
  - preload 仅暴露 `bootstrap/dispatch/subscribe`；BrowserWindow 启用 `contextIsolation/sandbox`，关闭 Node integration/webview/insecure content，拒绝权限、下载、远程请求、外部导航和新窗口；HTML 使用严格 CSP。
  - 使用原生 DOM/TypeScript 实现 main/child session tree、transcript/streaming、prompt/steer/follow-up/abort/compact、child spawn/send/join/cancel、approval overlay、job/run、MCP、trusted resource、notification 和 activity UI；动态内容只写 Text node/`textContent`。
  - 构建流程同步 preload/HTML/CSS；新增 `pspore desktop`、`npm run desktop` 与自包含 `npm run test:electron`。
- 修改文件：`src/desktop/`、`scripts/copy-desktop-assets.mjs`、`scripts/electron-smoke.mjs`、`src/cli/main.ts`、`package.json`、4 个 desktop unit/integration test、README、详细设计与 memory-bank。
- 验证方式与结果：
  - `npm run check`：通过；严格 typecheck、75 项测试、production build 全部成功。
  - `npm run test:electron`：通过；真实临时 Daemon + Electron `43.3.0` + Xvfb，精确 viewport/capture 均为 `1920×1080`，自动验证断线重连与 allowlisted IPC round trip。
  - renderer probe：`process/require/Buffer/electron` 全为 `undefined`，全局 API 仅 `bootstrap/dispatch/subscribe`；任意 `shell.exec` action 被 main 拒绝；CSP 与安全基线一致。
  - 视觉/交互 probe 与人工截图检查：document 无横纵溢出；transcript 可滚动、长代码在自身区域横向滚动、tool output 默认折叠、streaming delta 可见、composer 完整固定可见、approval modal 不越界、背景 inert 且初始焦点落在“拒绝”。
  - 跨客户端 live smoke：真实 `160×45` TUI 与 Electron 同时连接同一 socket，`ss` 显示两个 ESTAB；TUI `/quit` exit 0 并恢复 terminal，Electron 单独 SIGTERM exit 0，Daemon SIGINT exit 0。
  - 环境与供应链：Node `v24.19.0`、Electron `v43.3.0`；`npm audit --omit=dev --audit-level=high` 为 0 vulnerabilities；源码与 `dist` desktop 静态资源一致，package/lockfile 无 Tauri dependency。
- 当前状态：Phase 0—4 与功能 v1 全部完成；最新 `dist/` 已构建。当前无常驻验收实例，因为 Xvfb、Daemon 和临时 home 均已在验证后正常停止/删除；可用 `npm run desktop` 启动真实客户端，或用 `npm run test:electron` 完整复现验收。
- 遗留问题：真实付费 provider 与真实 sudo 未在自动测试中使用；sandbox/vector/remote/mobile 仍按 v1 非目标延期，不阻塞 v1。

## 2026-08-11 10:10 CST — Desktop 双主题、AppImage Daemon 自启与 DeepSeek 实验

- 阶段目标：优化 PC Electron 界面与字号，支持深色/浅色切换，修复 AppImage 独立启动一直等待 `daemon.sock` 的问题，并用 `deepseek-v4-flash` 真实验证模型链路。
- 完成内容：
  - 新增 `DesktopDaemonSupervisor`与可类型化 `DaemonAlreadyRunningError`；Desktop create-only 初始化 home，通过原子单实例锁决定 `owned/external`，启动时等 Daemon ready 再连接，退出只停止自己拥有的 Daemon。
  - renderer 重构为暖深色/暖浅色语义主题，增加持久化切换、`color-scheme/theme-color`、焦点/跳转链接、表单 name/autocomplete、可减少动效，并将对话/输入/分区/侧栏主次字号固定为 `15/14/15/13/11.5px` 基线。
  - Electron smoke 扩展到外部 Daemon 复用与桌面 Daemon 自启两条路径，截取深色/浅色/审批三张 1920×1080 截图，并直接断言 computed font sizes、主题色、overflow、焦点、sandbox 和 IPC allowlist。
  - `ds_key.txt` 已加入 `.gitignore` 并收紧为 `0600`；只在临时 Daemon 进程环境注入 `DEEPSEEK_API_KEY`，未输出、未写入 config/session/memory/Git。
- 修改文件：`src/desktop/main.ts`、`daemon-supervisor.ts`、renderer HTML/TS/CSS、`src/storage/daemon-lock.ts`、`scripts/electron-smoke.mjs`、desktop supervisor tests、`.gitignore`、README 与 memory-bank。
- 验证方式与结果：
  - `npm run check` 通过：严格 typecheck、78 项测试、production build 全部成功。
  - `PSPORE_KEEP_SMOKE=1 npm run test:electron` 通过：Electron `43.3.0`，精确 `1920×1080`，owned/external Daemon、双主题、字号、重连、隔离、overflow、composer 与审批焦点全部通过；人工检查深色/浅色/审批截图无明显遮挡或不可读文字。
  - 临时构建 AppImage 从空 home 实际启动：`daemonOwnership=owned`、`connection=connected`，reconnect 通过，退出后 socket/endpoint 清理；验证包 SHA-256 为 `27865b3bbbf6eab537296495c95b766ee76fc288ddb518427f7bb40bb0ea5d4c`，已更新到 `release-dist/pspore-desktop-0.1.0-linux-x64.AppImage`。
  - 真实 DeepSeek 链路返回 `PSPRORE_DEEPSEEK_OK`；snapshot 确认 model `deepseek/deepseek-v4-flash`、thinking `off`、input/output/total `2729/8/2737`、cost `$0.0003843`。
- 当前状态：最新 `dist/` 已构建，修复后 AppImage 已放入 `release-dist/`；所有验收 Daemon/Electron 进程均已停止，未留下运行 socket。本轮按用户要求只验证 PC `1920×1080`，未执行手机端验收。
- 遗留问题：真实 sudo 仍未执行（避免无必要提权）；sandbox/vector/remote/mobile 继续作为明确非目标。

## 2026-08-11 10:59 CST — Desktop 工作台重设计与安全模型设置

- 阶段目标：重新设计桌面端为简洁、低密度但高空间利用率的 PC 工作台，并让用户可在界面内安全配置 LLM provider、model、Base URL、API 协议、thinking 与 API key。
- 完成内容：
  - 先生成三套桌面风格对比稿，选择 Calm Command 与 Editorial Workbench 的组合方向；默认只保留会话侧栏和主对话区，活动/自动化/集成/资源检查器改为按需展开，消除常驻空面板。
  - 重写深色/浅色语义主题、对话层级、输入区、审批层、空状态与设置弹窗；主内容随窗口连续伸缩，窄桌面下检查器以覆盖层打开，不实现手机端布局。
  - 新增受限 settings IPC 与 `DesktopSettingsService`；模型配置写入 `config.json`/`state/pi/models.json`，API key 单独写入 `credentials/<provider>.api-key`（`0600`），renderer 只接收 `hasApiKey`，不会获得密钥正文。
  - 保存前使用 Pi `ModelRuntime` 在临时目录验证 provider/model 组合；owned Daemon 自动安全重启并重连，external Daemon 明确提示需由用户重启后生效。
  - Electron smoke 新增设置表单、密钥不泄漏、双主题、字号、默认检查器关闭与 `1920×1080`、`1440×900`、`1180×720` 三档 PC viewport 验收。
- 修改文件：`src/desktop/renderer/`、`src/desktop/main.ts`、`src/desktop/ipc-contract.ts`、`src/desktop/preload.cjs`、`src/desktop/settings-service.ts`、`scripts/electron-smoke.mjs`、desktop unit tests、`docs/design/desktop-style-comparison.png`、README 与 memory-bank。
- 验证方式与结果：
  - `npm run check` 通过：严格 typecheck、81 项测试、production build 全部成功。
  - `PSPORE_KEEP_SMOKE=1 npm run test:electron` 通过：三档 PC viewport 无页面级 overflow；深色/浅色/设置/审批均已截图并人工检查；正文 `15.5px`、输入 `15px`、会话主文案 `14px`、设置字段 `14px`，紧凑辅助字号最低 `11.5px`。
  - 使用隔离临时 home 和 `ds_key.txt` 实际保存 `deepseek/deepseek-v4-flash` 设置并调用 Daemon，模型精确返回 `PSPRORE_SETTINGS_OK`；验证目录已删除，密钥未输出或写入项目。
- AppImage 验证：基于当前工作树重新打包 `release-dist/pspore-desktop-0.1.0-linux-x64.AppImage`（SHA-256 `da4131f8b247e8bf92922749ce35ef48e813d7fe799f183e7ff1c52dfbb6b575`）；从全新临时 home 启动后报告 `daemonOwnership=owned`、`connection=connected`，三档 viewport 与字号/设置断言通过，退出后 `daemon.sock`/`endpoint.json` 均不存在。
- 当前状态：桌面重设计和安全模型设置已完成，最新 `dist/` 与 AppImage 已构建；自动验收进程均已停止。
- 遗留问题：TUI/CLI 的模型设置入口与跨界面配置抽象按用户要求放到下一独立阶段；手机端明确不在验收范围。

## 2026-08-11 11:46 CST — 共享客户端内核、完整 TUI 与 npm CLI

- 阶段目标：让 TUI/CLI 与桌面端复用相同的协议状态、会话路由、Daemon 生命周期和模型设置内核；补齐 TUI 功能、响应式终端布局、wizard/命令双配置入口，并形成可直接 npm 安装的 CLI 包。
- 完成内容：
  - 抽出 `src/ui/shared/protocol-state.ts` 与 `presentation.ts`，GUI/TUI 共享 authoritative snapshot/event/delta reducer、session/metric presentation 与 main/child conversation intent；修复选中 child 后普通输入误发给 main 的路由问题。
  - 抽出 `src/daemon/supervisor.ts`，桌面与 TUI 统一 owned/external Daemon 语义；`pspore tui` 从空 home 自动初始化并启动 Daemon，退出只清理自己拥有的实例。
  - 抽出 `src/settings/llm-settings*.ts`，GUI/TUI/CLI 精确支持 `deepseek`、`openai`、`custom-openai`。Preset 固定 provider 默认 endpoint/API；自定义 OpenAI 支持 Base URL 与 Chat/Responses。
  - TUI 重写为简洁响应式会话工作台：`160×45` 双栏、`96×30` 单栏，完整 jobs/runs/notifications/agents/MCP/resources 面板、PgUp/PgDn、`/help` 命令面板；普通对话和审批/自动化/集成功能均走同一 Daemon 内核。
  - TUI 同时实现 `/config wizard` 引导配置与 `/config` 命令配置；wizard 支持取消和最终确认，Key 输入只显示遮罩。CLI 增加等价 `config show/set/provider/model/endpoint/thinking/key/clear-key`，Key 不接受 argv，只从隐藏 TTY 或 stdin 读取。
  - npm package 改为 public-ready，限制发布内容为 `dist/**/*`，增加 prepack/prepublish 检查与安全 `dist` clean；修复 npm bin 符号链接导致入口判断不执行的问题。纯 npm 安装不拉取 Electron，`desktop` 给出 AppImage 指引。
  - GUI Provider 改为 DeepSeek/OpenAI/自定义 OpenAI 下拉；只有自定义项开放 Base URL/API 类型。设置表单 input/select 计算字号明确不低于 `14px`。
- 修改文件：`src/settings/`、`src/ui/shared/`、`src/ui/tui/`、`src/daemon/supervisor.ts`、desktop main/IPC/renderer、CLI、package/scripts、相关 unit/smoke tests、README 与 memory-bank。
- 验证方式与结果：
  - `npm run check` 通过：严格 typecheck、86 项测试和干净 production build 全部成功。
  - 真 TTY 验证 `160×45` TUI 自动启动/清理 Daemon，`/help` 同时展示 wizard/commands；真实 wizard 可逐步到 review 并取消，`/config key` 只显示遮罩，credential mode `0600`，日志和 `models.json` 无明文。
  - 最终 npm tarball 为 261 entries、269325 bytes、SHA-1 `4053214b5c0a50183f3461e3892bcd96812b6fd3`，顶层只有 README/`dist`/`package.json`；全新 prefix 安装后 bin mode `775`，`pspore --version/config show/tui` 均可运行，生产依赖中无 Electron。
  - 使用该 npm 安装包和隔离 home 配置 `deepseek/deepseek-v4-flash`，真实 API 精确返回 `PSPRORE_NPM_DEEPSEEK_OK`；Key 文件 `0600`，模型配置只含 `!cat --` 外部引用，密钥未输出或提交。
  - `PSPORE_KEEP_SMOKE=1 npm run test:electron` 通过：`1920×1080` 主视口及 `1440×900`、`1180×720` PC 响应式、双主题、三 Provider、设置、owned/external Daemon、安全边界与字号全部通过；人工检查保留截图无明显遮挡/溢出。
  - 最新 AppImage 从全新 home 实际启动为 `daemonOwnership=owned`、`connection=connected`，Provider 选项精确、设置字号 `14px`，退出后 socket/endpoint 清理；SHA-256 `ea03243750f37861c55ec2a00c1ff216b64dffbfc587b08b575d70655ae03ef4`。
- 当前状态：共享客户端内核、GUI/TUI/CLI 三 Provider、TUI 双配置入口、npm 安装包与最新 AppImage 已完成并验证；所有临时 Daemon/Electron 进程已停止。npm registry 发布仍待浏览器认证后执行。
- 遗留问题：真实 sudo 仍未执行；sandbox/vector/remote/mobile 继续为非目标。npm 发布结果将在认证后另行记录。

## 2026-08-11 14:24 CST — npm 首发前清单加固

- 阶段目标：在 `pspore@0.1.0` 首次发布到 npm registry 前，复核真实发布清单与全局 CLI 入口。
- 完成内容：
  - 浏览器 `npm login` 成功，`npm whoami` 确认当前用户；registry 在本次尝试前不存在 `pspore` 包。
  - 首次 `npm publish` 预检发现 npm 11 会将带 `./` 前缀的 `bin.pspore` 视为无效并从发布 manifest 删除；已规范化为 `dist/cli/main.js`，并新增 manifest 回归测试。
  - 修复后 `npm publish --dry-run` 无 `bin` 警告，tarball 内 package manifest 保留 `pspore` 映射。
- 修改文件：`package.json`、`test/unit/cli-config.test.ts`、`memory-bank/overall-progress.md`、`memory-bank/todo.md`。
- 验证方式与结果：
  - `npm run check` 通过：严格 typecheck、87 项测试与 production build 全部成功。
  - 修复后 tarball 为 261 entries、269321 bytes、SHA-1 `399f68e6f7cd0ede377915f2054d9391f48fd9f7`；全新临时 prefix 安装后 `pspore --version` 与 `--help` 均成功，临时目录已删除。
- 当前状态：待发布代码与包已完成加固；没有常驻服务或前端视觉改动，不需要新的 viewport 验收。
- 遗留问题：正式上传被 npm registry 拒绝且未创建版本；账号 profile 显示 `tfa: false`，需由用户先在 npm 账号中启用 2FA，再重试 `npm publish`。

## 2026-08-11 15:46 CST — `p-spore@0.1.0` npm 首发

- 阶段目标：在 npm 名称保护与 2FA 约束下完成可安装、可验证的 CLI 公开首发。
- 完成内容：
  - npm 拒绝未作用域名称 `pspore`，用户明确选定 `p-spore`；已同步 `package.json`、lockfile、README、测试与项目导航，全局 CLI 命令仍为 `pspore`。
  - 用户启用 npm `auth-and-writes` 2FA，发布使用 npm 浏览器 WebAuthn 流程，未读取、粘贴或保存 token/OTP。
  - `p-spore@0.1.0` 已发布为 public 包且 `latest=0.1.0`；远端 manifest 保留 `bin.pspore=dist/cli/main.js`。
- 修改文件：`package.json`、`package-lock.json`、`README.md`、`test/unit/cli-config.test.ts`、`memory-bank/*.md`。
- 验证方式与结果：
  - 改名后与正式发布前的 `npm run check` 均通过：严格 typecheck、87 项测试和 production build 成功。
  - 发布 tarball 为 261 entries、269347 bytes、SHA-1 `68f3204636914f049b7df53b035d5868000913c9`、SHA-512 integrity `sha512-lKDQW54aMwbPHHrF40Z55eCPF+R5sSJuesnYSfeWTsKeCiilBj82L+ZlPUmBkcXhqrdAdDH5GceWLCggAUpZOg==`。
  - 使用全新临时 npm cache/prefix 从 registry 安装 `p-spore@0.1.0`；远端 hash/integrity 与发布产物一致，installed manifest 正确，`pspore --version` 与 `--help` 成功，临时目录已删除。
- 当前状态：v1 共享客户端内核与 npm CLI 发布阶段完成；当前无常驻服务，本阶段无前端视觉改动，不需要新的 viewport 验收。
- 遗留问题：真实 sudo 仍未执行；sandbox/vector/remote/mobile 继续为明确非目标。

## 2026-08-13 09:30 CST — 修复 npm 安装后命令不存在，并统一 CLI/npm 页面为英文

- 阶段目标：消除 `npm install --global p-spore` 之后 `p-spore` 命令不存在的问题，并让 npm 展示页与 CLI 文案面向 CLI 用户、全部使用英文。
- 完成内容：
  - 复现根因：包名为 `p-spore`，但 `bin` 只映射 `pspore`，全局安装只生成 `pspore` 一个 symlink，用户按包名执行 `p-spore` 必然 command not found。
  - `bin` 增加 `p-spore` 别名，与 `pspore` 指向同一入口，两者等价；版本升到 `0.1.1` 以便发布修复。
  - `resolveInvokedName` 按 `process.argv[1]` basename 回显用户实际使用的命令名，help usage 与 `status`/`tui` 提示不再硬编码 `pspore`。
  - 端到端安装验证时发现并修复一个真实缺陷：`BIN_ALIASES` 常量原本声明在顶层 entrypoint 调用之后，`--help` 在 TDZ 中崩溃（`Cannot access 'BIN_ALIASES' before initialization`）；常量已上移到 `runCli` 之前。
  - 新增以子进程方式执行 entrypoint 的回归测试，覆盖 import 无法发现的初始化顺序问题；已先注入缺陷确认该测试会失败。
  - README 重写为英文、面向 CLI 功能（安装、双命令、模型配置、日常命令、cron job、child agent、MCP、skills/plugins、安全模型），原中文项目文档移至 `docs/project-overview.md`，不再作为 npm 展示页。
  - CLI/TUI 唯一中文文案 `主会话` 改为 `Main session`。
- 修改文件：`package.json`、`src/version.ts`、`src/cli/main.ts`、`src/ui/shared/presentation.ts`、`test/unit/cli-config.test.ts`、`README.md`（新英文页）、`docs/project-overview.md`（由原 README 移动）、`memory-bank/*.md`。
- 验证方式与结果：
  - `npm run check` 通过：严格 typecheck、89 项测试（新增 2 项）与 production build 全部成功。
  - `npm pack` 后在全新临时 prefix 全局安装：`bin/` 同时生成 `p-spore` 与 `pspore` 两个 symlink；经 PATH 执行 `p-spore --version`、`p-spore --help`、`pspore --help`、`p-spore init`、`p-spore status` 均符合预期，且 `status` 提示正确回显 `p-spore daemon`。
  - 对照验证：从 registry 安装的已发布 `p-spore@0.1.0` 只生成 `pspore`，执行 `p-spore` 报“没有那个文件或目录”，确认为用户报告的同一问题。
- 当前状态：修复已在本地打包产物上端到端验证；本阶段无常驻服务与前端视觉改动，不需要新的 viewport 验收。`0.1.1` 尚未发布到 npm。
- 遗留问题：Electron 桌面 renderer 仍为中文文案，本次未改（用户本次只要求 CLI 英文）；已记入 todo。

## 2026-08-13 09:52 CST — `p-spore@0.1.1` 发布并完成 registry 实装验证

- 阶段目标：把 `p-spore` 命令缺失的修复正式发布到 npm，并以全新用户视角验证。
- 完成内容：
  - `npm login` 会话已过期，重新以浏览器 web 流程登录（`ljdavns`）；未读取、粘贴或保存 token/OTP。
  - 首次 `npm publish` 在非 TTY 后台进程中直接以 `EOTP` 失败，且 npm 把 2FA URL 在 stdout 和 debug log 中都打码为 `***`；改用 `script` 分配伪终端重跑，取得完整 URL 并由浏览器完成 2FA。
  - `p-spore@0.1.1` 发布成功，`latest` 指向 `0.1.1`；远端 manifest 同时包含 `pspore` 与 `p-spore` 两个 bin。
- 修改文件：无源码改动（发布 `f625261` 已提交的内容）；本次仅更新 `memory-bank/*.md`。
- 验证方式与结果：
  - `prepublishOnly` 的 `npm run check` 在发布前自动通过：typecheck、89 项测试、build 全绿。
  - 远端 `dist.shasum` `3de29b49bac96dc9d70795cb9ec07f02000c22a7` 与本地 `npm pack` 产物一致；`integrity` 为 `sha512-ems5KA+Fe5e3u...myDScMWCEbnDA==`；261 files、267.3 kB。
  - 全新 cache + prefix 从 registry 安装 `p-spore@0.1.1`：`bin/` 同时生成 `p-spore` 与 `pspore`；`--version`、`--help`、`init`、`doctor`、`status` 均正常，help usage 正确回显所用命令名。
  - 从仓库外启动 daemon 成功（`ready`，UDS socket 建立），`status` 与 `jobs` 经 UDS 正常返回，daemon 干净退出（exit 0）。
  - 临时 cache/prefix/home 已全部删除。
- 当前状态：用户报告的“安装后命令不存在”问题已在 registry 上修复并验证。当前无常驻服务，本阶段无前端视觉改动，不需要 viewport 验收。
- 遗留问题：当 `PSPORE_HOME` 导致 UDS 路径超过 108 字节时，daemon 只报 `listen EINVAL: invalid argument`，错误信息不明确；已记入 todo。Electron renderer 中文文案仍未英文化。

## 2026-08-13 10:30 CST — 首次启动 TUI 推荐进入模型配置 wizard

- 阶段目标：用户首次启动、尚无模型配置时，主动推荐进入配置 wizard，并由用户 y/n 确认，不强制。
- 完成内容：
  - `LlmSettingsService.isModelConfigured()`：以 `config.model !== null` 为判定，与 Daemon 触发 `model_not_configured` 的门槛完全一致；通过 config.json + 环境变量凭据配好的用户不会被反复打扰。
  - `TuiSettingsPort` 增加可选 `isModelConfigured()`；TUI `run()` 启动后调用 `#offerModelSetup()`。
  - 未配置时展示 `Model setup recommended` 面板并询问 `Run the model setup wizard now? [Y/n]`；直接回车或 y/yes 进入既有 6 步 wizard，n/no 或 Esc 跳过并提示 `/config wizard`。
  - 决策逻辑抽为纯函数 `acceptsModelSetupOffer` 与常量 `MODEL_SETUP_OFFER_PROMPT/LINES`，可单元测试。
  - 真机验证时发现并修复一个自写缺陷：`#offerModelSetup` 从 `run()` 以 `void` 调用，不经过 `#submit` 的 `finally { requestRender() }`，导致拒绝路径改了 store 却不重绘，界面仍停在推荐面板；已按既有模式补 `finally` 重绘。
- 修改文件：`src/settings/llm-settings-service.ts`、`src/ui/tui/tui-app.ts`、`test/unit/cli-config.test.ts`、`test/unit/tui-store-view.test.ts`。
- 验证方式与结果：
  - `npm run check` 通过：typecheck、92 项测试（新增 3 项）、build 全绿。
  - 真实 TUI 在 PTY 下端到端验证（注意 raw 模式回车是 `\r` 而非 `\n`）：全新 home 弹出推荐面板；回车进入 `1/6 provider`；`n` 与 Esc 均显示 `Skipped model setup…` 并退回会话；完整走完 6 步后 `config.json` 写入 `{"provider":"deepseek","model":"deepseek-v4-flash","thinking":"off"}`；用已配置 home 再次启动不再提示。
  - 临时 home 与日志已清理。
- 当前状态：首启动引导已可用，未改变既有 `/config wizard` 行为与 CLI `config` 语义。TUI 主基准 `160×45` 未改布局，本次仅新增面板与问句。
- 遗留问题：TUI 顶栏在尚无会话时恒显示 `model not configured`（读的是 `selected?.model` 而非配置），属既有显示问题，已记入 todo；桌面端未加同样引导。

## 2026-08-13 10:47 CST — `p-spore@0.1.2` 发布（首启动模型配置引导）

- 阶段目标：把首次启动推荐进入模型配置 wizard 的能力发布到 npm。
- 完成内容：
  - 版本升到 `0.1.2`（`package.json`、`src/version.ts`、lockfile 同步）。
  - 首次 `npm publish` 因 2FA 认证链接在点击前过期失败（`E404 GET /-/v1/done?authId=***`），registry 未产生任何版本；确认 `0.1.2` 未被占用后重试。
  - 重试改用 `--ignore-scripts` 跳过发布前重复的 `prepublishOnly`，让 2FA 链接立即出现、把完整有效期留给点击；等价校验已在发布前手动执行并确认 `dist/` 为 0.1.2 最新构建。
  - `p-spore@0.1.2` 发布成功，`latest` 指向 `0.1.2`。
- 修改文件：`package.json`、`package-lock.json`、`src/version.ts`、`memory-bank/*.md`。
- 验证方式与结果：
  - 发布前 `npm run check` 通过：typecheck、92 项测试、build 全绿。
  - 远端 `dist.shasum` `7f26f90ef739dffe4073e457e3b8a0b2d9a9654b`；全新 cache + prefix 安装 `p-spore@latest` 得到 `0.1.2`，`p-spore` 与 `pspore` 两个 bin 均生成。
  - 用 registry 安装的产物在 PTY 中真实首启动：全新 home 正确弹出 `MODEL SETUP RECOMMENDED` 面板与 `Run the model setup wizard now? [Y/n]`；`p-spore --version` 为 `0.1.2`。
  - 临时 cache/prefix/home 已清理。
- 当前状态：首启动引导已在 registry 上可用并验证。无常驻服务，本阶段无前端视觉改动。
- 遗留问题：TUI 顶栏无会话时恒显示 `model not configured`；桌面端未加同样引导；Electron renderer 中文文案未英文化。

## 2026-08-13 16:20 CST — Cowork TUI 活动体验与 DeepSeek 桌面/记忆验证（0.1.4）

- 阶段目标：以真实 `deepseek/deepseek-v4-flash` 执行桌面文件、系统诊断与长期记忆任务，记录基线后优化 TUI 的 cowork 表现，并确保活动核心同步用于 Electron GUI。
- 优化前真实基线：
  - 行程计划文件创建：1 次 `edit`，5.581 s，正确生成总额 `¥1180`。跨文件摘要正确，但多执行 1 次不必要的 `shell ls`。
  - 系统检查中 `node --version 2>/dev/null` 被误判为 device mutation，需要 1 次人工审批；批准后生成正确 `system-check.md`。
  - 长期偏好保存：14 次工具、8 次 `memory_curate` 参数失败、25.899 s；根因为工具实现要求 `session:/run:/file:` source，但 model-facing schema 未公开格式。最终用 `session:main` 成功，Daemon 重启后 1.941 s 可无工具召回。
- 完成内容：
  - 新增 `src/ui/shared/activity.ts`，将 tool started/updated/completed 按 `toolCallId` 合并成一个 `CoworkActivity`，统一 cowork 语义 label、target、running/succeeded/failed、result、duration 与 8 KB 脱敏详情；同时保留 run/compaction/retry/error/automation/agent/integration 活动。
  - TUI 区分 user 蓝、pSpore 绿、working 琥珀、success 绿、failure 红、memory 紫，并尊重 `NO_COLOR`/`TERM=dumb`；顶栏会以 120 ms spinner 在 Thinking / Writing response / 当前工作步骤间切换。
  - 会话不再重复显示 raw tool message，改为 `WORK STEPS` 卡片；`/work` 查看历史，`/work <ID-prefix>` 查看脱敏详情。配置 wizard 增加进度和步骤说明，顶栏在无 session 时回退显示已保存 model。
  - Electron renderer store 消费同一 `CoworkActivity` reducer，工具卡在原位更新状态点、语义 label、目标和结果，技术详情保持可折叠，其他活动不回退。
  - `memory_curate` schema 补齐 exact hash 与 source 格式；Shell risk 仅从 device 写入检测中排除精确 `/dev/null` 重定向，其他 `/dev/*` 仍需审批。
- 优化后真实 DeepSeek 结果：
  - 系统检查：4 次 `shell` + `edit` + `read`，8.487 s，0 失败、0 审批，正确生成 `system-check.md`。
  - 长期记忆：1 次 `read` + 1 次 `memory_curate`，6.690 s，0 失败，仅新增 1 条。Daemon 重启后 3.629 s 无工具正确召回“中文、开头决策、随后负责人与截止日期”。
  - 真实 TUI 文件任务：`edit` 从 `Updating file` spinner 原位变为 `Updated file`，显示 `92 B written · 14 ms`；生成的 `tui-brief.md` 内容精确，`/work` 历史与详情面板均正常。
- 验证方式与当前结果：针对性 typecheck 与 20 项 TUI/desktop/memory/policy 测试通过；`npm run check` 通过严格 typecheck、94 项测试和 production build；真 TTY 在 `160×45` 和 `96×30` 验证配色、动画、换行、工作历史与详情无溢出；`npm run test:electron` 通过 `1920×1080`、`1440×900`、`1180×720`、双主题、设置、owned/external Daemon、重连与 IPC allowlist。
- npm 发布门禁：`npm pack` 生成 265 entries、282293 bytes，SHA-1 `29939fc938e4e879c825ab24dcaf26508d11787f`，顶层只有 README/`dist`/`package.json`；全新 cache + prefix 安装后 `p-spore`/`pspore --version` 均为 0.1.4，从仓库外运行 help 成功，临时产物已清理。
- 发布结果：功能与版本提交 `c9d0152` 已 push 到 `origin/main`；通过 npm 短时浏览器 WebAuthn 流程发布 `p-spore@0.1.4`，未读取或保存 token/OTP。Registry 直连确认 `latest=0.1.4`、SHA-1 `29939fc938e4e879c825ab24dcaf26508d11787f`、SHA-512 `sha512-yIttaEGj5xw6hI4nae++7DMLowLr99RWkJgR6MASYHWvbOijba+0tgfiaaFobJf5TNFC3wPe2toVN/HEzebl4w==`，与本地包一致。
- Registry 实装：全新 cache/prefix 安装指定的 `p-spore@0.1.4`，`p-spore`/`pspore` 均报告 0.1.4；从远端包初始化全新 home、启动 Daemon 到 `ready`，`status`/`jobs` 经 UDS 成功，SIGTERM 后 socket 已清理。
- 当前状态：0.1.4 已在 GitHub main 与 npm registry 发布并完成全新用户实装验证；最新 `dist/` 已构建，验收 Daemon/TUI/Electron 进程全部停止，DeepSeek/npm 临时 home、临时凭据副本、发布认证 transcript 与安装目录已删除（不可恢复，均为本轮临时产物）。
- 遗留问题：桌面端首次启动引导、UDS 超长路径提示、Electron renderer 英文化未纳入本轮；sandbox/vector/remote/mobile 仍为非目标。

## 2026-08-13 16:54 CST — 0.1.4 Electron GUI AppImage 重新发行

- 阶段目标：为已发布的 npm 0.1.4 生成同版本 Linux x86_64 GUI AppImage，直接从发行包完成启动、视觉和安全验收后创建 GitHub Release。
- 完成内容：使用 Electron 43.3.0 / electron-builder 26.15.3 从提交 `d12bcbb` 构建 `release-dist/pspore-desktop-0.1.4-linux-x64.AppImage`；包内含最新共享 `CoworkActivity` reducer、TUI/GUI 工具语义与 0.1.4 版本元数据。
- 产物：156,349,369 bytes，mode `0755`，SHA-256 `02a3d74d669977284019c9ba623c42ccc912dee666337db60e2a74c79baad017`，Linux x86-64 ELF/AppImage 结构可执行。
- AppImage 本体验证：从全新临时 home 直接启动 AppImage，`daemonOwnership=owned`、`connection=connected`、reconnect 通过，退出后 socket/endpoint 均清理。检查 `1920×1080` 深/浅主题、设置/审批，以及 `1440×900`、`1180×720` 响应式布局；无 document overflow，composer/检查器可见，字号下限、password input、密钥不回读和 IPC allowlist 断言全部通过。人工检查 1920×1080 与 1180×720 截图无明显遮挡/溢出。
- 发布结果：发行前记录提交 `a2f9cef` 已 push；签名标签 `v0.1.4` 已 push 并以 `pSpore v0.1.4` 创建公开 GitHub Release，成为 Latest。远端资产 `pspore-desktop-0.1.4-linux-x64.AppImage` 的 media type 为 `application/vnd.appimage`，size 为 156,349,369 bytes，GitHub digest 为 `sha256:02a3d74d669977284019c9ba623c42ccc912dee666337db60e2a74c79baad017`。
- 远端反向验证：从 GitHub Release 全新下载该资产，重新计算 SHA-256 与本地/GitHub digest 完全一致，`file` 确认仍为 Linux x86-64 ELF/AppImage；下载验证目录已删除。Release URL：`https://github.com/advnljs/pSpore/releases/tag/v0.1.4`。
- 当前状态：0.1.4 GUI AppImage 已在 GitHub Release 发布并完成发行包本体与远端下载双重验证；本地构建产物保留在 ignored `release-dist/`，其他构建中间目录、smoke home/截图/报告和 release notes 临时文件已删除（不可恢复，均为本轮临时产物）。
- 遗留问题：electron-builder 依旧使用默认 Electron 图标且未设置 `desktopName`/WM_CLASS，不影响启动、布局或安全验收，已记录为后续打包体验待办。

## 2026-08-13 11:20 CST — CLI 侧补齐配置引导入口（0.1.3 待发布）

- 阶段目标：用户反馈裸跑 `p-spore` 只看到帮助、看不到配置引导入口；把引导补到 CLI 本身，而不只在 TUI 内。
- 完成内容：
  - 新增 `p-spore setup` 命令（`config wizard` 为同义写法），CLI 原生 5 步引导：provider、model、custom 时的 Base URL/API、thinking、API key；不依赖 TUI。
  - 裸跑 `p-spore`（无任何参数）且 `config.model` 为空时，先输出说明与 `setup` 指引；在交互式 TTY 下追加 `Run the model setup wizard now? [Y/n]`，接受即进入引导，拒绝则打印帮助。
  - `--help`/`help` 显式请求时只加指引横幅、不提问，保持可脚本化。
  - `helpText()` 增加 `setup` 与 `config wizard` 两行，使入口可被发现。
  - 新增 `readLineInput()` 明文单行输入；API key 仍走既有隐藏输入 `readSecretInput()`。
  - `modelNeedsSetup()` 在 home 尚不存在时判定为未配置，且不会因此创建目录；settings 异常不遮挡帮助输出。
- 修改文件：`src/cli/main.ts`、`test/unit/cli-config.test.ts`、`package.json`、`package-lock.json`、`src/version.ts`。
- 验证方式与结果：
  - `npm run check` 通过：typecheck、92 项测试、build 全绿；entrypoint 测试改为隔离临时 home，同时断言未配置时出现指引、配置后指引消失。
  - PTY 真机验证（注意 `script` 必须带 `-f` 才会实时刷新日志，否则轮询读不到输出）：裸跑弹出 `[Y/n]`，回车后依次走完 1/5→5/5，`config.json` 写入 `{"provider":"deepseek","model":"deepseek-v4-flash","thinking":"off"}`，并正确提示尚未配置 API key。
  - 已配置后裸跑不再出现指引横幅；`--help` 可见 `setup` 与 `config wizard`；非 TTY 下 `setup` 明确报错并指向 `config set`。
  - 临时 home 已清理。
- 当前状态：`p-spore@0.1.3` 已于 2026-08-13 11:26 CST 发布，`latest` 指向 0.1.3；全新 cache/prefix 从 registry 安装后，裸跑即出现引导、完整走完 5 步并写入 `config.model`、配置后引导消失，均已验证。
- 遗留问题：TUI 顶栏无会话时恒显示 `model not configured`；桌面端未加同样引导；Electron renderer 中文文案未英文化。

## 2026-08-17 21:34 CST — GUI/TUI 全面视觉与可用性优化（spore print 设计语言）

- 阶段目标：用统一的视觉识别重做 Electron 桌面端与 TUI 的呈现层，修掉主基准下的空区、层级失衡与文案不一致，信息架构与全部功能保持不变。
- 设计方向：确立 "spore print" 设计语言。深色为暖腐殖土底 `#141310` + 骨白文字，浅色为暖纸 `#ede9dc` + 墨字；`--accent`（骨白/墨）只用于主操作、焦点环与选中文本，饱和色留给状态语义：`--live` moss=存活/成功、`--honey`=等待/审批、`--rust`=失败、`--lichen`=用户消息。标识符（session id、会话标题、指标、状态、代码）统一 mono，人类语句用 sans。
- 桌面端完成内容：
  - 重写 `styles.css` 全量 token 与组件层；圆角 13/9/6、去掉发光与重阴影，`select` 用自绘 chevron，禁用态可见，`.composer:focus-within` 有明确焦点环。
  - 会话正文测量宽度收敛到 `820px`（原 980px），长代码块恢复容器内横向滚动；message meta 改为 mono 标签 + 细线分隔；代码块前后多余空行由 `appendRichText` 修剪。
  - 左栏用 `--session-depth` + `└` 型连接线呈现 agent 树，右侧标记从无意义的 `ROOT/L1` 改为真实会话状态；底部常驻 `工作区` 摘要（运行/MCP/资源/待批准），与 TUI WORKSPACE 同源指标，填掉长期空区。
  - `>=1600px` 默认打开检查器（此前 1920×1080 主基准右侧长期空白）；`1321–1599` 会话+对话双栏、`<=1320` 检查器抽屉、`<=1160` 会话栏抽屉，行为不变。
  - 审批弹层重新分配视觉权重：`拒绝` 为中性实心默认焦点，允许类操作改为 honey 描边（不再把“允许”做成最亮按钮）。
  - 设置弹层去掉装饰性 `01/02/03` 编号；全局删除 8 处装饰性 eyebrow，只保留 `ACTIVE SESSION` 与 `PERMISSION REQUIRED` 两个真正在标注内容的标签。
  - 空会话状态改为可点击的三条真实本地任务示例，点击填入输入框而不直接发送。
  - GUI 文案统一中文（notice、错误、空状态、工具输出摘要）；浅色主题 `--faint` 提到 `#746d5c` 以满足 4.5:1 小字对比度，并新增 `prefers-contrast: more` 兜底。
- TUI 完成内容：
  - 配色与桌面语义对齐（brand/bone 187、live 108、agent 151、lichen 109、honey 179、rust 174、memory 182、muted 245、faint 242）。
  - header/context 行改为左右分栏（`sideBySide`），会话内容自输入行向上生长（`anchorBottom`），左栏 SESSIONS 置顶、WORKSPACE 贴底（`composeColumn`）；子 agent 用 `└─` 分枝。
  - 消息角色改为固定 8 列 gutter 对齐；footer 去掉多余分隔线，节省一行正文空间；help 行的命令 token 用 bone 高亮；空会话给出三条英文示例任务。
- 修改文件：`src/desktop/renderer/styles.css`、`index.html`、`renderer.ts`、`store.ts`、`src/ui/tui/view.ts`、`test/unit/tui-store-view.test.ts`、`memory-bank/module-desktop.md`、`memory-bank/module-interface-protocol.md`。
- 验证方式与结果：
  - `npm run check` 通过：严格 typecheck、94 项测试、production build 全绿。
  - `npm run test:electron` 通过：1920×1080 主基准 + 1440×900 + 1180×720，双主题、设置、审批、owned/external Daemon、重连、字号下限与 IPC allowlist 断言全部通过；逐张人工检查深色/浅色/设置/审批/响应式截图。
  - 修复前基线 smoke 实际是失败的（`long code did not exercise contained horizontal scrolling`：980px 测量宽度下 fixture 长代码不再溢出）；收敛测量宽度后该断言恢复真实覆盖。
  - TUI `160×45` golden snapshot 哈希更新为 `95a5f403…1db57a9c`，并新增两条结构断言（对话贴近输入行、WORKSPACE 位于 SESSIONS 之下）；`96×30` 单栏渲染同步核对。
- 当前状态：最新代码已构建到 `dist/`，桌面 smoke 与全量测试均基于当前工作树；本轮验收用的 Daemon/Electron 进程已随 smoke 结束退出，临时 home 与截图位于系统临时目录，未进入仓库。
- 遗留问题：`src/ui/shared/activity.ts` 的 cowork label/summary 仍是英文（TUI/CLI 要求英文且两端共用），中文 GUI 内呈现为混排；transcript 每次渲染整树重建，长会话下有性能风险，均已记入 `todo.md`。

## 2026-08-18 — GitHub Actions 自动构建 GUI 并发布到 Release

- 阶段目标：增加 GitHub CI，在推送版本 tag 时自动构建 Linux Electron GUI AppImage 并放到 GitHub Release。
- 完成内容：
  - 抽出共享打包配置 `electron-builder.yml` 与脚本 `scripts/package-desktop.sh`，产物仍为 `pspore-desktop-<version>-linux-x64.AppImage` 及 SHA-256。
  - `package.json` 增加 `package:desktop`；本地 `scripts/release.sh` 改为调用同一打包脚本，并在 Release 已存在时上传而不是失败。
  - `.github/workflows/ci.yml`：PR 与 `main` 上运行 `npm run check`，并校验提交的 `dist/` 与当前构建一致。
  - `.github/workflows/release.yml`：推送到 `main` 或与 `package.json` 版本一致的 `v*` tag 时构建 AppImage，并直接创建或更新 `v<version>` GitHub Release（不再只留在 Actions artifact）。
- 修改文件：`.github/workflows/ci.yml`、`.github/workflows/release.yml`、`electron-builder.yml`、`scripts/package-desktop.sh`、`scripts/release.sh`、`package.json`、`memory-bank/*.md`。
- 验证方式与结果：
  - `npm run check` 通过：严格 typecheck、94 项测试、production build 全绿；`git diff --exit-code -- dist` 无差异。
  - 本环境用 Node `v24.19.0` 执行 `bash scripts/package-desktop.sh 0.1.4`：electron-builder `26.15.3` 产出 `release-dist/pspore-desktop-0.1.4-linux-x64.AppImage`（约 150M，mode `0755`，ELF x86-64），SHA-256 `8bebd70eff1ffceb88245637081b8ee2250ad09321b0650f58c1541c14c072f4`。本地产物在 ignored `release-dist/`，未提交。
  - 顺带修复 `scripts/release.sh` / `package-desktop.sh` 的 Node 主版本检查（原先把 JS `true` 误当成 `"1"`，会在 Node 24 上误报不合格）。
- 当前状态：CI 与 Release 工作流已加入仓库并完成本地打包验证。合并到 `main` 后，Release 工作流会把 AppImage 直接上传到 `v<package.version>` GitHub Release。
- 遗留问题：electron-builder 默认图标与 WM_CLASS 仍待补齐；AppImage 本体视觉 smoke 仍需在发行前按既有约束从包本身跑 `--smoke-dir/--smoke-fixture`。

## 2026-08-20 — 桌面 zip 发行、纵向铺满与 LLM 代理 Cookie

- 阶段目标：把 GUI 发行从 AppImage 改为可解压的压缩包（含一键创建桌面快捷方式），另提供不含 Chromium 的 overlay 覆盖升级包；修复主界面初始未纵向铺满；调用 LLM proxy API 时支持设置 Cookie。
- 完成内容：
  - 版本升到 `0.1.5`。
  - `electron-builder.yml` 改为 linux `dir`；`scripts/package-desktop.sh` 产出全量 `pspore-desktop-<version>-linux-x64.zip`（含可执行 `创建桌面快捷方式.sh`）与 overlay `pspore-desktop-<version>-linux-x64-overlay.zip`（仅 `resources/app.asar` + `覆盖升级.sh`）。
  - 共享 LLM settings 增加可选 Cookie：私有文件 `credentials/<provider>.cookie`（`0600`），`models.json` 通过 `headers.Cookie` 的 `!cat` 引用，GUI/TUI/CLI 同步，read API 只返回 `hasCookie`。
  - 桌面 CSS 改为 `body` flex + `.app-shell`/`workspace-grid`/`panel` 纵向拉伸，去掉初始 `translateY` 动画，首屏铺满窗口高度。
- 验证方式与结果：
  - Node `v24.19.0`：`npm run check` 95 项测试、typecheck 与 production build 通过。
  - `npm run test:electron`：1920×1080 / 1440×900 / 1180×720、双主题、设置 password（含 Cookie）、密钥不回读通过。
  - 本地打包：全量 zip 147M，SHA-256 `c1e3531777361e57115d1cf29b5a97c42111d91affc07673272c9db32b6079b9`；overlay zip 21M，SHA-256 `813fab8e001eb4c7fd3a4fb4a4e5ba7ed09c4f64356de3ed37ebd8c42856868a`。
- 当前状态：代码与 `dist/` 已更新；GitHub Release `v0.1.5` 上传全量 zip 与 overlay zip。

## 2026-08-21 — GUI Markdown 渲染、Bypass 授权模式与首屏铺满修复

- 阶段目标：增强桌面端 Markdown 渲染；提供跳过所有授权确认的 bypass 选项；修复 GUI 初始未占满窗口高度。
- 完成内容：
  - 新增共享纯解析器 `src/ui/shared/markdown.ts`（CommonMark/GFM 子集）：ATX 标题、围栏代码（含 streaming 未闭合围栏）、引用、有序/无序/任务列表与嵌套、分隔线、GFM 表格与对齐、行内 code/strong/em/strike/链接与转义；带深度上限，非法或不成对标记原样保留。
  - 新增 `src/desktop/renderer/markdown-view.ts` 只用 `createElement`/`textContent` 构建 DOM（不使用 `innerHTML`，符合既有 CSP 与渲染约束）；代码块带语言标签与复制按钮（`navigator.clipboard` 失败时回退 `execCommand`）；链接因主进程禁止外部导航而渲染为惰性文本 + 可复制 URL，非 http/https/mailto/file 协议不识别为链接。
  - `renderMessage` 与 streaming 消息统一走 Markdown 渲染，`styles.css` 增加 spore print 风格的标题、列表、任务勾选、引用、表格（自身横向滚动）、行内 code 与链接样式。
  - 共享 settings 契约增加 `permissionMode`，写入 `config.permissions.mode`：GUI 设置弹层新增“权限”区与 bypass 风险告警；TUI `/config permissions MODE`；CLI `config permissions MODE`（`bypass` 为 `allow_all` 别名），`config show` / `/config` 均显示当前模式。owned Daemon 保存后自动重启生效，external Daemon 提示重启。
  - 修复首屏纵向留白：`.app-shell` 由固定三行 grid 改为 flex column（连接横幅 `display:none` 时原模板仍保留空轨道与 8px gap）；`desktopWindowOptions` 按主显示器 work area 收敛初始尺寸（1920×1080 content 在 1080p 屏上原本超出屏幕底部 31px），首次显示时 `maximize()`；窗口 `backgroundColor` 对齐 `--canvas`。
  - Electron smoke 新增断言：`app-shell` 高度等于 viewport、workspace 底部留白 ≤12px（三档分辨率均校验）、权限下拉选项固定四项、切到 bypass 时风险告警出现且切回后消失。
- 修改文件：`src/ui/shared/markdown.ts`、`src/desktop/renderer/markdown-view.ts`、`src/desktop/renderer/renderer.ts`、`src/desktop/renderer/index.html`、`src/desktop/renderer/styles.css`、`src/desktop/main.ts`、`src/desktop/security.ts`、`src/desktop/smoke-fixture.ts`、`src/settings/llm-settings.ts`、`src/settings/llm-settings-service.ts`、`src/cli/main.ts`、`src/ui/tui/tui-app.ts`、`src/ui/tui/commands.ts`、`README.md`、`test/unit/markdown.test.ts`、`test/unit/desktop-settings.test.ts`、`test/unit/desktop-security.test.ts`、`test/unit/desktop-ipc-validation.test.ts`、`test/unit/cli-config.test.ts`、`memory-bank/*.md`。
- 验证方式与结果：
  - Node `v24.19.0`：`npm run check`（typecheck + 128 项测试 + production build）通过。
  - `npm run test:electron` 通过：1920×1080 主基准与 1440×900、1180×720 补测，双主题、设置、字号、owned/external Daemon、重连、IPC allowlist，以及新增的铺满与 bypass 告警断言。
  - Xvfb 实测窗口尺寸：1920×1080 屏由原先 content bottom 1111（越界 31px）收敛为 1079；1366×768 与 2560×1440 下 `app-shell` 高度均等于 viewport，workspace 底部仅剩 10px 设计留白。
  - Markdown 解析器 16 项单测覆盖标题/围栏/未闭合围栏/列表切换/任务项/表格/行内标记/危险链接协议/深度上限。
- 当前状态：版本升到 `0.1.6`，源码与 `dist/` 已同步重建并推送到 `main`（commit `98888cb`）。GitHub Actions `CI` 与 `Release desktop` 均 success，已发布 https://github.com/advnljs/pSpore/releases/tag/v0.1.6 ，含 `pspore-desktop-0.1.6-linux-x64.zip` / `-overlay.zip` 及各自 SHA-256。 已按发行验收要求直接从 Release 下载全量 zip，`sha256sum -c` 通过，并用包内 `pspore-desktop --smoke-dir --smoke-fixture` 在 Xvfb 2048×1200 下跑通全部断言（owned Daemon、双主题、三档布局、`app-shell` 高度 1080/900/720、workspace 底部留白均为 10px、权限四模式与 bypass 告警）。
- 遗留问题：Markdown 链接仍不可点击跳转（主进程按安全基线禁止外部导航）；`allow_all` 只是策略放开，不构成沙箱；本轮未发布 npm 新版本。

## 2026-08-22 — 打包流程并入本地 release 二进制包

- 阶段目标：按用户新 spec，让每次打包在本地同时生成 CLI release 二进制包，且二进制产物保持被 Git 忽略。
- 完成内容：
  - 新增 `scripts/build-cli-binary.sh`：从 `dist/cli/main.js` 经 esbuild CJS bundle、`import_meta` 补丁、Node SEA blob 与 postject 注入，产出 `release-dist/pspore-<version>-linux-x64`，并自检 `version` 与 `--help`；完成后清理中间产物（bundle/blob/sea-config）。
  - `scripts/package-desktop.sh` 在产出全量 zip 与 overlay zip 后调用上述脚本，`npm run package:desktop` 现在一次性生成桌面双 zip + CLI 二进制。
  - `scripts/release.sh` 删除内联 SEA 构建逻辑，改为复用 `build-cli-binary.sh`，上传行为与产物清单不变。
  - `memory-bank/specs.md` 增加对应约束与本地打包验收标准（2026-08-22）。
- 验证方式与结果：
  - `npm run package:desktop` 实跑通过：全量 zip 147M（sha256 `1b09c93d…265c008`）、overlay zip 21M（sha256 `7627bd6c…85d039c`）、CLI 二进制 140M。
  - 二进制自检：`pspore-0.1.6-linux-x64 version` 输出 `pSpore 0.1.6 (Pi 0.84.1, Node 24.19.0)`，`--help` 正常（50 行）。
  - `git check-ignore` 确认二进制与 zip 均被 `.gitignore` 的 `release-dist/` 规则忽略，`git status` 无打包产物。
- 当前状态：脚本改动与 memory-bank 已提交；`release-dist/pspore-0.1.6-linux-x64` 留在本地供直接使用。
- 遗留问题：CI（`release.yml`）仍只上传桌面双 zip，不上传该 CLI 二进制（沿用 `scripts/release.sh` 手动发布路径）；如需 CI Release 也附带二进制需另行确认。

## 2026-08-22（下午）— 本地 release 产物管线固化

- 阶段目标：落实"每次都构建和 release 一样的可执行二进制目录到本地"的 spec，并补齐 GUI 重构后缺失的最新打包。
- 完成内容：
  - `scripts/package-desktop.sh` 新增步骤：每次打包自动把 staging 内容复制为 `release-dist/pspore-desktop-<version>-linux-x64/` 可执行目录（与全量 zip 内容一致，等价 release.sh 的解压结果）。
  - 重新执行 `npm run package:desktop`：全量 zip、overlay zip、sha256、SEA CLI 二进制、可执行目录全部刷新至 c688a50（含 cobalt paper GUI + GSAP vendor），已用 grep 确认 app.asar 内含新样式与 gsap 脚本引用。
- 验证方式与结果：
  - 打包脚本 exit=0；CLI 二进制自检 `--help` OK；产物时间戳与内容核验通过。
- 当前状态：spec 已记录到 `memory-bank/specs.md`，本地产物与最新代码一致。
- 遗留问题：无新增。

## 2026-08-26 — 生产 Daemon 改由 systemd 用户服务托管

- 阶段目标：让完整 pSpore 后端成为可自动注册、登录后自启、异常重启的系统服务；GUI/TUI 仅作为客户端壳，退出时不再关闭后端。
- 完成内容：
  - 新增 `SystemServiceManager`，以私有、原子方式维护 XDG `systemd/user` unit，执行 `daemon-reload`、`enable --now`、重启、状态、日志和卸载；unit 不经 Shell 启动，包含 `Restart=always`。
  - 新增 Node/npm、SEA 和 Electron-as-Node 三类稳定启动命令生成器；默认 home 使用 `pspore.service`，自定义 home 使用稳定哈希 unit 名，避免多实例冲突。
  - CLI 新增 `service install|start|restart|stop|status|logs|uninstall`；TUI 启动时自动确保服务已安装并运行，退出只断开连接。
  - Electron 生产启动自动确保 systemd 服务并仅维护 UDS bridge；设置保存后重启服务并重连。桌面 smoke 测试继续使用隔离的 `DaemonSupervisor`，不污染真实用户服务。
  - 启动前会温和关闭旧版非 systemd 管理的 Daemon，以避免旧锁和 socket 阻止迁移；尝试启用 user linger，并在权限不足时返回可理解警告。
- 修改文件：`src/service/*`、`src/cli/main.ts`、`src/desktop/main.ts`、`test/unit/system-service.test.ts`、`README.md`、`docs/project-overview.md`、`memory-bank/*`，以及同步构建的 `dist/`。
- 验证方式与结果：`npm run check` 通过（严格 typecheck、117/117 测试、production build）；新增 4 项服务测试覆盖 unit 转义、隔离 systemd 生命周期、三类发行启动命令与多 home 命名；`git diff --check` 通过。
- 当前状态：源码与 `dist/` 已同步；生产客户端不再拥有或随退出停止后端。尚未在本阶段启动真实用户服务，待后续会话协议改造完成后用最新完整服务做端到端验收。
- 遗留问题：跨 session 恢复、自动 follow-up/队列直接发送、compact 设置、流式 Markdown/虚拟渲染和桌面快捷方式仍在本次任务后续阶段实现。

## 2026-08-26 — 多根 session 恢复与统一发送队列

- 阶段目标：支持跨客户端/跨服务重启的新建与切换 session，启动加载完整历史；删除 GUI 三模式 composer，让普通发送自动排队，并给每条 follow-up 提供“继续排队/直接发送消息”。
- 完成内容：
  - 新增私有原子 `SessionCatalog`，持久映射根 session ID、标题、时间、cwd 与 Pi JSONL；服务 ready 前逐个 `resume`，旧安装无 catalog 时只迁移最近的 legacy JSONL 为 `main`。agent/automation 临时 session 不进入目录。
  - Application 新增 `session.create`、`session.queue.send-now`；`session.prompt` 默认 `auto`，空闲时 prompt、运行中时 follow-up。根 session metadata 随 Kernel snapshot 进入 GUI/TUI；每个根 session 注册独立 subagent root。
  - Pi adapter 增加 follow-up 提升操作：清空并保持原队列顺序，把指定 follow-up 重排到 steering 队列，不重复发送消息。
  - GUI 左栏新增 `＋` 并立即切换新会话，所有 prompt/abort/compact/spawn 都使用当前 session；删除 Prompt/Steer/Follow-up 下拉。排队卡逐条显示“继续排队”和“直接发送消息”。
  - TUI 新增 `/new [TITLE]`、`/send-now N`，`/select` 可切换任意根会话及历史；普通输入不再因运行中而拒绝。CLI 新增 `sessions`、`session new [TITLE]` 与 `prompt --session ID TEXT`。
- 修改文件：`src/sessions/session-catalog.ts`、`src/application/agent-application.ts`、`src/daemon/daemon.ts`、`src/pi/pi-runtime-adapter.ts`、`src/domain/runtime.ts`、`src/agents/agent-manager.ts`、`src/ui/shared/presentation.ts`、`src/ui/tui/*`、`src/desktop/ipc-contract.ts`、`src/desktop/renderer/*`、`src/cli/main.ts`、相关测试/文档及同步构建的 `dist/`。
- 验证方式与结果：
  - `npm run check` 通过：严格 typecheck、124/124 测试、production build。
  - 新增真实 Pi contract 验证队列提升后的用户消息顺序为“指定直接发送项 → 其余继续排队项”，且不重复；Daemon 集成测试验证多 session 创建、服务重启恢复标题/完整历史、auto follow-up 与 send-now。
  - `npm run test:electron` 通过：PC 主基准 `1920×1080`，补测 `1440×900`、`1180×720`，双主题、设置、排版、smoke Daemon ownership、重连和 IPC allowlist 全绿。
  - TUI 主基准 `160×45` golden 与 `96×30` 补测通过，并新增“继续排队/直接发送消息”逐项文案断言。
- 当前状态：源码与 `dist/` 同步构建；全部根 session 会在服务启动时加载，GUI/TUI composer 已统一。当前 smoke 使用隔离 Daemon，未改动真实用户 home/service。
- 遗留问题：自动 compact 设置、流式 Markdown/字符清理、GUI/TUI 长历史虚拟渲染和桌面快捷方式仍在后续阶段。

## 2026-08-26 15:27 CST — 自动 compact、流式 Markdown 与长历史虚拟渲染

- 阶段目标：让自动 compact 长度可配置，清理正文中的内部工具标记，并让 GUI/TUI 在恢复长历史后保持流畅。
- 完成内容：
  - `config.context.autoCompaction` 增加 `enabled/reserveTokens/keepRecentTokens`；缺少字段的旧 v1 config 自动使用 `true/16384/20000`。共享 settings 接入 GUI“自动压缩”、TUI/CLI `config compact`，保存后服务重启应用到全部新建/恢复 session。
  - Pi adapter 为每个 session 注入同一 compact 策略；assistant transcript 只提取公开 text block，不再把 tool call/thinking 合成为 `[tool:shell]` 等正文。
  - GUI streaming frame 合并到 animation frame；store 不再每帧深拷贝完整 Kernel。新增 Fenwick tree 变高虚拟列表、测量校正和 128 项消息 DOM LRU，只渲染视口与 overscan。
  - TUI store 同样复用不可变快照引用，历史从尾部反向格式化到 `rows + offset + overscan` 即停止；Braille spinner 改为兼容最小 Linux console 的 ASCII，GUI 字体链补 Emoji/Symbol fallback。
- 修改文件：`src/settings/*`、`src/config/config.ts`、`src/pi/pi-runtime-adapter.ts`、`src/daemon/daemon.ts`、`src/ui/shared/virtual-list.ts`、GUI/TUI renderer/store、smoke fixture、相关测试/文档及同步 `dist/`。
- 验证方式与结果：
  - `npm run typecheck` 通过；49 项针对性 unit/contract 测试通过，含旧 config 兼容、compact 持久化、工具标记清理、10000 条 TUI/虚拟索引性能边界。
  - `npm run test:electron` 通过；PC 主基准 `1920×1080`，补测 `1440×900`、`1180×720`。fixture 含 1007 条权威历史并断言实际 DOM 少于 40，同时覆盖 streaming Markdown、compact 设置、双主题、重连、owned/external Daemon 与 IPC 安全。
  - 首轮 smoke 捕获到 browser renderer 因共享常量误导入 Node config 模块而被 CSP 阻止；已拆出 browser-safe `compaction-settings.ts` 后在相同压力 fixture 复跑通过，未放宽 CSP。
  - `npm run package:desktop` 通过并刷新本地产物：全量 zip 149M（sha256 `3c56e6d5…23180878`）、overlay 23M（sha256 `dc65c344…569424f`）、140M SEA CLI（`version` 与 61 行 `--help` 自检通过）及可执行目录；均位于被 Git 忽略的 `release-dist/`。
- 当前状态：源码与 `dist/` 已同步构建；compact/Markdown/虚拟历史阶段完成，尚未启动真实用户 service。
- 遗留问题：Linux 快捷方式、overlay 跨版本升级验证与最终完整打包/系统服务端到端验收仍待后续阶段。

## 2026-08-27 09:40 CST — Linux 快捷方式与 `v0.1.5 → 0.1.6` 无 Chromium 升级

- 阶段目标：修复 zip 内 `.desktop` 无法启动的问题，并确认不含 Chromium 的 overlay 能从上一版真实发行物安全升级到当前版本。
- 完成内容：
  - 快捷方式安装器不再直接把安装目录和错误的 `Path="..."` 写进 Desktop Entry；改为固定 XDG launcher + `0600` 安装路径记录，launcher 进入真实安装目录后启动 GUI，并将诊断写到 `XDG_STATE_HOME/pspore/desktop-launcher.log`（1 MiB 轮转、右键可打开日志）。
  - overlay 从单个盲覆盖 `app.asar` 改为完整应用 payload（`app.asar`、`app.asar.unpacked`、`app-update.yml`），仍不包含 Electron/Chromium。manifest 固定应用版本、Electron 精确版本、Linux/x64 与目录 SHA-256；updater 使用目标 Electron-as-Node 验证兼容性和 payload，升级前后执行 CLI 自检，原子替换顶层资源，保留 `.pspore-backup-*` 并重启匹配的 systemd unit。
  - 修复 Electron ASAR hook 对完整性校验的干扰（hash 时 `process.noAsar=true`）；修复虚拟历史仍使用 CSS smooth scroll 导致 1007 条历史自动尾随停在中段的问题，改为即时窗口定位。smoke 不再要求长代码块与 streaming 尾部同时存在于同一虚拟 DOM 窗口，而是在独立捕获状态验证两者。
  - GitHub Release notes、本地 release 脚本、README 与中文项目说明已同步新的执行方式和兼容门禁。
- 修改文件：`scripts/linux/create-desktop-shortcut.sh`、`scripts/linux/apply-overlay-upgrade.sh`、`scripts/package-desktop.sh`、`scripts/release.sh`、`.github/workflows/release.yml`、`src/desktop/main.ts`、`src/desktop/renderer/styles.css`、`test/integration/release-scripts.test.ts`、同步 `dist/`、README/docs 与 memory-bank。
- 验证方式与结果：
  - 新增 3 项发行脚本集成测试：稳定 launcher/日志、完整 payload 替换+回滚+服务重启、篡改 payload 写入前拒绝；最终 `npm run check` 通过 TypeScript 检查、132/132 测试与生产构建。
  - 旧脚本生成的 `Path="..."` 被 `desktop-file-validate` 明确警告为非绝对路径；新脚本在安装目录含空格和 `%` 时通过 validator，并由隔离 XDG/HOME 下的 `gtk-launch pSpore.desktop` 实际启动到 launcher 日志。
  - 下载 GitHub `v0.1.5` 全量 zip 并通过其 SHA-256；旧目录实测 `pSpore 0.1.5 / Electron 43.3.0 x64`。应用当前 29M overlay 后变为 `pSpore 0.1.6`，Electron 仍为 `43.3.0/x64`；从该升级目录执行 Electron smoke 通过 owned Daemon、connected、1920×1080、1007 条权威历史仅 7 个消息 DOM、streaming 可见且尾部距离 0。
  - `npm run test:electron` 通过 external/owned Daemon、1920×1080 主基准、1440×900、1180×720、双主题、设置、安全与重连；人工复核升级目录的 1920×1080 明/暗截图，无明显溢出、遮挡或旧界面。
  - 最终本地产物：全量 zip 149M，SHA-256 `b4e5465109b386657fb1cc83ccb514af27e01481d0bfd3e64ff7147920510552`；overlay 29M，SHA-256 `16d620dd9f0ea9c148007d8ee9f7bf5e448612011bf53ba1e0ef1fcf36758a3c`；SEA CLI 140M，SHA-256 `b508219de7363d07b44e88489402249ba09c0256ebab416320bb27a3a73a7e84`，`version` 与 61 行 `--help` 自检通过。overlay 文件名扫描未发现 Electron/Chromium 运行时文件。
- 当前状态：快捷方式与上一版跨版本升级目标均完成；构建/视觉验收进程已退出，本地 `release-dist/` 保留最新可运行目录和被忽略的发行产物。
- 遗留问题：产品图标/WM_CLASS、GUI activity 中英混排、Markdown 外链与代码高亮等既有非本轮问题仍见 `todo.md`。

## 2026-08-27 11:03 CST — `0.1.7` 发布候选、thinking 分流与 `v0.1.6 → 0.1.7` 覆盖升级

- 阶段目标：把本周已完成的系统服务、多 session、统一发送、compact、流式/虚拟历史和安装升级修复作为新版本 `0.1.7` 发布；修正 reasoning 混入正文的问题，并用上周官方 `v0.1.6` 基线验证无 Chromium overlay。
- 完成内容：
  - 版本统一升到 `0.1.7`；增加自动测试，约束 `package.json`、`package-lock.json` 根版本和 `src/version.ts` 始终一致。
  - `message.thinking.delta` 与正文 delta 在共享 reducer、Desktop IPC/bridge、GUI 和 TUI 中拆为独立通道；GUI 使用“思考中”临时面板，TUI 使用 `thought` gutter，`message.completed` / run settle / error / session replacement 后自动清除，不进入最终 Markdown 或历史。
  - Release workflow 改为只接受匹配 package 版本的新 annotated `v*` tag；已有 tag/Release 时拒绝覆盖，普通 `main` push 只跑 CI。CLI、全量 zip、overlay zip 均生成并发布 SHA-256；预发行版本按 SemVer 后缀自动标记 prerelease。
  - 本地发布脚本改为固定 `npm ci → npm run check → 完整打包 → 六项资产/可运行目录校验 → annotated tag push`，不再调用 `gh release upload --clobber`。
- 修改文件：共享 protocol state、Desktop bridge/IPC/renderer/smoke、TUI store/view、相关 contract/unit/integration tests、版本与打包/Release 脚本、README/docs、同步构建的 `dist/` 与 memory-bank。
- 验证方式与结果：
  - `npm run check` 通过：严格 typecheck、135/135 测试和 production build 全绿；`release.yml` 通过 YAML parser，发布脚本通过 `bash -n`。
  - `npm run test:electron` 通过 external/owned Daemon、`1920×1080` 主基准及 `1440×900`、`1180×720`；两份报告均为 `thinkingVisible=true`、`thinkingSeparate=true`、`thinkingHiddenAfterCompletion=true`、`legacyComposerModes=0`，1007 条权威历史只渲染 7 个可见消息节点。人工复核深/浅截图，运行态思考与正文分区，完成态思考区消失。
  - 官方 `v0.1.6` tag 已拉取并确认指向上周提交 `98888cb9ee0c32f8ccd437bf7218e7437259a2db`。该 Release 创建于 8 月 21 日，但现有附件创建于 8 月 27 日，不能作为旧二进制基线；因此从 tag 的干净 detached worktree 执行 `npm ci` 和原版 `npm run package:desktop`，还原出自检为 `pSpore 0.1.6 / Electron 43.3.0 x64` 的全量安装。
  - 对还原安装应用本地 `0.1.7` overlay 成功：版本变为 `pSpore 0.1.7`，Electron 保持 `43.3.0/x64`；`pspore-desktop`、`chrome-sandbox`、`libffmpeg.so` 的升级前后 SHA-256 分别保持 `57defb64…e973d`、`d7d2a29b…43cc9`、`d80e1fdb…ff03`，并生成 `.pspore-backup-*`。从升级目录直接启动 Daemon + GUI 后连接为 `connected`，`1920×1080` smoke 与 thinking/composer/虚拟历史断言全部通过。
  - 本地 `0.1.7` 全套产物完成并通过三份 `sha256sum -c`：CLI `e6079825…f930`（146,148,544 bytes）、全量 zip `30eb5a98…950e`（155,294,013 bytes）、overlay `22774161…87b7`（29,767,197 bytes）；overlay manifest 为 `0.1.7 / Electron 43.3.0 / linux x64`，文件名扫描未发现 Electron/Chromium 运行时文件。
- 当前状态：本地 `0.1.7` release candidate 与上周基线升级验收完成；尚待提交并推送 `main`、等待 CI、创建 `v0.1.7` annotated tag、等待 GitHub Release，并从远端重新下载资产做最终复验。
- 遗留问题：旧 `v0.1.6` Release 附件已被历史流程覆盖，无法再作为上周原始二进制证据；本轮保持其现状、不再次覆盖，改以稳定 tag 源码还原。既有非本轮产品待办继续见 `todo.md`。

## 2026-08-27 15:18 CST — 修复 systemd 245 用户服务启动并准备 `0.1.9`

- 阶段目标：修复 `pspore.service` 的 bad unit file setting，让发行目录桌面应用能自动安装并启动真实用户服务；修通新版本 Release 的 annotated tag 校验。
- 完成内容：
  - 定位到 systemd 245 将 `WorkingDirectory="/home/ljdavns/.pspore/workspace"` 的整值引号视为路径字符，从而判定路径不是绝对路径；`WorkingDirectory` 改为 directive 专用的无整值引号绝对路径序列化，并继续将 `%` 转义为 `%%`。`ExecStart` 与 `Environment` 保持安全的逐参数 quoting。
  - 回归测试覆盖无引号 `WorkingDirectory`、路径空格和 `%`，并保留命令/环境转义与无 Shell 启动断言。
  - 远端不可变 `v0.1.7` annotated tag 的 Release workflow 因 checkout 把 tag ref 物化为 peeled commit 而失败；`fetch-depth: 0` + `fetch-tags: true` 仍会被 action 最后的 commit refspec 覆盖，`v0.1.8` 实跑捕获相同失败。最终改为直接读取 origin 的 tag object 与 `^{}` peeled commit，并验证 peeled commit 等于 `GITHUB_SHA`，新增配置回归断言。
  - 因远端 `v0.1.7`、`v0.1.8` tag 已存在且不得移动，版本统一升到 PATCH `0.1.9`，同步 `package.json`、lockfile、`src/version.ts` 与 `dist/`。
- 修改文件：`src/service/system-service.ts`、`test/unit/system-service.test.ts`、`.github/workflows/release.yml`、`test/unit/version.test.ts`、版本文件、同步构建的 `dist/` 与相关 `memory-bank/*`。
- 验证方式与结果：
  - 针对性测试 6/6 通过；`npm run check` 通过严格 typecheck、136/136 测试和 production build。
  - `npm run package:desktop` 通过，生成 `0.1.9` SEA CLI、全量 zip、overlay zip、三份 SHA-256 与可运行目录；三份 `sha256sum -c` 全部成功。CLI SHA-256 为 `511f7840…3b932`，全量 zip 为 `f922e42d…f6d9a`，overlay 为 `fd346a08…91135`。
  - 从 `release-dist/pspore-desktop-0.1.9-linux-x64/pspore-desktop` 在真实 X11 会话启动后，unit 自动更新为 `WorkingDirectory=/home/ljdavns/.pspore/workspace`；`systemd-analyze --user verify pspore.service` 无错误，service 为 `enabled/active`，主进程 PID 126591，Daemon `ready`，GUI 使用最新工作树产物运行。
  - `npm run test:electron` 通过：PC 主基准 `1920×1080`，并补测 `1440×900`、`1180×720`，双主题、设置、排版、owned/external Daemon、重连与 IPC allowlist 全绿。
- 当前状态：本地 `0.1.9` 修复、真实服务与 GUI、完整构建/打包/视觉验收均通过；等待提交/push `main`、CI、新 annotated tag、GitHub Release 与远端资产复验。
- 遗留问题：`v0.1.7`、`v0.1.8` 保留不可变失败 tag 且没有 Release；不移动、不删除、不覆盖。既有非本轮待办继续见 `todo.md`。

## 2026-08-27 15:56 CST — 修复聊天历史强制贴底并准备 `0.1.10`

- 阶段目标：聊天窗口首次默认贴底，但允许用户稳定上滚浏览；浏览期间无新消息或收到新输出都不得自动回底，用户回到底部后恢复尾随。
- 完成内容：
  - renderer 增加独立 `followTail` 状态，session 切换时默认开启；scroll 事件通过 24px 边界判断暂停/恢复尾随，不再在每次 render 中用瞬时位置重新推断。
  - transcript 高度测量 RAF 不再捕获上一帧 `shouldPin`，而是执行时读取最新尾随意图，消除用户上滚与旧测量回调之间的竞态。
  - Electron smoke 的 1007 条长历史 fixture 增加三段真实交互：上滚静置保持位置、浏览时收到 streaming delta 保持位置、回到底部后完成消息继续贴底。
  - 用户可见修复按 SemVer 升 PATCH `0.1.10`；源码、lockfile 与 `dist/` 已同步。
  - 上一阶段 `v0.1.9` GitHub Release 已成功发布；重新下载六项资产后三份 `sha256sum -c` 全部成功，SEA CLI 与桌面包内 CLI 均为 `0.1.9`，包内 Electron 为 `43.3.0/x64`。
- 修改文件：`src/desktop/renderer/renderer.ts`、`src/ui/shared/virtual-list.ts`、`src/desktop/main.ts`、`test/unit/virtual-list.test.ts`、版本文件、同步 `dist/` 与相关 `memory-bank/*`。
- 验证方式与结果：
  - `npm run check` 通过：严格 typecheck、137/137 测试和 production build。
  - `npm run test:electron` 通过：PC 主基准 `1920×1080`，补测 `1440×900`、`1180×720`；新增滚动三段断言与双主题、设置、排版、owned/external Daemon、重连、IPC allowlist 全绿。
  - 规范化 `scripts/release.sh 0.1.10` 再次通过 `npm ci → npm run check → 完整打包`；本地三份 `sha256sum -c` 成功。SEA CLI SHA-256 为 `a6de58e6…27da1b`，全量 zip 为 `76aabd9d…e0b791`，overlay 为 `2a2296f9…b26e4e`；CLI 输出 `pSpore 0.1.10 (Pi 0.84.1, Node 24.19.0)`。
  - 从 `release-dist/pspore-desktop-0.1.10-linux-x64/pspore-desktop` 在真实 X11 会话启动；真实 `pspore.service` 已更新到该目录，状态 `enabled/active`，PID 201877，Daemon `ready`，`WorkingDirectory=/home/ljdavns/.pspore/workspace`。
  - commit `f6c29f8` 已推送 `main`；CI run `33051992448` success，包含 typecheck/test/build 与提交态 `dist` 一致性校验。annotated tag `v0.1.10` 的 object 为 `eab1bd7…12f2`，peeled commit 为 `f6c29f8…882c`；Release workflow run `33052377059` success。
  - GitHub Release `v0.1.10` 已发布并从远端重新下载六项资产；三份随包 SHA-256 校验全部成功。远端 CLI/全量 zip/overlay digest 分别为 `7ca4554e…b6c86`、`f21d3ccd…98385`、`e68f1438…c603e`；SEA CLI 与包内 CLI 均为 `0.1.10`，包内运行时为 Electron `43.3.0`、Node `24.18.1`、Linux x64，overlay manifest 为 `0.1.10 / 43.3.0 / linux x64`。
- 当前状态：聊天历史滚动修复、`0.1.10` 本地与远端不可变发行、真实最新 GUI/服务全部完成并验证。
- 遗留问题：既有非本轮产品待办继续见 `todo.md`；MESA performance warning 不影响功能，未为本轮擅自修改系统 sysctl。

## 2026-08-27 21:38 CST — 修复新会话 JSONL 缺失与直接发送消息延迟展示并准备 `0.1.11`

- 阶段目标：兼容 Pi 延迟创建 session JSONL 的行为，修复桌面新建会话 `realpath ENOENT`；让已提升为直接发送的消息在当前 tool 结束前立即可见。
- 完成内容：
  - 定位到 Pi `v0.84.1` 的 `SessionManager.create/newSession` 会先返回目标路径，默认延迟到首次 assistant 持久化才创建文件；原 `SessionCatalog.add/touch` 立即 `realpath`，因此新会话在 catalog 注册前失败。
  - 新增 `resolveSessionFile`：已有文件保持 realpath/regular file 校验；缺失叶只在 canonical parent 安全且仍位于 session root 时接受，非 JSONL、越界、symlink 逃逸仍 fail closed。
  - Pi adapter 在 create/resume/session rebind 后，以 `wx` 和 `0600` 写入 manager 当前 header/entries，再重载 manager，既让 catalog 可立即注册，也不留下会令 Pi 首次 `_persist(..., wx)` 冲突的空文件；catalog 中缺失的安全旧 JSONL 可在恢复时生成有效 header。
  - GUI `messageQueue` 同时渲染 `queue.steering` 和 `queue.followUp`。直接发送项在当前 tool 尚未完成时显示“直接发送消息”，普通项仍显示“继续排队/直接发送消息”，不暴露内部 `steer` 术语。
  - 用户可见修复按 SemVer 升 PATCH `0.1.11`，源码、lockfile 与 `dist/` 同步。
- 修改文件：`src/sessions/session-file.ts`、`src/sessions/session-catalog.ts`、`src/pi/pi-runtime-adapter.ts`、`src/desktop/renderer/{renderer.ts,styles.css}`、`src/desktop/{main.ts,smoke-fixture.ts}`、相关 contract/unit tests、版本文件、同步 `dist/` 与 `memory-bank/*`。
- 验证方式与结果：
  - `npm run check` 通过：严格 typecheck、140/140 测试和 production build；Pi contract 覆盖新 session 文件立即物化及删除后 resume 自动重建，catalog 测试覆盖安全缺失叶与越界拒绝。
  - `PSPORE_KEEP_SMOKE=1 npm run test:electron` 通过：PC 主基准 `1920×1080`，补测 `1440×900`、`1180×720`；在 `tool.completed` frame 发出前已断言直接发送队列卡可见，follow-up 同时显示。人工复核暗色主截图，队列卡没有遮挡 transcript/composer。
  - `npm run package:desktop` 通过并生成 `0.1.11` 全套本地产物；三份 `sha256sum -c` 成功。SEA CLI/full zip/overlay SHA-256 分别为 `cb761694…f5579`、`bf9d4fad…da65c`、`9a291677…a6108`，overlay manifest 为 `0.1.11 / Electron 43.3.0 / linux x64`。
  - 真实 X11 GUI 已切换到 `release-dist/pspore-desktop-0.1.11-linux-x64`；`pspore.service` 为 `enabled/active/ready`。通过包内 CLI 在现有用户配置中新建 `session-7d96ddfb-f680-452a-a43a-5e6dd02d8a13` 成功，对应 catalog JSONL 已立即存在，mode `0600`、Pi header version `3`、cwd 为当前 workspace。
- Git/发行验证：
  - 功能与记忆提交 `2d5a416` 已 push 到 `origin/main`，主分支 CI run `33078288862` 成功，包含完整检查及 committed `dist` 一致性验证。
  - `scripts/release.sh 0.1.11` 再次通过 140/140 检查、打包与 SEA 自检，创建并推送 annotated tag `v0.1.11`；远端 tag object 为 `c617e615…81d31`，peeled commit 精确为 `2d5a416…d53ba`。
  - Release desktop run `33078693382` 成功并创建非 draft、非 prerelease 的不可覆盖 Release。六项资产已从 GitHub 重新下载到独立临时目录，三份随包 `sha256sum -c` 全部通过；远端 CLI/full zip/overlay SHA-256 分别为 `dd046ac3…f8126`、`4630945f…a8311`、`f00af54b…50172`。
  - 远端 SEA CLI 为 `0.1.11 / Pi 0.84.1 / Node 24.19.0`；远端 full zip 包内 CLI 为 `0.1.11 / Pi 0.84.1 / Node 24.18.1`，Electron 运行时为 `43.3.0 / linux / x64`；overlay manifest 为 `0.1.11 / Electron 43.3.0 / linux / x64`，payload SHA-256 为 `e688a3d0…9fa2f`。
- 当前状态：新会话 JSONL 修复、直接发送消息即时展示、`0.1.11` 本地/CI/不可变远端发行及真实最新 GUI/服务均已完成并验证。
- 遗留问题：真实验证新增了一个标题为“0.1.11 会话兼容性验证”的空会话，保留给用户直接确认新建/切换行为；GitHub Actions 报告官方 action 仍以 Node 20 为目标的弃用告警，已登记 `todo.md`，不影响本轮检查/发行成功；既有非本轮待办继续见 `todo.md`。

## 2026-09-02 10:59 CST — 银河麒麟 V10 ARM64 CI 打包链本地阶段

- 阶段目标：依据用户提供的飞腾 FT-2000/4、AArch64、银河麒麟 V10 SP1、glibc 2.31 环境信息，让 GitHub CI 生成可在该用户态基线上自检的 ARM64 CLI、桌面全量包与 overlay。
- 完成内容：
  - `package-desktop.sh`、`build-cli-binary.sh` 与 electron-builder 配置从硬编码 x64 改为原生 `x64|arm64` 参数化；SEA 必须复制同架构 Node，跨架构请求在打包前拒绝，默认 x64 输出命名与正式 Release 流程保持不变。
  - overlay updater 接受 `linux/x64` 或 `linux/arm64` manifest，但仍要求现有 Electron 的精确版本、平台和架构全部匹配；新增 ARM64 fixture 回归。
  - 新增 `Package Linux ARM64` workflow：原生 `ubuntu-24.04-arm` runner 内使用 Ubuntu 20.04/glibc 2.31 容器，安装 ARM runtime/optional dependencies，以非 root 用户执行完整检查和 `1920×1080` Electron smoke，再验证 ELF AArch64、`ld-linux-aarch64.so.1`、Electron/SEA 运行时与三份 checksum；成功时上传保留 14 天的 CI artifact，不操作 GitHub Release。
- 修改文件：`.github/workflows/package-arm64.yml`、`electron-builder.yml`、`scripts/{package-desktop.sh,build-cli-binary.sh}`、`scripts/linux/apply-overlay-upgrade.sh`、发行脚本测试、中文项目文档及 `memory-bank/*`。
- 验证方式与结果：
  - `npm run check` 通过：严格 typecheck、142/142 测试和 production build 全绿，`git diff --exit-code -- dist` 通过；新增 workflow 静态契约和 ARM overlay 升级均在测试内通过。
  - `bash -n`、`git diff --check` 通过；Prettier 成功解析并确认 ARM workflow 与 electron-builder YAML 格式。
  - 最终 `npm run package:desktop` x64 兼容回归通过；三份 `sha256sum -c` 成功，SEA 为 `pSpore 0.1.11 / Node 24.19.0`，包内 Electron 为 `43.3.0/linux/x64`，overlay manifest 为 `0.1.11 / 43.3.0 / linux/x64`。全量 zip 149 MiB、overlay 29 MiB、SEA 140 MiB，均在被 Git 忽略的 `release-dist/`。
- 当前状态：本地实现、检查和既有 x64 打包回归完成；ARM64 workflow 尚待本阶段提交推送 `main` 后在 GitHub 原生 ARM runner 上执行，当前不提前声称远端 ARM 产物成功。
- 遗留问题：CI 用户态不能复现目标机 Linux 5.4 内核、真实 GPU/桌面栈与 systemd 245；远端 ARM job 成功后仍需在实际银河麒麟设备下载安装、快捷方式、GUI 与用户服务复验，已登记 `todo.md`。

## 2026-09-02 11:16 CST — 修复 ARM CI 的 Electron 43 显式安装

- 阶段目标：定位并修复 `Package Linux ARM64` 在原生 ARM runner 上安装依赖后退出的问题。
- 完成内容：通过 GitHub Actions 失败日志确认 job 已进入 Ubuntu 20.04/glibc 2.31 ARM 容器且 `npm ci` 成功；Electron 43.3.0 npm 包不再声明自动 install script，因此补充以非 root 构建用户显式执行 `node node_modules/electron/install.js`，下载并校验同架构 Electron runtime。静态契约同步约束该步骤，避免后续误删。
- 修改文件：`.github/workflows/package-arm64.yml`、`test/unit/version.test.ts`、`memory-bank/overall-progress.md`。
- 验证方式与结果：失败 run `33585464052` 的日志已读取并定位到 `Install native ARM64 dependencies`；本地确认 Electron 43.3.0 包含 `install.js` 但 package metadata 没有自动安装脚本，显式安装后得到可执行的 `43.3.0/linux/x64` runtime。`actionlint 1.7.12`、针对性 3/3 测试、`npm run check`（142/142）及 committed `dist` 一致性校验均通过。
- 当前状态：根因修复已完成本地验证，待提交推送并观察新 ARM run。
- 遗留问题：远端原生 ARM64 job 尚未复跑通过；通过前不创建正式 Release tag。

## 2026-09-02 11:21 CST — 兼容 GitHub job container 的 Electron smoke

- 阶段目标：修复原生 ARM job 进入 Electron smoke 后因嵌套容器禁止创建 Chromium namespace 而退出的问题。
- 完成内容：失败 run `33586566564` 已证明显式 Electron 安装与 142 项 ARM 检查通过；smoke harness 新增仅由显式环境变量启用的 `--no-sandbox` 参数，ARM workflow 只在 Ubuntu 20.04 GitHub job container 内设置该变量。产品 BrowserWindow 仍保持 `sandbox: true`、context isolation、无 Node integration 与严格 CSP，正常发行启动参数不受影响。
- 修改文件：`scripts/electron-smoke.mjs`、`.github/workflows/package-arm64.yml`、`test/unit/version.test.ts`、`memory-bank/overall-progress.md`。
- 验证方式与结果：远端失败日志为 Chromium `Failed to move to new namespace ... Operation not permitted`，符合 job container 的 namespace 限制；`actionlint 1.7.12`、`node --check`、针对性安全/工作流测试 7/7、`npm run check`（142/142）与 committed `dist` 一致性校验均通过。本机缺少 `xvfb-run`，实际 ARM smoke 留给原生 runner 复验。
- 当前状态：CI 专用 smoke 兼容修复已完成本地验证，待提交推送并观察新 ARM run。
- 遗留问题：CI 容器无法验证 Chromium OS sandbox 的实际启用；该安全配置继续由静态单测约束，真实银河麒麟设备仍需做最终运行复验。

## 2026-09-02 11:28 CST — 放宽 ARM 软件渲染 smoke 时限

- 阶段目标：处理 ARM job 已启动 Electron、但完整视觉 fixture 超过固定 60 秒而被测试 harness 终止的问题。
- 完成内容：smoke harness 保留默认 60 秒回归门禁，同时支持范围受限的 `PSPORE_ELECTRON_SMOKE_TIMEOUT_MS`；ARM workflow 设置为 180 秒，以容纳无 GPU 的 ARM 软件渲染。超时错误同步附带已捕获的有限 stdout/stderr，便于继续定位而不会输出无限日志。
- 修改文件：`scripts/electron-smoke.mjs`、`.github/workflows/package-arm64.yml`、`test/unit/version.test.ts`、`memory-bank/overall-progress.md`。
- 验证方式与结果：run `33586842778` 已通过 ARM 环境、Electron 显式安装及 142 项检查，修复后的 Electron 首次启动不再 namespace 崩溃；失败点精确为 harness 的 `xvfb-run timed out after 60000ms`。`actionlint 1.7.12`、`node --check`、针对性安全/工作流测试 7/7、`npm run check`（142/142）与 committed `dist` 一致性校验均通过。
- 当前状态：ARM 专用超时参数已完成本地验证，待提交和原生 runner 复跑。
- 遗留问题：尚未确认完整 ARM smoke 在 180 秒内完成；通过前继续不创建 Release tag。

## 2026-09-02 11:38 CST — 修复 ARM smoke 的 XDG 与 D-Bus 会话

- 阶段目标：根据放宽超时后取得的 Electron stderr，修复 smoke 启动后无法完成的问题，而不是继续增加等待时间。
- 完成内容：显式创建并授权构建用户的 XDG cache/runtime 父目录，避免 root 创建的 `.cache` 阻止 dconf 初始化；Ubuntu 20.04 容器安装 `dbus-x11`，smoke 通过 `dbus-run-session` 获得有效 session bus。配置只作用于 CI 构建用户和测试进程。
- 修改文件：`.github/workflows/package-arm64.yml`、`test/unit/version.test.ts`、`memory-bank/overall-progress.md`。
- 验证方式与结果：run `33587261873` 证实 180 秒参数生效；有限 stderr 明确记录 `.cache/dconf: Permission denied` 及无效 D-Bus address，因此本轮针对两项环境缺失修复。`actionlint 1.7.12`、`node --check`、本地 `dbus-run-session` 地址断言、针对性测试 7/7、`npm run check`（142/142）和 committed `dist` 一致性校验均通过。
- 当前状态：环境根因修复已完成本地验证，待提交和第四次原生 ARM run。
- 遗留问题：尚未取得 ARM smoke 与打包成功证据；正式 Release tag 继续暂停。

## 2026-09-02 11:47 CST — ARM smoke 共享内存兼容与可观测诊断

- 阶段目标：在有效 XDG/D-Bus 环境下 smoke 仍无报告并于 180 秒超时后，修复容器共享内存限制并确保下一次失败具有阶段证据。
- 完成内容：CI 专用 Electron flags 增加 `--disable-dev-shm-usage`，避免 Chromium renderer 依赖 job container 的小型 `/dev/shm`；失败时 harness 输出 external/owned 目录的已生成文件列表，workflow 额外保留 1 天隔离 smoke 输出 artifact。正常本地 smoke 与正式发行启动仍不携带这些 CI 参数。
- 修改文件：`scripts/electron-smoke.mjs`、`.github/workflows/package-arm64.yml`、`test/unit/version.test.ts`、`memory-bank/overall-progress.md`。
- 验证方式与结果：run `33587731065` 再次于首次 `xvfb-run` 180 秒超时，stderr 已不再出现 dconf 权限或 session bus 地址错误，仅保留缺少 system bus 的 Electron 非致命提示。`actionlint 1.7.12`、`node --check`、针对性测试 7/7、`npm run check`（142/142）与 committed `dist` 一致性校验均通过。
- 当前状态：共享内存兼容和失败诊断已完成本地验证，待提交与第五次 ARM run。
- 遗留问题：尚不知道 renderer 卡住前是否已完成部分截图；下一次失败 artifact/文件列表将提供该证据。

## 2026-09-02 15:57 CST — 银河麒麟兼容 ARM64 CI 全链成功

- 阶段目标：取得原生 ARM64 runner 上从依赖安装、完整检查、桌面 smoke 到打包上传的闭环证据，并独立复核下载产物。
- 完成内容：GitHub Actions run `33588243028` 在 `ubuntu-24.04-arm` + Ubuntu 20.04/glibc 2.31 容器中全部成功，包含原生依赖、142 项测试/build、`1920×1080` Electron smoke、ARM64 CLI/全量 zip/overlay 打包、ELF/运行时/checksum 校验与 artifact 上传；同提交普通 CI run `33588243049` 也成功。下载六项 ARM64 资产到隔离临时目录，三份 SHA-256 均通过；SEA CLI 为 AArch64 little-endian ELF，interpreter 为 `/lib/ld-linux-aarch64.so.1`，overlay manifest 为 `0.1.11 / Electron 43.3.0 / linux / arm64`。用户随后确认 ARM 包可用。
- 修改文件：本阶段远端验证对应 commit `162d018`；当前仅同步 `memory-bank/overall-progress.md` 记录结果。
- 验证方式与结果：通过 `gh run view 33588243028`、`gh run view 33588243049` 复核所有 job/step 为 `success`；隔离目录中 CLI、full zip、overlay zip 大小分别为 `142216320`、`153624859`、`29770501` bytes，三份 `sha256sum --check` 成功，并用 `file`、`readelf`、manifest/payload hash 检查架构与内容。
- 当前状态：ARM64 producer 已通过远端全链与用户可用性确认，可以进入双架构正式 Release 编排。
- 遗留问题：CI 仍不能等价复现目标机 Linux 5.4、GPU/桌面栈与 systemd 245；真实设备的完整快捷方式/服务专项复验继续保留在 `todo.md`。

## 2026-09-02 16:04 CST — 双架构分类 Release 本地候选

- 阶段目标：把已验证的 ARM64 producer 纳入不可变正式 Release，并让用户能在 Release 中直接按架构识别产物。
- 完成内容：`Package Linux ARM64` 改为可被 tag workflow 复用，同时保持 `main`/手动 14 天预览 artifact；`Release desktop` 拆为 tag 校验、原生 x64 producer、Kylin-compatible ARM64 producer 和最终发布四段，只有两侧检查及 checksum 全部成功才创建 Release。12 项资产保留稳定架构文件名，并自动添加 `ARM64 / Kylin V10` 或 `x86_64` display label；Release notes 同步按两个架构分区。版本按 PATCH 更新为 `0.1.12`，发行脚本、静态契约、项目文档和 memory-bank 已同步。
- 修改文件：`.github/workflows/{package-arm64,release}.yml`、`scripts/release.sh`、`test/unit/version.test.ts`、`package.json`、`package-lock.json`、`src/version.ts`、`dist/version.{js,d.ts}`、`docs/project-overview.md` 与相关 `memory-bank/*`。
- 验证方式与结果：`actionlint 1.7.12`、相关 `bash -n`、Prettier YAML check、`git diff --check` 均通过；发布契约针对性测试 4/4、`npm run check` 的严格 typecheck、143/143 测试及 production build 全部通过。本地 `scripts/package-desktop.sh 0.1.12 x64` 生成完整候选，三份 SHA-256 通过；SEA 为 x86-64 ELF、interpreter `/lib64/ld-linux-x86-64.so.2`、CLI 为 `0.1.12 / Node 24.19.0`，桌面 runtime 为 `Electron 43.3.0 / linux / x64`，overlay manifest 为 `0.1.12 / 43.3.0 / linux / x64`。CLI/full/overlay digest 分别为 `e79c6af4…6386d`、`d74de3be…b555f`、`7c82abba…1e5db`。
- 当前状态：本地实现、构建与 x64 发行候选完成；下一阶段提交并推送 `main`，等待普通 CI 与 ARM64 CI 都通过后再创建 annotated `v0.1.12` tag。
- 遗留问题：远端双架构 Release workflow 尚未实跑，`todo.md` 保持 In Progress；当前主机没有 `xvfb-run`，本轮没有重复执行本地 Electron smoke，ARM `1920×1080` smoke 已由成功 run `33588243028` 提供证据。

## 2026-09-02 16:24 CST — `v0.1.12` 双架构分类 Release 完成

- 阶段目标：让 ARM64/Kylin 与 x86_64 产物自动进入同一个不可变 Release，并完成远端资产与分类结果的独立复验。
- 完成内容：commit `942862b` 已推送 `main`；普通 CI run `33606978255` 与 ARM64 run `33606978363` 均成功。随后创建并推送 annotated tag `v0.1.12`（tag object `ee976e5…219b7`，peeled commit `942862b…4a77`）；Release workflow run `33607400527` 的 tag 校验、x64 producer、Kylin-compatible ARM64 producer、双架构发布四个 job 全部成功。GitHub Release 为非 draft、非 prerelease，共 12 项资产；每项分别带 `ARM64 / Kylin V10 - <类型>` 或 `x86_64 - <类型>` display label，正文含对应两个架构章节。
- 修改文件：本阶段发布代码已包含在 `942862b`；完成后同步 `memory-bank/{overall-progress,todo}.md` 的最终状态。
- 验证方式与结果：从 GitHub Release 重新下载全部 12 项文件到 `/tmp/pspore-release-v0.1.12.lnOgw4`，六份随包 `sha256sum --check` 全部通过，四个 zip 均通过 CRC。远端 ARM64/x64 SEA 与包内 Electron 分别为 AArch64/x86-64 ELF，interpreter 分别为 `/lib/ld-linux-aarch64.so.1`、`/lib64/ld-linux-x86-64.so.2`；x64 SEA 为 `0.1.12 / Node 24.19.0`，包内 CLI 为 `0.1.12 / Node 24.18.1`，runtime 为 `Electron 43.3.0 / linux / x64`。ARM64/x64 overlay manifest 均为 `0.1.12 / Electron 43.3.0 / linux / 对应架构`，payload SHA-256 均为 `9b8515a8…ac3b`。远端 ARM CLI/full/overlay digest 分别为 `ec3efe2c…265bb`、`308826d9…ff60`、`8745a370…7b2a`；x64 分别为 `291cd0ac…db96`、`b08e44c0…d9db`、`b248d840…8851`。
- 当前状态：`v0.1.12` 双架构自动分类 Release 已完整发布并验证，地址为 `https://github.com/advnljs/pSpore/releases/tag/v0.1.12`；无需新增仓库 secret 或用户配置。
- 遗留问题：真实银河麒麟设备的快捷方式、GPU/桌面栈与 systemd 245 专项验证仍保留在 `todo.md`，不影响用户已确认可用的 ARM 包与本次 Release 自动分类结果。GitHub Release 下载独立二进制后需按 Linux 常规执行 `chmod +x`；全量 zip 内文件权限已保留。

## 2026-09-04 10:35 CST — GUI 文件/目录拖拽路径引用本地候选

- 阶段目标：允许把文件或目录拖入 GUI 聊天框，同时确保 drop 只增加引用，不自动发送或读取内容。
- 完成内容：composer 增加 drag active overlay 与可移除引用 chips；通过 preload 的 Electron `webUtils.getPathForFile` 仅解析真实 OS-backed `File` 的绝对路径，按路径去重并限制为 32 项。目录保持单一引用而不展开；drop 保留文字草稿且不提交，发送时仅追加 JSON 引号保护的绝对 `@` path token，成功后清空、失败时保留。安全基线继续禁用 drag navigation，renderer 没有 Node/文件读取能力。版本按 PATCH 更新为 `0.1.13`。
- 修改文件：`src/desktop/{ipc-contract.ts,main.ts,preload.cjs}`、`src/desktop/renderer/{index.html,renderer.ts,styles.css,composer-file-references.ts}`、对应 `dist/`、`scripts/electron-smoke.mjs`、desktop 单测、版本文件、README、详细设计与相关 `memory-bank/*`。
- 验证方式与结果：TypeScript typecheck、146/146 全量测试、production build 与 `git diff --check` 全部通过。最新源码 Electron smoke 在 `1920×1080` 主基准并补测 `1440×900`、`1180×720`；真实拖入一个文件和一个目录后报告 `activeIndicatorVisible/inputPreserved/notSubmitted/overlayHiddenAfterDrop=true`、引用数 2、类型为 `file,directory`，所有布局/安全/主题断言通过。打包后应用同一 smoke 复跑通过，`1920×1080` document 为 `1920×1080`、composer 可见且无页面 overflow。
- 发行候选：本地 x64 SEA、全量 zip、overlay zip 与可运行解包目录已生成；三份 SHA-256 均通过。SEA 为 x86-64 ELF、`0.1.13 / Node 24.19.0`；桌面 runtime 为 `Electron 43.3.0 / Node 24.18.1 / x64`；overlay manifest 为 `0.1.13 / Electron 43.3.0 / linux / x64`。CLI/full/overlay digest 分别为 `eba6d376…3e08`、`fdd19c66…9baa`、`946e9526…edfa`。
- 当前状态：功能、文档、本地构建、实机拖拽视觉验收和 x64 发行候选均完成；下一阶段提交并推送 `main`，等待普通 CI 与 ARM64 CI 通过后创建 annotated `v0.1.13` tag。
- 遗留问题：远端双架构 Release 尚未执行；当前容器没有 `xvfb-run` 和系统 Electron 运行库，本地 smoke 通过已有 DISPLAY 与仅对测试进程生效的临时解包运行库完成，未修改系统依赖。隔离 smoke 在验收后正常退出，当前未保持长期 GUI 服务。

## 2026-09-04 11:03 CST — `v0.1.13` GUI 拖拽路径引用 Release 完成

- 阶段目标：把已通过本地验证的 GUI 文件/目录拖拽路径引用作为不可变双架构版本发布，并独立复核远端产物。
- 完成内容：commit `6b97f2e` 已推送 `main`；普通 CI run `33830207814` 和 ARM64 preview run `33830207836` 均成功，后者包含 glibc 2.31 原生 ARM64 的 146 项检查、`1920×1080` Electron 真实拖拽 smoke、打包与 checksum。标准 `scripts/release.sh 0.1.13` 二次完成 `npm ci`、146/146、build 和 x64 全套打包，随后创建并推送 annotated `v0.1.13`（tag object `bce0399…db092`，peeled commit `6b97f2e…a6924`）。Release workflow `33830862920` 的 tag 校验、x64 producer、Kylin-compatible ARM64 producer、最终发布四个 job 全部成功。
- 远端验证：GitHub Release 为非 draft、非 prerelease，共 12 项资产，全部具有 `ARM64 / Kylin V10` 或 `x86_64` display label，正文含双架构章节。从 Release 下载全部资产后，六份 `sha256sum --check` 与四个 zip CRC 均通过。ARM64/x64 SEA 和包内 Electron 均为对应 AArch64/x86-64 ELF，interpreter 分别为 `/lib/ld-linux-aarch64.so.1`、`/lib64/ld-linux-x86-64.so.2`；x64 SEA 为 `0.1.13 / Node 24.19.0`，远端全量包为 `0.1.13 / Electron 43.3.0 / Node 24.18.1 / x64`。两个 overlay manifest 均为 `0.1.13 / Electron 43.3.0 / linux / 对应架构`，payload digest 相同为 `736f9d6d…78eac`。
- 远端摘要：ARM CLI/full/overlay SHA-256 分别为 `5bf4a126…fb2f`、`81ccae7a…7fff`、`635b78ab…60a`；x64 分别为 `8b67c1f5…9e67a`、`6a25c965…1381`、`45dc535f…6ece`。
- 当前状态：`v0.1.13` 已完整发布并验证，地址为 `https://github.com/advnljs/pSpore/releases/tag/v0.1.13`；本地 `release-dist/` 保持最新 `0.1.13` x64 可执行目录与六项发行文件且三份 checksum 再次通过。
- 遗留问题：本轮没有新增生产依赖；发布脚本的默认 `npm audit` 报告锁定依赖中 1 moderate/1 high，生产依赖专项 audit 请求在当前 registry 响应超时，已记录到 `todo.md` 后续独立复核，不在本功能中自动升级依赖。真实银河麒麟设备专项复验仍沿用既有待办。

## 2026-09-04 16:32 CST — 长会话 frame 与直接 compact 阈值本地候选

- 阶段目标：修复长会话 snapshot/event 超过 1 MiB 时客户端报 `server frame exceeded protocol limit`，并增加可由 GUI/TUI/CLI 共享配置的自动上下文压缩直接 token 阈值。
- 完成内容：UDS hello 新增 `server-frame-chunks.v1` capability；协商后的超大 server message 在 64 MiB 逻辑上限内选择 gzip/原始 bytes，并以严格有序 base64 chunks 发送，物理 frame 继续保持 1 MiB 上限。客户端校验 ID、顺序、数量、声明长度、canonical base64、解压上限、协议版本与 kind 后才交付。自动 compact 新增默认 `100000` 的 `triggerTokens`，在 prompt 前及 turn 完成后按 Pi active-context usage 达到阈值即调用原生 `compact()`；Pi 模型上限 reserve 保护继续并行生效。旧 config 缺新字段时自动迁移默认值，GUI/TUI/CLI 设置、帮助和文档已同步。版本按 PATCH 更新为 `0.1.14`，未增加依赖。
- 修改文件：`src/protocol/{client,server-frame-codec}.ts`、`src/gateway/local-gateway.ts`、`src/pi/pi-runtime-adapter.ts`、`src/{config,settings,desktop,ui,cli}/**`、对应测试与 `dist/`、版本文件、README、设计文档和相关 `memory-bank/*`。
- 验证方式与结果：针对性协议/Pi/config/desktop 测试 41/41，通过严格 TypeScript typecheck；第二轮 `npm run check` 的 152/152、production build 全部通过。首轮全量检查遇到已记录的 MCP stdio 2 秒负载超时，隔离复跑 2/2 通过且第二轮全量干净通过。生产默认边界下用 1,400,608-byte snapshot 实测拆为 2 帧，每帧不超过 1,048,576 bytes（最大 1,048,329），重组内容完全一致。源码 Electron smoke 在 `1920×1080` 主基准及 `1440×900`、`1180×720` 全部通过；打包后 GUI 再以 `1920×1080` 验证 owned Daemon、连接、重连、设置、字号、响应式布局和 IPC allowlist。`npm pack --dry-run --json` 验证 `p-spore@0.1.14` tarball 仅含 README/package metadata/最新 `dist`，包括新 server frame codec。
- 发行候选：本地 x64 SEA、全量 zip、overlay zip 与可运行解包目录已生成；三份 SHA-256 与两个 zip CRC 均通过。SEA 为 x86-64 ELF、`0.1.14 / Node 24.19.0`；全量包内 CLI 为 `0.1.14 / Pi 0.84.1 / Node 24.18.1`；overlay manifest 为 `0.1.14 / Electron 43.3.0 / linux / x64`。CLI/full/overlay digest 分别为 `076ee111…a486`、`fb859a27…e8cd`、`a60138fb…e6fb`。
- 当前状态：实现、文档、完整测试、最新 build、PC 实机 smoke 和本地 x64 发行候选均完成；当前 smoke 进程已退出，未改动用户正在运行的服务。下一阶段提交并推送 `main`，等待普通 CI 与 ARM64 preview 成功后创建 annotated `v0.1.14` tag。
- 遗留问题：远端双架构 Release 与 12 项资产复验尚未执行；`refer/` 是用户原有未跟踪目录，本阶段未读取、修改或纳入提交。

## 2026-09-07 CST — 配置集中、长任务连接抖动修复、GSAP 扩展与整包 overlay

- 阶段目标：把设置面板全部配置项收敛到 `config.json` 并展示凭据文件地址；消除长任务中界面与守护进程连接“短暂丢失、不断跳动”；扩展 GSAP 动效；让 overlay 打包 Chromium 之外的全部文件并整体替换，配置增量补齐、已有配置不动，并提供最基础的图形界面升级与快捷方式重指向。
- 完成内容：
  - **配置集中**：新增 `src/settings/model-api.ts` 作为 `ModelApi` 的唯一定义；`config.model` 扩展可选 `baseUrl`/`api`/`customModel`/`apiKeyFile`/`cookieFile`。`LlmSettingsService` 以 `config.json` 为权威读写，`state/pi/models.json` 降级为 Pi 运行时派生产物（仅在读取 0.1.15 之前的 home 时回退）。`LlmSettings` 新增 `configPath`/`apiKeyPath`/`cookiePath`/`modelsPath`，GUI 设置面板、CLI `config show` 与 TUI `/config` 均展示实际文件地址（仍不展示密钥值），GUI 增加“复制路径”。
  - **连接抖动根因**：`LocalGateway.publish()` 在 `socket.writableNeedDrain` 时静默丢弃非 durable 事件，但全局 `seq` 已自增，客户端据 `seq !== cursor+1` 判定事件缺口并主动 `close()` 重连——长任务高频 `message.delta` 下反复触发。修复：`EventEnvelope` 新增可选 `skipped`，网关按连接累计被丢弃的瞬时事件数并随下一条事件下发；`DaemonBridge`、`applyProtocolEvent`、`applyProtocolDelta` 以 `cursor + 1 + skipped` 判定期望序号。同时把“客户端太慢”硬杀改为仅对 durable frame 生效，瞬时 frame 一律计数丢弃。
  - **界面稳定期**：`DesktopStore`/`TuiStore` 增加 2 秒 settle window 与 `stableConnection`/`reconnecting`；窗口内的重连保持呈现为已连接，仅徽标指示灯转为暖色呼吸，横幅、通知行与所有连接门控按钮不再跳动；超时的真实掉线仍会如实显示。GUI 在被遮蔽的重连期内对“尚未写入 socket”的命令（`DAEMON_NOT_CONNECTED_MESSAGE`）自动等待并重试一次，不会重复已执行命令。
  - **GSAP**：`motion.ts` 扩展为完整动效层——重连呼吸循环、指标数字 tween、列表 stagger、检查器 tab 淡入、离线横幅滑入滑出、状态 chip 翻转、文件引用 chip 弹入、状态行交叉淡入；全部走 transform/opacity，尊重 `prefers-reduced-motion`，引擎缺失时立即降级。
  - **overlay 整包**：payload 由“仅 `resources/`”改为“`STAGE_FULL` 减去 Electron/Chromium 运行时清单”，打包时断言必须含 `resources/app.asar` 与 `创建桌面快捷方式.sh`、必须不含任何运行时条目。updater 改为在安装根目录整体替换、备份到 `<install>/.pspore-backup-*`，输出 `[ NN%] …` 进度行，升级后重跑随包的 `创建桌面快捷方式.sh` 把已有桌面快捷方式重新指向本次升级目录。新增 `scripts/linux/overlay-upgrade-gui.sh`（打包为「图形界面升级.sh」）：zenity/kdialog 选目录 + 进度条，缺少对话框工具时回落终端模式。
  - **配置增量覆盖**：`parseConfig` 先经 `withConfigDefaults` 按段/按键补齐缺失默认值（已有值一律保留、未知键仍严格拒绝），`initializePsporeHome` 在检测到缺键时把合并结果原子写回，因此 overlay 升级后新增配置项自动补齐而用户已有取值不变。
- 修改文件：`src/settings/{model-api.ts,llm-settings.ts,llm-settings-service.ts}`、`src/config/config.ts`、`src/storage/home.ts`、`src/protocol/schema.ts`、`src/gateway/local-gateway.ts`、`src/desktop/{daemon-bridge.ts,ipc-contract.ts,validation.ts,main.ts}`、`src/desktop/renderer/{store.ts,renderer.ts,motion.ts,index.html,styles.css}`、`src/ui/shared/protocol-state.ts`、`src/ui/tui/{store.ts,tui-app.ts}`、`src/cli/main.ts`、`scripts/package-desktop.sh`、`scripts/linux/{apply-overlay-upgrade.sh,overlay-upgrade-gui.sh}`、对应测试与 `dist/`。
- 验证方式与结果：`npm run check` 全绿——严格 typecheck、158/158 测试、production build。新增用例覆盖：网关背压下不产生序号缺口且必然投递 durable 尾事件、desktop store 的 settle window 与 `skipped` delta、config 增量升级只补缺键、`config.model` 端点与凭据路径持久化、overlay 根级整体替换 + 备份 + 快捷方式重指向、overlay GUI 选目录/进度/拒绝错误目录。CLI 实测：`config set custom-openai …` 后 `config.json#model` 含 `baseUrl/api/customModel/apiKeyFile/cookieFile`，`config show` 输出四个文件地址；用缺 `memory/shell/scheduler/boot/plugins/mcpServers` 的旧 `config.json` 执行 `init`，自定义 workspace、`maxConcurrentAgents=9`、`thinking=high`、`maxPinnedTokens=4242`、`mode=allow_all` 全部保持原值，仅补齐缺失段。渲染层 98 个 `byId` 目标全部在 `index.html` 中存在，构建产物 `renderer.js`/`motion.js` 解析通过。
- 当前状态：源码与 `dist/` 同步，构建通过。
- 补充验证（推送后）：本机没有 `xvfb-run` 且缺 `libnspr4`，无法本地执行 Electron smoke；但 commit `4ccee4c` 的 ARM64 CI run `34080267184` 在 xvfb + dbus 下跑通了 `npm run test:electron`，日志为 “Electron 43 smoke passed: 1920x1080, 1440x900 and 1180x720 desktop layouts, path-only file/directory drop references, dark/light themes, settings, typography, owned/external daemon, reconnect and IPC allowlist verified.”。由于本轮在 smoke 校验中新增了 `reconnectMasked` 失败项，该通过结果即证明连接稳定期在真实 Electron 上按预期工作：停掉 bridge 后 3 秒内出现 `dataset.reconnecting === 'true'` 且 `dataset.connection` 仍为 `connected`，随后在 8 秒内如实降级为 `disconnected` 并重连成功。设置面板与三档布局断言通过也说明新增的路径行 DOM 与 GSAP 动效层没有破坏 renderer 加载。
- 遗留问题：GSAP 动效与设置面板路径行的截图未单独人工审美复核；overlay 整包升级仅通过隔离 fixture 验证，未在真实安装目录上实跑。本机未安装 Node，本地验证使用先前构建残留的 `/tmp/pspore-node.zT4XXY/node-v24.19.0-linux-x64`。

## 2026-09-07 CST — CI 自动发版

- 阶段目标：CI 通过后自动把版本推到 GitHub Release，不再依赖手动执行 `scripts/release.sh` 打 tag。
- 背景：`4ccee4c` 推送后普通 CI（run `34080267300`）与 ARM64 preview（run `34080267184`）都成功，但 `Release desktop` 只在 `v*` tag push 时触发，而该提交没有创建 tag，因此没有产生 Release。
- 完成内容：`.github/workflows/ci.yml` 新增 `release` job（`needs: check`，仅 `push` 到 `main` 且仓库变量 `AUTO_RELEASE != 'false'` 时运行）。流程为：校验 `package.json` 版本是合法 SemVer 且与 `src/version.ts` 一致 → 若 `v<version>` 的 tag 或 Release 已存在则跳过（普通提交因此完全不发版）→ 等待同 commit 的 `Package Linux ARM64` preview 成功（最多 30 分钟；5 分钟内没有该 commit 的 run 就放行，由 Release workflow 自行构建 ARM64）→ 在同一步内创建 annotated tag、push，并显式 `gh workflow run "Release desktop" --ref <tag>`，随后轮询确认 Release run 已排队，未排队则失败并打印手动派发命令。
- 关键约束：用 `GITHUB_TOKEN` 推送的 tag **不会**触发 `on: push: tags`，所以必须显式 `workflow_dispatch`（这是 `GITHUB_TOKEN` 仍可触发的事件）。tag 与派发放在同一步，避免 CI 并发取消在两者之间留下“有 tag 无 Release”。job 权限为 `contents: write` + `actions: write`。
- 修改文件：`.github/workflows/ci.yml`、`scripts/release.sh`（说明手动路径现为可选）、`memory-bank/{nav,architecture,overall-progress,todo}.md`。
- 验证方式与结果：`yaml.safe_load` 解析通过，两个 job 结构正确；对 job 内每段 `run` 脚本单独执行 `bash -n` 均通过；版本抽取一行式在本地实测得到 `package.json=0.1.15 / src/version.ts=0.1.15` 并匹配，SemVer 守卫正确接受 `0.1.15`/`0.2.0-rc.1` 并拒绝 `1.0`/`abc`；两条 `gh` 查询按 job 中完全相同的形式对真实仓库实测——ARM64 查询对 `4ccee4c` 返回 `completed success`，Release run 按 `headBranch == "v0.1.14"` 正确解析到 run `33855210573`，证实 tag 触发的 run 其 `headBranch` 就是 tag 名。仓库允许 `contents: write` 有既有证据：`release.yml` 的 `publish-release` job 已用同一权限成功发布过 `v0.1.13`/`v0.1.14`。
- 当前状态：本次提交推送 `main` 后，`release` job 会对尚无 tag 的 `0.1.15` 生效，自动打 `v0.1.15` 并派发 Release workflow。
- 遗留问题：`release` job 本身尚未在真实 CI 上跑过，首次运行即为本次；如果 `gh workflow run` 因仓库 Actions 设置被拒，job 会失败并提示手动派发命令，tag 已存在时需改用 `gh workflow run 'Release desktop' --ref v0.1.15` 补发。本轮未改动 Electron smoke 相关的既有待办。


## 2026-09-07 CST — overlay 打包守卫加固

- 起因：本地对 `package-desktop.sh` 的 overlay payload 构造做 dry-run（用真实 0.1.14 包布局做 fixture）时发现，"payload 不得含运行时条目"的断言遍历的是**与拷贝同一份** `ELECTRON_RUNTIME_ENTRIES`，因此只能发现拷贝 bug，永远发现不了清单过期。而清单过期正是真正危险的情形：Electron 新增或改名一个顶层文件后，它会静默进入 overlay，从而替换掉 overlay 承诺不碰的 Chromium 运行时。
- 完成内容：新增与清单无关的独立守卫——payload 根目录只允许 `resources`、`*.sh`、`*.txt`，出现任何其他顶层条目立即失败并提示应加入运行时清单还是应用白名单；另加一条"payload 根目录不得含 ELF/可执行镜像"的检查（`resources/app.asar.unpacked` 下的原生 `.node` 不在范围内，属于合法内容）。
- 验证方式与结果：以真实 `release-dist/pspore-desktop-0.1.14-linux-x64` 的目录布局构造 fixture，把 `package-desktop.sh` 中的 payload 构造段原样抽出执行。正常包产出恰好为 `resources/`、`创建桌面快捷方式.sh`、`安装说明.txt`，排除了全部 Chromium 条目且 `0755` 权限保留；删掉清单中的 `pspore-desktop` 模拟清单过期 → 加固前 exit 0（漏过），加固后正确失败；凭空新增 `libnewthing.so` → 正确失败；缺少快捷方式安装器、缺少 `app.asar` 两个既有守卫也分别正确失败。
- 当前状态：`scripts/package-desktop.sh` 已加固，`release-scripts` 集成测试仍全部通过。


## 2026-09-07 04:53 UTC — `v0.1.15` 由 CI 自动发布并复验

- 阶段目标：确认新增的 CI `release` job 能端到端把版本推到 Release，并复验产物确实是本轮重做的整包 overlay。
- 完成内容：commit `6d6b0d6` 推送后，CI run `34084272469` 通过，`release` job 自动创建 annotated tag `v0.1.15`（`2f89706b…`）并派发 `Release desktop`；run `34084496369` 成功，Release 于 `2026-09-07T04:53:12Z` 发布。
- 验证方式与结果：`gh release view v0.1.15` 为非 draft、非 prerelease，恰好 12 项资产。x64 overlay 为 29,800,192 bytes（全量包 155,321,157 bytes），下载后 `sha256sum --check` 通过。解压清单确认 overlay 顶层为 `overlay-manifest.json`、`payload/`、`覆盖升级.sh`、`图形界面升级.sh`、`覆盖升级说明.txt`；`payload/` 顶层恰为 `resources`、`创建桌面快捷方式.sh`、`安装说明.txt`，不含任何 Chromium/Electron 运行时条目。manifest 为 `0.1.15 / Electron 43.3.0 / linux / x64`，payload digest `fc664ee2…3738`。
- 当前状态：`https://github.com/advnljs/pSpore/releases/tag/v0.1.15` 已发布；整包 overlay 与图形界面升级脚本均已进入正式产物。
- 遗留问题：overlay 升级仍未在真实安装目录上实跑——本机 Electron 缺 `libasound2`、`libnspr4`、`libnss3` 系列共 5 个 so，而 updater 依赖目标安装的 Electron 充当 Node。是否安装这些系统包需用户决定。


## 2026-09-07 CST — bundled skills 机制、aegis-search CLI 与守护进程持续索引

- 阶段目标：把用户的 aegis-searcher 做成最小二进制 CLI、包装为随发行版携带的 skill，pSpore 启动时链接进 workspace 并按版本升级；守护进程负责持续索引，状态在 GUI 右侧面板展示。
- **aegis-searcher 侧**（另一个仓库，改动已备好待推）：新增 `src/cli/` 无 Qt 的 `aegis-search`（`search`/`index`/`status`，`--json`），默认复用桌面版索引目录；修复整串匹配排序（CJK 单字分词导致拆字散落可压过完整字串，新增整串精确短语 boost 12、邻近短语 boost 4、文件名整串 boost 6 三条只影响排序的 SHOULD 子句）；新增 `--sort newest|oldest`（`mtime` 本就是 NOT_ANALYZED 字符串字段，用 `SortField::STRING` 排序，无需重建索引）；顺带修复 `extFilter`/`scopePath` 此前被完全忽略；`scripts/package.sh` 随包产出 CLI 与其启动器；版本 0.1.3 → 0.2.0。
- **pSpore 侧**：新增 `src/plugins/bundled-skills.ts`（读取、asar-unpacked 路径解析、workspace 链接、版本比对升级、保护用户自有目录）并接入 `ExtensionManager`/`Daemon`，链接后的路径一并进入 Pi 的 `additionalSkillPaths`；新增 `bundled-skills/aegis-search/SKILL.md`；构建把 `bundled-skills/` 复制进 `dist/` 并在 `electron-builder.yml` 用 `asarUnpack` 保持为真实文件；新增 `config.indexing` 与 `src/indexing/index-service.ts` 驱动增量索引，进度经 `indexing.status` 领域事件进入 Kernel 权威状态；GUI 检查器"自动化"页新增只读索引面板（进度条、计数、当前文件、下次检查时间）。
- 修改文件：`src/plugins/{bundled-skills.ts,extension-manager.ts}`、`src/indexing/index-service.ts`、`src/daemon/daemon.ts`、`src/kernel/{state.ts,reducer.ts}`、`src/config/config.ts`、`src/desktop/validation.ts`、`src/ui/shared/protocol-state.ts`、`src/desktop/renderer/{index.html,styles.css,renderer.ts}`、`scripts/copy-desktop-assets.mjs`、`electron-builder.yml`、`bundled-skills/**`、新增 `test/unit/{bundled-skills,index-service}.test.ts`。
- 验证方式与结果：`npm run check` 全绿——严格 typecheck、**174/174** 测试、production build。新增 15 项用例覆盖：bundled skill 的读取与版本校验、首次链接与幂等、旧安装路径重指向、真实目录按版本升级、**用户自有目录永不被覆盖**、单个 skill 失败不影响其余、SemVer（含 prerelease）比较、dist/源码/asar 三种布局的根解析且 unpacked 优先；索引服务的 JSON 进度解析、参数传递、失败上报后仍保留下次调度、未启用/无目录/二进制缺失三种降级。渲染层 104 个 `byId` 目标全部存在，构建产物解析通过。测试暴露并修复了 `runNow()` 的真实缺陷——它在定时器回调赋值 `#pass` 之前就 await，导致根本没等待本次索引。
- 当前状态：pSpore 侧机制完整可用；bundled skill 目前只含 `SKILL.md`，二进制待 aegis-searcher 发 release 后接入，此前 `IndexService` 会如实报告 `unavailable`。**版本保持 0.1.15 未提升**，因此 CI 的 release job 会跳过，不会在功能未完整时发版。
- 遗留问题：见 `todo.md` 的四项（二进制接入、C++ 编译验证、boost 调优、索引目录配置入口）。本机无 C++ 工具链与 lucene++/Qt5 开发包，aegis-searcher 的 C++ 改动只能由其自身 CI 编译验证。


## 2026-09-07 CST — aegis-search 二进制接入完成并实机验证

- 阶段目标：把 aegis-searcher 的 CLI 二进制真正接入 pSpore 的 bundled skill，并用真实二进制验证两处检索修复。
- **aegis-searcher 侧**：PR #1 squash 合并到 master；把 loongarch cross job 标记 `continue-on-error` 并从 release 的 `needs` 移除（用户明确只做 x86_64 与 ARM64），`v0.2.0` 首次成功发布 2 项资产。随后实机验证发现 `--sort` 下 `--json` 输出 `"score":nan` 不是合法 JSON（Lucene 字段排序时不计算得分，`ScoreDoc::score` 保持 NaN），修复为非有限值输出 `0`，发布 `v0.2.1`。
- **实机验证（真实 x64 二进制 + 真实索引）**：
  - **排序修复确认生效**：构造等长、等词频、仅相邻性不同的两篇文档，查询「授信 业务」时相邻文档 `0.05652` vs 分离文档 `0.00043`，相差 **130 倍**。排除了长度归一化与词频影响，确认整串短语 boost 是排序差异的来源。relevance 排序的得分未被 nan 修复误清零。
  - **时间排序**：`--sort newest` 得到 2026/2022/2019，`oldest` 相反。
  - **过滤器修复**：`--ext md`→0、`--ext txt`→3、`--scope /nope`→0、`--scope 真实目录`→3（此前 `extFilter`/`scopePath` 被 `parse()` 完全忽略）。
  - **端到端**：pSpore 的 `IndexService` 驱动该真实二进制完成一次索引，状态经 scanning → indexing → idle，处理 3 个文件并安排下次运行；未传 `--index` 时写入 `~/.local/share/aegis/aegis-searcher/index`，即与桌面版共用的索引目录。
- **打包链路**：`bundled-skills/binaries.json` 改为用 `assetTemplate` 派生资产名（资产名内嵌版本号，此前版本与文件名两处重复导致 `--version` 升级后指向旧资产）。`fetch-bundled-binaries.sh` 只取 CLI 二进制与其真正加载的库：排除 ~200MB 的 Qt GUI 二进制与 Qt 插件，再按 `ldd` 闭包裁剪未使用库（74 个 → 33 个，59MB → 51MB），裁剪后复检不得出现 `not found`。私有上游仓库的 release 无法匿名下载，因此优先使用已认证的 `gh`，`curl` 作为公开 release 的回退。
- **CI 取二进制**：`release.yml` 的 x64 打包步骤与 `package-arm64.yml`（经 `secrets: inherit` 并在 `runuser` 环境中显式转发）都接受 `secrets.BUNDLED_BINARIES_TOKEN`，缺失时回退到默认 token —— 此时打包仍成功，skill 不带二进制，运行时如实报 `unavailable`。
- 验证方式与结果：`npm run check` 全绿（174/174），版本提升为 `0.1.16`。
- 遗留问题：需要在 pSpore 仓库创建 `BUNDLED_BINARIES_TOKEN` secret（对 advnljs/aegis-searcher 只读的 fine-grained PAT），否则 CI 发出的包不含索引二进制。排序 boost 的 12/4/6 仍未在大规模真实语料上调优。


## 2026-09-07 CST — 修复渲染器模块图触达 Node 内置模块

- 现象：`0.1.16` 推送后 CI 的 release job 拒绝打 tag，因为同 commit 的 ARM64 构建失败；失败点是 Electron smoke 等待 `document.documentElement.dataset.ready === 'true'` 超时 10 秒。重跑一次仍然失败，说明不是偶发。
- **根因（本轮自己引入）**：`KernelState` 被 Electron renderer 通过 `store.ts` / `protocol-state.ts` 导入，而我把 `IndexingStatus` 与 `initialIndexingStatus()` 放在了 `src/indexing/index-service.ts` 里，该模块导入 `node:child_process`、`node:fs/promises`、`node:path`。渲染器以 `sandbox: true`、`nodeIntegration: false` 运行，无法解析 Node 内置模块，整个模块图加载失败 —— 于是 `initialize()` 根本没执行，`dataset.ready` 永远不会被置位。
- 完整链路：`renderer.ts → store.ts → protocol-state.ts → kernel/state.ts → indexing/index-service.ts → node:child_process`。
- **修复**：新增 `src/domain/indexing.ts` 承载纯类型与 `initialIndexingStatus()`；`kernel/state.ts` 改为从它导入；`index-service.ts` 保留进程/文件系统职责并 re-export 该形状，渲染器永远不会导入它。
- **防回归**：新增 `test/unit/renderer-module-graph.test.ts`，静态遍历渲染器入口的 import 图，发现任何可达的 Node 内置模块即失败并打印完整链路（`import type` 因编译期擦除不计入）。已用「把 bug 改回去」验证该用例确实会失败并准确报出上述链路。这类问题类型检查看不到，x64 CI 也跑不到（只有 ARM 跑真实 Electron smoke），因此必须由单测守住。
- **可诊断性**：`src/desktop/main.ts` 增加渲染器诊断缓冲（console-message / did-fail-load / preload-error / render-process-gone），`waitForRenderer` 超时时一并抛出，避免下次只看到一句无信息的 timeout。
- 验证：`npm run check` 176/176 通过。版本保持 `0.1.16`（此前的 tag 被安全门拒绝，未被消耗）。
- 反思：我先前判断"ARM 失败与我的改动无关"是错的。依据是一个纯文档提交也失败、而 v0.1.15 的 Release 用同一 workflow 构建 ARM 成功；但重跑两次仍失败推翻了该判断，最终静态追踪 import 图定位到确实是本轮改动引入。


## 2026-09-07 CST — 打包环节两处自伤修复

- 上一轮的渲染器修复**生效了**：ARM64 run 34097102036 的「Run Electron desktop smoke」步骤成功，失败点前移到「Package ARM64」。
- **自伤 1：overlay 的 ELF 守卫误伤 shell 脚本**。我加的独立守卫用 `grep -E "ELF|executable"`，而 `file` 对 shell 脚本的描述是 `Bourne-Again shell script, ASCII text executable` —— 含 "executable"，于是随包的 `创建桌面快捷方式.sh` 直接把打包打挂。改为只匹配 `": *ELF "`。**此前的 fixture 用的是零字节 .sh 文件，`file` 报 "empty"，所以完全没覆盖到**；现在 fixture 改用真实内容（真 shell 脚本 + 真 ELF），并验证旧写法在该 fixture 下确实失败、新写法通过、放入真实二进制时仍被拒绝。
- **自伤 2：ARM 构建容器没有 `unzip`**。fetch 脚本硬性要求它。改用 python3 的 `zipfile`（脚本本就依赖 python3 读 manifest），并显式从 `external_attr` 还原权限位。已在把 `unzip` 屏蔽成 exit 127 的 PATH 下实测跑通：校验 → 裁剪 59MB→51MB → 安装 → 二进制可执行。
- 同时验证：skill 二进制位于 `payload/resources/app.asar.unpacked/dist/bundled-skills/...`，确实在 overlay payload 内 —— 即 overlay 升级会一并替换索引器（此前只是推断，现已由 fixture 证实）。
- 验证：`npm run check` 176/176。


## 2026-09-07 CST — v0.1.16 发布、真实安装目录 overlay 升级验收、索引配置 CLI

- **v0.1.16 已发布**：`https://github.com/advnljs/pSpore/releases/tag/v0.1.16`，非 draft，12 项资产，overlay checksum 校验通过。下载实际 overlay 确认其中含 `bundled-skills/{README.md,binaries.json,aegis-search/SKILL.md}`；**不含二进制**，因为仓库尚未配置 `BUNDLED_BINARIES_TOKEN`——这是预期的降级路径，打包不失败。
- **真实安装目录 overlay 升级验收（此前记为受阻的 P1）**：用先前解包在 `/tmp/pspore-electron-libs-*` 的运行库（只对测试进程生效，未改系统）让目标安装的 Electron 可作 Node 运行，于是能在 `release-dist` 真实 0.1.14 安装的副本上实跑发布出来的 0.1.16 overlay。结果：进度条 5%→100%；逐项复核——`pspore-desktop`、`libGLESv2.so`、`icudtl.dat`、`resources.pak` 四个 Chromium 文件 SHA-256 与升级前**完全一致**（确未替换运行时）；应用版本由 0.1.14 变为 0.1.16；bundled skill 随 `resources/app.asar.unpacked/dist/` 一同进入；指向**其它目录**的既有快捷方式被重新指向本次升级目录（`install-dir` 已更新，desktop entry 仍用稳定 launcher）；回滚备份中保存的是 0.1.14。
- **升级后的安装可正常启动**：以短路径 `PSPORE_HOME` 启动守护进程（长路径会触发 UDS 108 字节限制，属测试环境问题而非缺陷），`status` 显示 `Daemon: ready`；`workspace/skills/aegis-search` 已被链接为指向 `resources/app.asar.unpacked/dist/bundled-skills/aegis-search` 的 symlink，且可透过它读到 `SKILL.md`；`config.json` 中已含新的 `indexing` 段。
- **新增索引配置 CLI**：`pspore config indexing show|on|off|add DIR|remove DIR|interval MINUTES|ext a,b,c`。目录解析为绝对路径并校验存在且为目录（打错字会静默索引不到任何东西），写回前用 `parseConfig` 按守护进程的读取方式复验。新增 1 项集成用例覆盖：默认关闭且无目录、增删改查、重复添加不产生重复项、写回后仍能被 `parseConfig` 读出、以及不存在目录/非法间隔/未知子命令三条错误路径。
- 验证：`npm run check` 177/177。


## 2026-09-07 CST — 索引 GUI 设置项与排序实机调优结论

- **GUI 设置项**：设置弹层新增「本机索引」区——启用开关、检查间隔、文件类型、以及可增删的索引目录列表。渲染器没有文件系统权限，绝对路径只能来自主进程的原生目录选择器（新增 `pspore:desktop:indexing:{get,save,pick}` 三个 IPC 通道）。保存与模型设置共用同一个按钮：先存 LLM 设置，再存索引设置，两条消息合并显示。索引配置由新的 `IndexingSettingsService` 读写，写入前一律经 `parseConfig` 复验，客户端不可能留下守护进程读不了的文件。若发行版未附带索引二进制，面板会如实说明"启用后会报告不可用"。
- **排序 boost 实机调优结论：维持 12/4/6，不调整**。构造 75 篇语料（60 篇干扰文档刻意使用与查询共享单字的词汇，使单字分词真正产生碰撞；另有整串/近距/远距各 5 篇）：
  - 「授信业务」（单词查询）仅 5 篇整串文档命中——短语查询要求连续，精确率 100%。
  - 「授信 业务」（空格分词）整串文档占据前五，得分 0.05–0.077，其余为 0.008–0.012，约 **5–7 倍**差距。
  - 语料中 near/far 交错是我构造时长度与词频不一致所致，非 boost 失效：在等长等词频的受控实验中，整串/拆字为 **130 倍**、近距离/远距离为 **11.3 倍**，三个 boost 均确认生效。
- **新增回归守护**：`test/integration/aegis-search-ranking.test.ts` 用真实二进制锁定四条不变量（整串优先、近距优先、单词查询要求完整短语、按时间排序且 JSON 中 score 为有限数）。二进制未随包时自动 `skip`，因此 CI 不会因缺少它而失败；本机有二进制时 4/4 通过。
- 验证：`npm run check` **183/183**（有二进制），无二进制时 4 项跳过、其余全通过。


## 2026-09-07 CST — 二进制随包发布前的两处修复

- **ARM 构建容器既没有 `gh` 也没有 `curl`**（`ubuntu:20.04` 容器只装了 `python3`、`ca-certificates` 等）。原下载逻辑优先 `gh`、回退 `curl`，在 ARM 上两者皆无 → 静默走 best-effort 警告，结果会是 **x64 带二进制、ARM 不带**的不对称发布。这是读 workflow 的依赖清单时发现的，不是等它失败才发现。改为统一用 `python3` 走 GitHub API 下载（先按 tag 取 release 找到 asset id，再以 `Accept: application/octet-stream` 拉取；私有仓库的 browser URL 不对 API token 提供服务，所以必须走 asset id）。已在把 `gh`/`curl`/`wget` 全部屏蔽为 exit 127 的 PATH 下实测：校验 → 裁剪 → 安装 → 二进制可运行；无 token 时给出 `HTTP 404 / 该仓库可能是私有的，请设置 GH_TOKEN` 的明确提示。
- **preload API 面被固定，新增方法会让 smoke 失败**：`main.ts` 用一个精确字符串固定 preload 暴露的方法名，这是有意的安全断言——preload 是渲染器唯一的能力面。本轮新增 `getIndexing`/`saveIndexing`/`pickIndexDirectory` 后未同步该列表，ARM smoke 报 `preload API surface changed`。已更新固定列表并让失败信息打印实际值与期望值。
- **新增漂移守护**：`test/unit/desktop-security.test.ts` 增加一项用例，解析 `preload.cjs` 实际暴露的方法名与 `main.ts` 固定列表比对。已用"临时给 preload 加一个方法"验证该用例确实失败。此前这类漂移只有那个跑真实 Electron 的 ARM job 能发现。
- 验证：`npm run check` **184/184**。


## 2026-09-07 CST — 长任务掉线与"重启也连不上"的根因修复

- 阶段目标：用户报告长任务运行中与守护进程 `lost connection`，且出现后重启应用一直保持 lost connection。定位真实根因并修复，而不是继续调重连体验。

### 复现（用当前发布代码 HEAD `1deca2f`，在临时 worktree 中跑同一套压测脚本）

| 场景 | 修复前 | 修复后 |
|---|---|---|
| 长任务：1 MiB transcript（2000 条消息）+ 20000 个流式 token + 200 次工具调用 | 耗时 **147561 ms**，GUI bridge **断开 66 次**，结束时仍停在 `connecting`，守护进程堆 **752 MiB** | 耗时 **2341 ms**，GUI bridge **断开 0 次**，`connected`，堆 **167 MiB** |
| 会话中存在一条 300000 字符的消息（大文件读取/长构建日志/长回答） | GUI bridge 5 秒内 **重连 95 次**，消息为 `Protocol string exceeds 262144 characters`；因为该消息在权威快照里、快照又从 JSONL 恢复，**重启守护进程也永远连不上** | 立即 `connected`，attempts `0` |

### 根因

1. **每个流式 token 都要复制整份会话**。`AgentApplication.#onRuntimeEvent` 对所有 runtime 事件（含 `message.delta`）重建 `AgentSnapshot`：`session.messages.map()` 再加 `sessionManager.getBranch()` 全量渲染文本；reducer 又 `structuredClone` 一次；`KernelLoop` 还对**每个事件**深拷贝整份 kernel state（effect runner 参数）以及 `dispatch()` 的返回快照。实测 1 MiB transcript 下单次深拷贝 1.33 ms，20000 token 的一轮任务光复制就要 26.5 s，事件循环被占满 → socket 积压 → 客户端被判定为"太慢"而断开。
2. **每个 durable 事件都把整份 transcript 搬上线**。一次工具调用产生 4 条 durable 事件，每条都带完整 `session`，`AgentSnapshot.entries`（未压缩的完整分支、全项目无人读取）还让体积翻倍。
3. **超限内容会永久锁死客户端**。桌面端校验单串 262144 字符/集合 10000 项/深度 32/节点 100000，超限即关连接；权威快照每次重连都重发同一份内容，`entries` 又随会话无界增长，于是"一次超限 = 永久掉线"，且重启无效。
4. **systemd start limit**。守护进程若反复崩溃（例如未捕获 rejection 或内存压力），5 次后 unit 进入 `failed`，之后 `enable --now` 一直被 "start request repeated too quickly" 拒绝，跨客户端重启保留——这是"重启应用也没用"的第二条路径。

### 完成内容

- 新增 `src/protocol/limits.ts`：客户端上限与守护进程出站上限集中定义；`boundPublishedValue`/`measurePublishedValue` 未超限时结构共享（典型 delta payload 0.001 ms），超限时截断字符串（保留头部并注明截断量）、保留数组尾部、按 8 MiB 单值预算从尾部开始分配，深度超限替换为占位串。
- `LocalGateway`：hello 快照 / 事件 payload / 命令响应各裁剪一次；进出背压预算分离（新增 `maxOutgoingBytes`，默认 64 MiB），只有真正停止读取的客户端才被断开；replay window 增加 16 MiB 字节上限；帧编码失败只断开该连接而不影响其它客户端与守护进程；断开原因经 `onWarning` 写 journal。收包缓冲改为带扫描偏移，不再对每次读取重扫整段。
- `ProtocolClient`：同样的扫描偏移；hello 与单订阅者事件不再重复 `structuredClone`。
- `AgentApplication`：瞬时事件不再构建快照；`runtime.received` 新增 `publishSnapshot`，settling 事件（run.started/run.settled/session.replaced/runtime.error/message.completed/compaction.completed/queue.updated）必带快照，其余每 session 250 ms 最多带一次；kernel state 始终吸收快照，因此 `status.get`/hello 仍然权威。
- `KernelLoop`：`dispatch()` 返回值与 effect runner 参数改为共享不可变 state（注释写明约定），去掉每事件两次整份 state 深拷贝；`snapshot()` 作为协议边界仍深拷贝。
- 删除 `AgentSnapshot.entries`，改由 `PiRuntimeAdapter.branch(sessionId)` 按需取（fork 定位 entry id 的能力保留）。
- `SystemServiceManager`：启动/重启前检查 `is-failed` 并 `reset-failed`，结果经 `recoveredFromFailure` 上报，CLI/GUI 各打印一行。
- 守护进程可诊断性：`p-spore daemon` 注册 `unhandledRejection` 只写 journal 不退出；`daemon.ts` 中所有回调式 `kernel.dispatch` 经带 catch 的 `emit` 包装。
- `DaemonBridge`：拒帧/缺口的真实原因作为断线消息上报（此前静默重连无从诊断）；退避睡眠可被 `stop()` 打断（关窗不再最多等 5 秒）。
- `desktop/validation.ts` 改为引用共享常量，节点上限提到 2000000（守护进程出站已远低于此，留足余量避免"合法但大"被误杀）。

### 修改文件

- 新增：`src/protocol/limits.ts`、`test/unit/protocol-limits.test.ts`
- 协议/网关：`src/gateway/local-gateway.ts`、`src/protocol/client.ts`
- 内核/应用：`src/kernel/loop.ts`、`src/kernel/reducer.ts`、`src/kernel/state.ts`、`src/application/agent-application.ts`、`src/domain/runtime.ts`、`src/pi/pi-runtime-adapter.ts`、`src/daemon/daemon.ts`
- 客户端/服务：`src/desktop/validation.ts`、`src/desktop/daemon-bridge.ts`、`src/desktop/smoke-fixture.ts`、`src/desktop/main.ts`、`src/cli/main.ts`、`src/service/system-service.ts`
- 测试：`test/unit/protocol-limits.test.ts`、`test/unit/system-service.test.ts`、`test/integration/local-gateway.test.ts`、`test/integration/daemon.test.ts`、`test/integration/desktop-daemon-bridge.test.ts`、`test/contract/pi-runtime-adapter.test.ts` 及移除 `entries` 的若干 fixture
- `dist/**`（构建产物同步）

### 验证方式与结果

- `npm run check`：**195/195** 通过（严格 typecheck + 全量测试 + production build）。新增 9 项用例：出站裁剪四项（客户端上限内、结构共享、深度占位、整体预算优先保留尾部）、网关裁剪与 replay 字节上限两项、守护进程"超长消息下桌面端仍可连接"与"快照按需附带"两项、systemd `reset-failed` 一项、bridge 拒帧/缺口原因两项。
- 前后对比压测：见上表，脚本在 scratchpad（`stress.ts` / `lockout-check.mts`），基线用 `git worktree` 跑 HEAD，未污染工作树。
- 微基准：1 MiB transcript 深拷贝 1.327 ms/次、JSON 编码 1.461 ms/次；`boundPublishedValue` 对典型 delta payload 0.001 ms、对整份快照 0.541 ms。
- **未执行 Electron 实机 smoke**：本机缺 `xvfb-run` 与 `libnspr4`（与历史记录一致），由 CI 的 ARM64 job 执行 `npm run test:electron`。本轮改动触及 `daemon-bridge`/`validation`/`smoke-fixture`，需要关注 CI 的 reconnect 与 preload 断言。

### 当前状态

- 长任务掉线与"重启也连不上"两条链路均已在真实守护进程 + 真实 UDS + 真实 GUI bridge 上验证修复。
- 未发版；`dist/` 已随源码同步。

### 遗留问题

- GUI transcript 现在最多显示最近 2000 条消息 / 8 MiB；超出部分只在守护进程侧保留（JSONL 完整）。若要在客户端保留完整历史，需要改为按 offset 的增量 transcript 协议，见 `todo.md`。
- 多根会话都很大时，hello 的 8 MiB 预算按 sessions 插入顺序分配，靠后的会话可能拿到较短的 transcript；它们在下一次自身 settling 事件时会恢复。


## 2026-09-07 CST — 阶段 1／3：服务器级快照瘦身（参考 Pi / Codex / OpenClaw）

- 阶段目标：消除"快照体积随会话长度增长"这一结构性问题的第一层——服务器级快照不再携带每个会话的完整 transcript。
- 参考实现（三家做法一致，pSpore 此前每条都反着来）：
  - **Pi**（我们的上游）：`ServerSnapshot` 只含 `SessionMetadata[]`（id/name/cwd/时间），**不含 transcript**；带 transcript 的 `SessionSnapshot` 按会话 open 时取一次并带 `revision`；增量走 item 级 `item_started`/`item_updated`/`item_finished` + `assistant_delta{messageId,contentIndex,kind}`；客户端把 progress 作 overlay 叠在 snapshot 上（`applyTranscriptProgress`/`selectTranscript`）。
  - **Codex**：纯 item-scoped，`AgentMessageContentDelta{item_id,turn_id}`、`ExecCommandBegin/OutputDelta/End{call_id}`，**没有任何事件携带完整历史**。
  - **OpenClaw**：`sessions.messages.subscribe` 按会话订阅，`session.message`/`session.operation`/`session.tool` 都是单条增量；历史走 `chat.history` 分页 + 不透明 `deltaCursor`，cursor 失效返回 `{kind:"reset"}`。
- 完成内容：
  - `src/domain/runtime.ts` 拆出三层：`SessionMetadata`（不含 transcript，新增 `messageCount`/`firstUserText`）、`SessionView`（元数据 + 有界尾窗 + `messageOffset`，**广播用**）、`AgentSnapshot`（运行时自用，含完整 messages）。
  - `KernelState.sessions` 改为 `Record<string, SessionView>`；广播的尾窗固定 200 条（`SESSION_VIEW_TAIL_MESSAGES`），与会话长度无关。
  - 新增 `session.transcript {from?, limit?}` 命令（单页上限 500 条），按范围取历史；桌面 IPC 增加对应 action 与严格解码。
  - 会话标题改用 `firstUserText`（尾窗里通常已经没有开场白），TUI 160×45 快照哈希与改动前**逐字节一致**，证明渲染未变。
  - `desktop/validation.ts` 的 `validateAgentSnapshot` 改为 `validateSessionView`，校验 `messageCount`/`messageOffset`/`firstUserText`。
- 修改文件：`src/domain/runtime.ts`、`src/pi/pi-runtime-adapter.ts`、`src/kernel/state.ts`、`src/application/agent-application.ts`、`src/ui/shared/presentation.ts`、`src/ui/shared/protocol-state.ts`、`src/desktop/{validation,ipc-contract,smoke-fixture}.ts`、若干测试 fixture、`dist/**`。
- 验证方式与结果：
  - `npm run check`：**196/196** 通过（严格 typecheck + 全量测试 + production build）。新增用例断言 602 条消息的会话广播出 200 条尾窗、`messageOffset=402`、`messageCount=602`，`session.transcript` 能取任意区间与默认尾页，新客户端 hello 同样只拿 200 条。
  - 压测（1 MiB transcript + 20000 token + 200 次工具调用）：**1042 ms**、GUI 断开 0 次、堆 **113 MiB**。对照：修复前 147561 ms / 66 次 / 752 MiB，上一轮 2341 ms / 0 次 / 167 MiB。
- 当前状态：广播与 hello 的体积已与会话长度解耦；`limits.ts` 的整体预算退化为纯安全网。
- 下一步（阶段 2）：把事件改为 item 级——adapter 保留 Pi 的 item 身份，广播 `transcript.item.{started,updated,finished}` 与 `transcript.delta{itemId,contentIndex,kind}`，客户端按 Pi 的 overlay 模型合并；随后即可撤掉 250 ms 快照节流与 `publishSnapshot`。


## 2026-09-07 CST — 阶段 2／3：item 级 transcript 事件

- 阶段目标：让事件只描述"变了什么"，而不是每次都重新描述整段对话。
- 关键事实（读 Pi 源码得到）：Pi 的 `Message` 对象**没有 id**，只有 `SessionManager` 持久化的 branch entry 有。所以 item 身份必须由 adapter 分配——Pi 自己的服务端也是这么做的。
- 完成内容：
  - 新增 `TranscriptItem`（id/role/text/thinking/status/ts）与 `TranscriptDeltaKind`；`message.started`/`message.delta`/`message.thinking.delta`/`message.completed` 四个事件被 `transcript.item.started`/`transcript.delta`/`transcript.item.finished` 三个取代。
  - adapter 为每个流式 item 分配 `${upstreamSessionId}:${n}` 的 id 并维持整个生命周期；每条 delta 携带 `itemId` + `kind`；`message_start` 缺失时也会自动开一个 item，delta 永远有落点。
  - **广播只在必要时携带 transcript**：`run.settled`/`session.replaced`/`runtime.error`/`compaction.completed` 携带尾窗，其余非瞬时事件只携带会话元数据（无 `messages`）。客户端合并元数据时保留自己已有的消息。
  - **`transcript.item.finished` 不再搬运尾窗**：事件本身就带着这条消息的完整文本，客户端直接追加并把 `messageCount` 加一；`run.settled` 的权威尾窗负责校正任何漂移（Pi 的 snapshot-resets-overlay、OpenClaw 的 cursor-stale-reset 都是这个思路）。
  - 撤掉阶段 1 引入的 250 ms 快照节流与 `#snapshotPublishedAt`——不再有"整份快照"需要节流，状态更新恢复为即时。
  - 客户端新增 `streamingItems`（每会话当前流式 item），delta 属于被取代的 item 时另起缓冲，不会再把两次回答粘在一起。desktop delta 合并键从 `sessionId+channel` 改为 `sessionId+itemId+channel`。
- 修改文件：`src/domain/runtime.ts`、`src/pi/pi-runtime-adapter.ts`、`src/kernel/{state,reducer}.ts`、`src/application/agent-application.ts`、`src/ui/shared/protocol-state.ts`、`src/ui/tui/store.ts`、`src/desktop/{validation,ipc-contract,daemon-bridge,main}.ts`、`src/desktop/renderer/store.ts`、`src/cli/main.ts`、相应测试、`dist/**`。
- 验证方式与结果：
  - `npm run check`：**198/198**（严格 typecheck + 全量测试 + production build）。新增两项用例：finished item 直接追加进 transcript 且 `messageCount` 同步；被取代 item 的 delta 不会污染屏幕上的消息。daemon 用例改为断言"只有 `run.settled` 带 `messages`，工具事件只带元数据"。
  - 压测（1 MiB transcript + 20000 token + 200 次工具调用，统计单个客户端收到的字节）：**10.2 MiB → 5.9 MiB**（阶段 1 → 阶段 2），耗时 1064 ms、0 次断开、堆 108 MiB。
  - 说明：把 `transcript.item.finished` 从"携带尾窗"改为"客户端追加"之前，字节数是 11.0 MiB（比阶段 1 还略高，因为 delta 多了 itemId/kind 字段）。真正的收益来自不再重复搬运尾窗。
- 当前状态：非结算事件的 payload 与会话长度完全无关；transcript 只在产生时传一次。
- 下一步（阶段 3）：GUI 虚拟列表滚到顶时用 `session.transcript` 向前翻页；历史改从持久化分支读，使 compaction 后仍能看到完整对话；单条超长消息改为"截断 + 按需取全文"。


## 2026-09-07 CST — 阶段 3／3：历史分页与运行时不再物化 transcript

- 阶段目标：把"客户端只能看到最近 200 条"这个阶段 1 的取舍还回去，并让守护进程本身也不再随手物化整份对话。
- 完成内容：
  - **`AgentRuntimePort` 换形**：`snapshot()` 返回 `SessionMetadata`（**不含 messages**），新增 `transcript(sessionId, {from, limit})` 返回 `TranscriptPage`。`AgentSnapshot` 类型被删除——守护进程里已经没有任何地方需要"整份 transcript"这个对象。
  - **历史读持久化分支**：`transcript()` 走 `sessionManager.getBranch()` 而不是模型 context，因此 **compaction 之后仍能翻到被压缩掉的对话**。只渲染被请求的那一段文本；`messageCount` 只数条目不渲染文本；`firstUserText` 带缓存并在 fork/newSession 时失效。
  - **GUI 滚动回溯**：滚到距顶 240px 时自动请求前一页（200 条），合并后按"距底距离"复位视口而不是按 scrollTop，因此不跳动；虚拟列表的 key 改用**绝对位置**（`messageOffset + index`），前插历史不会让已测高度全部失效。
  - **TUI 回溯**：PageUp 到已加载历史顶部时发同样的请求；失败只在状态行提示。
  - **共享 `applyTranscriptPage`**：只允许前插，拒绝会留下空洞的页与已覆盖的重复页。
  - `session.snapshot` 命令改为返回有界的 `SessionView`（此前是完整 transcript），CLI/GUI/TUI 的用法不变。
- 修改文件：`src/domain/runtime.ts`、`src/pi/pi-runtime-adapter.ts`、`src/application/agent-application.ts`、`src/agents/agent-manager.ts`、`src/ui/shared/protocol-state.ts`、`src/ui/tui/{store,view,tui-app}.ts`、`src/desktop/renderer/{store,renderer}.ts`、`src/cli/main.ts`、相应测试、`dist/**`。
- 验证方式与结果：
  - `npm run check`：**199/199**（严格 typecheck + 全量测试 + production build）。新增用例：真实 Pi adapter 手动 compaction 之后 `transcript()` 仍能取到被压缩掉的 `create history 0`，且默认尾页定位正确；`applyTranscriptPage` 的前插、空洞拒绝与重复拒绝三条路径。
  - 压测（同一场景）：1036 ms、0 次断开、单客户端 5.9 MiB、堆 124 MiB。
- 当前状态：三阶段完成。事件只描述变化，快照与会话长度解耦，历史按需分页且比改造前更完整（compaction 不再吞掉可见历史）。
- 遗留：GUI 回溯的实机滚动手感只有 CI 的 Electron smoke 覆盖，本机无 `xvfb-run`/`libnspr4`；`limits.ts` 的整体预算现在只是安全网，正常路径不会触发。


## 2026-09-08 CST — 三阶段改造复审修复与单条超长消息按需取全文（`0.1.18`）

- 阶段目标：复审 `391efff` 之后三个提交（`4626e5e`/`2d172a7`/`c99b745`）引入的问题，并实现 todo 里的"单条超长消息仍按 64 KiB 截断显示"。
- 复审发现并修复：
  - **回溯的历史会被下一次权威尾窗丢掉**（P1，`src/ui/shared/protocol-state.ts`）：`run.settled`/`compaction.completed` 携带 200 条尾窗时，客户端整体替换 `messages`，读者刚翻上来的历史立刻消失、视口跳动。改为 `mergeScrollback()`：同一 `upstreamSessionId` 且旧前缀能接上新尾窗时保留前缀；`session.replaced` 会重编号，因此仍整体替换。
  - **`p-spore sessions` 的消息数被尾窗截断**（P2，`src/cli/main.ts:889`）：`session.messages.length` 最大只有 200，改用 `session.messageCount`。
  - **`firstUserText` 缓存了"没找到"**（P2，`src/pi/pi-runtime-adapter.ts`）：新会话在第一条用户消息之前被 snapshot 时会把 `""` 永久缓存，此后标题回退永远拿不到首条用户消息。改为只缓存已经找到的值。
  - **回填历史会重放尾部消息的入场动画**（P3，`src/desktop/renderer/renderer.ts`）：`messages.length > previousCount` 把"前插 200 条"误判为"尾部新增 200 条"。改为比较绝对位置 `messageOffset + length`。
  - **TUI 每次 PageUp 都请求一页历史**（P3，`src/ui/tui/view.ts`）：不管有没有翻到已加载的最旧一条都发请求。改为由渲染发现"窗口已越过全部已加载消息"时才回调 `onHistoryExhausted`。
- 单条超长消息按需取全文：
  - `limits.ts` 新增 `publishedTextTruncation()`，解析 `boundPublishedText()` 自己写下的截断标记；标记格式仍只有一处定义。
  - `AgentRuntimePort` 新增 `transcriptMessage(sessionId, {id|index, offset, limit})`，按持久化 branch entry id 定位（index 作为回退），**分片**返回原文；单片上限等于 `MAX_PUBLISHED_STRING_CHARS`，因此出站不会被二次截断。
  - 新命令 `session.message`，desktop IPC 同步加入允许列表并做边界校验。
  - GUI：被截断的消息下方出现"仅显示前 N / M 个字符 · 载入全文"；点击后由共享的 `readFullMessage()` 逐片取回、拼接、就地替换重渲染；失败按钮回到"重试载入全文"。已恢复的全文按 session+entry 缓存，最多保留 4 条。
- 修改文件：`src/protocol/limits.ts`、`src/domain/runtime.ts`、`src/pi/pi-runtime-adapter.ts`、`src/application/agent-application.ts`、`src/ui/shared/{protocol-state,full-message}.ts`、`src/ui/tui/view.ts`、`src/desktop/{ipc-contract,main,smoke-fixture}.ts`、`src/desktop/renderer/{renderer.ts,styles.css}`、`src/cli/main.ts`、`src/version.ts`、`package.json`、相应测试、`dist/**`。
- 验证方式与结果：
  - `npm run check`：**205 项、201 通过、4 跳过、0 失败**（严格 typecheck + 全量测试 + production build）。新增用例：权威尾窗到达时保留回溯历史且 `session.replaced` 仍整体替换；`session.message` 端到端把 300 000 字符消息分 5 片取回并与原文逐字相等，id 缺失时报错；adapter contract 按 entry id 分片读取；`readFullMessage` 的多片拼接、错位拒绝与空片保护；`publishedTextTruncation` 的正反例；desktop IPC 对 `session.message` 的边界与必填校验；TUI 只在越过已加载历史时请求下一页。
  - `npm run test:electron`：**本机实跑通过**（此前 todo 记录本机缺 `xvfb-run`/`libnspr4`，本轮确认两者均已具备，`electron` 二进制经 npmmirror 下载）。`1920×1080` 主基准 + `1440×900`/`1180×720` 补测、双主题、owned/external Daemon、重连与 IPC allowlist 全部通过；新增两条断言：截断消息渲染出"载入全文"入口，且被拒绝的载入会把按钮恢复为"重试载入全文"。截图已人工复核（深/浅两套主题下提示行与按钮排版正确）。
- 发布：CI run `34142793645` 与 ARM64 preview `34142793667` 均成功，`release` job 创建 annotated `v0.1.18` 并派发 Release run `34143092977`（成功，12 项资产，非 draft/prerelease）。远端复验：`pspore-desktop-0.1.18-linux-x64-overlay.zip` 的 SHA-256 校验通过，`overlay-manifest.json` 为 `appVersion 0.1.18` / `electron 43.3.0` / `x64`，包内 `app.asar` 含 `PSPORE_VERSION = "0.1.18"` 与本轮新增的 `session.message`、`message-truncated`、`载入全文`。
- 当前状态：`v0.1.18` 已发布并远端复验通过。
- 遗留：TUI 侧未提供"载入全文"入口（TUI 本身按宽度截行，价值低）；守护进程对每个非瞬时事件仍会渲染 200 条尾窗，虽然与会话长度无关，但对非结算事件是白做的。两项已记入 `todo.md`。
