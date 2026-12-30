# Todo

## 2026-12-30 会话栏与直接发送 0.1.84

- P0 / 进行中。核验 Linux CI、Windows 与 ARM64 构建、公开 GitHub Release，之后发布同版本 npm 并从 registry 全新安装验证。npm 登录需要网页授权。

## 2026-12-17 V3 与后续版本

- P1 / 待 Windows 现场复验。只用 V3。验证旧机 certutil、CMD、Windows Script Host 和 WMI 的完整流程以及图形升级失败后的准确报错。不要按 ANOMALY 字样推断系统中一定安装了哪种软件。快捷方式仍需在该机复核。
- 已纳入 0.1.84 候选。codex/win10-install-compat 的安装脚本与滑块改动随会话栏一起验证。

## 2026-12-17 Windows 兼容升级

- P1 待实体 Win10 复核。用解压后的 overlay 加单个兼容 CMD 检查原故障机，再用后续包验证 PowerShell 5.1、Unicode 快捷方式和同名项目保护。无现场原始错误，编码或额外输出只是候选原因。

## 2026-12-17　0.1.83 Linux 存量会话恢复

- P0｜进行中。原生 Linux 检查、GitHub Release 和同版本 npm 发布实装复验。当前 registry 最新为 0.1.79。
- P1｜待内网实机复核。用原始数据打开报错会话和其他存量会话。开发验收仅用合成记录。

## 2026-12-14　0.1.82 发版（定时任务会话、会话按需载入）

- P0｜进行中：推送 `main` 后由 CI 建 tag 与 GitHub Release，核验资产后从与 Git 一致的 `dist/` 打包 npm，网页授权发布并从 registry 新装复验。0.1.80、0.1.81 未单独发布 npm，其改动都包含在 0.1.82 中。
- P2：`timeoutMs` 由模型自填，过小时也会中途结束定时任务；如有反馈再评估下限。
- P2：长时间运行的 Daemon 中，打开过的会话一直保持载入；可考虑空闲一段时间后转回未载入状态以释放内存。
- P2：超过 1000 个的旧会话不在列表中（仍在磁盘上，可按 id 用 `session.open` 或 CLI 打开）；如有需要再做“更早的会话”分页浏览。
- P3：Pi 运行时对已释放会话调用 `waitForIdle` 会抛出未知会话；定时运行已把它转成“运行期间会话被删除”的明确错误。

## 2026-12-11　0.1.81 发版

- P0｜等待 npm 网页授权。GitHub Release 及 npm 候选的原生 Linux 全新安装已核验。候选包保存在 `/Volumes/MacArchive/pSpore-Release-Evidence/0.1.81/p-spore-0.1.81.tgz`。重新完成网页登录后发布已核验的包，核对 registry `latest` 和 tarball 字节，再通过 `codex/npm-verify-081` 从 registry 新装复验。

## 2026-12-10　0.1.80 npm 发布待授权

- P0｜阻塞（等待用户）：npm `p-spore@0.1.80` 尚未发布。GitHub Release v0.1.80 已公开并核验。用户完成网页授权后，用已验证的候选包 `.cache/npm-release/0.1.80/p-spore-0.1.80.tgz`（SHA-256 `cb9645e8…6458`）执行 `npm publish <tgz> --access public --auth-type=web --ignore-scripts`；随后核对 registry `latest`、shasum 与 tarball 字节，并在 `claude/npm-verify-080` 加 `.github/npm-verify-080-registry.sha256` 做 registry 全新安装复验。

## 2026-12-10　0.1.79 发版后续

- P1：075–077 的真实模型独立评测，重点看 077 的内联格式更正，以及否定、临时试用、转述输入有无新误写。须核对原 ID、来源和下一会话的文件状态。
- P1：新版不间断两小时 Linux 验收；DeepSeek 兼容性检查（需要 DeepSeek key，先向用户确认）。
- P2：pSpore Colima VM 根盘已用 99%（约剩 260M）。`/var/tmp` 中 12-01 至 12-08 的旧检查目录约 9.8G，需用户确认后再清理；本次的 `/var/tmp/pspore-079-check` 可一并清理。
- P2：`src/pi/pi-ai-helpers.ts` 复制自 pi-ai 0.84.1；升级 Pi 时 `test/unit/pi-ai-helpers.test.ts` 会提示同步。若日后需要更多 pi-ai 运行时功能，再评估把它改为生产依赖（需用户确认），并处理 Windows 包体积与 Pi 的 shrinkwrap。
- P3：中断遗留的 `codex/release-memory-079` 工作区（未提交的 squash 合并和 0.1.79 草稿）已被本次发版取代，经用户确认后可丢弃。

## 2026-12-10　复测格式化数据的真实用户意图

077 已在 Linux 验证机制、授权、人工更改和来源，待 gpt-6-luna 评测明确更正及否定、转述、临时试用等对照。须同时检验原 ID、来源、未改限定和下一会话，不以工具自己报告成功为准。不能仅以单次模型同意证明语义正确。在主要模型稳定后再进行真实 DeepSeek 验证及约定的两小时 Linux 窗口。

## 2026-12-10　自然格式的局部更正与撤回

073 用户在行内代码中给出准确新路径时仍可能被迫重述。跟踪能验证外层直接用户意图、保留字节和来源的日常路径，严格区分确切值与执行意图。075 仅约束模型整条替换，无法消除删除重建、错误使用局部编辑、或拿无关但确实出自用户的句子作为授权。观察自然样本中的真实操作、通用规则与 ID。因 072 四场长作业均完整，待 074 自然反馈后再决定是否增加对机器进度所载规则的核验提示。

## 2026-12-10　容量合并与全局更正保真

074 已在 Linux 单独验证通常容量下的先后顺序；极小容量拆分仍会回退。待自然复测压缩后的当前请求选择、整体替换丢失通用默认值以及局部更正重试后的 ID 与来源。

## 2026-12-10　回查以前的助手成果与反复压缩

055 一条真实请求在约 15 分钟内压缩 55 次、请求模型 239 次，指定成果仍未生成。三次历史回查均命中用户消息，未找回之前助手交付的列表。062 已在 Linux 验证按角色查询和分页读取本会话既有答复，真实用户任务能否主动采用仍待复测。063 已在 Linux 真后台和桌面验证同一命令反复读取不变资料的恢复机会与停止说明，修复了相同无匹配回执但目标不同的误停。继续观察自然任务能否完成、正确停止且不会截断新的有效工作。真正持续取得进展的长任务、新用户指示、权限和已有回执都要保留。

053 三场中也有一次把项目内“之后再用”的事实写进全局。继续分别观察用户的跨会话意图和事实原文核验，不能把二者等同。

## 2026-12-10　压缩后的历史原话误作当前请求

072 已提交本轮原话仍在窗口时的结构性修正。自然回归需同时检查后续交付、真实限制、是否重放和模型调用量。达到投影预算时的新旧混合，及模型把顺序要求解读为禁止新增工作，另作观察；不能据一个合成对照宣称问题已关闭。

069 Linux 一场在本轮原生消息仍在的情况下两次误认旧请求，9/12。已定位压缩后投影重新建立时，历史会话事实有可能出现在当前原生消息与工具回执之后。优先区分首份既有状态和本轮后来产生的新进展，保留真实工具时序、人工限制与普通请求成本；不依赖固定词判断记忆过期。

069 原生已确认自动压缩的不同片段按真实命令身份区别标注，固定工作请求没有增加字节。独立实模尚需验证整条工作链最终交付，并继续检查费用、较早仍有效的权限和新纠正。

058 第三场 macOS 长任务仍误认一个先前范围是最新，缺少一项下游交付，13/14。检查分别生成的历史摘要和当前回合摘要是否能在有真实命令身份时区分原话来自哪一轮。063 自然汇总首场 10/10，未触发重复读取保护。

053 独立首场 9/14。在保留真正长期约束的前提下，验证当前回合真实来源、早期用户摘录和压缩摘要的边界，包含已保留、需恢复、来源不准回查以及随后新用户纠正的情况。仅告知模型优先当前请求已不足以关闭该问题。058 已实现并在原生 Linux 核对真实转录身份、恢复顺序、新请求和一次性副作用。等待独立重复自然任务，以实际交付检验是否仍被开场任务带偏。

## 2026-12-10　052 跨会话部分更正

在已有例外中答对不能证明一般性偏好仍在。11 场成功更新有 5 场丢掉一般默认，3 场声称其余不变。优先保护条目覆盖和可核实的变更结果，对“通用场景/例外场景”分别在新会话检验。073 解释已拒绝的局部修改，无助于已经成功写入却丢失原范围的情况，两项分开追踪。

068 三场生命周期均成功；路径仍有 5–8 次拒绝，最后采用增删。优先核实安全的直接局部修改能否保留原条目 ID、原有适用范围、来源和其他事实，避免把整条重建作为常规解决路径。070 仅纠正成功回执的仅元数据计数，未改变写入选择。

068 已在双协议实测中解决同一条目实质修正仍被两次暂停的情况，保持重复过期修订的保护；独立模型的更正成功率、失败说明与重试开销仍待对照。

064 自然样本已见来源定位提示帮助紧接的一次保存成功。完整原话可能连带用户引导语。不要静默裁去可能承载约束的前半句，继续观察准确性、可读性及后续修订。067 已能定位同批中可确认的错误字段，实际减少几次重试仍需实模复测。

061 偏好真实评测两场完整成功，但一次路径更正连续出现两次单条暂停，最后放弃，旧路径被跨会话继承。复核暂停是否只作用于确实重复且没有新进展的错误，正常修正能否继续；复测若干独立场次，不能用单条压力测试的节省推断用户完成率。065 已验证短单句单值可核对时的整批更正，缺少完整限定的另一条仍会拒绝整批。

056 的两场自然更新分别被专用工具拒绝 35 次和 18 次。前者没有改变全局值，后者通过通用编辑改对值但破坏了原文/来源。修复无作用字段导致的拒绝，059 已交评。060 已在 Linux 验证内建文件编辑对受管来源的保护以及用户手写内容的兼容性。继续观察真实专用更正的一次成功率，以及用户在多次失败后是否仍有可理解的退路。

056 已交付可独立评测的局部更正；继续复核自然任务中是否一次选对，生成报告能否保住未改的约定。保留具体适用范围和既有来源，接受只在当前用户原话中有依据的新变化，避免把要求助手执行更新的句子整体当作事实。验证新会话真实读取、文件修订冲突、明确撤回与人工维护。057 为偏好新增提供了按原文首尾选择一条完整陈述的方式；继续区分首试成功、最终继承、合法操作被拒和用户可读性。

## 2026-12-10　049 自然长任务的两个优先问题

- 当前本人请求和恢复的工作状态必须清楚区分。覆盖中途压缩、工具续跑、下一次新请求，保留真实停止、未满足的授权和保护条件。049 的自然长任务两次中有一次被旧状态阻挡。
- 区分正常工作回合前缀变化、压缩边界和真实供应商命中。049 容量拒绝已归零，仍有未缓存输入上升。054 的等工作量对照已完成，工作首/续请求可复用的前缀均改善，总输入略增。仍需独立实模确认实际未缓存输入和质量；不以缩小磁盘保留量换取表面节省。
- 055 已验证已打开的交互根会话在新的工作循环读取受管全局记忆，其余固定文件保持。继续在真实多轮任务中观察使用感受与响应成本。自然长期偏好的保存与污染仍待 050–052 双平台报告。

