// Pairs.tsx: the "What's going wrong, and where?" card of /stats: OS · browser pairs by their share with low FPS, against the overall share, per device type.

import Link from "next/link";
import Tabs from "@/components/charts/Tabs";
import { formatNumber, formatReading, percent } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import type { Health, Range, StatsFact, StatsPair } from "@backend/queries";
import { CONFIDENCE_Z, MIN_GROUP } from "@backend/stats_limits";

// The low end of the Wilson interval: the smallest share with low FPS this pair's counts still fit, so 3 of 5 is not called a problem.
function lowestShare(low: number, judged: number): number {
  const share = low / judged, z2 = CONFIDENCE_Z ** 2;
  return (share + z2 / (2 * judged) - CONFIDENCE_Z * Math.sqrt((share * (1 - share)) / judged + z2 / (4 * judged ** 2))) / (1 + z2 / judged);
}

export default function Pairs({ range, pairs, overall }: { range: Range; pairs: StatsPair[]; overall: Health }) {   // The card; overall = the period's numbers
  const devices = [...new Set(pairs.map(({ device }) => device).filter((device): device is string => device !== null))].sort();
  const row = (pair: StatsPair) => {
    const open = (fact: StatsFact, text: string) =>
      <Link href={href(range, cohortView({ kind: "stats", fact, device: pair.device ?? undefined, os: pair.os, browser: pair.browser }))} prefetch={false} className="num-link">{text}</Link>;
    const above = pair.judged >= MIN_GROUP && lowestShare(pair.low_fps, pair.judged) > overall.low_fps / overall.judged;
    return (
      <tr key={`${pair.os} · ${pair.browser}`} className={pair.judged < MIN_GROUP ? "small" : undefined}>
        <th scope="row">
          {pair.os} · {pair.browser}
          {above && <small className="flag">above average: {percent(pair.low_fps, pair.judged)} vs {percent(overall.low_fps, overall.judged)} overall · {formatNumber(pair.low_fps)} of {formatNumber(pair.judged)}</small>}
        </th>
        <td>{open("measured", formatNumber(pair.judged))}</td>
        <td>{open("low_fps", percent(pair.low_fps, pair.judged))}</td>
        <td>{open("measured", formatReading(pair.fps))}</td>
        <td>{open("measured", formatReading(pair.latency))}</td>
        <td>{open("measured", formatReading(pair.worst_latency))}</td>
      </tr>
    );
  };
  const table = (rows: StatsPair[]) => (
    <div className="scroll-x">
      <table className="matrix pairs">
        <thead><tr><th scope="col">OS · browser</th><th scope="col">Connections</th><th scope="col">Low FPS</th><th scope="col">Typical FPS</th><th scope="col">Typical latency (raw)</th><th scope="col">Worst-10% latency (raw)</th></tr></thead>
        <tbody>{rows.map(row)}</tbody>
      </table>
    </div>
  );
  const tabs = [null, ...devices].map((device) => {
    const rows = pairs.filter((pair) => pair.device === device).sort((a, b) => b.low_fps / b.judged - a.low_fps / a.judged || b.judged - a.judged);
    const small = rows.filter(({ judged }) => judged < MIN_GROUP);
    return { name: device ?? "All devices", content: (
      <>
        {table(rows.filter(({ judged }) => judged >= MIN_GROUP))}
        {small.length > 0 && <details><summary className="note">{small.length} {small.length === 1 ? "pair" : "pairs"} with fewer than {MIN_GROUP} connections, too few to read</summary>{table(small)}</details>}
      </>
    ) };
  });
  return (
    <section className="card panel" aria-label="What's going wrong, and where?">
      <div className="panel-head">
        <h2>What&apos;s going wrong, and where?</h2>
        <span className="panel-sub">
          Overall, {percent(overall.low_fps, overall.judged)} of connections have low FPS. A pair is marked above average only when its counts rule out chance (95%).
        </span>
      </div>
      <Tabs tabs={tabs} />
    </section>
  );
}
