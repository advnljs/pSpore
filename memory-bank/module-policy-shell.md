# Module: Policy and Shell

## 2026-12-10　内建编辑与全局记忆来源

文件写入权限获准后，内建 `edit` 仍要保留目标 `MEMORY.md` 中可解析的受管事实、来源和标识。验证使用与记忆读取相同的 Markdown 解析规则，并在写入前后核对实际目标；普通手写段落与围栏示例可编辑，用户在外部编辑器直接修改不受此检查影响。使用专用记忆工具才能由系统核对修订及来源后更改受管条目。没有为 shell 或第三方程序引入文件系统拦截。

## 2026-12-07 普通文件编辑与缺失父目录

`src/platform/edit-path.ts` 解析实际读取位置、原子替换位置和待建目录。普通 edit 仅在使用 `expectedSha256: "missing"` 创建新文件时可一并创建缺失父目录。策略对这些目标分别应用规则；精确文件许可不能在默认拒绝模式下顺带创建未经允许的目录。实际写入前重新核对路径。路径错误返回模型以便同轮说明或改正。
## Windows 本地脚本回退（0.1.76）

- 入口：`src/shell/windows-script.ts`（`windowsScriptCall`：校验绝对盘符路径、扩展名、参数，生成 `command` 供审批显示、`launch` 供执行），`src/shell/windows-model-shell.ts`（`planWindowsModelShell`：script 需 `host-shell` 与 `fallbackReason`，不能与 `command` 同用；预检错误统一前缀 `pSpore preflight refused the call before approval or launch:`；新增 WPS ProgID `KWPS/WPS/KET/ET/KWPP/WPP.Application`），`src/tools/core-tools.ts`（Windows schema 的 `script`/`args`，`validateCoreToolCall` 检查脚本存在，启动失败报 `The Windows host could not start …`），`src/policy/policy.ts`（`windowsScriptPreview`：审批显示调用、摘要「run PowerShell/batch script」、工作区外加风险）。
- 执行策略：不加 `-ExecutionPolicy Bypass`。PowerShell 对被策略或签名检查拒绝的脚本以退出码 0 结束，所以 `launch` 用 `try { & '…' } catch [PSSecurityException]` 写出 `Windows refused to run the script: …` 并以 1 退出。cmd 用 `/u`，内置命令输出 UTF-16LE，中文参数可正确回显。
- 能力标记 `windows.script-fallback.v1`（`src/platform/agent-tool-contract.ts`）；模型指南在 `WINDOWS_PIPE_SYNTAX_GUIDELINES` 末尾两条。
- 测试：`test/unit/windows-model-shell.test.ts`（规划、引号、拒绝、WPS ProgID）、`test/unit/host-policy-interfaces.test.ts`（审批显示与风险）、`test/integration/windows-shell.test.ts`（仅 Windows：中文/空格/括号路径的 PS1 命名参数与退出码 7、BAT 的 `&|` 与空参数及退出码 5、CMD、预检缺失脚本、`Restricted`/`AllSigned` 下的拒绝报告）。
- 常见坑：批处理内用 `%~2` 直接 echo 会执行参数里的 `&|`，脚本作者应用延迟展开；这是脚本侧问题，调用侧引号已正确。

## Windows 和 Linux 进程诊断

0.1.68 候选给 Windows 普通查询最多 60 秒启动系统 PowerShell 并收取固定结果。调用方取消仍能立即停止查询；只有本进程的计时器可以报告超时。超时不会申请 UAC。管理员查询沿用原有授权流程与 120 秒上限。普通查询完成后仍只按真实权限拒绝和任务所需字段决定是否提出单次管理员复查。

普通对话的 `shell` 在 Windows 默认接收 JavaScript。本地 `Get-Process` 和 `tasklist` 的只读查询可在未指明解释器时直接分派，先根据参数重建命令。注册表、服务或所需 COM 操作沿用原有回退规则。普通目录工作继续通过 Node 工具完成。

`process_details` 用固定查询读取内存排名、PID、可见的镜像路径，工作集以字节返回。受限路径的交互式复查单次申请 `privilege.escalate`，服从执行拒绝和父级上限。Windows 适配器负责系统同意和只读执行。受保护安装中的固定诊断程序和 Node 路径分别校验，普通解压目录仅参与常规查询。Linux 先用 Node 读取 /proc 下的 RSS 和进程路径。仅在需要时由本地前台 sudo、系统 askpass 或已解锁本地桌面的 polkit 发起固定的 ps 复查。系统拒绝或用户取消都会结束本次请求，保留已读到的排名。

## Windows 原生操作

Windows 专有操作先选原生入口。`host-shell` 接受当前用户的 Startup/桌面目录查询，以及由独立 WScript.Shell 调用、路径字面量和保存操作组成的 pSpore 快捷方式命令。普通文件操作继续用结构化工具或 Node，审批流程保持一致。登录时打开桌面由指向 `pSpore.exe` 的 Startup 快捷方式完成。

## 2026-12-02 目录清单和 Windows 默认 Node

