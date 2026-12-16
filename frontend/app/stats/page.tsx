// stats/page.tsx: the Stats page at /stats, a local prototype for review (docs/stats-design.md). Four sections: telemetry coverage
// (reporter vs measured, per-metric counts, data quality, freshness), four performance trends, environment comparison, and
// connection findings. Without dates in the URL it shows the steady run (getSteadyRange). Every count opens its connections.

import Link from "next/link";
import SignOutButton from "@/components/auth/SignOutButton";
import DateFilter from "@/components/DateFilter";
import Freshness from "@/components/Freshness";
import PageNav from "@/components/PageNav";
import Environment from "@/components/stats/Environment";
import Trend from "@/components/stats/Trend";
import { requireDashboardAccess } from "@/lib/auth/access";
import { localPreview } from "@/lib/auth/policy";
import { formatDay, formatNumber, percent } from "@/lib/format";
import { cohortView, href, readRange } from "@/lib/links";
import { weeksOf } from "@/lib/weeks";
import { DAY_MIN, getDataDays, getStats, getSteadyRange, METRICS, type StatsCohort } from "@backend/queries";

export const dynamic = "force-dynamic";   // Every visit reads the database; nothing is cached
export const metadata = { title: "Stats" };   // The browser tab's title

function weekStartsIn(first: string, last: string): string[] {   // Each UTC Monday from the week of first to the week of last
  const monday = (day: string) => {
    const date = new Date(day + "T00:00:00Z");
    date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
    return date;
  };
  const weeks: string[] = [];
  const end = monday(last).getTime();
  for (let day = monday(first); day.getTime() <= end; day = new Date(day.getTime() + 7 * 86_400_000)) weeks.push(day.toISOString().slice(0, 10));
  return weeks;
}

