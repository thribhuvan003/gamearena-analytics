# Prints the experimental results from profile.py's CSV: statuses and sensitivity (split by
# how many readings a judged connection has), runs broken by missing readings, reading count
# vs timestamps, telemetry gaps, overlap, experimental metrics and group rates. No database.
# Run from the repo root: python -m proposals.stats_rules.report <per_connection.csv>

import csv
import sys
from collections import Counter, defaultdict

from proposals.stats_rules.profile import FPS_LIMITS, LATENCY_LIMITS
from proposals.stats_rules.stats_limits import EXPERIMENTAL_RULES, RULES, judge

SHARES = (0.05, 0.10, 0.25, 0.50)
RUNS = (5, 10, 30)
NEVER = 10**9   # a share or run that can never be reached: turns that test off
JUDGED = ("affected", "not_affected")
RULE_OF = {"fps": "low_fps", "latency": "high_latency"}
LIMITS = {"fps": FPS_LIMITS, "latency": LATENCY_LIMITS}


def number(row, key):
    value = row.get(key)
    return float(value) if value not in (None, "") else 0.0


# Status of one connection under one setting. With no override it is the stored status
# (per_connection.summarize); with overrides, connections that could not be judged keep their
# status and the others are judged again from their stored counts at that limit.
def status(row, prefix, limit=None, share=None, run=None, by_time=False):
    stored = row[f"{prefix}_status"]
    if stored not in (*JUDGED, "insufficient_data") or (limit is None and share is None and run is None and not by_time):
        return stored
    rule = RULES[RULE_OF[prefix]]
    limit = rule["limit"] if limit is None else limit
    setting = {**rule, "share": rule["share"] if share is None else share, "run": rule["run"] if run is None else run}
    valid = number(row, f"{prefix}_readings")
    bad, longest = number(row, f"{prefix}_{limit}_bad"), number(row, f"{prefix}_{limit}_run")
    if by_time:   # the timestamp-based variant: observed seconds for the minimum, the run in seconds
        return judge(setting, number(row, f"{prefix}_observed_s"), bad / valid * number(row, f"{prefix}_observed_s"), number(row, f"{prefix}_run_s"))
    return judge(setting, valid, bad, longest)


def pct(part, whole):
    return f"{100 * part / whole:.1f}%" if whole else "-"


def band(row, prefix):
    return "30-119" if number(row, f"{prefix}_readings") < 120 else "120+"


def sensitivity(rows, prefix):
    print(f"\n== {RULE_OF[prefix]}: sensitivity ({len(rows)} connections; for FPS only readings from first decode on)")
    print("limit | rule | judged | affected | % | 30-119 readings: affected/judged | 120+: affected/judged | insufficient_data (with >= 1 bad) | metric_missing | no_video | no_stats")
    settings = [(f"share >= {s:.0%}", s, NEVER) for s in SHARES]
    settings += [(f"run >= {r}", NEVER, r) for r in RUNS]
    settings += [(f"share >= 25% OR run >= {r}", 0.25, r) for r in RUNS]
    for limit in LIMITS[prefix]:
        for label, share, run in settings:
            st = [(row, status(row, prefix, limit, share, run)) for row in rows]
            c = Counter(s for _, s in st)
            judged = c["affected"] + c["not_affected"]
            bands = {b: [s for row, s in st if s in JUDGED and band(row, prefix) == b] for b in ("30-119", "120+")}
            short_bad = sum(1 for row, s in st if s == "insufficient_data" and number(row, f"{prefix}_{limit}_bad") > 0)
            print(
                f"{limit} | {label} | {judged} | {c['affected']} | {pct(c['affected'], judged)} | "
                + " | ".join(f"{b.count('affected')}/{len(b)} {pct(b.count('affected'), len(b))}" for b in bands.values())
                + f" | {c['insufficient_data']} ({short_bad}) | {c['metric_missing']} | {c['no_video']} | {c['no_stats']}"
            )


