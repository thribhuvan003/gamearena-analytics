// ConnectionView.tsx: one client connection: whether a first video frame was recorded and how often it disconnected, its errors by when they happened (with how often each was recorded), and its full event timeline (paged, first frame and final disconnect marked). Used by Sheet.tsx.

import Pager from "./Pager";
import { formatClock, formatNumber, PERIOD_LABELS } from "@/lib/format";
import type { href } from "@/lib/links";
import { EVENT_PAGE_SIZE, getConnection, getConnectionErrors, getConnectionEvents, PERIODS } from "@backend/queries";

// The payload text fields shown on each timeline event, in the order the error text is picked from them.
const TEXT_FIELDS = [["error_text", "errorText"], ["reason", "reason"], ["state", "state"]] as const;

export default async function ConnectionView({ sessionId, connectionId, eventPage, pageHref }: { sessionId: string; connectionId: string; eventPage: number; pageHref: (page: number) => ReturnType<typeof href> }) {   // Reads the connection, its errors and one timeline page. Called by Sheet for ?conn=
  const [detail, errors, events] = await Promise.all([
    getConnection(sessionId, connectionId),
    getConnectionErrors(sessionId, connectionId),
    getConnectionEvents(sessionId, connectionId, eventPage),
  ]);
  if (!detail) return <p className="empty">No client events recorded for this connection.</p>;
  const ended = detail.disconnected_at?.getTime() ?? null;
  const occurrences = errors.reduce((sum, row) => sum + Number(row.times), 0);
  const disconnects = Number(detail.disconnects);

  return (
    <div className="sheet-body">
      <div className="conn-outcome pills">
        <span className={`pill ${detail.first_frame_at ? "ok" : "bad"}`}>{detail.first_frame_at ? "First video frame recorded" : "No first video frame"}</span>
        <span className="pill quiet">{disconnects === 0 ? "No disconnect recorded" : disconnects === 1 ? "Disconnected once" : `Disconnected ${disconnects} times`}</span>
      </div>

      <h3 className="sheet-h3">Errors <span className="muted">{errors.length === 0 ? "none" : `${formatNumber(occurrences)} recorded · ${errors.length} different`}</span></h3>
      {PERIODS.map((period) => {
        const inPeriod = errors.filter((row) => row.period === period);
        return inPeriod.length === 0 ? null : (
          <div key={period}>
            <p className="part-title">{PERIOD_LABELS[period]}</p>
            <ul className="rows">
              {inPeriod.map((row) => (
                <li key={`${row.event}|${row.code}|${row.text}`}>
                  <dl className="error-facts">
                    <div><dt>Event</dt><dd className="mono">{row.event} <span className="times">×{formatNumber(row.times)}</span></dd></div>
                    <div><dt>Category</dt><dd>{row.category ?? "—"}{row.payload_category && <span className="field">payload.category: {row.payload_category}</span>}</dd></div>
                    {row.code !== null && <div><dt>Code</dt><dd>{row.code}{row.code_field && <span className="field">payload.{row.code_field}</span>}</dd></div>}
                    {row.text !== null && <div><dt>Text</dt><dd>{row.text}{row.text_field && <span className="field">payload.{row.text_field}</span>}</dd></div>}
                  </dl>
                </li>
              ))}
            </ul>
          </div>
        );
      })}

      <h3 className="sheet-h3">Timeline <span className="muted">{formatNumber(detail.events)}</span></h3>
      <ol className="timeline">
        {events.map((row, i) => {
          const firstFrame = row.event === "media.first_decode" && detail.first_frame_at?.getTime() === row.recorded_at.getTime();
          const finalDisconnect = row.event === "client_disconnected" && ended === row.recorded_at.getTime();
          const afterDisconnect = ended !== null && row.recorded_at.getTime() > ended;
          return (
            <li key={i} className={`level-${row.level}${firstFrame || finalDisconnect ? " milestone" : ""}`}>
              <time>{formatClock(row.recorded_at)}{firstFrame && <span className="mark">first video frame</span>}{finalDisconnect && <span className="mark">final disconnect</span>}{afterDisconnect && <span className="mark late">after the final disconnect</span>}</time>
              <span className="tl-main">
                <span className="mono tl-event">{row.event}{row.code !== null && ` — ${row.code}`}</span>
                {TEXT_FIELDS.map(([key, label]) => row[key] !== null && <small key={key}><span className="field">payload.{label}</span>{row[key]}</small>)}
                {row.message !== null && <small><span className="field">message</span>{row.message}</small>}
                <small className="muted">{row.level} · sent by {row.source}{row.phase && ` · phase ${row.phase}`}{row.stage && ` · stage ${row.stage}`}</small>
              </span>
            </li>
          );
        })}
      </ol>
      <Pager page={eventPage} size={EVENT_PAGE_SIZE} shown={events.length} total={Number(detail.events)} pageHref={pageHref} />
    </div>
  );
}
