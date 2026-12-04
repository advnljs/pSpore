# Module: Storage and Daemon

## 2026-12-04 会话目录

`SessionCatalog.updateMetadata` 按目录的既有串行写入流程原子保存会话标题和置顶。既有目录记录无需迁移，缺少 `pinned` 表示未置顶。压缩生成标题时在写入事务里再次检查标题来源，手动重命名可与压缩并发。

## 2026-12-01 Linux 独立 CLI 资源定位

- Node 24 的 CommonJS SEA 将注入脚本的 `__filename` 设为二进制路径。打包时使用 esbuild 的 `define` 替换全部 `import.meta`，包括延迟加载的 Pi 模块。Pi 的包环境检查依赖 `import.meta.url`，旧打包正则漏掉延迟加载的赋值，导致 `config set`、`config key` 和 `daemon` 初始化失败。
- SEA 打包自检复制成品到空临时目录并配置回环模型，确认凭据保持隐藏、Daemon 就绪、CLI 收到对应的实际流式回复。

## Windows 运行时

`src/service/on-demand-service.ts` 通过现有 v1 协议检查、复用、重启和停止同一 home 的后台进程。启动命令直接来自当前安装。私有传输发现文件及 `daemon.log` 位于 `run/`。Windows NTFS ACL 由随包的 Win32 原生程序核验，密钥通过 Node 生成，数据仅在认证本地通道交换。Windows 原子写入同目录重命名并刷新文件。

显式 `service install` 或 `service enable` 为当前用户与 home 注册一个可见的 Task Scheduler 登录任务。任务使用交互令牌和最低权限启动同一内嵌 Node Agent。任务定义包含 `RestartOnFailure`，间隔一分钟，最多三次。Win10 普通用户首次探针在 180 秒内未观察到第二次执行，尚待对照实际启动来源和首次执行结果验证。普通桌面、TUI 和未注册 home 的 `service start` 保留按需启动。`service stop` 暂时禁用任务，待 Agent 停止后恢复停止前的启用状态，下一次登录或打开客户端时可以启动。用户在任务计划程序中禁用的任务保持禁用，显式 start、restart 或 enable 可重新启用。uninstall 保持禁用并删除该 home 的任务。Windows 状态显示实际任务启用状态和 `Boot without login: no`。

对仍在线的按需 Agent 执行 `service enable` 时，只启用下次登录的计划任务，当前 Agent、执行该命令的 shell 和已有桌面连接继续运行。显式 `service restart` 可以立即切换。存在运行锁且端点暂时无法验证时，命令报错并保留原实例。

桌面明确请求打开时，若登录任务被禁用或仍指向旧便携路径，使用同一 home 的按需入口。Task Scheduler 的启用状态和定义保留原值。只有就绪的后台发布受权限保护的真实连接文件。

Agent 启动等待会在截止时间内重新验证同一实例的暂时不可用的端点，重试间隔从 250 毫秒增加至最多两秒。停止失败时恢复原已启用的登录任务，不触发立即运行。恢复也失败时向调用者报告两个错误。

Windows 按需启动持有原始子进程。子进程在取得启动许可后报告完成读取的模块数量和 Agent 阶段，`daemon.log` 记阶段时间和累计数量。启动等待初始为五分钟。只有本轮子进程的阶段或模块计数继续推进才更新最近活动时间，就绪等待最多十分钟。进度发现不影响私有路径和 v1 握手的验证。已确认就绪后，父进程仍须收到子进程确认才能释放临时所有权。

自有子进程退出时终止本轮正在进行的连接探测。收到实际内核锁争用证明，或短时复核确认锁有主时，继续有界等待可能获胜的实例，仍以认证连接确认。其他退出带回代码或信号。超时报出最后阶段，认证完成后的交接错误单独报告。失败只回收本次启动的子进程。

## 模块职责

初始化私有 pSpore home/workspace/state，提供同目录原子替换与 append-only JSONL，使用 PID + Linux process start identity 实现单实例锁，并组装/关闭 Daemon 与 CLI。

## SDK 启动顺序

- Daemon 打开并校验会话目录后决定何时载入 Pi SDK。没有已保存根会话时，先提供已就绪的本地协议、设置、工作区和工具目录，首次创建会话或启动 Agent 任务时再载入 SDK。并发触发共享同一次初始化，失败后可由下一次操作重试。
- 已有根会话时仍先初始化模型运行时并恢复可用会话，然后发布就绪状态。工具定义依赖 Pi 的类型，正文写作和技能解析在各自操作执行时使用原 SDK 接口。
- 实体 Win10 的 0.1.58 同机对照中，配置模型但无已保存会话的服务启动中位数从 2.13 秒降至 0.80 秒。含一个或三个已保存会话的两组中位数均约 2.1 秒，历史文件哈希保持一致。启动加立即发出首问的总耗时约 2.5 秒。

## Linux 桌面与 TUI 复用同一服务

