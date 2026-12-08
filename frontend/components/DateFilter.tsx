// DateFilter.tsx: from/to day pickers (UTC) that pick connections by their first event. Used by app/page.tsx and app/summary/page.tsx.

import Link from "next/link";
import type { Range } from "@backend/queries";

export default function DateFilter({ range, first, last, path = "/" }: { range: Range; first: string | null; last: string | null; path?: string }) {   // A plain GET form on the given page, so the range lives in the URL. Called by app/page.tsx and app/summary/page.tsx
  return (
    <form className="date-filter" action={path} method="get">
      <label>From<input type="date" name="from" defaultValue={range.from ?? ""} min={first ?? undefined} max={last ?? undefined} /></label>
      <label>To<input type="date" name="to" defaultValue={range.to ?? ""} min={first ?? undefined} max={last ?? undefined} /></label>
      <button type="submit">Apply</button>
      {(range.from || range.to) && <Link href={path} className="reset">All data</Link>}
    </form>
  );
}
