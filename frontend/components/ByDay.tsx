// ByDay.tsx: client connections per UTC day they started (newest first): how many, the share with video, and the problem endings. Used by app/page.tsx; each day's number opens its connections.

import Link from "next/link";
import { formatNumber, percent } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import { getDays, type Range } from "@backend/queries";

export default async function ByDay({ range }: { range: Range }) {   // Reads the days and lays out the table. Called by app/page.tsx
  const rows = await getDays(range);
  return (
    <table className="table card">
      <thead><tr><th>Day (UTC)</th><th>Connections</th><th>Video started</th><th>Ended by an error</th><th>Network lost</th><th>Server closed it</th></tr></thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.day}>
            <td className="mono">{row.day}</td>
            <td><Link href={href(range, cohortView({ kind: "day", day: row.day }))} prefetch={false} scroll={false} className="num-link">{formatNumber(row.connections)}</Link></td>
            <td>{percent(row.video, row.connections)}</td>
            <td className={row.ended_by_error === "0" ? "muted" : undefined}>{formatNumber(row.ended_by_error)}</td>
            <td className={row.network_lost === "0" ? "muted" : undefined}>{formatNumber(row.network_lost)}</td>
            <td className={row.server_closed === "0" ? "muted" : undefined}>{formatNumber(row.server_closed)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
