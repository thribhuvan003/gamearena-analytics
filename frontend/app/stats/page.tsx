// stats/page.tsx: the Stats page at /stats, a local preview (not reviewed, not deployed) of one experimental client-stats table filled by hand by proposals/stats_rules; units are not confirmed.

import Link from "next/link";
import SignOutButton from "@/components/auth/SignOutButton";
import DateFilter from "@/components/DateFilter";
import PageNav from "@/components/PageNav";
import Fps from "@/components/stats/Fps";
import Weekly from "@/components/stats/Weekly";
import TreeRow from "@/components/TreeRow";
import { requireDashboardAccess } from "@/lib/auth/access";
import { localPreview } from "@/lib/auth/policy";
import { formatClock, formatDay, formatNumber, STATS_FACT_LABELS } from "@/lib/format";
import { cohortView, href, readRange } from "@/lib/links";
import { shownDays } from "@/lib/weeks";
import { getDataDays, getStats, STATS_TAGS, type Cohort, type StatsFact } from "@backend/queries";

export const dynamic = "force-dynamic";   // Every visit reads the database; nothing is cached
export const metadata = { title: "Stats" };   // The browser tab's title

const COVERAGE: StatsFact[] = [...STATS_TAGS, "gaps", "ends_early"];

export default async function StatsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {   // Reads the dates from the URL and renders the cards
  await requireDashboardAccess();   // before any database read
  const range = readRange(await searchParams);
  const badRange = range.from !== null && range.to !== null && range.from > range.to;
  const [days, stats] = await Promise.all([getDataDays(), badRange ? null : getStats(range)]);
  const shown = shownDays(range, days);
  const tile = (name: string, cohort: Cohort, count: number) => <div>{name}<b><Link href={href(range, cohortView(cohort))} prefetch={false} className="num-link">{formatNumber(count)}</Link></b></div>;

  return (
    <main>
      <header className="page-head">
        <div>
          <PageNav current="/stats" range={range} />
          <h1>Stats</h1>
          {stats && stats.total > 0 && <p className="subtitle">{formatDay(shown.first)} – {formatDay(shown.last)} (UTC) · Preview</p>}
        </div>
        <div className="head-actions">
          <DateFilter range={range} first={days.first} last={days.last} path="/stats" />
          {!localPreview() && <SignOutButton />}
        </div>
      </header>
      {badRange ? <p className="empty">From date is later than To date. Choose a valid range.</p>
        : !stats ? <p className="empty">No stats preview table, or one from an older version: fill it with proposals/stats_rules first.</p>
        : stats.total === 0 ? <p className="empty">No connections in this period.</p> : (
        <div className="summary-page stats-page">
          <section className="card panel" aria-label="Connections">
            <div className="stats">
              {tile("Total connections", { kind: "all" }, stats.total)}
              {tile("With stats", { kind: "stats", fact: "with_stats" }, stats.facts.with_stats)}
              {tile("Without stats", { kind: "stats", fact: "no_stats" }, stats.facts.no_stats)}
            </div>
          </section>
          <Weekly range={range} weeks={stats.weeks} days={shown} />
          {stats.facts.measured > 0 && <Fps range={range} facts={stats.facts} groups={stats.groups} />}
          <details className="card panel">
            <summary>Data coverage</summary>
            <div>
              {COVERAGE.map((fact) => (
                <TreeRow key={fact} range={range} label={STATS_FACT_LABELS[fact]} tone="quiet" count={String(stats.facts[fact])} whole={String(stats.total)} cohort={{ kind: "stats", fact }} depth={0} />
              ))}
            </div>
            {stats.computedAt && <p className="note">Snapshot of {formatClock(stats.computedAt).slice(0, 16)} UTC; a connection that started later shows as no stats.</p>}
          </details>
        </div>
      )}
    </main>
  );
}
