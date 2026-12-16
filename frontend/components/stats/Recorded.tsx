// Recorded.tsx: the "Recorded in samples" card of /stats: every metric the client sends, how many connections recorded it, and why it is or isn't shown.

import Link from "next/link";
import { formatNumber, percent, STATS_METRIC_NAMES } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import type { Range, StatsFact } from "@backend/queries";
import { STATS_METRICS, type StatsMetric } from "@backend/stats_limits";

// From proposals/stats_rules/FINDINGS.md; each waits for KC to confirm what the metric is.
const WHY: Record<StatsMetric, string> = {
  fps: "Shown above.",
  latency: "Shown above, unit not confirmed.",
  jitter: "Shown above, unit not confirmed: its typical value is above latency's, so probably not ms.",
  bitrate: "Shown above, unit not confirmed (probably Mbps); it rises with fps, so higher is not simply better.",
  download_speed: "Unit and meaning not confirmed; not the same quantity as bitrate.",
  skipped_frames: "Meaning not confirmed.",
  accumulated_frames: "Meaning not confirmed.",
  decode_duration: "Not comparable across browsers: Chrome reports many values under 1, Safari none.",
  encode_duration: "Meaning on a client not confirmed (the client decodes).",
};

export default function Recorded({ range, facts }: { range: Range; facts: Record<StatsFact, number> }) {   // The card
  return (
    <section className="card panel" aria-label="Recorded in samples">
      <div className="panel-head">
        <h2>Recorded in samples</h2>
        <span className="panel-sub">Every metric the client sends: connections with at least one reading from first decoded frame to disconnect, of {formatNumber(facts.with_stats)} with stats.</span>
      </div>
      <div className="scroll-x">
        <table className="matrix full">
          <thead><tr><th scope="col">Metric</th><th scope="col">Connections</th><th scope="col">%</th><th scope="col">Shown, or why not</th></tr></thead>
          <tbody>{STATS_METRICS.map((metric) => (
            <tr key={metric}>
              <th scope="row">{STATS_METRIC_NAMES[metric]}</th>
              <td><Link href={href(range, cohortView({ kind: "stats", fact: `${metric}_recorded` }))} prefetch={false} className="num-link">{formatNumber(facts[`${metric}_recorded`])}</Link></td>
              <td>{percent(facts[`${metric}_recorded`], facts.with_stats)}</td>
              <td className="why">{WHY[metric]}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </section>
  );
}
