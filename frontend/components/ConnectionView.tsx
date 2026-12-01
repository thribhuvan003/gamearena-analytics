// ConnectionView.tsx: one client connection: outcome, its errors (labelled, with the payload field each value came from), and its full event timeline (paged, with payload text fields and the message column). Used by Sheet.tsx.

import Pager from "./Pager";
import { formatClock, formatNumber, formatTime } from "@/lib/format";
import type { href } from "@/lib/links";
import { EVENT_PAGE_SIZE, getConnection, getConnectionErrors, getConnectionEvents } from "@backend/queries";

// The payload text fields shown on each timeline event, in the order the error text is picked from them.
const TEXT_FIELDS = [["error_text", "errorText"], ["reason", "reason"], ["state", "state"]] as const;

export default async function ConnectionView({ sessionId, connectionId, eventPage, pageHref }: { sessionId: string; connectionId: string; eventPage: number; pageHref: (page: number) => ReturnType<typeof href> }) {   // Reads the connection, its errors and one timeline page. Called by Sheet for ?conn=
  const [detail, errors, events] = await Promise.all([
    getConnection(sessionId, connectionId),
    getConnectionErrors(sessionId, connectionId),
    getConnectionEvents(sessionId, connectionId, eventPage),
  ]);
  if (!detail) return <p className="empty">No client events recorded for this connection.</p>;

  return (
    <div className="sheet-body">
      <div className="conn-outcome">
        <span className={`pill ${detail.connected ? "ok" : "bad"}`}>{detail.connected ? "Connected" : "Didn't connect"}</span>
        <p className="muted">{detail.success_at ? `pipeline.connect.success at ${formatTime(detail.success_at)}` : "No pipeline.connect.success recorded for this connection."}</p>
      </div>

      <dl className="facts">
        <div><dt>Connection ID</dt><dd className="mono">{detail.connection_id}</dd></div>
        <div><dt>Session ID</dt><dd className="mono">{detail.session_id}</dd></div>
        <div><dt>First event</dt><dd>{formatTime(detail.first_at)}</dd></div>
        <div><dt>Last event</dt><dd>{formatTime(detail.last_at)}</dd></div>
        <div><dt>Events</dt><dd>{formatNumber(detail.events)}</dd></div>
      </dl>

      <h3 className="sheet-h3">Errors <span className="muted">{errors.length}</span></h3>
      {errors.length === 0 ? <p className="empty">No error-level events.</p> : (
        <ul className="rows">
          {errors.map((row) => (
            <li key={`${row.event}|${row.code}|${row.text}`}>
              <dl className="error-facts">
                <div><dt>Event</dt><dd className="mono">{row.event}</dd></div>
                <div><dt>Category</dt><dd>{row.category}{row.payload_category && <span className="field">payload.category: {row.payload_category}</span>}</dd></div>
                <div><dt>Code</dt><dd>{row.code ?? "—"}{row.code_field && <span className="field">payload.{row.code_field}</span>}</dd></div>
                <div><dt>Text</dt><dd>{row.text ?? "—"}{row.text_field && <span className="field">payload.{row.text_field}</span>}</dd></div>
              </dl>
            </li>
          ))}
        </ul>
      )}

      <h3 className="sheet-h3">Timeline <span className="muted">{formatNumber(detail.events)}</span></h3>
      <ol className="timeline">
        {events.map((row, i) => (
          <li key={i} className={`level-${row.level}`}>
            <time>{formatClock(row.recorded_at)}</time>
            <span className="tl-main">
              <span className="mono tl-event">{row.event}{row.code !== null && ` — ${row.code}`}</span>
              {TEXT_FIELDS.map(([key, label]) => row[key] !== null && <small key={key}><span className="field">payload.{label}</span>{row[key]}</small>)}
              {row.message !== null && <small><span className="field">message</span>{row.message}</small>}
              <small className="muted">{row.level} · sent by {row.source}{row.phase && ` · phase ${row.phase}`}{row.stage && ` · stage ${row.stage}`}</small>
            </span>
          </li>
        ))}
      </ol>
      <Pager page={eventPage} size={EVENT_PAGE_SIZE} shown={events.length} total={Number(detail.events)} pageHref={pageHref} />
    </div>
  );
}
