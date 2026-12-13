"""Offline recomputation of the bundled synthetic 41.5 sample. Standard library only."""

import csv
import json
from collections import Counter, defaultdict
from datetime import datetime, timedelta
from decimal import Decimal, ROUND_DOWN
from pathlib import Path
from statistics import median

REPORTS = Path(__file__).resolve().parents[2] / "docs/reports/p6"
GROUP = ("protocol_version", "project_group", "version_group", "baton_version", "risk_start", "mode")
MINUTES = ("prep_min", "cert_min", "reply_min", "investigate_min", "acceptance_min",
           "rework_min", "shared_min")
UNKNOWN = "unknown"
ABSENT = {UNKNOWN, "pending", "not_reached", "na"}
WINDOW = timedelta(days=7)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def load_sample():
    with (REPORTS / "sampling-template-20261212.csv").open(encoding="utf-8", newline="") as f:
        header, = csv.reader(f)
    with (REPORTS / "sampling-synthetic-20261212.csv").open(encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f, strict=True)
        require(reader.fieldnames == header, "sample must use the sampling template")
        rows = list(reader)
    ledger = REPORTS / "sampling-synthetic-evidence-20261212.json"
    return rows, json.loads(ledger.read_text(encoding="utf-8"))


def stamp(value):
    if value in ABSENT:
        return None
    require(value.endswith("Z"), "expected UTC timestamp")
    return datetime.fromisoformat(value[:-1] + "+00:00")


def amount(value):
    number = Decimal(value)
    require(number.is_finite() and number >= 0, "negative or non-finite value")
    return number


def ratio(numerator, denominator):
    return round(float(numerator / denominator), 6) if denominator else UNKNOWN


def check_shared_costs(rows, costs):
    # start_order points to beneficiaries in this synthetic ledger. Split BEFORE grouping.
    by_order = {int(r["start_order"]): r for r in rows}
    require(len(by_order) == len(rows), "duplicate start order")
    shares = defaultdict(dict)
    seen = {}
    for cost in costs:
        ref = cost["ref"]
        require(seen.setdefault(ref, cost) == cost, "conflicting shared cost")
        orders = sorted(cost["beneficiaries"])
        require(orders and len(set(orders)) == len(orders) and set(orders) <= by_order.keys(),
                "invalid shared cost beneficiaries")
        total = amount(cost["total_min"])
        part = (total / len(orders)).quantize(Decimal("0.01"), rounding=ROUND_DOWN)
        for order in orders:
            shares[order][ref] = part
        shares[orders[0]][ref] += total - part * len(orders)
    for order, row in by_order.items():
        refs = [] if row["shared_cost_refs"] == "na" else row["shared_cost_refs"].split("+")
        require(sorted(refs) == sorted(shares[order]), "shared cost references disagree")
        if row["shared_min"] not in ABSENT:
            allocated = sum(shares[order].values())
            require(amount(row["shared_min"]) == allocated, "shared cost counted incorrectly")


def effort(rows):
    known = Counter()
    missing = Counter()
    incomplete = 0
    for row in rows:
        gaps = [col for col in MINUTES if row[col] in ABSENT]
        incomplete += bool(gaps)
        missing.update(gaps)
        for col in MINUTES:
            if col not in gaps:
                known[col] += amount(row[col])
    accepted = sum(r["user_decision"] == "accepted" for r in rows)
    subtotal = sum(known.values())
    waits = [amount(r["quota_wait_min"]) for r in rows if r["quota_wait_min"] not in ABSENT]
    return {
        "known_by_category": {k: known.get(k, UNKNOWN) for k in MINUTES},
        "known_min": subtotal if known else UNKNOWN,
        "missing_tasks": incomplete, "missing_cells": sum(missing.values()), "missing_by_category": missing,
        "total_min": UNKNOWN if incomplete else subtotal, "accepted": accepted,
        "min_per_accepted": UNKNOWN if incomplete else ratio(subtotal, accepted),
        "lower_bound_per_accepted": ratio(subtotal, accepted) if known else UNKNOWN,
        "quota_wait_min_known": sum(waits) if waits else UNKNOWN,
        "quota_wait_missing": len(rows) - len(waits),
    }


