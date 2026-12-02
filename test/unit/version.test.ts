import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PSPORE_VERSION } from "../../src/version.js";

test("release version stays aligned across source and package manifests", async () => {
  const packageManifest = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8")) as {
    version?: unknown;
  };
  const lockManifest = JSON.parse(await readFile(new URL("../../package-lock.json", import.meta.url), "utf8")) as {
    version?: unknown;
    packages?: Record<string, { version?: unknown }>;
  };

  assert.equal(packageManifest.version, PSPORE_VERSION);
  assert.equal(lockManifest.version, PSPORE_VERSION);
  assert.equal(lockManifest.packages?.[""]?.version, PSPORE_VERSION);
});

test("release validates the remote annotated tag instead of checkout's peeled ref", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8");
  assert.match(workflow, /git ls-remote --tags origin "\$TAG_REF"/);
  assert.match(workflow, /git ls-remote --tags origin "\$\{TAG_REF\}\^\{\}"/);
  assert.match(workflow, /REMOTE_PEELED_COMMIT.*GITHUB_SHA/);
  assert.doesNotMatch(workflow, /git cat-file -t "refs\/tags\/\$\{GITHUB_REF_NAME\}"/);
});

test("ARM packaging runs natively against a glibc 2.31 baseline without touching Releases", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/package-arm64.yml", import.meta.url), "utf8");
  const smokeHarness = await readFile(new URL("../../scripts/electron-smoke.mjs", import.meta.url), "utf8");

  assert.match(workflow, /runs-on: ubuntu-24\.04-arm/);
  assert.match(workflow, /image: ubuntu:20\.04/);
  // In a container the runner picks `sh`, not bash. Both the version guard and
  // the release upload in this job are written in bash, and under dash one
  // failed open while the other aborted the release.
  assert.match(workflow, /defaults:\n      run:\n        shell: bash/);
  assert.match(workflow, /getconf GNU_LIBC_VERSION\)" = "glibc 2\.31"/);
  assert.match(workflow, /node node_modules\/electron\/install\.js/);
  assert.match(workflow, /PSPORE_ELECTRON_NO_SANDBOX=1/);
  assert.match(workflow, /PSPORE_ELECTRON_SMOKE_TIMEOUT_MS=180000/);
  assert.match(workflow, /XDG_CACHE_HOME=\/home\/pspore-builder\/\.cache/);
  assert.match(workflow, /dbus-run-session -- npm run test:electron/);
  assert.match(workflow, /npm run test:electron/);
  assert.match(workflow, /scripts\/package-desktop\.sh "\$VERSION" arm64/);
  assert.match(workflow, /actions\/upload-artifact@v\d+/);
  // A preview build must never touch a release. It may upload assets, but only
  // when the release workflow hands it a tag, and it never creates one itself.
  assert.doesNotMatch(workflow, /gh release create/);
  assert.match(workflow, /if: inputs\.release_tag != ''\n(?:.*\n)*?.*gh release upload/);
  // The runner's `gh` is not on the container's PATH, so the upload has to
  // bring its own, at a pinned version — a release must not change because an
  // upstream tool moved.
  assert.match(workflow, /GH_CLI_VERSION: \d+\.\d+\.\d+/);
  assert.ok(
    workflow.indexOf("install -m 0755") < workflow.indexOf("gh release upload"),
    "the GitHub CLI must be installed before the step that uses it",
  );
  assert.match(smokeHarness, /PSPORE_ELECTRON_NO_SANDBOX/);
  assert.match(smokeHarness, /PSPORE_ELECTRON_SMOKE_TIMEOUT_MS/);
  assert.match(smokeHarness, /"--no-sandbox"/);
  assert.match(smokeHarness, /"--disable-dev-shm-usage"/);
  assert.match(smokeHarness, /external output:/);
});

test("release publishes a draft only after all platforms verify, without build artifacts", async () => {
  const workflow = await readFile(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8");
  const arm = await readFile(new URL("../../.github/workflows/package-arm64.yml", import.meta.url), "utf8");
  const windows = await readFile(new URL("../../.github/workflows/build-windows.yml", import.meta.url), "utf8");

  assert.match(workflow, /uses: \.\/\.github\/workflows\/package-arm64\.yml/);
  assert.match(workflow, /expected_version: \$\{\{ needs\.validate-release\.outputs\.version \}\}/);
  // Assets go straight onto a draft. Actions storage is a metered 500 MB, and
  // routing a release of this size through it filled the quota and then failed
  // every later release until the artifacts were purged by hand.
  assert.doesNotMatch(workflow, /upload-artifact|download-artifact|release-assets-/);
  assert.match(workflow, /gh release create "\$\{GITHUB_REF_NAME\}" --draft/);
  assert.match(workflow, /gh release upload "\$\{GITHUB_REF_NAME\}"/);
  assert.match(arm, /gh release upload "\$TAG"/);
  assert.match(arm, /if: inputs\.release_tag != ''/);
  // The preview path still uses an artifact; only the release path changed. That
  // upload is non-fatal on purpose: a full artifact store once failed an ARM64
  // run whose build and smoke had both passed, and that failure blocked the
  // release waiting on it.
  assert.match(
    arm,
    /if: inputs\.release_tag == ''\n        continue-on-error: true\n        uses: actions\/upload-artifact/,
  );

  for (const target of ["linux-x64", "linux-arm64", "windows-x64"]) {
    assert.ok(workflow.includes(`${target}-pspore-desktop-\${VERSION}-overlay.zip`), `release must verify the ${target} overlay`);
  }
  assert.match(windows, /verify-archives\.py[\s\S]*覆盖升级\.cmd[\s\S]*gh release upload/);
  assert.match(windows, /"\$base-overlay\.zip\.sha256"/);
  for (const [uploadWorkflow, expectedFiles] of [[workflow, 6], [arm, 6], [windows, 4]] as const) {
    const assetArguments = uploadWorkflow.match(/gh release upload[^\n]*\n((?:[ \t]+"[^"\n]+"[^\n]*\n)+)/)?.[1];
    assert.ok(assetArguments, "expected a literal upload manifest");
    assert.equal(assetArguments.trim().split("\n").length, expectedFiles);
    assert.ok(!assetArguments.includes("#"), "a display label would hide the OS-architecture filename");
  }
  for (const heading of ["Linux ARM64 (Kylin V10)", "Linux x64 (x86_64)", "Windows x64 (Windows 10)"]) {
    assert.ok(workflow.includes("### " + heading));
  }
  // Nothing is visible until every checksum has been checked against the bytes
  // that will publish, which is what undrafting then makes public.
  assert.match(workflow, /needs:[\s\S]*package-x64[\s\S]*package-arm64[\s\S]*package-windows[\s\S]*sha256sum --check[\s\S]*gh release edit "\$TAG"[\s\S]*--draft=false/);
});
