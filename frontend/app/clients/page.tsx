// clients/page.tsx: the Clients page at /clients: per organization, its sessions (started in the range) and their connections.
// Internal organizations are hidden unless ?internal=1 or one is chosen. Only for signed-in, allowed users.

import Link from "next/link";
import AutoRefresh from "@/components/AutoRefresh";
import SignOutButton from "@/components/auth/SignOutButton";
import ClientsTable, { clientRows } from "@/components/clients/ClientsTable";
import SessionsChart from "@/components/clients/SessionsChart";
import DateFilter from "@/components/DateFilter";
import Freshness from "@/components/Freshness";
import PageNav from "@/components/PageNav";
import { requireDashboardAccess } from "@/lib/auth/access";
import { localPreview } from "@/lib/auth/policy";
import { formatDay, formatNumber } from "@/lib/format";
import { cohortView, href, hrefString, readRange } from "@/lib/links";
import { partialDays } from "@/lib/weeks";
import { getClientPerformance, getClients, getSessionDataDays, getOrganizations, getSessionDays } from "@backend/queries";

export const dynamic = "force-dynamic";   // Every visit reads the database; nothing is cached
export const metadata = { title: "Clients" };   // The browser tab's title

function everyDay(rows: { day: string; sessions: number }[]): { day: string; sessions: number }[] {   // Each day from the first to the last, 0 when none started
  if (!rows.length) return [];
  const counts = new Map(rows.map((row) => [row.day, row.sessions]));
  const days = [];
  for (let t = Date.parse(rows[0].day); t <= Date.parse(rows.at(-1)!.day); t += 86_400_000) {
    const day = new Date(t).toISOString().slice(0, 10);
    days.push({ day, sessions: counts.get(day) ?? 0 });
  }
  return days;
}

export default async function ClientsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireDashboardAccess();   // before any database read
  const params = await searchParams;
  const range = readRange(params);
  const internal = params.internal === "1" || range.org !== null;
  const badRange = range.from !== null && range.to !== null && range.from > range.to;
  const [days, organizations, clients, sessionDays, performance] = await Promise.all([
    getSessionDataDays(), getOrganizations(), badRange ? null : getClients(range), badRange ? [] : getSessionDays(range, internal), badRange ? [] : getClientPerformance(range),
  ]);
  const all = clients ? clientRows(clients.sessions, clients.connections, organizations, performance) : [];
  const rows = all.filter((row) => internal || !row.internal);
  const chartDays = everyDay(sessionDays).map((d) => ({ ...d, link: hrefString(range, { ...cohortView({ kind: "session", day: d.day, external: internal ? undefined : true }), host: "1" }) }));
  const toggle = { pathname: "/clients", query: { ...href(range).query, ...(params.internal === "1" ? {} : { internal: "1" }) } };

  return (
    <main>
      <AutoRefresh />
      <header className="page-head">
        <div>
          <PageNav current="/clients" range={range} />
          <h1>Clients</h1>
          <p className="subtitle">{days.first && days.last ? `${formatDay(days.first)} – ${formatDay(days.last)} (UTC) · classified host sessions by start day` : "No classified host sessions yet"}. Users can&apos;t be tracked across sessions.</p>
          <Freshness />
        </div>
        <div className="head-actions">
          <DateFilter range={range} first={days.first} last={days.last} path="/clients" internal={params.internal === "1"} />
          {!localPreview() && <SignOutButton />}
        </div>
      </header>
      {badRange ? <p className="empty">From date is later than To date. Choose a valid range.</p>
        : !rows.length ? <p className="empty">No sessions in this period.</p> : (
        <div className="summary-page">
          {range.org === null && all.some((row) => row.internal) && <Link className="client-toggle" href={toggle}>{params.internal === "1" ? "Hide internal organizations" : `Show internal organizations (${all.length - rows.length})`}</Link>}
          <ClientsTable rows={rows} range={range} />
          <p className="note">Hours and median length use ended host sessions. Each performance metric shows the median of measured connection medians, measured count and share of classified connections. Under 30 FPS is the share of FPS-measured connections. Latency, jitter and bitrate use recorded values (units pending confirmation).</p>
          {clients!.noStart > 0 && <p className="muted">{formatNumber(clients!.noStart)} sessions have no host session record and are not counted here.</p>}
          <section className="card">
            <h2>Sessions per day</h2>
            <SessionsChart days={chartDays} partial={partialDays(days)} />
          </section>
        </div>
      )}
    </main>
  );
}