def efficiency(rows):
    mid = Counter(r["midcourse_intervention"] for r in rows)
    missing = len(rows) - mid["yes"] - mid["no"]
    ready = Counter(r["ready_status"] for r in rows)
    durations = []
    for row in rows:
        if row["ready_status"] != "reached":
            continue
        start, end = stamp(row["started_at"]), stamp(row["first_mergeable_at"])
        if start is not None and end is not None:
            durations.append((end - start).total_seconds() / 60)
    return {
        "no_intervention": mid["no"], "started": len(rows), "intervention_unknown": missing,
        "no_intervention_rate": UNKNOWN if missing else ratio(mid["no"], len(rows)),
        "reached": ready["reached"], "not_reached": ready["not_reached"],
        "pending": ready["pending"], "ready_unknown": ready[UNKNOWN],
        "reached_missing_time": ready["reached"] - len(durations),
        "minutes_sorted": sorted(durations), "median_min": median(durations) if durations else UNKNOWN,
    }


def audits(rows):
    def reviewed(hits, total):
        pairs = [
            (int(r[hits]), int(r[total])) for r in rows
            if r[hits] not in ABSENT and r[total] not in ABSENT
        ]
        require(all(0 <= a <= b for a, b in pairs), "invalid review counts")
        n, d = sum(a for a, _ in pairs), sum(b for _, b in pairs)
        na = sum(r[hits] == r[total] == "na" for r in rows)
        return dict(hits=n, assessed=d, unknown_tasks=len(rows) - len(pairs) - na, na=na, rate=ratio(n, d))

    waiver = Counter(r["waiver_used"] for r in rows if r["task_status"] == "DONE")
    assessed = waiver["yes"] + waiver["no"]
    return {
        "false_blocks": reviewed("false_blocks", "benign_gates"),
        "review_misses": reviewed("review_misses", "defective_reviews"),
        "waivers": dict(used=waiver["yes"], assessed_done=assessed,
                        unknown_done=sum(waiver.values()) - assessed, rate=ratio(waiver["yes"], assessed)),
    }


def window_audits(tasks, entries, receipts):
    # Keep only fully observed deliveries. A DONE waiver belongs to the task, not each entry.
    refs = defaultdict(list)
    for ref, (task, entry) in entries.items():
        if entry["coverage"] == "full":
            refs[task].append(ref)
    scoped = []
    for row in tasks:
        keys = refs[row["sample_id"]]
        if not keys:
            continue
        evidence = {}
        for ref in keys:
            entry = entries[ref][1]
            for item in receipts.get(ref, []):
                if stamp(entry["merged_at"]) <= stamp(item["at"]) < stamp(entry["quality_cutoff_at"]):
                    require(evidence.setdefault(item["ref"], item) == item, "conflicting audit receipt")
        counts = Counter(item["outcome"] for item in evidence.values())
        measured = row.copy()
        for hit, total, outcome, other in (
            ("false_blocks", "benign_gates", "false_block", "confirmed_pass"),
            ("review_misses", "defective_reviews", "missed", "caught"),
        ):
            if row[total] == "na":
                continue
            if all(ref in receipts for ref in keys):
                measured[hit] = counts[outcome]
                measured[total] = counts[outcome] + counts[other]
            else:
                measured[hit] = measured[total] = UNKNOWN
        scoped.append(measured)
    return {"tasks": len(scoped), **audits(scoped)}


def merged_entries(rows):
    # All delivery columns are positionally aligned. Never expand task measures here.
    entries = {}
    for row in rows:
        cols = list(row)
        cols = cols[cols.index("delivery_ref"):]
        parts = [row[k].split("^") for k in cols]
        require(len({len(p) for p in parts}) == 1, "unaligned delivery columns")
        for values in zip(*parts):
            entry = dict(zip(cols, values))
            if entry["merge_status"] not in ("merged", "reverted"):
                continue
            ref = entry["delivery_ref"]
            require(ref not in ABSENT, "merged delivery must be identifiable")
            record = (row["sample_id"], entry)
            require(entries.setdefault(ref, record) == record, "conflicting delivery attribution")
            merged = stamp(entry["merged_at"])
            if merged is not None:
                start, cutoff = stamp(row["started_at"]), stamp(row["cutoff_at"])
                require((not start or start <= merged) and merged < cutoff, "merge outside task window")
    return entries


