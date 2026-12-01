// ConnectionView.tsx: one client connection: where it ended up and the most serious thing it logged, its errors by when they happened (with how often each repeated), and its full event timeline (paged, first frame and final disconnect marked). Used by Sheet.tsx.

import Pager from "./Pager";
import { formatClock, formatNumber, STEP_LABELS } from "@/lib/format";
import type { href } from "@/lib/links";
import { EVENT_PAGE_SIZE, getConnection, getConnectionErrors, getConnectionEvents, type ErrorPart, type Step } from "@backend/queries";

// The payload text fields shown on each timeline event, in the order the error text is picked from them.
const TEXT_FIELDS = [["error_text", "errorText"], ["reason", "reason"], ["state", "state"]] as const;

// The three parts of a connection's errors, in time order.
const PARTS: { part: ErrorPart; title: string }[] = [
  { part: "before_video", title: "Before the first video frame" },
  { part: "after_video", title: "After the first video frame" },
  { part: "aftermath", title: "Logged by the server or host after the final disconnect (not counted)" },
];

export default async function ConnectionView({ sessionId, connectionId, eventPage, pageHref }: { sessionId: string; connectionId: string; eventPage: number; pageHref: (page: number) => ReturnType<typeof href> }) {   // Reads the connection, its errors and one timeline page. Called by Sheet for ?conn=
  const [detail, errors, events] = await Promise.all([
    getConnection(sessionId, connectionId),
    getConnectionErrors(sessionId, connectionId),
    getConnectionEvents(sessionId, connectionId, eventPage),
  ]);
  if (!detail) return <p className="empty">No client events recorded for this connection.</p>;
  const video = detail.reached === "video";
  const step = (video ? `video/${detail.video_end}` : detail.reached) as Step;
  const ended = detail.disconnected_at?.getTime() ?? null;
  const occurrences = errors.reduce((sum, row) => sum + Number(row.times), 0);
  const facts: [string, string | null][] = [   // shown only when they exist
    ["Result", `${video ? STEP_LABELS.video : STEP_LABELS.no_video} · ${STEP_LABELS[step]}`],
    [video ? "Most serious after the first frame" : "Most serious logged", detail.issue_event
      ? `${detail.issue} — ${detail.issue_event}${detail.issue_code ? ` ${detail.issue_code}` : ""}${detail.issue_stage ? ` · stage ${detail.issue_stage}` : ""}${detail.issue_text ? ` · ${detail.issue_text}` : ""}`
      : detail.issue],
  ];

  return (
    <div className="sheet-body">
      <div className="conn-outcome">
        <span className={`pill ${video ? "ok" : "bad"}`}>{video ? STEP_LABELS.video : STEP_LABELS.no_video}</span>
      </div>
      <dl className="facts">
        {facts.filter(([, value]) => value !== null).map(([name, value]) => (
          <div key={name}><dt>{name}</dt><dd>{value}</dd></div>
        ))}
      </dl>

      {errors.length > 0 && <h3 className="sheet-h3">Errors <span className="muted">{formatNumber(occurrences)} logged · {errors.length} different</span></h3>}
      {PARTS.map(({ part, title }) => {
        const inPart = errors.filter((row) => row.part === part);
        return inPart.length === 0 ? null : (
          <div key={part}>
            <p className="part-title">{title}</p>
            <ul className="rows">
              {inPart.map((row) => (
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
          const aftermath = ended !== null && row.recorded_at.getTime() > ended && row.source !== "client";
          return (
            <li key={i} className={`level-${row.level}${firstFrame || finalDisconnect ? " milestone" : ""}${aftermath ? " aftermath" : ""}`}>
              <time>{formatClock(row.recorded_at)}{firstFrame && <span className="mark">first video frame</span>}{finalDisconnect && <span className="mark">final disconnect</span>}</time>
              <span className="tl-main">
                <span className="mono tl-event">{row.event}{row.code !== null && ` — ${row.code}`}</span>
                {TEXT_FIELDS.map(([key, label]) => row[key] !== null && <small key={key}><span className="field">payload.{label}</span>{row[key]}</small>)}
                {row.message !== null && <small><span className="field">message</span>{row.message}</small>}
                <small className="muted">{row.level} · sent by {row.source}{row.phase && ` · phase ${row.phase}`}{row.stage && ` · stage ${row.stage}`}{aftermath && " · after the final disconnect, not counted"}</small>
              </span>
            </li>
          );
        })}
      </ol>
      <Pager page={eventPage} size={EVENT_PAGE_SIZE} shown={events.length} total={Number(detail.events)} pageHref={pageHref} />
    </div>
  );
}
