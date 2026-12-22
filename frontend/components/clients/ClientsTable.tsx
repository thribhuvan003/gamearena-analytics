// ClientsTable.tsx: the /clients overview, the comparison table and one organization's detail. Every number opens its sessions or connections.
import Link, { type LinkProps } from "next/link";
import DeviceDonut from "@/components/summary/DeviceDonut";
import { AUTH_LABELS, formatNumber, formatReading, formatSeconds, END_LABELS, ERROR_NAMES, percent } from "@/lib/format";
import { cohortView, href, hrefString } from "@/lib/links";
import { END_REASONS, METRICS, type AuthType, type ClientConnections, type ClientPerformance, type ClientSessions, type ErrorType, type Organization, type Range, type SessionCohort } from "@backend/queries";

type Row = ClientSessions & { name: string; internal: boolean; connections: ClientConnections[]; performance: ClientPerformance[]; connectionCount: number; affectedConnections: number; connectionHours: number; timedConnections: number; closedConnections: number };
type Filters = Omit<SessionCohort, "kind">;

export function clientRows(sessions: ClientSessions[], connections: ClientConnections[], organizations: Organization[], performance: ClientPerformance[]): Row[] {
  const byId = new Map(organizations.map((org) => [org.id, org]));
  return sessions.map((row) => {
    const org = row.org === null ? undefined : byId.get(row.org);
    const name = row.org === null ? "No organization" : org ? org.name + (org.deleted ? " (deleted)" : "") : `Unknown (${row.org.slice(0, 8)})`;
    const matching = connections.filter((c) => c.org === row.org);
    return {
      ...row,
      name,
      internal: org?.internal ?? false,
      connections: matching,
      performance: performance.filter((p) => p.org === row.org),
      connectionCount: matching.reduce((n, c) => n + c.connections, 0),
      affectedConnections: matching.reduce((n, c) => n + c.errors, 0),
      connectionHours: matching.reduce((n, c) => n + c.seconds, 0) / 3600,
      timedConnections: matching.reduce((n, c) => n + c.timed, 0),
      closedConnections: matching.reduce((n, c) => n + c.closed, 0),
    };
  }).sort((a, b) => b.sessions - a.sessions);
}

function largest(rows: ClientConnections[], key: "device" | "type" | "auth"): [string, number][] {
  const counts = new Map<string, number>();
  for (const row of rows) if (row[key] !== null) counts.set(row[key]!, (counts.get(row[key]!) ?? 0) + row.connections);
  return [...counts].sort((a, b) => b[1] - a[1]);
}

const share = (n: number, whole: number) => `${formatNumber(n)} / ${formatNumber(whole)} (${percent(n, whole)})`;
const hours = (value: number | null) => value === null ? "—" : `${formatReading(value)} h`;

// Links to the session list in this range, always with `base`; host = list the sessions instead of their connections.
const opener = (range: Range, base: Filters) => (filters: Filters = {}, host = false) =>
  href(range, { ...cohortView({ kind: "session", ...base, ...filters }), host: host ? "1" : undefined });
const openRow = (range: Range, row: Row) => opener({ ...range, org: row.org }, { none: row.org === null ? true : undefined });
type Open = ReturnType<typeof opener>;

const connectionTime = (value: number, timed: number) => hours(timed ? value : null);
const covered = (timed: number, all: number) => `Connect to last disconnect; ${formatNumber(timed)} of ${formatNumber(all)} connections have both`;
const HOURS_NOTE = (
  <p className="panel-sub">
    Host runtime: host session start to end, ended sessions only. Recorded connection time: each connection from its first connect to its last
    disconnect, added up, so reconnect gaps count and two connections at once both count. Neither is streaming time, playtime or billable time.
    Sessions with errors are out of sessions with connections.
  </p>
);
const NO_CONNECTIONS = <p className="panel-sub">No connections in this period.</p>;

function Stat({ label, value, link, detail }: { label: string; value: string; link: LinkProps["href"]; detail?: string }) {
  return (
    <Link className="card client-stat" href={link} prefetch={false}>
      <span>{label}</span>
      <strong>{value}</strong>
      {detail && <small>{detail}</small>}
    </Link>
  );
}

function CountRow({ label, value, link }: { label: string; value: string; link: LinkProps["href"] }) {
  return <div className="client-count-row"><dt>{label}</dt><dd><Link href={link} prefetch={false}>{value}</Link></dd></div>;
}

