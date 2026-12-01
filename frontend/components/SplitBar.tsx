// SplitBar.tsx: a thin green/red bar showing connected vs didn't connect. Used by SummaryCards.tsx and ErrorCategories.tsx.

import { formatNumber, share } from "@/lib/format";

export default function SplitBar({ connected, notConnected, total }: { connected: string; notConnected: string; total: string }) {   // Green = connected share, red = didn't connect share of total. Called by SummaryCards and ErrorCategories
  return (
    <div className="split-bar" role="img" aria-label={`${formatNumber(connected)} connected, ${formatNumber(notConnected)} didn't connect`}>
      <span className="split-ok" style={{ width: `${share(connected, total)}%` }} />
      <span className="split-bad" style={{ width: `${share(notConnected, total)}%` }} />
    </div>
  );
}