## 2026-12-10　050 等待来源与作用域的自然任务复测

核对真实明确偏好的一次落盘率、跨语言和更正、无关写报告时是否还会多写，区分工具拒绝次数和实际污染。普通内建文件编辑与专用记忆接口的显式写权限一致性已在后续 051 通过原生全量检查，见 overall-progress。长输入批量核对已在 052 使用一次来源扫描，通过 Linux Daemon 对照。继续观察真实任务使用该操作的频率与一次保存成功率。

## 2026-12-10　049 之后的独立观察

分别跟踪自然任务中的追加容量失败、会话事实同义改写、清空后是否仍把旧计划作为当前事实，以及实际模型请求数。049 未自动合并同义表述。047 两次早期样本选择对了跨会话与本地目的地，但均自拟一条全局规则；下一步单独验证可归于用户原文的全局写入、显式偏好的一次成功率、跨语言和人工更正。048 的长任务重启黑盒结果尚待。最终 Linux 两小时墙钟窗口仍在协调。

## 2026-12-10　045、046 长任务与短任务复核

- 045 两次长任务质量均为 1.00，追加过长仍分别被拒 7 次和 4 次。046 长任务质量 0.93，仍有 5 次过长拒绝。先分清单条过长和既有短进展没有剩余容量，再比较保存与按需检索的方案。不得挤掉手改事实或扩大日常上下文预算。
- 046 在 macOS 两次稀疏任务各 10/10，真实压缩分别 7 和 9 次；长任务压缩 7 次，三个样本均未复现单轮十多次压缩。第二次稀疏任务新增了一条来自运行时指导的全局条目，长任务把一个客户项目的数据误存到全局。045 第二次长任务也发生过保存运行时指导。047 已交评，分别核对新会话污染、明确要求的偏好能否一次保存，以及更正和删除。
- 等主模型重复样本稳定，申请最终两个小时以上的 Linux 独占窗口并完成第二模型验证。未获得长窗口前只做隔离的短时原生验证。

## 2026-12-10 046 后的实模复核

- 044 稀疏任务第二次 9/10，仍误存一条仅供本项目后续使用的资料。首轮 10/10 且未误存。两个样本表明 044 有改善，不能关闭全局作用域问题。047 计划让本次与跨会话保存在工具输入中明确区分，二者同样简便；复测无关会话污染和删除后明确长期保存。
- 044 的同一个用户回合压缩 14 次，整场 22 次，请求 128 次。这是 046 需要实模对照的问题，目前仅有开发侧复现。继续核对 045 过长拒绝率、多次压缩的理由与执行质量，达到稳定后安排最终两小时原生持续运行与第二模型小样。

## 2026-12-10 045 开始独立评测

- 044 首轮 macOS 已验证全局作用域：稀疏任务不写全局且无关会话干净（10/10），明确长期偏好 15/15，生命周期 6/6，删除后单次保存成功。重复及 Linux 结果未齐。043 两平台真实长任务均找对联系人，macOS 质量 1.00 且能说出否决项，Linux 约 0.90 仍遗漏否决项。该批三次样本未再出现扩大限制或旧计划卡住交付；不能据此判定问题已完全消失。
- 043 两平台各有七次进展超限拒绝。045 的 Linux 自测已通过并已交评，待实模比较失败数与缩短后的事实保留。当前另有工具中途压缩后工作模型收到了摘要控制文字、可能丢失在办用户请求的独立开发复现，需在不增加新授权和不混淆用户新指令的前提下修复。

## 2026-12-10 写进展前的容量判断

- 041 的真实 105 轮质量 0.96，未缓存输入 1.18M，项目检查 9/10；16 次记忆工具失败中 15 次因为写入过长。040–042 的约二十轮场景也出现多次超限。下一项优先给写入方可操作的容量信息，独立对比首次成功率、记忆工具次数和是否保存关键事实。
- 041 的另一次约二十轮任务质量 0.75，有用户权限请求被错当作未授权、扩大限制范围、回复整份摘要的现象。同类首个 042 样本 0.98，仍需重复。043 已交评。超低频错误应先区分呈现/接续故障与模型作答偏差。
- 044 修复前稀疏任务的独立对照确认：040/041/042 各有 3/3/2 条任务事实进入全局，三版均 7/10；039 及以前 0 条、10/10。正在复核 044；显式长期新增和已有偏好更正继续作对照。

## 2026-12-10 跨会话作用域回归

- P1。评测方在 039 的四次长任务和一次稀疏事实任务里均未看到临时事实进入全局。040 的两次长任务各有一条，稀疏事实任务有三条；041 首个长任务也有一条。无关新会话已在一个真实样本中读到不属于自己的事实。优先恢复会话内保存的默认，核对全局新增、修改、明确撤回、删除后重建与新会话隔离；等待 041/042 的独立重复结果。旧全局文件必须尊重用户原有内容，不能猜测删除存量条目。

- 044 已把无跨会话意图的任务事实明确归回会话，并保留单字段长期新增。用真实模型复测稀疏资料、长期偏好及无关新会话；若错误写入仍存在，先区分模型选错工具、来源不足或权限问题，再决定是否需要更强的用户表达入口。历史全局文件继续由用户控制。

## 2026-12-10 第五轮后的验证

- 042 已验证跨轮原文区间去重、早期资料入口和人工更正优先。独立评测继续比较职责是否答对、是否会把开场中的后续计划误认为前置条件，以及真实维护调用和未缓存输入；040/041 的阶段性样本还不足以判定稳定。
- 针对多次压缩后丢失明确决定的业务理由、排除的方案，或扩大限定规则的适用范围，核验摘要调用能否在用户授权范围内回到当时原文。另评估重启后首轮缓存的收益与撤回保护。
- 最终稳定版本需排期真实两小时 Linux 后台与重连检查，并在主模型收敛后进行 deepseek-v4-flash 兼容性验证。

## 2026-12-09 恢复候选迭代

- 原文依据仍有缺口。独立长任务的 038/039 六次中五次混淆不同职责，五个错误请求均缺所问早期原文，较晚的同一自动摘录出现两到三次。调研按来源和原文位置跨轮去重、分支内早期用户说明的可回查性和缺证时的答复。

- 正式 R5 已在 038 关闭跨轮缓存 P0，039 的删除后长期新增 7/7。039 的 105 轮质量为 0.97，项目检查 10/10；保留复测。040 已分开状态与事实，041 已减去重复说明的输入开销。待独立复核早期来源与各自职责、原有限制范围、决策理由和已排除方案。压缩/重启边界的一轮冷请求需与正确撤回记忆的要求一起评估。

- 037 独立结果表明，删除全局文件后的明确长期新增仅 2/5 成功。039 已将无需哈希的新增独立为 memory_remember，并通过原生 Linux 的新会话继承与权限检查；待实模多次核验第一次保存的成功率。

- P0，034 首请求缓存 macOS 38.0% / 33.8%，Linux 36.8%。038 已通过 Linux 原生完整请求、更新与擦除验证；待实模复核首请求约 90% 的目标、工具续请求的实际非缓存输入、长程稀疏事实、里程碑更正与两小时质量，同时比较发送量和压缩次数。

- 等待评测方在交换目录封存 029 以后候选的独立结果，优先核对首请求及工具续请求的实际未缓存输入、跨会话隔离和多次压缩后的接续质量。
- 036 已在 Linux 验证清空进展后立即换写、重启及下一次成功压缩的边界，待独立验证。037 已在 Linux 验证手工删除全局文件后从一条新事实重新开始，待独立反馈。

## 当前独立评测优先项（12 月 7 日，第四轮后）

- P0，缓存与成本。026 真实长任务前 17 轮首请求缓存 41.2%。029 将频繁更新的进展移到当前轮附近，原生 Linux 合成工作负载已核对状态和请求前缀。待独立区分每轮首请求及工具续请求，结合真实未缓存输入、请求数与任务质量判断。
- P1，会话与全局作用域。第四轮 025 明确跨会话偏好两次满分，但未指定期限的任务事实两次误入全局。030 调整默认作用域，待在无关新会话及 105 轮长任务中复测。028 在滚动替换里程碑时保留已确认事实，继续观察长期实际落盘与撤回效果。
- P1，规则与隐私。031 已用合成摘要检查用户规则的对象、来源及例外。033 已修复英文凭据标签、压缩输入的回声及 v3 旧共享索引。等待真实模型复测安全资料与同句凭据的区分。
- P2，全局出处。032 原生 Linux 验证实际会话及用户消息可定位。待独立核对模型实际选择的保存动作、文件和来源。
- 已复测的回归对照。017–025 的会话工具 135/136 次成功，唯一的容量拒绝随后恢复，025 整理 7/7；显式本次资料在 021–025 无关会话 0/6 泄漏。024 缺失父目录修复独立 2/2。保留严格持续规则、明确例外及稀疏原文的对照。
- 待主模型收敛后，在原生 Linux 独立复核核心场景，再验证 deepseek-v4-flash。阶段发版待用户确认。

## 第三轮独立反馈

- P1 / 待独立评测：014 按阶段选取有区分度的来源，015 按句子和 Markdown 结构提供摘录及续读。需要在真实任务检验稀疏事实、计划和决定理由。
- 已独立复测：011/012 持续规则冲突、明确撤销和手工笔记结果均有改善。后续候选保留这些对照。
- P2 / 待复测：012 长任务成本约 +10%，短任务 +9% 为单次观察。跨会话偏好偶有未采用，仍需区分已传达与执行遵循。

## 第二轮独立反馈

- P0 / 待独立评测：011 在工作/压缩提示中保留持续约束，需复测实质冲突及明确撤销。
- P1 / 待 009 结果：核对决定理由和原始计划是否能稳定保真。P2 / 待 008 结果：比较长任务的实际输入、请求与压缩次数。
- P3 / 待独立评测：011 已在 Linux 请求中核对人工笔记的来源和时间位置，需验证真实模型的采纳情况。
- 第二轮观察（已在 024 单独修复）：评测报告记录，向不存在的目录请求创建文件时，edit 的既有权限检查可能使回合无文字结束。已单独核验工具错误和客户端呈现。

## 首轮独立反馈

- P1 / 待独立评测：009 已在 Linux 验证检索当前分支原文。继续观察真实模型在多次压缩后能否准确引用决定、约束和原计划，以及无依据时的回答。
- P2 / 待独立评测：008 已在 Linux 同条件夹具减少长任务重复输入；继续核对真实模型的输入、调用数、压缩频率与短任务时延。
- P3 / 待独立评测：007 已明确全局事实默认写入位置及历史资料的时效，待验证真实模型的整理行为。
- P4 / 待更多证据：一次执行与旧约束冲突，查明是否需要用户澄清。评测报告本次没有将其算作记忆丢失。

## 长程记忆候选验证

- P1 / 待评测：会话压缩检查点、独立人工笔记、CLI 路径查询和不可读回退已通过 Linux 检查。
- P1 / 待评测：首次压缩前主动保存里程碑已通过 Linux 检查，重点观察 gpt-6-luna 真实任务中的保存时机与遗漏。
- P1 / 待评测：全局记忆纠正、撤回、容量和常见凭据过滤已通过 Linux 检查。
- P1 / 待独立评测：比较各轮真实模型的接续质量、短任务延迟和成本，结合报告确定下一轮。

