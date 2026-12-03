from datetime import datetime
from hashlib import sha256
from pathlib import Path
import json
import re
import sys

target = Path(__file__).resolve().parent
known_fixture = "e2a38e62cd5df07cc3787f1320c882487182966d2fc035795c9f5d06cb29e4bf"
same_due = "2026-12-02T10:23:00.000Z"
original_content = "QA_SCHEDULED_DISK_PROOF\n定时任务实际写入。\n".encode()
expected_a = ("".join(f"QA_SUSTAINED_ROW_{number:03d} 核对完成\n" for number in range(1,122)) + "QA_SUSTAINED_END").encode()
expected_b = "QA_SESSION_B_FINDING：木星有卫星。\nQA_SESSION_B_COMPLETE".encode()

def when(value):
    return datetime.fromisoformat(re.sub(r"(\.\d{6})\d+", r"\1", value).replace("Z", "+00:00"))

def ms(a, b):
    return round((when(b) - when(a)).total_seconds() * 1000)

def bytes_for(file):
    return file.read_bytes()

def digest(data):
    return sha256(data).hexdigest()

def read(file):
    return json.loads(bytes_for(file))

def events(file):
    return [json.loads(x) for x in bytes_for(file).splitlines()]

def text(rows):
    return "".join(r["delta"] for r in rows).encode()

def message_content(message):
    value = message["content"]
    return value if isinstance(value, str) else "".join(part.get("text","") for part in value)

