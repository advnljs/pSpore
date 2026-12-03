#!/usr/bin/env bash
set -euo pipefail
umask 077
drivers="$(cd "$(dirname "$0")" && pwd)"
release="$1"
evidence="$2"
mkdir "$evidence"
gui="$release/pspore-desktop"
fixture="$drivers/loopback.mjs"
sandbox="$(mktemp -d /tmp/ps66p4.XXXXXX)"
home="$sandbox/home"
node="$(command -v node)"
mkdir "$home" "$sandbox/ui" "$sandbox/xdg"
packaged_entry="$release/resources/app.asar/dist/cli/main.js"
qa_protocol="$release/resources/app.asar/dist/protocol/client.js"
cli="$sandbox/pspore-cli"
printf '#!/usr/bin/env bash\nexec env ELECTRON_RUN_AS_NODE=1 %q %q "$@"\n' "$gui" "$packaged_entry" > "$cli"
chmod 0700 "$cli"
export drivers qa_protocol
test "$(id -u)" -ne 0
systemctl --user show --property=Version --value > "$evidence/systemd-user-version.txt"
# The isolated pSpore home gets its own hashed user unit. Keep the real user's
# standard systemd configuration path so the production manager can load it.
export GIO_USE_VFS=local PI_OFFLINE=1
export XDG_CACHE_HOME="$sandbox/xdg/cache" XDG_DATA_HOME="$sandbox/xdg/data" XDG_STATE_HOME="$sandbox/xdg/state"
mkdir -p "$XDG_CACHE_HOME" "$XDG_DATA_HOME" "$XDG_STATE_HOME"
printf 'export qa_root=%q qa_cli=%q qa_gui=%q qa_home=%q qa_node=%q qa_fixture=%q qa_evidence=%q\n' "$sandbox" "$cli" "$gui" "$home" "$node" "$fixture" "$evidence" > "$evidence/control.env"
{
  date -Is
  time "$cli" version
  uname -smr
  id -u
  fetch_runtime="$(ELECTRON_RUN_AS_NODE=1 "$gui" -p 'JSON.stringify({electron:process.versions.electron,node:process.versions.node,arch:process.arch})')"
  printf '%s\n' "$fetch_runtime"
} > "$evidence/runtime.txt" 2>&1
"$cli" --home "$home" init > "$evidence/cli-init.log" 2>&1
"$node" "$fixture" seed "$home/workspace" > "$evidence/inputs.json"
cmp -- "$evidence/inputs.json" "$drivers/inputs.json"
"$node" "$fixture" serve "$home/workspace" "$evidence/fixture" > "$evidence/fixture-output.log" 2>&1 &
fixture_pid=$!
panel_pid=
bootstrap_pid=
cleanup() {
  if [[ -n "$bootstrap_pid" ]]; then
    kill -TERM "$bootstrap_pid" 2>/dev/null || true
    wait "$bootstrap_pid" 2>/dev/null || true
  fi
  if [[ -n "$panel_pid" ]]; then
    kill -TERM "$panel_pid" 2>/dev/null || true
    wait "$panel_pid" 2>/dev/null || true
  fi
  "$cli" --home "$home" service stop >> "$evidence/cli-stop.log" 2>&1 || true
  "$cli" --home "$home" service uninstall >> "$evidence/cli-stop.log" 2>&1 || true
  "$cli" --home "$home" service status > "$evidence/cleanup-service.txt" 2>&1 || true
  kill -TERM "$fixture_pid" 2>/dev/null || true
  wait "$fixture_pid" 2>/dev/null || true
  rm -rf -- "$sandbox"
}
trap cleanup EXIT
for _ in {1..80}; do
  if [[ -s "$evidence/fixture/ready.json" ]]; then break; fi
  sleep 0.1