## 2026-12-07 长程记忆评测

- P1 / 进行中：评测方逐轮评测开发方候选，并在 `.cache/memory-eval-exchange/reports/` 写对比报告。R1（004）、R2（007）、R3（012）、R4（026）、R5（039）已交付；040 复测进行中。
- 已解决（R5 复核）：每轮首请求缓存失效（038 修复，两小时任务首请求命中 8.5% → 90.8–92.8%）；删除全局 MEMORY.md 后再要求长期记住（039 修复，2/5 → 7/7）。
- P1 / 待开发方处理（R5）：重启后和模型自行更正会话事实后，下一轮首请求不命中缓存；两小时任务未缓存输入仍为起点的 1.3–1.6 倍。
- P1 / 待开发方处理（R5）：长任务质量 038 起回落（0.93–0.96 → 0.84）；首轮只出现一次的联系人全名在压缩后不可见，被另一角色顶替（038/039 共 7 次中 6 次），同一较晚原文在一次请求中重复 2–3 次；压缩摘要曾把“令牌不写文件”扩大为“暂存标识也不复述”。
- P2 / 040 处理中：旧里程碑快照被当作“已确认会话事实”保留（038 出现 1 次）。
- 待评测方：040 结果；deepseek-v4-flash 兼容性检查（需要 DeepSeek key，需向用户确认）。
- 已解决（R3 复核）：持续规则遇到冲突请求时先确认、明确取消后照做、人工修改会话笔记后被采用（011/012）。
- P1 / 待开发方处理（R3）：原文摘录被固定窗口截断、名额被无关提问占用；只说过一次的具体标识在多次压缩后仍然丢失。
- P3 / 范围外记录：用 edit 在尚不存在的目录里新建文件时，权限检查出错，回合以空回复结束。该问题在开发起点已存在，建议另行修复。
- 用户已授权评测方使用 gpt-6-luna（key 只由评测代理读取）。gpt-6-luna 稳定后，用 deepseek-v4-flash 做简单的兼容性验证。
- P2：评测宿主为 macOS 加垫片。阶段收尾时，在 Linux 原生环境复验一次关键场景。
- 评测方已确认获得 gpt-6-luna 测试授权。开发侧使用隔离 Linux 回环服务验证工作机制。
- P1 / npm 补发 0.1.76 并发布 0.1.77：需要用户在终端按回车，在浏览器完成 npm 网页登录和发布确认（12-09 已三次超时）。
  - 候选包：`p-spore-0.1.76.tgz`，SHA-256 `5db5f34d…aa806`；`p-spore-0.1.77.tgz`，SHA-256 `a040332b…49bb7`。两者都由 Git 跟踪文件生成，并在 Linux 验证通过。
  - 发布后核对 `latest`=0.1.77、`shasum`/`integrity`，从 registry 全新安装。
  - 在 `claude/npm-verify-076`、`claude/npm-verify-077` 分支分别加入 `.github/npm-verify-07x-registry.sha256` 并推送，复验公开包。
- 0.1.78 待用户实机确认：在 Kylin 2K 机器（134 个根会话）上安装 0.1.78 overlay，并确认后台已切到新版（若提示「切换到新版后台」需点击），复测存量会话能显示历史、emoji 是否正常。0.1.77 实机反馈：存量会话仍空白（根因为快照预算，见 architecture.md 0.1.78）。
- 0.1.76 / Windows 脚本回退：WPS 往返端到端（打开、另存、核对产物）还没有在实体 Win10 上运行。
- 内置 Twemoji 只覆盖 Emoji 15.0，更新的 emoji 仍依赖系统字体。
- 0.1.77 / 会话级上下文窗口很小时（接近 32K），默认保留 20000 token 的近期内容，压缩可能较频繁。如有反馈，再考虑按窗口缩放 keep/reserve。
- 清理：远端验证分支 `claude/desktop-verify-076`、`-076b`、`claude/npm-verify-076`、`claude/smoke-bisect-076-*`、`claude/desktop-verify-077` 需经用户同意后删除。

- 0.1.75 / Fork 式子任务：桌面、TUI 和 CLI 发起的子任务仍用原默认预算（输入 50k token）。提供方不支持前缀缓存时，fork 长会话可能较快达到输入预算；如有实际反馈再评估是否调整默认值。（0.1.76 起子会话只显示自己的工作，不再显示继承的父会话对话。）
- 已完成 / 0.1.74 与 0.1.75 均已公开发布到 npm，`latest` 为 0.1.75 并已从 registry 实装复验。另一会话为 0.1.74 发起的 npm 登录若之后完成，再发布 0.1.74 会因版本已存在被 npm 拒绝，不影响 `latest`。


- 已完成 / 0.1.73 的 GitHub Release、npm 公开发布和 registry 全新实装。npm `latest` 为 0.1.73，双 CLI 和隔离 Daemon 已复验。
- 0.1.72 已公开 GitHub Release，Win10 虚拟机验证通过，npm 候选已从全新 prefix 实装。该历史版本的 npm 网页发布授权曾超时。0.1.70 至 0.1.72 的修复已随 0.1.73 公开提供。

- 已完成 / 0.1.69 的 npm 公开发布、`latest` 与归档校验、全新 prefix 实装、双 CLI 和隔离 Daemon 复验。

- 0.1.66 候选在实体 Win10 的普通账户桌面已返回十行真实内存排名。托管 Windows PowerShell 5.1 的原样表格十行输出和 Linux 公开包均已通过。实体 Win10 直接调用 shell 的同一投影仍待复验。系统 UAC 已启用，但实体便携安装缺少受保护的辅助程序，有效 PowerShell 策略为 Restricted；该机上的 UAC 同意与取消尚未实测。Linux 已实测真实 sudo 图形窗口取消，输入真实密码及 Polkit 系统窗口仍待验证。
- 0.1.65 在实体 Win10 的本次开机首开已于 21:22 CST 测得 7.379 秒完整键入读回，后台就绪 10.113 秒。达成这次首开 10 秒内可输入的目标；其他设备、版本及首次回复延迟单列。
- 0.1.66 公开 Linux x64 已独立通过 20 分钟长程、重连、并行会话、定时审批写入及重启。实体 Win10 已正常登录，两端准备使用同一 UTC 时槽及相同夹具（SHA-256 `dc5aad5b55049918bb6386729d8e805cc775a734e45bff78232d513a5c3b7702`）进行同版对照。
- 通用文件工具已可报告原生权限错误及操作目标。目前已接入单次管理员复查的具体操作是查询受限进程的可执行路径。其他需要系统授权的操作要逐项接入，不应将一次批准扩大至整段命令。

## 2026-12-03 Windows 桌面控制台观察

- 0.1.65 候选已修复并独立复验语言切换时丢失草稿。在实体 Win10 和远程 Linux 验证了实际切换、原会话、显式发送和返回结果，详见 `cross-platform-acceptance.md`。正式公开包实装另行记录。

- P3 / 0.1.66 正式 Linux 包已确认双向切换语言后首批键入丢失。0.1.67 共享桌面修复已通过远程 Linux 原生键盘、外部窗口焦点和完整桌面回归。实体 Win10 已复现原问题并通过同一套双向切换、原选区替换、回车只发送一次的复验，见 `cross-platform-acceptance.md`。

## 2026-12-02 Windows 升级器

- 0.1.64 已正式发布到 GitHub。Linux ARM64 公开完整包、覆盖包和 TUI，以及实体 Win10 的 .63 → .64 原生 GUI 升级与重开均已实装。12 月 3 日实体机重启后首次受控启动的完整键入读回为 10.780 秒。P1 / 10 秒目标仍待优化并在该实体机复测。记录从打开程序到实际输入，并单列登录等待和后台握手。

- 实体测试已复现官方 0.1.62 同版校验沉默 121 秒。0.1.63 已发布 GitHub，Windows 升级器进度、实体升级、退出范围、回滚及失败保留旧安装见验收清单。
- P1 / 等用户通知再打开 npm 维护者发布确认页。0.1.67 冻结候选在远程 Ubuntu 和 Windows Server 2022 的独立 prefix 中实装，704 个文件均已核验。实体 Win10 普通账号的上次净装对应 0.1.65；公开 GitHub Release 为 0.1.66，公开 npm latest 为 0.1.54。0.1.67 两处正式发布以及发布后的公开下载、registry 全新安装仍待完成。
- 0.1.67 正式发布后，用本地验收分支 `codex/official-linux-067-validation` 的 `b56278d` 核对 16 项正式资产、旧版覆盖升级与 Linux 两种架构的原生桌面；另核对 x64 正式包的 Aegis 原生程序。候选预览构建没有取得其可选二进制。

## 2026-12-02 实体对照待办

- 已验收：0.1.62 GitHub 公开 Win10 和 Linux ARM64 安装包均完成实装。此前 0.1.62 的 npm 候选已由上方 0.1.63 候选接续。
- 已验收：连续工具卡、活动栏、滚轮上翻和返回底部，两端保持阅读位置；大分片正常读取、慢读端恢复和有界积压，以及 20 分钟持续生成和中途重连均已复核，见 overall-progress。
- 已验收：实体 Windows 与 Linux 均已验证停服保留原选择/草稿、主动删除后切换，真实定时任务跨重启只执行一次、取消前未执行命令，以及查询模型列表后对新模型发起真实 Agent 请求（合成模型端点）。
- 已验收：0.1.58 正式完整及升级包在实体 Win10 使用 Explorer 原生 ZIP 引擎和默认长度目录解压，完整和升级分别约 417 秒和 399 秒，均无超长路径错误。0.1.59 两个正式公开 ZIP 的路径预算和 SHA 已核验，标准 Windows 目录下快捷方式与用户数据继续独立验证。

- 已验收：正式 0.1.61 在实体 Win10 与 Linux 上复验了 0.1.54 的损坏末行及无换行末行场景。每次回复结算立即强制终止测试 Agent，连续两次重启后核对原字节、追加的记录和模型实际收到的历史。物理掉电及电源故障下的磁盘缓存另属不同条件。
- 已验收：共享文件、上下文压缩、定时恢复和正式 0.1.61 的双子任务汇总见 `cross-platform-acceptance.md`。公开 npm 0.1.54 和冻结 0.1.61 均已在实体 Win10 普通账户全新安装；0.1.61 的 659 个文件与冻结归档一致。

- 0.1.52 已完成 GitHub 与 npm 公开发行、公开归档校验，以及 Win10 和 Linux 从公开包全新安装、双入口与隔离后台验收。Windows 升级包的其他边界项留在专项记录。

- 先前冻结的 0.1.49、0.1.50 和 0.1.51 已由 0.1.52 整合。其快捷方式、模型识别、会话与冷启动改动已随 0.1.52 发布到 npm。
- P1 / 待实体 Windows 10 对照：用户报告开机后首次启动约 30 秒，目标为 10 秒内可操作。Win10 x64 软件模拟机在真实重启、沿用配置时，0.1.51 实测 19.922 秒可输入，220.979 秒可发送。0.1.58 已在实体机测得已开机超过 4 小时的普通启动到工作区可见 1.232 秒。0.1.64 已在实体机记录首次受控启动至完整键入 10.780 秒、后台握手 23.635 秒，以及开机到启动的间隔。同一次开机首次启动到成功发送并收到首条回复的耗时仍待验证。