def missing_breaks(rows):
    print("\n== runs ended by a missing reading (approved rules)")
    for prefix in RULE_OF:
        rule = RULES[RULE_OF[prefix]]
        judged = [r for r in rows if r[f"{prefix}_status"] in JUDGED]
        breaks = sum(number(r, f"{prefix}_breaks") for r in judged)
        runs = sum(number(r, f"{prefix}_runs") for r in judged)
        with_breaks = sum(1 for r in judged if number(r, f"{prefix}_breaks") > 0)
        # Would the status change if a missing reading did not end a run?
        flipped = sum(
            1 for r in judged
            if r[f"{prefix}_status"] == "not_affected" and number(r, f"{prefix}_run_ignoring_missing") >= rule["run"]
        )
        print(f"  {RULE_OF[prefix]}: {int(breaks)} splits in {int(runs)} runs, in {with_breaks} of {len(judged)} judged connections; "
              f"{flipped} not_affected would become affected if missing readings did not end runs")


def reading_count_vs_time(rows):
    print("\n== reading count vs timestamp-based (approved rules)")
    for prefix in RULE_OF:
        changed = Counter((status(r, prefix), status(r, prefix, by_time=True)) for r in rows if status(r, prefix) != status(r, prefix, by_time=True))
        print(f"  {RULE_OF[prefix]}: {sum(changed.values())} connections change status: {dict(changed)}")


def telemetry_gaps(rows):
    with_stats = [r for r in rows if r["has_client_stats"] == "True" and r["stats_last_ms"]]
    print(f"\n== telemetry gaps ({len(with_stats)} connections with client readings)")
    facts = {
        "stats end > 15 s before disconnect": lambda r: number(r, "end_gap_seconds") > 15,
        "stats end > 60 s before disconnect": lambda r: number(r, "end_gap_seconds") > 60,
        "internal gap > 2 s (at least one)": lambda r: number(r, "internal_gaps") > 0,
        "last reading after disconnected_at": lambda r: r["end_gap_seconds"] != "" and number(r, "end_gap_seconds") < 0,
    }
    for label, test in facts.items():
        group = [r for r in with_stats if test(r)]
        cells = [f"{RULE_OF[p]} affected {sum(1 for r in group if r[f'{p}_status'] == 'affected')} / not_affected {sum(1 for r in group if r[f'{p}_status'] == 'not_affected')}" for p in RULE_OF]
        print(f"  {label}: {len(group)} ({pct(len(group), len(with_stats))}) | " + " | ".join(cells))
    print("  by outcome (stats end > 15 s / > 60 s before disconnect / internal gap):")
    for outcome in sorted({r["outcome"] for r in with_stats}):
        group = [r for r in with_stats if r["outcome"] == outcome]
        cells = [pct(sum(1 for r in group if test(r)), len(group)) for test in list(facts.values())[:3]]
        print(f"    {outcome} ({len(group)}): " + " / ".join(cells))
    totals = sorted(number(r, "internal_gap_seconds") for r in with_stats if number(r, "internal_gaps") > 0)
    print(f"  internal gaps: {int(sum(number(r, 'internal_gaps') for r in with_stats))} gaps; per connection with gaps, total length "
          f"median {totals[len(totals) // 2]:.0f} s, longest {totals[-1]:.0f} s, over 1 h in {sum(1 for t in totals if t > 3600)}")