export function ClientOverview({ rows, range, internal }: { rows: Row[]; range: Range; internal: boolean }) {
  const sum = (key: "sessions" | "connectionCount" | "affectedConnections" | "observed" | "affected" | "connectionHours" | "timedConnections" | "closedConnections" | "long") => rows.reduce((n, row) => n + row[key], 0);
  const endedHours = rows.some((row) => row.hours !== null) ? rows.reduce((n, row) => n + (row.hours ?? 0), 0) : null;
  const open = opener(range, { external: internal ? undefined : true });
  const sessions = sum("sessions"), connections = sum("connectionCount"), affectedConnections = sum("affectedConnections");
  const observed = sum("observed"), affected = sum("affected"), closed = sum("closedConnections");
  const longHours = rows.some((row) => row.long_hours !== null) ? rows.reduce((n, row) => n + (row.long_hours ?? 0), 0) : null;
  return (
    <div className="client-overview">
      <div className="client-overview-grid">
        <Stat label="Organizations" value={formatNumber(rows.filter((row) => row.org !== null).length)} link="#organizations" detail="With sessions in this period" />
        <Stat label="Sessions" value={formatNumber(sessions)} link={open({}, true)} />
        <Stat label="Connections" value={formatNumber(connections)} link={open()} />
        <Stat label="Host runtime" value={hours(endedHours)} link={open({ open: false }, true)} detail="Host session start to end; ended sessions only" />
        <Stat label="Recorded connection time" value={connectionTime(sum("connectionHours"), sum("timedConnections"))} link={open()} detail={covered(sum("timedConnections"), connections)} />
        <Stat label="Connections with errors" value={formatNumber(affectedConnections)} detail={`of ${formatNumber(connections)} (${percent(affectedConnections, connections)})`} link={open({ errors: "any" })} />
        <Stat label="Sessions with errors" value={formatNumber(affected)} detail={`of ${formatNumber(observed)} with connections (${percent(affected, observed)})`} link={open({ health: "affected" }, true)} />
        <Stat label="Sessions over 24 h" value={formatNumber(sum("long"))} detail={`${hours(longHours)} host runtime`} link={open({ long: true }, true)} />
      </div>
      <p className="client-coverage">
        Connections with errors: <Link href={open({ errors: "during" })}>{formatNumber(affectedConnections - closed)} problem during use</Link>
        {" · "}<Link href={open({ errors: "closed" })}>{formatNumber(closed)} socket closed at the end</Link>
      </p>
      <p className="client-coverage">
        Sessions: <Link href={open({ health: "observed" }, true)}>{formatNumber(observed)} with connections</Link>
        {" · "}<Link href={open({ health: "without_errors" }, true)}>{formatNumber(observed - affected)} with no errors</Link>
        {" · "}<Link href={open({ health: "no_connections" }, true)}>{formatNumber(sessions - observed)} without connections</Link>
      </p>
    </div>
  );
}

function TableRow({ row, range, internal }: { row: Row; range: Range; internal: boolean }) {
  const open = openRow(range, row);
  const selection = { pathname: "/clients", query: { ...href({ ...range, org: row.org }).query, ...(row.org === null && { org: "none" }), ...(internal && { internal: "1" }) } };
  return (
    <tr>
      <th scope="row">
        <Link className="client-org" href={selection}>{row.name}{row.internal && <small>Internal</small>}<span aria-hidden="true">›</span></Link>
      </th>
      <td><Link href={open({}, true)}>{formatNumber(row.sessions)}</Link></td>
      <td><Link href={open({ open: false }, true)}>{hours(row.hours)}</Link></td>
      <td><Link href={open()}>{connectionTime(row.connectionHours, row.timedConnections)}</Link></td>
      <td><Link href={open()}>{formatNumber(row.connectionCount)}</Link></td>
      <td><Link href={open({ errors: "any" })}>{share(row.affectedConnections, row.connectionCount)}</Link></td>
      <td><Link href={open({ health: "affected" }, true)}>{share(row.affected, row.observed)}</Link></td>
    </tr>
  );
}

export default function ClientsTable({ rows, range, internal }: { rows: Row[]; range: Range; internal: boolean }) {
  return (
    <section className="card panel client-card" id="organizations">
      <div className="panel-head"><h2>Organization comparison</h2><p className="panel-sub">Select an organization to see its details.</p></div>
      <div className="client-table-scroll">
        <table className="env-table clients">
          <thead><tr><th>Organization</th><th>Sessions</th><th>Host runtime</th><th>Recorded connection time</th><th>Connections</th><th>Connections with errors</th><th>Sessions with errors</th></tr></thead>
          <tbody>{rows.map((row) => <TableRow key={row.org ?? "none"} row={row} range={range} internal={internal} />)}</tbody>
        </table>
      </div>
      {HOURS_NOTE}
    </section>
  );
}

function Usage({ row, open }: { row: Row; open: Open }) {
  return (
    <section className="client-usage">
      <h2>Usage</h2>
      <div className="client-usage-grid">
        <Stat label="Sessions" value={formatNumber(row.sessions)} link={open({}, true)} />
        <Stat label="Connections" value={formatNumber(row.connectionCount)} link={open()} />
        <Stat label="Host runtime" value={hours(row.hours)} link={open({ open: false }, true)} detail="Host session start to end; ended sessions only" />
        <Stat label="Recorded connection time" value={connectionTime(row.connectionHours, row.timedConnections)} link={open()} detail={covered(row.timedConnections, row.connectionCount)} />
        <Stat label="Median session length" value={row.median === null ? "—" : formatSeconds(row.median)} link={open({ open: false }, true)} />
        <Stat label="Sessions over 24 h" value={formatNumber(row.long)} detail={`${hours(row.long_hours)} host runtime`} link={open({ long: true }, true)} />
        <Stat label="Connections per session" value={(row.connectionCount / row.sessions).toFixed(1)} link={open()} />
      </div>
    </section>
  );
}

