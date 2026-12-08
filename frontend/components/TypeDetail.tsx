// TypeDetail.tsx: above the list of one error type: how many of its connections have no video, how many had their first error after video started, and every error they logged, as logged.
// Used by Sheet.tsx.

import { formatNumber, percent } from "@/lib/format";
import { getTypeDetail, type ErrorType, type Range } from "@backend/queries";

export default async function TypeDetail({ range, type, total }: { range: Range; type: ErrorType; total: number }) {   // The two parts. Called by Sheet.tsx
  const { after, noVideo, messages } = await getTypeDetail(range, type);
  if (total === 0) return null;
  const before = total - after - noVideo;
  return (
    <>
      <p className="takeaway">No video <b>{formatNumber(noVideo)}</b> ({percent(noVideo, total)}) · error after video started <b>{formatNumber(after)}</b> ({percent(after, total)}){before > 0 && <> · error before video started <b>{formatNumber(before)}</b> ({percent(before, total)})</>}</p>
      <h3 className="sheet-h3">Errors these connections logged <span className="muted">and how many logged each</span></h3>
      <ul className="rows">
        {messages.map(({ text, connections }) => (
          <li key={text} className="row"><span className="row-main mono error-text">{text}</span><b>{formatNumber(connections)}</b></li>
        ))}
      </ul>
      <h3 className="sheet-h3">Connections</h3>
    </>
  );
}
