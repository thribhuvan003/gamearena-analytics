// stats/page.tsx: the Stats page at /stats, a local preview (stats-preview branch, not merged or deployed). It reads one experimental
// snapshot table (proposals/stats_rules/snapshot.py, run by hand), not the pipeline: stats coverage and gaps, a provisional low-FPS rule,
// the same per device, and reported latency as raw values. Units and metric definitions are not confirmed.

import SignOutButton from "@/components/auth/SignOutButton";
import DateFilter from "@/components/DateFilter";
import PageNav from "@/components/PageNav";
import FpsGroups from "@/components/stats/FpsGroups";
import Latency from "@/components/stats/Latency";
import LowFps from "@/components/stats/LowFps";
import Quality from "@/components/stats/Quality";
import { requireDashboardAccess } from "@/lib/auth/access";
import { localPreview } from "@/lib/auth/policy";
import { formatClock, formatDay, formatNumber } from "@/lib/format";
import { readRange } from "@/lib/links";
import { getDataDays, getLatencyBins, getStatsGroups, getStatsPreview, getStatsWeeks, statsPreviewExists } from "@backend/queries";

export const dynamic = "force-dynamic";   // Every visit reads the database; nothing is cached
export const metadata = { title: "Stats" };   // The browser tab's title

export default async function StatsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {   // Reads the dates from the URL and renders the cards
  await requireDashboardAccess();   // before any database read
  const range = readRange(await searchParams);
  const badRange = range.from !== null && range.to !== null && range.from > range.to;
  if (!(await statsPreviewExists())) return <main><p className="empty">No stats snapshot yet. Run: python -m proposals.stats_rules.snapshot</p></main>;
  const [days, stats, groups, weeks, latency] = await Promise.all([
    getDataDays(),
    badRange ? null : getStatsPreview(range),
    badRange ? [] : getStatsGroups(range),
    badRange ? [] : getStatsWeeks(range),
    badRange ? [] : getLatencyBins(range),
  ]);

  return (
    <main>
      <header className="page-head">
        <div>
          <PageNav current="/stats" range={range} />
          <h1>Stats (preview)</h1>
          {stats?.computedAt && (
            <p className="subtitle">
              Snapshot of {formatClock(stats.computedAt).slice(0, 16)} UTC · client stats from {formatDay(stats.dataFrom!.toISOString().slice(0, 10))} to {formatDay(stats.dataTo!.toISOString().slice(0, 10))} · experimental
            </p>
          )}
        </div>
        <div className="head-actions">
          <DateFilter range={range} first={days.first} last={days.last} path="/stats" />
          {!localPreview() && <SignOutButton />}
        </div>
      </header>
      {badRange ? <p className="empty">From date is later than To date. Choose a valid range.</p>
        : !stats || stats.total === 0 ? <p className="empty">No connections in this period.</p>
        : stats.inSnapshot === 0 ? <p className="empty">No stats snapshot yet. Run: python -m proposals.stats_rules.snapshot</p> : (
        <div className="summary-page">
          {stats.inSnapshot < stats.total && (
            <p className="note" role="status">{formatNumber(stats.total - stats.inSnapshot)} connections started after the snapshot was taken and are not counted here.</p>
          )}
          {stats.parameterSets > 1 && <p className="note" role="status">The snapshot rows were computed with different parameters; run the snapshot again before reading these numbers.</p>}
          <Quality range={range} stats={stats} />
          <LowFps range={range} stats={stats} weeks={weeks} />
          <FpsGroups range={range} groups={groups} />
          <Latency rows={latency} />
        </div>
      )}
    </main>
  );
}
