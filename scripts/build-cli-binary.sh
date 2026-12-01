#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

DIST_DIR="$REPO_ROOT/release-dist"
VERSION="${1:-}"
REQUESTED_ARCH="${2:-}"

if ! command -v node >/dev/null; then
  echo "Error: node >= 24 is required"
  exit 1
fi
NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [[ "$NODE_MAJOR" -lt 24 ]]; then
  echo "Error: node >= 24 is required (found $(node -v))"
  exit 1
fi
NODE_ARCH="$(node -p "process.arch")"
ARCH="${REQUESTED_ARCH:-$NODE_ARCH}"
case "$ARCH" in
  x64|arm64) ;;
  *)
    echo "Error: unsupported Linux architecture ${ARCH}; expected x64 or arm64"
    exit 1
    ;;
esac
if [[ "$NODE_ARCH" != "$ARCH" ]]; then
  echo "Error: standalone CLI requires a native ${ARCH} Node.js runtime (current architecture: ${NODE_ARCH})"
  exit 1
fi
if [[ -z "$VERSION" ]]; then
  VERSION="$(node -p "require('./package.json').version")"
fi
BINARY_NAME="linux-${ARCH}-pspore-${VERSION}"
if [[ ! -f "$REPO_ROOT/dist/cli/main.js" ]]; then
  echo "Error: dist/cli/main.js is missing. Run 'npm run build' first."
  exit 1
fi

mkdir -p "$DIST_DIR"
rm -f "$DIST_DIR/$BINARY_NAME" \
  "$DIST_DIR/$BINARY_NAME.sha256" \
  "$DIST_DIR/pspore-bundle.cjs" "$DIST_DIR/pspore.blob" "$DIST_DIR/sea-config.json" "$DIST_DIR/daemon-build-id.txt"

# ─── Bundle with esbuild ──────────────────────────────────────────
echo "--- Bundling CLI with esbuild (CJS for SEA)"
# Node's CommonJS SEA gives the injected script the executable's filename.
# Let esbuild replace import.meta in both eager and lazy modules as it bundles.
SEA_IMPORT_META=$(cat <<'JS'
const __psporeSeaUrl = require("node:url").pathToFileURL(__filename).href;
const __psporeSeaImportMeta = {
  url: __psporeSeaUrl,
  resolve: (specifier) => new URL(specifier, __psporeSeaUrl).href,
};
JS
)
npx --yes esbuild dist/cli/main.js \
  --bundle \
  --platform=node \
  --target=node24 \
  --format=cjs \
  --outfile="$DIST_DIR/pspore-bundle.cjs" \
  --external:electron \
  --define:import.meta=__psporeSeaImportMeta \
  --banner:js="$SEA_IMPORT_META"

# ─── Generate SEA blob ────────────────────────────────────────────
echo "--- Generating Node SEA blob"
node --input-type=module - "$DIST_DIR" <<'JS'
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { javascriptDaemonBuildId, SEA_DAEMON_BUILD_ASSET } from "./dist/service/daemon-build-id.js";

const output = process.argv[2];
const build = await javascriptDaemonBuildId("dist");
if (!build) throw new Error("Could not determine the build identity of dist");
const identity = join(output, "daemon-build-id.txt");
await writeFile(identity, build);
await writeFile(join(output, "sea-config.json"), JSON.stringify({
  main: join(output, "pspore-bundle.cjs"),
  output: join(output, "pspore.blob"),
  disableExperimentalSEAWarning: true,
  useSnapshot: false,
  useCodeCache: true,
  assets: { [SEA_DAEMON_BUILD_ASSET]: identity },
}));
JS

node --experimental-sea-config "$DIST_DIR/sea-config.json"

# ─── Inject into node binary ─────────────────────────────────────
echo "--- Injecting SEA blob into node binary"
cp "$(command -v node)" "$DIST_DIR/$BINARY_NAME"
chmod 755 "$DIST_DIR/$BINARY_NAME"

npx --yes postject "$DIST_DIR/$BINARY_NAME" NODE_SEA_BLOB "$DIST_DIR/pspore.blob" \
  --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2

# ─── Verify binary ───────────────────────────────────────────────
echo "--- Verifying binary"
VOUT=$("$DIST_DIR/$BINARY_NAME" version 2>&1) || {
  echo "Error: binary failed to run 'version' command"
  echo "$VOUT"
  exit 1
}
echo "    $VOUT"

HOUT=$("$DIST_DIR/$BINARY_NAME" --help 2>&1) || {
  echo "Error: binary failed to run '--help'"
  exit 1
}
echo "    --help: OK ($(echo "$HOUT" | wc -l) lines)"
node "$REPO_ROOT/scripts/standalone-cli-smoke.mjs" "$DIST_DIR/$BINARY_NAME"

(
  cd "$DIST_DIR"
  sha256sum "$BINARY_NAME" > "$BINARY_NAME.sha256"
)

rm -f "$DIST_DIR/pspore-bundle.cjs" "$DIST_DIR/pspore.blob" "$DIST_DIR/sea-config.json" "$DIST_DIR/daemon-build-id.txt"

echo "--- Binary ready: $DIST_DIR/$BINARY_NAME ($(du -h "$DIST_DIR/$BINARY_NAME" | cut -f1))"
