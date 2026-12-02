# Module: Notifications

## 2026-12-01 前台跨会话与任务栏最小化

桌面渲染进程把实际选中的会话标识报告给主进程。工作区在前台时，主进程比较通知目的地与选中会话。窗口最小化或失焦时显示新提示，点击后才恢复窗口并跳转。普通根对话成功完成时显示一般性提醒，卡片不含回复正文；同一次回复已通过 Agent 主动通知时只提示一次。Agent 通知和定时任务继续使用原有的持久通知通道。

`scripts/notification-smoke.mjs` 在 Linux 和 Windows 复用相同的 Electron 断言，覆盖前台同/异会话、最小化、托盘、焦点和打开原会话，并以回环模型经真实 Daemon 完成普通回复。Linux 1920×1080 验收记录位于 `.cache/win10-gui/evidence/0.1.53/notifications-linux/`。

## 2026-12-02 通知正文预览

- 普通根会话使用本次已完成的最终助手回复。Agent 主动通知使用其通知正文。仅有空白或正文缺失时显示本地化操作提示。
- 主进程截取正文预览，卡片以纯文本最多显示三行。普通回复的思考、工具内容和未完成输出不进入预览。通知入口仍按来源会话解析点击目标，并保持前台同会话免打扰及去重。

## 2026-11-24 通知卡片配色统一

- `notification/styles.css` 改用主界面 Cobalt Paper 色值（浅色 accent #2563eb、深色 #5f8dff 配深色文字），级别色复用 live/honey/rust，倒计时条随级别着色；时间与计数为胶囊，`#count` 为空时隐藏。来源图标由 `↳` 改为内联 SVG 对话气泡（CSP 不变）。

## 职责与入口

- `src/notifications/notification-service.ts`：有界持久通知列表，agent notify 与自动化 run 投递，初始化从 JSONL 恢复。
- `src/notifications/notification-tools.ts`：Agent 的 notify 工具，附带来源 session；`src/daemon/daemon.ts` 把通知提交到 kernel 并通过协议广播。
- `src/desktop/desktop-notifications.ts`：Electron 主进程接收、托盘、关闭隐藏、独立卡片、定时器和安全跳转。
- `src/desktop/notification-model.ts`：无 Node 的会话解析/坐标/去重，历史列表复用解析函数。
- `src/desktop/notification/{index.html,styles.css,notification.ts,preload.cjs}`：沙箱卡片；`notification-contract.ts` 定义最小类型。

## 数据流与接口

`notify / run delivery → NotificationService → kernel notification.created → UDS → DaemonBridge → DesktopNotifications → popup`。

- 首次 snapshot 只建立已见集合；实时事件与重连 snapshot 只显示新 id。前台已聚焦时标记已见但不弹窗；新通知覆盖同一张卡片并累计数量。
- 卡片 12 秒自动隐藏，悬停或键盘焦点暂停，离开后重新计时；恢复工作区时清除卡片。
- `current/act/subscribe` 是通知 preload 的全部 API；act 仅 open/dismiss/pause/resume，必须匹配当前 notification id。主进程校验 sender、顶层 frame 和文件 URL。
- 跳转优先 explicit target session，其次 agent 来源 session，其次 `run:<runId>`；已删除/不存在时打开活动通知历史，不随意跳转其他会话。
- 展示继承当前主界面语言与 localStorage 主题；原文用 textContent，限制行数，尊重 reduced-motion。

## 依赖、边界与修改点

- 复用 Electron 43、既有 DaemonBridge、安全策略与品牌图标；无新增生产依赖。
- 正常关闭隐藏主窗口；托盘退出与系统退出清理 shell，生产 systemd Daemon 仍继续。
- 桌面接收端需至少启动一次，显式退出/从未启动时不弹窗；不改系统登录启动配置。
- X11 实测，Wayland compositor 可能限制窗口坐标/激活，目标麒麟环境需复验；托盘实际展示还取决于系统托盘宿主。
- 改颜色/间距在 notification/styles.css；改时长须同步主进程 DISPLAY_MS 与 CSS countdown；改路由只改 notificationSession。
- 回归：`test/unit/desktop-notifications.test.ts` 和 `scripts/notification-smoke.mjs` / `npm run test:notifications`。
