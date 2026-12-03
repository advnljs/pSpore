#!/usr/bin/env python3
"""Exercise the installed CLI, user service, PTY TUI and a local SSE model."""

import errno
import fcntl
import http.server
import json
import os
from pathlib import Path
import pty
import re
import select
import struct
import subprocess
import sys
import termios
import threading
import time


PREFIX, WORK = map(lambda value: Path(value).resolve(), sys.argv[1:])
HOME = WORK / "pspore-home"
OUTSIDE = WORK / "outside"
TITLE = "Npm PTY verification"
PROMPT = "Read the local release fixture, then create its approval witness."
READ_VALUE = "fixture-payload-7319"
SHELL_VALUE = "approval-witness-4021"
MODEL = "release-fixture"
FIRST_DELTA = "sse-first-visible"
FINAL_DELTA = "sse-final-visible"
FIXTURE_KEY = "release-fixture-key"
FIXTURE_COOKIE = "release_fixture=loopback"
FIXTURE_HEADER = "release-fixture-header"
READ_PATH = HOME / "workspace" / "release-input.txt"
SHELL_PATH = HOME / "workspace" / "release-witness.txt"
ENV = {
    **{name: os.environ[name] for name in (
        "PATH", "HOME", "USER", "USERNAME", "LOGNAME", "SHELL",
        "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "DBUS_SESSION_BUS_ADDRESS",
    ) if name in os.environ},
    "TERM": "xterm-256color",
    "NO_COLOR": "1",
    "LC_ALL": "C.UTF-8",
    "PAGER": "cat",
}


def cli(*args, alias="pspore", stdin=None):
    return subprocess.run(
        [PREFIX / "bin" / alias, "--home", HOME, *args],
        cwd=OUTSIDE, env=ENV, input=stdin, text=True, capture_output=True,
        timeout=24, check=True,
    ).stdout


def wait_for(check, label, timeout=14):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = check()
        if result:
            return result
        time.sleep(0.05)
    raise TimeoutError(label)


def status_field(name):
    text = cli("status", alias="p-spore")
    return re.search(rf"^{name}: (.+)$", text, re.MULTILINE).group(1)


def named_session():
    sessions = json.loads(cli("sessions", alias="p-spore"))
    return next((session for session in sessions if session["title"] == TITLE), None)


class Terminal:
    def __init__(self, name):
        self.log = WORK / (name + ".pty.log")
        self.output = bytearray()
        self.master, slave = pty.openpty()
        try:
            fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 45, 160, 0, 0))
            self.process = subprocess.Popen(
                [PREFIX / "bin" / "pspore", "--home", HOME, "tui"],
                cwd=OUTSIDE, env=ENV, stdin=slave, stdout=slave, stderr=slave,
                start_new_session=True,
            )
        finally:
            os.close(slave)

    def drain(self):
        if not select.select([self.master], [], [], 0.05)[0]:
            return
        try:
            data = os.read(self.master, 65536)
        except OSError as error:
            if error.errno != errno.EIO:
                raise
            data = b""
        self.output.extend(data)
        with self.log.open("ab") as output:
            output.write(data)

    def see(self, marker):
        def seen():
            self.drain()
            if marker.encode() in self.output:
                return True
            if self.process.poll() is not None:
                raise RuntimeError(f"PTY exited before showing {marker!r}, see {self.log}")
            return False
        wait_for(seen, f"PTY text missing {marker!r}, see {self.log}")

    def send(self, line):
        os.write(self.master, line.encode() + b"\r")

    def quit(self):
        self.send("/quit")
        wait_for(lambda: (self.drain(), self.process.poll() is not None)[1], "TUI exit")
        assert self.process.returncode == 0, self.log

    def close(self):
        if self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=4)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait(timeout=4)
        os.close(self.master)