def observed_signals(events, entries, as_of):
    times = defaultdict(dict)
    repeats = 0
    for event in events:
        ref = event["delivery_ref"]
        require(ref in entries, "unlinked synthetic signal")
        received = stamp(event["received_at"])
        happened = stamp(event["occurred_at"])
        require(received and happened and happened <= received, "unverified signal time")
        if received >= as_of:
            continue
        require(event["kind"] in ("ci_failure", "revert", "hotfix"), "unexpected signal")
        key = event["kind"], event["source_ref"]
        if key in times[ref]:
            repeats += 1
            require(times[ref][key] == happened, "conflicting redelivery")
        times[ref][key] = happened
    return times, repeats


def observe(entry, signals, as_of):
    merged = stamp(entry["merged_at"])
    end = stamp(entry["quality_cutoff_at"])
    if not merged:
        require(entry["quality_window"] == UNKNOWN and entry["coverage"] != "full", "undated merge")
        return dict(window=UNKNOWN, coverage=UNKNOWN, attribution=UNKNOWN, kinds=[],
                    affected=None, reverted=None, defects=None, outside=0)
    window = "complete" if merged + WINDOW <= as_of else "open"
    require(end == min(merged + WINDOW, as_of) and entry["quality_window"] == window,
            "inconsistent seven-day window")
    coverage, attribution = entry["coverage"], entry["attribution"]
    full = coverage == "full"
    require(not full or (window == "complete" and attribution in ("matched", "no_signal")),
            "incomplete observation cannot be full")

    # The input ledger provides occurrence times. Receipt time only determines snapshot visibility.
    kinds = {kind for (kind, _), at in signals.items() if merged <= at < end}
    reported = entry["signal_kinds"]
    expected = set() if reported in ABSENT | {"none"} else set(reported.split("+"))
    require(expected == kinds, "signal summary disagrees with ledger")
    require(not kinds or attribution == "matched", "unattributed signal")
    require(not full or kinds or (reported == "none" and attribution == "no_signal"),
            "missing full-window signal evidence")
    undo = stamp(entry["reverted_at"])
    reverted = None
    if undo is not None:
        require(merged <= undo < end, "revert outside quality window")
        reverted = True
    elif full and entry["reverted_at"] == "not_reached":
        reverted = False
    defects = None if entry["confirmed_defects"] in ABSENT else int(entry["confirmed_defects"])
    require(defects is None or defects >= 0, "invalid defect count")
    if not full and defects == 0:
        defects = None
    affected = True if kinds else reverted
    return dict(window=window, coverage=coverage, attribution=attribution, kinds=sorted(kinds),
                affected=affected, reverted=reverted, defects=defects,
                outside=sum(not merged <= at < end for at in signals.values()))


def quality(items):
    merged = len(items)
    coverage = Counter(x["coverage"] for x in items)
    full = coverage["full"]

    def outcome(key):
        known = [x[key] for x in items if x[key] is not None]
        hits = sum(bool(value) for value in known)
        gaps = sum(x["coverage"] != "full" or x[key] is None for x in items)
        return dict(observed_deliveries=hits if known else UNKNOWN, incomplete=gaps,
                    rate=UNKNOWN if gaps else ratio(hits, merged))

    counts = [x["defects"] for x in items if x["defects"] is not None]
    defective = outcome("defects")
    return {
        "merged": merged, "coverage": coverage, "full": full, "without_full_coverage": merged - full,
        "coverage_rate": UNKNOWN if coverage[UNKNOWN] else ratio(full, merged),
        "windows": Counter(x["window"] for x in items),
        "attribution": Counter(x["attribution"] for x in items),
        "signals_by_kind": Counter(k for x in items for k in x["kinds"]),
        "affected": outcome("affected"), "reverted": outcome("reverted"),
        "defective": defective, "confirmed_defects_known": sum(counts) if counts else UNKNOWN,
        "confirmed_defects": sum(counts) if merged and not defective["incomplete"] else UNKNOWN,
    }