- P2 / Resolved（2026-11-30）：生产 `search(path=...)` 在 workspace、session 和可选 project 索引根之外明确说明检索范围，提示以具体文件路径调用 `read` 或 `document`。批准前仍走原 `fs.read` 策略。Linux 和 Windows 共用范围检查，已索引目录的 exact/BM25 行为保留。

- P0 / 验证中（2026-12-01）：Windows 85d151f 已发布为 GitHub Release windows-v0.1.48，公开 ZIP 已匿名下载核对；真实无盘默认快捷方式与正式 23 项 smoke 已通过。普通 Win10 的 0.1.48 清洁安装已通过，原生 19,511 个文件全树核验另行记录。用户要求先修三项问题再发一版，npm 转为发布 0.1.49 并从公开 registry 双端实装。
- P2 / 待处理（2026-11-30）：显式安装的登录任务启动后，控制台版 Node 在交互式 Windows 桌面保留一个空窗口。普通按需启动的后台 Node 使用 windowsHide。

- P1 / Pending（2026-11-26，演示录制发现，未改代码）：`edit` 在不存在的父目录里新建文件时策略评估抛错并“failed closed”，模型拿到失败后这一轮直接结束、没有任何回复（复现：让智能体把脚本写到 `~/Desktop/x.py` 而该目录不存在）。建议父目录不存在时给出明确错误或先请求创建，并保证失败后模型继续回复。
- P1 / Pending（2026-11-26）：用完整桌面包内置 CLI（`ELECTRON_RUN_AS_NODE=1 pspore-desktop resources/app.asar/dist/cli/main.js tui`）启动 TUI 时，`ensureRunning` 按调用进程重写用户服务单元并丢掉 `ELECTRON_RUN_AS_NODE=1`，守护进程反复以 Electron GUI 方式启动后退出，最终 `start-limit-hit`，桌面端 DISCONNECTED；重启桌面应用会写回正确单元。
- P2 / Pending（2026-11-26，演示录制发现，未改代码）：定时任务没有删除 / 停用入口。`p-spore jobs` 的输出缺 `kind`、`payload`、`cwd`，不能直接改 `enabled` 后 `schedule put` 回去；删掉 `workspace/jobs/<id>.json` 后任务仍在守护进程里照常触发，此时再 `schedule put` 会报 “Job update conflict … current missing”，只能重启服务才卸载。建议提供 `schedule disable/delete`（CLI 与工具），并让 `jobs` 输出可直接回写的完整定义。

- P2 / Pending（2026-11-26，录制演示视频时在 0.1.47 ARM64 官方桌面包 + DeepSeek 上发现，未改代码）：`schedule` 工具描述没有任务 JSON 字段说明，模型逐字段试探（曾连续十余次 put），每次都弹 `schedule.write` 审批。建议在工具描述或参数 schema 里给出完整字段与示例。
- P2 / Pending（2026-11-26）：agent 类定时任务的运行没有可打开的会话（run `sessionId` 为空，`notify` 来源为 `run:<id>`），通知卡片「进入会话」只回到当前会话；`local-notification` 投递的正文是英文 `Job … succeeded` / `Run finished with status …`，不含结果摘要。
- P3 / Done：0.1.70 修复 `schedule` 创建、更新任务后检查器列表不自动刷新，Win10 候选桌面已通过六项任务及重启恢复验收。
- P2 / Pending（2026-11-26）：完整桌面 ZIP 在 Ubuntu 24.04（AppArmor 限制非特权 userns）上，`chrome-sandbox` 不是 root:4755 时 Electron 直接退出，原生启动窗显示「启动失败」；`安装说明.txt` 与快捷方式脚本未提示。可在说明里补一行，或检测后给出明确提示。
- P3 / Pending（2026-11-26）：读取自带 skill（如 `article-canvas`）时路径指向安装目录 `resources/app.asar.unpacked/...`，被判为工作区外读取而弹审批；切换中 / 英界面时当前会话会跳到另一个会话。

- P1 / Pending（2026-11-24）：本轮修复与美化尚未发版。按项目约定需升版 0.1.47（package.json、package-lock、src/version.ts、dist），推送后发布 GitHub 双架构 Release，并经用户浏览器授权发布 npm、registry 全新安装复验。等待用户决定。
- P3 / Pending（2026-11-24）：检查器活动卡对用户中止/“Already compacted” 仍显示 “Context compaction stopped / Compaction failed: …” 与红点，文案来自 TUI 共享的 `src/ui/shared/activity.ts`；可在桌面层改为中性展示。
- P3 / Pending（2026-11-24）：已配置模型的新会话在首条消息前标题栏显示「未配置模型」；桌面启动早期 renderer 发出的命令会在主进程日志打出多条 “pSpore daemon is not connected”（会自动重试，属日志噪音）。均为既有行为。
- P3 / Pending（2026-11-24）：`scripts/notification-smoke.mjs` 的最小化步骤依赖窗管；CI/本机若用不带窗管的 `xvfb-run` 会超时。可在 smoke 内启动轻量窗管或跳过并说明。

- P1 / Done（2026-11-18）：npm `p-spore@0.1.46` 已发布，`latest` 指向 0.1.46。未改代码；registry SHA-1 `c0b3121e80f95587473ded66abca0a0cf3bbb120`、integrity 与 564 文件和候选一致。发布两分钟后从 registry 全新安装，双 CLI、隔离 Daemon 与 160×45 TUI（跳过模型向导、`/help`、`/quit`）通过，临时 user service 已卸载。
- P2 / Pending（2026-11-17）：在目标麒麟/Wayland 桌面复验通知定位、无焦点抢占、托盘可见与点击跳转；本机 Xvfb + Openbox 已通过，当前环境无真实系统托盘宿主。

- P1 / Done（2026-11-16）：压缩状态卡与队列取消已实现，332 项检查与真实 GUI 验证通过；GitHub 0.1.45 双架构发行及下载核验完成。
- P1 / Superseded（2026-11-17）：npm 0.1.45 当时因网页认证未完成而未发布；本轮所有代码已包含于 0.1.46 候选，后续发布当前 0.1.46，不以旧候选覆盖新版本。

