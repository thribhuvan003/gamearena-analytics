// Fps.tsx: the FPS card of /stats: connections with enough FPS data by mean-FPS range, low FPS by the provisional rule and how it is decided, and the same by device type, OS and browser.

import Link from "next/link";
import Tabs from "@/components/charts/Tabs";
import { BAR, BAR_LIGHT } from "@/components/summary/colors";
import { AGENT_TITLES, formatNumber, percent, STATS_FACT_LABELS } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import { AGENT_DIMS, type Cohort, type Range, type StatsFact, type StatsGroup } from "@backend/queries";
import { FPS_RANGES, LOW_FPS, LOW_RUN, LOW_SHARE, MIN_GROUP, MIN_READINGS } from "@backend/stats_limits";


export default function Fps({ range, facts, groups }: { range: Range; facts: Record<StatsFact, number>; groups: StatsGroup[] }) {   // The card
  const link = (cohort: Cohort, count: number) => <Link href={href(range, cohortView(cohort))} prefetch={false} className="num-link">{formatNumber(count)}</Link>;
  const most = Math.max(...FPS_RANGES.map(({ fact }) => facts[fact]));
  const tabs = AGENT_DIMS.map((dim) => {
    const rows = groups.filter((row) => row.dim === dim);
    const shown = rows.filter((row) => row.measured >= MIN_GROUP);
    return { name: AGENT_TITLES[dim], content: (
      <>
        <table className="matrix fps-groups">
          <thead><tr><th scope="col">{AGENT_TITLES[dim]}</th><th scope="col">Enough FPS data</th><th scope="col">Low FPS</th><th scope="col">%</th></tr></thead>
          <tbody>{shown.map(({ grp, measured, low_fps }) => (
            <tr key={grp}>
              <th scope="row">{grp}</th>
              <td>{link({ kind: "stats", fact: "measured", dim, group: grp }, measured)}</td>
              <td>{link({ kind: "stats", fact: "low_fps", dim, group: grp }, low_fps)}</td>
              <td>{percent(low_fps, measured)}</td>
            </tr>
          ))}</tbody>
        </table>
        {shown.length < rows.length && <p className="note">{rows.length - shown.length} {rows.length - shown.length === 1 ? "group" : "groups"} with fewer than {MIN_GROUP} connections with enough FPS data are not shown.</p>}
      </>
    ) };
  });
  return (
    <section className="card panel" aria-label="FPS">
      <div className="panel-head">
        <h2>FPS</h2>
        <span className="panel-sub">Connections with enough FPS data, by their mean FPS.</span>
      </div>
      <div className="bars fps-ranges">
        {FPS_RANGES.map(({ fact }) => (
          <Link key={fact} href={href(range, cohortView({ kind: "stats", fact }))} prefetch={false}>
            <span>{STATS_FACT_LABELS[fact]}</span>
            <i><i style={{ width: `${most ? (100 * facts[fact]) / most : 0}%`, background: facts[fact] === most ? BAR : BAR_LIGHT }} /></i>
            <b>{formatNumber(facts[fact])}</b>
            <span className="muted">{percent(facts[fact], facts.measured)}</span>
          </Link>
        ))}
      </div>
      <p className="takeaway">
        Low FPS in <b>{link({ kind: "stats", fact: "low_fps" }, facts.low_fps)}</b> of {link({ kind: "stats", fact: "measured" }, facts.measured)} connections with enough FPS data ({percent(facts.low_fps, facts.measured)}).
      </p>
      <details>
        <summary>How is this decided?</summary>
        <p className="note">
          A reading is low below {LOW_FPS} FPS. A connection has low FPS when {100 * LOW_SHARE}% of its readings are low, or {LOW_RUN} low readings come in a row.
          Only readings from the first video frame to the disconnect count, and a connection needs at least {MIN_READINGS} of them. Experimental, not a product standard.
        </p>
      </details>
      <Tabs tabs={tabs} />
    </section>
  );
}
