// Environment.tsx: where performance differs on /stats. Per metric and device type, each OS · browser with GROUP_MIN+ connections
// measuring the metric (most connections first) with its typical value, and one "Other" row counting every smaller group, with no
// value. Other stays one row and can be expanded to list each small group with its own link.

import Link from "next/link";
import Tabs from "@/components/charts/Tabs";
import { formatNumber, formatReading } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import { GROUP_MIN, METRICS, type Environment as Group, type Metric, type Range, type StatsCohort } from "@backend/queries";

function Table({ range, metric, device, groups }: { range: Range; metric: Metric; device: string | null; groups: Group[] }) {   // One metric, one device tab
  const open = (cohort: Omit<StatsCohort, "kind" | "has">, n: number) => (
    <Link href={href(range, cohortView({ kind: "stats", has: metric, device: device ?? undefined, ...cohort }))} prefetch={false} className="num-link">{formatNumber(n)}</Link>
  );
  const shown = groups.filter(({ n }) => n >= GROUP_MIN).sort((a, b) => b.n - a.n);
  const smaller = groups.filter(({ n }) => n < GROUP_MIN).sort((a, b) => b.n - a.n);
  const other = smaller.reduce((all, { n }) => all + n, 0);
  return (
    <>
      <table className="matrix full">
        <thead><tr><th scope="col">OS · browser</th><th scope="col">Typical {metric}</th><th scope="col">Connections</th></tr></thead>
        <tbody>
          {shown.map((group) => (
            <tr key={`${group.os} ${group.browser}`}>
              <th scope="row">{group.os} · {group.browser}</th>
              <td>{formatReading(group.typical)}</td>
              <td>{open({ os: group.os, browser: group.browser }, group.n)}</td>
            </tr>
          ))}
          {other > 0 && <tr><th scope="row">Other<small>groups under {GROUP_MIN} connections</small></th><td>—</td><td>{open({ small: true }, other)}</td></tr>}
          {other > 0 && (
            <tr><td colSpan={3}><details><summary>Show the smaller groups ({smaller.length})</summary>
              {smaller.map((group) => (
                <div key={`${group.os} ${group.browser}`}>{group.os} · {group.browser}: {open({ os: group.os, browser: group.browser }, group.n)}</div>
              ))}
            </details></td></tr>
          )}
        </tbody>
      </table>
      <p className="note">
        What this means: typical {metric} is the middle of the connections&apos; own median {metric} values in each group. Each connection counts once,
        whatever its number of readings. Connections = connections with at least one valid {metric} reading, not raw readings. Groups under {GROUP_MIN}
        connections have no value; they are summed into Other, which expands to each small group above.
      </p>
    </>
  );
}

export default function Environment({ range, groups }: { range: Range; groups: Group[] }) {   // The card: metric tabs, then device tabs
  const devices = [...new Set(groups.flatMap(({ device }) => (device === null ? [] : [device])))].sort();
  return (
    <section className="card panel" aria-label="Compare client environments">
      <div className="panel-head">
        <h2>Compare client environments</h2>
        <span className="panel-sub">Typical value per OS · browser with {GROUP_MIN}+ connections measuring it. Every count opens its connections.</span>
      </div>
      <Tabs tabs={METRICS.map((metric) => ({
        name: metric,
        content: <Tabs tabs={[null, ...devices].map((device) => ({
          name: device ?? "All devices",
          content: <Table range={range} metric={metric} device={device} groups={groups.filter((group) => group.metric === metric && group.device === device)} />,
        }))} />,
      }))} />
    </section>
  );
}
