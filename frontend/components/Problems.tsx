// Problems.tsx: every client warning and error, by category (from pipeline/rules.py), with how many happened before video, during video, after the end, or with no connection ID; each category opens to its exact signatures. Used by app/page.tsx; connection numbers open their connections.

import Link from "next/link";
import { categoryLabel, formatNumber } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import { getCategories, getSignatures, type CategoryRow, type Range } from "@backend/queries";

export default async function Problems({ range }: { range: Range }) {   // Reads categories and signatures and lays out the expandable table. Called by app/page.tsx
  const [categories, signatures] = await Promise.all([getCategories(range), getSignatures(range)]);
  return (
    <div className="card problems">
      <div className="problem-row problem-head">
        <span>Category · signature</span><span>Before video</span><span>During video</span><span>After the end</span><span>No connection ID</span><span>Connections</span>
      </div>
      {categories.map((category) => (
        <details key={category.category}>
          <summary className="problem-row">
            <span className="breakdown-name"><span className="disclosure-arrow" aria-hidden="true">›</span>{categoryLabel(category.category)}</span>
            <Counts row={category} />
            <Connections range={range} row={category} category={category.category} />
          </summary>
          {signatures.filter((row) => row.category === category.category).map((row) => (
            <div key={row.signature} className="problem-row signature-row">
              <span className="mono">{row.signature}</span>
              <Counts row={row} />
              <Connections range={range} row={row} category={category.category} signature={row.signature} />
            </div>
          ))}
        </details>
      ))}
    </div>
  );
}

function Counts({ row }: { row: CategoryRow }) {   // The four per-period event counts of a row. Called by Problems
  return <>{[row.before_video, row.during_video, row.after_end, row.no_connection].map((n, i) => <span key={i} className={n === "0" ? "muted" : undefined}>{formatNumber(n)}</span>)}</>;
}

function Connections({ range, row, category, signature }: { range: Range; row: CategoryRow; category: string; signature?: string }) {   // The row's distinct connections as a link to them (events with no connection ID have none). Called by Problems
  return row.connections === "0" ? <span className="muted">0</span>
    : <Link href={href(range, cohortView({ kind: "category", category, signature }))} prefetch={false} scroll={false} className="num-link">{formatNumber(row.connections)}</Link>;
}
