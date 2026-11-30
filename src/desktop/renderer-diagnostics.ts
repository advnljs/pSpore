import type { BrowserWindow } from "electron";

/**
 * Renderer-side failures otherwise surface only as a bare wait timeout, which
 * says nothing about the cause. Buffering console output and load failures lets
 * a timeout report what the renderer actually did.
 */
const rendererDiagnostics: string[] = [];

export function captureRendererDiagnostics(target: BrowserWindow): void {
  const record = (line: string) => {
    rendererDiagnostics.push(line);
    // Keep the buffer bounded; the earliest lines explain a failed startup.
    if (rendererDiagnostics.length > 200) rendererDiagnostics.shift();
  };
  target.webContents.on("console-message", (_event, level, message, line, source) => {
    record(`console[${level}] ${message} (${source}:${line})`);
  });
  target.webContents.on("did-fail-load", (_event, code, description) => {
    record(`did-fail-load ${code} ${description}`);
  });
  target.webContents.on("preload-error", (_event, preload, error) => {
    record(`preload-error ${preload}: ${error.message}`);
  });
  target.webContents.on("render-process-gone", (_event, details) => {
    record(`render-process-gone ${details.reason} exit=${String(details.exitCode)}`);
  });
}

export async function waitForRenderer(target: BrowserWindow, expression: string, timeoutMs: number): Promise<void> {
  try {
    await waitFor(async () => Boolean(await target.webContents.executeJavaScript(expression)), timeoutMs);
  } catch (error) {
    const detail = rendererDiagnostics.length > 0
      ? `\nRenderer diagnostics:\n  ${rendererDiagnostics.join("\n  ")}`
      : "\nRenderer diagnostics: none captured";
    throw new Error(`${error instanceof Error ? error.message : String(error)} while waiting for: ${expression}${detail}`);
  }
}

export async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out after ${timeoutMs}ms`);
}

export async function runDesktopSmokeStep<T>(enabled: boolean, label: string, run: () => Promise<T>): Promise<T> {
  if (!enabled) return run();
  const started = performance.now();
  process.stdout.write(`[${new Date().toISOString()}] START ${label}\n`);
  try {
    const result = await run();
    process.stdout.write(`[${new Date().toISOString()}] DONE ${label} (${Math.round(performance.now() - started)} ms)\n`);
    return result;
  } catch (error) {
    process.stderr.write(`[${new Date().toISOString()}] FAILED ${label} (${Math.round(performance.now() - started)} ms)\n`);
    throw error;
  }
}
