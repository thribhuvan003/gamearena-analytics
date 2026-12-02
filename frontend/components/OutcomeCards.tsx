// OutcomeCards.tsx: the top of the page: total client connections (and rejoins), then video started and no video, each split by how the connections ended (the lines add up to the card). Used by app/page.tsx; every number opens its connections.

import Link from "next/link";
import { END_REASON_LABELS, formatNumber, percent } from "@/lib/format";
import { cohortView, href, type View } from "@/lib/links";
import { END_REASONS, getEndings, getOverview, type EndReason, type Range } from "@backend/queries";

// The dot colour of each ending: normal ends quiet, problem ends warm, errors red.
const TONES: Record<EndReason, string> = {
  client_closed: "quiet", host_left: "quiet", no_end_recorded: "quiet",
  client_vanished: "warn", network_lost: "warn", server_closed: "warn", error: "bad",
};

export default async function OutcomeCards({ range }: { range: Range }) {   // Reads the totals and endings and lays out the three cards. Called by app/page.tsx
  const [o, endings] = await Promise.all([getOverview(range), getEndings(range)]);
  const lines = (video: boolean) => END_REASONS   // one card's ending lines, in the fixed order, leaving out endings with no connections
    .map((reason) => ({ reason, value: endings.find((row) => row.video === video && row.end_reason === reason)?.connections ?? "0" }))
    .filter((line) => line.value !== "0")
    .map((line) => ({ label: END_REASON_LABELS[line.reason], value: line.value, tone: TONES[line.reason], to: cohortView({ kind: "video", started: video, reason: line.reason }) }));

  return (
    <section className="summary flow" aria-label="Client connections">
      <Card range={range} label="Client connections" value={o.total} to={cohortView({ kind: "all" })}
        lines={[{ label: "Rejoins (started right after another one ended)", value: o.rejoins, tone: "quiet", to: cohortView({ kind: "rejoin" }) }]} />
      <Card range={range} label={`Video started · ${percent(o.video, o.total)}`} value={o.video} to={cohortView({ kind: "video", started: true })} lines={lines(true)} />
      <Card range={range} label={`No video · ${percent(o.no_video, o.total)}`} value={o.no_video} to={cohortView({ kind: "video", started: false })} lines={lines(false)} />
    </section>
  );
}

function Card({ range, label, value, to, lines }: { range: Range; label: string; value: string; to: View; lines: { label: string; value: string; tone: string; to: View }[] }) {   // One card: its number, then its lines; every number is a link. Called by OutcomeCards
  return (
    <div className="card summary-card errors-card">
      <Link href={href(range, to)} prefetch={false} scroll={false} className="card-link">
        <span className="card-label">{label}</span>
        <strong className="card-value">{formatNumber(value)}</strong>
      </Link>
      <div className="split-legend">
        {lines.map((line) => (
          <Link key={line.label} href={href(range, line.to)} prefetch={false} scroll={false} className={`legend ${line.tone}`}>
            <span>{line.label}</span><strong>{formatNumber(line.value)}</strong>
          </Link>
        ))}
      </div>
    </div>
  );
}
