// Timeline.tsx: one page of raw telemetry events, oldest first, with the payload text that explains each one. Milestones (connected, first
// video frame, final disconnect) and the first error are marked when given; the same event logged several times in a row is one row
// "× n". jump: opens scrolled to five events before the first error. Used by ConnectionView.tsx.

import Pager from "./Pager";
import ScrollTo from "./ScrollTo";
import { formatClock, formatNumber } from "@/lib/format";
import type { href } from "@/lib/links";
import { EVENT_PAGE_SIZE, type EventRow } from "@backend/queries";

// The payload text fields shown on each event.
const TEXT_FIELDS = [["error_text", "errorText"], ["reason", "reason"], ["state", "state"]] as const;
const BEFORE_FIRST_ERROR = 5;   // events shown above the first error when the timeline opens there

type Marks = { connectedAt?: Date | null; videoAt?: Date | null; disconnectedAt?: Date | null; firstErrorAt?: Date | null };
type Shown = { row: EventRow; mark: string | null; times: number };

function fold(rows: EventRow[], marks: Marks): Shown[] {   // Marks each row, then joins a row to the one before when everything but the time is the same
  const at = (date: Date | null | undefined) => date?.getTime() ?? null;
  const firstError = rows.findIndex((row) => row.recorded_at.getTime() === at(marks.firstErrorAt));
  const same = ({ recorded_at: _, ...rest }: EventRow) => JSON.stringify(rest);
  const shown: Shown[] = [];
  rows.forEach((row, i) => {
    const time = row.recorded_at.getTime();
    const mark = i === firstError ? "first error"
      : row.event === "client_connected" && time === at(marks.connectedAt) ? "connected"
      : row.event === "media.first_decode" && time === at(marks.videoAt) ? "first video frame"
      : row.event === "client_disconnected" && time === at(marks.disconnectedAt) ? "final disconnect" : null;
    const last = shown.at(-1);
    if (last && !last.mark && !mark && same(last.row) === same(row)) last.times++;
    else shown.push({ row, mark, times: 1 });
  });
  return shown;
}

export default function Timeline({ rows, total, page, pageHref, marks = {}, jump = false }: { rows: EventRow[]; total: string; page: number; pageHref: (page: number) => ReturnType<typeof href>; marks?: Marks; jump?: boolean }) {   // The event list and its pager
  const shown = fold(rows, marks);
  const firstError = shown.findIndex(({ mark }) => mark === "first error");
  const target = jump && firstError >= 0 ? Math.max(0, firstError - BEFORE_FIRST_ERROR) : -1;
  const end = marks.disconnectedAt?.getTime() ?? null;
  return (
    <>
      <h3 className="sheet-h3">Timeline <span className="muted">{formatNumber(total)} events</span></h3>
      {target >= 0 && <ScrollTo id="timeline-jump" />}
      <ol className="timeline">
        {shown.map(({ row, mark, times }, i) => (
          <li key={i} id={i === target ? "timeline-jump" : undefined}
            className={`level-${row.level}${mark ? " milestone" : ""}${mark === "first error" ? " first-error" : ""}`}>
            <time>{formatClock(row.recorded_at)}{mark && <span className="mark">{mark}</span>}{end !== null && row.recorded_at.getTime() > end && <span className="mark late">after disconnect</span>}</time>
            <span className="tl-main">
              <span className="mono tl-event">{row.event}{row.code !== null && ` — ${row.code}`}{times > 1 && <span className="times"> × {formatNumber(times)}</span>}</span>
              {TEXT_FIELDS.map(([key, label]) => row[key] !== null && <small key={key}><span className="field">payload.{label}</span>{row[key]}</small>)}
              {row.message !== null && <small><span className="field">message</span>{row.message}</small>}
              <small className="muted">{row.level} · sent by {row.source}{row.phase && ` · phase ${row.phase}`}{row.stage && ` · stage ${row.stage}`}{times > 1 && ` · first of ${formatNumber(times)} in a row`}</small>
            </span>
          </li>
        ))}
      </ol>
      <Pager page={page} size={EVENT_PAGE_SIZE} shown={rows.length} total={Number(total)} pageHref={pageHref} />
    </>
  );
}
