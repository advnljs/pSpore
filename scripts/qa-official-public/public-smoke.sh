#!/usr/bin/env bash
set -euo pipefail

record=$(cd "$(dirname "$0")" && pwd)
case "$(uname -m)" in
  x86_64) arch=x64 ;;
  aarch64) arch=arm64 ;;
  *) printf '%s\n' 'Unsupported Linux architecture' >&2; exit 1 ;;
esac
[[ "$arch" == "${PSPORE_QA_ARCH:?Set the expected runner architecture}" ]]
stage=$(mktemp -d /tmp/p66.XXXXXXXX)
out="$GITHUB_WORKSPACE/official-linux-evidence"
old=linux-$arch-pspore-desktop-0.1.65
new=linux-$arch-pspore-desktop-0.1.66
standalone=linux-$arch-pspore-0.1.66
mkdir -p "$out" "$stage/packages" "$stage/full" "$stage/upgraded"
trap 'rm -rf "$stage"' EXIT

fetch_asset() {
  local tag=$1 name=$2
  gh release download "$tag" --dir "$stage/packages" --pattern "$name" --pattern "$name.sha256"
  (cd "$stage/packages" && sha256sum --check "$name.sha256") | tee -a "$out/downloads.txt"
}
fetch_asset v0.1.65 "$old.zip"
fetch_asset v0.1.66 "$new.zip"
fetch_asset v0.1.66 "$new-overlay.zip"
fetch_asset v0.1.66 "$standalone"
chmod +x "$stage/packages/$standalone"
"$stage/packages/$standalone" --home "$stage/standalone-home" version | tee "$out/standalone-version.txt"
grep -Eq '^pSpore 0\.1\.66\b' "$out/standalone-version.txt"
unzip -q "$stage/packages/$old.zip" -d "$stage/upgraded"
unzip -q "$stage/packages/$new.zip" -d "$stage/full"
unzip -q "$stage/packages/$new-overlay.zip" -d "$stage/overlay"
old_app="$stage/upgraded/$old"
new_app="$stage/full/$new"
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
sudo loginctl enable-linger "$(id -un)"
sudo systemctl start "user@$(id -u).service"
for tick in {1..60}; do
  if [[ -S "$XDG_RUNTIME_DIR/bus" ]] && systemctl --user show-environment >/dev/null; then break; fi
  sleep 0.25
done
systemctl --user show-environment >/dev/null
[[ "$(loginctl show-user "$(id -u)" -p Linger --value)" == yes ]]
run_gui() {
  local mode=$1 install=$2 scratch=$3 status
  local bin="$install/pspore-desktop"
  local entry="$install/resources/app.asar/dist/cli/main.js"
  mkdir -p "$out/$mode" "$scratch"
  set +e
  xvfb-run -a -s '-screen 0 2048x1200x24' bash "$record/x11-run.sh" \
    env ELECTRON_RUN_AS_NODE=1 "$bin" "$record/worker.mjs" "$entry" "$scratch" "$mode" "$record/tui-v2-module-digests.json" \
    > "$out/$mode/worker.stdout" 2> "$out/$mode/worker.stderr"
  status=$?
  set -e
  local folder=evidence
  if [[ $mode == seed ]]; then folder=prior-evidence; fi
  if [[ -d "$scratch/$folder" ]]; then cp -R "$scratch/$folder/." "$out/$mode/"; fi
  cat "$out/$mode/worker.stdout"
  return "$status"
}
run_gui seed "$old_app" "$stage/u"
run_gui full "$new_app" "$stage/f"
printf '%s\n' "user overlay fixture" > "$old_app/qa-preserve.txt"
sha256sum "$old_app/qa-preserve.txt" "$old_app/pspore-desktop" > "$out/retain.sha256"
old_asar=$(sha256sum "$old_app/resources/app.asar" | cut -d' ' -f1)
PSPORE_OVERLAY_SKIP_SERVICE_RESTART=1 PSPORE_OVERLAY_SKIP_SHORTCUT_REFRESH=1 \
  bash "$stage/overlay/覆盖升级.sh" "$old_app" > "$out/overlay.log"
sha256sum --check "$out/retain.sha256"
cmp "$old_app/resources/app.asar" "$new_app/resources/app.asar"
shopt -s nullglob
backups=("$old_app"/.pspore-backup-*/resources/app.asar)
[[ ${#backups[@]} == 1 ]]
[[ $old_asar == "$(sha256sum "${backups[0]}" | cut -d' ' -f1)" ]]
run_gui overlay "$old_app" "$stage/u"
