import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserWindow } from "electron";
import type { RuntimeMessage } from "../domain/runtime.js";
import { createDesktopSmokeState } from "./smoke-fixture.js";
import { DESKTOP_FRAME_CHANNEL, type DesktopBootstrap } from "./ipc-contract.js";

/** Real renderer exercise: snapshots follow a multi-tool turn through completion. */
export async function exerciseConversation(target: BrowserWindow, base: DesktopBootstrap, output: string): Promise<void> {
  const longPath = `/project/${"很长的项目目录-".repeat(30)}package.json`;
  const longCommand = `npm test -- conversation-regression --reporter=${"long-report-name-".repeat(30)}`;
  const messages: RuntimeMessage[] = [
    { role: "user", text: "检查项目配置并运行测试。" },
    {
      role: "assistant", text: "先查看项目入口。", thinking: "核对配置后再执行针对性测试。",
      toolCalls: [{ id: "conversation-read", name: "read", input: JSON.stringify({ path: longPath }, null, 2) }],
    },
    { role: "toolResult", text: '{"scripts":{"test":"tsx --test"}}', toolCallId: "conversation-read", toolName: "read" },
    {
      role: "assistant", text: "继续验证工具调用。", thinking: "确认失败信息也会保留。",
      toolCalls: [{ id: "conversation-shell", name: "shell", input: JSON.stringify({ command: longCommand, cwd: "/project" }, null, 2) }],
    },
  ];
  const publish = (running: boolean): void => {
    const state = createDesktopSmokeState(base.snapshot, false);
    const main = state.sessions["main"];
    if (!main) throw new Error("Missing smoke session");
    state.sessions = { ...state.sessions, main: { ...main, context: { tokens: 16_000, window: 200_000, estimated: true, triggerTokens: 100_000 }, usage: { ...main.usage, total: 280_000 }, messages: [...messages], messageOffset: 0, messageCount: messages.length, status: running ? "running" : "idle", queue: { steering: [], followUp: [] } } };
    state.approvals = {};
    target.webContents.send(DESKTOP_FRAME_CHANNEL, { version: 1, kind: "snapshot", snapshot: state, cursors: base.cursors });
  };
  const wait = async (condition: string): Promise<void> => {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      if (await target.webContents.executeJavaScript(condition)) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Conversation smoke failed: ${condition}`);
  };
  const capture = async (name: string): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 150));
    await writeFile(join(output, `desktop-process-${name}-1920x1080.png`), (await target.webContents.capturePage()).toPNG());
  };
  target.setContentSize(1_920, 1_080);
  await target.webContents.executeJavaScript(`(() => {
    document.querySelector('#session-search-close')?.click();
    document.querySelector('#article-close')?.click();
    document.querySelector('#approval-overlay')?.setAttribute('hidden', '');
    document.querySelector('#app-shell')?.removeAttribute('inert');
  })()`);
  publish(true);
  await wait(`document.querySelector('.process-details')?.open === true && document.querySelectorAll('.tool-call').length === 2`);
  await wait(`document.querySelector('.tool-call:last-child .tool-call-input')?.textContent.includes('conversation-regression')`);
  await capture("running");
  await wait(`document.querySelector('.tool-call:last-child details')?.open === false`);
  await target.webContents.executeJavaScript(`(async () => {
    const summary = document.querySelector('.tool-call:last-child summary');
    summary.click();
    summary.focus();
    summary.scrollIntoView({block: 'center'});
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    summary.dataset.probeTop = String(summary.getBoundingClientRect().top);
  })()`);
  messages.push({ role: "toolResult", text: "测试失败：fixture assertion", toolCallId: "conversation-shell", toolName: "shell", isError: true });
  publish(true);
  await wait(`document.querySelector('.tool-call-status.error')?.textContent === '失败'`);
  await wait(`(() => {
    const summary = document.querySelector('summary[data-probe-top]');
    return summary && document.activeElement === summary && summary.closest('details').open
      && Math.abs(summary.getBoundingClientRect().top - Number(summary.dataset.probeTop)) <= 2;
  })()`);
  await target.webContents.executeJavaScript(`(async () => {
    document.activeElement.blur();
    const transcript = document.querySelector('#transcript');
    transcript.scrollTop = transcript.scrollHeight;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  })()`);
  messages.push({ role: "assistant", text: "检查结束：已定位测试失败原因。", thinking: "整理结果并给出下一步。" });
  publish(false);
  await wait(`document.querySelector('.process-details')?.open === false && document.querySelector('#transcript')?.textContent.includes('检查结束')`);
  await wait(`document.querySelectorAll('.process-body .tool-call').length === 0`);
  await capture("collapsed");
  await wait(`document.querySelector('#usage-value')?.textContent === '≈16k' && document.querySelector('#total-usage-value')?.textContent === '280k'`);
  await target.webContents.executeJavaScript(`document.querySelector('.process-summary')?.click()`);
  await wait(`document.querySelectorAll('.tool-call').length === 2`);
  await target.webContents.executeJavaScript(`document.querySelector('.tool-call summary')?.click()`);
  await wait(`document.querySelector('.tool-call details')?.open === true`);
  publish(false);
  await wait(`document.querySelector('.process-details')?.open === true && document.querySelector('.tool-call details')?.open === true`);
  await wait(`document.querySelector('.tool-call-status.error')?.textContent === '失败'`);
  await wait(`Array.from(document.querySelectorAll('.tool-call')).every(card => {
    const summary = card.querySelector('summary').getBoundingClientRect();
    const name = card.querySelector('.tool-call-name').getBoundingClientRect();
    const target = card.querySelector('.tool-call-target').getBoundingClientRect();
    const status = card.querySelector('.tool-call-status').getBoundingClientRect();
    const input = card.querySelector('.tool-call-input');
    return name.right <= target.left && target.right <= status.left && status.right <= summary.right
      && input.scrollWidth <= input.clientWidth && card.scrollWidth <= card.clientWidth;
  })`);
  // Reasoning, a step's own words and tool cards keep a visible gap; the
  // reasoning box used to sit directly on the label of the reply below it.
  await wait(`(() => {
    const steps = Array.from(document.querySelector('.process-body')?.children ?? []).filter((node) => node.getClientRects().length > 0);
    const thoughts = Array.from(document.querySelectorAll('.process-body .settled-thinking'));
    return steps.length >= 4 && thoughts.length >= 2
      && steps.every((node, index) => index === 0 || node.getBoundingClientRect().top - steps[index - 1].getBoundingClientRect().bottom >= 8)
      && thoughts.every((box) => !box.nextElementSibling || box.nextElementSibling.getBoundingClientRect().top - box.getBoundingClientRect().bottom >= 8);
  })()`);
  // A title that fits is shown whole rather than cut to a fraction of itself.
  await wait(`(() => {
    const title = document.querySelector('#session-title');
    return Boolean(title?.textContent) && title.scrollWidth <= title.clientWidth;
  })()`);
  await capture("expanded");
  await target.webContents.executeJavaScript(`(() => {
    document.querySelector('.process-summary')?.click();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }));
    const input = document.querySelector('#session-search-input');
    input.value = 'conversation-regression';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await wait(`(() => {
    const mark = document.querySelector('mark.session-find-hit.current');
    return Boolean(mark && mark.closest('.process-details')?.open && mark.closest('.tool-call details')?.open && mark.getBoundingClientRect().height > 0);
  })()`);
  await wait(`document.documentElement.scrollWidth <= innerWidth && document.querySelector('#transcript').scrollWidth <= document.querySelector('#transcript').clientWidth`);
  await capture("search");
  await target.webContents.executeJavaScript(`document.querySelector('#session-search-close')?.click()`);
  await exerciseWheelReading(target, messages, publish, wait, capture);
  await writeFile(join(output, "desktop-process.json"), JSON.stringify({ viewport: [1920, 1080], activeExpanded: true, completedCollapsed: true, lazyBody: true, disclosureRetained: true, wheelReadingRetained: true, failureVisible: true, inputSearch: true, longInputsContained: true, summaryLabelsSeparated: true, stepsSpaced: true, titleWhole: true, overflow: false }, null, 2));
}

