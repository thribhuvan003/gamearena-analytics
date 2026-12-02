// page.tsx: the dashboard at /: header with date filter and the last pipeline run, the outcome tree (error families and common errors
// inside it), and the side sheet when the URL opens one.

import AutoRefresh from "@/components/AutoRefresh";
import DateFilter from "@/components/DateFilter";
import Outcomes from "@/components/Outcomes";
import Sheet from "@/components/Sheet";
import SignOut from "@/components/auth/SignOut";
import { requireDashboardAccess } from "@/lib/auth/access";
import { localPreview } from "@/lib/auth/policy";
import { formatClock, formatNumber } from "@/lib/format";
import { readRange, readView } from "@/lib/links";
import { getDataDays, getRounds } from "@backend/queries";

export const dynamic = "force-dynamic";   // Every visit reads the database; nothing is cached

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {   // Reads dates and sheet state from the URL and renders the page. Called by Next.js on every visit to /
  await requireDashboardAccess();   // signed in with an allowed email (or the local preview), checked again behind the proxy
  const params = await searchParams;
  const range = readRange(params);
  const view = readView(params);
  const [days, rounds] = await Promise.all([getDataDays(), getRounds()]);
  const badRange = range.from !== null && range.to !== null && range.from > range.to;
  const latest = rounds.latest;

  return (
    <main>
      <AutoRefresh />
      <header className="page-head">
        <div>
          <h1>Client Connections</h1>
          <p className="subtitle">
            {range.from || range.to ? `${range.from ?? days.first ?? "start"} to ${range.to ?? days.last ?? "end"}` : days.first && days.last ? `All data · ${days.first} to ${days.last}` : "No connections classified yet"} · UTC · by the day each connection started
          </p>
          <p className="subtitle">
            {rounds.lastOk?.finished_at ? `Last completed pipeline run ${formatClock(rounds.lastOk.finished_at).slice(0, 16)} UTC (${formatNumber(rounds.lastOk.sessions)} sessions classified)` : "The pipeline has not completed a run yet"}
          </p>
        </div>
        <div className="head-actions">
          <DateFilter range={range} first={days.first} last={days.last} />
          {!localPreview() && <SignOut />}
        </div>
      </header>

      {latest && latest.status !== "ok" && <p className="note" role="status">Latest pipeline round: {latest.status}{latest.error ? ` (${latest.error})` : ""}. Numbers may be incomplete until a round finishes.</p>}
      {badRange ? <p className="empty">From date is later than To date. Choose a valid range.</p> : (
        <>
          <p className="note">Every client connection in a session the pipeline has finished (ended and quiet for 10 minutes, or quiet for 2 hours), picked by the UTC day it started; each is in exactly one outcome. Completed without errors = an actual client_connected, then a first video decode (media.first_decode), then a final client_disconnected, in that order, and no error at any time. An error is a failure the client, host or server logged for that connection (any level, including ones it recovered from, ones after the disconnect, and ICE candidate errors, code 701). Recovered disconnects and reconnects are not errors.</p>
          <Outcomes range={range} />
        </>
      )}

      {(view.list || view.conn) && <Sheet range={range} view={view} />}
    </main>
  );
}
