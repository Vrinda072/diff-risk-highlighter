#!/usr/bin/env python3
"""Summarize the pre-specified pilot endpoints. No third-party packages."""

import argparse
import csv
import json
import statistics
from collections import defaultdict


def count(row, key):
    n = int(row[key])
    if n < 0:
        raise ValueError(f"{key} must not be negative")
    return n


def summarize(rows):
    modes = ("baseline", "plan")
    pairs = defaultdict(dict)
    for row in rows:
        pid = row["participant_id"].strip()
        mode = row["condition"].strip().lower()
        if not pid or mode not in modes:
            raise ValueError("Each row needs a participant code and a baseline or plan condition")
        if mode in pairs[pid]:
            raise ValueError(f"{pid}: duplicate {mode} session")
        pairs[pid][mode] = row
    if not pairs:
        raise ValueError("No completed sessions supplied; a template is not evidence")

    included, excluded = [], []
    totals = {mode: dict(capped=0, missed=0, eligible=0) for mode in modes}
    opened_total = discarded_total = 0
    for pid, pair in sorted(pairs.items()):
        if set(pair) != set(modes) or any(r["technical_issue"].strip() for r in pair.values()):
            excluded.append(pid)
            continue
        if not all(r["pr_id"].strip() for r in pair.values()) or pair["baseline"]["pr_id"] == pair["plan"]["pr_id"]:
            raise ValueError(f"{pid}: use distinct PRs in the two conditions")
        entry = {"participant_id": pid}
        for mode in modes:
            row = pair[mode]
            eligible = count(row, "important_checks_eligible")
            found = count(row, "important_checks_found")
            budget = count(row, "budget_s")
            raw = row["first_verified_finding_s"].strip()
            capped = not raw
            seconds = float(raw) if raw else budget
            if budget != 480 or not 0 <= seconds <= budget or not 0 <= found <= eligible or eligible == 0:
                raise ValueError(f"{pid} {mode}: check budget, timing and finding totals")
            if capped != (found == 0):
                raise ValueError(f"{pid} {mode}: timing must be blank exactly when no important check was found")
            entry[mode] = {"seconds": seconds, "capped": capped, "missed": eligible - found, "eligible": eligible}
            totals[mode]["capped"] += int(capped)
            totals[mode]["missed"] += eligible - found
            totals[mode]["eligible"] += eligible
            if mode == "plan":
                opened = count(row, "flags_opened_unique")
                dismissed = count(row, "flags_dismissed_unique")
                if dismissed > opened:
                    raise ValueError(f"{pid}: dismissed flags cannot exceed opened flags")
                opened_total += opened
                discarded_total += dismissed
        entry["baseline_minus_plan_seconds"] = entry["baseline"]["seconds"] - entry["plan"]["seconds"]
        included.append(entry)
    if not included:
        raise ValueError("No complete paired sessions without technical failures")
    return {
        "complete_pairs": len(included),
        "excluded_pairs": len(excluded),
        "median_baseline_minus_plan_seconds": statistics.median(
            row["baseline_minus_plan_seconds"] for row in included
        ),
        "condition_totals": totals,
        "plan_dismissed_flags": discarded_total,
        "plan_opened_flags": opened_total,
        "pairs_private": included,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sessions_csv")
    args = parser.parse_args()
    try:
        with open(args.sessions_csv, newline="", encoding="utf-8-sig") as session_file:
            result = summarize(csv.DictReader(session_file))
    except (OSError, ValueError, KeyError, TypeError) as exc:
        parser.error(str(exc))
    print(json.dumps(result, indent=2))
