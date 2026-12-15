// FpsGroups.tsx: the provisional low-FPS rule per operating system, browser and device type on /stats, with each group's connections,
// how many have client stats and how many could be judged. Groups with fewer than 30 judged connections are greyed. Counts open their connections.

import Link from "next/link";
import { AGENT_TITLES, formatNumber, percent } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import { AGENT_DIMS, type Cohort, type Range, type StatsGroup } from "@backend/queries";

const MIN_JUDGED = 30;   // fewer judged connections than this: the % is greyed

export default function FpsGroups({ range, groups }: { range: Range; groups: StatsGroup[] }) {   // One table per distribution
  const link = (cohort: Cohort, count: number) =>
    count === 0 ? <span className="cell zero">0</span> : <Link href={href(range, cohortView(cohort))} prefetch={false} scroll={false} className="cell">{formatNumber(count)}</Link>;
  return (
    <section className="card panel" aria-label="Low FPS by device">
      <div className="panel-head">
        <h2>Low FPS by operating system, browser and device (provisional)</h2>
        <span className="panel-sub">Same rule as above. The % is of the judged connections in the group; it is greyed below {MIN_JUDGED} judged.</span>
      </div>
      {AGENT_DIMS.map((dim) => (
        <table key={dim} className="matrix">
          <thead>
            <tr><th scope="col">{AGENT_TITLES[dim]}</th><th scope="col">Connections</th><th scope="col">With stats</th><th scope="col">Judged</th><th scope="col">Low FPS</th><th scope="col">% of judged</th></tr>
          </thead>
          <tbody>
            {groups.filter((group) => group.dim === dim).map((group) => {
              const small = group.judged < MIN_JUDGED;
              return (
                <tr key={group.grp} className={small ? "small" : undefined}>
                  <th scope="row">{group.grp}{small && <small title={`Fewer than ${MIN_JUDGED} judged connections: the % is not reliable`}>low sample</small>}</th>
                  <td>{formatNumber(group.connections)}</td>
                  <td>{percent(group.withStats, group.connections)}</td>
                  <td>{link({ kind: "stats", fact: "fps_judged", dim, group: group.grp }, group.judged)}</td>
                  <td>{link({ kind: "stats", fact: "fps_affected", dim, group: group.grp }, group.affected)}</td>
                  <td>{percent(group.affected, group.judged)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ))}
    </section>
  );
}
