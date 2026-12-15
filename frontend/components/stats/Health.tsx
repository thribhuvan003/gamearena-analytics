// Health.tsx: the "Is streaming healthy?" card of /stats: the period's headline numbers, each against the period just before it.

import Link from "next/link";
import { formatNumber, formatReading, formatShortDay, percent } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import type { Health as Numbers, Range, Stats, StatsFact } from "@backend/queries";
import { LOW_FPS, LOW_RUN, LOW_SHARE, MIN_GROUP, MIN_READINGS } from "@backend/stats_limits";

const HEADLINES: { name: string; fact: StatsFact; value: (numbers: Numbers) => string }[] = [
  { name: "Connections with low FPS", fact: "low_fps", value: ({ low_fps, judged }) => percent(low_fps, judged) },
  { name: "Typical FPS", fact: "measured", value: ({ fps }) => formatReading(fps) },
  { name: "Typical latency (raw)", fact: "measured", value: ({ latency }) => formatReading(latency) },
  { name: "Worst-10% latency (raw)", fact: "measured", value: ({ worst_latency }) => formatReading(worst_latency) },
];

export default function Health({ range, current, previous }: { range: Range; current: Numbers; previous: Stats["previous"] }) {   // The card
  const open = (at: Range, fact: StatsFact, text: string) => <Link href={href(at, cohortView({ kind: "stats", fact }))} prefetch={false} className="num-link">{text}</Link>;
  const before = previous && `${formatShortDay(previous.range.from!)} – ${formatShortDay(previous.range.to!)}`;
  return (
    <section className="card panel" aria-label="Is streaming healthy?">
      <div className="panel-head">
        <h2>Is streaming healthy?</h2>
        <span className="panel-sub">Across {open(range, "measured", formatNumber(current.judged))} connections with {MIN_READINGS}+ s of measured video. Typical = the middle connection; worst 10% = the connection worse than 9 in 10.</span>
      </div>
      <div className={current.judged < MIN_GROUP ? "stats headline faint" : "stats headline"}>
        {HEADLINES.map(({ name, fact, value }) => (
          <div key={name}>
            {name}
            <b>{open(range, fact, value(current))}</b>
            {fact === "low_fps" && <small>{open(range, "low_fps", formatNumber(current.low_fps))} connections</small>}
            {previous && <small>{previous.health.judged < MIN_GROUP ? `${before}: too little data` : <>was {open(previous.range, fact, value(previous.health))} in {before}</>}</small>}
          </div>
        ))}
      </div>
      <details>
        <summary>How is low FPS decided?</summary>
        <p className="note">
          A reading is low below {LOW_FPS} FPS. A connection has low FPS when {100 * LOW_SHARE}% of its readings are low, or {LOW_RUN} low readings come in a row.
          Only readings from the first video frame to the disconnect count, and a connection needs at least {MIN_READINGS} of them. Experimental, not a product standard.
        </p>
      </details>
    </section>
  );
}