function ConnectionHealth({ row, open }: { row: Row; open: Open }) {
  const errorTypes = largest(row.connections, "type").map(([type, n]) => (
    <CountRow key={type} label={ERROR_NAMES[type as ErrorType]} value={share(n, row.affectedConnections)} link={open({ errors: type as ErrorType })} />
  ));
  return (
    <section className="card panel">
      <div className="panel-head"><h2>Errors</h2></div>
      <dl className="client-counts">
        <CountRow label="Connections with errors" value={share(row.affectedConnections, row.connectionCount)} link={open({ errors: "any" })} />
        <CountRow label="Problem during use" value={formatNumber(row.affectedConnections - row.closedConnections)} link={open({ errors: "during" })} />
        <CountRow label="Socket closed at the end" value={formatNumber(row.closedConnections)} link={open({ errors: "closed" })} />
        <CountRow label="Sessions with errors" value={share(row.affected, row.observed)} link={open({ health: "affected" }, true)} />
        <CountRow label="Sessions with connections" value={formatNumber(row.observed)} link={open({ health: "observed" }, true)} />
        <CountRow label="Sessions with connections and no errors" value={formatNumber(row.observed - row.affected)} link={open({ health: "without_errors" }, true)} />
        <CountRow label="Sessions without connections" value={formatNumber(row.sessions - row.observed)} link={open({ health: "no_connections" }, true)} />
      </dl>
      <h3>Error types</h3>
      {row.affectedConnections > 0 ? <dl className="client-counts">{errorTypes}</dl>
        : row.connectionCount ? <p className="panel-sub">No errors.</p> : NO_CONNECTIONS}
    </section>
  );
}

function Authentication({ row, open }: { row: Row; open: Open }) {
  return (
    <section className="card panel">
      <div className="panel-head"><h2>Authentication type</h2></div>
      {row.connectionCount ? (
        <dl className="client-counts">
          {largest(row.connections, "auth").map(([auth, n]) => (
            <CountRow key={auth} label={AUTH_LABELS[auth as AuthType]} value={share(n, row.connectionCount)} link={open({ auth: auth as AuthType })} />
          ))}
        </dl>
      ) : NO_CONNECTIONS}
    </section>
  );
}

function Lifecycle({ row, open }: { row: Row; open: Open }) {
  const ended = row.sessions - row.open;
  return (
    <section className="card panel">
      <div className="panel-head"><h2>Session ends</h2></div>
      <dl className="client-counts">
        <CountRow label="Ended" value={formatNumber(ended)} link={open({ open: false }, true)} />
        <CountRow label="Not ended" value={formatNumber(row.open)} link={open({ open: true }, true)} />
      </dl>
      <h3>End reasons</h3>
      {ended ? (
        <dl className="client-counts">
          {END_REASONS.map((end, i) => row.ends[i] > 0 && (
            <CountRow key={end} label={END_LABELS[end]} value={share(row.ends[i], ended)} link={open({ end, open: false }, true)} />
          ))}
        </dl>
      ) : <p className="panel-sub">No ended sessions in this period.</p>}
    </section>
  );
}

function Performance({ row, open }: { row: Row; open: Open }) {
  return (
    <section className="card panel">
      <div className="panel-head"><h2>Streaming performance</h2></div>
      <div className="client-performance-grid">{METRICS.map((metric) => {
        const p = row.performance.find((value) => value.metric === metric);
        return (
          <div className="client-performance" key={metric}>
            <span>{metric === "fps" ? "FPS" : metric[0].toUpperCase() + metric.slice(1)}</span>
            <Link href={open({ metric })}><strong>{formatReading(p?.typical)}</strong><small>{share(p?.n ?? 0, row.connectionCount)} with readings</small></Link>
            {metric === "fps" && <Link className="client-small" href={open({ fps: true })}>Under 30 fps: {share(p?.low_fps ?? 0, p?.n ?? 0)}</Link>}
          </div>
        );
      })}</div>
      <p className="panel-sub">Typical value: the median of each connection's median. Units for latency, jitter and bitrate are not confirmed.</p>
    </section>
  );
}

export function ClientDetails({ row, range }: { row: Row; range: Range }) {
  const open = openRow(range, row);
  const devices = largest(row.connections, "device").map(([device, connections]) => ({
    device, connections, link: hrefString({ ...range, org: row.org }, cohortView({ kind: "session", none: row.org === null ? true : undefined, device })),
  }));
  return (
    <div className="client-detail">
      <Usage row={row} open={open} />
      <div className="client-detail-grid">
        <div className="client-detail-column">
          <ConnectionHealth row={row} open={open} />
          <Authentication row={row} open={open} />
        </div>
        <div className="client-detail-column">
          <Lifecycle row={row} open={open} />
          {devices.length ? <DeviceDonut slices={devices} showDenominator />
            : <section className="card panel"><div className="panel-head"><h2>Connections by device</h2></div>{NO_CONNECTIONS}</section>}
        </div>
      </div>
      <Performance row={row} open={open} />
    </div>
  );
}
