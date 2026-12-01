// Sheet.tsx: the side panel opened by any number: a flow step's issues, the exact connections behind a number (paged), or one connection's detail. Used by app/page.tsx.

import Link from "next/link";
import type { ReactNode } from "react";
import CloseOnEscape from "./CloseOnEscape";
import ConnectionView from "./ConnectionView";
import { inStep } from "./FlowCards";
import Pager from "./Pager";
import { cohortTitle, flowTitle, formatNumber, shortId, STEP_LABELS } from "@/lib/format";
import { cohortView, href, hrefString, isUuid, toCohort, type View } from "@/lib/links";
import { countCohort, getFlow, listCohort, PAGE_SIZE, type FlowRow, type Range, type Step } from "@backend/queries";

export default async function Sheet({ range, view }: { range: Range; view: View }) {   // Picks the connection, the step or the list and frames it with title, back and close. Called by app/page.tsx when the URL opens the sheet
  const listView: View = { list: view.list, out: view.out, cat: view.cat, ev: view.ev, code: view.code, text: view.text, key: view.key, step: view.step, issue: view.issue, row: view.row, from: view.from, page: view.page };
  const part = view.conn ? connectionPart(range, view, listView)
    : view.list === "step" && view.step ? await stepPart(range, view.step)
    : await listPart(range, view);
  return (
    <>
      <CloseOnEscape href={hrefString(range)} />
      <Link href={href(range)} scroll={false} className="sheet-backdrop" aria-label="Close" />
      <aside className="sheet" role="dialog" aria-modal="true" aria-label={part.title}>
        <div className="sheet-head">
          {part.back && <Link href={part.back} scroll={false} className="sheet-back">‹ Back</Link>}
          <h2>{part.title}</h2>
          <Link href={href(range)} scroll={false} className="sheet-close" aria-label="Close">✕</Link>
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

async function stepPart(range: Range, step: Step): Promise<SheetPart> {   // A flow step's connections, each once under the most serious thing it logged, by issue then event, code, stage and text; adds up to the step. Called by Sheet for ?list=step
  const rows = (await getFlow(range)).filter((row) => inStep(row, step));
  const total = rows.reduce((sum, row) => sum + Number(row.total), 0);
  const issues = new Map<string, FlowRow[]>();
  for (const row of rows) issues.set(row.issue, [...(issues.get(row.issue) ?? []), row]);
  const sized = [...issues].map(([issue, list]) => ({ issue, list, total: list.reduce((sum, row) => sum + Number(row.total), 0) })).sort((a, b) => b.total - a.total);
  const when = step === "video" || step.startsWith("video/") ? "after its first video frame" : "before any video";
  const from = { from: "step" as const };

  return {
    title: flowTitle(step),
    body: (
      <div className="sheet-body">
        <div className="sheet-total">
          <strong>{formatNumber(total)}</strong>
          <span>client connections</span>
          <Link href={href(range, { ...cohortView({ kind: "flow", step, outcome: "all" }), ...from })} scroll={false} className="text-link">View all {formatNumber(total)} connections ›</Link>
        </div>
        <p className="hint">Each connection is counted once, under the most serious thing it logged {when}, shown with that event&apos;s code, stage and text. These add up to {formatNumber(total)}. This is what was recorded, not a cause. Events the server or host logged after the final disconnect don&apos;t count.</p>
        <ul className="rows breakdown">
          {sized.map(({ issue, list, total: issueTotal }) => (
            <li key={issue}>
              <details>
                <summary className="row">
                  <span className="row-main"><span className="breakdown-name"><span className="disclosure-arrow" aria-hidden="true">›</span>{issue}</span></span>
                  <Link href={href(range, { ...cohortView({ kind: "flow", step, issue, outcome: "all" }), ...from })} scroll={false} className="group-count">{formatNumber(issueTotal)} ›</Link>
                </summary>
                <ul className="texts">
                  {list.map((row) => {
                    const key = JSON.stringify([row.issue_event, row.issue_code, row.issue_text, row.issue_stage]);
                    return (
                      <li key={key}>
                        <Link href={href(range, { ...cohortView({ kind: "flow", step, issue, row: key, outcome: "all" }), ...from })} scroll={false} className="row">
                          <span className="row-main">
                            <span className="mono">{row.issue_event ?? "No error or warning was logged"}</span>
                            <small>{row.issue_code !== null && <span className="event-tag">code {row.issue_code}</span>}{row.issue_stage !== null && <span className="event-tag">stage {row.issue_stage}</span>}{row.issue_text ?? ""}</small>
                          </span>
                          <strong className="row-count">{formatNumber(row.total)}</strong>
                          <span className="chevron" aria-hidden="true">›</span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </details>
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
  const text = cohort.kind === "signature" ? cohort.signature.text : cohort.kind === "flow" && cohort.row ? (JSON.parse(cohort.row) as (string | null)[])[2] : null;

  return {
    title: cohortTitle(cohort),
    back: view.from === "step" && view.step ? href(range, { list: "step", step: view.step }) : undefined,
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
                    <small>{STEP_LABELS[(row.reached === "video" ? `video/${row.video_end}` : row.reached) as Step]} · {row.issue}{row.issue_event && ` — ${row.issue_event}`}</small>
                  </span>
                  <span className={`pill ${row.reached === "video" ? "ok" : "bad"}`}>{row.reached === "video" ? "Video started" : "No video"}</span>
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
