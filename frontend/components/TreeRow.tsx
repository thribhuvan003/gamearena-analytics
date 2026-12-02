// TreeRow.tsx: one row of the outcome tree (a label, its share of all connections when given, and the count that opens its list), and
// the dropdown that opens a row to the rows under it.
// Used by Outcomes.tsx and ErrorFamilies.tsx.

import Link from "next/link";
import type { ReactNode } from "react";
import { formatNumber, percent } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import type { Cohort, Range } from "@backend/queries";

type Props = { range: Range; label: ReactNode; tone: string; count: string; whole?: string; cohort: Cohort; depth: number };

export default function TreeRow({ range, label, tone, count, whole, cohort, depth }: Props) {   // The row, indented by its depth in the tree. Called by Outcomes and ErrorFamilies
  return (
    <span className={`tree-row ${depth === 0 ? "tree-top" : ""}`} style={{ paddingLeft: `${18 + depth * 22}px` }}>
      <span className="tree-label"><i className={`dot ${tone}`} aria-hidden="true" />{label}</span>
      <span className="muted">{whole === undefined ? "" : percent(count, whole)}</span>
      <Link href={href(range, cohortView(cohort))} prefetch={false} scroll={false} className={`num-link ${tone === "bad" ? "bad" : ""}`}>{formatNumber(count)}</Link>
    </span>
  );
}

export function Dropdown({ row, children }: { row: ReactNode; children: ReactNode }) {   // A row that opens to the rows under it; closed until clicked. Called by Outcomes and ErrorFamilies
  return (
    <details>
      <summary>{row}</summary>
      {children}
    </details>
  );
}
