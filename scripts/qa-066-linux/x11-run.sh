#!/usr/bin/env bash
set -euo pipefail
openbox >/dev/null 2>&1 &
wm=$!
trap 'kill "$wm" 2>/dev/null || true; wait "$wm" 2>/dev/null || true' EXIT
for _ in {1..100}; do
  if xprop -root _NET_SUPPORTING_WM_CHECK | grep -q 'window id'; then
    "$@"
    exit 0
  fi
  sleep 0.05
done
echo 'Openbox did not start' >&2
exit 1