def group_tasks(rows, ledger):
    require(rows and ledger["synthetic"] is True and ledger["protocol_version"] == "synthetic_v1",
            "expected the synthetic protocol")
    require(all(None not in row and all(row.values()) for row in rows), "missing or extra CSV cells")
    require(len({r["sample_id"] for r in rows}) == len(rows), "duplicate task")
    snapshots = {stamp(row["as_of_at"]) for row in rows}
    require(len(snapshots) == 1 and None not in snapshots, "one frozen snapshot required")
    as_of = snapshots.pop()
    groups = defaultdict(list)
    for row in rows:
        require(row["protocol_version"] == ledger["protocol_version"], "protocol mismatch")
        require(row["mode"] in ("baton", "single_agent"), "unexpected comparison arm")
        require(row["task_status"] in ("QUEUED", "RUNNING", "WAITING_INPUT", "PAUSED", "RECOVERING",
                                       "DONE", "FINISHED", "FAILED", "CANCELLED"), "not a started task")
        require(row["ready_status"] in ("reached", "not_reached", "pending", UNKNOWN), "invalid readiness")
        require(row["midcourse_intervention"] in ("yes", "no", UNKNOWN), "invalid intervention")
        require(row["user_decision"] in ("accepted", "rejected", "no_feedback", "pending", UNKNOWN),
                "invalid decision")
        start, cutoff = stamp(row["started_at"]), stamp(row["cutoff_at"])
        require(cutoff and cutoff <= as_of and (not start or start < cutoff), "invalid task window")
        if start and row["followup"] in ("open", "complete"):
            limit = start + timedelta(days=30)
            require(cutoff == min(as_of, limit) and (row["followup"] == "complete") == (limit <= as_of),
                    "inconsistent task cutoff")
        for column in ("first_mergeable_at", "decision_at", "done_at", "terminal_at"):
            at = stamp(row[column])
            require(not at or ((not start or at >= start) and at < cutoff), "event outside task window")
        if row["user_decision"] in ("accepted", "rejected"):
            require(row["decision_ref"] not in ABSENT, "missing decision reference")
        mixed = bool({"version", "contract", "mode"} & set(row["changes"].split("+")))
        groups[tuple(row[k] for k in GROUP) + (mixed,)].append(row)
    return as_of, groups


def calculate(rows, ledger):
    as_of, groups = group_tasks(rows, ledger)
    check_shared_costs(rows, ledger["shared_costs"])
    entries = merged_entries(rows)
    signals, repeats = observed_signals(ledger["signals"], entries, as_of)
    deliveries = defaultdict(list)
    for ref, (task, entry) in entries.items():
        deliveries[task].append(observe(entry, signals[ref], as_of))

    results = []
    for key, tasks in sorted(groups.items()):
        items = [x for row in tasks for x in deliveries[row["sample_id"]]]
        results.append({
            "group": dict(zip(GROUP + ("mixed",), key)),
            "status": Counter(r["task_status"] for r in tasks),
            "decisions": Counter(r["user_decision"] for r in tasks),
            "matches": Counter(r["match_status"] for r in tasks),
            "followup": Counter(r["followup"] for r in tasks),
            "effort": effort(tasks), "efficiency": efficiency(tasks),
            "audits": audits(tasks), "quality": quality(items),
            "window_audits": window_audits(tasks, entries, ledger["audit_receipts"]),
        })
    return dict(synthetic=True, as_of=rows[0]["as_of_at"], window_days=WINDOW.days,
                started=len(rows), merged=len(entries), redeliveries=repeats,
                outside_window=sum(x["outside"] for group in deliveries.values() for x in group),
                groups=results)


if __name__ == "__main__":
    print(json.dumps(calculate(*load_sample()), indent=2, default=float, allow_nan=False))
