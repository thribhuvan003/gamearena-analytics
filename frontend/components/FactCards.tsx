// FactCards.tsx: the top of the page, only what was recorded: total with first video frame recorded or not; connections with errors by when they happened (they can overlap); disconnects. Used by app/page.tsx; every number opens its sheet.

import Link from "next/link";
import { formatNumber, PERIOD_LABELS } from "@/lib/format";
import { cohortView, href, type View } from "@/lib/links";
import { getOverview, getPeriods, PERIODS, type Range } from "@backend/queries";

export default async function FactCards({ range }: { range: Range }) {   // Reads the counts and lays out the three cards. Called by app/page.tsx
  const [o, periods] = await Promise.all([getOverview(range), getPeriods(range)]);
  const inPeriod = (period: string) => periods.find((row) => row.period === period)?.connections ?? "0";   // connections with errors in one period

  return (
    <section className="summary flow" aria-label="Client connections">
      <FactCard range={range} label="Total client connections" value={o.total} to={cohortView({ kind: "all", outcome: "all" })}
        lines={[
          { label: "First video frame recorded", value: o.first_frame, tone: "ok", to: cohortView({ kind: "frame", recorded: true, outcome: "all" }) },
          { label: "First video frame not recorded", value: o.no_first_frame, tone: "bad", to: cohortView({ kind: "frame", recorded: false, outcome: "all" }) },
        ]} />
      <FactCard range={range} label="Connections with errors, by when" note="A connection can have errors in more than one."
        lines={PERIODS.map((period) => ({ label: PERIOD_LABELS[period], value: inPeriod(period), tone: "bad", to: { list: "period_errors", period } }))} />
      <FactCard range={range} label="Disconnects"
        lines={[
          { label: "Disconnected more than once", value: o.several_disconnects, tone: "warn", to: cohortView({ kind: "disconnects", which: "several", outcome: "all" }) },
          { label: "No disconnect recorded", value: o.no_disconnect, tone: "quiet", to: cohortView({ kind: "disconnects", which: "none", outcome: "all" }) },
        ]} />
    </section>
  );
}

function FactCard({ range, label, value, to, note, lines }: { range: Range; label: string; value?: string; to?: View; note?: string; lines: { label: string; value: string; tone: string; to: View }[] }) {   // One card: a title (and its number when it has one), then its lines; every number is a link. Called by FactCards
  return (
    <div className="card summary-card errors-card">
      {value !== undefined && to ? (
        <Link href={href(range, to)} scroll={false} className="card-link">
          <span className="card-label">{label}</span>
          <strong className="card-value">{formatNumber(value)}</strong>
        </Link>
      ) : (
        <div className="card-head"><span className="card-label">{label}</span>{note && <small className="muted">{note}</small>}</div>
      )}
      <div className="split-legend">
        {lines.map((line) => (
          <Link key={line.label} href={href(range, line.to)} scroll={false} className={`legend ${line.tone}`}>
            <span>{line.label}</span><strong>{formatNumber(line.value)}</strong>
          </Link>
        ))}
      </div>
    </div>
  );
}
