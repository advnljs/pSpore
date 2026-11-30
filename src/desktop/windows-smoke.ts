import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserWindow, NativeImage, Rectangle, WebContents } from "electron";
import type { DaemonBridge } from "./daemon-bridge.js";
import { runDesktopSmokeStep, waitFor, waitForRenderer } from "./renderer-diagnostics.js";

const COMPOSER_STATE = `(() => {
  const element = document.querySelector('#composer-input');
  const input = element instanceof HTMLTextAreaElement ? element : null;
  const bounds = input?.getBoundingClientRect();
  const center = bounds ? { x: Math.round(bounds.x + bounds.width / 2), y: Math.round(bounds.y + bounds.height / 2) } : null;
  const hit = center && document.elementFromPoint(center.x, center.y);
  const describe = (element) => element ? { tag: element.tagName, id: element.id } : null;
  const documentFocused = document.hasFocus();
  const disabled = input?.disabled ?? null;
  const readOnly = input?.readOnly ?? null;
  const inert = Boolean(input?.closest('[inert]'));
  return {
    documentFocused,
    activeElement: describe(document.activeElement),
    center,
    centerHit: describe(hit),
    textRegion: bounds && { x: Math.floor(bounds.x) + 8, y: Math.floor(bounds.y) + 3,
      width: Math.min(260, Math.floor(bounds.width) - 12), height: Math.min(30, Math.floor(bounds.height) - 6) },
    valueLength: input?.value.length ?? null,
    disabled,
    readOnly,
    inert,
    clickable: Boolean(documentFocused && input && hit === input && !disabled && !readOnly && !inert),
    focused: Boolean(documentFocused && input && input === document.activeElement),
  };
})()`;

