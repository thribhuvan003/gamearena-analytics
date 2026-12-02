// page.tsx: the dashboard at /: header with date filter, the outcome cards, why connections ended by an error, problem patterns, every warning and error, connections by day, and the side sheet when the URL opens one.

import AutoRefresh from "@/components/AutoRefresh";
import ByDay from "@/components/ByDay";
import Causes from "@/components/Causes";
import DateFilter from "@/components/DateFilter";
import OutcomeCards from "@/components/OutcomeCards";
import Patterns from "@/components/Patterns";
import Problems from "@/components/Problems";
import Sheet from "@/components/Sheet";
import { readRange, readView } from "@/lib/links";
import { getDataDays, getLatestRound } from "@backend/queries";

export const dynamic = "force-dynamic";   // Every visit reads the database; nothing is cached

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {   // Reads dates and sheet state from the URL and renders the page. Called by Next.js on every visit to /
  const params = await searchParams;
  const range = readRange(params);
  const view = readView(params);
  const [days, round] = await Promise.all([getDataDays(), getLatestRound()]);
  const badRange = range.from !== null && range.to !== null && range.from > range.to;

  return (
    <main>
      <AutoRefresh />
      <header className="page-head">
        <div>
          <h1>Client Connections</h1>
          <p className="subtitle">
            {range.from || range.to ? `${range.from ?? days.first ?? "start"} to ${range.to ?? days.last ?? "end"}` : days.first && days.last ? `All data · ${days.first} to ${days.last}` : "No connections classified yet"} · UTC · by the day each connection started
          </p>
        </div>
        <DateFilter range={range} first={days.first} last={days.last} />
      </header>

      {round && round.status !== "ok" && <p className="note" role="status">Latest pipeline round: {round.status}{round.error ? ` (${round.error})` : ""}. Numbers may be incomplete until a round finishes.</p>}
      {badRange ? <p className="empty">From date is later than To date. Choose a valid range.</p> : (
        <>
          <OutcomeCards range={range} />
          <p className="note">One row per client connection. Video started = the client logged media.first_decode. How it ended is read at its final client_disconnected, first that applies: host left (host or session ended within 5 s), ended by an error (a client error in the last 60 s), network lost, client vanished, server closed it, else client closed. Sessions are classified once they have ended and gone quiet for 10 minutes, or gone quiet for 2 hours.</p>

          <h2 className="section-title">Ended by an error</h2>
          <p className="note">Which error, by category, was the last one in the minute before the connection ended.</p>
          <Causes range={range} />

          <h2 className="section-title">Problem patterns</h2>
          <p className="note">The problems each connection logged, in the order they first appeared, up to its end. Noise (ICE candidate errors, the server's socket-closed messages) is left out.</p>
          <Patterns range={range} />

          <h2 className="section-title">Warnings and errors</h2>
          <p className="note">Every client warning and error, by category (pipeline/rules.py; anything no rule knows shows as Uncategorized). Event counts by when they happened in the connection's life; events after the end never count as a failure.</p>
          <Problems range={range} />

          <h2 className="section-title">By day</h2>
          <ByDay range={range} />
        </>
      )}

      {(view.list || view.conn) && <Sheet range={range} view={view} />}
    </main>
  );
}