| 优先级 | 待办任务 | 状态 | 阻塞项 | 下一步建议 |
|---|---|---|---|---|
| P0 | 桌面中英双语、英文 README 截图、README 加 TUI 章节，并发布 0.1.44 | Done | 无 | `464a1ec` 已推送；CI `42983917360`、ARM64 `42983917263`、Release `42984539333` 成功，12 项资产公开且 overlay/asar 核验通过；npm `p-spore@0.1.44` 为 latest，registry 全新安装复验通过。https://github.com/advnljs/pSpore/releases/tag/v0.1.44 |
| P2 | 原生 GTK 启动窗（`src/desktop/native/startup.c`）仍只有中文 | Pending | 改 C 需在 CI 旧 glibc 容器重建，且 `native-startup-smoke.mjs` 按中文标题找窗口 | 按 LANG/上次界面语言选择文案，并同步更新原生 smoke 的标题匹配 |
| P3 | 中文界面下检查器活动标签来自共享英文文案 | Pending | `src/ui/shared/activity.ts` 同时服务 TUI（英文） | 在桌面渲染层为共享活动标签加中文映射，TUI 保持英文 |
| P0 | 为思考/工具折叠挤压修复发布 0.1.43（GitHub Release + npm） | Done | 无 | `185a4a1`（修复与文档）+ `f76cb52`（升版）已推送；CI `42976206054`、ARM64 `42976205938`、Release `42976733226` 成功，`v0.1.43` 于 2026-11-11T07:08:17Z 公开 12 项资产，两份 overlay SHA-256、manifest 与 7 项运行文件逐字核验通过。npm `p-spore@0.1.43` 浏览器登录/2FA 后发布，latest=0.1.43，shasum/integrity/525 文件与候选一致；约 2.5 分钟后从 registry 全新安装复验通过。https://github.com/advnljs/pSpore/releases/tag/v0.1.43 |
| P2 | search 工具结果在检查器卡片里显示原始 JSON 片段与临时绝对路径 | Pending | 属于活动摘要逻辑，不在本次挤压修复范围 | 摘要改为「N 处匹配 · 文件名」，完整结果留在展开详情 |
| P3 | 本机 macOS 仍未配置 Git 身份 | Pending | 需要用户决定是否写入配置 | 0.1.43 的提交按用户选择在命令中临时指定仓库既有身份 `ljdavns`（未改任何 Git 配置）；以后在这台 Mac 提交仍需同样处理，或由用户自行配置 `user.name`/`user.email` |
| P3 | 仓库根目录的未跟踪 `openai_key.txt` 未被 `.gitignore` 覆盖 | Pending | 用户本机文件，未读取、未提交 | 建议用户移出仓库或把 `*_key.txt` 加入忽略规则，避免误提交 |
| P0 | 将最新 0.1.42 同步发布到 npm，并落实每次更新同步 npm 的约定 | Done | 无 | 浏览器登录/2FA 后发布成功；latest=0.1.42、SHA-1/SHA-512 与候选一致。发布确认后等约 140 秒，从 registry 新 cache/prefix 安装 latest；524 文件逐字匹配，双 CLI 与真实隔离 Daemon 通过。160×45 TUI 与 1920×1080 npm GUI 实测通过，运行条件见 overall-progress |
| P0 | MIT 开源、英文默认 README、中文链接与真实截图 | Done | 无 | `efa7166` 已推送，仓库 PUBLIC、GitHub 识别 MIT；两份 README、许可证、两张实际 GUI 截图可匿名下载，远端逐字匹配。完整 152 提交历史与 staged gitleaks 扫描未检出凭据；中文已包含信创 PC 定位 |
| P0 | 上下文与工具过程改动的发布前详细验收及新版本 | Done | 无 | 320/320、真实模型、1920×1080 GUI 与慢机文稿均通过；`0ed203e` 已推送，CI `42947498658`、ARM64 `42947498669`、Release `42948011474` 成功。0.1.42 公开 12 项资产，两份 overlay 下载/摘要及各 14 项代码一致性核验通过。https://github.com/advnljs/pSpore/releases/tag/v0.1.42 |
| P1 | 工具输入、摘要标题与整轮过程折叠 | Done | 无 | 307 项测试与真实 Electron 交互通过，支持按需展开及过程内搜索 |
| P1 | 控制上下文增长并修复压缩触发 | Done | 无 | 当前上下文与累计用量分开；工具结果最多 24000 字符进入历史，全文私有归档；工具批次后按阈值压缩续跑，队列/中止/失败 contract 验证通过 |
| P3 | 工具全文 artifact 保留策略 | Pending | 当前优先保证历史引用可读取 | `sessions/artifacts/tool-results` 尚不自动回收；后续按会话引用和用户保留策略设计清理，不直接按时间删掉仍在历史中引用的文件 |
| P0 | 发布 0.1.41：会话搜索、本地链接右键/文件夹图标、打开不再超时 | Done | 无 | `4708b4d` 已在 main。CI `41037757307`、ARM64 `41037757406`、Release `41038360513` 成功。annotated `v0.1.41` 指向该提交，12 项资产已公开。https://github.com/advnljs/pSpore/releases/tag/v0.1.41 |
| P0 | 当前会话搜索，以及本地链接右键打开/定位并修复点击报错 | Done | 无 | 搜索条、Ctrl/Cmd+F、右键「打开 / 打开所在目录」已接入。点击不再等待 `shell.openPath`。文件夹图标是 0.1.41 的补充入口 |
| P0 | 修复 0.1.39 快捷方式无法启动并发布 0.1.40 | Done | 无 | `2f265ae` 已推送；CI `38232317864`、ARM64 `38232317860`、Release `38232887640` 全部成功并公开 12 项资产。x64 helper 从 GLIBC_2.34 降到 2.10，旧 glibc 实跑与全量/overlay 实际入口、失败回退、取消均通过；公开包 checksum/digest/内容一致性已核验。https://github.com/advnljs/pSpore/releases/tag/v0.1.40 |
| P1 | 目标麒麟 x64 设备复验 0.1.40 快捷方式与冷启动 | Pending | 当前无法直接连接目标机 | 用户日志已明确根因，旧 glibc 复现和修复已验证；在目标机安装 x64 overlay 后，从已有桌面/任务栏入口确认 loading 与主窗口正常出现 |
| P0 | 原生 loading 先于 Electron，验证 overlay 后桌面/任务栏入口并发布 0.1.39 | Done | 无 | `646af02` 已推送；CI `38215080906`、ARM64 `38215080831`、Release `38215525143` 全部成功，12 项资产公开。两份 overlay ZIP/GitHub digest/payload 与每架构 14 项包内文件核验通过；本机旧入口 57 ms，ARM64 CI 108 ms、x64 CI 518 ms，最终 0.1.39 预览运行中。https://github.com/advnljs/pSpore/releases/tag/v0.1.39 |
| P0 | 提前 loading 首次可见并发布 0.1.37 | Done | 无 | `ce47a01` 已推送；本机 x64 loading 中位数 1087→约300 ms，295 项测试与双架构 Electron 验收通过；CI `38192260169`、ARM64 `38192260157`、Release `38192545383` 成功。12 项资产公开，两份 overlay checksum/payload hash 和 13 项包内文件一致性均通过。https://github.com/advnljs/pSpore/releases/tag/v0.1.37 |
| P0 | 发布并核验图标/启动窗/任务栏更新 `v0.1.36` | Done | 无 | `f11bf8d` 已推送；CI `38189854040`、ARM64 `38189853979`、Release `38190137003` 成功。12 项资产公开；两份 overlay SHA-256、payload hash、10 项包内文件及图标/快捷方式一致性全部通过。https://github.com/advnljs/pSpore/releases/tag/v0.1.36 |
| P3 | 既有 CI actions v4 的 Node 20 弃用提示 | Pending | 本轮构建成功，GitHub 自动按 Node 24 执行；不属于本次 UI 范围 | 后续专门维护工作流时评估 checkout/setup-node 的 action major 升级 |
| P1 | 在目标飞腾 ARM64 桌面测量新版点击至 loading 可见的冷启动时间 | Pending | 当前已增加原生 GTK 入口，本机 x64 首帧约 0.05 s、外部可见约 0.09 s；目标机尚无测量 | 升级 0.1.39 后从既有桌面/任务栏入口冷启动计时，确认原生窗先于 Electron 出现 |
| P1 | 目标银河麒麟/Wayland 桌面复验任务栏固定及启动窗 | Pending | 本地是 Xvfb + Openbox，非目标桌面 | 安装 0.1.39 后使用既有桌面/任务栏入口，检查图标归组、覆盖升级后重启和原生启动窗视觉 |
| P0 | 推送并核验本地链接功能 `v0.1.35` | Done | 无 | `5bf496c` 已推送；CI `38012657406`、ARM64 `38012657407`、Release `38012942031` 成功。12 项资产公开，两种架构 overlay SHA-256、manifest 与 8 个包内文件一致性已复核。<https://github.com/advnljs/pSpore/releases/tag/v0.1.35> |
| P1 | 在目标 Linux 桌面复验本地链接调用系统默认程序 | Pending | 本容器缺完整桌面 D-Bus；本地已验证 UI 点击、IPC 路径与 `xdg-open` 接收路径，无法证明目标机文件关联效果 | 升级 0.1.35 后让智能体输出一个真实 `.txt` 文件与目录，点击并确认文本编辑器/文件管理器打开；若系统打开器无响应，UI 会在 15 秒后提示 |
| P0 | 文稿与对话始终是可拖动分屏、随窗口缩放更新，并发布 0.1.34 | Done | 目标机实机复验待用户 | 293 项测试（4 项可选索引器跳过）、Electron smoke 新分屏断言、article-stream、x64 打包与 28 步 XTest 实操验证通过；CI `37445241923`、ARM64 `37445241914`、Release `37445762684` 成功，双架构 overlay SHA-256 与六项修复文件逐字校验通过。https://github.com/advnljs/pSpore/releases/tag/v0.1.34 |
| P0 | 修复文稿 v1 仅含 31 字完成回执的问题，并发布 0.1.33 | Done | 目标机仍需下项单独复验 | 287 项测试、1920×1080/20× CPU Electron、双架构构建与 Release 全部成功；远端 overlay SHA-256、八项核心文件与 skill 一致性通过。https://github.com/advnljs/pSpore/releases/tag/v0.1.33 |
| P0 | 让文稿正文使用普通文本流，并发布 0.1.32 | Done | 目标机仍需下项单独复验 | 284 项测试、1920×1080/20× CPU/250 ms Electron 验收、双架构构建与 Release 全部通过；远端双架构 overlay SHA-256、七项核心文件与 skill 0.1.2 一致性校验通过。https://github.com/advnljs/pSpore/releases/tag/v0.1.32 |
| P0 | 修复文稿打开后的刷新停顿并发布 `0.1.31` | Done | 目标机实际效果仍待下项复验 | 281 项测试与 Electron 主基准/慢 CPU/长文/漏通知/读失败恢复通过；CI `36394582634`、ARM64 `36394582691`、Release `36394997584` 成功，12 项资产。双架构 overlay SHA-256 与四项包内修复文件逐字校验通过。https://github.com/advnljs/pSpore/releases/tag/v0.1.31 |
| P0 | 修复自建 OpenAI API 下文稿延迟展开并发布新 PATCH | Done | 无；目标机实际行为仍待下项复验 | `v0.1.30` 已发布；280 项测试、本地真实 Electron 20× CPU/250 ms 取稿/120 ms SSE、ARM64 CI GUI 通过。双架构 overlay SHA-256 与包内六项修复文件逐字校验通过。https://github.com/advnljs/pSpore/releases/tag/v0.1.30 |
| P0 | 发布并远端复验 `v0.1.29` | Done | 无 | 2026-09-28：CI `36371721940`、ARM64 `36371721939`、Release `36371997615` 全部成功。tag `v0.1.29` 指向 `542fdaa`。x64 overlay 远端 `sha256sum --check` 通过，manifest `0.1.29 / electron 43.3.0 / x64`。https://github.com/advnljs/pSpore/releases/tag/v0.1.29 |
| P0 | 发布并远端复验 `v0.1.28` | Partly done | 无 | 2026-09-23 核对：origin 上已有 `v0.1.28` tag。该 tag 停在 `3cdc4d4`，不含其后的文稿流式提交。Release 资产的远端下载校验未在当时补记 |
| P1 | 在银河麒麟/飞腾目标机上复验文稿正文与流式 | Pending | 尚未直接连接目标机；已确认 custom OpenAI 为自研代理 | 用户反馈主聊天正常、article 卡顿；overlay 升级后截图显示 31 字完成回执。升级 0.1.33 后确认后台重启并重新生成实际正文，复验文本流和误存防护；旧 31 字版本不会自动补全文。https://github.com/advnljs/pSpore/releases/tag/v0.1.33 |
| P2 | `publishedArticleValue` 的 edits-only 输入漏裁剪 | Done | 无 | 0.1.32 文本流工具的发布裁剪统一经过 publishedInput，edits-only 只保留 editCount；单测覆盖正文不进入广播 |
| P2 | 默认 `ask_risky` 下读取内置 skill 文件也要审批 | Pending | 属于权限策略，需用户决定 | 实测：新会话里模型写文稿前先 `read` `workspace/skills/article-canvas/SKILL.md`，它是指向安装目录的符号链接，`fs.read` 目标落在工作区外，于是弹审批（探针未应答，300 s 后超时拒绝，见临时 home 的 `state/audit/approvals.jsonl`）。桌面端用户每个新会话写文稿前都会先看到一个审批框。可选方案：把 bundled skill 的安装目录视为只读可信根；或在会话提示里直接注入 skill 正文，免去这次读取 |
| P3 | Pi 每个 `toolcall_delta` 都整段重解析累计的参数 JSON（O(n²)） | Pending | 上游 `@earendil-works/pi-ai` 的 `parseStreamingJson` | 本机实测 1.5K 字符逐字回放共 213 ms；几万字的文稿在飞腾上会占用可观的守护进程 CPU。只影响长文、不影响正确性。若目标机上仍嫌慢，可考虑向上游提增量解析，或在 adapter 侧只对 `article` 调用降频处理 |
| P3 | 附件选择器「选中后回到输入框」缺实机点击证据 | Pending | 测试中途本机锁屏，合成点击进不了对话框 | 对话框本身已验证会弹出且标题、内容正确；返回路径是 `showOpenDialog` + `stat`，与索引目录选择器同一套 API。下次在未锁屏时挑一个目录，确认引用芯片出现 |
| P3 | 流式消息完成的瞬间，其中的选区会丢 | Pending | 无 | 流式气泡与落库后的历史消息是两个节点，`transcript.item.finished` 到达时会换节点。若要保住，需要让完成后的历史节点复用流式气泡已渲染的块 |
| P1 | 长文文稿面板与四种导出 | Done | 无 | 见 overall-progress 2026-09-22。未升版本，未发版 |
| P2 | 文稿面板的 Electron 实机观感 | Done | 无 | 见 overall-progress 2026-09-22 第二条。Electron smoke 现在预置一篇两版文稿并断言入场、版本芯片、首屏定位、对照上一版与四个导出按钮；1920×1080 实机已人工复核 |
| P2 | 网关重放会给客户端制造无法解释的序号缺口 | Done（判定为不存在） | 无 | `test/integration/local-gateway.test.ts` 用真实网关 + 真实 `DaemonBridge` 在运行中途断线重连，断言没有 `Event gap`。桌面端 hello 后把游标直接推到 `latestSeq`（快照即权威），transient 事件占用的序号不会被读成丢失。之前观察到的那次 `Event gap` 是 `transcript.item.started` 缺陷引发的重连风暴的连带现象。若将来新增依赖重放推进游标的客户端，需要重新评估 |
| P3 | 导出对话框不返回时面板停在「正在导出…」 | Partly done | 无 | 已加重入保护（导出期间四个按钮禁用，不会排队开出第二个对话框并写两次文件）。状态文案本身是准确的——导出确实在进行中。缺 xdg-desktop-portal 的无桌面环境不是支持目标；若要进一步改善，可在对话框迟迟不返回时给出可取消的提示 |
| P4 | WPS 打开导出的 docx 会提示「缺失字体」 | Won't fix | 无法两边都满足 | 文档写的是 Calibri/Consolas（Windows Word 的默认与等宽），Linux 上没有这两个 family 就会提示；换成 Linux 上存在的名字则 Word 那边缺失。正文 CJK 已改为两边都有的 `宋体`。若要彻底消除，只能不指定字体、交给阅读器默认，但代码块会失去等宽 |
| P3 | TUI 没有文稿面板 | Pending | TUI 无 Markdown 渲染面 | 回执里已有 `current.md` 路径。若要做，可加只读预览，不必把正文再灌进转录 |
| P0 | 将实现环境 Node.js 升级到 Pi 支持范围 | Done | 无；当前本机为 Node.js `v24.19.0` | 通过 `engines` 固定 Node.js 24 基线 |
| P0 | 建立 Node.js/TypeScript 工程并锁定 Pi 版本 | Done | 无 | 已生成精确 npm lockfile与 ADR 0001 |
| P0 | 验证 Pi adapter contract | Done | 无 | 已覆盖 create/resume/new/fork/rebind/steer/followUp/abort/compact/tool gate/cache usage |
| P0 | 验证 Linux login shell、PTY 与 sudo secret channel | Done | 未执行真实 sudo（避免无必要提权） | 已验证 login shell、pipe/PTY、timeout、output cap、artifact 与 secret 跨 chunk 脱敏 |
| P1 | 实现 Kernel、storage、policy、UDS 和 TUI 纵向切片 | Done | 无 | 已有真实 Daemon/CLI、单 session fake runtime 集成与 160×45 TUI snapshot |
| P1 | 实现 pinned memory、exact/BM25 search 与 artifact truncation | Done | 无 | 已覆盖 token/path/hash、memory append/curate、source ref、exclude 与增量 rebuild |
| P2 | 选择 cron parser 依赖 | Done | 无；用户已确认 | 已锁定无额外 runtime dependency 的 `croner@10.0.1`，Phase 2 验证 timezone/DST |
| P2 | 实现 BM25 与中英 tokenizer | Done | 无 | 默认 lexical provider 已接入 Daemon search tool |
| P2 | 实现 cron、BOOT、run ledger 与恢复 | Done | 无 | 已覆盖 slot 去重、DST、misfire、并发、timeout、unknown/queued 恢复和非阻塞 BOOT |
| P2 | 实现 schedule 原子 mutation 与 run delivery/notification | Done | 无 | 已实现 expected-hash atomic put、runtime reload、notify tool、run delivery 与 durable protocol state |
| P3 | 选择 MCP SDK 与版本 | Done | 无；用户已确认 | 已锁定官方 `@modelcontextprotocol/sdk@1.30.0`，只通过 adapter port 使用 |
| P3 | 实现 subagent tree/mailbox/budget/cancel 双工 | Done | 无 | 已用 fake model + Daemon/UDS 覆盖两 child 并发、steering、result、ceiling 与 cascade cancel |
| P3 | 实现 MCP lazy adapter | Done | 无 | 已用官方 SDK fake stdio server 与真实 UDS/CLI 验证 discover/activation/policy/abort/health/idle reconnect/backoff |
| P3 | 实现 plugin trust/staging 与 skills reload | Done | 无 | 已覆盖 exact digest、symlink/tamper、capability grant、restart lifecycle 与 Pi progressive disclosure |
| P0 | 发布 `p-spore@0.1.1` 修复全局安装后 `p-spore` 命令不存在 | Done | 无 | 已发布且 `latest=0.1.1`；全新 cache/prefix registry 安装、两个 bin、daemon 启停均已验证 |
| P2 | TUI 顶栏未开会话时恒显示 `model not configured` | Done | 无 | TUI 启动时通过共享 settings service 读取已保存 model，顶栏在 session snapshot 缺失时回退到该值 |
| P3 | 桌面端首次启动同样推荐模型配置 | Pending | 本次只做 TUI | 可复用 `LlmSettingsService.isModelConfigured()` |
| P3 | daemon 在 UDS 路径超长时给出可理解的错误 | Pending | 无 | 现在只报 `listen EINVAL: invalid argument`；应在 `listen` 前检查 socket 路径长度（sun_path 上限 108 字节）并提示改用更短的 `PSPORE_HOME` |
| P3 | GUI 内共享 cowork 活动文案为英文 | Pending | TUI/CLI 必须英文，两端共用 `src/ui/shared/activity.ts` | 2026-08-17 起 GUI 其余文案已统一中文；若要彻底消除混排，需要给 activity label/summary 加平台级 i18n 映射，而不是改共享层 |
| P2 | `dist/` 已纳入 Git，需防止与源码不同步 | Done | 无 | `ci.yml` 在 PR/`main` 上执行 `npm run check` 后 `git diff --exit-code -- dist` |
| P3 | transcript 每次渲染整树重建 | Done | 无 | GUI 使用变高虚拟列表 + 有界 DOM 缓存；TUI 从尾部只格式化当前行窗，10000 条单测与 1007 条 Electron fixture 已验证 |
| P3 | 为桌面 zip 补齐产品图标与 WM_CLASS/desktopName | Pending | 不影响当前启动与功能 | 增加受控图标资产，并在 electron-builder 配置中设置 `desktopName` / `linux.syncDesktopName` |
| P5 | sandbox/vector/remote/mobile | Deferred | 不属于 v1 范围 | 只有明确需求和基准证据时重评 |
| P4 | Electron 43 桌面客户端 | Done | 无 | 已完成安全 main/preload/renderer、AppImage 自启/复用 Daemon、响应式双主题、LLM 设置与 1920×1080/1440×900/1180×720 验收；未实现 Tauri/mobile |
| P4 | GUI/TUI/CLI 共享客户端内核与 TUI 完善 | Done | 无 | `p-spore@0.1.0` 已发布；全新 cache/prefix registry 安装、远端 integrity 与 `pspore` CLI 均已验证 |
| P2 | GitHub CI 自动构建双架构 GUI zip 并分类上传 Release | Done | 无；`v0.1.12` 全链与 12 项远端资产已验证 | 后续新 `v*` tag 继续等待原生 x64/ARM64 producer，校验两侧 CLI/全量/overlay 与 SHA-256 后创建不可变 Release；资产按 `ARM64 / Kylin V10`、`x86_64` 标签及说明章节分类；`main` 不创建 Release |
| P0 | 发布并远端复验 GUI 拖拽路径引用 `v0.1.13` | Done | 无；`main` CI、ARM64 preview、Release 四段工作流与 12 项远端资产均已验证 | 后续用户可从不可变 `v0.1.13` Release 按架构下载全量包或 overlay；历史资产不得覆盖 |
| P0 | 发布并远端复验长会话 frame/直接 compact 阈值修复 `v0.1.14` | In Progress | 本地实现已完成，尚待完整检查、PC smoke、双架构 CI/Release 与远端资产复验 | 生成最新 x64 候选并通过本地验收后推送 `main`；CI/ARM64 preview 成功后创建 annotated tag |
| P2 | 复核锁定依赖的 npm audit 告警 | Pending | `scripts/release.sh` 的默认 audit 报告 1 moderate/1 high；本轮未新增依赖，`npm audit --omit=dev` 在当前 registry 请求未及时返回 | 后续单独取得 production-only advisory/依赖路径，评估兼容修复；不得在无验证时直接 `npm audit fix` 或混入功能提交 |
| P0 | 发布并远端复验 `v0.1.9` | Done | 无；Release workflow 与六项远端资产均已验证 | 远端三份 SHA-256 校验通过，CLI/包内应用为 `0.1.9`，Electron `43.3.0/x64` |
| P0 | 发布并远端复验聊天滚动修复 `v0.1.10` | Done | 无；本地/CI/Release/远端资产均已验证 | Release 为不可变 annotated tag `v0.1.10`，后续版本继续按 SemVer 新增 |
| P0 | 发布并远端复验新会话 JSONL/直接发送展示修复 `v0.1.11` | Done | 无；本地/CI/Release/远端资产均已验证 | Release 为 annotated tag `v0.1.11`，远端三份 SHA-256、SEA/包内 CLI、Electron runtime 与 overlay manifest 均通过 |
| P1 | 在真实银河麒麟 V10 SP1 飞腾 FT-2000/4 上复验 ARM64 CI 全量包 | Pending | 当前只能在 ARM runner 的 glibc 2.31 容器模拟用户态，不能复现目标机 Linux 5.4 内核、GPU/桌面栈与 systemd 245 | CI 成功后下载 full zip 到目标机，核对 SHA-256，运行包内 version、创建快捷方式并实际启动 `1920×1080` GUI/用户服务 |
| P2 | 消除 GitHub Actions Node 20 action runtime 弃用告警 | Todo | Release/ARM workflow 已使用 Node 24 action 版本，`.github/workflows/ci.yml` 仍为 `actions/{checkout,setup-node}@v4` | 后续独立升级普通 CI workflow，不与发版修复混做 |
| P0 | 生产后端由 systemd 用户服务托管 | Done | 无 | CLI/TUI/GUI 自动确保 unit 已安装并 `enable --now`，客户端退出不再停止服务；隔离 systemd 集成测试及 external/owned Electron smoke 已通过 |
| P0 | 跨 session 创建、恢复与历史加载 | Done | 无 | 私有 catalog 映射 Pi JSONL；服务 ready 前恢复全部根会话，GUI/TUI/CLI 均可创建和切换 |
| P1 | 统一发送与排队消息直接发送 | Done | 无 | 普通发送由 Application 自动 prompt/follow-up；每条队列项只显示“继续排队/直接发送消息”，内部 steer 术语不暴露 |
| P1 | 可配置自动 compact 长度 | Done | 无 | 共享配置支持 enabled/direct trigger/reserve/keepRecent，GUI/TUI/CLI 可调；Daemon 注入每个 Pi session，旧 v1 config 缺字段时自动补默认值 |
| P1 | 流式 Markdown 与长历史虚拟渲染 | Done | 无 | 去除 `[tool:*]`/thinking 占位、GUI 按帧刷新和字体回退；GUI/TUI 均只渲染可见历史窗口 |
| P1 | 修复 zip 桌面快捷方式 | Done | 无 | 稳定 XDG launcher、启动日志与应用菜单/桌面入口已通过隔离 `desktop-file-validate` + `gtk-launch` 验收 |
| P1 | 验证无 Chromium overlay 从上一版升级 | Done | 无；`0.1.5` 与 `0.1.6` 均为 Electron `43.3.0/x64` | 真实 GitHub `v0.1.5` 全量包已升级到 `0.1.6` 并通过发行目录 Electron smoke；运行时不匹配时 updater 会在替换前拒绝 |

