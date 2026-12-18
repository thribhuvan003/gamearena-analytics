// ClientsTable.tsx: organization overview and selected-organization analytics, from the same session cohort.
import Link from "next/link";
import DeviceDonut from "@/components/summary/DeviceDonut";
import { AUTH_LABELS, formatNumber, formatReading, formatSeconds, END_LABELS, ERROR_NAMES, percent } from "@/lib/format";
import { cohortView, href, hrefString } from "@/lib/links";
import { END_REASONS, METRICS, type AuthType, type ClientConnections, type ClientPerformance, type ClientSessions, type ErrorType, type Organization, type Range, type SessionCohort } from "@backend/queries";

type Row = ClientSessions & { name: string; internal: boolean; connections: ClientConnections[]; performance: ClientPerformance[]; connectionCount: number; affectedConnections: number };
type Filters = Omit<SessionCohort, "kind">;
type RecordLink = ReturnType<typeof href>;
type OpenRecords = (filters?: Filters, host?: boolean) => RecordLink;

export function clientRows(sessions: ClientSessions[], connections: ClientConnections[], organizations: Organization[], performance: ClientPerformance[]): Row[] {
  const byId = new Map(organizations.map((org) => [org.id, org]));
  return sessions.map((row) => {
    const org = row.org === null ? undefined : byId.get(row.org);
    const name = row.org === null ? "No organization" : org ? org.name + (org.deleted ? " (deleted)" : "") : `Unknown (${row.org.slice(0, 8)})`;
    const matching = connections.filter((c) => c.org === row.org);
    return { ...row, name, internal: org?.internal ?? false, connections: matching, performance: performance.filter((p) => p.org === row.org), connectionCount: matching.reduce((n, c) => n + c.connections, 0), affectedConnections: matching.reduce((n, c) => n + c.errors, 0) };
  }).sort((a, b) => b.sessions - a.sessions);
}

function largest(rows: ClientConnections[], key: "device" | "type" | "auth"): [string, number][] {
  const counts = new Map<string, number>();
  for (const row of rows) if (row[key] !== null) counts.set(row[key]!, (counts.get(row[key]!) ?? 0) + row.connections);
  return [...counts].sort((a, b) => b[1] - a[1]);
}

const share = (n: number, whole: number) => `${formatNumber(n)} / ${formatNumber(whole)} (${percent(n, whole)})`;
const hours = (value: number | null) => value === null ? "—" : `${formatReading(value)} h`;
const records = (range: Range, filters: Filters = {}, host = false): RecordLink => href(range, { ...cohortView({ kind: "session", ...filters }), host: host ? "1" : undefined });
const rowRecords = (range: Range, row: Row): OpenRecords => (filters = {}, host = false) => records({ ...range, org: row.org }, { none: row.org === null ? true : undefined, ...filters }, host);

function Stat({ label, value, link, detail }: { label: string; value: string; link: RecordLink | string; detail?: string }) {
  return <Link className="card client-stat" href={link} prefetch={false}><span>{label}</span><strong>{value}</strong>{detail && <small>{detail}</small>}</Link>;
}

function CountRow({ label, value, link }: { label: string; value: string; link: RecordLink }) {
  return <div className="client-count-row"><dt>{label}</dt><dd><Link href={link} prefetch={false}>{value}</Link></dd></div>;
}