async function exerciseWheelReading(
  target: BrowserWindow,
  messages: RuntimeMessage[],
  publish: (running: boolean) => void,
  wait: (condition: string) => Promise<void>,
  capture: (name: string) => Promise<void>,
): Promise<void> {
  const { webContents } = target;
  const addTools = (prefix: string, start: number, end: number): void => {
    for (let step = start; step <= end; step += 1) {
      const id = `${prefix}-${step}`;
      messages.push(
        { role: "assistant", text: "", toolCalls: [{ id, name: "list", input: JSON.stringify({ path: `/project/${id}` }) }] },
        { role: "toolResult", text: "样例目录", toolCallId: id, toolName: "list" },
      );
    }
  };
  const group = "document.querySelector('.process-message[data-active=true]')";
  const running = "document.querySelector('#session-status').textContent === 'RUNNING'";
  const atTail = `(() => {
    const transcript = document.querySelector('#transcript');
    return transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop <= 24;
  })()`;
  const moveToTail = async (): Promise<void> => {
    await webContents.executeJavaScript(`(() => {
      const transcript = document.querySelector('#transcript');
      transcript.scrollTop = transcript.scrollHeight;
      document.querySelector('#composer-input').focus({ preventScroll: true });
    })()`);
    await wait(atTail);
  };

  messages.push({ role: "user", text: "读取之前的归档。" }, {
    role: "assistant",
    text: Array.from({ length: 42 }, (_, index) => `归档记录 ${index + 1}，用于验证当前阅读位置。`).join("\n\n"),
  }, { role: "user", text: "连续检查样例目录。" });
  addTools("wheel-reading", 1, 26);
  publish(true);
  await wait(running);
  await moveToTail();
  await wait(`${group}?.querySelectorAll('.tool-call').length === 26`);
  await moveToTail();
  const point = await webContents.executeJavaScript(`(() => {
    const box = document.querySelector('#transcript').getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  })()`) as { x: number; y: number };
  webContents.debugger.attach("1.3");
  try {
    await webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type: "mouseWheel", ...point, deltaX: 0, deltaY: -350 });
  } finally {
    webContents.debugger.detach();
  }
  await wait(`!${atTail}`);
  const markReader = `(() => {
    const transcript = document.querySelector('#transcript');
    const bounds = transcript.getBoundingClientRect();
    const process = ${group};
    const anchor = [...process.querySelectorAll('.tool-call')].find(card => {
      const box = card.getBoundingClientRect();
      return box.top >= bounds.top + 80 && box.bottom <= bounds.bottom - 20;
    });
    if (transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop < 200 || !anchor
      || document.activeElement.id !== 'composer-input' || !document.getSelection().isCollapsed) return false;
    anchor.dataset.wheelReadingAnchor = String(anchor.getBoundingClientRect().top);
    transcript.dataset.wheelReadingTop = String(transcript.scrollTop);
    return true;
  })()`;
  await wait(markReader);
  await capture("wheel-reading-running");
  const preserved = `(() => {
    const transcript = document.querySelector('#transcript');
    const anchor = transcript.querySelector('[data-wheel-reading-anchor]');
    return Boolean(anchor?.closest('.process-details')?.open)
      && Math.abs(anchor.getBoundingClientRect().top - Number(anchor.dataset.wheelReadingAnchor)) <= 2
      && Math.abs(transcript.scrollTop - Number(transcript.dataset.wheelReadingTop)) <= 2;
  })()`;
  addTools("wheel-reading", 27, 28);
  publish(true);
  const diagnose = `(() => {
    const t = document.querySelector('#transcript');
    const a = t.querySelector('[data-wheel-reading-anchor]');
    const g = document.querySelector('.process-message[data-active=true]');
    const marked = [...document.querySelectorAll('.tool-call')].find((n) => n.textContent.includes(t.dataset.wheelReadingLabel || '\\u0000'));
    return JSON.stringify({ count: g ? g.querySelectorAll('.tool-call').length : null,
      groups: document.querySelectorAll('.process-message').length, activeGroups: document.querySelectorAll('.process-message[data-active=true]').length,
      anchor: Boolean(a), sameLabelCard: Boolean(marked), sameLabelDelta: marked ? marked.getBoundingClientRect().top - Number(t.dataset.wheelReadingAnchorTop) : null,
      anchorDelta: a ? a.getBoundingClientRect().top - Number(a.dataset.wheelReadingAnchor) : null,
      scrollDelta: t.scrollTop - Number(t.dataset.wheelReadingTop), open: a ? a.closest('.process-details')?.open : null,
      scrollTop: t.scrollTop, scrollHeight: t.scrollHeight, client: t.clientHeight,
      keys: [...t.querySelectorAll('[data-virtual-key]')].map((n) => n.dataset.virtualKey + '@' + Math.round(n.getBoundingClientRect().top) + '+' + n.offsetHeight),
      spacers: [...t.children].filter((n) => !n.dataset.virtualKey).map((n) => n.className + ':' + n.offsetHeight),
      focus: document.activeElement && (document.activeElement.id || document.activeElement.className) });
  })()`;
  await webContents.executeJavaScript(`(() => { const t = document.querySelector('#transcript'); const a = t.querySelector('[data-wheel-reading-anchor]'); t.dataset.wheelReadingLabel = a.querySelector('.tool-call-target')?.textContent ?? ''; t.dataset.wheelReadingAnchorTop = a.dataset.wheelReadingAnchor; })()`);
  const trace: string[] = [String(await webContents.executeJavaScript(diagnose))];
  const tracer = setInterval(() => { void webContents.executeJavaScript(diagnose).then((value) => trace.push(String(value)), () => undefined); }, 150);
  try {
    await wait(`${group}?.querySelectorAll('.tool-call').length === 28 && ${preserved}`);
  } finally {
    clearInterval(tracer);
    await writeFile(join(output, "wheel-trace.json"), `[${trace.join(",\n")}]`);
  }
  messages.push({ role: "assistant", text: "滚轮阅读用例已完成。" });
  publish(false);
  await wait(`document.querySelector('#session-status').textContent === 'IDLE' && ${preserved}`);
  await capture("wheel-reading-settled");

  await moveToTail();
  messages.push({ role: "user", text: "留在底部等待检查结论。" });
  addTools("wheel-tail", 1, 26);
  publish(true);
  await wait(running);
  await moveToTail();
  await wait(`${group}?.querySelectorAll('.tool-call').length === 26 && ${atTail}`);
  messages.push({ role: "assistant", text: "底部阅读用例已完成。" });
  publish(false);
  await wait(`(() => {
    const transcript = document.querySelector('#transcript');
    const last = [...transcript.querySelectorAll('.process-details')].at(-1);
    return last?.open === false && transcript.textContent.includes('底部阅读用例已完成') && ${atTail};
  })()`);
  await capture("wheel-follow-tail");
}
