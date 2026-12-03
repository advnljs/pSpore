"""Issue the product's normal session-wide Stop in its official TUI."""
import errno
import fcntl
import os
import pty
import select
import struct
import subprocess
import sys
import termios
import time

binary, entry, home, logfile = sys.argv[1:]
master, slave = pty.openpty()
try:
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 45, 160, 0, 0))
    env = {**os.environ, "ELECTRON_RUN_AS_NODE": "1", "TERM": "xterm-256color", "NO_COLOR": "1"}
    tui = subprocess.Popen(
        [binary, entry, "--home", home, "tui"], stdin=slave, stdout=slave, stderr=slave,
        cwd=home, env=env, start_new_session=True,
    )
finally:
    os.close(slave)

text = bytearray()
def see(marker):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        if marker in text:
            return
        if tui.poll() is not None:
            break
        if not select.select([master], [], [], 0.1)[0]:
            continue
        try:
            part = os.read(master, 65536)
        except OSError as error:
            if error.errno != errno.EIO:
                raise
            break
        text.extend(part)
    raise RuntimeError("TUI did not display " + marker.decode())

try:
    see(b"Connected")
    os.write(master, b"/select main\r")
    see(b"Selected session main")
    os.write(master, b"/abort\r")
    see(b"Abort requested")
    os.write(master, b"/quit\r")
    assert tui.wait(timeout=8) == 0
    print("Selected main and received Abort requested from the official TUI")
finally:
    if tui.poll() is None:
        tui.terminate()
        try:
            tui.wait(timeout=3)
        except subprocess.TimeoutExpired:
            tui.kill()
            tui.wait(timeout=3)
    os.close(master)
    with open(logfile, "wb") as output:
        output.write(text)
