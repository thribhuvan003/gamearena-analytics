// Weekly.tsx: the week-by-week card of /stats, one tab per curve (FPS, low FPS, raw latency, jitter, bitrate); a week runs Sunday to Saturday (UTC), and each connection counts once, in the week it started, with the same weight however long it ran.

import Tabs from "@/components/charts/Tabs";
import { Curve, type Point } from "@/components/charts/TrendChart";
import { formatNumber, formatShortDay, percent } from "@/lib/format";
import { cohortView, hrefString } from "@/lib/links";
import { weeksOf, type Days } from "@/lib/weeks";
import { MIN_GROUP } from "@backend/stats_limits";
import { WEEKLY_FACTS, WEEKLY_METRICS, type Range, type StatsFact, type StatsWeek, type WeeklyMetric } from "@backend/queries";

const METRICS: Record<WeeklyMetric, { name: string; raw?: true }> = { fps: { name: "FPS" }, latency: { name: "Latency", raw: true }, jitter: { name: "Jitter", raw: true }, bitrate: { name: "Bitrate", raw: true } };

export default function Weekly({ range, weeks, days }: { range: Range; weeks: StatsWeek[]; days: Days }) {   // The card; days = the first and last day shown, which can cut a week short
  const full = new Set(weeksOf(days).filter((week) => !week.includes(null)).map((week) => week[0]));
  const point = (week: string, fact: StatsFact, value: number | null, text: string, count: number): Point => ({
    day: week, value: count < MIN_GROUP ? null : value, url: hrefString(range, cohortView({ kind: "stats", fact, week })),
    tip: `<b>Week of ${formatShortDay(week)}</b>${full.has(week) ? "" : " (partial week)"}<br>${count < MIN_GROUP ? "Not shown: fewer than " + MIN_GROUP + " connections" : text + " from " + formatNumber(count) + " connections"}`,
  });
  const tab = (name: string, points: Point[], unit = "") => ({ name, content: <Curve points={points} label={`${name} per week`} unit={unit} /> });
  const metricTab = (metric: WeeklyMetric) => tab(`${METRICS[metric].name}${METRICS[metric].raw ? " (raw)" : ""}`, weeks.map(({ week, [metric]: { mean, count } }) => {
    const text = mean === null ? null : mean.toFixed(2);
    return point(week, WEEKLY_FACTS[metric], text === null ? null : Number(text), text ?? "—", count);
  }));
  const lowFps = tab("Low FPS", weeks.map(({ week, low_fps, fps: { count } }) =>
    point(week, "low_fps", count ? Number(((100 * low_fps) / count).toFixed(1)) : null, `${percent(low_fps, count)} (${formatNumber(low_fps)})`, count)), "%");
  const tabs = [metricTab("fps"), lowFps, ...WEEKLY_METRICS.filter((metric) => METRICS[metric].raw).map(metricTab)];
  return (
    <section className="card panel" aria-label="Week by week">
      <div className="panel-head">
        <h2>Week by week</h2>
        <span className="panel-sub">Each connection counts once, in the week it started (Sunday to Saturday, UTC); a point opens that week&apos;s connections; weeks with fewer than {MIN_GROUP} connections are left blank. Latency, jitter and bitrate are raw values as reported, unit not confirmed.</span>
      </div>
      <Tabs tabs={tabs} />
    </section>
  );
}