/** Exercise the packaged renderer with an isolated profile and app-scoped input. */
export async function runWindowsSmoke(
  target: BrowserWindow,
  bridge: DaemonBridge,
  directory: string,
  timeoutScale: number,
): Promise<void> {
  const contents = target.webContents;
  const step = <T>(label: string, run: () => Promise<T>) => runDesktopSmokeStep(true, label, run);
  const waitForState = (condition: string, timeoutMs: number) => waitForRenderer(target, condition, timeoutMs * timeoutScale);
  const waitForDraft = (expected: string) => waitFor(() => contents.executeJavaScript(
    `document.querySelector('#composer-input')?.value === ${JSON.stringify(expected)}`,
  ), 5_000 * timeoutScale);
  const composerStep = <T>(label: string, run: () => Promise<T>) => step(label, async () => {
    try {
      return await run();
    } catch (error) {
      const state = await contents.executeJavaScript(COMPOSER_STATE).catch(() => null);
      throw new Error(`${error instanceof Error ? error.message : String(error)}\nComposer state: ${JSON.stringify(state)}`);
    }
  });
  target.focus();
  contents.focus();
  await step("Wait for the renderer to connect to the Agent", () =>
    waitForState("document.documentElement.dataset.connection === 'connected'", 20_000));
  const probe: { width: number; height: number; hasPreload: boolean; hasNode: boolean; hasHorizontalOverflow: boolean } =
    await step("Measure the workspace viewport", () => contents.executeJavaScript(`({
    width: innerWidth,
    height: innerHeight,
    hasPreload: typeof window.pspore?.bootstrap === 'function',
    hasNode: typeof process !== 'undefined' || typeof require !== 'undefined',
    hasHorizontalOverflow: document.documentElement.scrollWidth > innerWidth,
  })`));
  const instance = bridge.bootstrap().snapshot?.daemon.instanceId;
  if (!instance || !probe.hasPreload || probe.hasNode || probe.hasHorizontalOverflow || probe.width !== 1_920 || probe.height !== 1_080) {
    throw new Error(`Packaged renderer did not match the isolated 1920×1080 workspace: ${JSON.stringify(probe)}`);
  }
  await writeFile(join(directory, "windows-ready.json"), JSON.stringify({ instance }), { mode: 0o600 });

  // The terminal creates this session through the actual Agent connection.
  await step("Wait for the CLI-created session to appear", () =>
    waitForState("document.querySelector('#session-list')?.textContent.includes('Portable package smoke')", 55_000));
  const settings = await step("Open and capture Settings", async () => {
    const before = await capturePainted(contents, 5_000 * timeoutScale);
    await click(target, "#settings-button");
    await waitForState(`(() => {
      const overlay = document.querySelector('#settings-overlay');
      const dialog = document.querySelector('.settings-dialog');
      const close = document.querySelector('#settings-close');
      const save = document.querySelector('#settings-save');
      if (!overlay || overlay.hidden || !dialog || !close || close.disabled || document.activeElement !== close) return false;
      if (!(save instanceof HTMLButtonElement) || save.disabled) return false;
      const bounds = close.getBoundingClientRect();
      return Number(getComputedStyle(overlay).opacity) >= 0.99 && Number(getComputedStyle(dialog).opacity) >= 0.99
        && close.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
    })()`, 5_000);
    const dialog: Rectangle = await contents.executeJavaScript(`(() => {
      const { x, y, width, height } = document.querySelector('.settings-dialog').getBoundingClientRect();
      return { x: Math.ceil(x) + 8, y: Math.ceil(y) + 8, width: Math.floor(width) - 16, height: Math.min(120, Math.floor(height) - 16) };
    })()`);
    const backdrop = { x: 8, y: 8, width: 48, height: 28 };
    const capture = await capturePainted(contents, 5_000 * timeoutScale,
      (image) => pixelsChanged(before, image, dialog) && pixelsChanged(before, image, backdrop));
    await writeFile(join(directory, "windows-settings.png"), capture.toPNG());
    return capture;
  });
  await composerStep("Close Settings", async () => {
    await click(target, "#settings-close");
    // With reduced motion, the overlay can hide before the renderer returns focus.
    await waitForState("document.querySelector('#settings-overlay')?.hidden === true && document.activeElement === document.querySelector('#settings-button')", 5_000);
  });

  const draft = await composerStep("Type a composer draft", async () => {
    target.focus();
    contents.focus();
    await waitForState(`${COMPOSER_STATE}.clickable`, 5_000);
    await click(target, "#composer-input");
    await waitForState(`${COMPOSER_STATE}.focused`, 5_000);
    await waitForDraft("");
    const region: Rectangle = await contents.executeJavaScript(`${COMPOSER_STATE}.textRegion`);
    const empty = await capturePainted(contents, 5_000 * timeoutScale);
    await contents.insertText("Portable Windows draft");
    await waitForDraft("Portable Windows draft");
    const full = await capturePainted(contents, 5_000 * timeoutScale, (image) => pixelsChanged(empty, image, region));
    return { empty, full, region };
  });
  await composerStep("Verify Backspace in the composer", async () => {
    await waitForState(`${COMPOSER_STATE}.focused`, 5_000);
    contents.sendInputEvent({ type: "keyDown", keyCode: "Backspace" });
    contents.sendInputEvent({ type: "keyUp", keyCode: "Backspace" });
    await waitForDraft("Portable Windows draf");
  });
  await step("Capture the workspace and write the desktop report", async () => {
    const workspace = await capturePainted(contents, 5_000 * timeoutScale,
      (image) => pixelsChanged(draft.full, image, draft.region) && pixelsChanged(draft.empty, image, draft.region));
    await writeFile(join(directory, "windows-workspace.png"), workspace.toPNG());
    await writeFile(join(directory, "windows-desktop.json"), JSON.stringify({ ...probe, instance, images: {
      settings: settings.getSize(), workspace: workspace.getSize(),
    } }, null, 2));
  });
}

async function capturePainted(
  contents: WebContents,
  timeoutMs: number,
  matches: (image: NativeImage) => boolean = () => true,
): Promise<NativeImage> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${timeoutMs}ms waiting for the expected rendered frame`)), timeoutMs);
  });
  try {
    return await Promise.race([deadline, (async () => {
      await contents.executeJavaScript("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))");
      let capture: NativeImage | undefined;
      await waitFor(async () => {
        const image = await contents.capturePage();
        if (image.isEmpty() || !matches(image)) return false;
        capture = image;
        return true;
      }, timeoutMs);
      if (!capture) throw new Error("No matching frame was captured");
      return capture;
    })()]);
  } finally {
    clearTimeout(timer);
  }
}

function pixelsChanged(before: NativeImage, after: NativeImage, region: Rectangle): boolean {
  const original = before.crop(region);
  const current = after.crop(region);
  return !original.isEmpty() && !current.isEmpty() && !original.toBitmap().equals(current.toBitmap());
}

async function click(target: BrowserWindow, selector: string): Promise<void> {
  const contents = target.webContents;
  const point: { x: number; y: number } = await contents.executeJavaScript(`(() => {
    const { x, y, width, height } = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
  })()`);
  contents.sendInputEvent({ ...point, type: "mouseDown", button: "left", clickCount: 1 });
  contents.sendInputEvent({ ...point, type: "mouseUp", button: "left", clickCount: 1 });
}
