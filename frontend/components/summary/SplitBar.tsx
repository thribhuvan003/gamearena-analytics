// SplitBar.tsx: one bar in parts that make up a whole, each with its count and share below; a part opens its connections.
// Used by Health.tsx.

import Link from "next/link";
import { formatNumber, percent } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import type { Cohort, Range } from "@backend/queries";

export type Part = { name: string; value: number; color: string; cohort: Cohort };

export default function SplitBar({ range, parts }: { range: Range; parts: Part[] }) {   // The bar and its counts. Called by Health.tsx
  const whole = parts.reduce((sum, part) => sum + part.value, 0);
  return (
    <div className="split">
      <div className="split-bar" aria-hidden="true">
        {parts.map(({ name, value, color }) => value > 0 && <span key={name} style={{ flex: value, background: color }} />)}
      </div>
      <div className="split-key">
        {parts.map(({ name, value, color, cohort }) => (
          <Link key={name} href={href(range, cohortView(cohort))} prefetch={false}>
            <i style={{ background: color }} />{name} <b>{formatNumber(value)}</b> ({percent(value, whole)})
          </Link>
        ))}
      </div>
    </div>
  );
}
