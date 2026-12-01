// SummaryCards.tsx: the four headline cards (total, connected, didn't connect split into logged an error / no error logged, with errors). Used by app/page.tsx; each number opens its drill-down.

import Link from "next/link";
import SplitBar from "./SplitBar";
import { formatNumber } from "@/lib/format";
import { cohortView, href, type View } from "@/lib/links";
import { getOverview, type Range } from "@backend/queries";

export default async function SummaryCards({ range }: { range: Range }) {   // Reads the overview counts and lays out the four cards. Called by app/page.tsx
  const o = await getOverview(range);
  return (
    <section className="summary" aria-label="Client connection summary">
      <Card range={range} to={cohortView({ kind: "all", outcome: "all" })} label="Total client connections" value={o.total} />
      <Card range={range} to={cohortView({ kind: "all", outcome: "connected" })} label="Successful" value={o.connected} tone="ok" />
      <div className="card summary-card errors-card">
        <Link href={href(range, { list: "breakdown" })} scroll={false} className="card-link">
          <span className="card-label"><i className="dot bad" aria-hidden="true" />Didn&apos;t connect</span>
          <strong className="card-value">{formatNumber(o.not_connected)}</strong>
        </Link>
        <div className="split-legend">
          <Link href={href(range, { list: "breakdown", logged: "error", out: "not_connected" })} scroll={false} className="legend bad">
            <span>Logged an error</span><strong>{formatNumber(o.errors_not_connected)}</strong>
          </Link>
          <Link href={href(range, { list: "breakdown", logged: "none" })} scroll={false} className="legend quiet">
            <span>No error logged</span><strong>{formatNumber(o.no_errors_not_connected)}</strong>
          </Link>
        </div>
      </div>
      <div className="card summary-card errors-card">
        <Link href={href(range, { list: "breakdown", logged: "error" })} scroll={false} className="card-link">
          <span className="card-label">With errors</span>
          <strong className="card-value">{formatNumber(o.with_errors)}</strong>
        </Link>
        <SplitBar connected={o.errors_connected} notConnected={o.errors_not_connected} total={o.with_errors} />
        <div className="split-legend">
          <Link href={href(range, { list: "breakdown", logged: "error", out: "connected" })} scroll={false} className="legend ok">
            <span>Connected despite errors</span><strong>{formatNumber(o.errors_connected)}</strong>
          </Link>
          <Link href={href(range, { list: "breakdown", logged: "error", out: "not_connected" })} scroll={false} className="legend bad">
            <span>Didn&apos;t connect, with errors</span><strong>{formatNumber(o.errors_not_connected)}</strong>
          </Link>
        </div>
      </div>
    </section>
  );
}

function Card({ range, to, label, value, tone }: { range: Range; to: View; label: string; value: string; tone?: "ok" | "bad" }) {   // One headline number as a link to its connections. Called by SummaryCards
  return (
    <Link href={href(range, to)} scroll={false} className="card summary-card card-link">
      <span className="card-label">{tone && <i className={`dot ${tone}`} aria-hidden="true" />}{label}</span>
      <strong className="card-value">{formatNumber(value)}</strong>
    </Link>
  );
}
