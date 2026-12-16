// Daily.tsx: the per-day card of /stats: low fps, typical fps and typical latency per day a connection started (UTC). A point opens that day's connections.

import Tabs from "@/components/charts/Tabs";
import { Curve, type Point } from "@/components/charts/TrendChart";
import { formatNumber, formatReading, formatShortDay, percent } from "@/lib/format";
import { cohortView, hrefString } from "@/lib/links";
import { weeksOf, type Days } from "@/lib/weeks";
import type { Range, StatsDay, StatsFact } from "@backend/queries";

const rounded = (value: number | null) => (value === null ? null : Number(value.toFixed(1)));

export default function Daily({ range, days, shown }: { range: Range; days: StatsDay[]; shown: Days }) {   // The card; shown = the first and last day of the period
  const byDay = new Map(days.map((day) => [day.day, day]));
  const every = weeksOf(shown).flat().filter((day): day is string => day !== null);   // every day, also those without connections
  const curve = (name: string, fact: StatsFact, value: (day: StatsDay) => number | null, text: (day: StatsDay) => string, unit = "") => {
    const points = every.map((date): Point => {
      const day = byDay.get(date);
      if (!day || day.judged === 0) return { day: date, value: null, tip: `<b>${formatShortDay(date)}</b><br>No measured connections` };
      return {
        day: date, value: value(day), url: hrefString(range, cohortView({ kind: "stats", fact, day: date })),
        tip: `<b>${formatShortDay(date)}</b><br>${text(day)}<br>from ${formatNumber(day.judged)} measured connections`,
      };
    });
    return { name, content: <Curve points={points} label={`${name} per day`} unit={unit} straight /> };
  };
  const tabs = [
    curve("Low fps", "low_fps", (day) => rounded((100 * day.low_fps) / day.judged), (day) => `${percent(day.low_fps, day.judged)} with low fps (${formatNumber(day.low_fps)})`, "%"),
    curve("Typical fps", "measured", (day) => rounded(day.fps), (day) => `Typical fps ${formatReading(day.fps)}`),
    curve("Typical latency", "measured", (day) => rounded(day.latency), (day) => `Typical latency ${formatReading(day.latency)} (unit not confirmed)`),
  ];
  return (
    <section className="card panel" aria-label="Per day">
      <div className="panel-head">
        <h2>Per day</h2>
        <span className="panel-sub">The same numbers per day a connection started (UTC). Hover a point for how many connections it is from; click it to open them.</span>
      </div>
      <Tabs tabs={tabs} />
    </section>
  );
}