export function ClientOverview({ rows, range, internal }: { rows: Row[]; range: Range; internal: boolean }) {
  const sum = (key: "sessions" | "connectionCount" | "affectedConnections" | "observed" | "affected") => rows.reduce((n, row) => n + row[key], 0);
  const completedHours = rows.some((row) => row.hours !== null) ? rows.reduce((n, row) => n + (row.hours ?? 0), 0) : null;
  const open: OpenRecords = (filters = {}, host = false) => records(range, { external: internal ? undefined : true, ...filters }, host);
  const connections = sum("connectionCount"), affectedConnections = sum("affectedConnections"), observed = sum("observed"), affected = sum("affected");
  return <div className="client-overview">
    <div className="client-overview-grid">
      <Stat label="Organizations" value={formatNumber(rows.filter((row) => row.org !== null).length)} link="#organizations" detail="With sessions in this period" />
      <Stat label="Host sessions" value={formatNumber(sum("sessions"))} link={open({}, true)} />
      <Stat label="Classified connections" value={formatNumber(connections)} link={open()} />
      <Stat label="Completed host hours" value={hours(completedHours)} link={open({ open: false }, true)} detail="Ended host runtime" />
      <Stat label="Affected connections" value={formatNumber(affectedConnections)} detail={`of ${formatNumber(connections)} (${percent(affectedConnections, connections)})`} link={open({ errors: "any" })} />
      <Stat label="Affected host sessions" value={formatNumber(affected)} detail={`of ${formatNumber(observed)} observed (${percent(affected, observed)})`} link={open({ health: "affected" }, true)} />
    </div>
    <p className="client-coverage">Session coverage <Link href={open({ health: "observed" }, true)}>{formatNumber(observed)} observed</Link> · <Link href={open({ health: "without_errors" }, true)}>{formatNumber(observed - affected)} observed with no recorded errors</Link> · <Link href={open({ health: "no_connections" }, true)}>{formatNumber(sum("sessions") - observed)} without classified connections</Link></p>
  </div>;
}

export default function ClientsTable({ rows, range, internal }: { rows: Row[]; range: Range; internal: boolean }) {
  return (
    <section className="card panel client-card" id="organizations">
      <div className="panel-head"><h2>Organization comparison</h2><p className="panel-sub">Select an organization to see its details.</p></div>
      <div className="client-table-scroll"><table className="env-table clients">
        <thead><tr><th>Organization</th><th>Host sessions</th><th>Completed host hours</th><th>Classified connections</th><th>Affected connections</th><th>Affected sessions (observed)</th></tr></thead>
        <tbody>{rows.map((row) => {
          const open = rowRecords(range, row);
          const selection = { pathname: "/clients", query: { ...href({ ...range, org: row.org }).query, ...(row.org === null && { org: "none" }), ...(internal && { internal: "1" }) } };
          return <tr key={row.org ?? "none"}>
            <th scope="row"><Link className="client-org" href={selection}>{row.name}{row.internal && <small>Internal</small>}<span aria-hidden="true">›</span></Link></th>
            <td><Link href={open({}, true)}>{formatNumber(row.sessions)}</Link></td>
            <td><Link href={open({ open: false }, true)}>{hours(row.hours)}</Link></td>
            <td><Link href={open()}>{formatNumber(row.connectionCount)}</Link></td>
            <td><Link href={open({ errors: "any" })}>{share(row.affectedConnections, row.connectionCount)}</Link></td>
            <td><Link href={open({ health: "affected" }, true)}>{share(row.affected, row.observed)}</Link></td>
          </tr>;
        })}</tbody>
      </table></div>
      <p className="panel-sub">Observed sessions have at least one classified connection. Sessions without an organization are included in the usage totals.</p>
    </section>
  );
}

function Usage({ row, open }: { row: Row; open: OpenRecords }) {
  return <section className="client-usage">
    <h2>Usage</h2>
    <div className="client-usage-grid">
      <Stat label="Host sessions" value={formatNumber(row.sessions)} link={open({}, true)} />
      <Stat label="Classified connections" value={formatNumber(row.connectionCount)} link={open()} />
      <Stat label="Completed host hours" value={hours(row.hours)} link={open({ open: false }, true)} detail="Ended host runtime" />
      <Stat label="Median session duration" value={row.median === null ? "—" : formatSeconds(row.median)} link={open({ open: false }, true)} />
      <Stat label="Avg. connections/session" value={(row.connectionCount / row.sessions).toFixed(1)} link={open()} />
    </div>
  </section>;
}