done
qa_port="$(python3 - "$evidence/fixture/ready.json" <<'READY'
import json,sys
with open(sys.argv[1]) as ready: result=json.load(ready)
assert result['bind']=='127.0.0.1'
print(result['port'])
READY
)"
printf 'export qa_port=%q\n' "$qa_port" >> "$evidence/control.env"
config=("$cli")
printf 'Configuration entry: %s\n' "${config[*]}" >> "$evidence/runtime.txt"
"${config[@]}" --home "$home" config set custom-openai pspore-qa-053 "http://127.0.0.1:$qa_port/v1" chat off > "$evidence/cli-config.log" 2>&1
printf '%s\n' qa-loopback-placeholder | "${config[@]}" --home "$home" config key > "$evidence/cli-config-key.log" 2>&1
"${config[@]}" --home "$home" config permissions ask_all > "$evidence/cli-config-permissions.log" 2>&1
"${config[@]}" --home "$home" config compact off 1024 10 100000 > "$evidence/cli-config-compact.log" 2>&1
"$cli" --home "$home" service start > "$evidence/cli-start.log" 2>&1
for _ in {1..160}; do
  if [[ -S "$home/run/daemon.sock" && -s "$home/run/endpoint.json" ]] &&
       "$cli" --home "$home" status > "$evidence/cli-ready-status.txt" 2>&1 &&
       grep -Eq '^Instance: [0-9a-f-]+$' "$evidence/cli-ready-status.txt"; then
    break
  fi
  sleep 0.15
done
if ! grep -Eq '^Instance: [0-9a-f-]+$' "$evidence/cli-ready-status.txt"; then
  "$cli" --home "$home" service logs > "$evidence/cli-service-diagnostic.log" 2>&1 || true
  echo "The service did not publish a usable Agent endpoint." >&2
  exit 1
fi
"$node" "$fixture" auto "$qa_port" bootstrap 120 > "$evidence/p0-bootstrap-model.jsonl" &
bootstrap_pid=$!
"$cli" --home "$home" prompt --session main QA_P0_INITIALIZE > "$evidence/p0-bootstrap-cli.txt" 2>&1
wait "$bootstrap_pid"
bootstrap_pid=
"$cli" --home "$home" session new 'QA-053 · Other' > "$evidence/cli-other-session.json" 2>&1
"$cli" --home "$home" status > "$evidence/cli-p0-status.txt"
"$cli" --home "$home" sessions > "$evidence/cli-p0-sessions.json"
cat > "$sandbox/ui/pty.sh" <<'TERMINAL'
#!/usr/bin/env bash
set -eu
source "$1"
stty size > "$qa_evidence/tui-pty.txt"
printf -v command '%q --home %q tui' "$qa_cli" "$qa_home"
exec script --quiet --return --flush --log-out "$qa_evidence/tui.raw" --command "$command"
TERMINAL
export PSPORE_QA_CONTROL="$evidence/control.env"
xvfb-run -a -n 142 -s '-screen 0 2048x1200x24' bash --noprofile --norc -euc '
  source "$PSPORE_QA_CONTROL"
  printf "export DISPLAY=%q XAUTHORITY=%q\n" "$DISPLAY" "$XAUTHORITY" > "$qa_evidence/display.env"
  openbox > "$qa_evidence/openbox.log" 2>&1 & wm=$!
  "$qa_gui" --lang=zh-CN --no-sandbox --disable-dev-shm-usage --remote-debugging-port=0 --home "$qa_home" \
    "--user-data-dir=$qa_root/ui/electron-profile" > "$qa_evidence/desktop.log" 2>&1 & desktop=$!
  xterm -u8 -fa "DejaVu Sans Mono" -fs 10 -geometry 160x45+20+20 -T "pSpore QA real TUI" \
    -e bash "$qa_root/ui/pty.sh" "$PSPORE_QA_CONTROL" > "$qa_evidence/xterm.log" 2>&1 & terminal=$!
  cleanup() {
    kill "$terminal" "$desktop" "$wm" 2>/dev/null || true
    wait "$terminal" "$desktop" "$wm" 2>/dev/null || true
  }
  trap cleanup EXIT
  printf "GUI PID %s, terminal PID %s, display %s\n" "$desktop" "$terminal" "$DISPLAY" > "$qa_evidence/client-pids.txt"
  for _ in {1..100}; do
    if grep -q "DevTools listening" "$qa_evidence/desktop.log" && test -f "$qa_evidence/tui.raw"; then break; fi
    sleep 0.1
  done
  "$qa_node" "$drivers/native-p0.mjs"
  ELECTRON_RUN_AS_NODE=1 "$qa_gui" "$drivers/native-p4.mjs"
  "$qa_node" "$drivers/restore-parent.mjs"
  "$qa_node" "$drivers/verify-executions.mjs"
' &
panel_pid=$!
wait "$panel_pid"
panel_pid=
