// TypeDetail.tsx: above the list of one error type: how many of its connections have no video, how many had their first error after video started, and every error they logged, as logged.
// Each error opens only the connections that logged it (shown as a chip that removes the filter). Used by Sheet.tsx.

import Link from "next/link";
import { formatNumber, percent } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import { getTypeDetail, type ErrorType, type Range } from "@backend/queries";

export default async function TypeDetail({ range, type, total, message }: { range: Range; type: ErrorType; total: number; message?: string }) {   // The two parts; message = the error the list is filtered to
  const { after, noVideo, messages } = await getTypeDetail(range, type);
  if (total === 0) return null;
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
