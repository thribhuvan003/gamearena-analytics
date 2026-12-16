// Trend.tsx: one metric's card on /stats: its typical value over the range with the connections behind it, and the trend per start day.

import Link from "next/link";
import DailyChart, { type DayPoint } from "@/components/stats/DailyChart";
import { formatNumber, formatReading } from "@/lib/format";
import { cohortView, href, hrefString } from "@/lib/links";
import { DAY_MIN, type Metric, type Range, type Stats } from "@backend/queries";

const UNIT: Record<Metric, string> = { fps: "frames per second", latency: "unit pending", jitter: "unit pending", bitrate: "unit pending" };

export default function Trend({ range, metric, stats, every }: { range: Range; metric: Metric; stats: Stats; every: string[] }) {   // every = each day shown, in order
  const overall = stats.period.find((row) => row.metric === metric);
  const byDay = new Map(stats.days.filter((row) => row.metric === metric).map((row) => [row.day, row]));
  const points: DayPoint[] = every.map((day) => {
    const row = byDay.get(day);
    return { day, n: row?.n ?? 0, typical: row && row.n >= DAY_MIN ? row.typical : null, link: hrefString(range, cohortView({ kind: "stats", has: metric, day })) };
  });
  return (
    <section className="card panel" aria-label={metric}>
      <div className="panel-head">
        <h2>{metric}</h2>
        <span className="panel-sub">{UNIT[metric]}</span>
      </div>
      {overall ? (
        <>
          <p className="trend-head">
            Typical <b>{formatReading(overall.typical)}</b> <small>(median of connection medians)</small> · <Link href={href(range, cohortView({ kind: "stats", has: metric }))} prefetch={false} className="num-link">{formatNumber(overall.n)}</Link> connections
            {" "}(<Link href={href(range, cohortView({ kind: "stats", has: metric, short: true }))} prefetch={false} className="num-link">{formatNumber(overall.short)}</Link> measured under 30 s; included)
          </p>
          <DailyChart points={points} min={DAY_MIN} label={`Typical ${metric} per start day`} />
        </>
      ) : <p className="empty">No {metric} readings in this period.</p>}
    </section>
  );
}
