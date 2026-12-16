// Environment.tsx: where performance differs on /stats. Per metric and device type, each OS · browser with GROUP_MIN+ connections measuring
// the metric (most connections first) with its typical value, and one "Other" row counting every smaller group, with no value.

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
  const other = groups.reduce((all, { n }) => (n < GROUP_MIN ? all + n : all), 0);
  return (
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
          <tr><td colSpan={3}><details><summary>Show the smaller groups</summary>
            {groups.filter(({ n }) => n < GROUP_MIN).sort((a, b) => b.n - a.n).map((group) => (
              <div key={`${group.os} ${group.browser}`}>{group.os} · {group.browser}: {open({ os: group.os, browser: group.browser }, group.n)}</div>
            ))}
          </details></td></tr>
        )}
      </tbody>
    </table>
  );
}

export default function Environment({ range, groups }: { range: Range; groups: Group[] }) {   // The card: metric tabs, then device tabs
  const devices = [...new Set(groups.flatMap(({ device }) => (device === null ? [] : [device])))].sort();
  return (
    <section className="card panel" aria-label="Where does performance differ?">
      <div className="panel-head">
        <h2>Where does performance differ?</h2>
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
