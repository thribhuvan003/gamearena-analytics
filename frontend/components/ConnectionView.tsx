// ConnectionView.tsx: one client connection: its outcome, its milestones (actual events, missing ones shown as missing), its stats
// medians, its errors by exact text as logged, with the client stage and time, and its full raw timeline (which also shows every other
// event), opened at its first error.
// Used by Sheet.tsx.

import Timeline from "./Timeline";
import { FAMILY_LABELS, formatClock, formatNumber, formatReading, formatSeconds, OUTCOME_LABELS } from "@/lib/format";
import type { href } from "@/lib/links";
import { countTimeline, getConnection, getConnectionEvents, getConnectionStats, getTimeline, METRICS, timelinePageAt, type ConnectionEventRow } from "@backend/queries";

type Href = ReturnType<typeof href>;

// Reads the connection, its stats, its classified events and one timeline page. Shown for ?conn=. eventPage unset = the page of its first error.
export default async function ConnectionView({ sessionId, connectionId, eventPage, pageHref }: { sessionId: string; connectionId: string; eventPage?: number; pageHref: (page: number) => Href }) {
  const [detail, events, stats, total] = await Promise.all([
    getConnection(connectionId),
    getConnectionEvents(connectionId),
    getConnectionStats(connectionId),
    countTimeline(sessionId, connectionId),
  ]);
  const jump = eventPage === undefined && detail?.first_error_at != null;   // first opened: go to the first error
  const page = eventPage ?? (jump ? await timelinePageAt(sessionId, connectionId, detail!.first_error_at!) : 0);
  const timeline = await getTimeline(sessionId, connectionId, page);
  if (!detail) return <p className="empty">This connection hasn&apos;t been classified yet (its session is still open, or the pipeline hasn&apos;t run since).</p>;
  const milestone = (date: Date | null) => (date ? formatClock(date) : <span className="muted">not recorded</span>);   // a milestone time, or that it is missing

  return (
    <div className="sheet-body">
      <div className="conn-outcome pills">
        <span className={`pill ${detail.outcome === "completed_without_errors" ? "ok" : detail.outcome.includes("with_errors") ? "bad" : "quiet"}`}>{OUTCOME_LABELS[detail.outcome]}</span>
        <a href={`https://alpha.gamearena.tech/admin/sessions/${encodeURIComponent(detail.session_id)}`} target="_blank" rel="noopener noreferrer" className="num-link">Open in Alpha admin ↗</a>
      </div>
      <dl className="facts">
        <div><dt>Connected</dt><dd>{milestone(detail.connected_at)}</dd></div>
        <div><dt>ICE gathering complete</dt><dd>{milestone(detail.ice_gathering_complete_at)}</dd></div>
        <div><dt>First video decoded</dt><dd>{milestone(detail.first_decode_at)}</dd></div>
        <div><dt>Final disconnect</dt><dd>{milestone(detail.disconnected_at)}</dd></div>
        <div><dt>Connected for</dt><dd>{formatSeconds(detail.seconds)} <span className="muted">from connect to final disconnect</span></dd></div>
        <div><dt>Reconnects</dt><dd>{formatNumber(detail.reconnect_count)}</dd></div>
        <div><dt>Stats (median)</dt><dd>{stats.length === 0 ? <span className="muted">no stats</span>
          : METRICS.map((metric) => stats.find((row) => row.metric === metric)).filter((row) => row !== undefined)
            .map((row) => `${row.metric} ${formatReading(row.median)}`).join(" · ")}</dd></div>
      </dl>

      <EventGroup title="Errors" rows={events} />

      <Timeline rows={timeline} total={total} page={page} pageHref={pageHref} jump={jump}
        marks={{ connectedAt: detail.connected_at, videoAt: detail.first_decode_at, disconnectedAt: detail.disconnected_at, firstErrorAt: detail.first_error_at }} />
    </div>
  );
}

function EventGroup({ title, rows }: { title: string; rows: ConnectionEventRow[] }) {   // The connection's errors, each exactly as logged, with its stage, first time and how often
  if (rows.length === 0) return null;
  const times = rows.reduce((sum, row) => sum + Number(row.times), 0);
  return (
    <>
      <h3 className="sheet-h3">{title} <span className="muted">{formatNumber(times)} logged</span></h3>
      <ul className="rows">
        {rows.map((row) => (
          <li key={`${row.signature}|${row.stage}|${row.level}|${row.source}`} className="row">
            <span className="row-main">
              <span className="mono error-text">{row.signature} <span className="times">×{formatNumber(row.times)}</span></span>
              <small>{FAMILY_LABELS[row.family] ?? row.family}{row.stage && ` · stage ${row.stage}`} · {Number(row.times) > 1 ? "first at " : ""}{formatClock(row.first_at)} · logged as {row.level} by {row.source}</small>
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}