- 包内 CLI 在 Electron-as-Node 下使用 `process.versions.electron` 识别运行器。生成的 systemd 单元显式设定 `ELECTRON_RUN_AS_NODE=1`，让后台继续执行 CLI JavaScript。普通 Node 和 SEA 由各自的运行时身份生成单元。
- 同一构建的独立 SEA、npm/Node 与 Electron 客户端可复用正在运行的 systemd user unit。比较只规范化标准 `ExecStart` 的绝对运行器路径、合法 JS 入口以及 JS 启动的 `ELECTRON_RUN_AS_NODE=1`。home、daemon 参数及其他配置逐项保留，随后核对已加载单元、`MainPID`、私有 endpoint 与同一 `ready` 或 `degraded` 的 v1 实例。
- `src/service/daemon-build-id.ts` 统一计算 `dist` JavaScript 的 SHA-256。打包时将值写入 SEA 内部资产，真实 SEA 进程仅为自己的标准服务命令读取。生成的 unit 注释记录同一值。显式服务控制、不同构建、启动参数或环境变化、旧 SEA 或无有效身份以及端点失效继续走原更新流程。独立 CLI 打包自检在模拟 systemd 的隔离目录中核对真实成品写出的 unit 和同一 `dist` 身份。
- Linux 显式 `service start`、`enable`、`install` 和 `restart` 在 systemd 报告 active 后等待实际 Agent 端点。就绪确认同时校验同一用户单元的 `MainPID`、当前工作区的 socket、endpoint 和协议实例。`ready` 与 `degraded` 均可连接，显式重启和替换单元必须出现新实例。启动失败直接返回错误，就绪等待最多 60 秒。GUI/TUI 的自动服务请求继续按原流程交由连接界面显示进度和重试。

## 入口文件

- `src/storage/home.ts`
- `src/storage/atomic.ts`
- `src/storage/daemon-lock.ts`
- `src/daemon/daemon.ts`
- `src/daemon/supervisor.ts`
- `src/service/system-service.ts`
- `src/service/service-launch.ts`
- `src/service/legacy-daemon.ts`
- `src/sessions/session-catalog.ts`
- `src/sessions/session-file.ts`
- `src/cli/main.ts`

## 关键文件

- `src/config/config.ts`：严格、拒绝未知字段的 v1 配置 decoder。
- `test/unit/config-home.test.ts`、`test/unit/daemon-lock.test.ts`。
- `test/integration/daemon.test.ts`。

## 对外接口

- `initializePsporeHome` / `loadConfig` / `psporePaths`
- `atomicWriteFile` / `atomicWriteJson` / `appendJsonLine`
- `acquireDaemonLock` / `writeEndpoint`
- `DaemonAlreadyRunningError`：为桌面端复用已有实例提供可类型化的单实例分支，不匹配错误文本。
- `PsporeDaemon.start` / `stop` / `whenStopped`
- `SystemServiceManager.ensureRunning/restart/status/logs/uninstall`：生产 GUI/TUI 共用 systemd user service 管理。
- `serviceLaunchSpec`：为 npm/Node、SEA 与 Electron-as-Node 生成无 shell 的稳定 `ExecStart`。
- `SessionCatalog.list/get/add/touch`：严格、原子地维护交互式根 session 与 Pi JSONL 的映射；首次升级只迁移最近的 legacy JSONL 为 `main`。
- `resolveSessionFile`：在保持 JSONL/root/real parent 边界校验的前提下，允许 Pi 延迟创建的叶文件暂时缺失；已有文件仍须为 regular file。
- `DaemonSupervisor.start/stop`：仅供隔离 smoke 使用的 owned/external 临时 Daemon 生命周期。
- CLI：`init | daemon | status | doctor | tui | desktop | config | jobs | runs | notifications | agents | mcp | resources | schedule put | run | cancel | prompt | version`

## 内部依赖

Daemon 组装 Kernel、Application、Pi adapter、policy/approval、Shell、基础 tools 与 LocalGateway；Storage 本身不依赖这些上层模块。

## 外部依赖

Node.js 24 filesystem/process/net API 与 Linux `/proc/<pid>/stat`。

## 注意事项

