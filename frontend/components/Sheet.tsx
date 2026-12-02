// Sheet.tsx: the side panel opened by any number: one period's errors as recorded, the exact connections behind a number (paged), or one connection's detail. Used by app/page.tsx.

import Link from "next/link";
import type { ReactNode } from "react";
import CloseOnEscape from "./CloseOnEscape";
import ConnectionView from "./ConnectionView";
import Pager from "./Pager";
import { cohortTitle, formatNumber, PERIOD_LABELS, shortId } from "@/lib/format";
import { cohortView, href, hrefString, isUuid, toCohort, type View } from "@/lib/links";
import { countCohort, getPeriodErrors, listCohort, PAGE_SIZE, type Period, type Range } from "@backend/queries";

export default async function Sheet({ range, view }: { range: Range; view: View }) {   // Picks the connection, the period or the list and frames it with title, back and close. Called by app/page.tsx when the URL opens the sheet
  const listView: View = { list: view.list, out: view.out, rec: view.rec, which: view.which, period: view.period, cat: view.cat, ev: view.ev, code: view.code, text: view.text, key: view.key, origin: view.origin, page: view.page };
  const part = view.conn ? connectionPart(range, view, listView)
    : view.list === "period_errors" && view.period ? await periodPart(range, view.period)
    : await listPart(range, view);
  return (
    <>
      <CloseOnEscape href={hrefString(range)} />
      <Link href={href(range)} prefetch={false} scroll={false} className="sheet-backdrop" aria-label="Close" />
      <aside className="sheet" role="dialog" aria-modal="true" aria-label={part.title}>
        <div className="sheet-head">
          {part.back && <Link href={part.back} prefetch={false} scroll={false} className="sheet-back">‹ Back</Link>}
          <h2>{part.title}</h2>
          <Link href={href(range)} prefetch={false} scroll={false} className="sheet-close" aria-label="Close">✕</Link>
        </div>
        {part.body}
      </aside>
    </>
  );
}

type SheetPart = { title: string; back?: ReturnType<typeof href>; body: ReactNode };

function connectionPart(range: Range, view: View, listView: View): SheetPart {   // One connection, with Back to the list it came from. Called by Sheet when ?conn= is set
  if (!isUuid(view.sess) || !isUuid(view.conn)) return { title: "Connection", body: <p className="empty">Not a valid connection ID.</p> };
  return {
    title: `Connection ${shortId(view.conn)}`,
    back: view.list ? href(range, listView) : undefined,
    body: <ConnectionView sessionId={view.sess} connectionId={view.conn} eventPage={view.epage ?? 0} pageHref={(epage) => href(range, { ...view, epage })} />,
  };
}

async function periodPart(range: Range, period: Period): Promise<SheetPart> {   // One period's errors as recorded (event, code, text), each with its connections and error events; every number opens its connections. Called by Sheet for ?list=period_errors
  const [total, rows] = await Promise.all([countCohort(range, { kind: "period", period, outcome: "all" }), getPeriodErrors(range, period)]);
  const origin = { origin: "period" as const };

  return {
    title: `Errors ${PERIOD_LABELS[period].toLowerCase()}`,
    body: (
      <div className="sheet-body">
        <div className="sheet-total">
          <strong>{formatNumber(total)}</strong>
          <span>client connections with at least one error in this period</span>
          <Link href={href(range, { ...cohortView({ kind: "period", period, outcome: "all" }), ...origin })} prefetch={false} scroll={false} className="text-link">View all {formatNumber(total)} connections ›</Link>
        </div>
        <p className="hint">Each error as recorded: its event, code and text. A connection with two different errors is in both rows. This is what was recorded, not a cause.</p>
        <ul className="rows">
          {rows.map((row) => (
            <li key={JSON.stringify([row.category, row.event, row.code, row.text])}>
              <Link href={href(range, { ...cohortView({ kind: "period", period, signature: row, outcome: "all" }), ...origin })} prefetch={false} scroll={false} className="row">
                <span className="row-main">
                  <span className="mono">{row.event}</span>
                  <small>{row.code !== null && <span className="event-tag">code {row.code}</span>}{row.text ?? ""}</small>
                  <small className="muted">{row.category} · {formatNumber(row.events)} times</small>
                </span>
                <strong className="row-count">{formatNumber(row.connections)}</strong>
                <span className="chevron" aria-hidden="true">›</span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    ),
  };
}

async function listPart(range: Range, view: View): Promise<SheetPart> {   // The count and one page of the connections behind a clicked number (same WHERE as the number). Called by Sheet
  const cohort = toCohort(view);
  if (!cohort) return { title: "List", body: <p className="empty">Unknown list.</p> };
  const page = view.page ?? 0;
  const [total, rows] = await Promise.all([countCohort(range, cohort), listCohort(range, cohort, page)]);
  const text = cohort.kind === "signature" || cohort.kind === "period" ? cohort.signature?.text ?? null : null;

  return {
    title: cohortTitle(cohort),
    back: view.origin === "period" && view.period ? href(range, { list: "period_errors", period: view.period }) : undefined,
    body: (
      <div className="sheet-body">
        <div className="sheet-total">
          <strong>{formatNumber(total)}</strong>
          <span>distinct client connections</span>
          {text !== null && <p className="signature-text">{text}</p>}
        </div>
        {rows.length === 0 ? <p className="empty">No client connections match.</p> : (
          <ul className="rows">
            {rows.map((row) => (
              <li key={`${row.session_id}/${row.connection_id}`}>
                <Link href={href(range, { ...view, sess: row.session_id, conn: row.connection_id })} prefetch={false} scroll={false} className="row">
                  <span className="row-main">
                    <span className="mono">{shortId(row.connection_id)}</span>
                    <small>{row.first_frame ? "First decode recorded" : "First decode not recorded"} · {formatNumber(row.disconnects)} {row.disconnects === "1" ? "system client disconnect event" : "system client disconnect events"}</small>
                  </span>
                  <span className="chevron" aria-hidden="true">›</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        <Pager page={page} size={PAGE_SIZE} shown={rows.length} total={Number(total)} pageHref={(to) => href(range, { ...view, page: to })} />
      </div>
    ),
  };
}
