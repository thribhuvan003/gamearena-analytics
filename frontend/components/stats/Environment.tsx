// Environment.tsx: where performance differs on /stats. Per metric and device type, a table of the typical value per OS and browser;
// a group gets its own row from GROUP_MIN connections, the rest is one "Other" row. An unknown OS or browser has no list of its own (the list filters by name).

import Tabs from "@/components/charts/Tabs";
import EnvironmentTable from "@/components/stats/EnvironmentTable";
import { COLOR, UNIT } from "@/components/stats/Trend";
import { cohortView, hrefString } from "@/lib/links";
import { GROUP_MIN, METRICS, type Environment as Group, type Metric, type Range, type StatsCohort } from "@backend/queries";

function Table({ range, metric, device, groups }: { range: Range; metric: Metric; device: string | null; groups: Group[] }) {   // One metric and device tab
  const link = (cohort: Omit<StatsCohort, "kind" | "has">) => hrefString(range, cohortView({ kind: "stats", has: metric, device: device ?? undefined, ...cohort }));
  const rows = groups.filter(({ n }) => n >= GROUP_MIN).map(({ os, browser, n, typical }) => ({
    label: `${os ?? "Unknown"} ${browser ?? "Unknown"}`, n, value: typical, link: os && browser ? link({ os, browser }) : null,
  }));
  const small = groups.filter(({ n }) => n < GROUP_MIN).sort((a, b) => b.n - a.n).map(({ os, browser, n }) => ({
    label: `${os ?? "Unknown"} ${browser ?? "Unknown"}`, n, link: os && browser ? link({ os, browser }) : null,
  }));
  return <EnvironmentTable rows={rows} other={{ rows: small, link: link({ small: true }) }} color={COLOR[metric]} name={`Typical ${metric}`} unit={UNIT[metric]} min={GROUP_MIN} />;
}

export default function Environment({ range, groups }: { range: Range; groups: Group[] }) {   // The card: metric tabs, then device tabs
  const devices = [...new Set(groups.flatMap(({ device }) => (device === null ? [] : [device])))].sort();
  return (
    <section className="card panel" aria-label="By OS and browser">
      <div className="panel-head">
        <h2>By OS and browser</h2>
        <span className="panel-sub">Typical value per OS and browser · groups under {GROUP_MIN} connections are in Other</span>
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
