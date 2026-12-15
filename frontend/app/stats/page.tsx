// stats/page.tsx: the Stats page at /stats, a local preview (not reviewed, not deployed): is streaming healthy for clients, and if not, what is going wrong and where.

import Link from "next/link";
import SignOutButton from "@/components/auth/SignOutButton";
import DateFilter from "@/components/DateFilter";
import PageNav from "@/components/PageNav";
import Daily from "@/components/stats/Daily";
import Fps from "@/components/stats/Fps";
import Health from "@/components/stats/Health";
import Pairs from "@/components/stats/Pairs";
import { requireDashboardAccess } from "@/lib/auth/access";
import { localPreview } from "@/lib/auth/policy";
import { formatClock, formatDay, formatNumber, percent } from "@/lib/format";
import { cohortView, href, readRange } from "@/lib/links";
import { shownDays } from "@/lib/weeks";
import { getDataDays, getStats, shiftDay, type Cohort, type Range } from "@backend/queries";
import { MIN_READINGS, PERIOD_DAYS } from "@backend/stats_limits";

export const dynamic = "force-dynamic";   // Every visit reads the database; nothing is cached
export const metadata = { title: "Stats" };   // The browser tab's title

export default async function StatsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {   // Reads the dates from the URL and renders the cards
  await requireDashboardAccess();   // before any database read
  const days = await getDataDays();
  const asked = readRange(await searchParams);
  // No dates asked: the latest PERIOD_DAYS days with data, so the page moves on as data arrives.
  const range: Range = asked.from || asked.to || !days.last ? asked : { from: shiftDay(days.last, 1 - PERIOD_DAYS), to: days.last };
  const badRange = range.from !== null && range.to !== null && range.from > range.to;
  const stats = badRange ? null : await getStats(range);
  const shown = shownDays(range, days);
  const open = (cohort: Cohort, text: string, at = range) => <Link href={href(at, cohortView(cohort))} prefetch={false} className="num-link">{text}</Link>;

  return (
    <main>
      <header className="page-head">
        <div>
          <PageNav current="/stats" range={range} />
          <h1>Stats</h1>
          {stats && stats.total > 0 && (
            <p className="subtitle">
              {formatDay(shown.first)} – {formatDay(shown.last)} (UTC) · {open({ kind: "all" }, formatNumber(stats.total))} connections
              · {open({ kind: "stats", fact: "with_stats" }, percent(stats.facts.with_stats, stats.total))} send performance stats · Preview
            </p>
          )}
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
          <Health range={range} current={stats.current} previous={stats.previous} />
          {stats.current.judged > 0 && (
            <>
              <Daily range={range} days={stats.days} shown={shown} />
              <Pairs range={range} pairs={stats.pairs} overall={stats.current} />
              <Fps range={range} facts={stats.facts} />
            </>
          )}
          <section className="card panel" aria-label="What we can't see yet">
            <div className="panel-head"><h2>What we can&apos;t see yet</h2></div>
            <ul className="blind-spots">
              <li>{open({ kind: "stats", fact: "no_stats" }, percent(stats.facts.no_stats, stats.total))} of connections send no performance stats.</li>
              {stats.earlier && days.first && range.from && days.first < range.from && (
                <li>Before {formatDay(range.from)}: {open({ kind: "stats", fact: "measured" }, formatNumber(stats.earlier.health.judged), stats.earlier.range)} judged connections in all; pick earlier dates above to see them.</li>
              )}
              <li>
                {open({ kind: "stats", fact: "not_judged" }, formatNumber(stats.facts.not_judged))} connections sent stats but had under {MIN_READINGS} s of measured video
                ({open({ kind: "stats", fact: "no_video" }, formatNumber(stats.facts.no_video))} never started video), so they are not judged.
              </li>
              <li>The latency unit is not confirmed yet, so latency is shown raw, as reported.</li>
            </ul>
            {stats.computedAt && <p className="note">Snapshot of {formatClock(stats.computedAt).slice(0, 16)} UTC; a connection that started later shows as no stats.</p>}
          </section>
        </div>
      )}
    </main>
  );
}
