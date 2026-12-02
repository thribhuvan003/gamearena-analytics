// Causes.tsx: connections that ended because of an error, by which error (its category), with how many of them had video. Used by app/page.tsx; every number opens its connections.

import Link from "next/link";
import { categoryLabel, formatNumber } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import { getCauses, type Range } from "@backend/queries";

export default async function Causes({ range }: { range: Range }) {   // Reads the causes and lays out the table. Called by app/page.tsx
  const rows = await getCauses(range);
  if (rows.length === 0) return <p className="empty">No connection ended because of an error.</p>;
  return (
    <table className="table card">
      <thead><tr><th>Error that ended it</th><th>Connections</th><th>Of them, after video started</th></tr></thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.cause}>
            <td>{categoryLabel(row.cause)}</td>
            <td><Link href={href(range, cohortView({ kind: "cause", cause: row.cause }))} prefetch={false} scroll={false} className="num-link bad">{formatNumber(row.connections)}</Link></td>
            <td>{row.after_video === "0" ? "0" : <Link href={href(range, cohortView({ kind: "cause", cause: row.cause, afterVideo: true }))} prefetch={false} scroll={false} className="num-link">{formatNumber(row.after_video)}</Link>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
