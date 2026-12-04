import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { isDesktopLocale, localeFromLanguageTag, translateMessage, type DesktopLocale, type MessageParams } from "./i18n.js";

/**
 * Main-process text: dialog titles, startup status and the messages handed
 * back to the window. The window reports its language with every bootstrap,
 * which is what an in-window language switch follows; before that the last
 * reported language, then the system language, decides.
 */
let current: DesktopLocale = "zh-CN";

export function interfaceLocale(): DesktopLocale {
  return current;
}

export function setInterfaceLocale(next: unknown): DesktopLocale | undefined {
  if (!isDesktopLocale(next)) return undefined;
  current = next;
  return next;
}

/** `remembered` is the language the window last reported, when one was saved. */
export function initialInterfaceLocale(systemTag: string, remembered: string | undefined): DesktopLocale {
  const saved = remembered?.trim();
  current = isDesktopLocale(saved) ? saved : localeFromLanguageTag(systemTag);
  return current;
}

const LOCALE_FILE = "interface-locale";

/** The language the window reported last time, so the next start opens in it. */
export async function readRememberedLocale(directory: string): Promise<string | undefined> {
  try {
    return await readFile(join(directory, LOCALE_FILE), "utf8");
  } catch {
    // Nothing saved yet: the system language decides.
    return undefined;
  }
}

export async function rememberLocale(directory: string, locale: DesktopLocale): Promise<void> {
  try {
    await writeFile(join(directory, LOCALE_FILE), locale, { mode: 0o600 });
  } catch {
    // Only the next start-up card depends on it; the window has its own copy.
  }
}

export function mt(source: string, params?: MessageParams): string {
  return translateMessage(MAIN_EN_MESSAGES, current, source, params);
}

export const MAIN_EN_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  "pSpore · 正在启动": "pSpore · Starting",
  "pSpore 启动失败": "pSpore could not start",
  "无法打开工作空间。\n\n{message}\n\n可从应用快捷方式菜单打开启动日志。":
    "The workspace could not be opened.\n\n{message}\n\nThe startup log can be opened from the app shortcut's menu.",
  "无法打开工作空间。\n\n{message}\n\n可在应用目录打开终端，再运行 {command} 查看后台助手日志。":
    "The workspace could not be opened.\n\n{message}\n\nOpen a terminal in the application folder and run {command} to view the background Agent log.",
  "正在唤醒本地助手": "Waking up your local assistant",
  "正在整理工作空间": "Getting your workspace ready",
  "本地助手启动失败。{message}": "The local assistant could not start. {message}",
  "本地助手尚未发布连接信息。": "The local assistant has not published its connection information yet.",
  "工作空间正在初始化。": "The workspace is being initialized.",
  "回复已完成": "Reply ready",
  "打开会话查看回复。": "Open the conversation to read the reply.",
  "打开会话查看通知。": "Open the conversation to view the notification.",
  "查看通知详情。": "View notification details.",
  "请等待设置保存完成再重试。": "Try again once settings have been saved.",
  "当前无法切换后台，请在重新连接后重试。": "The Agent cannot be switched now. Try again after reconnecting.",
  "后台连接已变化，请重新确认。": "The Agent connection has changed. Check it before trying again.",
  "后台正在处理任务，空闲后可切换。": "The Agent is working. You can switch when it is idle.",
  "正在切换后台，请稍候。": "Switching Agents. Please wait.",
  "重新连接的后台仍需升级。": "The reconnected Agent still needs an upgrade.",
  " 尚未选择索引目录，索引不会运行。": " No folders are chosen yet, so indexing will not run.",
  " 本次发行版未包含索引程序，索引不会运行。": " This release does not include the indexer, so indexing will not run.",
  "选择要引用的文件夹": "Choose folders to reference",
  "选择要引用的文件": "Choose files to reference",
  "选择要索引的目录": "Choose a folder to index",
  "设置已应用，后台助手已重启。{notice}": "Settings applied. The background Agent has restarted.{notice}",
  "设置已保存，将在后台助手重启后生效。{notice}": "Settings saved. They apply after the background Agent restarts.{notice}",
  "设置已保存，后台助手尚未确认应用。请重试保存或重启后台助手。{notice} {message}":
    "Settings saved. The background Agent has not confirmed applying them. Try saving again or restarting the Agent.{notice} {message}",
  " 索引设置未保存。{message}": " Index settings could not be saved. {message}",
  " 启用绕过模式后，工具会以当前用户权限直接执行。": " With bypass enabled, tools run directly with the current user's permissions.",
  "无效的本地路径": "Invalid local path",
  "无效的打开方式": "Invalid open action",
  "只支持本机 file:// 链接": "Only local file:// links are supported",
  "只支持绝对本地路径": "Only absolute local paths are supported",
  "文件或目录不存在，或无法访问": "The file or folder does not exist or cannot be accessed",
  "只支持普通文件和目录": "Only regular files and folders are supported",
  "可执行文件不能通过对话链接直接打开": "Executable files cannot be opened from a conversation link",
  "系统打开器无法识别这个路径": "The system opener did not recognize this path",
  "系统缺少打开此文件所需的工具": "The system is missing the tool needed to open this file",
  "没有可用于打开此文件的程序，可右键选择打开所在目录": "No application can open this file; right-click to show it in its folder instead",
  "系统无法打开这个路径，可右键打开所在目录。{message}": "The system could not open this path. Right-click to show it in its folder. {message}",
  "系统打开器退出码 {code}": "The system opener exited with code {code}",
  "未找到 {command}": "{command} was not found",
  "纯文本": "plain text",
  "导出版本无效": "Invalid export version",
  "没有找到这一版文稿": "This version of the document was not found",
  "导出{format}": "Export {format}",
  "已取消导出": "Export cancelled",
  "已导出 {path}": "Exported {path}",
  "文稿": "Document",
});
