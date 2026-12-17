// summary/page.tsx: the Summary page at /summary, for founders: how our client connections are doing, counted by our pipeline rules. The
// technical details are one click away, in the lists. Only for signed-in, allowed users.

import AutoRefresh from "@/components/AutoRefresh";
import SignOutButton from "@/components/auth/SignOutButton";
import DateFilter from "@/components/DateFilter";
import Freshness from "@/components/Freshness";
import PageNav from "@/components/PageNav";
import AffectedDevices from "@/components/summary/AffectedDevices";
import ErrorTypes from "@/components/summary/ErrorTypes";
import Health from "@/components/summary/Health";
import DailyErrors from "@/components/summary/DailyErrors";
import DeviceDonut from "@/components/summary/DeviceDonut";
import Durations from "@/components/summary/Durations";
import { requireDashboardAccess } from "@/lib/auth/access";
import { localPreview } from "@/lib/auth/policy";
import { formatDay } from "@/lib/format";
import { cohortView, hrefString, readRange } from "@/lib/links";
import { partialDays } from "@/lib/weeks";
import { ERROR_TYPES, getDataDays, getDayCounts, getDeviceCounts, getDurations, type DayCount } from "@backend/queries";

export const dynamic = "force-dynamic";   // Every visit reads the database; nothing is cached
export const metadata = { title: "Summary" };   // The browser tab's title

const sum = (rows: DayCount[], key: "connections" | "after" | "noVideo") => rows.reduce((all, row) => all + row[key], 0);

export default async function SummaryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {   // Reads the dates from the URL and renders the page
  await requireDashboardAccess();   // before any database read
  const range = readRange(await searchParams);
  const badRange = range.from !== null && range.to !== null && range.from > range.to;
  const [days, counts, durations, devices] = await Promise.all([getDataDays(), badRange ? [] : getDayCounts(range), badRange ? null : getDurations(range), badRange ? [] : getDeviceCounts(range)]);
  const first = range.from ?? days.first, last = range.to ?? days.last;
  const shown = { first: first! < days.first! ? days.first! : first!, last: last! > days.last! ? days.last! : last! };   // cut to the data, so the calendar has no empty years; only used when there are connections

  const total = sum(counts, "connections");
  const withErrors = counts.filter((row) => row.type !== null);
  const errors = sum(withErrors, "connections");
  const types = ERROR_TYPES.map((type) => ({ type, connections: sum(counts.filter((row) => row.type === type), "connections") }))
    .filter((row) => row.connections > 0).sort((a, b) => b.connections - a.connections);
  const typeNames = types.map((row) => row.type);

  return (
    <main>
      <AutoRefresh />
      <header className="page-head">
        <div>
          <PageNav current="/summary" range={range} />
          <h1>Summary</h1>
          {total > 0 && <p className="subtitle">{formatDay(shown.first)} – {formatDay(shown.last)} (UTC)</p>}
          <Freshness />
        </div>
        <div className="head-actions">
          <DateFilter range={range} first={days.first} last={days.last} path="/summary" />
          {!localPreview() && <SignOutButton />}
        </div>
      </header>
      {badRange ? <p className="empty">From date is later than To date. Choose a valid range.</p>
        : total === 0 || !first || !last ? <p className="empty">No connections in this period.</p> : (
        <div className="summary-page">
          <Health range={range} total={total} errors={errors} after={sum(withErrors, "after")} noVideo={sum(withErrors, "noVideo")} />
          {errors > 0 && <ErrorTypes range={range} types={types} errors={errors} total={total} />}
          <DeviceDonut slices={devices.map(({ device, connections }) => ({ device, connections, link: hrefString(range, cohortView({ kind: "agent", dim: "device", group: device })) }))} />
          {errors > 0 && <DailyErrors counts={counts} days={shown} types={typeNames} partial={partialDays(days)} />}
          {errors > 0 && durations && <Durations range={range} data={durations} types={typeNames} />}
          {errors > 0 && <AffectedDevices range={range} types={typeNames} />}
        </div>
      )}
    </main>
  );
}
