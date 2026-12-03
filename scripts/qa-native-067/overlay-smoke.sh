#!/usr/bin/env bash
set -euo pipefail

qa=$(cd "$(dirname "$0")" && pwd)
candidate=$(realpath "$1")
out=$(realpath -m "$2")
stage=$(mktemp -d /tmp/p67.XXXXXXXX)
old=linux-x64-pspore-desktop-0.1.66
new=linux-x64-pspore-desktop-0.1.67
old_sha=9790f302293d2e5c0cc3773a507fe3d55ba1092e4e506f12be03848684d64e5a
cli=linux-x64-pspore-0.1.67
old_app="$stage/upgraded/$old"
new_app="$stage/full/$new"
mkdir -p "$out" "$stage/upgraded" "$stage/full"
current_user=$(id -un)
started_linger=no
cleanup() {
  if [[ "$started_linger" == yes ]]; then
    sudo -n loginctl disable-linger "$current_user" || true
  fi
  rm -rf -- "$stage"
}
trap cleanup EXIT
(
  cd "$candidate"
  sha256sum --check "$new.zip.sha256" "$new-overlay.zip.sha256" "$cli.sha256"
) | tee "$out/candidate-checksums.txt"
cp "$candidate/$cli" "$stage/"
chmod +x "$stage/$cli"
"$stage/$cli" --home "$stage/standalone-home" version | tee "$out/standalone-version.txt"
grep -Eq '^pSpore 0\.1\.67\b' "$out/standalone-version.txt"
curl --fail --silent --show-error --location --retry 3 \
  "https://github.com/advnljs/pSpore/releases/download/v0.1.66/$old.zip" -o "$stage/$old.zip"
printf '%s  %s\n' "$old_sha" "$stage/$old.zip" | sha256sum --check | tee "$out/old-checksum.txt"
unzip -q "$stage/$old.zip" -d "$stage/upgraded"
unzip -q "$candidate/$new.zip" -d "$stage/full"
unzip -q "$candidate/$new-overlay.zip" -d "$stage/overlay"

export XDG_RUNTIME_DIR="/run/user/$(id -u)"
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
export XDG_DATA_HOME="$stage/xdg-data"
mkdir "$XDG_DATA_HOME"
if [[ "$(loginctl show-user "$current_user" -p Linger --value)" != yes ]]; then
  sudo -n loginctl enable-linger "$current_user"
  started_linger=yes
fi
sudo -n systemctl start "user@$(id -u).service"
for _ in {1..60}; do
  if [[ -S "$XDG_RUNTIME_DIR/bus" ]] && systemctl --user show-environment >/dev/null; then break; fi
  sleep 0.25
done
systemctl --user show-environment >/dev/null

run_worker() {
  local mode=$1 app=$2 status=0
  local bin="$app/pspore-desktop"
  local entry="$app/resources/app.asar/dist/cli/main.js"
  local work="$stage/qa"
  local folder=evidence
  mkdir -p "$out/$mode" "$work"
  if [[ "$mode" == seed ]]; then folder=prior-evidence; fi
  xvfb-run -a -s '-screen 0 2048x1200x24' bash "$qa/x11-run.sh" \
    env ELECTRON_RUN_AS_NODE=1 "$bin" "$qa/worker.mjs" "$entry" "$work" "$mode" \
    > "$out/$mode/worker.stdout" 2> "$out/$mode/worker.stderr" || status=$?
  if [[ -d "$work/$folder" ]]; then cp -R "$work/$folder/." "$out/$mode/"; fi
  cat "$out/$mode/worker.stdout"
  return "$status"
}

run_worker seed "$old_app"
printf '%s\n' 'QA user file' > "$old_app/qa-preserve.txt"
sha256sum "$old_app/qa-preserve.txt" "$old_app/pspore-desktop" > "$out/retain.sha256"
old_asar=$(sha256sum "$old_app/resources/app.asar" | cut -d' ' -f1)
bash "$stage/overlay/覆盖升级.sh" "$old_app" | tee "$out/overlay.log"
sha256sum --check "$out/retain.sha256"
cmp "$old_app/resources/app.asar" "$new_app/resources/app.asar"
shopt -s nullglob
backups=("$old_app"/.pspore-backup-*/resources/app.asar)
[[ ${#backups[@]} -eq 1 ]]
[[ "$old_asar" == "$(sha256sum "${backups[0]}" | cut -d' ' -f1)" ]]
printf '%s\n' 'Overlay ASAR matches full package; the 0.1.66 ASAR and untouched runtime/user files are retained.' > "$out/overlay-identity.txt"
run_worker overlay "$old_app"
