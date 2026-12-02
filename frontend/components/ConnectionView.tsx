// ConnectionView.tsx: one client connection: video or not, how it ended (and which error), its problem pattern, the connection it rejoined, its warnings and errors by when they happened (with how often each repeated), and its full event timeline (paged, first video frame and final disconnect marked). Used by Sheet.tsx.

import Link from "next/link";
import Pager from "./Pager";
import { categoryLabel, END_REASON_LABELS, formatClock, formatNumber, GROUP_LABELS, patternLabel, PERIOD_LABELS, REACHED_LABELS, shortId } from "@/lib/format";
import type { href } from "@/lib/links";
import { countTimeline, EVENT_PAGE_SIZE, getConnection, getConnectionEvents, getTimeline, PERIODS } from "@backend/queries";

// The payload text fields shown on each timeline event.
const TEXT_FIELDS = [["error_text", "errorText"], ["reason", "reason"], ["state", "state"]] as const;

type Href = ReturnType<typeof href>;

export default async function ConnectionView({ sessionId, connectionId, eventPage, pageHref, connectionHref }: { sessionId: string; connectionId: string; eventPage: number; pageHref: (page: number) => Href; connectionHref: (sessionId: string, connectionId: string) => Href }) {   // Reads the connection's outcome, its events and one timeline page. Called by Sheet for ?conn=
  const [detail, problems, timeline, total] = await Promise.all([
    getConnection(connectionId),
    getConnectionEvents(connectionId),
    getTimeline(sessionId, connectionId, eventPage),
    countTimeline(sessionId, connectionId),
  ]);
  if (!detail) return <p className="empty">This connection hasn't been classified yet (its session is still open, or the pipeline hasn't run since).</p>;
  const ended = detail.ended_at?.getTime() ?? null;
  const occurrences = problems.reduce((sum, row) => sum + Number(row.times), 0);

  return (
    <div className="sheet-body">
      <div className="conn-outcome pills">
        <span className={`pill ${detail.video ? "ok" : "bad"}`}>{detail.video ? "Video started" : "No video"}</span>
        <span className={`pill ${detail.end_reason === "error" ? "bad" : "quiet"}`}>{END_REASON_LABELS[detail.end_reason]}{detail.cause_group && `: ${GROUP_LABELS[detail.cause_group] ?? detail.cause_group}`}</span>
      </div>
      <dl className="facts">
        <div><dt>How far it got</dt><dd>{REACHED_LABELS[detail.reached] ?? detail.reached}{detail.last_stage && ` · last stage ${detail.last_stage}`}</dd></div>
        {detail.end_detail && <div><dt>What ended it</dt><dd className="mono">{detail.end_detail}{detail.cause && <span className="field">{categoryLabel(detail.cause)}</span>}</dd></div>}
        <div><dt>Problems logged</dt><dd>{patternLabel(detail.pattern)}</dd></div>
        {detail.rejoin_of && <div><dt>Rejoin of</dt><dd><Link href={connectionHref(detail.session_id, detail.rejoin_of)} prefetch={false} scroll={false} className="text-link mono">{shortId(detail.rejoin_of)} ›</Link></dd></div>}
      </dl>

      <h3 className="sheet-h3">Warnings and errors <span className="muted">{problems.length === 0 ? "none" : `${formatNumber(occurrences)} logged · ${problems.length} different`}</span></h3>
      {PERIODS.map((period) => {
        const inPeriod = problems.filter((row) => row.period === period);
        return inPeriod.length === 0 ? null : (
          <div key={period}>
            <p className="part-title">{PERIOD_LABELS[period]}</p>
            <ul className="rows">
              {inPeriod.map((row) => (
                <li key={`${row.signature}|${row.level}|${row.source}`} className="row">
                  <span className="row-main">
                    <span className="mono">{row.signature} <span className="times">×{formatNumber(row.times)}</span></span>
                    <small>{categoryLabel(row.category)} · {row.level} · sent by {row.source}</small>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        );
      })}

      <h3 className="sheet-h3">Timeline <span className="muted">{formatNumber(total)}</span></h3>
      <ol className="timeline">
        {timeline.map((row, i) => {
          const firstFrame = row.event === "media.first_decode" && detail.video_at?.getTime() === row.recorded_at.getTime();
          const finalDisconnect = row.event === "client_disconnected" && ended === row.recorded_at.getTime();
          const afterEnd = ended !== null && row.recorded_at.getTime() > ended;
          return (
            <li key={i} className={`level-${row.level}${firstFrame || finalDisconnect ? " milestone" : ""}`}>
              <time>{formatClock(row.recorded_at)}{firstFrame && <span className="mark">first video frame</span>}{finalDisconnect && <span className="mark">final disconnect</span>}{afterEnd && <span className="mark late">after the end</span>}</time>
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
      <Pager page={eventPage} size={EVENT_PAGE_SIZE} shown={timeline.length} total={Number(total)} pageHref={pageHref} />
    </div>
  );
}
