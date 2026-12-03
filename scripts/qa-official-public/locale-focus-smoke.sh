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
fetch_asset v0.1.66 "$new.zip"
unzip -q "$stage/packages/$new.zip" -d "$stage/full"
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
run_gui full "$new_app" "$stage/f"
