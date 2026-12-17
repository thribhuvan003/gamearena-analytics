// Environment.tsx: where performance differs on /stats. Per metric and device type, one dot per OS · browser from barGroups (at most
// GROUP_TOP, so the chart keeps its size as data grows) at its typical value, worst first; every other group is summed into Other.

import Link from "next/link";
import Tabs from "@/components/charts/Tabs";
import DotChart from "@/components/stats/DotChart";
import { COLOR } from "@/components/stats/Trend";
import { formatNumber } from "@/lib/format";
import { cohortView, href, hrefString } from "@/lib/links";
import { barGroups, ENVIRONMENT_DIMS, GROUP_MIN, GROUP_TOP, METRICS, type Environment as Group, type Metric, type Range, type StatsCohort } from "@backend/queries";

const DIM_NAMES: Record<Group["dim"], string> = { os: "OS", browser: "Browser", combo: "OS × Browser" };

// Worst first, without a threshold: lowest fps and bitrate (bitrate's unit is not confirmed), highest latency and jitter.
const LOW_IS_WORSE: Record<Metric, boolean> = { fps: true, latency: false, jitter: false, bitrate: true };

function Groups({ range, metric, dim, device, groups, overall }: { range: Range; metric: Metric; dim: Group["dim"]; device: string | null; groups: Group[]; overall: number }) {   // One metric, view and device tab
  const cohort = (part: Omit<StatsCohort, "kind" | "has">): StatsCohort => ({ kind: "stats", has: metric, device: device ?? undefined, ...part });
  const shown = barGroups(groups);
  const other = groups.reduce((all, { n }) => all + n, 0) - shown.reduce((all, { n }) => all + n, 0);
  const dots = [...shown].sort((a, b) => (LOW_IS_WORSE[metric] ? a.typical - b.typical : b.typical - a.typical)).map((group) => ({
    label: [group.os, group.browser].filter(Boolean).join(" · "), value: group.typical, n: group.n,
    link: hrefString(range, cohortView(cohort({ os: group.os ?? undefined, browser: group.browser ?? undefined }))),
  }));
  return (
    <>
      {dots.length > 0 && <DotChart dots={dots} color={COLOR[metric]} overall={overall} valueName={`Typical ${metric}`} />}
      {other > 0 && <p className="note">Other: <Link href={href(range, cohortView(cohort({ small: true, by: dim === "combo" ? undefined : dim })))} prefetch={false} className="num-link">{formatNumber(other)}</Link> connections</p>}
    </>
  );
}

export default function Environment({ range, groups, overall }: { range: Range; groups: Group[]; overall: Partial<Record<Metric, number>> }) {   // The card: metric tabs, then device tabs; overall = each metric's typical value
  const devices = [...new Set(groups.flatMap(({ device }) => (device === null ? [] : [device])))].sort();
  return (
    <section className="card panel" aria-label="By OS and browser">
      <div className="panel-head">
        <h2>By OS and browser</h2>
        <span className="panel-sub">Typical value against all connections, worst first · largest {GROUP_TOP} groups with {GROUP_MIN}+ connections</span>
      </div>
      <Tabs tabs={METRICS.map((metric) => ({
        name: metric,
        content: <Tabs tabs={ENVIRONMENT_DIMS.map((dim) => ({
          name: DIM_NAMES[dim],
          content: <Tabs tabs={[null, ...devices].map((device) => ({
            name: device ?? "All devices",
            content: <Groups range={range} metric={metric} dim={dim} device={device} overall={overall[metric] ?? 0}
              groups={groups.filter((group) => group.metric === metric && group.dim === dim && group.device === device)} />,
          }))} />,
        }))} />,
      }))} />
    </section>
  );
}
