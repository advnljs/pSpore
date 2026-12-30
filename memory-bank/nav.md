# Project Navigation

直接发送与普通队列的混合调度由 `src/pi/pi-runtime-adapter.ts` 管理。定向验证用 `node --import tsx --test --test-name-pattern='steer|follow-up|pending messages|queued' test/contract/pi-runtime-adapter.test.ts`。

桌面会话栏宽度由 `src/desktop/renderer/navigation-resize.ts` 管理，分隔条与列表布局见同目录的 `index.html`、`styles.css` 和 `renderer.ts`。构建后执行 `node test/desktop/child-sessions.mjs --compiled-dir dist`，设 `PSPORE_DESKTOP_SHOTS` 到已有目录可查看截图 10、11。

Windows 单文件升级入口用 `node scripts/windows/build-compat-upgrade.mjs OUTPUT.cmd` 生成，指定新文件，放在原 Windows x64 升级包的 overlay-manifest.json 旁双击。用 `node --test scripts/windows/*.test.mjs` 和 `npm run package:windows` 检查。

历史工具调用兼容性见 `src/pi/pi-runtime-adapter.ts` 的 `toRuntimeMessage` 和 `src/desktop/validation.ts` 的 `validateMessageDetails`。在 Linux 上运行 `node --import tsx --test test/integration/session-tool-history.test.ts test/integration/desktop-daemon-bridge.test.ts test/unit/protocol-limits.test.ts` 检查启动、按需打开及旧后台兼容。

LLM 自动重试入口为 `src/pi/model-retry.ts`，接入点在 `src/pi/pi-runtime-adapter.ts`。桌面主状态行位于 `src/desktop/renderer/renderer.ts` 与 `styles.css`，回归在 `test/contract/pi-runtime-adapter.test.ts`。

## 长期记忆、历史交付与停滞处理

- `src/memory/inline-literal-review.ts` 约束内联值复核所用的上下文和配置身份，`src/pi/inline-literal-review.ts` 只在一次正常工具续请求提供临时说明与参数，`test/integration/memory-inline-literal-review.test.ts` 验证提交、取消、冲突及预览记录。

- `src/pi/pi-ai-helpers.ts`：运行时用到的 pi-ai 纯函数副本（pi-ai 只是开发依赖，运行时代码只能导入其类型）；`test/unit/pi-ai-helpers.test.ts` 比对已安装的 pi-ai，并禁止 `src/` 运行时导入未声明的包。

- `src/memory/curation-receipt.ts` 汇总全局记忆的实际编辑动作，供整理工具和桌面、终端的共享活动视图使用。

- `docs/long-run-memory.md` 说明用户如何查看或更正记忆、找回旧答复，以及如何接续已停止的工作。
- `src/memory/user-fact-source.ts` 核对用户原话，`src/memory/curated-memory-patch.ts` 处理已存条目的局部更正。
- `src/sessions/session-evidence.ts` 和 `src/memory/session-checkpoint-tool.ts` 提供同一会话按角色检索、列目录及翻页。
- `src/pi/curation-retry-pause.ts` 区分重复失败的阻塞与仍在修正的全局条目；`src/pi/read-stall.ts` 识别同一工作跨压缩反复重读。相关测试见 `test/integration/memory-curation-retry.test.ts`、`test/integration/session-evidence.test.ts` 和 `test/unit/read-stall.test.ts`。

## 在当前会话检索已确认事实

`src/sessions/session-facts.ts` 处理会话事实的引用、检索及分页。`src/sessions/working-memory.ts` 负责写入、修订校验及提供给模型的有界摘录。相关仓库测试在 `test/unit/session-checkpoint-tool.test.ts` 与 `test/integration/session-checkpoint.test.ts`。

## 后台中断时待核对的用户请求

- `src/sessions/interrupted-requests.ts` 管理每会话有界收件记录。`src/pi/pi-runtime-adapter.ts` 负责入队、转录消费、恢复与按需回查。
- `p-spore session interrupted <会话ID>` 列出可见记录。`p-spore session dismiss <会话ID> <请求ID>` 撤回一条。桌面入口位于原会话的消息队列。
- `scripts/context-queue-smoke.mjs` 提供恢复交互验证。用合成会话在 1920×1080 下检查提示、隔离、撤回与更正。

- 单条会话/全局事实保存工具 `memory_remember` 与全局修订工具 `memory_curate` 定义在 `src/memory/memory-tools.ts`。权限、实际写入与活动显示共用 `src/memory/remember-intent.ts` 识别目的地。跨会话继承与真实工具协议的集成回归位于 `test/integration/memory-curate.test.ts`。

`p-spore session source REF` 离线定位 MEMORY.md 中的实际保存会话和行号，入口为 `src/sessions/memory-source.ts`，跨会话写入及重启回查见 `test/integration/memory-curate.test.ts`。

会话原文索引与按分支读取位于 `src/sessions/session-evidence.ts`，无查询来源目录位于 `src/sessions/source-directory.ts`，压缩摘要整理位于 `src/sessions/compaction-memory.ts`。Linux 端到端接续测试位于 `test/integration/session-evidence.test.ts`。

`p-spore session memory ID --init-notes` 可为旧根会话创建缺失的空笔记。`p-spore session memory ID` 查询该根会话的检查点、人工笔记及共享全局记忆的绝对路径。每会话的检查点和人工笔记在 pSpore home 的 `state/session-memory/` 下，全局记忆在 `workspace/MEMORY.md`。长程记忆的存储、更新时机与评测分工见 `docs/long-run-memory.md`，候选开发的逐轮证据见 `overall-progress.md`。
Windows 本地脚本回退：`src/shell/windows-script.ts`、`src/shell/windows-model-shell.ts`、`src/tools/core-tools.ts`、`src/policy/policy.ts`；Windows 实机测试 `test/integration/windows-shell.test.ts` 由 `build-windows.yml`（`Package Windows x64` 可手动触发）运行。设计与验收：`memory-bank/windows-script-fallback.md`、`docs/detailed-design.md` §12.2.1。

桌面 emoji 与图标：字体 `src/desktop/assets/fonts/`，SVG 标记 `src/desktop/renderer/icons.ts`。

会话级上下文窗口（0.1.77）：上限存于 `src/sessions/session-catalog.ts`（`contextWindow`），边界常量在 `src/settings/compaction-settings.ts`，命令 `session.context-window` 在 `src/application/agent-application.ts`，生效逻辑 `src/pi/pi-runtime-adapter.ts` 的 `#contextWindow`，Daemon 接线 `src/daemon/daemon.ts`。入口：桌面标题旁 `#context-window-button`（滑块弹层），TUI `/window`，CLI `p-spore session window ID TOKENS|model`。测试：`test/integration/session-context-window.test.ts`（需 Linux）、`test/unit/session-catalog.test.ts`。

定时任务会话与按需载入（0.1.82）：运行会话 id `src/automation/run-session.ts`；执行、释放、保留与按需载入在 `src/application/agent-application.ts`（`#executeScheduledRun`、`#releaseScheduledSession`、`#pruneScheduledSessions`、`restoreRootSessions`、`session.open`）；列表分组 `src/ui/shared/presentation.ts`（`SCHEDULED_GROUP_ID`）；桌面分组头与自动载入 `src/desktop/renderer/renderer.ts`（`createScheduledGroupRow`、`openSelectedDormantSession`）；网关分离命令 `src/gateway/local-gateway.ts`（`DETACHED_COMMANDS`）。测试：`test/unit/session-list-groups.test.ts`、`test/unit/session-catalog.test.ts`、`test/unit/cron-job-store.test.ts`、`test/integration/local-gateway.test.ts`、`test/integration/daemon.test.ts`（daemon 测试在 macOS 需 `/proc` 垫片）。本轮 macOS GUI 截图：`.cache/gui-preview/0.1.82/`。

