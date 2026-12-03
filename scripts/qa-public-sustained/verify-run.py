from __future__ import annotations

import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parent
IDENTITY = json.loads((HERE / "identity.json").read_bytes())
UNIT_PREFIX = "pspore-"
CANONICAL_TEXT = "QA_SCHEDULED_DISK_PROOF\n定时任务实际写入。\n".encode()
SCHEDULE_ID = "qa-sustained-scheduled-write"


def load(path):
    return json.loads(path.read_bytes())


def digest(data):
    return sha256(data).hexdigest()


def event_rows(path):
    return [json.loads(line) for line in path.read_bytes().splitlines()]


def utc(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def owned_home(report, scratch):
    home = Path(report["home"]).resolve()
    assert home.parent == scratch and home.name.startswith("h-"), "QA home must be inside this run's scratch"
    return home


def capture_disks(raw, scratch, label):
    report = load(raw / "report.json")
    home = owned_home(report, scratch)
    destination = raw.parent / ("linux-disk-" + label)
    destination.mkdir()
    schedule = report["schedule"]
    ledger = []
    for path in (home / "state/runs").glob("*.jsonl"):
        if any(row.get("id") == schedule["settled"]["record"]["id"] for row in event_rows(path)):
            ledger.append(path)
    assert len(ledger) == 1, "Expected one source ledger for the isolated scheduled run"
    marker = b"QA_SUSTAINED_SCHEDULED_WRITE"
    transcripts = [path for path in (home / "state/sessions").rglob("*.jsonl") if marker in path.read_bytes()]
    assert len(transcripts) == 1, "Expected one original scheduler transcript"
    files = {
        "run-ledger.jsonl": ledger[0],
        "installed-job.json": home / "workspace/jobs" / (SCHEDULE_ID + ".json"),
        "workspace-file.txt": home / "workspace/qa-sustained-实测.txt",
        "approval-audit.jsonl": home / "state/audit/approvals.jsonl",
        "scheduled-agent-transcript.jsonl": transcripts[0],
    }
    hashes = []
    for name, source in files.items():
        assert source.is_file() and source.resolve().is_relative_to(home)
        content = source.read_bytes()
        (destination / name).write_bytes(content)
        hashes.append(digest(content) + "  " + name)
    (destination / "sha256sums.txt").write_text("\n".join(hashes) + "\n")
    stat = files["workspace-file.txt"].stat()
    (destination / "workspace-file-stat.txt").write_text(f"{stat.st_size} {stat.st_mtime_ns}\n")
    (destination / "captured-utc.txt").write_text(datetime.now(timezone.utc).isoformat() + "\n")


def audit_source(raw, report, *, historical=False):
    path = HERE / "audit-063-source.py"
    data = path.read_bytes()
    assert digest(data) == IDENTITY["assertionSourceSha256"]
    source, marker, _ = data.decode().partition('\nsummary = {"result"')
    assert marker, "Historical verifier entrypoint changed"
    expected = '"pSpore 0.1.63 "'
    assert source.count(expected) == 1
    if not historical:
        source = source.replace(expected, '"pSpore ' + IDENTITY["version"] + ' "')
    scope = {"__file__": str(path)}
    exec(compile(source, str(path), "exec"), scope)
    scope["known_fixture"] = IDENTITY["fixtureOriginalSha256" if historical else "fixtureExecutedSha256"]
    scope["same_due"] = report["schedule"]["dueUtc"]
    return scope["measure"](raw, "linux")


def contract(report):
    resume = report["activeReconnect"]
    side = report["parallel"]
    scheduled = report["schedule"]
    return {
        "rows": report["emittedRows"],
        "streamSha256": report["expectedSha256"],
        "persistedStreamSha256": report["persistedSha256"],
        "reconnectedModelStreamSha256": report["recoveredSha256"],
        "restartedModelStreamSha256": report["restartedModelSha256"],
        "clientClosedAtRow": resume["initialRows"],
        "rowsWhileDisconnected": resume["disconnectedRows"],
        "recoveredPrefixRows": resume["restoredRows"],
        "newRowsAfterReconnect": resume["postResumeRows"],
        "reassembledStreamSha256": resume["reassembledSha256"],
        "reconnectedBeforeSettlement": resume["beforeSettlement"],
        "oneFinalReply": resume["singleFinalReply"],
        "activeStoreCleared": resume["clearedActiveStore"],
        "mainFinalUserTurns": report["finalUserTurns"],
        "sideCompletedDuringMain": side["concludedBeforeA"],
        "sideModelExecutionsDuringMain": side["uniqueBModelExecutionsDuringA"],
        "sideReplySha256": side["replySha256"],
        "sideRestartedModelSha256": side["afterRestartSha256"],
        "sideHistoryUnchangedOnRestart": side["historyUnchangedOnRestart"],
        "sideFinalUserTurns": side["finalUserTurns"],
        "scheduledSource": scheduled["settled"]["record"]["source"],
        "scheduledApprovalCapability": scheduled["approval"]["capability"],
        "scheduledApprovedOnce": scheduled["approval"]["approvedOnce"],
        "scheduledAbsentBeforeApproval": scheduled["approval"]["markerMissingBeforeDecision"],
        "scheduledCompletedDuringMain": scheduled["settled"]["beforeAEnd"],
        "scheduledOutputBytes": scheduled["settled"]["bytes"],
        "scheduledOutputSha256": scheduled["settled"]["sha256"],
        "scheduledModelSteps": [step["step"] for step in scheduled["modelRequests"]],
        "scheduledSameJobAndRunAfterRestart": scheduled["afterRestart"]["sameJobAndRun"],
        "scheduledSameOutputAndMtimeAfterRestart": scheduled["afterRestart"]["sameFileBytesAndMtime"],
        "scheduledExecutions": scheduled["afterRestart"]["executions"],
        "serviceRestartVerified": report["restartPass"],
        "cleanupVerified": report["cleanupVerified"],
    }


def delivery(raw):
    provider = [row for row in event_rows(raw / "provider.jsonl") if row["event"] == "row"]
    received = [row for row in event_rows(raw / "live-protocol-deltas.jsonl")
                if row["delta"].startswith("QA_SUSTAINED_ROW_")]
    assert len(provider) == len(received) == 121
    latency = sorted(dst["elapsedMs"] - src["elapsedMs"] for src, dst in zip(provider, received))
    first, last = provider[0], provider[-1]
    assert last["elapsedMs"] - first["elapsedMs"] >= 1_200_000
    return {
        "providerFirstRowUtc": first["utc"],
        "providerLastRowUtc": last["utc"],
        "providerFirstRowElapsedMs": first["elapsedMs"],
        "providerLastRowElapsedMs": last["elapsedMs"],
        "providerFirstToLastRowMs": last["elapsedMs"] - first["elapsedMs"],
        "p95DeliveryMs": latency[math.ceil(len(latency) * .95) - 1],
        "maxDeliveryMs": latency[-1],
    }


def schedule_identity(report, installed_job):
    schedule = report["schedule"]
    job = load(installed_job)
    due = utc(schedule["dueUtc"])
    cron = f"{due.minute} {due.hour} {due.day} {due.month} *"
    assert job["schedule"] == {"cron": cron, "timezone": "UTC"}
    assert digest(installed_job.read_bytes()) == schedule["jobDigest"]
    return {
        "dueUtc": schedule["dueUtc"],
        "slotKey": schedule["settled"]["record"]["slotKey"],
        "jobSourceSha256": schedule["jobDigest"],
        "inputs": {
            "jobId": job["id"],
            "kind": job["kind"],
            "cron": cron,
            "timezone": job["schedule"]["timezone"],
            "enabled": job["enabled"],
            "concurrency": job["concurrency"],
            "misfire": job["misfire"],
            "timeoutMs": job["timeoutMs"],
            "policyRef": job["policyRef"],
            "budget": job["budget"],
            "deliveryKind": job["delivery"]["kind"],
            "promptSha256": digest(job["payload"]["prompt"].encode("utf-8")),
        },
    }


def run_audit(raw, schedule_mode, asset_sha256, *, historical=False):
    report = load(raw / "report.json")
    assert report["platform"] == "linux" and report["mode"] == "linux-systemd"
    if not historical:
        assert report["arch"] == "x64"
        assert report["build"] == IDENTITY["buildModules"]
    assert report["backgroundAndHistoryPass"] is True
    measured = audit_source(raw, report, historical=historical)
    before, after = (raw.parent / ("linux-disk-" + label) for label in ("during-stream", "after-restart"))
    identity = schedule_identity(report, before / "installed-job.json")
    checks = contract(report)
    assert (before / "workspace-file.txt").read_bytes() == CANONICAL_TEXT
    file_hashes = {}
    for filename in ("run-ledger.jsonl", "installed-job.json", "workspace-file.txt",
                     "approval-audit.jsonl", "scheduled-agent-transcript.jsonl"):
        original, final = ((directory / filename).read_bytes() for directory in (before, after))
        assert original == final, filename
        file_hashes[filename] = digest(original)
    # Allowlisted projection. No instance, process, socket, token, path, CLI output,
    # raw transcript, raw review/approval data or copied product configuration.
    return {
        "result": "pass",
        "version": "0.1.63" if historical else IDENTITY["version"],
        "commit": IDENTITY["historicalWindows"]["commit"] if historical else IDENTITY["commit"],
        "environment": "historical Linux run" if historical else "GitHub-hosted Ubuntu 24.04 x64",
        "runtime": report["node"],
        "assetSha256": asset_sha256,
        "fixtureOriginalSha256": IDENTITY["fixtureOriginalSha256"],
        "fixtureExecutedSha256": report["harnessSha256"],
        "sharedFixtureSourceCommit": IDENTITY["sharedFixtureSourceCommit"],
        "buildModules": report["build"],
        "checks": checks,
        "timingAndResources": {
            **delivery(raw),
            "fixtureStartedUtc": report["started"],
            "streamStartedUtc": report["streamStartedAt"],
            "streamFinishedUtc": report["streamFinishedAt"],
            "streamMs": report["streamDurationMs"],
            "peakRssBytes": measured["initialAgentPeakRssBytes"],
            "sideFinishedAtRow": report["parallel"]["aRowsAtClientFinish"],
            "scheduleCompletedAtRow": report["schedule"]["settled"]["rowsFromA"],
        },
        "scheduleBasis": schedule_mode,
        "scheduleIdentity": identity,
        "scheduledDiskSha256UnchangedAfterRestart": file_hashes,
    }


def check_absolute_schedule(mode):
    if mode == "relative":
        return None
    due = utc(mode)
    assert due.tzinfo == timezone.utc and mode == due.strftime("%Y-%m-%dT%H:%M:00.000Z")
    assert due.second == 0 and due.microsecond == 0
    # Start the fixture at T-300 s, within its original startup/cron window.
    # Waiting for a release and an arbitrary future date must not consume the runner.
    delay = due.timestamp() - time.time() - 300
    assert delay <= 720, "Absolute due is more than 17 minutes ahead after release download"
    if delay > 0:
        print("Waiting for the synchronized launch window.", flush=True)
        time.sleep(delay)
    assert due.timestamp() - time.time() > 90, "Absolute schedule window was missed"
    return mode


def execute(args, public):
    stage = args.stage.resolve()
    scratch = stage / "h"
    scratch.mkdir()
    app = args.app.resolve()
    electron = app / "pspore-desktop"
    entry = app / "resources/app.asar/dist/cli/main.js"
    fixture = HERE / "fixture-065.mjs"
    assert digest(fixture.read_bytes()) == IDENTITY["fixtureExecutedSha256"]
    assert electron.is_file() and (app / "resources/app.asar").is_file()
    # Forward only the ordinary systemd session settings needed by production.
    names = ("HOME", "PATH", "USER", "LOGNAME", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS")
    environment = {name: os.environ[name] for name in names if name in os.environ}
    environment.update({"ELECTRON_RUN_AS_NODE": "1", "LC_ALL": "C.UTF-8", "TZ": "UTC"})
    if args.due_file:
        due_value = args.due_file.read_text(encoding="utf-8").strip()
    else:
        due_value = "relative"
    due = check_absolute_schedule(due_value)
    if due is not None:
        environment["PSPORE_QA_DUE_UTC"] = due
    raw = stage / "linux-raw"
    before = False
    public["status"] = "fixture"
    launch_utc = datetime.now(timezone.utc).isoformat()
    launched_at = time.monotonic_ns()
    public["runnerClock"] = {"fixtureLaunchUtc": launch_utc, "monotonicLaunchNs": launched_at}
    print("Started the isolated fixture at " + launch_utc, flush=True)
    with (stage / "fixture-private.log").open("wb") as log:
        fixture_run = subprocess.Popen([str(electron), str(fixture), str(entry), str(raw), str(scratch)],
                                       env=environment, stdout=log, stderr=subprocess.STDOUT)
        try:
            until = time.monotonic() + 1620
            next_progress = time.monotonic() + 60
            while fixture_run.poll() is None and time.monotonic() < until:
                if time.monotonic() >= next_progress:
                    try:
                        observed = max((item["row"] for item in event_rows(raw / "provider.jsonl")
                                        if item["event"] == "row"), default=0)
                    except (FileNotFoundError, json.JSONDecodeError):
                        observed = None
                    print(json.dumps({"utc": datetime.now(timezone.utc).isoformat(),
                                      "runnerElapsedMs": (time.monotonic_ns() - launched_at) // 1_000_000,
                                      "observedProviderRows": observed}), flush=True)
                    next_progress += 60
                if not before:
                    try:
                        progress = load(raw / "report.json")
                    except (FileNotFoundError, json.JSONDecodeError):
                        progress = {}
                    if progress.get("schedule", {}).get("settled", {}).get("beforeAEnd"):
                        capture_disks(raw, scratch, "during-stream")
                        before = True
                        print("Captured scheduled output and original disk records while the stream is running.", flush=True)
                time.sleep(.5)
            assert fixture_run.poll() == 0, "Production fixture did not pass within the run window"
            assert before, "No original disk snapshot was obtained during streaming"
        finally:
            if fixture_run.poll() is None:
                fixture_run.terminate()
                try:
                    fixture_run.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    fixture_run.kill()
                    fixture_run.wait()
            if fixture_run.returncode != 0:
                # The unchanged fixture handles normal cleanup; interrupted runs
                # may have an owned unit left. Scope recovery to this QA scratch.
                for home in scratch.glob("h-*"):
                    subprocess.run([str(electron), str(entry), "--home", str(home), "service", "uninstall"],
                                   env=environment, stdout=log, stderr=subprocess.STDOUT, timeout=30)
    finished_at = time.monotonic_ns()
    public["runnerClock"].update({
        "fixtureExitUtc": datetime.now(timezone.utc).isoformat(),
        "monotonicExitNs": finished_at,
        "monotonicElapsedMs": (finished_at - launched_at) // 1_000_000,
    })
    public["status"] = "raw-verification"
    capture_disks(raw, scratch, "after-restart")
    report = load(raw / "report.json")
    assert report["unit"].startswith(UNIT_PREFIX)
    installed_check = subprocess.run(["systemctl", "--user", "show", report["unit"], "-p", "LoadState", "--value"],
                                     env=environment, capture_output=True, text=True, timeout=10)
    assert installed_check.stdout.strip() == "not-found", "Isolated unit is still registered"
    assert not (owned_home(report, scratch) / "run/endpoint.json").exists()
    if due is not None:
        assert report["schedule"]["dueUtc"] == due
    asset_sha = args.asset_sha256_file.read_text().strip()
    assert asset_sha == IDENTITY["assetSha256"]
    summary = run_audit(raw, "absolute-shared-utc" if due else "relative-ready-minute-plus-three", asset_sha)
    public.update(summary)
    public["status"] = "complete"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--app", type=Path, required=True)
    parser.add_argument("--stage", type=Path, required=True)
    parser.add_argument("--due-file", type=Path)
    parser.add_argument("--asset-sha256-file", type=Path, required=True)
    parser.add_argument("--public-summary", type=Path, required=True)
    args = parser.parse_args()
    public = {"result": "fail", "status": "preflight", "version": IDENTITY["version"]}
    exit_code = 0
    try:
        execute(args, public)
    except Exception as exc:
        public["failureType"] = type(exc).__name__
        # The traceback can contain local paths or external tool diagnostics.
        # Keep it alongside the raw private artifacts, never in a public log.
        import traceback
        (args.stage / "verification-private.log").write_text(traceback.format_exc())
        print("Sustained verification failed in " + public["status"] + " (" + public["failureType"] + ").", file=sys.stderr)
        exit_code = 1
    args.public_summary.write_text(json.dumps(public, ensure_ascii=False, indent=2) + "\n")
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
