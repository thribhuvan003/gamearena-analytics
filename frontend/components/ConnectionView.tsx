// ConnectionView.tsx: one client connection: its outcome, its milestones (actual events, missing ones shown as missing), its errors by
// plain name with the client stage and time they were logged, its warnings and activity (not errors), and its full raw timeline.
// Used by Sheet.tsx.

import Link from "next/link";
import Timeline from "./Timeline";
import { CATEGORY_LABELS, errorLabel, FAMILY_LABELS, formatClock, formatNumber, OUTCOME_LABELS, patternLabel, shortId } from "@/lib/format";
import type { href } from "@/lib/links";
import { countTimeline, getConnection, getConnectionEvents, getTimeline, type ConnectionEventRow } from "@backend/queries";

type Href = ReturnType<typeof href>;

const KIND_TITLES: Record<string, string> = { error: "Errors", warning: "Warnings (not errors)", activity: "Reconnects and normal closes (not errors)" };

export default async function ConnectionView({ sessionId, connectionId, eventPage, pageHref, connectionHref }: { sessionId: string; connectionId: string; eventPage: number; pageHref: (page: number) => Href; connectionHref: (sessionId: string, connectionId: string) => Href }) {   // Reads the connection, its classified events and one timeline page. Called by Sheet for ?conn=
  const [detail, events, timeline, total] = await Promise.all([
    getConnection(connectionId),
    getConnectionEvents(connectionId),
    getTimeline(sessionId, connectionId, eventPage),
    countTimeline(sessionId, connectionId),
  ]);
  if (!detail) return <p className="empty">This connection hasn&apos;t been classified yet (its session is still open, or the pipeline hasn&apos;t run since).</p>;
  const milestone = (date: Date | null) => (date ? formatClock(date) : <span className="muted">not recorded</span>);   // a milestone time, or that it is missing

  return (
    <div className="sheet-body">
      <div className="conn-outcome pills">
        <span className={`pill ${detail.outcome === "completed_without_errors" ? "ok" : detail.outcome.includes("with_errors") ? "bad" : "quiet"}`}>{OUTCOME_LABELS[detail.outcome]}</span>
      </div>
      <dl className="facts">
        <div><dt>Connected</dt><dd>{milestone(detail.connected_at)}</dd></div>
        <div><dt>ICE gathering complete</dt><dd>{milestone(detail.ice_gathered_at)}</dd></div>
        <div><dt>First video decoded</dt><dd>{milestone(detail.video_at)}</dd></div>
        <div><dt>Final disconnect</dt><dd>{milestone(detail.disconnected_at)}</dd></div>
        <div><dt>Errors</dt><dd>{formatNumber(detail.error_count)} · {patternLabel(detail.pattern)}</dd></div>
        <div><dt>Reconnects</dt><dd>{formatNumber(detail.reconnects)}</dd></div>
        {detail.possible_rejoin_of && <div><dt>Possible rejoin of</dt><dd><Link href={connectionHref(detail.session_id, detail.possible_rejoin_of)} prefetch={false} scroll={false} className="text-link mono">{shortId(detail.possible_rejoin_of)} ›</Link> <span className="muted">a guess: it started within 10 s of that one disconnecting</span></dd></div>}
      </dl>

      {Object.keys(KIND_TITLES).map((kind) => <EventGroup key={kind} title={KIND_TITLES[kind]} rows={events.filter((row) => row.kind === kind)} />)}

      <Timeline rows={timeline} total={total} page={eventPage} pageHref={pageHref}
        marks={{ connectedAt: detail.connected_at, videoAt: detail.video_at, disconnectedAt: detail.disconnected_at }} />
    </div>
  );
}

function eventName(row: ConnectionEventRow): string {   // An event in plain words: its common error or activity, else "Other <Family> errors" or "Warning". Called by EventGroup
  if (row.kind === "error") return errorLabel(row.category, row.family);
  return CATEGORY_LABELS[row.category] ?? "Warning";
}

function EventGroup({ title, rows }: { title: string; rows: ConnectionEventRow[] }) {   // One kind of event (errors, warnings, activity): each with its stage, first time and how often. Called by ConnectionView
  if (rows.length === 0) return null;
  const times = rows.reduce((sum, row) => sum + Number(row.times), 0);
  return (
    <>
      <h3 className="sheet-h3">{title} <span className="muted">{formatNumber(times)} logged</span></h3>
      <ul className="rows">
        {rows.map((row) => (
          <li key={`${row.category}|${row.signature}|${row.stage}|${row.level}|${row.source}`} className="row">
            <span className="row-main">
              <span>{eventName(row)} <span className="times">×{formatNumber(row.times)}</span></span>
              <small>{FAMILY_LABELS[row.family] ?? row.family}{row.stage && ` · stage ${row.stage}`} · {Number(row.times) > 1 ? "first at " : ""}{formatClock(row.first_at)} · logged as {row.level} by {row.source}</small>
              <small className="mono">{row.signature}</small>
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}
