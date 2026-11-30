import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserWindow } from "electron";
import type { DaemonBridge } from "./daemon-bridge.js";
import { waitForRenderer } from "./renderer-diagnostics.js";

/** Exercise the packaged renderer with an isolated profile and app-scoped input. */
export async function runWindowsSmoke(target: BrowserWindow, bridge: DaemonBridge, directory: string): Promise<void> {
  const contents = target.webContents;
  target.focus();
  contents.focus();
  await waitForRenderer(target, "document.documentElement.dataset.connection === 'connected'", 20_000);
  const probe: { width: number; height: number; hasPreload: boolean; hasNode: boolean; hasHorizontalOverflow: boolean } =
    await contents.executeJavaScript(`({
    width: innerWidth,
    height: innerHeight,
    hasPreload: typeof window.pspore?.bootstrap === 'function',
    hasNode: typeof process !== 'undefined' || typeof require !== 'undefined',
    hasHorizontalOverflow: document.documentElement.scrollWidth > innerWidth,
  })`);
  const instance = bridge.bootstrap().snapshot?.daemon.instanceId;
  if (!instance || !probe.hasPreload || probe.hasNode || probe.hasHorizontalOverflow || probe.width !== 1_920 || probe.height !== 1_080) {
    throw new Error(`Packaged renderer did not match the isolated 1920×1080 workspace: ${JSON.stringify(probe)}`);
  }
  await writeFile(join(directory, "windows-ready.json"), JSON.stringify({ instance }), { mode: 0o600 });

  // The terminal creates this session through the actual Agent connection.
  await waitForRenderer(target, "document.querySelector('#session-list')?.textContent.includes('Portable package smoke')", 55_000);
  await click(target, "#settings-button");
  await waitForRenderer(target, "document.querySelector('#settings-overlay')?.hidden === false", 5_000);
  const settings = await contents.capturePage();
  await writeFile(join(directory, "windows-settings.png"), settings.toPNG());
  await click(target, "#settings-close");
  await waitForRenderer(target, "document.querySelector('#settings-overlay')?.hidden === true", 5_000);

  await click(target, "#composer-input");
  await contents.insertText("Portable Windows draft");
  await waitForRenderer(target, "document.querySelector('#composer-input')?.value === 'Portable Windows draft'", 5_000);
  contents.sendInputEvent({ type: "keyDown", keyCode: "Backspace" });
  contents.sendInputEvent({ type: "keyUp", keyCode: "Backspace" });
  await waitForRenderer(target, "document.querySelector('#composer-input')?.value === 'Portable Windows draf'", 5_000);
  const workspace = await contents.capturePage();
  await writeFile(join(directory, "windows-workspace.png"), workspace.toPNG());
  await writeFile(join(directory, "windows-desktop.json"), JSON.stringify({ ...probe, instance, images: {
    settings: settings.getSize(), workspace: workspace.getSize(),
  } }, null, 2));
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