- home/运行目录为 `0700`，配置、workspace 模板、lock/endpoint/approval/audit/artifact 为 `0600`。
- 初始化使用 create-only，不覆盖已有 workspace 文件；配置存在但 malformed 时 fail closed。
- 每次 Daemon 启动使用 `initializePsporeHome` 返回的已验证配置和对应路径，保证运行配置与已准备的 workspace 一致。独立的 `loadConfig` 仍会重新验证并读取文件。
- Windows ACL 实现在 `src/platform/private-storage/PsporePrivateStorage.c`。npm 和 Windows ZIP 均携带同一个 AMD64 程序。构建验证源码与产物摘要，检查 PE32+ 架构及 CLR 目录。运行时使用绝对路径并再核对程序摘要。辅助程序缺失、校验失败、权限拒绝或超时使操作失败。
- atomic write 在同目录 write + fsync + rename + directory fsync，失败时清理临时文件。
- stale lock 不能只依赖 PID，必须同时核对 process start identity；release 只删除本 instance lock。
- 生产 GUI/TUI 退出不得停止服务；systemd unit 使用 `Restart=always`、`WantedBy=default.target` 与 `UMask=0077`，并尽力启用 linger。
- unit 参数直接交给 systemd，不经 shell；路径中的 `%`、反斜线与引号必须正确转义。自定义 home 使用带 SHA-256 短摘要的独立 unit 名。
- legacy owned daemon 不能被 systemd 收养，首次迁移只允许通过 `daemon.shutdown` 协议优雅停止，再启动 service。
- service ready 前恢复 catalog 中全部根 session；损坏/越界记录 fail closed，单个 runtime resume 失败会让服务进入 degraded，但不会删除历史文件。
- Pi `SessionManager.create/newSession` 返回路径后由 adapter 立即以 `wx/0600` 写入当前 header/entries，再让 manager 从该文件重载并进入 flushed 状态；catalog 中安全父目录下缺失的旧 JSONL 在 resume 时同样重建，避免空占位破坏 Pi 首次持久化语义。
- 恢复已由 Pi 载入的会话时，adapter 在 runtime 可能写入之前读取 session root 内文件的最后一个字节。完整但未换行的记录和断写尾部都只在原字节后补一个 LF，使 Pi 的下一条追加独立成行。结束于 LF 的文件只以读模式打开。空文件或缺失叶文件沿用 Pi 的初始化流程，非法头仍由 Pi 拒绝。 同一文件两次打开的身份、大小和末字节读取偏移保留 64 位整数精度，兼容 NTFS 文件标识。
- stop 即使某一步失败也继续尝试关闭 approval/session/gateway 并释放 endpoint/lock，最后回报首个错误。
- monthly run JSONL 只把完整 newline 视为 commit；破损尾行备份后截断，中间损坏拒绝启动。
- job JSON 使用 source hash compare-and-swap + atomic replace；notification 使用 `state/events/notifications.jsonl` durable append。

## 常见修改点

config migration、目录 schema、retention、event/run persistence、session mapping/recovery、shutdown grace deadline 与 CLI diagnostics。


## 2026-09-07：config.json 增量升级

- `parseConfig` 先经 `withConfigDefaults(value, home)` 按段/按键补齐缺失默认值：已有值一律保留，缺失键取 `defaultConfig(home)`，未知键仍严格拒绝（拼写错误不会被静默吞掉）。
- `initializePsporeHome` 通过 `sectionsComplete` 判断存储文档是否已含本版本全部键；缺键时把合并结果原子写回 `0600`。
- 效果：overlay 只替换应用文件也不会因为新版本新增配置段而启动失败，用户已有取值（自定义 workspace、并发上限、权限模式等）一字不改。


## 2026-09-07：systemd failed 状态自愈与守护进程诊断

- **start limit 死锁**：unit 是 `Restart=always` + `StartLimitBurst=5`/`StartLimitIntervalSec=30`。守护进程连续崩溃 5 次后 unit 进入 `failed`，此后每次 `enable --now` 都被 "start request repeated too quickly" 拒绝，且该状态跨客户端重启保留——表现正是"重启应用也一直 lost connection"。
- **自愈**：`SystemServiceManager` 在 `ensureRunning`（仅当 unit 非 active 时）、`start()`、`restart()` 前先查 `is-failed`，为 `failed` 时执行 `reset-failed`。这只重置 systemd 的记账，不会影响正在运行的服务。恢复动作经 `SystemServiceEnsureResult.recoveredFromFailure` 上报，CLI/GUI 打印一行说明。
- **诊断**：`p-spore daemon` 注册 `unhandledRejection` 处理器，只写 journal 不结束进程（进程里是全部活跃会话）；`LocalGateway` 的 `onWarning` 把"客户端停止读取"与"帧无法编码"两类断开原因写进 journal。出问题时用 `p-spore service logs` 就能看到原因。

## Win10 22H2 计划任务的原生恢复观察

普通用户计划任务的独立故障探针配置一分钟重试、最多两次。手动 `Run` 与定时触发两种方式都记录了测试进程退出码 23。自首次观察到退出又分别观察约 186 秒、161 秒，均未出现第二次启动。第三项显式停止探针未达到首次退出的前置条件。三条临时任务均已删除。产品登录任务实际配置是最多三次重试；已经打开的 GUI/TUI 会在 Agent 恢复后自动重连。若仍离线，同一 home 的显式 `service start` 可重新启动，原会话会保留。2026-12-04 使用 0.1.70 Win10 虚拟机确认真实重启、登录触发及桌面重连。失败后的系统自动重试继续单独取证。
