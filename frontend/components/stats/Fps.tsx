// Fps.tsx: the "How smooth are streams?" card of /stats: judged connections by the range of their mean FPS.

import Link from "next/link";
import { BAR, BAR_LIGHT } from "@/components/summary/colors";
import { formatNumber, percent, STATS_FACT_LABELS } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import type { Range, StatsFact } from "@backend/queries";
import { FPS_RANGES, MIN_READINGS } from "@backend/stats_limits";

export default function Fps({ range, facts }: { range: Range; facts: Record<StatsFact, number> }) {   // The card
  const most = Math.max(...FPS_RANGES.map(({ fact }) => facts[fact]));
  return (
    <section className="card panel" aria-label="How smooth are streams?">
      <div className="panel-head">
        <h2>How smooth are streams?</h2>
        <span className="panel-sub">Connections with {MIN_READINGS}+ s of measured video, by their mean FPS.</span>
      </div>
      <div className="bars fps-ranges">
        {FPS_RANGES.map(({ fact }) => (
          <Link key={fact} href={href(range, cohortView({ kind: "stats", fact }))} prefetch={false}>
            <span>{STATS_FACT_LABELS[fact]}</span>
            <i><i style={{ width: `${most ? (100 * facts[fact]) / most : 0}%`, background: facts[fact] === most ? BAR : BAR_LIGHT }} /></i>
            <b>{formatNumber(facts[fact])}</b>
            <span className="muted">{percent(facts[fact], facts.measured)}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}
