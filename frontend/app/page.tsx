// page.tsx: the dashboard at /: header with date filter, the fact cards, client error categories, and the side sheet when the URL opens one.

import AutoRefresh from "@/components/AutoRefresh";
import ErrorCategories from "@/components/ErrorCategories";
import FactCards from "@/components/FactCards";
import DateFilter from "@/components/DateFilter";
import Sheet from "@/components/Sheet";
import { formatNumber } from "@/lib/format";
import { readRange, readView } from "@/lib/links";
import { getDataDays, getUnlinkedErrors, getUnlinkedBreakdown } from "@backend/queries";

export const dynamic = "force-dynamic";   // Every visit reads the database; nothing is cached

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {   // Reads dates and sheet state from the URL and renders the page. Called by Next.js on every visit to /
  const params = await searchParams;
  const range = readRange(params);
  const view = readView(params);
  const [days, unlinked, unlinkedRows] = await Promise.all([getDataDays(), getUnlinkedErrors(range), getUnlinkedBreakdown(range)]);

  return (
    <main>
      <AutoRefresh />
      <header className="page-head">
        <div>
          <h1>Client Connections</h1>
          <p className="subtitle">
            {range.from || range.to ? `${range.from ?? days.first} to ${range.to ?? days.last}` : `All data · ${days.first} to ${days.last}`} · UTC · connections selected by first event; whole connection history shown
          </p>
        </div>
        <DateFilter range={range} first={days.first} last={days.last} />
      </header>

      <FactCards range={range} />
      <p className="note">First decode = client-reported media.first_decode. System disconnect = system-reported client_disconnected, not ws.disconnect. Last system disconnect is a recorded time boundary, not proof of termination. Errors after it are separate regardless of sender; without one, no upper time boundary is applied. Errors between earlier disconnects and reconnects can be included before the last disconnect. First decode and pipeline success are milestones, not proof of continuous video. Statistics are not used.</p>

      <h2 className="section-title">Errors associated with client connections</h2>
      <p className="note">Original level = error, for client-role events with a connection ID, including host and system senders. Categories are derived from payload category and recorded text; counts overlap. Pipeline success means a client-reported success event at any time, not the outcome of an error. ICE candidate errors do not by themselves prove connection failure.</p>
      <ErrorCategories range={range} />

      {Number(unlinked.events) > 0 && (
        <section className="note footnote">
          <details>
            <summary>{formatNumber(unlinked.events)} error-level events without a connection ID across {formatNumber(unlinked.sessions)} sessions (by event date, UTC)</summary>
            <p>Not included in connection counts. These are occurrences, not unique clients or confirmed failed joins.</p>
            <ul className="rows">{unlinkedRows.map(row => <li key={JSON.stringify([row.source, row.event, row.code, row.text])}>
              <span className="mono">{row.event}</span> · {row.source ?? "Sender not recorded"} · {formatNumber(row.events)} occurrences
              <p>{row.code !== null && `Code ${row.code} · `}{row.text ?? "No recorded text"}</p>
            </li>)}</ul>
          </details>
        </section>
      )}

      {(view.list || view.conn) && <Sheet range={range} view={view} />}
    </main>
  );
}
