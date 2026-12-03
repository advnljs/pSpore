#!/bin/bash
set -euo pipefail
stage=$(mktemp -d /tmp/pspore-system-cancel.XXXXXXXX)
trap 'sudo -n rm -rf -- "$stage"' EXIT
out="$GITHUB_WORKSPACE/system-cancel-evidence"
mkdir -p "$out"
chmod 0755 "$stage"
pkg=linux-x64-pspore-desktop-0.1.66
url=https://github.com/advnljs/pSpore/releases/download/v0.1.66
for suffix in .zip .zip.sha256; do
  curl --fail --silent --show-error --location --retry 3 -o "$stage/$pkg$suffix" "$url/$pkg$suffix"
done
(cd "$stage" && sha256sum --check "$pkg.zip.sha256") | tee "$out/download.txt"
unzip -q "$stage/$pkg.zip" -d "$stage"
sudo -n apt-get -qq update > /dev/null
sudo -n apt-get install -y --no-install-recommends ssh-askpass-gnome xdotool xvfb xauth imagemagick > /dev/null
helper=$(dpkg -L ssh-askpass-gnome | awk '/\/gnome-ssh-askpass[0-9]*$/ {print;exit}')
[[ -x "$helper" && $(stat -c '%u' "$helper") == 0 ]]
helper=$(readlink -f "$helper")
cp .qa-system-cancel/{desktop.sh,probe.mjs} "$stage"
cp /etc/sudo.conf "$stage/sudo.conf"
if grep -Eq '^[[:space:]]*Path[[:space:]]+askpass[[:space:]]' "$stage/sudo.conf"; then
  echo 'Runner has an active askpass configuration; inspect before reproducing.' >&2
  exit 1
fi
printf '\nPath askpass %s\n' "$helper" >>"$stage/sudo.conf"
sudo -n install -o root -g root -m 0644 "$stage/sudo.conf" "$stage/test-sudo.conf"
sudo -n install -d -m 0700 -o nobody -g nogroup "$stage/output"
# Restrict the helper configuration to this disposable mount namespace. sudoers and PAM are unchanged.
set +e
sudo -n unshare --mount --propagation private -- /bin/bash -euc '
  mount --bind "$1/test-sudo.conf" /etc/sudo.conf
  cd /tmp
  exec /usr/sbin/runuser -u nobody -- /usr/bin/env -i PATH=/usr/bin:/bin HOME="$1/output" LANG=C.UTF-8 \
    /usr/bin/xvfb-run -a -s "-screen 0 1920x1080x24" /bin/bash "$1/desktop.sh" "$1/$2" "$1/output" "$3" "$1/probe.mjs"
' -- "$stage" "$pkg" "$helper"
result=$?
set -e
for name in tool-result.json window.json system-dialog.png probe.log; do
  if sudo -n test -f "$stage/output/$name"; then sudo -n cat "$stage/output/$name" >"$out/$name"; fi
done
exit "$result"
