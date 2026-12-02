// Patterns.tsx: the 20 most common problem patterns (the warn/error categories a connection logged, in first-seen order, up to its end). Used by app/page.tsx; every number opens its connections.

import Link from "next/link";
import { formatNumber, patternLabel } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import { getPatterns, type Range } from "@backend/queries";

export default async function Patterns({ range }: { range: Range }) {   // Reads the patterns and lays out the table. Called by app/page.tsx
  const rows = await getPatterns(range);
  return (
    <table className="table card">
      <thead><tr><th>Problems logged, in order</th><th>Connections</th><th>Of them, with video</th></tr></thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.pattern}>
            <td className={row.pattern === "" ? "muted" : undefined}>{patternLabel(row.pattern)}</td>
            <td><Link href={href(range, cohortView({ kind: "pattern", pattern: row.pattern }))} prefetch={false} scroll={false} className="num-link">{formatNumber(row.connections)}</Link></td>
            <td>{formatNumber(row.with_video)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
