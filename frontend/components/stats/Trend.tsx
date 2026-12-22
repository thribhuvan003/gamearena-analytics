// Trend.tsx: one metric's card on /stats: its headline and the typical value per UTC start day or week (a line). fps also shows the
// share in each FPS_BANDS range, as numbers and one segmented bar. Every number and segment opens its connections.

import Link from "next/link";
import Tabs from "@/components/charts/Tabs";
import DailyChart, { type DayPoint } from "@/components/stats/DailyChart";
import { FPS_BAND_COLORS, formatNumber, formatReading, formatShortDay, fpsBandLabel, percent } from "@/lib/format";
import { cohortView, href, hrefString } from "@/lib/links";
import { DAY_MIN, type Metric, type Range, type Stats } from "@backend/queries";

const LABEL: Record<Metric, string> = { fps: "FPS", latency: "Latency", jitter: "Jitter", bitrate: "Bitrate" };
export const COLOR: Record<Metric, string> = { fps: "#0071e3", latency: "#e8590c", jitter: "#7048e8", bitrate: "#2b8a3e" };
// Shown beside every value. Latency and jitter in ms is the team's reading (no unit is stored); bitrate is shown as stored, without
// a unit, until it is confirmed (an open question for KC).
export const UNIT: Record<Metric, string> = { fps: "fps", latency: "ms", jitter: "ms", bitrate: "" };

type Row = { day?: string; week?: string; n: number; typical: number };

// One point per date in order; under DAY_MIN the value stays null. A week is partial when it holds a partial day.
function pointsFor(rows: Row[], dates: string[], field: "day" | "week", range: Range, metric: Metric, partial: string[]): DayPoint[] {
  const byDate = new Map(rows.map((row) => [row[field], row]));
  return dates.map((date) => {
    const row = byDate.get(date);
    const end = new Date(Date.parse(date) + (field === "week" ? 6 * 86_400_000 : 0)).toISOString().slice(0, 10);
    return {
      day: date, n: row?.n ?? 0, typical: row && row.n >= DAY_MIN ? row.typical : null,
      partial: partial.some((day) => day >= date && day <= end), link: hrefString(range, cohortView({ kind: "stats", has: metric, [field]: date })),
    };
  });
}

// "16.0%" as the number with a smaller % sign; "—" or "<0.1%" stay as they are apart from the sign.
const share = (text: string) => (text.endsWith("%") ? <>{text.slice(0, -1)}<small className="pct">%</small></> : text);

function FpsHead({ range, bands, n }: { range: Range; bands: number[]; n: number }) {   // Each range's share, big, its connections, small, and the bar; all open the list
  const link = (band: number) => href(range, cohortView({ kind: "stats", has: "fps", band }));
  return (
    <>
      <div className="fps-bands">{bands.map((count, band) => (
        <div key={band}>
          <span className="band-name"><i style={{ background: FPS_BAND_COLORS[band] }} />{fpsBandLabel(band)} fps</span>
          <Link href={link(band)} prefetch={false}><b>{share(percent(count, n))}</b></Link>
          <Link href={link(band)} prefetch={false} className="num-link band-n">{formatNumber(count)} connections</Link>
        </div>
      ))}</div>
      <div className="fps-bar">{bands.map((count, band) => count > 0 && (
        <Link key={band} href={link(band)} prefetch={false} style={{ flexGrow: count, background: FPS_BAND_COLORS[band] }}
          title={`${fpsBandLabel(band)} fps: ${formatNumber(count)} connections (${percent(count, n)})`} aria-label={`${fpsBandLabel(band)} fps, ${formatNumber(count)} connections`} />
      ))}</div>
    </>
  );
}

function DayFacts({ points, unit }: { points: DayPoint[]; unit: string }) {   // The latest, lowest and highest whole plotted day; each opens its list
  const whole = points.filter((point) => point.typical !== null && !point.partial);
  if (!whole.length) return null;
  const by = (pick: (a: DayPoint, b: DayPoint) => boolean) => whole.reduce((a, b) => (pick(a, b) ? b : a));
  const fact = (name: string, point: DayPoint) => (
    <div>
      <span className="band-name">{name}</span>
      <Link href={point.link} prefetch={false}><b>{formatReading(point.typical as number)}</b> {unit}</Link>
      <span className="band-n">{formatShortDay(point.day)} · typical of {formatNumber(point.n)} connections</span>
    </div>
  );
  return (
    <div className="fps-bands day-facts">
      {fact("Latest whole day", whole[whole.length - 1])}
      {fact("Lowest day", by((a, b) => b.typical! < a.typical!))}
      {fact("Highest day", by((a, b) => b.typical! > a.typical!))}
    </div>
  );
}

export default function Trend({ range, metric, stats, every, weekStarts, partial }: { range: Range; metric: Metric; stats: Stats; every: string[]; weekStarts: string[]; partial: string[] }) {   // every = each day shown, weekStarts = each UTC Monday shown, both in order; partial = days that are not whole
  const overall = stats.period.find((row) => row.metric === metric);
  const daily = pointsFor(stats.days.filter((row) => row.metric === metric), every, "day", range, metric, partial);
  const weekly = pointsFor(stats.weeks.filter((row) => row.metric === metric), weekStarts, "week", range, metric, partial);
  const chart = (points: DayPoint[], grain: "day" | "week") => (
    <DailyChart points={points} min={DAY_MIN} label={`Typical ${metric} per start ${grain}`} grain={grain} color={COLOR[metric]} reference={overall?.reference ?? null} unit={UNIT[metric]} />);
  const connections = (cohort: { short?: true }, n: number) => (
    <Link href={href(range, cohortView({ kind: "stats", has: metric, ...cohort }))} prefetch={false} className="num-link">{formatNumber(n)}</Link>
  );
  return (
    <section className="card panel" aria-label={LABEL[metric]}>
      <div className="panel-head">
        <h2>{LABEL[metric]}</h2>
        <span className="panel-sub">{UNIT[metric]}</span>
      </div>
      {overall ? (
        <>
          {metric === "fps" && <FpsHead range={range} bands={overall.bands} n={overall.n} />}
          <p className="trend-head"><b>{formatReading(overall.typical)}</b> {UNIT[metric]}</p>
          <p className="trend-meta">
            Median of connection medians · {connections({}, overall.n)} connections ({connections({ short: true }, overall.short)} under 30 s)
          </p>
          {metric !== "fps" && <DayFacts points={daily} unit={UNIT[metric]} />}
          <Tabs tabs={[{ name: "Daily", content: chart(daily, "day") }, { name: "Weekly", content: chart(weekly, "week") }]} />
        </>
      ) : <p className="empty">No {metric} readings in this period.</p>}
    </section>
  );
}