| P3 | 外部 Markdown 链接在 GUI 中不可点击跳转 | Pending | 主进程按安全基线禁止外部导航与新窗口；本地文件/目录链接已有独立受控 IPC | 若要支持外部网页，需要显式引入受控的 `shell.openExternal` 白名单（仅 http/https）并重新评估安全边界 |
| P3 | Markdown 代码块无语法高亮 | Pending | 无 | 当前只显示语言标签；如需高亮需引入自实现 tokenizer 或新依赖（须先征求用户确认） |

## 已知风险

- Pi 上游 API 演进较快，必须依赖 contract tests 与 adapter 隔离。
- `ask_risky` 不能完备识别任意 Shell 的真实副作用。
- 同用户运行、Pi extension、host plugin 和 MCP server 均不构成安全沙箱。
- 外部副作用在崩溃边界不能普遍保证 exactly-once。
- 当前 UDS replay 与 command cache 仅在进程内；重启靠 snapshot，durable event log/session mapping 尚未完成。
- `permissions.mode = allow_all`（bypass）会跳过全部批准；它只是策略放开，同用户进程内不构成沙箱，风险由用户承担。
- 当前模型未配置时 Daemon 可正常 ready，但 prompt 会返回 `model_not_configured`；`deepseek/deepseek-v4-flash` 已于 2026-08-11 使用临时 credential 完成真实 API 验证，不将付费调用纳入默认自动化。
- npm 包要求 Node 24；`desktop` 命令在纯 npm 安装中不会下载 Electron，而是提示使用 GitHub Release 中的桌面 zip。
- `p-spore@0.1.0` 只安装 `pspore` 命令；已由 `0.1.1` 修复，仍停留在 `0.1.0` 的用户需要升级才能使用 `p-spore` 命令。
- 非 TTY 环境下 `npm publish` 会直接以 `EOTP` 失败并把 2FA URL 打码；后续发布需在真实终端或伪终端（`script`）中执行。
- 发布后 `npm view` 可能仍显示旧版本（本地/CDN 缓存延迟）；用 `curl -s https://registry.npmjs.org/p-spore` 直连确认，不要据此判断发布失败。
- npm web 2FA 认证链接有效期很短；发布前先跑完 `npm run check`，再用 `--ignore-scripts` 发布，让链接立即出现并尽快点击，否则会以 `E404 /-/v1/done` 失败（失败不会产生半发布版本）。