export default async function StatsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {   // Reads the dates from the URL and renders the page
  await requireDashboardAccess();   // before any database read
  const chosen = readRange(await searchParams);
  const steady = chosen.from || chosen.to ? null : await getSteadyRange();
  const range = steady ?? chosen;
  const badRange = range.from !== null && range.to !== null && range.from > range.to;
  const [days, stats] = await Promise.all([getDataDays(), badRange ? null : getStats(range)]);
  const first = range.from && days.first && range.from > days.first ? range.from : days.first;
  const last = range.to && days.last && range.to < days.last ? range.to : days.last;
  const every = first && last && first <= last ? weeksOf({ first, last }).flat().filter((day): day is string => day !== null) : [];
  const weekStarts = first && last && first <= last ? weekStartsIn(first, last) : [];
  const open = (cohort: Omit<StatsCohort, "kind">, n: number) => <Link href={href(range, cohortView({ kind: "stats", ...cohort }))} prefetch={false} className="num-link">{formatNumber(n)}</Link>;
  const coverage = stats?.coverage;
  const noStats = coverage ? coverage.total - coverage.withStats : 0;

  return (
    <main>
      <header className="page-head">
        <div>
          <PageNav current="/stats" range={range} />
          <h1>Streaming performance</h1>
          <p className="subtitle">Performance across individual client connections, not parent sessions.</p>
          {first && last && (
            <p className="subtitle">
              {formatDay(first)} – {formatDay(last)} (UTC) · {every.length}-day window · by the day each connection started
              {steady && ` · latest run of days where every metric has ${DAY_MIN}+ connections`} · Prototype
            </p>
          )}
        </div>
        <div className="head-actions">
          <DateFilter range={chosen} first={days.first} last={days.last} path="/stats" />
          {!localPreview() && <SignOutButton />}
        </div>
      </header>
      {badRange ? <p className="empty">From date is later than To date. Choose a valid range.</p>
        : !stats || !coverage ? <p className="empty">No stats table yet: build it with database/connection_stats.sql.</p>
        : coverage.total === 0 ? <p className="empty">No connections in this period.</p> : (
        <div className="summary-page stats-page">
          <section className="card panel" aria-label="Telemetry coverage">
            <div className="panel-head">
              <h2>Telemetry coverage</h2>
              <span className="panel-sub">Reporter: client (default) · Measured entity: client connection, not parent session. Host-reported measurements are kept separate.</span>
            </div>
            <div className="stats">
              <div><b>{open({}, coverage.total)}</b>Total connections<small>eligible client connections in the selected period</small></div>
              <div><b>{open({ has: "stats" }, coverage.withStats)}</b>With linked stats<small>{percent(coverage.withStats, coverage.total)} of all connections</small></div>
              <div><b>{open({ has: "none" }, noStats)}</b>No stats<small>{percent(noStats, coverage.total)} · click to inspect the connections without linked stats</small></div>
            </div>
            <table className="matrix full">
              <thead><tr><th scope="col">Metric</th><th scope="col">Connections with a valid reading</th><th scope="col">Of all connections</th><th scope="col">Has stats, not this metric</th></tr></thead>
              <tbody>{[...stats.period].sort((a, b) => METRICS.indexOf(a.metric) - METRICS.indexOf(b.metric)).map((row) => (
                <tr key={row.metric}>
                  <th scope="row">{row.metric}</th>
                  <td>{open({ has: row.metric }, row.n)}</td>
                  <td>{percent(row.n, coverage.total)}</td>
                  <td>{formatNumber(coverage.withStats - row.n)}</td>
                </tr>
              ))}</tbody>
            </table>
            <p className="note">
              Each count is distinct client connections with at least one valid reading for that metric; the denominators differ because a
              connection can have FPS but lack a valid bitrate or another metric. &quot;Has stats, not this metric&quot; is metric missing,
              not no stats: the connection has linked stats but no valid reading for that metric. The denominator is eligible client
              connections; the existing rule excludes attempts connected and disconnected within 2 seconds.
            </p>
            <div className="data-quality">
              <h3>Data quality</h3>
              <ul>
                <li>{formatNumber(coverage.fpsNoDecode)} connections have FPS readings but no recorded first decode. They are kept, and are not labelled &quot;no video&quot;.</li>
                {coverage.unlinkedRows > 0 && <li>{formatNumber(coverage.unlinkedRows)} client stats rows in {formatNumber(coverage.unlinkedSessions)} sessions carry no connection id. They are rows, not connections, and are never assigned to one.</li>}
                <li>Connections measured under 30 s are included; each metric card shows how many and links to them.</li>
                <li>Readings after a connection&apos;s final disconnect are excluded from the medians, pending KC&apos;s confirmation.</li>
                <li>A day or week with fewer than {DAY_MIN} connections measuring the metric is shown as a gap, never as zero.</li>
              </ul>
            </div>
            <Freshness />
          </section>

          <section aria-label="Performance trends">
            <h2>Performance trends</h2>
            <p className="note">
              Typical = the middle value across connections: first take the median of each connection&apos;s own readings, then the median
              across those connection values. For example, connection medians of 30, 40, 49, 55 and 60 give a typical value of 49 — not
              the average of every raw reading, and not a health score. A point with fewer than {DAY_MIN} connections measuring the metric
              is a gap, never zero. Click a point to open its connections; use Daily or Weekly. Latency, jitter and bitrate units are pending.
            </p>
            <div className="trend-grid">
              {METRICS.map((metric) => <Trend key={metric} range={range} metric={metric} stats={stats} every={every} weekStarts={weekStarts} />)}
            </div>
          </section>

          <Environment range={range} groups={stats.environments} />

          <section className="card panel" aria-label="Connection findings">
            <div className="panel-head">
              <h2>Connection findings</h2>
              <span className="panel-sub">Independent tags attached to client connections, not samples. Tags can overlap; their counts must never be summed into an affected-connection total.</span>
            </div>
            <ul className="findings">
              <li><b>No stats</b><span>{open({ has: "none" }, noStats)} connections have no connection-linked stats in this period.</span></li>
              <li><b>Low FPS</b><span className="pending">pending target</span></li>
              <li><b>High latency</b><span className="pending">pending units</span></li>
              <li><b>High jitter</b><span className="pending">pending definition</span></li>
              <li><b>Frequent frame skips</b><span className="pending">pending formula</span></li>
              <li><b>Slow decoding</b><span className="pending">pending definition</span></li>
            </ul>
            <p className="note">
              Only No stats has a definition clear enough to show a count today. The other five tags are listed without counts until KC
              confirms their units, targets and formulas; each count will be distinct connections, and the tags stay independent.
            </p>
          </section>
        </div>
      )}
    </main>
  );
}
