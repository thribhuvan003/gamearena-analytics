// Sheet.tsx: the side panel opened by any number: the exact connections behind it (paged), or one connection's detail. Used by app/page.tsx.

import Link from "next/link";
import type { ReactNode } from "react";
import CloseOnEscape from "./CloseOnEscape";
import ConnectionView from "./ConnectionView";
import Pager from "./Pager";
import { categoryLabel, cohortTitle, END_REASON_LABELS, formatNumber, shortId } from "@/lib/format";
import { href, hrefString, isUuid, toCohort, type View } from "@/lib/links";
import { countCohort, listCohort, PAGE_SIZE, type Range } from "@backend/queries";

export default async function Sheet({ range, view }: { range: Range; view: View }) {   // Picks the connection or the list and frames it with title, back and close. Called by app/page.tsx when the URL opens the sheet
  const listView: View = { ...view, sess: undefined, conn: undefined, epage: undefined };
  const part = view.conn ? connectionPart(range, view, listView) : await listPart(range, view);
  return (
    <>
      <CloseOnEscape href={hrefString(range)} />
      <Link href={href(range)} scroll={false} className="sheet-backdrop" aria-label="Close" />
      <aside className="sheet" role="dialog" aria-modal="true" aria-label={part.title}>
        <div className="sheet-head">
          {part.back && <Link href={part.back} prefetch={false} scroll={false} className="sheet-back">‹ Back</Link>}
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
    body: <ConnectionView sessionId={view.sess} connectionId={view.conn} eventPage={view.epage ?? 0}
      pageHref={(epage) => href(range, { ...view, epage })} connectionHref={(sess, conn) => href(range, { ...view, sess, conn, epage: 0 })} />,
  };
}

async function listPart(range: Range, view: View): Promise<SheetPart> {   // The count and one page of the connections behind a clicked number (same WHERE as the number). Called by Sheet
  const cohort = toCohort(view);
  if (!cohort) return { title: "List", body: <p className="empty">Unknown list.</p> };
  const page = view.page ?? 0;
  const [total, rows] = await Promise.all([countCohort(range, cohort), listCohort(range, cohort, page)]);
  const message = cohort.kind === "path" ? cohort.path.detail : undefined;   // a message node shows its exact message above the list

  return {
    title: cohortTitle(cohort),
    body: (
      <div className="sheet-body">
        <div className="sheet-total">
          <strong>{formatNumber(total)}</strong>
          <span>client connections</span>
          {message && <p className="signature-text mono">{message}</p>}
        </div>
        {rows.length === 0 ? <p className="empty">No client connections match.</p> : (
          <ul className="rows">
            {rows.map((row) => (
              <li key={row.connection_id}>
                <Link href={href(range, { ...view, sess: row.session_id, conn: row.connection_id })} prefetch={false} scroll={false} className="row">
                  <span className="row-main">
                    <span className="mono">{shortId(row.connection_id)}</span>
                    <small>{row.video ? "Video started" : "No video"} · {END_REASON_LABELS[row.end_reason]}{row.cause && `: ${categoryLabel(row.cause)}`}</small>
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