- `src/tools/core-tools.ts` 的 `list` 通过 readdir/lstat 返回有序的一层目录、类型、文件大小和更新时间；使用 offset/limit 分页，不递归跟随符号链接。它适用于索引外路径，使用与 read 相同的策略分类。Windows 模型收到的系统提示和工具描述都说明优先使用这些结构化入口。
- Windows 对话调用 `shell` 时，默认将 ES module 源码作为临时私有文件直接传给当前 Node 可执行程序。运行结束时清理源码。模型的 `host-shell` 请求要注明 `fallbackReason`，并匹配注册表、系统查询或必要 COM 操作，或由本轮用户直接指定解释器。例行目录清单、排序、字节读取和文件属性由结构工具或 Node 完成。文件 PowerShell 命令与系统操作应拆开。两种解释器都使用现有命令审批、输出上限和取消流程。底层定时命令和其他显式 shell API 继续使用原有解释器。
- `AgentRuntimePort` 传递输入来源，Pi adapter 只在实际消费用户消息时将未展开原文提供给工具。队列移动保留来源，结算、取消和切换会话清除当前输入。Windows Shell 工具在审批和启动进程前检查实际操作和当前用户输入，异常请求会获得可直接用于默认 Node 的短例子。
- 包内 Node 对裸 Bash 目录命令和 PowerShell 文件命令报告入口脚本语法错误时，模型工具结果保留命令、退出码和 stderr，并附 `hint`，指导使用 `list`，或设置 `shell.cwd` 后使用 `node:fs/promises`。合法 JavaScript 的运行时错误保持原样。独立的 `Get-AuthenticodeSignature` 查询可用 PowerShell，普通文件扫描仍由 Node 完成。
- 回归位于 `test/integration/core-tools.test.ts`、`test/integration/windows-shell.test.ts` 和 `test/unit/policy-approval.test.ts`。

## Windows 管道模式

`src/shell/host-policy.ts` 为策略提供解释器特有的风险与执行能力信息。通用执行拒绝覆盖 Windows 提权 shell，显式规则优先级由同一个 `PolicyEngine` 评估。绝对路径规则使用本机路径比较接口，非文件标签保留原有大小写。

`src/shell/windows-shell.ts` 在命令开始前选定 PowerShell 或 cmd，执行结果、审批、审计和限额使用原有契约。Windows 命令在默认 ask_risky 分类中请求确认。进程终止使用系统 taskkill 的进程树功能，PTY 在该平台报告不可用。结构化文件与搜索优先使用 Node。

Windows PowerShell 5.1 经过 Node 启动时，会继承父级 PowerShell 7 的模块搜索路径。启动 5.1 子进程时移除已知 PowerShell 7 模块根并保留 Windows 与自定义模块，防止 `Get-AuthenticodeSignature` 等原生命令自动加载不兼容模块。直接选择 `pwsh.exe` 沿用其搜索路径。

## 模块职责

为所有工具统一解析 capability、目标、风险与审批；以当前用户身份运行 login shell/PTY，管理进程、sudo secret 输入、输出 artifact 与审计。

## 入口文件

当前入口：`src/policy/policy.ts`、`src/policy/approval-service.ts`、`src/shell/shell-service.ts`、`src/tools/core-tools.ts`。

## 关键文件

- 详细契约：`docs/detailed-design.md` 第 11、12 节。
- Linux contract：`test/integration/shell-service.test.ts`。
- policy/approval contract：`test/unit/policy-approval.test.ts`。
- 基础工具 integration：`test/integration/core-tools.test.ts`。

## 对外接口

- `PolicyDecision = allow | ask | deny`
- `ApprovalRequest` / first-valid resolution
- `ShellRequest` / process handle / output events

## 内部依赖

Kernel event bus、storage/audit、gateway approval channel、run budget、path canonicalization。

## 外部依赖

Linux user/shell/process APIs；PTY 通过系统 util-linux `script` 与受控 Node bridge 实现，不新增 native PTY 依赖。

## 注意事项

- policy 不是 sandbox，Shell classifier 不可完备。
- `allow_all` 可导致当前用户级任意代码执行；sudo 可能到 root。
- secret input 必须是用户到 PTY 的独立通道，模型不可见且不可持久化。
- plugin/extension/MCP server 加载属于代码信任，不能只靠 tool approval。
- approval 必须先写 `pending.json` 再发布；first response wins，timeout/持久化失败/重启恢复均 fail closed。
- session scope grant 仅在当前 Daemon/session 生效；job scope 以 job ID + canonical capability/target 精确持久化并跨重启恢复。
- resolution scope 必须属于 request 的 `allowedScopes`；非法 scope 不消费 pending approval。显式 deny 在任何 grant 之前判定。
- Shell risk classifier 将精确重定向到 `/dev/null` 视为常规输出丢弃，不触发 device mutation；写入任何其他 `/dev/*` 仍必须进入高风险审批。

## 常见修改点

capability taxonomy、policy precedence、risk rules、approval scope/TTL、shell argv/env、timeout/output cap、process shutdown、redaction。