function ConnectionHealth({ row, open }: { row: Row; open: OpenRecords }) {
  return <section className="card panel">
    <div className="panel-head"><h2>Connection health</h2></div>
    <dl className="client-counts">
      <CountRow label="Affected connections" value={share(row.affectedConnections, row.connectionCount)} link={open({ errors: "any" })} />
      <CountRow label="Affected host sessions (observed)" value={share(row.affected, row.observed)} link={open({ health: "affected" }, true)} />
      <CountRow label="Sessions with classified connections" value={formatNumber(row.observed)} link={open({ health: "observed" }, true)} />
      <CountRow label="Observed sessions with no recorded errors" value={formatNumber(row.observed - row.affected)} link={open({ health: "without_errors" }, true)} />
      <CountRow label="Sessions without classified connections" value={formatNumber(row.sessions - row.observed)} link={open({ health: "no_connections" }, true)} />
    </dl>
    <h3>Error types</h3>
    {row.affectedConnections > 0 ? <dl className="client-counts">{largest(row.connections, "type").map(([type, n]) => <CountRow key={type} label={ERROR_NAMES[type as ErrorType]} value={share(n, row.affectedConnections)} link={open({ errors: type as ErrorType })} />)}</dl> : <p className="panel-sub">{row.connectionCount ? "No errors recorded in classified connections." : "No classified connections in this period."}</p>}
  </section>;
}

function Lifecycle({ row, open }: { row: Row; open: OpenRecords }) {
  const completed = row.sessions - row.open;
  return <section className="card panel">
    <div className="panel-head"><h2>Session lifecycle</h2></div>
    <dl className="client-counts">
      <CountRow label="Completed sessions" value={formatNumber(completed)} link={open({ open: false }, true)} />
      <CountRow label="Missing end time" value={formatNumber(row.open)} link={open({ open: true }, true)} />
    </dl>
    <h3>Completed-session end reasons</h3>
    {completed ? <dl className="client-counts">{END_REASONS.map((end, i) => row.ends[i] > 0 && <CountRow key={end} label={END_LABELS[end]} value={share(row.ends[i], completed)} link={open({ end, open: false }, true)} />)}</dl> : <p className="panel-sub">No completed sessions in this period.</p>}
  </section>;
}

function Performance({ row, open }: { row: Row; open: OpenRecords }) {
  return <section className="card panel">
    <div className="panel-head"><h2>Streaming performance</h2><p className="panel-sub">Typical values and measurement coverage</p></div>
    <div className="client-performance-grid">{METRICS.map((metric) => {
      const p = row.performance.find((value) => value.metric === metric);
      return <div className="client-performance" key={metric}>
        <span>{metric === "fps" ? "FPS" : metric[0].toUpperCase() + metric.slice(1)}</span>
        <Link href={open({ metric })}><strong>{formatReading(p?.typical)}</strong><small>Measured {share(p?.n ?? 0, row.connectionCount)}</small></Link>
        {metric === "fps" && <Link className="client-small" href={open({ fps: true })}>Median FPS &lt;30: {share(p?.low_fps ?? 0, p?.n ?? 0)}</Link>}
      </div>;
    })}</div>
    <p className="panel-sub">Typical values are medians of measured connection medians. Latency, jitter and bitrate use recorded values with units pending confirmation.</p>
  </section>;
}

export function ClientDetails({ row, range }: { row: Row; range: Range }) {
  const open = rowRecords(range, row);
  const devices = largest(row.connections, "device").map(([device, connections]) => ({ device, connections, link: hrefString({ ...range, org: row.org }, cohortView({ kind: "session", none: row.org === null ? true : undefined, device })) }));
  return <div className="client-detail">
    <Usage row={row} open={open} />
    <div className="client-detail-grid">
      <div className="client-detail-column">
        <ConnectionHealth row={row} open={open} />
        <section className="card panel">
          <div className="panel-head"><h2>Authentication type</h2></div>
          {row.connectionCount ? <dl className="client-counts">{largest(row.connections, "auth").map(([auth, n]) => <CountRow key={auth} label={AUTH_LABELS[auth as AuthType]} value={share(n, row.connectionCount)} link={open({ auth: auth as AuthType })} />)}</dl> : <p className="panel-sub">No classified connections in this period.</p>}
        </section>
      </div>
      <div className="client-detail-column">
        <Lifecycle row={row} open={open} />
        {devices.length ? <DeviceDonut slices={devices} showDenominator /> : <section className="card panel"><div className="panel-head"><h2>Connections by device</h2></div><p className="panel-sub">No classified connections in this period.</p></section>}
      </div>
    </div>
    <Performance row={row} open={open} />
  </div>;
}
