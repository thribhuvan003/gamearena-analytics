// DateFilter.tsx: from/to day pickers (UTC) that pick connections by their first event, and an organization. Used by every page.
// A plain GET form on the given page, so the range lives in the URL.

import Link from "next/link";
import { getOrganizations, type Organization, type Range } from "@backend/queries";

type Props = { range: Range; first: string | null; last: string | null; path?: string; internal?: boolean; unassigned?: boolean; organizations?: Organization[] };   // organizations: pass the page's list to skip a second read

export default async function DateFilter({ range, first, last, path = "/", internal = false, unassigned, organizations }: Props) {
  organizations ??= await getOrganizations();
  const bounds = { min: first ?? undefined, max: last ?? undefined };
  return (
    <form className="date-filter" action={path} method="get">
      <label>From<input type="date" name="from" defaultValue={range.from ?? ""} {...bounds} /></label>
      <label>To<input type="date" name="to" defaultValue={range.to ?? ""} {...bounds} /></label>
      <label>Organization
        <select name="org" defaultValue={unassigned ? "none" : range.org ?? ""}>
          <option value="">All</option>
          {unassigned !== undefined && <option value="none">No organization</option>}
          {organizations.map((org) => <option key={org.id} value={org.id}>{org.name}{org.internal ? " (internal)" : ""}{org.deleted ? " (deleted)" : ""}</option>)}
        </select>
      </label>
      {internal && <input type="hidden" name="internal" value="1" />}
      <button type="submit">Apply</button>
      {(range.from || range.to || range.org || unassigned) && <Link href={path} className="reset">All data</Link>}
    </form>
  );
}