| P3 | MCP 集成测试偶发 UDS 超时 | Pending | 全量并行跑 `npm test` 时 `mcp-manager` 两个用例曾出现 `MCP error -32001: Request timed out`；隔离运行与复跑均通过，疑似负载相关抖动。2026-09-14 本机 `daemon.test.ts` 的 "lazily discovers configured MCP schemas" **隔离运行也稳定失败**，在未改动的 `HEAD` worktree 上同样失败：实测 `node --import tsx test/fixtures/fake-mcp-server.ts` 冷启动 2.04 s，已超过用例里 `requestTimeoutMs: 2_000`。CI 环境正常 | 给该用例的 `requestTimeoutMs` 留足裕量（如 10 s），或把 fixture 预编译成 JS 避免每次 tsx 冷启动 |
| P3 | 已存在的会话看不到运行中新增的 workspace skill | Pending | 设计上 skill 只在 session 边界载入，以保持系统提示词前缀稳定（KV cache） | 新会话或服务重启后可见。若要热更新：在会话空闲、新 turn 开始前比较 skill 指纹，变化时调用 Pi `session.reload()`；需让 `additionalSkillPaths`/`skillsOverride` 读可变状态，并验证 policy extension 在 reload 后仍生效 |
| P3 | 本机 Electron smoke 时序超时 | Pending | 本机无 `xvfb-run`，经 MobaXterm X 转发（`DISPLAY=localhost:10.0`）运行时 smoke 的 2–3 s 等待（设置弹层关闭、重连遮罩）随机超时；2026-09-14 未改动的 HEAD 同样失败。headless Ozone 后端 SIGSEGV，私有解包 Xvfb 因硬编码 `/usr/bin/xkbcomp` 无法启动 | 需要系统安装 `xvfb`（含 `x11-xkb-utils`）或在 CI 上验收；不建议为本机放宽 smoke 超时 |
| P1 | 本机索引面板一直显示扫描中、没有进度条 | Done | 无 | 见 overall-progress 2026-09-14（第二项）：`comparing` 阶段、`lastPass`、不确定进度条与已用时 |
| P2 | aegis-search 扫描/比对阶段不报计数 | Pending | 上游 `advnljs/aegis-searcher` 发布链路仍受阻（见 v0.2.2 条目） | 在 CLI 的 `scanning`/`comparing` 阶段按时间间隔（如每 500 ms）输出已扫描文件数（例如新增 `scanned` 字段）；pSpore `IndexService.#consume` 与 `indexing-view.ts` 再据此显示"已扫描 N 个文件"。改动需新 tag 才能进入 pSpore 的 `binaries.json` |
| P2 | 与 Aegis 桌面版共用指纹库时可能互相清除条目（待上游确认） | Pending | 2026-09-14 并发实测：进程 A 索引 `/usr`、进程 B 索引另一目录并先完成，A 结束后再对 B 的目录做增量扫描，300 个文件全部被重新索引，说明 A 的 `comparing` 阶段删除了不在其目录集合里的指纹 | 若确认，pSpore 与桌面版索引不同目录集合时每次扫描都会互相触发全量重建。可让 pSpore 默认使用独立的 `--index`/`--db`（但会失去与桌面版共享索引的设计），或请上游只清理本次目录前缀下的缺失文件 |
| P1 | 用户本地 workspace skill 未被识别 | Done | 无 | `workspace-skills.ts` 扫描 + `skillsOverride` 注入 + `skills.catalog`（CLI/TUI/GUI）+ policy 对模型编辑 skill 目录要求审批。见 overall-progress 2026-09-14 |
| P2 | GUI GSAP 动效细节扩展（可选） | Done | 无 | 已增加重连呼吸、指标数字 tween、列表 stagger、tab 淡入、横幅滑动、状态 chip 翻转、chip 弹入与状态行交叉淡入；仍遵守 reduced-motion 与 transform/opacity-only |
| P0 | 补跑 Electron 实机 smoke 验收本轮 GUI 改动 | Done | 无 | 本机跑不了（缺 `xvfb-run` 与 `libnspr4`），但 ARM64 CI run `34080267184` 对 commit `4ccee4c` 执行了 `npm run test:electron` 并通过：`1920×1080`/`1440×900`/`1180×720` 三档布局、设置、字号、双主题、owned/external Daemon、reconnect 与 IPC allowlist 全部验证，其中包含本轮新增的 `reconnectMasked` 断言（短暂掉线先被遮蔽、超时后才显示）。GSAP 与设置面板新增路径行的静态视觉截图未单独人工复核 |
| P1 | 在真实安装目录实跑 overlay 整包升级 | Done | 无。用 `/tmp/pspore-electron-libs-*` 中先前解包的运行库（仅对测试进程生效，未改动系统）让目标安装的 Electron 可作 Node 运行 | 在有桌面环境的机器上：下载 `pspore-desktop-0.1.15-linux-x64-overlay.zip`，校验 sha256，解压后运行「图形界面升级.sh」并选择已有 0.1.14/0.1.15 安装目录；确认进度条从 5% 走到 100%、`payload/` 三个条目整体替换、`<install>/.pspore-backup-*` 生成、桌面快捷方式指向该目录、匹配的 systemd 用户服务被重启。当前该逻辑由 `test/integration/release-scripts.test.ts` 的 5 项隔离 fixture 用例覆盖 |
| P1 | 观察 CI `release` job 首次真实运行 | Done | 无 | 两条路径均已在生产验证：版本变更时 CI run `34084272469` 自动创建 `v0.1.15` 并派发 Release run `34084496369`（成功，12 项资产）；版本未变更时 CI run `34084898498` 的 job 正确输出 “Tag v0.1.15 already exists; nothing to release for this commit.” 并跳过。`gh workflow run` 用 `GITHUB_TOKEN` 派发未被仓库设置拒绝 |
| P0 | 把 aegis-search 二进制接入 bundled skill | Done | 无 | `v0.2.1` 已发布，digest 已记录，fetch 脚本实测通过（校验 → 裁剪 → 安装 → 运行），`IndexService` 已驱动真实二进制跑通一次索引 |
| P0 | aegis-searcher 的 loongarch64 cross 构建失败挡住发版 | Done | master 上 `linux-loongarch64 (cross)` job 长期失败（x64/arm64 均成功），而 `Create GitHub Release` job `needs` 它，因此无法发出 release——而 pSpore 正是要按版本从该 release 下载 `aegis-search`。2026-03 的日志已过期（410），PR run 会产生新日志 | 用户决定只做 x86_64 与 ARM64。已把 loongarch job 标记 `continue-on-error` 并从 release 的 `needs` 中移除，下载 pattern 收窄为 `{x64,arm64}`。`v0.2.0` 已成功发布 2 项资产 |
| P1 | aegis-searcher C++ 改动的编译验证 | Done | 本机无 cmake/pkg-config 与 lucene++/Qt5 等开发包，只编译并单测了 `src/cli/paths.cpp`、`src/cli/json_out.cpp` | run 34091667516 暴露链接失败（lucene++ 需要 `boost_system` 在链接行上，pkg-config 不带、静态库也不传递），对齐 `src/app` 依赖列表后 run 34092351755 的 x64 与 arm64 均成功。PR #1 已 squash 合并到 master |
| P1 | 排序 boost 取值实机调优 | Done | 无 | 在 75 篇（含 60 篇共享查询字的干扰文档）语料上实测：「授信业务」仅 5 篇整串文档命中；「授信 业务」整串文档占据前五、0.05–0.077 对其余 0.008–0.012，约 5–7 倍。受控实验（等长等词频）下整串/拆字 130 倍、近距离/远距离 11.3 倍，确认三个 boost 均生效，**无需调整**。已用 `test/integration/aegis-search-ranking.test.ts` 锁定该行为（二进制缺失时自动跳过）|
| P2 | 索引目录的 GUI 设置项 | Done | 无 | 设置弹层新增「本机索引」区：启用开关、间隔、文件类型、目录列表（经主进程原生选择器添加、可逐条移除）。渲染器无文件系统权限，绝对路径只能由 `dialog.showOpenDialog` 提供 |
| P0 | 在 pSpore 仓库创建 `BUNDLED_BINARIES_TOKEN` secret | Pending | 需要用户创建对 advnljs/aegis-searcher 只读的 fine-grained PAT | 没有它时 CI 打出的包不含索引二进制，skill 运行时报 unavailable；workflow 已写好 `secrets.BUNDLED_BINARIES_TOKEN || github.token` 的回退 |
| P0 | 长任务掉线与重启后仍 lost connection | Done | 无 | 根因是每 token 复制整份会话 + 每 durable 事件搬运整份 transcript + 超限内容让桌面端永久拒帧 + systemd start limit 死锁。已用出站裁剪、快照节流、共享不可变 state、`reset-failed` 自愈修复；压测由 147.5 s/66 次断开降到 2.3 s/0 次断开，300000 字符消息场景由 5 秒 95 次重连变为立即连接 |
| P0 | 阶段 1／3：服务器级快照瘦身 | Done | 无 | `KernelState.sessions` 改为 `SessionView`（元数据 + 200 条有界尾窗 + `messageOffset`/`messageCount`），新增 `session.transcript` 分页命令。广播与 hello 体积不再随会话长度增长；压测 1042 ms / 0 次断开 / 堆 113 MiB |
| P0 | 阶段 2／3：item 级 transcript 事件 | Done | 无 | adapter 停止把 Pi 事件压扁成 `{role,text}`，保留 item id 与 status；广播 `transcript.item.{started,updated,finished}` + `transcript.delta{itemId,contentIndex,kind}`；客户端照 Pi 的 `applyTranscriptProgress`/`selectTranscript` 做 overlay 合并。已完成：三个 item 级事件取代四个 message 事件，`transcript.item.finished` 由客户端追加而非重发尾窗，250 ms 节流已撤销。单客户端字节数 10.2 → 5.9 MiB |
| P1 | 阶段 3／3：历史分页与完整历史 | Done | 无 | GUI 虚拟列表滚到顶时用 `session.transcript` 向前翻页（OpenClaw 的 cursor/reset 语义）。已完成：`AgentRuntimePort.snapshot()` 不再含 messages、新增 `transcript()` 读持久化分支、GUI 滚动回溯（绝对 key + 视口锚定）、TUI PageUp 回溯、共享 `applyTranscriptPage`。单条超长消息的"按需取全文"未做，见下一行 |
| P3 | 单条超长消息仍按 64 KiB 截断显示 | Done | 无 | `session.message` 按持久化 entry id 分片返回原文（单片 = `MAX_PUBLISHED_STRING_CHARS`，出站不会二次截断）；GUI 在被截断的消息下方给出「仅显示前 N / M 个字符 · 载入全文」，共享的 `readFullMessage()` 负责逐片拼接与错位拒绝。TUI 未做入口 |
| P0 | 发布并远端复验三阶段复审修复与按需取全文 `v0.1.18` | Done | 无 | CI `34142793645`、ARM64 preview `34142793667`、Release `34143092977` 全部成功；12 项资产已发布，x64 overlay 的 SHA-256、manifest 版本与包内 `PSPORE_VERSION`/新命令字符串均已远端核对 |
| P3 | TUI 没有"载入全文"入口 | Pending | 价值低：TUI 本身按终端宽度截行 | 若要做，可复用 `src/ui/shared/full-message.ts` 与 `session.message`，加一条 `/full N` 命令把原文送进 panel |
| P2 | 每个非瞬时事件都会渲染 200 条尾窗，非结算事件却会丢掉它 | Pending | 不是回归：代价与会话长度无关，只是常数级白做 | `AgentApplication.#onRuntimeEvent` 无条件调用 `#view()`，reducer 再对非结算事件 `withoutTranscript()`。可在 adapter 里按 branch entry id 缓存已渲染的 `RuntimeMessage`（entry 持久化后不可变），或让 kernel 只在事件真的改动 transcript 时刷新尾窗 |
| P3 | hello 的 8 MiB 预算在多个大会话间按插入顺序分配 | Pending | 单值预算是防止 hello 超过 64 MiB 逻辑消息上限 | 可改为按会话平分预算，或只给选中会话完整 transcript、其余给摘要 |
| P1 | 会话删除 | Done | 无 | `session.delete` 命令 + `SessionCatalog.remove()`；GUI 两步内联确认、TUI `/delete [ID]`、CLI `session delete ID`。删除会连同 Pi JSONL 一起清掉，unlink 前对 sessions root 重新解析路径 |
| P1 | 设置面板已启用的索引在右侧面板显示为未启用 | Done | 无 | 根因是 `IndexService` 把「关掉」「已启用但没选目录」「缺索引程序」都上报成 `disabled`。已拆出 `unconfigured` phase 并给 `IndexingStatus` 加 `enabled` 字段，面板同时展示配置开关与具体原因；保存回执也会说明索引不会运行 |
| P0 | `.docx` 等二进制内容让桌面端被永久锁死 | Done | 无 | `boundPublishedText` 把 NUL 替换成 `\uFFFD`；`read` 拒绝非 UTF-8 文件。已反向验证：撤掉修复后三条回归用例全部失败 |
| P2 | 新 GUI 连旧 daemon 时仍可能被旧快照锁死 | Pending | 实际风险低：overlay 升级同时替换 GUI 与 daemon，且桌面端会重启服务，版本错配只是瞬时的 | 若要彻底消除，可让客户端校验器对 NUL 做净化而不是拒帧；但校验器是渲染器与守护进程之间的信任边界，改成"修正数据"要单独权衡 |
| P2 | pSpore 没有文档正文抽取能力 | Pending | 用户真正想做的是"总结 .docx"，现在只会得到一句可执行的报错 | `aegis-search` 只给 `snippet`，没有导出单个文件全文的子命令。可考虑给它加一个 extract 子命令，或在 pSpore 侧加一个受限的文档转文本工具 |
| P1 | 通用文档正文抽取 | Done | 无 | `src/documents/` + `document` 工具 + `doc-extract` 内置 skill，覆盖 docx/xlsx/pptx、doc/xls/ppt、pdf、纯文本（含 GB18030）。打包后从 app.asar 内实测六种格式全通 |
| P1 | 发行包体积回收 | Done | 无 | `electron-builder.yml` 排除 source map、`@napi-rs/canvas`、非 Linux clipboard 原生库、pdfjs 无用部分与 gsap 副本；gsap 改为 devDependency。overlay 72.3 → 38.2 MB |
| P0 | 切到 aegis-search CLI 独立包（等上游 Release） | Pending | GitHub Actions 制品配额账面未重算，aegis-searcher v0.2.2 的构建成功但制品传不上去，Release 未创建 | 上游 `advnljs/aegis-searcher` 已提交并打好 `v0.2.2` tag，CLI 包实测 zip 7.6 MB（现用桌面包 32.2 MB）、lib 21 MB（现 51 MB）。配额恢复后重跑 `gh run rerun 34195399620 --failed -R advnljs/aegis-searcher`，拿到两个架构的 `aegis-search-cli-0.2.2-linux-{x64,arm64}-glibc227.zip` 后：① `binaries.json` 的 `version` 改 0.2.2、`assetTemplate` 改为 `aegis-search-cli-{version}-linux-{releaseArch}-glibc227.zip`、填新 sha256；② 应用 `fetch-bundled-binaries.sh` 的简化补丁（已验证，暂存于本次会话 scratchpad，内容是删掉"下载桌面包再 ldd 裁剪"那段，只留库解析兜底）。**两者必须同一次提交**：只改 fetch 会因为没有 prune 而把整个桌面 lib（含 Qt/ICU，78MB）装进 skill，反而变大 |
| P1 | 发布经过制品存储导致配额撑满 | Done | 无 | 真因是 GitHub Free 私有仓库 Actions 存储只有 500 MB，而清理后仍有 844 MB。已清空两仓库全部未过期制品，并把 release 改为直传草稿 Release、验证后 undraft，制品占用降为 0 |
| P2 | 云端 routine 的 GitHub 集成没有 Actions 写权限 | Pending | 2026-09-08 21:00 那次 routine 触发正常，但 `rerun_failed_jobs`/`rerun_workflow_run` 都返回 `403 Resource not accessible by integration` | 云端 agent 只能读 run/日志/release，不能触发重跑。若要让 routine 真能自愈发布，需在 claude.ai 的 GitHub 连接里补 Actions:write |
| P2 | GitHub Actions 制品存储配额会被 ARM64 预览件撑满 | Partly | release 路径已不再产生制品；仅剩 main 推送的 ARM64 预览件仍是 14 天保留 | 2026-09-08 配额满导致 aegis-searcher v0.2.2 的制品传不上去、Release 未创建。当时 pSpore 占 10.06 GB：中转件 `release-assets-*` 4.4 GB（1 天保留，是当天连发四版叠出来的，会自然消失），ARM64 预览件 5.6 GB（`package-arm64.yml:239` 的 14 天保留，从 09-02 累积）。已一次性清掉 9.98 GB，降到 0.4 GB。若要根治，把预览件保留期从 14 天缩到 3~5 天 |
| P2 | aegis-search 的 libicudata.so.60 单文件 26.9 MB | Done | 无 | 已在 advnljs/aegis-searcher v0.2.2 解决：ICU 是发行版 boost_regex 为 u32regex 带进来的，而 lucene++ 与 CLI 对这些符号的引用数都是 0。上游改为 CLI 单独成包并摘除该链接依赖，CLI 的 lib 从 51 MB 降到 21 MB、zip 从 32.2 MB 降到 7.6 MB。桌面包不变（Qt5Core 确实需要 ICU）|
| P3 | 没有发行包体积的回归护栏 | Pending | 目前靠人工发现 | 可在 `scripts/package-desktop.sh` 里对 overlay 大小加一个上限断言（例如超过 45 MB 就失败），避免下次依赖变更悄悄把包撑大 |
| P2 | 扫描件 PDF 没有文字层 | Pending | 需要 OCR，本轮不做 | 抽取结果为空时 skill 已要求如实说明是扫描件。若要支持，需引入 OCR 引擎与中文模型，体积和离线可用性都要单独评估 |
| P3 | 独立 SEA CLI 不支持 PDF | Pending | 影响面小：守护进程实际跑在 Electron 运行时下，npm 全局安装也能解析到 pdfjs | esbuild 静态分析不到动态 import，所以 pdfjs 未打进二进制（也因此没有体积回归）。若要支持，需在 SEA 里附带 pdfjs 及其 cmaps/standard_fonts 数据文件 |
| P3 | WPS 私有 `.wps`/`.et`/`.dps` 不支持 | Pending | 用户已明确"麻烦就先不支持" | 命中时报错并提示另存为 OOXML。注意 WPS 存的标准格式文件已经能读，因为识别走魔数而非扩展名 |
| P3 | 文档抽取只取文字，不还原表格结构 | Pending | 摘要类问题够用 | Excel 现在按制表符分隔行输出；若要支持"第几行第几列"这类精确定位，需要保留单元格坐标 |
| P3 | 删除会话没有撤销入口 | Pending | 破坏性操作已用两步确认兜住 | 若要做，可在删除前把 JSONL 移到 `state/sessions/.trash/<id>-<ts>.jsonl` 并加保留期清理，而不是直接 unlink |
| P3 | TUI 删除会话没有二次确认 | Pending | TUI 命令本身是显式输入，误触概率低于 GUI 点击 | 若要做，可让 `/delete` 先回显会话标题并要求 `/delete ID confirm` |
| P2 | TUI 连接稳定期的视觉复核 | Pending | 需要真实 TTY | 在 `160×45` 下人工制造短暂断连，确认状态行不再闪烁且真实掉线仍会显示 |
| P2 | `main` 推送的 ARM64 预览件仍传不上去 | Pending | GitHub 制品配额用量按 6~12 小时重算，删除后账面尚未恢复 | 现在 `continue-on-error: true`，失败不再拖垮 run（`v0.1.25` 正是靠这个才发得出去），但预览包暂时下载不到。保留期已从 14 天缩到 2 天；等账面刷新后确认 run `34321174622` 之后的预览件能正常产出 |
| P2 | aegis-searcher `v0.2.2` 仍未发出 | Blocked | GitHub 制品配额未恢复 | tag 已推送，发布路径仍是制品中转（`upload-artifact` → `download-artifact` → `softprops/action-gh-release`），两个 arch 都挂在 `Upload artifact`。2026-09-09 15:11 重跑 run `34195399620` 仍报同一错误。已排 2026-09-10 07:04 的一次性重试；若届时仍失败，建议改成 pSpore 那样直传 Release 草稿（需新 tag `v0.2.3` 才生效，因为 tag 推送用的是该 tag 提交里的 workflow） |
