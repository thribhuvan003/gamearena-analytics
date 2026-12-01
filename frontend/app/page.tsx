// page.tsx: the dashboard at /: header with date filter, the fact cards, client error categories, and the side sheet when the URL opens one.

import AutoRefresh from "@/components/AutoRefresh";
import ErrorCategories from "@/components/ErrorCategories";
import FactCards from "@/components/FactCards";
import DateFilter from "@/components/DateFilter";
import Sheet from "@/components/Sheet";
import { formatNumber } from "@/lib/format";
import { readRange, readView } from "@/lib/links";
import { getDataDays, getUnlinkedErrors } from "@backend/queries";

export const dynamic = "force-dynamic";   // Every visit reads the database; nothing is cached

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {   // Reads dates and sheet state from the URL and renders the page. Called by Next.js on every visit to /
  const params = await searchParams;
  const range = readRange(params);
  const view = readView(params);
  const [days, unlinked] = await Promise.all([getDataDays(), getUnlinkedErrors(range)]);

  return (
    <main>
      <AutoRefresh />
      <header className="page-head">
        <div>
          <h1>Client Connections</h1>
          <p className="subtitle">
            {range.from || range.to ? `${range.from ?? days.first} to ${range.to ?? days.last}` : `All data · ${days.first} to ${days.last}`} · UTC · by each connection&apos;s first event
          </p>
        </div>
        <DateFilter range={range} first={days.first} last={days.last} />
      </header>

      <FactCards range={range} />
      <p className="note">Only what was recorded, no verdicts. First video frame = the client logged media.first_decode. Final disconnect = the connection's last client_disconnected; it can disconnect and reconnect before that. Errors are counted in the period they were recorded in, whoever sent them. Streaming statistics (FPS) are not used yet: some connections without a first video frame have them.</p>

      <h2 className="section-title">Client errors</h2>
      <p className="note">Error-level events tied to a client connection ID, by distinct connection. A connection can appear under several errors; each category counts it once.</p>
      <ErrorCategories range={range} />

      {Number(unlinked.events) > 0 && (
        <p className="note footnote">
          Not counted: {formatNumber(unlinked.events)} client error events in {formatNumber(unlinked.sessions)} sessions have no connection ID, so they can&apos;t be tied to an individual connection.
        </p>
      )}

      {(view.list || view.conn) && <Sheet range={range} view={view} />}
    </main>
  );
}
