// Sheet.tsx: the side panel opened by any number: the exact connections behind it (paged), or one connection's detail. Used by app/page.tsx.

import Link from "next/link";
import type { ReactNode } from "react";
import CloseOnEscape from "./CloseOnEscape";
import ConnectionView from "./ConnectionView";
import Pager from "./Pager";
import { cohortTitle, formatNumber, formatTime, shortId } from "@/lib/format";
import { cohortView, href, hrefString, isUuid, toCohort, type View } from "@/lib/links";
import { countCohort, getBreakdown, getOverview, listCohort, PAGE_SIZE, type Range } from "@backend/queries";

export default async function Sheet({ range, view }: { range: Range; view: View }) {   // Picks the connection or the list and frames it with title, back and close. Called by app/page.tsx when the URL opens the sheet
  const listView: View = { list: view.list, out: view.out, cat: view.cat, ev: view.ev, code: view.code, text: view.text, key: view.key, grp: view.grp, from: view.from, page: view.page };
  const step = view.conn ? connectionStep(range, view, listView) : view.list === "breakdown" ? await breakdownStep(range) : await listStep(range, view);
  return (
    <>
      <CloseOnEscape href={hrefString(range)} />
      <Link href={href(range)} scroll={false} className="sheet-backdrop" aria-label="Close" />
      <aside className="sheet" role="dialog" aria-modal="true" aria-label={step.title}>
        <div className="sheet-head">
          {step.back && <Link href={step.back} scroll={false} className="sheet-back">‹ Back</Link>}
          <h2>{step.title}</h2>
          <Link href={href(range)} scroll={false} className="sheet-close" aria-label="Close">✕</Link>
        </div>
        {step.body}
      </aside>
    </>
  );
}

type Step = { title: string; back?: ReturnType<typeof href>; body: ReactNode };

function connectionStep(range: Range, view: View, listView: View): Step {   // One connection, with Back to the list it came from. Called by Sheet when ?conn= is set
  if (!isUuid(view.sess) || !isUuid(view.conn)) return { title: "Connection", body: <p className="empty">Not a valid connection ID.</p> };
  return {
    title: `Connection ${shortId(view.conn)}`,
    back: view.list ? href(range, listView) : undefined,
    body: <ConnectionView sessionId={view.sess} connectionId={view.conn} eventPage={view.epage ?? 0} pageHref={(epage) => href(range, { ...view, epage })} />,
  };
}

async function breakdownStep(range: Range): Promise<Step> {   // "Didn't connect" with each connection once, under the category of its last error (else its last logged event); opens to the events. Called by Sheet for ?list=breakdown
  const [overview, rows] = await Promise.all([getOverview(range), getBreakdown(range)]);
  const groups = [...new Set(rows.map((row) => row.grp))];
  const from = { from: "breakdown" as const };

  return {
    title: "Didn't connect",
    body: (
      <div className="sheet-body">
        <div className="sheet-total">
          <strong>{formatNumber(overview.not_connected)}</strong>
          <span>client connections with no pipeline.connect.success</span>
          <Link href={href(range, { ...cohortView({ kind: "all", outcome: "not_connected" }), ...from })} scroll={false} className="text-link">View all {formatNumber(overview.not_connected)} connections ›</Link>
        </div>
        <p className="hint">Each connection is counted once: under the category of its last error, or of its last logged event if it logged no error. These add up to {formatNumber(overview.not_connected)}. Open a category to see the events.</p>
        <ul className="rows breakdown">
          {groups.map((grp) => {
            const inside = rows.filter((row) => row.grp === grp);
            return (
              <li key={grp}>
                <details>
                  <summary className="row">
                    <span className="row-main"><span className="breakdown-name"><span className="disclosure-arrow" aria-hidden="true">›</span>{grp}</span></span>
                    <Link href={href(range, { ...cohortView({ kind: "decided_group", group: grp, outcome: "not_connected" }), ...from })} scroll={false} className="group-count">{formatNumber(inside[0].group_total)} ›</Link>
                  </summary>
                  <ul className="texts">
                    {inside.map((row) => {
                      const [, event, code, text, level] = JSON.parse(row.key) as (string | null)[];
                      return (
                        <li key={row.key}>
                          <Link href={href(range, { ...cohortView({ kind: "decided", key: row.key, outcome: "not_connected" }), ...from })} scroll={false} className="row">
                            <span className="row-main">
                              <span className="mono">{event}</span>
                              <small>{code !== null && <span className="event-tag">code {code}</span>}{text ?? ""}</small>
                            </span>
                            <span className={`lvl lvl-${level}`}>{level}</span>
                            <strong className="row-count">{formatNumber(row.total)}</strong>
                            <span className="chevron" aria-hidden="true">›</span>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </details>
              </li>
            );
          })}
        </ul>
      </div>
    ),
  };
}

async function listStep(range: Range, view: View): Promise<Step> {   // The count and one page of the connections behind a clicked number (same WHERE as the card). Called by Sheet
  const cohort = toCohort(view);
  if (!cohort) return { title: "List", body: <p className="empty">Unknown list.</p> };
  const page = view.page ?? 0;
  const [total, rows] = await Promise.all([countCohort(range, cohort), listCohort(range, cohort, page)]);
  const text = cohort.kind === "signature" ? cohort.signature.text : null;

  return {
    title: cohortTitle(cohort),
    back: view.from === "breakdown" ? href(range, { list: "breakdown" }) : undefined,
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
              <li key={row.connection_id}>
                <Link href={href(range, { ...view, sess: row.session_id, conn: row.connection_id })} scroll={false} className="row">
                  <span className="row-main">
                    <span className="mono">{shortId(row.connection_id)}</span>
                    <small>Session {shortId(row.session_id)} · first event {formatTime(row.first_at)}</small>
                  </span>
                  <span className={`pill ${row.connected ? "ok" : "bad"}`}>{row.connected ? "Connected" : "Didn't connect"}</span>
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
