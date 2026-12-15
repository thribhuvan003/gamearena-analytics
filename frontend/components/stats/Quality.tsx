// Quality.tsx: the first card of /stats: how many client connections have client stats, and for those that do, what is missing:
// no FPS or latency reading, stats that stop before the disconnect, gaps between readings. A missing reading is not a healthy one.
// Every count opens its connections.

import TreeRow from "@/components/TreeRow";
import { formatNumber, STATS_FACT_LABELS } from "@/lib/format";
import type { Range, StatsFact, StatsPreview } from "@backend/queries";

export default function Quality({ range, stats }: { range: Range; stats: StatsPreview }) {   // The coverage rows, then what is missing among connections with stats
  const { facts } = stats;
  const row = (fact: StatsFact, whole: number, depth: number, tone = "quiet") =>
    <TreeRow range={range} label={STATS_FACT_LABELS[fact]} tone={tone} count={String(facts[fact])} whole={String(whole)} cohort={{ kind: "stats", fact }} depth={depth} />;
  return (
    <section className="card tree" aria-label="Stats coverage and gaps">
      <div className="tree-head"><span>Stats coverage and gaps</span><span className="muted">of {formatNumber(stats.total)} client connections</span></div>
      {row("with_stats", stats.total, 0, "ok")}
      {row("no_stats", stats.total, 0)}
      {row("fps_missing", facts.with_stats, 1)}
      {row("latency_missing", facts.with_stats, 1)}
      {row("end_15", facts.with_stats, 1, "bad")}
      {row("end_60", facts.with_stats, 2, "bad")}
      {row("gaps", facts.with_stats, 1, "bad")}
      <p className="note">
        Indented rows are shares of the connections with client stats. About half of all connections send client stats, at a similar rate every week and on every
        device; why is not known yet. Stats that stop early or have gaps cover only part of the connection: those seconds are unmeasured, not healthy.
      </p>
    </section>
  );
}
