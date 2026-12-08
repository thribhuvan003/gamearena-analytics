// page.tsx: the dashboard at /: header with date filter and how new the data is, the outcome tree (error families and common errors
// inside it), the device / OS / browser distributions, and the side sheet when the URL opens one. Only for signed-in, allowed users.

import AutoRefresh from "@/components/AutoRefresh";
import SignOutButton from "@/components/auth/SignOutButton";
import DateFilter from "@/components/DateFilter";
import Devices from "@/components/Devices";
import Freshness from "@/components/Freshness";
import Outcomes from "@/components/Outcomes";
import PageNav from "@/components/PageNav";
import Sheet from "@/components/Sheet";
import { requireDashboardAccess } from "@/lib/auth/access";
import { localPreview } from "@/lib/auth/policy";
import { readRange, readView } from "@/lib/links";
import { getDataDays } from "@backend/queries";

export const dynamic = "force-dynamic";   // Every visit reads the database; nothing is cached

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {   // Reads dates and sheet state from the URL and renders the page. Called by Next.js on every visit to /
  await requireDashboardAccess();   // before any database read
  const params = await searchParams;
  const range = readRange(params);
  const view = readView(params);
  const days = await getDataDays();
  const badRange = range.from !== null && range.to !== null && range.from > range.to;

  return (
    <main>
      <AutoRefresh />
      <header className="page-head">
        <div>
          <PageNav current="/" range={range} />
          <h1>Client Connections</h1>
          <p className="subtitle">
            {range.from || range.to ? `${range.from ?? days.first ?? "start"} to ${range.to ?? days.last ?? "end"}` : days.first && days.last ? `All data · ${days.first} to ${days.last}` : "No connections classified yet"} · UTC · by the day each connection started
          </p>
          <Freshness />
        </div>
        <div className="head-actions">
          <DateFilter range={range} first={days.first} last={days.last} />
          {!localPreview() && <SignOutButton />}
        </div>
      </header>

      {badRange ? <p className="empty">From date is later than To date. Choose a valid range.</p> : (
        <>
          <Outcomes range={range} />
          <Devices range={range} />
        </>
      )}

      {(view.list || view.conn) && <Sheet range={range} view={view} />}
    </main>
  );
}
