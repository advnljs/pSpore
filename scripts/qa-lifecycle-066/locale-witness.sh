#!/usr/bin/env bash
set -eu
printf 'Independent window keyboard witness\nEnter a test marker: '
IFS= read -r text
printf '%s\n' "$text" > "$1"
printf '\nCaptured: %s\n' "$text"
IFS= read -r unused
