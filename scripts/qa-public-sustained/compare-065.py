import argparse
import json
from pathlib import Path
import re
import runpy

verify = runpy.run_path(str(Path(__file__).with_name("verify-run.py")))
identity = verify["IDENTITY"]


def compare(windows_raw, linux, require_shared_utc):
    windows = verify["load"](windows_raw / "report.json")
    assert windows["platform"] == "win32" and windows["arch"] == "x64"
    assert re.match(r"^10\.0\.19045", windows["release"])
    assert windows["appVersion"].startswith("pSpore 0.1.65 ")
    assert windows["result"] == "pass" and windows["backgroundAndHistoryPass"]
    assert linux["result"] == "pass" and linux["version"] == identity["version"]
    assert linux["commit"] == identity["commit"]
    assert windows["build"] == linux["buildModules"] == identity["buildModules"]
    assert windows["harnessSha256"] == linux["fixtureExecutedSha256"] == identity["fixtureExecutedSha256"]
    assert windows["streamDurationMs"] >= 1_200_000
    assert linux["timingAndResources"]["streamMs"] >= 1_200_000
    assert verify["contract"](windows) == linux["checks"], "Functional outcomes differ"

    win_schedule = verify["schedule_identity"](windows)
    linux_schedule = linux["scheduleIdentity"]
    shared_utc = win_schedule["dueUtc"] == linux_schedule["dueUtc"]
    assert shared_utc or not require_shared_utc, "Windows and Linux did not use the same UTC due time"
    if shared_utc:
        assert win_schedule == linux_schedule, "Same-deadline slot key or installed job source differs"
    else:
        assert win_schedule["slotKey"] != linux_schedule["slotKey"]
        assert win_schedule["jobSourceSha256"] != linux_schedule["jobSourceSha256"]

    base = windows["samples"][0]["instance"]
    windows_metrics = {
        **verify["delivery"](windows_raw),
        "streamMs": windows["streamDurationMs"],
        "peakRssBytes": max(row["peakRssBytes"] for row in windows["samples"] if row["instance"] == base),
        "sideFinishedAtRow": windows["parallel"]["aRowsAtClientFinish"],
        "scheduleCompletedAtRow": windows["schedule"]["settled"]["rowsFromA"],
    }
    return {
        "result": "pass",
        "sharedUtcDeadline": shared_utc,
        "scheduleBasis": "same-absolute-UTC" if shared_utc else "separate-UTC-slots",
        "strictlyComparedChecks": sorted(linux["checks"]),
        "windows": {"environment": "physical Win10 22H2 x64", "runtime": windows["node"],
                    "scheduleIdentity": win_schedule, "timingAndResources": windows_metrics},
        "linux": {"environment": linux["environment"], "runtime": linux["runtime"],
                  "scheduleIdentity": linux_schedule, "timingAndResources": linux["timingAndResources"]},
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--windows-raw", type=Path, required=True)
    parser.add_argument("--linux-summary", type=Path, required=True)
    parser.add_argument("--require-shared-utc", action="store_true")
    args = parser.parse_args()
    summary = compare(args.windows_raw, json.loads(args.linux_summary.read_bytes()), args.require_shared_utc)
    print(json.dumps(summary, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
