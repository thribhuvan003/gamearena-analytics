// ClientsTable.tsx: one row per organization on /clients. Session numbers count the sessions started in the range; connection numbers
// count every connection of those sessions. Every number opens the connections it counts. Used by app/clients/page.tsx.

import Link from "next/link";
import { formatNumber, formatSeconds, END_LABELS, ERROR_NAMES, percent } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import { END_REASONS, type ClientConnections, type ClientSessions, type Organization, type Range, type SessionCohort } from "@backend/queries";

type Row = ClientSessions & { name: string; internal: boolean; connections: ClientConnections[] };

export function clientRows(sessions: ClientSessions[], connections: ClientConnections[], organizations: Organization[]): Row[] {   // Sessions and connections joined by organization, most sessions first
  const byId = new Map(organizations.map((org) => [org.id, org]));
  return sessions.map((row) => {
    const org = row.org === null ? undefined : byId.get(row.org);
    const name = row.org === null ? "No organization" : org ? org.name + (org.deleted ? " (deleted)" : "") : `Unknown (${row.org.slice(0, 8)})`;
    return { ...row, name, internal: org?.internal ?? false, connections: connections.filter((c) => c.org === row.org) };
  }).sort((a, b) => b.sessions - a.sessions);
}

const total = (rows: ClientConnections[], key: "connections" | "errors" | "with_fps" | "low_fps") => rows.reduce((all, row) => all + row[key], 0);

function largest(rows: ClientConnections[], key: "device" | "type"): [string, number][] {   // Connections per device or error type, largest first
  const counts = new Map<string, number>();
  for (const row of rows) if (row[key] !== null) counts.set(row[key]!, (counts.get(row[key]!) ?? 0) + row.connections);
  return [...counts].sort((a, b) => b[1] - a[1]);
}

function ClientRow({ row, range }: { row: Row; range: Range }) {   // One organization's numbers, each a link to its connections
  const open = (cohort: Omit<SessionCohort, "kind">) => href(row.org ? { ...range, org: row.org } : range, cohortView({ kind: "session", none: row.org ? undefined : true, ...cohort }));
  const connections = total(row.connections, "connections"), errors = total(row.connections, "errors");
  const [topType] = largest(row.connections, "type");
  return (
    <tr>
      <th scope="row">{row.name}{row.internal && <span className="muted"> internal</span>}</th>
      <td><Link href={open({})}>{formatNumber(row.sessions)}</Link></td>
      <td><Link href={open({ open: true })}>{formatNumber(row.open)}</Link></td>
      <td><Link href={open({ open: false })}>{formatNumber(Math.round(row.hours))} h</Link></td>
      <td><Link href={open({ open: false })}>{row.median === null ? "—" : formatSeconds(row.median)}</Link></td>
      <td><Link href={open({})}>{formatNumber(connections)}</Link></td>
      <td>{row.sessions ? (connections / row.sessions).toFixed(1) : "—"}</td>
      <td>
        <Link href={open({ errors: "any" })}>{percent(errors, connections)}</Link>
        {topType && <Link className="client-small" href={open({ errors: topType[0] as SessionCohort["errors"] })}>{ERROR_NAMES[topType[0] as keyof typeof ERROR_NAMES]}</Link>}
      </td>
      <td><Link href={open({ fps: true })}>{percent(total(row.connections, "low_fps"), total(row.connections, "with_fps"))}</Link><span className="client-small">of {formatNumber(total(row.connections, "with_fps"))} with fps</span></td>
      <td>{largest(row.connections, "device").map(([device, n]) => <Link key={device} className="client-small" href={open({ device })}>{device} {percent(n, connections)}</Link>)}</td>
      <td>{END_REASONS.map((end, i) => row.ends[i] > 0 && <Link key={end} className="client-small" href={open({ end })}>{END_LABELS[end]} {formatNumber(row.ends[i])}</Link>)}</td>
    </tr>
  );
}

export default function ClientsTable({ rows, range }: { rows: Row[]; range: Range }) {   // The table; hours and median length are of ended sessions only
  return (
    <div className="card client-card">
      <table className="env-table clients">
        <thead>
          <tr>
            <th>Organization</th><th>Sessions</th><th>Not ended</th><th>Session hours</th><th>Median length</th><th>Connections</th><th>Per session</th>
            <th>With errors</th><th>Under 30 fps</th><th>Devices</th><th>End reasons</th>
          </tr>
        </thead>
        <tbody>{rows.map((row) => <ClientRow key={row.org ?? "none"} row={row} range={range} />)}</tbody>
      </table>
    </div>
  );
}