class ModelFixture(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"

    def log_message(self, *_):
        pass

    def send_frame(self, delta, finish=None):
        frame = {
            "id": "chatcmpl-release-fixture", "object": "chat.completion.chunk", "created": 0,
            "model": MODEL, "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
        }
        self.wfile.write(("data: " + json.dumps(frame) + "\n\n").encode())
        self.wfile.flush()

    def tool(self, name, call_id, arguments):
        self.send_frame({"role": "assistant", "tool_calls": [{
            "index": 0, "id": call_id, "type": "function",
            "function": {"name": name, "arguments": json.dumps(arguments)},
        }]})
        self.send_frame({}, "tool_calls")
        self.wfile.write(b"data: [DONE]\n\n")

    def do_POST(self):
        server = self.server
        try:
            assert self.path == "/v1/chat/completions", self.path
            assert self.headers["authorization"] == f"Bearer {FIXTURE_KEY}", "fixture auth mismatch"
            assert self.headers["cookie"] == FIXTURE_COOKIE, "fixture cookie mismatch"
            assert self.headers["x-release-fixture"] == FIXTURE_HEADER, "fixture custom header mismatch"
            body = json.loads(self.rfile.read(int(self.headers["content-length"])))
            assert body["model"] == MODEL and body["stream"] is True
            names = {tool["function"]["name"] for tool in body["tools"]}
            assert {"read", "shell", "search", "edit"} <= names
            with server.lock:
                server.requests += 1
                turn = server.requests
            transcript = json.dumps(body["messages"])
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            if turn == 1:
                assert PROMPT in transcript
                self.tool("read", "release-read", {"path": str(READ_PATH)})
            elif turn == 2:
                assert "release-read" in transcript and READ_VALUE in transcript
                self.tool("shell", "release-shell", {
                    "command": f"printf '{SHELL_VALUE}' > release-witness.txt",
                    "cwd": str(SHELL_PATH.parent),
                })
            elif turn == 3:
                assert "release-shell" in transcript and SHELL_PATH.read_text() == SHELL_VALUE
                self.send_frame({"role": "assistant", "content": FIRST_DELTA})
                assert server.finish.wait(12), "TUI never observed the first visible SSE delta"
                self.send_frame({"content": " " + FINAL_DELTA})
                self.send_frame({}, "stop")
                self.wfile.write(b"data: [DONE]\n\n")
            else:
                raise AssertionError(f"unexpected model request {turn}")
            self.wfile.flush()
        except Exception as error:
            server.errors.append(f"{type(error).__name__}: {error}")


def main():
    assert sys.platform == "linux" and os.getuid() != 0, "Use a normal Linux user"
    cli("init", alias="p-spore")
    endpoint = HOME / "run" / "endpoint.json"
    assert not endpoint.exists()
    uid = os.getuid()
    assert HOME.stat().st_uid == uid and HOME.stat().st_mode & 0o777 == 0o700
    READ_PATH.write_text(READ_VALUE + "\n")
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), ModelFixture)
    server.errors = []
    server.requests = 0
    server.lock = threading.Lock()
    server.finish = threading.Event()
    worker = threading.Thread(target=server.serve_forever, daemon=True)
    worker.start()
    terminal = None
    service_may_exist = False
    try:
        url = f"http://127.0.0.1:{server.server_port}/v1"
        cli("config", "set", "custom-openai", MODEL, url, "chat", "off")
        cli("config", "key", stdin=FIXTURE_KEY + "\n")
        cli("config", "cookie", stdin=FIXTURE_COOKIE + "\n")
        cli("config", "header", "X-Release-Fixture", stdin=FIXTURE_HEADER + "\n")
        cli("config", "permissions", "ask_all")
        assert not endpoint.exists()

        service_may_exist = True
        terminal = Terminal("first")
        terminal.see("Connected")
        initial_instance = status_field("Instance")
        initial_endpoint = json.loads(endpoint.read_text())
        assert initial_endpoint["instanceId"] == initial_instance
        assert "Active: yes" in cli("service", "status")
        terminal.send(f"/new {TITLE}")
        terminal.see(TITLE)
        session = wait_for(named_session, "TUI-created session visible via CLI")
        terminal.send(PROMPT)

        terminal.see("APPROVAL")
        assert status_field("Pending approvals") == "1"
        assert not SHELL_PATH.exists() and server.requests == 2
        terminal.send("/approve")

        terminal.see(FIRST_DELTA)
        assert FINAL_DELTA.encode() not in terminal.output
        active = named_session()
        assert active["status"] == "running"
        assert status_field("Pending approvals") == "0"
        assert SHELL_PATH.read_text() == SHELL_VALUE
        server.finish.set()
        terminal.see(FINAL_DELTA)
        wait_for(lambda: named_session()["status"] != "running", "model completed")
        assert len(server.errors) == 0, server.errors
        terminal.quit()
        terminal.close()
        terminal = None
        assert status_field("Instance") == initial_instance
        assert named_session()["messages"] >= 2

        terminal = Terminal("reattach")
        terminal.see("Connected")
        terminal.send("/select " + session["id"])
        terminal.see(FINAL_DELTA)
        terminal.quit()
        assert status_field("Instance") == initial_instance
        assert json.loads(endpoint.read_text())["pid"] == initial_endpoint["pid"]
        audit = [json.loads(line) for line in (HOME / "state" / "audit" / "approvals.jsonl").read_text().splitlines()]
        assert len(audit) == 1 and audit[0]["resolution"]["approved"] is True, audit
        assert audit[0]["resolution"]["scope"] == "once" and audit[0]["resolution"]["actor"].startswith("tui-")
        print(json.dumps({
            "status": "passed", "uid": uid, "terminal": "160x45 real PTY",
            "service": "fresh per-home systemd user unit", "transport": "Unix socket",
            "session": session["id"], "instanceUnchangedAfterQuitAndReattach": True,
            "readResultReachedModel": True, "firstDeltaVisibleWhileRunning": True,
            "priorTranscriptVisibleInNewTui": True, "modelEndpoint": "loopback /v1/chat/completions",
            "modelRequests": server.requests, "syntheticHeadersMatched": ["Bearer", "Cookie", "X-Release-Fixture"],
            "approval": "pending before execution, TUI approved once, audit actor TUI",
        }))
    finally:
        server.finish.set()
        if terminal:
            terminal.close()
        try:
            if service_may_exist:
                cli("service", "uninstall")
                assert "Installed: no" in cli("service", "status")
                assert not endpoint.exists()
        finally:
            server.shutdown()
            server.server_close()
            worker.join(timeout=3)


if __name__ == "__main__":
    main()
