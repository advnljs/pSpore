#!/usr/bin/env bash
set -euo pipefail
export QA_TUI_BIN=$1 QA_TUI_ENTRY=$2 QA_TUI_HOME=$3 QA_TUI_SIZE=$4
export ELECTRON_RUN_AS_NODE=1 PI_OFFLINE=1 TERM=xterm-256color NO_COLOR=1
exec script -qefc 'stty size > "$QA_TUI_SIZE" && exec "$QA_TUI_BIN" "$QA_TUI_ENTRY" --home "$QA_TUI_HOME" tui' "$5"
