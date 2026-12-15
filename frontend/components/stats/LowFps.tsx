// LowFps.tsx: the provisional low-FPS rule on /stats: which connections it can judge, how many it flags (also split by how many readings
// they have and for connections never above 32 FPS), and per week. Experimental: no target FPS is logged, so this is not a product rule.

import Link from "next/link";
import { Fragment } from "react";
import TreeRow from "@/components/TreeRow";
import { FPS_BAND_LABELS, formatDay, formatNumber, percent, STATS_FACT_LABELS } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import type { Cohort, FpsBand, Range, StatsFact, StatsPreview, StatsWeek } from "@backend/queries";

const MIN_JUDGED = 30;   // fewer judged connections than this: the % is greyed, 5 of 9 says nothing

export default function LowFps({ range, stats, weeks }: { range: Range; stats: StatsPreview; weeks: StatsWeek[] }) {   // The rule, the status rows, the split and the weeks
  const { facts } = stats;
  const link = (cohort: Cohort, count: number) => <Link href={href(range, cohortView(cohort))} prefetch={false} scroll={false} className="cell">{formatNumber(count)}</Link>;
  const row = (fact: StatsFact, whole: number, depth: number, tone = "quiet", band?: FpsBand) =>
    <TreeRow range={range} label={band ? `${STATS_FACT_LABELS[fact]} · ${FPS_BAND_LABELS[band]}` : STATS_FACT_LABELS[fact]} tone={tone}
      count={String(band ? (fact === "fps_judged" ? stats.bands[band].judged : stats.bands[band].affected) : facts[fact])} whole={String(whole)}
      cohort={band ? { kind: "stats", fact, band } : { kind: "stats", fact }} depth={depth} />;
  return (
    <section className="card panel" aria-label="Low FPS">
      <div className="panel-head">
        <h2>Low FPS (provisional)</h2>
        <span className="panel-sub">
          Experimental rule, not a product standard: a reading is low when it is below {stats.fpsLimit} FPS. Only readings from the first decoded frame on count.
          A connection is judged with at least {stats.minReadings} readings, and flagged when at least {percent(stats.share ?? 0, 1)} of
          its readings are low, or {stats.run} low readings come in a row (a missing reading or a gap over {(stats.maxGapMs ?? 0) / 1000} s ends a run).
        </span>
      </div>
      <div className="tree">
        {row("with_stats", stats.total, 0, "ok")}
        {row("fps_missing", facts.with_stats, 1)}
        {row("fps_no_video", facts.with_stats, 1)}
        {row("fps_insufficient", facts.with_stats, 1)}
        {row("fps_judged", facts.with_stats, 1, "ok")}
        {row("fps_affected", facts.fps_judged, 2, "bad")}
        {row("fps_not_affected", facts.fps_judged, 2)}
        {(["short", "long"] as const).map((band) => (
          <Fragment key={band}>
            {row("fps_judged", facts.fps_judged, 2, "quiet", band)}
            {row("fps_affected", stats.bands[band].judged, 3, "bad", band)}
          </Fragment>
        ))}
        {row("fps_max32", facts.fps_judged, 2)}
        {row("fps_max32_affected", facts.fps_max32, 3, "bad")}
      </div>
      <p className="note">
        Indented rows are shares of the row above them. &ldquo;Not triggered&rdquo; means the rule did not fire in the measured seconds, not that the stream was healthy.
        Connections never above 32 FPS are shown apart: they may be streams set to 30 FPS, but no target FPS is logged, so they are not called capped.
        FPS readings without a recorded first decode are not judged: what FPS counts there is not known yet.
      </p>
      <h3 className="sheet-h3">Per week (UTC, by when the connection started)</h3>
      <table className="matrix">
        <thead>
          <tr><th scope="col">Week of</th><th scope="col">Connections</th><th scope="col">With stats</th><th scope="col">Judged</th><th scope="col">Low FPS</th><th scope="col">% of judged</th></tr>
        </thead>
        <tbody>
          {weeks.map((week) => {
            const small = week.judged < MIN_JUDGED;
            return (
              <tr key={week.week} className={small ? "small" : undefined}>
                <th scope="row">{formatDay(week.week)}{small && <small title={`Fewer than ${MIN_JUDGED} judged connections: the % is not reliable`}>low sample</small>}</th>
                <td>{formatNumber(week.connections)}</td>
                <td>{percent(week.withStats, week.connections)}</td>
                <td>{link({ kind: "stats", fact: "fps_judged", week: week.week }, week.judged)}</td>
                <td>{link({ kind: "stats", fact: "fps_affected", week: week.week }, week.affected)}</td>
                <td>{percent(week.affected, week.judged)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
