// Environment.tsx: where performance differs on /stats. Per metric and device type, one bar per OS · browser from barGroups (at
// most GROUP_TOP, so the chart keeps its size as data grows) with its typical value; every other group is summed into Other.

import Link from "next/link";
import Tabs from "@/components/charts/Tabs";
import BarChart from "@/components/stats/BarChart";
import { COLOR } from "@/components/stats/Trend";
import { formatNumber } from "@/lib/format";
import { cohortView, href, hrefString } from "@/lib/links";
import { barGroups, GROUP_MIN, GROUP_TOP, METRICS, type Environment as Group, type Metric, type Range, type StatsCohort } from "@backend/queries";

function Groups({ range, metric, device, groups }: { range: Range; metric: Metric; device: string | null; groups: Group[] }) {   // One metric, one device tab
  const cohort = (part: Omit<StatsCohort, "kind" | "has">): StatsCohort => ({ kind: "stats", has: metric, device: device ?? undefined, ...part });
  const shown = barGroups(groups);
  const other = groups.reduce((all, { n }) => all + n, 0) - shown.reduce((all, { n }) => all + n, 0);
  const bars = shown.map((group) => ({
    label: `${group.os} · ${group.browser} (${formatNumber(group.n)})`, value: group.typical, n: group.n,
    link: hrefString(range, cohortView(cohort({ os: group.os, browser: group.browser }))),
  }));
  return (
    <>
      {bars.length > 0 && <BarChart bars={bars} color={COLOR[metric]} label={`Typical ${metric} per OS · browser`} horizontal valueName={`Typical ${metric}`} />}
      {other > 0 && <p className="note">Other: <Link href={href(range, cohortView(cohort({ small: true })))} prefetch={false} className="num-link">{formatNumber(other)}</Link> connections</p>}
    </>
  );
}

export default function Environment({ range, groups }: { range: Range; groups: Group[] }) {   // The card: metric tabs, then device tabs
  const devices = [...new Set(groups.flatMap(({ device }) => (device === null ? [] : [device])))].sort();
  return (
    <section className="card panel" aria-label="By OS and browser">
      <div className="panel-head">
        <h2>By OS and browser</h2>
        <span className="panel-sub">Typical value · largest {GROUP_TOP} groups with {GROUP_MIN}+ connections</span>
      </div>
      <Tabs tabs={METRICS.map((metric) => ({
        name: metric,
        content: <Tabs tabs={[null, ...devices].map((device) => ({
          name: device ?? "All devices",
          content: <Groups range={range} metric={metric} device={device} groups={groups.filter((group) => group.metric === metric && group.device === device)} />,
        }))} />,
      }))} />
    </section>
  );
}
