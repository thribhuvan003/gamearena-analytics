// SplitBar.tsx: one bar in two parts that make up a whole, each with its count and share below; a part opens its connections.
// Used by Health.tsx.

import Link from "next/link";
import { formatNumber, percent } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import type { Cohort, Range } from "@backend/queries";

type Part = { name: string; value: number; color: string; cohort: Cohort };

export default function SplitBar({ range, parts }: { range: Range; parts: [Part, Part] }) {   // The bar and its two counts. Called by Health.tsx
  const whole = parts[0].value + parts[1].value;
  return (
    <div className="two-parts">
      <div className="two-parts-bar" aria-hidden="true">
        {parts.map(({ name, value, color }) => value > 0 && <span key={name} style={{ flex: value, background: color }} />)}
      </div>
      <div className="two-parts-key">
        {parts.map(({ name, value, color, cohort }) => (
          <Link key={name} href={href(range, cohortView(cohort))} prefetch={false}>
            <i style={{ background: color }} />{name} <b>{formatNumber(value)}</b> ({percent(value, whole)})
          </Link>
        ))}
      </div>
    </div>
  );
}
