// DateFilter.tsx: from/to day pickers (UTC) that pick connections by their first event. Used by app/page.tsx.

import Link from "next/link";
import type { Range } from "@backend/queries";

export default function DateFilter({ range, first, last }: { range: Range; first: string | null; last: string | null }) {   // A plain GET form, so the range lives in the URL. Called by app/page.tsx
  return (
    <form className="date-filter" action="/" method="get">
      <label>From<input type="date" name="from" defaultValue={range.from ?? ""} min={first ?? undefined} max={last ?? undefined} /></label>
      <label>To<input type="date" name="to" defaultValue={range.to ?? ""} min={first ?? undefined} max={last ?? undefined} /></label>
      <button type="submit">Apply</button>
      {(range.from || range.to) && <Link href="/" className="reset">All data</Link>}
    </form>
  );
}