根会话免审批派发：`src/policy/policy.ts` 的 `agent_spawn` 分类；测试 `test/unit/host-policy-interfaces.test.ts`。标题旁新建子 Agent 与窗口滑块（0.1.78）：`index.html` 的 `.session-title-actions`，`renderer.ts` 的 `renderContextWindowChip`、`openContextWindow`、`contextWindowStops`、`openAgentCompose`。

快照 transcript 预算（0.1.78）：`src/protocol/transcript-budget.ts`；客户端缺页计算 `src/ui/shared/protocol-state.ts` 的 `missingHistoryPage`。测试 `test/unit/transcript-budget.test.ts`、`test/integration/local-gateway.test.ts`（拥挤快照用例）。真实后台演示脚本 `scripts/demo-078.mjs` 只在验证分支 `claude/desktop-verify-078`。

Fork 式子任务：`test/integration/agent-manager.test.ts` 用假宿主检查派生时刻的 fork 点、首条消息和用量基线；`test/contract/pi-runtime-adapter.test.ts` 检查 Pi 会话复制与占位工具结果；`test/integration/agent-fork.test.ts` 用真实 Daemon 和本地模型接口覆盖命令派生与 `agent_spawn` 工具派生（需要 Linux `/proc`）。

子会话与派发记录：`src/agents/child-result.ts`（回送消息格式与识别）；`test/unit/desktop-conversation.test.ts` 覆盖 brief/dispatch 行的位置；`test/desktop/child-sessions.mjs` 在 Linux Electron 里检查派发记录、只读子会话、返回父会话和慢帧下的会话切换（`PSPORE_DESKTOP_SHOTS=<目录>` 保存截图）。

`test/integration/desktop-agent-deletion.test.ts` 覆盖两个客户端、真实 Pi 子任务和重启后的文件状态。`test/desktop/task-controls.mjs` 检查 Linux Electron 键盘菜单、确认框、选择和运行计数；常规入口是 `npm run test:electron`。

Windows 普通进程的命令匹配在 `src/shell/windows-process-query.ts`；内存排名工具入口是 `src/tools/process-details.ts`。系统查询和受保护 Node 分别在 `src/shell/windows-process-diagnostics.ts` 和 `src/shell/windows-protected-process-node.ts`。PowerShell 5.1 解析、普通权限和错误分支的测试在 `test/unit/windows-process-diagnostics.test.ts`。

Linux 的进程快照和授权通道在 `src/shell/linux-process-diagnostics.ts`，对应测试在 `test/unit/linux-process-diagnostics.test.ts`。共享的操作系统拒绝信息在 `src/platform/host-access-error.ts`。

Windows 安装发现位于 `scripts/windows/overlay-discovery.ps1`。在 Windows 运行 `scripts/windows/overlay-discovery.test.ps1` 可检查并存副本、失效记录、中文特殊字符与手动选目录。桌面记录目录位置的代码在 `src/platform/windows-portable-installation.ts`，按实例退出在 `src/desktop/upgrade-quit.ts`。

## 2026-12-02 跨平台验收入口

- [实体 Win10 与 Linux 验收](cross-platform-acceptance.md) 按共享核心、客户端与系统适配列出各端版本、实测结果及本机原始报告。

- `src/platform/agent-tool-contract.ts` 声明本平台的工具策略能力。`src/protocol/client.ts` 在新任务离开客户端前检查握手，`src/gateway/local-gateway.ts` 回送支持的能力。`src/shell/windows-model-shell.ts` 负责 Windows 模型命令的解释器选择。
- 共享文件工具和 Windows 通用命令入口位于 `src/tools/core-tools.ts`，解释器适配位于 `src/shell/windows-shell.ts`。通知预览处理见 `src/desktop/notification-model.ts`。
- 本机 `.cache/win10-gui/evidence/0.1.58/physical-win10/` 包含两端长程和文件一致性记录；`0.1.59/physical-win10/notification-preview` 与 `wake-progress` 包含实体桌面截图。

## 2026-12-01 Windows 便携包体积与解压

- `scripts/windows/app-dependencies.mjs` 在 Windows 暂存树选择运行时文件，`scripts/windows/app-dependencies.test.mjs` 检查声明、导出条件、独立 worker、许可和 PDF 资源。
- `scripts/windows/explorer-paths.mjs` 在同一 npm 包内缩短超长叶路径，保留原有包边界与公共导出，并在压缩前核对完整包和覆盖包的文件及目录长度。`scripts/windows/explorer-paths.test.mjs` 覆盖 Node 的别名、相对引用和目录入口。标准 `C:\Users\<用户>\Downloads` 默认同名目录的构建预算为完整包用户名 20 字符、覆盖包 16 字符。
- `scripts/windows/package-runtime-probe.mjs` 由实际完整 ZIP 内的 `resources/node/node.exe` 启动。两份合成 PDF 在 `scripts/windows/fixtures/`，Windows runner 的 `dependency-runtime.log` 和 `archive-extraction.json` 与原有桌面截图一起归档。

- Windows 的四份 Chromium 语言文件在 `scripts/windows/overlay-layout.mjs` 定义，`scripts/windows/electron-locale-probe.mjs` 用实际 Chromium 输入框的校验提示核对中英文及其他语言回退。

0.1.52 起的公开下载示例为 `windows-x64-pspore-desktop-0.1.52.zip`、`windows-x64-pspore-desktop-0.1.52-overlay.zip` 和 `linux-arm64-pspore-0.1.52`。Windows 升级清单由 `scripts/windows/package.mjs` 生成，允许替换的文件和目录见 `scripts/windows/overlay-layout.mjs`。用 `python scripts/windows/verify-archives.py FULL.zip OVERLAY.zip` 比对归档，使用升级包内的双语 CMD 入口应用到原安装目录。

`.github/workflows/build-windows.yml` 构建并实际启动 Windows 便携包，普通 Windows 检查和正式 tag 发布复用。Windows 用户从 ZIP 根目录双击 `创建桌面快捷方式.cmd` 或 `Create Desktop Shortcut.cmd`。随包的 Node 执行 `resources/desktop-shortcut.mjs`，通过 Windows 自带的 PowerShell 和 Shell API 定位桌面并创建快捷方式。

