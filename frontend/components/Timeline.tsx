// Timeline.tsx: one page of raw telemetry events, oldest first, with the payload text that explains each one. Milestones (connected, first
// video frame, final disconnect) are marked when given. Used by ConnectionView.tsx.

import Pager from "./Pager";
import { formatClock, formatNumber } from "@/lib/format";
import type { href } from "@/lib/links";
import { EVENT_PAGE_SIZE, type EventRow } from "@backend/queries";

// The payload text fields shown on each event.
const TEXT_FIELDS = [["error_text", "errorText"], ["reason", "reason"], ["state", "state"]] as const;

type Marks = { connectedAt?: Date | null; videoAt?: Date | null; disconnectedAt?: Date | null };

export default function Timeline({ rows, total, page, pageHref, marks = {} }: { rows: EventRow[]; total: string; page: number; pageHref: (page: number) => ReturnType<typeof href>; marks?: Marks }) {   // The event list and its pager. Called by ConnectionView
  const at = (date: Date | null | undefined) => date?.getTime() ?? null;   // a milestone time as a number, or null
  return (
    <>
      <h3 className="sheet-h3">Timeline <span className="muted">{formatNumber(total)} events</span></h3>
      <ol className="timeline">
        {rows.map((row, i) => {
          const time = row.recorded_at.getTime();
          const mark = row.event === "client_connected" && time === at(marks.connectedAt) ? "connected"
            : row.event === "media.first_decode" && time === at(marks.videoAt) ? "first video frame"
            : row.event === "client_disconnected" && time === at(marks.disconnectedAt) ? "final disconnect" : null;
          const afterEnd = at(marks.disconnectedAt) !== null && time > at(marks.disconnectedAt)!;
          return (
            <li key={i} className={`level-${row.level}${mark ? " milestone" : ""}`}>
              <time>{formatClock(row.recorded_at)}{mark && <span className="mark">{mark}</span>}{afterEnd && <span className="mark late">after disconnect</span>}</time>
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
      <Pager page={page} size={EVENT_PAGE_SIZE} shown={rows.length} total={Number(total)} pageHref={pageHref} />
    </>
  );
}
