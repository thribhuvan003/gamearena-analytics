# The numbers behind the metric specification: for each proposed chart, its population and
# its values, from profile.py's CSV (one row per connection). No database.
# Connection means are over the stream period (readings from first decode on).
# Run from the repo root: python -m proposals.stats_rules.spec_report <per_connection.csv>

import csv
import sys
from collections import defaultdict
from datetime import date, timedelta
from statistics import median

MIN_READINGS = 30   # as the low-FPS rule: a connection needs 30 valid readings of the metric
MIN_GROUP = 30      # a group (week, OS x browser cell) needs 30 connections to be shown
METRICS = ("fps", "latency", "jitter", "bitrate", "downloadSpeed")


def number(row, key):
    value = row.get(key)
    return float(value) if value not in (None, "") else None


def pct(part, whole):
    return f"{100 * part / whole:.1f}%" if whole else "-"


def quantiles(values):
    values = sorted(values)
    cut = lambda q: values[min(len(values) - 1, int(q * len(values)))]
    return " / ".join(f"{cut(q):.1f}" for q in (0.05, 0.25, 0.5, 0.75, 0.95)) if values else "-"


def week(day):
    d = date.fromisoformat(day)
    return (d - timedelta(days=d.weekday())).isoformat()   # Monday, as date_trunc('week')


def measured(rows, metric):   # connections with enough stream-period readings of the metric, and their mean
    return [(r, number(r, f"stream_mean_{metric}")) for r in rows if (number(r, f"stream_n_{metric}") or 0) >= MIN_READINGS]


def bands(values, edges):
    counts = [0] * (len(edges) + 1)
    for v in values:
        counts[sum(1 for e in edges if v >= e)] += 1
    names = [f"below {edges[0]:g}"] + [f"{a:g} to <{b:g}" for a, b in zip(edges, edges[1:])] + [f"{edges[-1]:g}+"]
    return list(zip(names, counts))


def main():
    rows = list(csv.DictReader(open(sys.argv[1], encoding="utf-8")))
    total = len(rows)
    with_stats = [r for r in rows if r["has_client_stats"] == "True"]
    print(f"connections {total}, with client stats {len(with_stats)} ({pct(len(with_stats), total)})")

    print("\n== per metric: connections with >= 30 stream readings, and their connection means (p05 / p25 / p50 / p75 / p95)")
    for metric in METRICS:
        m = measured(rows, metric)
        print(f"  {metric}: {len(m)} connections | {quantiles(v for _, v in m)}")

    print("\n== FPS: connection means in 1-FPS bins near 30 and 60 (does a 60 FPS stream average below 60?)")
    fps = [v for _, v in measured(rows, "fps")]
    for lo, hi in ((26, 33), (55, 62)):
        print("  " + " | ".join(f"{b}: {sum(1 for v in fps if b <= v < b + 1)}" for b in range(lo, hi)))
    for edges in ((20, 30, 45, 60), (20, 28, 45, 58)):
        print(f"  bands {edges}: " + " | ".join(f"{n} {c} ({pct(c, len(fps))})" for n, c in bands(fps, edges)))

    print("\n== latency: connection mean over the stream period vs over all readings (the latency rule uses all readings)")
    both = [(number(r, "stream_mean_latency"), number(r, "latency_mean")) for r in rows
            if (number(r, "stream_n_latency") or 0) >= MIN_READINGS and number(r, "latency_mean") is not None]
    diffs = [a - b for a, b in both]
    print(f"  {len(both)} connections; stream minus all: {quantiles(diffs)}; |diff| > 10: {sum(1 for d in diffs if abs(d) > 10)}")
    for metric, edges in (("latency", (25, 50, 100, 200)), ("jitter", (10, 20, 30, 50)), ("bitrate", ()), ("downloadSpeed", ())):
        if edges:
            m = [v for _, v in measured(rows, metric)]
            print(f"  {metric} bands {edges} (raw): " + " | ".join(f"{n} {c} ({pct(c, len(m))})" for n, c in bands(m, edges)))

    print("\n== by browser: median of connection means (are browsers on the same scale?)")
    by = defaultdict(list)
    for r in rows:
        by[r["browser_name"]].append(r)
    for browser, group in sorted(by.items(), key=lambda kv: -len(kv[1])):
        cells = []
        for metric in METRICS:
            m = [v for _, v in measured(group, metric)]
            cells.append(f"{metric} {median(m):.1f} (n {len(m)})" if len(m) >= MIN_GROUP else f"{metric} small (n {len(m)})")
        print(f"  {browser}: " + " | ".join(cells))

    print("\n== weekly (connection start, UTC, week from Monday): connections | with stats | FPS: n, mean of means, median, low-FPS rule | latency: n, median")
    weeks = defaultdict(list)
    for r in rows:
        weeks[week(r["day"])].append(r)
    for w in sorted(weeks):
        group = weeks[w]
        f = [v for _, v in measured(group, "fps")]
        l = [v for _, v in measured(group, "latency")]
        judged = [r for r in group if r["fps_status"] in ("affected", "not_affected")]
        low = sum(1 for r in judged if r["fps_status"] == "affected")
        stats = sum(1 for r in group if r["has_client_stats"] == "True")
        fps_text = f"{len(f)}, {sum(f) / len(f):.1f}, {median(f):.1f}" if f else "0"
        print(f"  {w}: {len(group)} | {pct(stats, len(group))} | {fps_text}, {low}/{len(judged)} {pct(low, len(judged))} | {len(l)}, {median(l) if l else '-'}")

    print("\n== OS x browser: connections with >= 30 FPS readings | median mean FPS | low-FPS rule (cells with >= 30 only)")
    cells = defaultdict(list)
    for r in rows:
        cells[(r["device_type"], r["os_name"], r["browser_name"])].append(r)
    for dims, name in (((1, 2), "OS x browser"), ((0, 1), "device x OS"), ((0, 2), "device x browser"), ((0, 1, 2), "device x OS x browser")):
        grouped = defaultdict(list)
        for key, group in cells.items():
            grouped[tuple(key[i] for i in dims)].extend(group)
        shown = hidden = 0
        print(f"  {name}:")
        for key, group in sorted(grouped.items(), key=lambda kv: -len(kv[1])):
            f = [v for _, v in measured(group, "fps")]
            judged = [r for r in group if r["fps_status"] in ("affected", "not_affected")]
            if len(judged) < MIN_GROUP:
                hidden += len(group)
                continue
            shown += len(group)
            low = sum(1 for r in judged if r["fps_status"] == "affected")
            print(f"    {' / '.join(key)}: {len(group)} connections | {len(f)} with FPS data, median mean FPS {median(f):.1f} | low FPS {low} of {len(judged)} ({pct(low, len(judged))})")
        print(f"    (connections in cells shown {shown}, in cells under {MIN_GROUP} judged {hidden})")


if __name__ == "__main__":
    main()
