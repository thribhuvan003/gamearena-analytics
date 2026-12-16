// Trend.tsx: one metric's card on /stats: its typical value over the range with the connections behind it, and the typical value
// per UTC start day (Daily, default) or start week (Weekly), with a plain list of links underneath for keyboard access.

import Link from "next/link";
import Tabs from "@/components/charts/Tabs";
import DailyChart, { type DayPoint } from "@/components/stats/DailyChart";
import { formatNumber, formatReading, formatShortDay } from "@/lib/format";
import { cohortView, href, hrefString } from "@/lib/links";
import { DAY_MIN, type Metric, type Range, type Stats } from "@backend/queries";

const LABEL: Record<Metric, string> = { fps: "FPS", latency: "Latency", jitter: "Jitter", bitrate: "Bitrate" };
export const COLOR: Record<Metric, string> = { fps: "#0071e3", latency: "#e8590c", jitter: "#7048e8", bitrate: "#2b8a3e" };
const UNIT: Record<Metric, string> = { fps: "frames per second", latency: "unit pending", jitter: "unit pending", bitrate: "unit pending" };

function pointsFor(rows: { day?: string; week?: string; n: number; typical: number }[], dates: string[], field: "day" | "week", range: Range, metric: Metric): DayPoint[] {   // One point per date in order; dates without enough connections stay null
  const byDate = new Map(rows.map((row) => [row[field], row]));
  return dates.map((date) => {
    const row = byDate.get(date);
    return {
      day: date, n: row?.n ?? 0, typical: row && row.n >= DAY_MIN ? row.typical : null,
      link: hrefString(range, cohortView({ kind: "stats", has: metric, [field]: date })),
    };
  });
}

function PointList({ points, grain }: { points: DayPoint[]; grain: "day" | "week" }) {   // The plotted values as keyboard-reachable links
  return (
    <details className="trend-values">
      <summary>View these values as a list</summary>
      {points.filter((point) => point.typical !== null).map((point) => (
        <div key={point.day}>
          <Link href={point.link} prefetch={false}>{grain === "week" ? `Week of ${formatShortDay(point.day)}` : formatShortDay(point.day)}</Link>
          {`: ${formatReading(point.typical)} · ${formatNumber(point.n)} connections`}
        </div>
      ))}
    </details>
  );
}

export default function Trend({ range, metric, stats, every, weekStarts }: { range: Range; metric: Metric; stats: Stats; every: string[]; weekStarts: string[] }) {   // every = each day shown, weekStarts = each UTC Monday shown, both in order
  const overall = stats.period.find((row) => row.metric === metric);
  const daily = pointsFor(stats.days.filter((row) => row.metric === metric), every, "day", range, metric);
  const weekly = pointsFor(stats.weeks.filter((row) => row.metric === metric), weekStarts, "week", range, metric);
  return (
    <section className="card panel" aria-label={LABEL[metric]}>
      <div className="panel-head">
        <h2>{LABEL[metric]}</h2>
        <span className="panel-sub">{UNIT[metric]}</span>
      </div>
      {overall ? (
        <>
          <div className="trend-summary">
            <p className="trend-head"><b>{formatReading(overall.typical)}</b>{metric === "fps" && <span className="trend-unit">fps</span>}</p>
            <p className="trend-meta">
              Median of connection medians · <Link href={href(range, cohortView({ kind: "stats", has: metric }))} prefetch={false} className="num-link">{formatNumber(overall.n)}</Link> connections
              {" "}(<Link href={href(range, cohortView({ kind: "stats", has: metric, short: true }))} prefetch={false} className="num-link">{formatNumber(overall.short)}</Link> under 30 s)
            </p>
          </div>
          <Tabs tabs={[
            {
              name: "Daily",
              content: <><DailyChart points={daily} min={DAY_MIN} label={`Typical ${metric} per start day`} grain="day" color={COLOR[metric]} overall={overall.typical} /><PointList points={daily} grain="day" /></>,
            },
            {
              name: "Weekly",
              content: <><DailyChart points={weekly} min={DAY_MIN} label={`Typical ${metric} per start week`} grain="week" color={COLOR[metric]} overall={overall.typical} /><PointList points={weekly} grain="week" /></>,
            },
          ]} />
        </>
      ) : <p className="empty">No {metric} readings in this period.</p>}
    </section>
  );
}
