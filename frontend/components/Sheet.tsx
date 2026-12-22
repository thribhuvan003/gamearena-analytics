// Sheet.tsx: the side panel opened by any number: the exact connections behind it (paged), or one connection from that list.

import Link from "next/link";
import type { ReactNode } from "react";
import CloseOnEscape from "./CloseOnEscape";
import ConnectionView from "./ConnectionView";
import Pager from "./Pager";
import TypeDetail from "./TypeDetail";
import { cohortTitle, END_LABELS, formatClock, formatNumber, formatSeconds, OUTCOME_LABELS, shortId } from "@/lib/format";
import { href, hrefString, isUuid, toCohort, type Href, type View } from "@/lib/links";
import { countCohort, countHostSessions, listCohort, listHostSessions, PAGE_SIZE, type Range, type SessionCohort } from "@backend/queries";

export default async function Sheet({ range, view }: { range: Range; view: View }) {   // Frames the list or connection with title, back and close
  const part = view.conn ? connectionPart(range, view) : await listPart(range, view);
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

type SheetPart = { title: string; back?: Href; body: ReactNode };

function connectionPart(range: Range, view: View): SheetPart {   // One connection, with Back to the list it came from
  if (!isUuid(view.sess) || !isUuid(view.conn)) return { title: "Connection", body: <p className="empty">Not a valid connection ID.</p> };
  return {
    title: `Connection ${shortId(view.conn)}`,
    back: view.list ? href(range, { ...view, sess: undefined, conn: undefined, epage: undefined }) : undefined,
    body: <ConnectionView sessionId={view.sess} connectionId={view.conn} eventPage={view.epage}
      pageHref={(epage) => href(range, { ...view, epage })} />,
  };
}

async function listPart(range: Range, view: View): Promise<SheetPart> {   // The connections behind a clicked number (same WHERE as the number)
  const cohort = toCohort(view);
  if (!cohort) return { title: "List", body: <p className="empty">Unknown list.</p> };
  if (cohort.kind === "session" && view.host) return hostPart(range, view, cohort);
  const page = view.page ?? 0;
  const [total, rows] = await Promise.all([countCohort(range, cohort), listCohort(range, cohort, page)]);
  const items = rows.map((row) => ({
    id: row.connection_id,
    link: href(range, { ...view, sess: row.session_id, conn: row.connection_id }),
    detail: <>{OUTCOME_LABELS[row.outcome]} · connected for {formatSeconds(row.seconds)}{Number(row.error_count) > 0 && ` · ${formatNumber(row.error_count)} ${row.error_count === "1" ? "error" : "errors"} logged`}</>,
  }));
  return {
    title: cohortTitle(cohort),
    back: cohort.kind === "session" && cohort.sessionId ? href(range, { ...view, sid: undefined, page: view.hostPage, hostPage: undefined, host: "1" }) : undefined,
    body: (
      <ListBody range={range} view={view} page={page} total={total} noun="client connections" items={items}>
        {cohort.kind === "type" && !cohort.group && !cohort.lasted && <TypeDetail range={range} type={cohort.type} total={Number(total)} message={cohort.message} />}
      </ListBody>
    ),
  };
}

async function hostPart(range: Range, view: View, cohort: SessionCohort): Promise<SheetPart> {   // The host sessions of a /clients number
  const page = view.page ?? 0;
  const [total, rows] = await Promise.all([countHostSessions(range, cohort), listHostSessions(range, cohort, page)]);
  const items = rows.map((row) => ({
    id: row.session_id,
    link: href(range, { ...view, host: undefined, sid: row.session_id, hostPage: view.page, page: undefined }),
    detail: <>{formatClock(row.started_at)} · {row.ended_at === null ? "Not ended" : `${formatSeconds(row.seconds)} · ${END_LABELS[row.host_end_reason]}`} · {formatNumber(row.connections)} {row.connections === "1" ? "connection" : "connections"}</>,
  }));
  return {
    title: cohortTitle(cohort).replace("Connections of s", "S").replace("Connections of ended", "Ended"),
    body: <ListBody range={range} view={view} page={page} total={total} noun="sessions" items={items} />,
  };
}

type Item = { id: string; link: Href; detail: ReactNode };

function ListBody({ range, view, page, total, noun, items, children }: { range: Range; view: View; page: number; total: string; noun: string; items: Item[]; children?: ReactNode }) {   // The count, one page of rows and the pager
  return (
    <div className="sheet-body">
      <div className="sheet-total"><strong>{formatNumber(total)}</strong><span>{noun}</span></div>
      {children}
      {items.length === 0 ? <p className="empty">No {noun} match.</p> : (
        <ul className="rows">
          {items.map((item) => (
            <li key={item.id}>
              <Link href={item.link} prefetch={false} scroll={false} className="row">
                <span className="row-main">
                  <span className="mono">{shortId(item.id)}</span>
                  <small>{item.detail}</small>
                </span>
                <span className="chevron" aria-hidden="true">›</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Pager page={page} size={PAGE_SIZE} shown={items.length} total={Number(total)} pageHref={(to) => href(range, { ...view, page: to })} />
    </div>
  );
}
