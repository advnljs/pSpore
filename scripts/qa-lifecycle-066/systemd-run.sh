#!/usr/bin/env bash
set -euo pipefail
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
before=$(loginctl show-user "$(id -u)" -p Linger --value 2>/dev/null || true)
if ! systemctl --user show-environment >/dev/null 2>&1; then
  sudo -n loginctl enable-linger "$(id -un)"
  if [[ "$before" != yes ]]; then
    trap 'sudo -n loginctl disable-linger "$(id -un)"' EXIT
  fi
  sudo -n systemctl start "user@$(id -u).service"
  for _ in {1..40}; do
    if systemctl --user show-environment >/dev/null 2>&1; then break; fi
    sleep .25
  done
fi
systemctl --user show-environment >/dev/null
"$@"
