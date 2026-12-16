// stats/page.tsx: the Stats page at /stats, a local preview (not reviewed, not deployed): how many connections send stats, what those stats say
// (fps, latency, jitter, bitrate), per day and per device · OS · browser, and which days have none.

import Link from "next/link";
import SignOutButton from "@/components/auth/SignOutButton";
import DateFilter from "@/components/DateFilter";
import PageNav from "@/components/PageNav";
import Daily from "@/components/stats/Daily";
import Groups from "@/components/stats/Groups";
import Recorded from "@/components/stats/Recorded";
import { requireDashboardAccess } from "@/lib/auth/access";
import { localPreview } from "@/lib/auth/policy";
import { formatClock, formatDay, formatNumber, formatReading, formatShortDay, percent } from "@/lib/format";
import { cohortView, href, readRange } from "@/lib/links";
import { shownDays, weeksOf } from "@/lib/weeks";
import { getDataDays, getStats, shiftDay, type Cohort, type Range } from "@backend/queries";
import { LOW_FPS, LOW_RUN, LOW_SHARE, MIN_READINGS, PERIOD_DAYS } from "@backend/stats_limits";

export const dynamic = "force-dynamic";   // Every visit reads the database; nothing is cached
export const metadata = { title: "Stats" };   // The browser tab's title

const TYPICAL = "The middle connection: half are above, half below. A median, so a few huge readings don't skew it.";

export default async function StatsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {   // Reads the dates from the URL and renders the cards
  await requireDashboardAccess();   // before any database read
  const days = await getDataDays();
  const asked = readRange(await searchParams);
  // No dates asked: the latest PERIOD_DAYS days with data, so the page moves on as data arrives.
  const range: Range = asked.from || asked.to || !days.last ? asked : { from: shiftDay(days.last, 1 - PERIOD_DAYS), to: days.last };
  const badRange = range.from !== null && range.to !== null && range.from > range.to;
  const stats = badRange ? null : await getStats(range);
  const shown = shownDays(range, days);
  const byDay = new Map(stats?.days.map((day) => [day.day, day]));
  const every = weeksOf(shown).flat().filter((day): day is string => day !== null);
  const noConnections = every.filter((day) => !byDay.has(day));
  const noStats = every.filter((day) => byDay.get(day)?.with_stats === 0);
  const open = (cohort: Cohort, text: string) => <Link href={href(range, cohortView(cohort))} prefetch={false} className="num-link">{text}</Link>;

  return (
    <main>
      <header className="page-head">
        <div>
          <PageNav current="/stats" range={range} />
          <h1>Stats</h1>
          <p className="subtitle">{formatDay(shown.first)} – {formatDay(shown.last)} (UTC) · client stats from samples · Preview</p>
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
            <div className="stats big">
              <div>Total connections<b>{open({ kind: "all" }, formatNumber(stats.total))}</b><small>Client connections that started in the period.</small></div>
              <div>With stats<b>{open({ kind: "stats", fact: "with_stats" }, formatNumber(stats.facts.with_stats))}</b><small>{percent(stats.facts.with_stats, stats.total)}: sent at least one stats bucket.</small></div>
              <div>No stats<b>{open({ kind: "stats", fact: "no_stats" }, formatNumber(stats.facts.no_stats))}</b><small>{percent(stats.facts.no_stats, stats.total)}: sent none, so nothing below covers them.</small></div>
            </div>
            {noConnections.length > 0 && <p className="alert">No connections on {noConnections.map(formatShortDay).join(", ")}.</p>}
            {noStats.length > 0 && <p className="alert">Connections but no stats on {noStats.map(formatShortDay).join(", ")}.</p>}
          </section>

          <section className="card panel" aria-label="What the stats say">
            <div className="panel-head">
              <h2>What the stats say</h2>
              <span className="panel-sub">
                From {open({ kind: "stats", fact: "measured" }, formatNumber(stats.current.judged))} measured connections (video started, {MIN_READINGS}+ fps readings).
                {" "}Not measured: {open({ kind: "stats", fact: "not_judged" }, formatNumber(stats.facts.not_judged))} with stats, {open({ kind: "stats", fact: "no_video" }, formatNumber(stats.facts.no_video))} of them without video.
              </span>
            </div>
            <div className="stats five">
              <div>Typical fps<b>{formatReading(stats.current.fps)}</b><small>Each connection&apos;s average fps. {TYPICAL}</small></div>
              <div>Low fps<b>{open({ kind: "stats", fact: "low_fps" }, formatNumber(stats.current.low_fps))}</b><small>{percent(stats.current.low_fps, stats.current.judged)} of measured: under {LOW_FPS} fps in {100 * LOW_SHARE}% of readings, or {LOW_RUN} in a row. Provisional limit.</small></div>
              <div>Typical latency<b>{formatReading(stats.current.latency)}</b><small>Unit not confirmed. {TYPICAL}</small></div>
              <div>Typical jitter<b>{formatReading(stats.current.jitter)}</b><small>Unit not confirmed. {TYPICAL}</small></div>
              <div>Typical bitrate<b>{formatReading(stats.current.bitrate)}</b><small>Unit not confirmed. {TYPICAL}</small></div>
            </div>
          </section>

          {stats.current.judged > 0 && <Daily range={range} days={stats.days} shown={shown} />}
          <Groups range={range} groups={stats.groups} />
          <Recorded range={range} facts={stats.facts} />
          {stats.computedAt && <p className="note">Stats snapshot of {formatClock(stats.computedAt).slice(0, 16)} UTC; a connection that started later shows as no stats.</p>}
        </div>
      )}
    </main>
  );
}
