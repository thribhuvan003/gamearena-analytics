// Daily.tsx: the "Is it getting better or worse?" card of /stats: the headline numbers per day a connection started (UTC). A day with too few
// judged connections is grey, and a point opens that day's connections.

import Tabs from "@/components/charts/Tabs";
import { Curve, type Point } from "@/components/charts/TrendChart";
import { formatNumber, formatReading, formatShortDay, percent } from "@/lib/format";
import { cohortView, hrefString } from "@/lib/links";
import { weeksOf, type Days } from "@/lib/weeks";
import type { Range, StatsDay, StatsFact } from "@backend/queries";
import { MIN_GROUP } from "@backend/stats_limits";

const rounded = (value: number | null) => (value === null ? null : Number(value.toFixed(1)));

export default function Daily({ range, days, shown }: { range: Range; days: StatsDay[]; shown: Days }) {   // The card; shown = the first and last day of the period
  const byDay = new Map(days.map((day) => [day.day, day]));
  const every = weeksOf(shown).flat().filter((day): day is string => day !== null);   // every day, also those without connections
  const curve = (name: string, fact: StatsFact, value: (day: StatsDay) => number | null, text: (day: StatsDay) => string, worst?: (day: StatsDay) => number | null, unit = "") => {
    const points = every.map((date): Point => {
      const day = byDay.get(date);
      if (!day || day.judged === 0) return { day: date, value: null, tip: `<b>${formatShortDay(date)}</b><br>No judged connections` };
      const thin = day.judged < MIN_GROUP;
      return {
        day: date, value: value(day), second: worst?.(day), faint: thin, url: hrefString(range, cohortView({ kind: "stats", fact, day: date })),
        tip: `<b>${formatShortDay(date)}</b><br>${text(day)}<br>from ${formatNumber(day.judged)} connections${thin ? " (too few to read)" : ""}`,
      };
    });
    return { name, content: <Curve points={points} label={`${name} per day`} unit={unit} /> };
  };
  const tabs = [
    curve("Low FPS", "low_fps", (day) => rounded((100 * day.low_fps) / day.judged), (day) => `${percent(day.low_fps, day.judged)} with low FPS (${formatNumber(day.low_fps)})`, undefined, "%"),
    curve("Typical FPS", "measured", (day) => rounded(day.fps), (day) => `Typical FPS ${formatReading(day.fps)}`),
    curve("Latency (raw)", "measured", (day) => rounded(day.latency), (day) => `Typical ${formatReading(day.latency)}, worst 10% ${formatReading(day.worst_latency)}`, (day) => rounded(day.worst_latency)),
  ];
  return (
    <section className="card panel" aria-label="Is it getting better or worse?">
      <div className="panel-head">
        <h2>Is it getting better or worse?</h2>
        <span className="panel-sub">Per day a connection started (UTC). Grey: fewer than {MIN_GROUP} connections, too few to read. Dashed: the worst 10%. A point opens that day&apos;s connections.</span>
      </div>
      <Tabs tabs={tabs} />
    </section>
  );
}
