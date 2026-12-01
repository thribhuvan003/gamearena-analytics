// ConnectionView.tsx: one client connection: whether a first video frame was recorded and how often it disconnected, its errors by when they happened (with how often each was recorded), and its full event timeline (paged, first frame and final disconnect marked). Used by Sheet.tsx.

import Pager from "./Pager";
import { formatNumber, PERIOD_LABELS } from "@/lib/format";
import type { href } from "@/lib/links";
import { EVENT_PAGE_SIZE, getConnection, getConnectionErrors, getConnectionEvents, getSessionEndEvents, PERIODS } from "@backend/queries";

// The payload text fields shown on each timeline event, in the order the error text is picked from them.
const TEXT_FIELDS = [["error_text", "errorText"], ["reason", "reason"], ["state", "state"]] as const;

export default async function ConnectionView({ sessionId, connectionId, eventPage, pageHref }: { sessionId: string; connectionId: string; eventPage: number; pageHref: (page: number) => ReturnType<typeof href> }) {   // Reads the connection, its errors and one timeline page. Called by Sheet for ?conn=
  const [detail, errors, events] = await Promise.all([
    getConnection(sessionId, connectionId),
    getConnectionErrors(sessionId, connectionId),
    getConnectionEvents(sessionId, connectionId, eventPage),
  ]);
  if (!detail) return <p className="empty">No client events recorded for this connection.</p>;
  const occurrences = errors.reduce((sum, row) => sum + Number(row.times), 0);
  const disconnects = Number(detail.disconnects);
  const sessionEnds = disconnects === 0 ? await getSessionEndEvents(sessionId) : [];

  return (
    <div className="sheet-body">
      <div className="conn-outcome pills">
        <span className="pill quiet">{detail.first_frame_at ? "First decode recorded" : "First decode not recorded"}</span>
        <span className="pill quiet">{disconnects === 0 ? "System client disconnect not recorded" : `${disconnects} system client disconnect event(s)`}</span>
      </div>

      <dl className="error-facts">
        <div><dt>Connection ID</dt><dd className="mono">{detail.connection_id}</dd></div>
        <div><dt>Session ID</dt><dd className="mono">{detail.session_id}</dd></div>
        <div><dt>Pipeline success</dt><dd>{detail.success_at ? detail.success_at.toISOString() : "Not recorded"}</dd></div>
        <div><dt>Warning-level occurrences</dt><dd>{detail.warnings === null ? "Rebuild required" : formatNumber(detail.warnings)}</dd></div>
        <div><dt>WebSocket disconnect events</dt><dd>{detail.ws_disconnects === null ? "Rebuild required" : formatNumber(detail.ws_disconnects)}</dd></div>
      </dl>
      {disconnects === 0 && <section>
        <h3 className="sheet-h3">Parent session end evidence</h3>
        <p className="hint">A session end is separate from a system client disconnect.</p>
        {sessionEnds.length === 0 ? <p>No system session_ended event recorded.</p> : sessionEnds.map(row => <details key={row.id}>
          <summary>session_ended · {row.time_utc} UTC</summary>
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{JSON.stringify({ id: row.id, message: row.message, payload: row.payload }, null, 2)}</pre>
        </details>)}
      </section>}
      <h3 className="sheet-h3">Error-level events <span className="muted">{formatNumber(occurrences)} occurrences · {errors.length} period/signature rows</span></h3>
      {PERIODS.map((period) => {
        const inPeriod = errors.filter((row) => row.period === period);
        return inPeriod.length === 0 ? null : (
          <div key={period}>
            <p className="part-title">{PERIOD_LABELS[period]}</p>
            <ul className="rows">
              {inPeriod.map((row) => (
                <li key={JSON.stringify([row.category, row.event, row.code, row.text])}>
                  <dl className="error-facts">
                    <div><dt>Event</dt><dd className="mono">{row.event} <span className="times">×{formatNumber(row.times)}</span></dd></div>
                    <div><dt>Derived category</dt><dd>{row.category}</dd></div>
                    {row.code !== null && <div><dt>Code</dt><dd>{row.code}</dd></div>}
                    {row.text !== null && <div><dt>Text</dt><dd>{row.text}</dd></div>}
                  </dl>
                </li>
              ))}
            </ul>
          </div>
        );
      })}

      <h3 className="sheet-h3">Raw timeline (UTC) <span className="muted">{formatNumber(events[0]?.total ?? detail.events)}</span></h3>
      <p className="hint">Summary counts are from the last processed batch; the raw timeline may contain newer events.</p>
      <ol className="timeline">
        {events.map((row) => {
          const firstFrame = row.first_frame;
          const finalDisconnect = row.last_disconnect;
          const afterDisconnect = row.after_disconnect;
          return (
            <li key={row.id} className={`level-${row.level}${firstFrame || finalDisconnect ? " milestone" : ""}`}>
              <time>{row.time_utc}{firstFrame && <span className="mark">first decode</span>}{finalDisconnect && <span className="mark">last system disconnect</span>}{afterDisconnect && <span className="mark late">after last system disconnect</span>}</time>
              <span className="tl-main">
                <span className="mono tl-event">{row.event}{row.code !== null && ` — ${row.code}`}</span>
                {TEXT_FIELDS.map(([key, label]) => row[key] !== null && <small key={key}><span className="field">payload.{label}</span>{row[key]}</small>)}
                {row.message !== null && <small><span className="field">message</span>{row.message}</small>}
                <small className="muted">{row.level} · sent by {row.source}{row.phase && ` · payload.phase ${row.phase}`}{row.stage && ` · payload.stage ${row.stage}`}</small>
                <details><summary>Raw event fields</summary><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{JSON.stringify({ id: row.id, session_id: sessionId, connection_id: connectionId, connection_role: "client", source: row.source, event_type: row.raw_event_type, level: row.level, message: row.message, payload: row.payload, recorded_at_utc: row.time_utc }, null, 2)}</pre></details>
              </span>
            </li>
          );
        })}
      </ol>
      <Pager page={eventPage} size={EVENT_PAGE_SIZE} shown={events.length} total={Number(events[0]?.total ?? detail.events)} pageHref={pageHref} />
    </div>
  );
}
