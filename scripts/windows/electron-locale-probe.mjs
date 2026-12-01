// Run with the extracted package's embedded Node. The Electron fixture uses
// the same executable and data without touching the portable app or its home.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, link, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

assert.equal(process.platform, "win32");
assert.equal(process.argv.length, 3, "Pass the extracted pSpore directory.");
const installation = await realpath(process.argv[2]);
const enabled = ["en-GB", "en-US", "zh-CN", "zh-TW"];
const fixture = await mkdtemp(join(dirname(installation), "locale-"));
const exec = promisify(execFile);
const main = `
  const { app, BrowserWindow } = require('electron');
  const { writeFileSync } = require('node:fs');
  app.disableHardwareAcceleration();
  app.whenReady().then(async () => {
    const window = new BrowserWindow({ show: false });
    await window.loadURL('data:text/html;charset=utf-8,%3Cinput%20required%3E');
    const validationMessage = await window.webContents.executeJavaScript('document.querySelector("input").validationMessage');
    writeFileSync(process.env.PSPORE_LOCALE_QA_RESULT, JSON.stringify({
      appLocale: app.getLocale(),
      systemLanguages: app.getPreferredSystemLanguages(),
      validationMessage,
    }));
    window.destroy();
    app.exit(0);
  }).catch((error) => {
    console.error(error);
    app.exit(1);
  });
`;

try {
  const packaged = join(fixture, "resources", "app");
  await mkdir(packaged, { recursive: true });
  // The fixture is a sibling on the same volume. Hard links avoid copying the
  // executable, ICU, and shared Chromium data for each locale test.
  for (const file of await readdir(installation, { withFileTypes: true })) {
    if (file.isFile()) await link(join(installation, file.name), join(fixture, file.name));
  }
  await cp(join(installation, "locales"), join(fixture, "locales"), { recursive: true });
  assert.deepEqual((await readdir(join(fixture, "locales"))).sort(), enabled.map((locale) => `${locale}.pak`));
  await writeFile(join(packaged, "package.json"), JSON.stringify({ name: "portable-locale-probe", main: "main.cjs" }));
  await writeFile(join(packaged, "main.cjs"), main);

  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(electron_run_as_node|node_options|node_path)$/i.test(key)));
  const results = {};
  for (const requested of [...enabled, "fr-FR"]) {
    const report = join(fixture, `${requested}.json`);
    try {
      await exec(join(fixture, "pSpore.exe"), [`--lang=${requested}`, `--user-data-dir=${join(fixture, requested)}`], {
        cwd: fixture,
        env: { ...env, PSPORE_LOCALE_QA_RESULT: report },
        timeout: 20_000,
        windowsHide: true,
      });
    } catch (error) {
      throw new Error(`Electron did not complete the ${requested} locale probe: ${error.message}`, { cause: error });
    }
    results[requested] = JSON.parse(await readFile(report, "utf8"));
    assert.ok(results[requested].validationMessage, `Chromium returned an empty validation message for ${requested}`);
    if (enabled.includes(requested)) assert.equal(results[requested].appLocale, requested);
  }
  for (const language of ["en-GB", "en-US"]) assert.match(results[language].validationMessage, /please\b/i);
  for (const language of ["zh-CN", "zh-TW"]) assert.match(results[language].validationMessage, /\p{Script=Han}/u);
  assert.notEqual(results["zh-CN"].validationMessage, results["zh-TW"].validationMessage);
  const fallback = results["fr-FR"];
  // Chromium can report the requested system locale even while its UI
  // resources fall back to an installed translation.
  fallback.displayedLike = enabled.filter(locale => results[locale].validationMessage === fallback.validationMessage);
  assert.ok(fallback.displayedLike.length, `Unexpected Chromium fallback text: ${fallback.validationMessage}`);
  console.log(JSON.stringify(results, null, 2));
} finally {
  await rm(fixture, { recursive: true, force: true, maxRetries: 4 });
}
