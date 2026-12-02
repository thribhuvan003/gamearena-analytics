// Pager.tsx: "1–50 of 1,279" with Previous / Next links. Used by Sheet.tsx (connection lists) and ConnectionView.tsx (event timeline).

import Link from "next/link";
import { formatNumber } from "@/lib/format";
import type { href } from "@/lib/links";

export default function Pager({ page, size, shown, total, pageHref }: { page: number; size: number; shown: number; total: number; pageHref: (page: number) => ReturnType<typeof href> }) {   // The range shown and links to the neighbouring pages. Called by Sheet and ConnectionView
  const last = Math.max(0, Math.ceil(total / size) - 1);
  if (total <= size && page === 0) return null;
  const from = page * size;
  return (
    <nav className="pager" aria-label="Pages">
      <span>{shown > 0 ? `${formatNumber(from + 1)}–${formatNumber(from + shown)}` : "0"} of {formatNumber(total)}</span>
      <span className="pager-links">
        {page > 0 ? <Link href={pageHref(Math.min(page - 1, last))} prefetch={false} scroll={false}>‹ Previous</Link> : <span className="muted">‹ Previous</span>}
        {page < last ? <Link href={pageHref(page + 1)} prefetch={false} scroll={false}>Next ›</Link> : <span className="muted">Next ›</span>}
      </span>
    </nav>
  );
}