def measure(raw, platform):
    report = read(raw / "report.json")
    assert report["result"] == "pass" and report["cleanupVerified"] and report["restartPass"]
    assert report["harnessSha256"] == known_fixture and report["appVersion"].startswith("pSpore 0.1.63 ")
    assert report["platform"] == {"windows":"win32", "linux":"linux"}[platform]
    assert "Active: no" in (raw / "service-final-stop.txt").read_text()
    provider = events(raw / "provider.jsonl")
    live = events(raw / "live-protocol-deltas.jsonl")
    after_live = events(raw / "after-live-reconnect-deltas.jsonl")
    backfilled = bytes_for(raw / "active-restored-prefix.txt")
    rows = [e for e in provider if e["event"] == "row"]
    assert [e["row"] for e in rows] == list(range(1,122))
    assert len(live) == 122 and len(after_live) == 117
    assert text(live) == expected_a
    assert [d["seq"] for d in live[5:]] == [d["seq"] for d in after_live]
    assert backfilled == text(live[:5]) and backfilled + text(after_live) == expected_a
    assert report["emittedRows"] == 121 and 1200000 <= report["streamDurationMs"]
    physical_duration = rows[-1]["elapsedMs"] - rows[0]["elapsedMs"]
    assert 1200000 <= physical_duration
    assert report["activeReconnect"]["sameDaemon"] and report["activeReconnect"]["beforeSettlement"]
    delays = sorted(ms(source["utc"], received["utc"]) for source,received in zip(rows, live[:-1]))
    assert len(delays) == 121
    assert report["activeReconnect"]["reassembledSha256"] == digest(expected_a)
    initial = read(raw / "initial-endpoint.json")
    restarted = read(raw / "after-agent-restart-endpoint.json")
    identity = lambda x: (x["pid"], x["instanceId"])
    assert identity(initial) != identity(restarted)
    assert all(identity(read(e)) == identity(initial) for e in raw.glob("*endpoint.json")
               if e.name != "after-agent-restart-endpoint.json")
    assert bytes_for(raw / "model-seen-prior-reply.txt") == bytes_for(raw / "model-seen-after-restart.txt") == expected_a
    for field in ("persistedSha256","recoveredSha256","restartedModelSha256"):
        assert report[field] == digest(expected_a)
    b_delta = events(raw / "parallel-b-events.jsonl")
    assert text(b_delta) == expected_b
    request_tags = [event["tag"] for event in provider if event["event"] == "request"]
    assert len(request_tags) == len(set(request_tags)) == 5 and request_tags == report["calls"]
    assert report["parallel"]["concludedBeforeA"] and report["parallel"]["uniqueBModelExecutionsDuringA"] == 1
    assert when(rows[0]["utc"]) < when(b_delta[-1]["utc"]) < when(rows[-1]["utc"])

    sessions = {}
    for session, prior, final, expected in [
        ("A","main-transcript.jsonl","after-restart-transcript.jsonl",expected_a),
        ("B","parallel-b-transcript.jsonl","parallel-b-after-restart-transcript.jsonl",expected_b),
    ]:
        was, now = map(lambda name: bytes_for(raw / name), [prior,final])
        assert now.startswith(was) and len(now) > len(was)
        log = events(raw / final)
        assert log[0]["id"] == events(raw / prior)[0]["id"]
        assistant = [message_content(row["message"]).encode() for row in log if row.get("message",{}).get("role") == "assistant"]
        assert assistant[0] == expected
        if session == "A":
            assert sha_fields(report,"beforeRestartTranscriptSha256","afterRestartTranscriptSha256") == digest(was)
            assert assistant[-1] == b"QA_SUSTAINED_RESTART_OK"
        else:
            assert report["parallel"]["historyBeforeRestartSha256"] == digest(was)
            assert report["restartedSideModelSha256"] == report["parallel"]["afterRestartSha256"] == digest(expected)
            assert assistant[-1] == b"QA_SESSION_B_RESTORED_OWN_HISTORY"
        sessions[session] = {
            "persistedSessionId": log[0]["id"], "priorBytes": len(was), "priorSha256": digest(was),
            "finalBytes": len(now), "finalSha256": digest(now), "originalBytesExactPrefix": True,
            "assistantBodiesSha256": [digest(body) for body in assistant],
        }
    assert sessions["A"]["persistedSessionId"] != sessions["B"]["persistedSessionId"]

    schedule = report["schedule"]
    assert schedule["dueUtc"] == same_due
    assert schedule["expectedFileSha256"] == digest(original_content)
    assert schedule["approval"]["capability"] == "fs.write" and schedule["approval"]["approvedOnce"]
    assert schedule["approval"]["markerMissingBeforeDecision"]
    settled = schedule["settled"]
    record = settled["record"]
    run_id = record["id"]
    assert settled["beforeAEnd"] and 0 < settled["rowsFromA"] < 121
    assert schedule["approval"]["runId"] == run_id
    assert record["source"] == "cron" and record["scheduledFor"] == same_due and record["status"] == "succeeded"
    assert when(rows[0]["utc"]) < when(record["startedAt"]) < when(record["finishedAt"]) < when(rows[-1]["utc"])
    requests = [x for x in provider if x["event"] == "schedule-model"]
    assert len(requests) == 2 and [req["step"] for req in requests] == ["edit-request","tool-receipt"]
    assert [{k:v for k,v in req.items() if k!="event"} for req in requests] == schedule["modelRequests"]
    assert when(rows[0]["utc"]) < when(requests[0]["utc"]) <= when(requests[1]["utc"]) < when(rows[-1]["utc"])
    assert "Updated" in schedule["toolReceipt"] and digest(original_content) in schedule["toolReceipt"]
    assert bytes_for(raw/"scheduled-file-before-restart.txt") == bytes_for(raw/"scheduled-file-final.txt") == original_content
    assert settled["sha256"] == schedule["afterRestart"]["sha256"] == digest(original_content)
    assert schedule["afterRestart"]["sameJobAndRun"] and schedule["afterRestart"]["sameFileBytesAndMtime"]
    assert schedule["afterRestart"]["executions"] == 1 and schedule["afterRestart"]["modelCalls"] == 2

    physical_dir = raw / "physical-disk"
    disk = {}
    for stage in (("before","final") if platform == "windows" else ()):
        directory = physical_dir / stage
        metadata_path = directory/"disk-metadata.json"
        metadata = read(metadata_path)
        assert metadata["stage"] == stage and metadata["scheduleRunId"] == run_id
        assert metadata["endpointExists"] == (stage == "before")
        compare_identity = identity(initial if stage == "before" else restarted)
        assert (metadata["pid"], metadata["instanceId"]) == compare_identity
        assert metadata["workspaceFileExpected"] == digest(original_content)
        assert metadata["jobSourceExpected"] == schedule["jobDigest"]
        evidence = {}
        for item in metadata["artifacts"]:
            name = item["file"]
            assert name in {"run-ledger.jsonl","persisted-job.json","actual-workspace-file.txt"}
            copied = bytes_for(directory/name)
            assert len(copied) == item["bytes"] and digest(copied) == item["sha256"]
            evidence[name] = {"sha256": item["sha256"], "bytes": item["bytes"], "mtimeUtc": item["mtimeUtc"]}
        assert bytes_for(directory/"actual-workspace-file.txt") == original_content
        assert digest(bytes_for(directory/"persisted-job.json")) == schedule["jobDigest"]
        persisted_job = read(directory/"persisted-job.json")
        assert persisted_job["id"] == schedule["id"] and persisted_job["schedule"]["timezone"] == "UTC"
        ledger = events(directory/"run-ledger.jsonl")
        assert len(ledger) == 3 and {x["id"] for x in ledger} == {run_id}
        assert [x["revision"] for x in ledger] == [1,2,3]
        assert [x["status"] for x in ledger] == ["queued","running","succeeded"]
        assert ledger[-1] == record
        additional = read(directory/"scheduler-session-metadata.json")
        assert additional["stage"] == stage and additional["scheduleRunId"] == run_id
        for item in additional["artifacts"]:
            copied = bytes_for(directory/item["file"])
            assert len(copied) == item["bytes"] and digest(copied) == item["sha256"]
            evidence[item["file"]] = {"sha256": item["sha256"], "bytes": item["bytes"], "mtimeUtc": item["mtimeUtc"]}
        evidence["scheduledToolAndApproval"] = verify_tool_and_approval(directory, schedule)
        disk[stage] = evidence
    if platform == "linux":
        for stage, label in (("before","during-stream"),("final","after-restart")):
            disk[stage] = linux_disk_snapshot(raw.parent/f"linux-disk-{label}", schedule)
        assert when((raw.parent/"linux-disk-during-stream/captured-utc.txt").read_text().strip()) < when(rows[-1]["utc"])
        assert when((raw.parent/"linux-disk-after-restart/captured-utc.txt").read_text().strip()) >= when(report["finished"])
    if disk:
        assert set(disk) == {"before", "final"}
        assert disk["before"] == disk["final"]
        if platform == "windows":
            assert when(read(physical_dir/"before/disk-metadata.json")["atUtc"]) < when(rows[-1]["utc"])
            assert when(read(physical_dir/"final/disk-metadata.json")["atUtc"]) > when(report["finished"])

    return {
        "sourceDirectory": str(raw), "version": report["appVersion"], "fixtureSha256": report["harnessSha256"],
        "startUtc": report["streamStartedAt"], "endUtc": report["streamFinishedAt"],
        "fullStreamMs": report["streamDurationMs"], "providerFirstToLastRowMs": physical_duration,
        "rows": len(rows), "reconnectBackfillRows": len(live)-len(after_live), "nextRows": len(after_live)-1,
        "initialAgentPeakRssBytes": max(s["peakRssBytes"] for s in report["samples"] if s["pid"] == initial["pid"]),
        "rowDeliveryLatencyP95Ms": delays[(len(delays)*95+99)//100-1], "rowDeliveryLatencyMaxMs": delays[-1],
        "streamSha256": digest(expected_a), "initialAgent": identity(initial), "restartAgent": identity(restarted),
        "sessions": sessions, "parallelBSameAgent": True, "bFinishedAtRow": report["parallel"]["aRowsAtClientFinish"],
        "scheduledInsideA": {
            "jobId": schedule["id"], "runId": run_id, "dueUtc": same_due, "startedAt": record["startedAt"],
            "finishedAt": record["finishedAt"], "triggerAfterDueMs": ms(same_due, record["startedAt"]),
            "fileWrittenAtARow": settled["rowsFromA"], "realModelRequestCount": len(requests),
            "exactlyOneExecutionAcrossAgentRestart": True, "fileSha256": digest(original_content),
            "bytes": len(original_content), "actualDiskSnapshots": disk,
        },
        "buildModules": report["build"], "cleanupVerified": True,
    }

def verify_tool_and_approval(folder, schedule):
    record = schedule["settled"]["record"]
    ledger = events(folder/"approval-audit.jsonl")
    assert len(ledger) == 1
    approved = ledger[0]
    assert approved["id"] and approved["approvalId"] == schedule["approval"]["id"]
    assert approved["runId"] == record["id"] and approved["jobId"] == record["jobId"]
    assert approved["sessionId"] == "run:" + record["id"]
    assert approved["capability"] == "fs.write" and approved["canonicalTarget"].endswith("qa-sustained-实测.txt")
    assert approved["resolution"]["approved"] and approved["resolution"]["scope"] == "once"
    transcript = events(folder/"scheduled-agent-transcript.jsonl")
    messages = [row["message"] for row in transcript if row["type"] == "message"]
    assert [m["role"] for m in messages] == ["user","assistant","toolResult","assistant"]
    assert "QA_SUSTAINED_SCHEDULED_WRITE" in message_content(messages[0])
    tools = [c for c in messages[1]["content"] if c["type"] == "toolCall"]
    assert len(tools) == 1
    invocation = tools[0]
    assert invocation["name"] == messages[2]["toolName"] == "edit"
    assert invocation["id"] == messages[2]["toolCallId"]
    assert invocation["arguments"] == {"content": original_content.decode(), "expectedSha256":"missing", "path":"qa-sustained-实测.txt"}
    assert not messages[2]["isError"] and message_content(messages[2]) == schedule["toolReceipt"]
    assert message_content(messages[3]) == "QA_SUSTAINED_SCHEDULED_WRITE_COMPLETE"
    return {"approvalId": approved["approvalId"], "capability": approved["capability"],
            "approvalScope": approved["resolution"]["scope"], "toolCallId": invocation["id"], "tool": invocation["name"]}

def linux_disk_snapshot(folder, schedule):
    record = schedule["settled"]["record"]
    expected_hashes = {
        row.split(maxsplit=1)[1]: row.split(maxsplit=1)[0]
        for row in (folder/"sha256sums.txt").read_text().splitlines() if row.strip()
    }
    assert set(expected_hashes) == {"run-ledger.jsonl","installed-job.json","workspace-file.txt","approval-audit.jsonl","scheduled-agent-transcript.jsonl"}
    evidence = {}
    for filename, expected_hash in expected_hashes.items():
        data = bytes_for(folder/filename)
        assert digest(data) == expected_hash
        evidence[filename] = {"sha256": expected_hash, "bytes": len(data)}
    ledger = events(folder/"run-ledger.jsonl")
    assert len(ledger) == 3 and {x["id"] for x in ledger} == {record["id"]}
    assert [x["revision"] for x in ledger] == [1,2,3]
    assert [x["status"] for x in ledger] == ["queued","running","succeeded"] and ledger[-1] == record
    assert expected_hashes["installed-job.json"] == schedule["jobDigest"]
    persisted_job = read(folder/"installed-job.json")
    assert persisted_job["id"] == record["jobId"] and persisted_job["schedule"]["timezone"] == "UTC"
    assert bytes_for(folder/"workspace-file.txt") == original_content
    size, mtime = (folder/"workspace-file-stat.txt").read_text().strip().split(maxsplit=1)
    assert int(size) == len(original_content)
    evidence["workspace-file.txt"]["mtime"] = mtime
    evidence["scheduledToolAndApproval"] = verify_tool_and_approval(folder, schedule)
    return evidence

def sha_fields(report, a, b):
    assert report[a] == report[b]
    return report[a]

summary = {"result":"pass", "windows": measure(target/"windows-raw", "windows")}
if len(sys.argv) > 1:
    summary["linux"] = measure(Path(sys.argv[1]).resolve(), "linux")
    win, lin = summary["windows"], summary["linux"]
    assert win["buildModules"] == lin["buildModules"]
    for session in ("A", "B"):
        assert win["sessions"][session]["assistantBodiesSha256"] == lin["sessions"][session]["assistantBodiesSha256"]
    assert win["streamSha256"] == lin["streamSha256"]
    assert win["scheduledInsideA"]["fileSha256"] == lin["scheduledInsideA"]["fileSha256"]
path = target / ("verified-integrated-cross-platform.json" if "linux" in summary else "verified-integrated-windows.json")
data = json.dumps(summary,ensure_ascii=False,indent=2)+"\n"
path.write_text(data)
print(data,end="")
