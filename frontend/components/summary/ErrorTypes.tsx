// ErrorTypes.tsx: what is going wrong: one tile per error type, most connections first, with its plain and its logged name. Each connection
// is in exactly one tile (ERROR_TYPES in backend/queries.ts), so the tiles add up to the first card. A tile opens its connections.

import Link from "next/link";
import { ERROR_NAMES, formatNumber, percent } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import type { ErrorType, Range } from "@backend/queries";

type TypeCount = { type: ErrorType; connections: number };

export default function ErrorTypes({ range, types, errors, total }: { range: Range; types: TypeCount[]; errors: number; total: number }) {   // The tiles; errors = all connections with an error, total = all connections. Called by app/summary/page.tsx
  return (
    <section className="error-types" aria-label="Error types">
      <div className="panel-head">
        <h2>Error types</h2>
        <span className="panel-sub">The {formatNumber(errors)} connections with an error, each counted once, by priority: WebRTC, ICE, WebSocket, other. This is not a confirmed cause. Percentages are rounded, so their sum can be slightly off.</span>
      </div>
      <div className="tiles">
        {types.map(({ type, connections }) => (
          <Link key={type} href={href(range, cohortView({ kind: "type", type }))} prefetch={false} className="card tile">
            <span className="tile-label">{ERROR_NAMES[type]}</span>
            <span className="tile-logged">{type === "other errors" ? "all other logged errors" : type}</span>
            <span className="tile-value">{formatNumber(connections)}</span>
            <span className="tile-count">{percent(connections, total)} of all connections</span>
          </Link>
        ))}
      </div>
    </section>
  );
}