def overlap(rows):
    st = [{p: r[f"{p}_status"] for p in RULE_OF} for r in rows]
    judged_any = [s for s in st if any(v in JUDGED for v in s.values())]
    judged_all = [s for s in st if all(v in JUDGED for v in s.values())]
    affected_any = [s for s in st if "affected" in s.values()]
    print("\n== low_fps and high_latency together (approved rules; latency is raw, unit unconfirmed)")
    print(f"  judged on at least one: {len(judged_any)} | judged on both: {len(judged_all)} | affected on at least one: {len(affected_any)} "
          f"({pct(len(affected_any), len(judged_any))} of judged on at least one)")
    for a, b in (("fps", "latency"), ("latency", "fps")):
        both = [s for s in judged_all if s[a] == "affected"]
        print(f"  of {RULE_OF[a]} affected and judged on both ({len(both)}): {pct(sum(1 for s in both if s[b] == 'affected'), len(both))} also {RULE_OF[b]}")
    total = lambda key: sum(number(r, key) for r in rows)
    n, low, high, low_high = (total(k) for k in ("both_n", "both_low_fps", "both_high_latency", "both_low_fps_high_latency"))
    print(f"  same second after video ({n:.0f} s): latency > 100 in {pct(low_high, low)} of FPS < 30 seconds, {pct(high - low_high, n - low)} of other seconds")
    for s in JUDGED:
        group = [r for r in rows if r["fps_status"] == s]
        print(f"  low_fps {s}: reconnect_count > 0 in {pct(sum(1 for r in group if number(r, 'reconnect_count') > 0), len(group))}")


def max_32(rows):
    group = [r for r in rows if r["fps_status"] in JUDGED and number(r, "fps_max") <= 32]
    affected = sum(1 for r in group if r["fps_status"] == "affected")
    total = sum(1 for r in rows if r["fps_status"] == "affected")
    print(f"\n== judged on FPS and never above 32 FPS after first decode: {len(group)} | affected {affected} ({pct(affected, total)} of all low_fps affected)")


def experimental(rows):
    print("\n== experimental (not used to classify): status at the starting limit")
    for name in EXPERIMENTAL_RULES:
        c = Counter(r.get(f"{name}_status") for r in rows if r["has_client_stats"] == "True")
        judged = c["affected"] + c["not_affected"]
        print(f"  {name}: judged {judged}, affected {c['affected']} ({pct(c['affected'], judged)}), insufficient_data {c['insufficient_data']}, metric_missing {c['metric_missing']}")
    print("== per-connection mean, connections with values (p05 / p25 / p50 / p75 / p95)")
    for metric in ("fps", "latency", "jitter", "skippedFrames", "decodeDuration", "encodeDuration", "accumulatedFrames"):
        values = sorted(number(r, f"mean_{metric}") for r in rows if r.get(f"mean_{metric}") not in (None, ""))
        cut = lambda q: values[min(len(values) - 1, int(q * len(values)))]
        print(f"  {metric} ({len(values)}): " + " / ".join(f"{cut(q):.2f}" for q in (0.05, 0.25, 0.5, 0.75, 0.95)))


def groups(rows):
    print("\n== by group, approved rules: affected / judged (under 30 judged = small)")
    for key in ("os_browser", "device_type", "outcome"):
        print(f"  {key}")
        by = defaultdict(list)
        for r in rows:
            by[f"{r['os_name']} / {r['browser_name']}" if key == "os_browser" else r[key]].append(r)
        for value, group in sorted(by.items(), key=lambda kv: -len(kv[1])):
            cells = []
            for p in RULE_OF:
                judged = [r for r in group if r[f"{p}_status"] in JUDGED]
                affected = sum(1 for r in judged if r[f"{p}_status"] == "affected")
                cells.append(f"{RULE_OF[p]} {affected}/{len(judged)} " + (pct(affected, len(judged)) if len(judged) >= 30 else "small"))
            print(f"    {value} (n {len(group)}): " + " | ".join(cells))


def main():
    rows = list(csv.DictReader(open(sys.argv[1], encoding="utf-8")))
    for prefix in RULE_OF:
        sensitivity(rows, prefix)
    max_32(rows)
    missing_breaks(rows)
    reading_count_vs_time(rows)
    telemetry_gaps(rows)
    overlap(rows)
    experimental(rows)
    groups(rows)


if __name__ == "__main__":
    main()
