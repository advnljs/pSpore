#!/bin/bash
set -euo pipefail
bundle=$1
output=$2
helper=$3
probe=$4
# The private X server contains only this test. Request no input from the user.
cd "$output"
env ELECTRON_RUN_AS_NODE=1 "$bundle/pspore-desktop" "$probe" "$bundle" "$output" >probe.log 2>&1 &
probe_pid=$!
trap 'kill "$probe_pid" 2>/dev/null || true' EXIT
window=
for ((attempt=0; attempt<160; attempt++)); do
  if ! kill -0 "$probe_pid" 2>/dev/null; then cat probe.log; exit 1; fi
  for id in $(xdotool search --onlyvisible --class '.*' 2>/dev/null || true); do
    owner=$(xdotool getwindowpid "$id" 2>/dev/null || true)
    [[ $owner =~ ^[0-9]+$ ]] || continue
    if [[ $(readlink "/proc/$owner/exe" || true) == "$helper" ]]; then
      window=$id
      break 2
    fi
  done
  sleep 0.15
done
[[ -n "$window" ]] || { cat probe.log; echo 'No visible system askpass window'; exit 1; }
parent=$(awk '/^PPid:/ {print $2}' "/proc/$owner/status")
[[ $(cat "/proc/$parent/comm") == sudo ]]
xdotool windowfocus --sync "$window"
[[ $(xdotool getwindowfocus) == "$window" ]]
import -window root "$output/system-dialog.png"
# Dismissal is the only key sent to the genuine authenticator.
xdotool key Escape
wait "$probe_pid" || { cat probe.log; exit 1; }
printf '{"helper":"%s","directParent":"sudo","verifiedWindowOwner":true,"key":"Escape","passwordEntered":false}\n' "$helper" >"$output/window.json"
cat "$output/tool-result.json"