[多平台发布页](https://github.com/advnljs/pSpore/releases/latest) 提供 Windows 10 x64 便携 ZIP、Linux x64/ARM64 桌面和 CLI 以及各自的校验文件。

## 本机 Windows 10 图形验证

本地忽略目录 `.cache/win10-gui/` 包含 `Start.command`、`Open.command`、`Stop.command` 和中文使用说明。在本机通过 `127.0.0.1:18760` 访问 noVNC。停止脚本确认正常退出后，可删除整个目录。该机器使用既有 Colima 作为运行环境。项目设计与跨平台构建入口见 `docs/windows-10.md`。

## Windows 10 x64（2026-11-30）

- `src/shell/host-policy.ts` 与 `src/platform/local-filesystem.ts` 分别提供宿主特有的命令风险与绝对路径比较。授权规则入口是 `src/policy/policy.ts`。

- `docs/windows-10.md` 记录平台边界和验收条件。`src/service/user-service.ts` 选择生命周期实现，`src/platform/` 包含 NTFS 与认证本地传输。
- `src/service/on-demand-startup.ts` 跟踪 Windows 按需启动的进展与期限，`src/service/on-demand-ownership.ts` 负责许可和交接。定向测试位于 `test/unit/on-demand-startup.test.ts` 和 `test/integration/on-demand-service.test.ts`。
- `npm run package:windows` 构建包含 Node、Electron、GUI 和 CLI 的 `release-dist/*-win32-x64.zip`。解压后通过 `pSpore.exe`、`pspore.cmd`、`p-spore.cmd` 启动。
- `scripts/windows/` 和 `.github/workflows/package-windows.yml` 提供打包与 Windows 验收。解压后运行 `windows-smoke.cmd` 收集应用窗口截图及报告。
- `.github/workflows/build-windows.yml` 在原生 Windows 构建前运行 `test/contract/pi-runtime-adapter.test.ts` 中的七项 JSONL 恢复契约。报告 `pi-session-recovery.log` 随现有 `pspore-windows-smoke` 工件归档。
- 同一流程运行 `test/integration/cli-prompt.test.ts` 的三个持久化屏障用例，模型响应由本地回环测试服务器返回。报告 `pi-transcript-persistence.log` 随 `pspore-windows-smoke` 归档。
- V4 候选桌面设置从 `src/desktop/application.ts` 启动 `src/settings/llm-model-validator-process.ts`，其校验与 CLI、TUI 共用 `src/settings/llm-model-validation.ts`。子进程生命周期回归在 `test/unit/model-validator-process.test.ts`；Win10 原生验收待定。
- `client-smoke.cmd` 从解压目录拉起真实 GUI 和 TUI 做交互对照。`src/platform/local-transport.ts` 为两端承载 v1 协议，`src/service/user-service.ts` 选择 Agent 启动和启停方式。`scripts/windows/rebuild-private-storage.py` 用于从随包源码复核权限程序。
- 独立验收在本机 `.cache/win10-gui/build/qa-contracts/`、`.cache/win10-gui/build/qa-desktop/` 和 `.cache/win10-gui/evidence/` 下按版本保存用例、日志和截图。正式安装验收的输入是从 Git 快照构建的 tarball。

## 2026-11-24 真实桌面 GUI 验证（本机 VM）

- 本机 Mac 用 pSpore 专用 Colima VM：`LIMA_HOME=~/Library/pSporeVM/_lima <xiaomi tools>/limactl shell colima-pspore -- bash -c '...'`，启动 `COLIMA_HOME=~/Library/pSporeVM <tools>/colima start pspore`（PATH 需含 tools 目录，否则 colima 找不到 limactl）。VM 已装 openbox、stalonetray、x11-utils。
- 同步：`rsync -a --exclude node_modules --exclude .cache --exclude release-dist --exclude "*_key.txt" --exclude .git --exclude dist <仓库>/ ~/pspore/`；VM 构建后 `rsync -a ~/pspore/dist/ <仓库>/dist/`（不加 --delete，避免删本机缓存）。
- 真实桌面驱动（已忽略目录 `.cache/verify-45-46/`，仅本机）：`env-up.sh`（Xvfb :121 1920×1080 + 无边框 Openbox + 托盘 + `fake-llm.mjs` + 隔离 home + 生产入口与 `--remote-debugging-port=9333`）、`restart-app.sh`（重启壳与 systemd 服务）、`restart-llm.sh`（`SLOW_MS`/`SUMMARY_MS`/`NOTIFY_DELAY_MS`）、`drive-045.mjs`、`drive-046.mjs`、`probe-abort.mjs`、`tray-quit.mjs`，`lib.mjs` 提供 xdotool 点击/输入与截图。
- 注意：xdotool 输入中文会在流式渲染时错字且慢，排队类消息用英文；`xdotool mousemove --sync` 在指针已在目标处时会阻塞，不要用；`pkill -f` 的模式若出现在 `bash -c` 命令行里会杀掉自身，用 `[x]` 括号写法或独立脚本。
- 项目 smoke 需要窗管时：`run-smokes.sh` 用 `shim/xvfb-run` 把 `xvfb-run` 指向带 Openbox 的 `:122`（2048×1200），串行跑 context-queue、notification、electron smoke。
- 测试临时 user service：`pspore-878c025f8c25.service`（home `/tmp/pspore-real-gui-4IS4nC`）；清理用 `systemctl --user disable --now <unit>` 后删 `~/.config/systemd/user/<unit>` 并 `daemon-reload`。

## 2026-11-17 通知功能入口与验收

- `src/desktop/desktop-notifications.ts`：托盘、后台接收与通知卡片窗口；`notification-model.ts` / `notification-contract.ts`：路由、去重、位置和最小 API 类型。
- `src/desktop/notification/`：独立通知 UI 与 preload，构建由 `scripts/copy-desktop-assets.mjs` 复制资源。
- `npm run test:notifications` / `scripts/notification-smoke.mjs`：真实 Daemon/UDS + Electron + 鼠标点击，主内容视口 1920×1080；`PSPORE_NOTIFICATION_OUTPUT` 控制证据目录，`PSPORE_SMOKE_KEEP_OPEN=1` 验收后保留隔离预览。
- 当前 Linux/WSL 环境复用 Node 24.19.0、Electron 43.3.0 和 `/tmp/pspore-toolchain/libs`；本轮独立 Xvfb DISPLAY `:115`（2048×1200，主窗口内容 1920×1080），Openbox 窗管。运行时 PATH 加 Node bin 与 `/tmp/pspore-toolchain/bin`，LD_LIBRARY_PATH 指向 libs/usr/lib/x86_64-linux-gnu，`PSPORE_ELECTRON_NO_SANDBOX=1` 仅用于当前容器验收。
- 本轮截图/报告：`.cache/gui-preview/0.1.46/`；完整检查：`.cache/notification-release-check.log`；通知实测日志 `.cache/notification-smoke.log`。
- 0.1.46 已从 npm 候选包全新安装并实跑 GUI；当前隔离预览 home `/tmp/pspore-notification-gui-9AsaVk`，Electron PID 15052 / DISPLAY :115，包在 `/tmp/pspore-npm-local-0.1.46-744kj_1v/lib/node_modules/p-spore`。日志与 14 项交互/截图 `.cache/npm-release/0.1.46/gui.log`、`gui/`。预览仅保证本工作会话；复现可使用本节 `test:notifications` 命令及 KEEP_OPEN 环境变量。
- GitHub 当前为 0.1.46（双架构 12 资产和 overlay/asar 实际下载核验完成）。2026-11-18 npm `latest` 已是 `p-spore@0.1.46`（SHA-1 `c0b3121e80f95587473ded66abca0a0cf3bbb120`，564 文件）；registry 全新安装与隔离 TUI 已复验。此前“npm latest 仍 0.1.44、待网页认证”已结束。下方 0.1.45 及更早信息是历史环境记录。

## 2026-11-16 当前工作环境与新增入口

- 本轮环境为 Linux x64 / WSL2，仓库 `/home/ubuntu/pSpore`；下文 macOS/Colima 为其他开发机历史记录。
- 当前 Node 24.19.0：`/tmp/pspore-node.zT4XXY/node-v24.19.0-linux-x64/bin`；Electron 使用既有 devDependency，运行库只通过测试进程的 `LD_LIBRARY_PATH=/tmp/pspore-toolchain/libs/usr/lib/x86_64-linux-gnu` 加载，未改动生产服务。
- 本轮 Xvfb 为 DISPLAY `:114`，屏幕 2048×1200；GUI 主验收 viewport 1920×1080。测试命令加 `PSPORE_ELECTRON_NO_SANDBOX=1` 以适配当前 WSL 容器。
- `src/desktop/renderer/compaction-panel.ts`：上下文压缩状态卡与进度动画。
- `scripts/context-queue-smoke.mjs` / `npm run test:context-queue`：真实 GUI 交互与后端链路回归；`PSPORE_CONTEXT_OUTPUT` 指定截图/报告目录，`PSPORE_SMOKE_KEEP_OPEN=1` 验收后保留隔离预览窗口。
- 本轮预览：Xvfb `:114`，隔离 home `/tmp/pspore-context-gui-KKxP8d`，由 `PSPORE_SMOKE_KEEP_OPEN=1` 保留于当前会话。
- 本轮证据：`.cache/gui-preview/0.1.45/`（10 个交互阶段截图与 report.json）、`.cache/context-ui-release-check.log`（完整检查）、`.cache/context-full-electron.log`（既有 Electron smoke）。


- **2026-11-11 起的开发主机是 macOS（arm64）**，Linux 运行/截图在 pSpore 专用 Colima VM 中完成（与 xiaomi-home-setup 的 VM 完全分开，不得借用）：`COLIMA_HOME=~/Library/pSporeVM`，profile `pspore`（lima 实例 `colima-pspore`，Ubuntu 24.04 aarch64，4 CPU / 6 GiB，vz + virtiofs，只挂载本仓库）。colima/limactl 二进制借用 `~/Documents/Codex/2026-10-27/zh/work/xiaomi-home-setup/tools/bin/`；操作命令：`LIMA_HOME=~/Library/pSporeVM/_lima <tools>/limactl shell colima-pspore -- bash -c '...'`，启停 `COLIMA_HOME=~/Library/pSporeVM <tools>/colima start|stop pspore`。
- VM 内：Node v24.22.2 在 `/opt/node`（官方 tarball，SHA256 已校验）；Xvfb、Noto CJK 字体、Electron 运行库已装；`/etc/resolv.conf` 已改为 `nameserver 192.168.5.2`（镜像自带的 stub 链接失效会卡住开机装包）。工作副本 `~/pspore` 由 rsync 从挂载的宿主仓库同步（排除 `node_modules`、`.cache`、`release-dist`、`*_key.txt` 等密钥文件），在 VM 内 `npm ci`/构建/测试，再把 `dist/` 与截图同步回宿主。npm 11.19 默认跳过未授权的 install 脚本，需手动 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ node node_modules/electron/install.js`（npmmirror 明显快于 GitHub）。Chromium 沙箱在该 VM 不可用，GUI 命令加 `PSPORE_ELECTRON_NO_SANDBOX=1`。
- README 截图：`scripts/readme-demo.mjs`（演示模型与演示数据，中英各一套）；`scripts/readme-screenshots.mjs --lang en|zh-CN`（英文写 `docs/images/desktop-*.png`，中文写 `desktop-*.zh-CN.png`；英文模式截图前扫描界面残留中文）；`scripts/readme-tui-screenshot.mjs`（xvfb + 160×45 xterm + 隔离 Daemon，写 `docs/images/tui.png`，需 xterm/xdotool/ImageMagick，VM 已装）。
- 界面语言：`src/desktop/i18n.ts`（共享核心）、`src/desktop/renderer/i18n.ts` + `messages-en.ts`（渲染层）、`src/desktop/main-i18n.ts`（主进程），测试 `test/unit/desktop-i18n.test.ts`。
- 桌面截图细节：本地按剧本应答的 OpenAI 兼容演示模型 + `--smoke-dir` 隔离 Daemon + CDP（9337）驱动真实桌面应用，生成 `docs/images/desktop-{light,dark,process}.png`；先等 smoke 写出 `desktop-security.json` 再固定 1920×1080 视口，结束时 `window.close()` 让应用与 Daemon 正常退出。
- `src/pi/context-budget.ts`：模型上下文中的工具输出摘录、私有全文归档及中文 token 估算；`test/unit/context-budget.test.ts` 覆盖截断与权限。`test/contract/pi-runtime-adapter.test.ts` 覆盖长循环压缩、续跑、队列和中止/失败。
- `test/integration/context-compaction.test.ts`：真实 HTTP/SSE、Daemon、UDS、DesktopStore 的上下文压缩与历史重启恢复、中止回归；临时真实模型验收脚本/报告位于已忽略的 `.cache/backend-validation/`，不提交凭据或临时数据。
- `src/desktop/renderer/conversation.ts`：过程分组、搜索文本、工具参数摘要；`test/unit/desktop-conversation.test.ts` 为对应回归。
- `src/desktop/conversation-smoke.ts`：由既有 Electron smoke 调用的 1920×1080 工具过程交互验收，含超长路径/命令、标题与状态不重叠。
- 当前容器的 GUI 测试应串行执行；本地 `xvfb-run` shim 复用 `DISPLAY=:112`，并发窗口会触发遮挡/后台节流，影响动画计时。CI 的原生 `xvfb-run -a` 会分配独立显示。
- 当前 GitHub Release 为 0.1.45（已验证双架构资产）；npm latest 仍为 0.1.44，0.1.45 候选已实装验证，待用户完成浏览器认证后发布。下面关于 WSL、DISPLAY `:112/:113` 与 `/tmp/psnpm-*` 的预览路径是 0.1.42 时期在旧开发机上的历史记录，在当前 Mac/VM 上不存在。
- 2026-11-11（0.1.42）隔离预览：从 npm registry 全新安装的 `/tmp/pspore-npm-registry-9pn_wbjm/lib/node_modules/p-spore/dist/desktop/main.js`，使用已有 Electron 43.3.0 运行；DISPLAY `:113`，home `/tmp/psnpm-gui-9ih4y3x_`，只监听本机的 CDP 9337。报告与运行参数 `.cache/npm-release/0.1.42/`；README 公开演示截图在 `docs/images/`。早前桌面 Release 验收截图 `.cache/gui-preview/0.1.42/`、资产下载核验 `.cache/release-0.1.42/` 保留为历史证据。
- npm/TUI 验收：本环境为未启用 systemd 的 WSL，标准 TUI 用户服务启动路径不可用；`.cache/npm-release/0.1.42/launch-tui.mjs` 使用已下载包的真实 TUI 与隔离 Daemon 做 160×45 交互验证。标准 GUI npm 命令因不含 Electron 而提示下载 Release；完整 GUI 实测使用已有 Electron 与隔离 smoke home，不安装用户生产服务。
- 隔离持续预览：构建后以 `PSPORE_SMOKE_KEEP_OPEN=1 electron dist/desktop/main.js --home <隔离目录> --smoke-dir <截图目录> --smoke-fixture` 启动；沿用 smoke 的独立 Daemon，不安装系统服务。

## 当前重要文件

| 路径 | 用途 |
|---|---|
| `AGENTS.md` | 项目执行约定：每次更新同步 npm、浏览器授权与发布前后实装验证 |
| `README.md` | npm 展示页（英文）：Highlights、目录、Quick start、桌面版、模型/压缩/审批表、日常命令、自动化与扩展、数据位置、安全模型、开发入口；图片用 raw.githubusercontent 绝对地址以便 npm 页面显示 |
| `README.zh-CN.md` | 中文使用说明：与英文同结构，含信创 PC 定位、双架构桌面下载、终端版快速开始、模型配置与权限边界 |
| `LICENSE` / `docs/images/` | MIT 许可证；`desktop-light/dark/process.png` 由 `scripts/readme-screenshots.mjs` 从真实桌面应用以演示数据生成（1920×1080） |
| `docs/project-overview.md` | 中文开发者指南：文档地图、架构图、安全边界、目录结构、开发命令、测试与桌面验收、README 截图、打包与发布流程 |
| `scripts/readme-screenshots.mjs` | 重新生成 README 截图（Linux + xvfb-run，需先 `npm run build`） |
| `initial_design.txt` | 用户原始 11 条设计思路，不作为最终契约 |
| `docs/detailed-design.md` | 当前唯一完整详细设计与 v1 验收契约 |
| `docs/design/desktop-style-comparison.png` | 本轮三种桌面重设计方向的 imagegen 对比稿 |
| `docs/adr/0001-runtime-and-pi-baseline.md` | Node 24、Pi/Electron 锁定与 Phase 0 兼容决策 |
| `package.json` / `package-lock.json` | npm 工程、精确依赖、构建与验证命令 |
| `electron-builder.yml` | Linux Electron unpacked dir 通用打包配置；具体 `x64|arm64` 由原生架构脚本参数选择。`files` 里的排除规则是发行包体积的唯一控制点：source map、`@napi-rs/canvas`、非 Linux clipboard 原生库、pdfjs 无用部分、gsap 副本 |
| `.github/workflows/ci.yml` | PR/`main` 上的 typecheck、测试、build 与 `dist/` 同步检查；`main` 上额外的 `release` job 在 `package.json` 版本尚无 tag 时自动创建 annotated tag 并派发 Release workflow |
| `.github/workflows/release.yml` | 从 origin 验证 annotated `v*` tag，先建**草稿** Release，x64/ARM64 各自带标签直传资产（不经过 Actions 制品存储——额度只有 500 MB，曾被撑满后阻塞所有发布），publish job 从草稿下载校验 12 项资产的 SHA-256 与架构后 `--draft=false` 转正 |
| `.github/workflows/package-arm64.yml` | 可独立/复用的原生 ARM64 + Ubuntu 20.04/glibc 2.31 构建链；运行 PC smoke，向 `main` 上传预览 artifact 或向 Release 提供 ARM 资产 |
| `src/pi/pi-runtime-adapter.ts` | 唯一 Pi SDK 边界与领域事件映射 |
| `bundled-skills/` | 随发行版携带的 skills；启动时由守护进程链接进 `workspace/skills/<name>`，见 `src/plugins/bundled-skills.ts` |
| `src/plugins/bundled-skills.ts` | 发行版 skills 的读取、asar-unpacked 路径解析、workspace 链接与版本比对升级 |
| `src/plugins/workspace-skills.ts` | 用户自己放进 `workspace/skills/` 的 skill：按 Pi 规则发现、宽容解析 frontmatter/描述、同名遮蔽与未加载原因；结果供会话注入与 `skills.catalog` |
| `src/domain/indexing.ts` | 索引状态的纯类型与初始值；`KernelState` 经渲染器导入，因此这里必须不含任何 Node 内置模块 |
| `src/indexing/index-service.ts` | 守护进程持续调用 `aegis-search` CLI 做增量索引，解析 `--json` 进度并发布 `indexing.status` |
| `src/desktop/main.ts` | 轻量启动入口：单实例、优先显示 loading、动态导入业务模块和早期取消 |
| `src/desktop/application.ts` | 主窗口、业务 IPC、服务管理及既有 Electron smoke 实现 |
| `src/desktop/window-security.ts` / `renderer-diagnostics.ts` | 启动窗与主窗口共用的安全策略、诊断和 ready 等待 |
| `src/desktop/assets/` | 淡色 pSpore 品牌 SVG 与 512×512 PNG；窗口、页面、启动小窗及发行快捷方式共用 |
| `src/desktop/splash/` | 独立无边框启动小窗 HTML/CSS/TS；构建复制到 `dist/desktop/splash` |
| `src/desktop/renderer/indexing-view.ts` | GUI 本机索引面板的纯展示逻辑（阶段文案、确定/不确定进度、已用时、上次结果），DOM 无关、可单测 |
| `src/settings/model-api.ts` | `ModelApi` 与 `MODEL_APIS` 的唯一定义，供 `config.json` 校验与设置面板共用 |
| `src/protocol/server-frame-codec.ts` | 协商式 server 大消息 gzip/base64 有界分片与严格重组；物理 frame 仍保持 1 MiB 上限 |
| `src/protocol/limits.ts` | 客户端/守护进程双侧出站上限、`boundPublishedValue` 裁剪、NUL→`\uFFFD` 净化与 `publishedTextTruncation` 截断标记解析（标记格式的唯一定义处）|
| `src/shell/shell-service.ts` | Linux login shell、pipe/PTY、artifact 与 secret 脱敏 |
| `src/daemon/daemon.ts` | Daemon 组装、ready/draining/stopped 与资源清理 |
| `src/daemon/supervisor.ts` | Electron smoke 隔离使用的临时 Daemon owned/external 生命周期管理 |
| `src/application/agent-application.ts` | UDS command use cases 与 per-session 串行化 |
| `src/kernel/` | 纯 reducer、权威 state 与串行 effect loop |
| `src/storage/` | home/config 初始化、atomic write、JSONL、PID+start lock |
| `src/service/` | systemd user service 安装/状态/重启、Node/SEA/Electron 启动规格与 legacy daemon 迁移 |
| `src/sessions/session-catalog.ts` | 持久根会话目录、legacy 最近会话迁移与 Pi JSONL 路径边界 |
| `src/sessions/compaction-metadata.ts` | 从 Pi 压缩摘要提取会话标题和单行预览 |
| `src/policy/` | capability/risk、审批持久化、scope grant 与 Pi tool gate |
| `src/tools/core-tools.ts` | read/document/edit/search/shell 固定基础工具 |
| `src/platform/local-filesystem.ts` | 文件比较键、按本机语法匹配 glob、快照和索引读取的打开标志 |
| `src/memory/standalone-search.ts` | 没有索引服务时，按平台选择内嵌 Node 搜索或 ripgrep |
| `src/documents/` | 文档正文抽取：按魔数分派到 OOXML(zip)/OLE 复合文档/PDF/纯文本，`extract.ts` 是唯一入口 |
| `src/articles/` | 长文文稿：版本文件、段落 diff、预览节流、txt/docx 转换。面板在 `src/desktop/renderer/article-panel.ts`，导出在 `src/desktop/article-export.ts` |
| `src/articles/writer.ts` / `writer-context.ts` | article write 普通文本流与参考上下文隔离；正文走私有进度，回执识别/单次重试，成功后保存版本 |
| `src/desktop/renderer/article-split.ts` | 文稿/对话分屏的唯一边界规则：最小宽度、比例让步、占比↔像素换算；无 DOM，`test/unit/desktop-article-split.test.ts` 覆盖 |
| `src/articles/edits.ts` | `find/replace` 的唯一实现：提交用的 `applyArticleEdits`（严格、抛错）与流式预览用的 `previewArticleEdits`（跳过未匹配、最后一处替换可能写到一半）。无 Node，可被渲染器导入 |
| `bundled-skills/article-canvas/` | 告诉模型长文用 `article` 工具，不要把正文贴进聊天 |
| `src/memory/` | pinned loader、daily/curated memory、tokenizer、BM25 与增量 search cache |
| `src/automation/` | cron adapter、job parser、run ledger、scheduler 与 Daemon executor；`run-budget.ts` 定义定时 agent 任务 token 下限与预算说明；`run-session.ts` 定义定时运行的会话 id |
| `src/agents/` | subagent tree、独立 session、双工 mailbox、budget/permission ceiling 与 bundled tools |
| `src/mcp/` | MCP 严格配置对应的 lazy transport、schema 激活、结果 artifact、audit、health 与 bundled tools |
| `src/plugins/` | staged resource 检查、exact-digest trust/install、host plugin lifecycle 与 skill path catalog |
| `src/notifications/` | durable notification store、run delivery 与 notify tool |
| `src/protocol/` / `src/gateway/` | v1 envelope、严格 decoder、UDS client/server、幂等/replay |
| `src/settings/` | GUI/TUI/CLI 共用 LLM schema、三类 Provider、私有 Key 与持久化 service |
| `src/sessions/session-file.ts` | Pi session JSONL canonical path、缺失叶兼容与 root/symlink 边界校验 |
| `src/ui/shared/` | GUI/TUI 共用 protocol reducer、presentation/input routing 与 `CoworkActivity` 事件归一/脱敏 |
| `test/unit/renderer-module-graph.test.ts` | 静态遍历渲染器 import 图，禁止其触达 Node 内置模块（沙箱渲染器加载不了，类型检查与 x64 CI 都发现不了）|
| `src/ui/shared/markdown.ts` | 共享纯 Markdown 解析器（CommonMark/GFM 子集），无 DOM 依赖、可单测 |
| `src/ui/shared/local-links.ts` | 从普通回复文字中提取本地绝对路径和 `file://` 链接；不扫描代码块 |
| `src/desktop/local-path.ts` | 主进程打开本地路径前的解码、存在性、类型和可执行文件检查；`reveal` 允许定位可执行文件 |
| `src/desktop/system-open.ts` | 用 `xdg-open` 打开本地路径，用 FileManager1.ShowItems 在目录中选中文件；不使用会挂起的 `shell.openPath` |
| `src/desktop/renderer/session-find.ts` | 当前会话正文的大小写不敏感匹配，供搜索条跳转；无 DOM |
| `src/ui/shared/markdown-stream.ts` | 流式重解析后哪些块没变：块 key 与公共前缀。无 DOM，可单测；`markdown-view.ts` 的增量渲染面据此工作 |
| `src/desktop/renderer/dom-reconcile.ts` | `reconcileChildren`：只移动位置不对的节点，先删后排。transcript 与文稿面板共用；用 `replaceChildren` 会摘掉选区与动画 |
| `src/ui/shared/virtual-list.ts` | GUI 变高虚拟历史的 Fenwick 索引，以及“接近底部”尾随状态判定 |
| `src/ui/shared/full-message.ts` | 被出站上限截断的单条消息的分片重组（`readFullMessage`），DOM 无关、可单测 |
| `src/desktop/renderer/markdown-view.ts` | 把 Markdown 树渲染为 DOM（只用 `createElement`/`textContent`），代码块复制、本地路径点击与外部惰性链接 |
| `src/desktop/renderer/composer-file-references.ts` | GUI 拖入文件/目录的绝对路径校验、去重上限、展示名称与 path-only `@` 引用序列化 |
| `src/ui/tui/` | Pi TUI 客户端、wizard/命令配置、动态工作步骤、`/work`、160×45 双栏与 96×30 单栏 renderer |
| `src/desktop/renderer/styles.css` | 桌面 design token 与组件样式唯一来源（spore print 双主题、语义色、字号下限） |
| `src/desktop/` | Electron 43 main/preload/renderer、Daemon bridge、三 Provider 设置、响应式双主题、IPC validation、安全基线与 smoke fixture |
| `scripts/clean-dist.mjs` | 构建前只清理仓库内精确 `dist/`，避免已删除模块混入 npm 包 |
| `scripts/copy-desktop-assets.mjs` | 将 preload/HTML/CSS 静态资源复制到最新 `dist/` |
| `src/desktop/native/startup.c` | Electron 启动前的 GTK3 loading、单实例 socket、取消与焦点交接 |
| `src/desktop/native-startup.ts` | Electron 与原生 loading 的 IPC 客户端，无连接时回退 HTML splash |
| `scripts/build-native-startup.sh` | 使用 C 编译器、`libgtk-3-dev` 与 `pkg-config` 生成本机架构原生启动器 |
| `scripts/build-native-startup-container.sh` | 在 Ubuntu 20.04 容器中编译并实跑原生入口，输出供 `PSPORE_NATIVE_STARTUP_BINARY` 打包复用 |
| `scripts/check-native-startup.sh` | 打包必须通过的 ELF 架构 / GLIBC ≤2.17 检查 |
| `scripts/native-startup-smoke.mjs` | Xvfb 下延迟五秒的原生首帧、参数、重复点击、交接、Esc 取消和失败验证 |
| `scripts/package-desktop.sh` | 按当前原生 `x64|arm64` 使用 electron-builder 生成全量/overlay zip，并调用 `build-cli-binary.sh` 生成同架构 CLI |
| `scripts/build-cli-binary.sh` | esbuild bundle + 当前原生 Node SEA 注入，内嵌 `src/service/daemon-build-id.ts` 计算的 `dist` 身份，产出 `release-dist/linux-<arch>-pspore-<version>` 并自检；拒绝跨架构复制 Node |
| `scripts/standalone-cli-smoke.mjs` | 把生成的 Linux 二进制复制到空临时目录，使用回环模型检查 config、daemon、status 与 prompt |
| `scripts/linux/create-desktop-shortcut.sh` | 全量 zip 内快捷方式安装器：生成稳定 XDG launcher、Desktop Entry 与私有启动日志 |
| `scripts/linux/apply-overlay-upgrade.sh` | overlay updater：校验 manifest/运行时/payload，在安装根目录整体替换 Chromium 之外的全部应用文件、输出 `[ NN%] …` 进度、保留回滚、重指向已有桌面快捷方式并重启匹配服务 |
| `scripts/linux/overlay-upgrade-gui.sh` | overlay 图形界面升级（打包为「图形界面升级.sh」）：zenity/kdialog 选目录 + 进度条，无对话框工具时回落终端 |
| `scripts/release.sh` | 本地不可变发布入口：验证新 SemVer、完整打包、创建 annotated tag 并 push；tag workflow 负责 Release |
| `scripts/electron-smoke.mjs` | 外部/桌面拥有 Daemon + Xvfb + 1920×1080/1440×900/1180×720 Electron 双主题、真实文件/目录拖拽、设置与字号自动验收；并预置一篇两版文稿验收文稿面板（入场、版本芯片、首屏定位、对照上一版、四个导出按钮） |
| `scripts/article-stream-smoke.mjs` | `npm run test:article-stream`：临时 home、本地 OpenAI SSE、真实 Daemon/Bridge/preload/renderer 的 1920×1080 文稿验证；20× CPU、250 ms 取稿、120 ms 参数分片、通知丢失/读取失败恢复、长文持续刷新与中止停止补取；另覆盖短 write 调用后无 tools 的正文文本流、修订/截断/中止、回执误存重试/拒绝和聊天隔离，`PSPORE_KEEP_SMOKE=1` 保留截图和 report.json；自动结束隔离进程 |
| `test/unit/article-writer.test.ts` | 写稿上下文过滤、选择/参考资料/图片保留，完成回执识别与短文/引用不误判 |
| `test/fixtures/article-api.ts` / `test/integration/article-stream.test.ts` | 无真实凭据的本地 OpenAI 流服务；按测试阶段暂停 SSE，断言正文到达前的打开回执、工具参数预览，以及 write 普通文本流的增量、无 tools、上下文、usage 与失败不存版本 |
| `src/cli/main.ts` | init/service/daemon/status/doctor/tui/desktop/sessions/session/prompt/version 入口 |
| `test/integration/cli-prompt.test.ts` | CLI 与新版/旧版握手、迟到的重放、命令确认前返回、真实 Pi 的相同文本并发排队、断线、Ctrl-C 和停止压缩后的保留队列 |
| `dist/` | 构建产物，2026-08-17 起按用户要求纳入 Git；改动源码后必须 `npm run build` 并与源码一起提交，否则仓库产物会与源码不一致 |
| `.gitignore` | 环境文件、私钥、`release-dist/` 与本地 pSpore 数据排除；`dist/` 已不再忽略 |
| `memory-bank/specs.md` | 用户约束与验收标准 |
| `memory-bank/architecture.md` | 架构摘要、边界、决策与历史 |
| `memory-bank/todo.md` | 尚未实施的阶段和风险 |
| `memory-bank/overall-progress.md` | 已实际完成的阶段成果与验证 |

## 模块说明

- `module-kernel-runtime.md`：Kernel、Pi adapter、状态与生命周期。
- `module-memory-search.md`：pinned memory、exact/BM25、写入与检索。
- `module-policy-shell.md`：权限、审批、Shell、PTY、sudo 与安全。
- `module-automation-agents.md`：trigger、BOOT、cron、subagent 与双工。
- `module-interface-protocol.md`：Gateway、协议、TUI/Electron 与重连。
- `module-desktop.md`：Electron main/preload/renderer、安全边界、视觉与 smoke harness。
- `module-settings.md`：GUI/TUI/CLI 共用 LLM Provider、验证、持久化和 secret 边界。
- `module-documents.md`：文档正文抽取（OOXML/OLE/PDF/纯文本）、`document` 工具与 doc-extract skill。
- `module-articles.md`：长文文稿面板、版本 diff、txt/md/docx/pdf 导出。与文档抽取不是同一个模块。
- `module-extensions-integrations.md`：skills、plugins、MCP 与信任边界。
- `module-storage-daemon.md`：home、原子存储、锁、Daemon 启停与 CLI。

## 实现入口

- CLI：`src/cli/main.ts`
- Kernel/Application/Daemon：`src/kernel/`、`src/application/`、`src/daemon/`
- Pi 边界：`src/pi/pi-runtime-adapter.ts`
- Protocol/Gateway：`src/protocol/`、`src/gateway/`
- TUI：`src/ui/tui/`
- 测试：`test/unit/`、`test/contract/`、`test/integration/`；Electron 实机 smoke 由 `scripts/electron-smoke.mjs` 驱动。

## 构建、运行与测试

- 安装：`npm install`
- 类型检查：`npm run typecheck`
- 测试：`npm test`
- 构建：`npm run build`
- 全量阶段检查：`npm run check`
- 发版：把 `package.json` 与 `src/version.ts` 的版本一起提升并推送 `main`，CI 的 `release` job 会在 `check` 通过、同 commit 的 ARM64 preview 成功后创建 annotated `v<version>` 并派发 `Release desktop`；版本未变更的提交不会发版。关闭方式是设置仓库变量 `AUTO_RELEASE=false`。需要先在本机完整打包验证时仍可用 `bash scripts/release.sh <version>`。
- 源码 CLI：`npm run dev -- <command>`；构建后 CLI：`node dist/cli/main.js <command>`。
- 初始化：`npm run dev -- init`。
- 系统服务：`npm run dev -- service install|status|restart|logs|stop|uninstall`；生产 GUI/TUI 会自动 `enable --now`，退出壳层不停止服务。unit 生成入口为 `src/service/system-service.ts`，可用 `systemd-analyze --user verify pspore.service` 验证兼容性。
- 前台服务进程：`npm run dev -- daemon`；仅用于 systemd/诊断，SIGINT/SIGTERM graceful shutdown。
- 状态/诊断：`npm run dev -- status`、`npm run dev -- doctor`。
- npm 安装：`npm install --global p-spore`；运行：`pspore tui` 或 `npx p-spore --help`。npm 包名为 `p-spore`，全局 CLI 命令为 `pspore`，包中不含 Electron。
- npm 发布（每次更新必做）：先完成并核验同版本的公开 GitHub Release。运行 `npm run check` 并确认 `git diff --exit-code -- dist`，将已跟踪的 `package.json`、`README.md`、`LICENSE`、`dist/` 复制到干净临时目录，再 `npm pack <临时目录> --ignore-scripts --pack-destination <产物目录>`；仅在已完成完整检查和 build 后跳过重复脚本。这样不会把本地桌面打包下载的原生二进制缓存混入 npm。检查 tarball 并在全新 prefix 实装，再以交互终端执行 `npm publish <已验证的tgz> --access public --tag latest --registry=https://registry.npmjs.org`。需要登录时使用 `npm login --auth-type=web` 并打开浏览器，发布 2FA 同样由用户在浏览器完成。发布后查询 registry 版本/摘要并从 registry 新安装验证双 CLI 与隔离 Daemon；预发行使用对应 dist-tag，不覆盖稳定 `latest`。仅上传已检查的 tarball，避免授权前重复构建导致链接过期。
- TUI：`npm run dev -- tui`（要求真实 TTY；自动安装/连接 systemd user service；主基准 `160×45`，响应式补测 `96×30`；`/work [STEP_ID]` 查看工作历史/脱敏详情）。
- 会话：GUI 左栏 `＋` 新建，会话行可重命名、置顶或两步删除。TUI `/new [TITLE]`、`/select ID`、`/rename TITLE`、`/pin [ID]`、`/unpin [ID]`、`/send-now N`、`/delete [ID]`。CLI `sessions`、`session new [TITLE]`、`session rename ID TITLE`、`session pin ID`、`session unpin ID`、`session delete ID`、`prompt --session ID TEXT`。删除同时移除目录记录与 Pi JSONL。
- 模型配置：TUI 使用 `/config wizard` 或 `/config ...`；CLI 使用 `config show|set|provider|model|endpoint|thinking|permissions|compact|key|clear-key|cookie|clear-cookie`。
- 端到端测试模型：统一用 `deepseek` / `deepseek-v4-flash`，Key 在 `~/.pspore/credentials/deepseek.api-key`。临时 home 做真实会话测试时复制该 Key 并配同样的 provider/model；用假 provider 会被 Pi 以 `Configured model is unavailable` 拒绝。见 `specs.md`。
- 文档抽取：`document` 工具（`src/documents/extract.ts`）支持 docx/xlsx/pptx、doc/xls/ppt、pdf 与纯文本（UTF-8/UTF-16/GB18030）；格式按文件头字节判断，不看扩展名。PDF 依赖 `pdfjs-dist`，桌面版与 npm 安装可用，独立 SEA CLI 解析不到会明确报错降级（其余格式不受影响）。WPS 私有 `.wps`/`.et`/`.dps` 不支持，会提示另存为 OOXML。
- 本机索引：`pspore config indexing show|on|off|add DIR|remove DIR|interval MINUTES|ext a,b,c`，写入 `config.indexing`，需 `service restart` 生效；默认关闭且目录为空。`indexing.status.phase` 区分 `disabled`（未启用）/`unconfigured`（已启用但没选目录）/`unavailable`（缺索引程序），`status.enabled` 直接反映 `config.indexing.enabled`，GUI 右侧面板据此不再把已启用的索引显示成未启用。扫描阶段另有 `scanning`/`comparing`（CLI 在这两段不报计数），GUI 显示不确定进度条与已用时；`status.lastPass` 保留上次完成的结果，重扫期间与无变化的增量扫描后都能看出索引可用。
- 自动 compact：GUI 设置 → 自动压缩；TUI `/config compact on|off [RESERVE] [KEEP] [TRIGGER]`；CLI `config compact on|off [RESERVE] [KEEP] [TRIGGER]`。`TRIGGER` 是直接 active-context token 长度，默认 100000；保存于 `config.context.autoCompaction`，服务重启后应用。
- 授权模式：`config permissions ask_risky|ask_all|allow_all|deny`（`bypass` = `allow_all`）；TUI `/config permissions MODE`；GUI 设置弹层“权限”区。写入 `config.permissions.mode`，需要 Daemon 重启生效（owned Daemon 由 GUI 自动重启）。
- Electron：`npm run desktop` 或构建后 `node dist/cli/main.js desktop`；自动初始化并拥有/复用 Daemon，主视觉基准 `1920×1080`，PC 响应式补测 `1440×900`、`1180×720`。
- Electron 自动验收：`npm run test:electron`（Linux `xvfb-run`；自动验证 owned/external Daemon、双主题、设置、三档 PC 布局、字号和安全边界；`PSPORE_KEEP_SMOKE=1` 保留证据）。
- GUI 桌面包：`npm run package:desktop` 默认按当前 Node 原生架构生成全量 zip、overlay zip、本地 SEA CLI 及三份 SHA-256；x64 文件名保持 `linux-x64`，ARM 原生环境可用 `bash scripts/package-desktop.sh <version> arm64` 生成 `linux-arm64`。全部本地产物被 Git 忽略，overlay 只复用 Electron 精确版本及 Linux 架构一致的安装。正式新 annotated `v<version>` tag 并行构建 x64/ARM64 并在同一不可变 GitHub Release 发布 12 项资产，Linux 资产使用系统和架构前缀的文件名，Release notes 按系统和架构分组；`Package Linux ARM64` 在 `main` 相关改动或手动触发时仍上传保留 14 天的预览 artifact。
- 单 prompt：`npm run dev -- prompt "..."`。
- 自动化：`npm run dev -- jobs`、`runs`、`run <job-id>`、`cancel <run-id>`；job 事实源位于 `workspace/jobs/*.json`。
- Job 原子更新：`npm run dev -- schedule put examples/jobs/heartbeat.json`；通知：`npm run dev -- notifications`。
- Subagent：`npm run dev -- agents`；`agent spawn <objective>`、`agent send <id> <message>`、`agent join <id...>`、`agent cancel <id>`。
- MCP：`npm run dev -- mcp list`；`mcp discover <server-id>`、`mcp tools`、`mcp ping <server-id>`。配置位于 `config.json#mcpServers`，secret 仅通过 `envRefs/headerRefs` 引用。
- Skills 目录：`npm run dev -- skills`（= `skills.catalog`，列出 installed/bundled/workspace 三类 skill 的状态与未加载原因）；TUI `/skills`；GUI 集成页「Skills · N」与「未加载 skill」条目。用户自己的 skill 放 `~/.pspore/workspace/skills/<name>/SKILL.md`，新会话生效。
- 资源：`npm run dev -- resources|plugins`；`resource inspect <staging-path>`、`resource install <path> <sha256>`、`resource disable <kind> <name> <sha256>`。staging 位于 `workspace/staging/`，trust store 位于 `state/resource-trust.json`。
- Electron 工具链：`electron@43.3.0`；中国大陆环境可临时使用 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ node node_modules/electron/install.js` 下载二进制，不修改全局 npm 配置。`npm run build` 会同步 desktop 静态资源。

## 配置与运行数据

- 默认根目录：`~/.pspore/`
- 配置：`~/.pspore/config.json`（设置面板全部配置项的权威来源，含 `model.baseUrl`/`api`/`customModel`/`apiKeyFile`/`cookieFile`；缺失键在启动时按默认值增量补齐，已有值不变）
- Pi 派生模型目录：`~/.pspore/state/pi/models.json`（由 `config.json` 生成，不再作为配置事实源）；GUI/TUI/CLI 保存的 Provider Key：`~/.pspore/credentials/<provider>.api-key`（`0600`），Cookie：`~/.pspore/credentials/<provider>.cookie`。GUI 设置面板、CLI `config show` 与 TUI `/config` 都会显示这些绝对路径。
- workspace：`~/.pspore/workspace/`
- runtime socket/endpoint：`~/.pspore/run/`
- 根 session mapping：`~/.pspore/state/session-catalog.json`；Pi JSONL：`~/.pspore/state/sessions/`；runs/approval grants/notifications/audit：`~/.pspore/state/`
- resource trust：`~/.pspore/state/resource-trust.json`；installed skill：`workspace/skills/.installed/<name>/<digest>/`；host plugin：`plugins/<name>/<digest>/`。
- lexical search cache：`~/.pspore/cache/search/index.json`（可删除、可重建）。

### 原生启动器（0.1.40）

- 旧工具链构建：`bash scripts/build-native-startup.sh /tmp/pspore-startup`；需要已有 C toolchain 和构建依赖 `libgtk-3-dev pkg-config binutils`，最终 ABI 检查必须通过。
- 现代 x64 主机：先 `npm run build`，再 `bash scripts/build-native-startup-container.sh /tmp/pspore-startup`（需要可用 Docker）；随后 `PSPORE_NATIVE_STARTUP_BINARY=/tmp/pspore-startup npm run package:desktop`，打包会再次检查 ELF 并装入 `resources/native/pspore-startup`。CI 两阶段自动执行，保留 Electron/Node 原有构建环境。
- 验证：`xvfb-run -a -s "-screen 0 1920x1080x24" node scripts/native-startup-smoke.mjs /tmp/pspore-startup`；需要先 `npm run build`，测试工具是 `xvfb x11-utils xdotool`。
- 实际预览：运行安装包 `创建桌面快捷方式.sh` 后点击桌面/任务栏 pSpore；或执行 `resources/native/pspore-startup /absolute/install/path/pspore-desktop`。`npm run desktop` 仍直接启动 Electron，使用回退 HTML loading。
