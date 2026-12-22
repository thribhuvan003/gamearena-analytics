// TypeDetail.tsx: above one error type's list: how many had no video or an error after video, and every error they logged, as logged.
// Each error filters the list to the connections that logged it; the chip removes the filter.

import Link from "next/link";
import { formatNumber, percent } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import { getTypeDetail, type ErrorType, type Range } from "@backend/queries";

export default async function TypeDetail({ range, type, total, message }: { range: Range; type: ErrorType; total: number; message?: string }) {   // message = the error the list is filtered to
  if (total === 0) return null;
  const { after, noVideo, messages } = await getTypeDetail(range, type);
  const before = total - after - noVideo;
  const open = (text?: string) => href(range, cohortView({ kind: "type", type, message: text }));
  return (
    <>
      {message === undefined && <p className="takeaway">No video <b>{formatNumber(noVideo)}</b> ({percent(noVideo, total)}) · error after video started <b>{formatNumber(after)}</b> ({percent(after, total)}){before > 0 && <> · error before video started <b>{formatNumber(before)}</b> ({percent(before, total)})</>}</p>}
      <h3 className="sheet-h3">Errors these connections logged <span className="muted">and how many logged each · click one to list only those</span></h3>
      <ul className="rows">
        {messages.map(({ text, connections }) => (
          <li key={text} className={text === message ? "row on" : "row"}>
            <Link href={open(text)} prefetch={false} scroll={false} className="row-main mono error-text">{text}</Link><b>{formatNumber(connections)}</b>
          </li>
        ))}
      </ul>
      <h3 className="sheet-h3">Connections</h3>
      {message !== undefined && <Link href={open()} prefetch={false} scroll={false} className="chip" aria-label="Remove this filter"><span className="mono">{message}</span>✕</Link>}
    </>
  );
}
