// Durations.tsx: how long the connections with an error lasted, from connect to final disconnect (not how long video played). A dropdown picks the
// error type. One bar per duration, as a share of the connections with that error; the counts are on hover, and a bar opens its connections.

import Link from "next/link";
import Tabs from "@/components/charts/Tabs";
import { ERROR_NAMES, formatNumber, formatSeconds, percent } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import { DURATIONS, NEAR_END_SECONDS, type Durations as DurationData, type ErrorType, type Range } from "@backend/queries";
import { BAR, BAR_LIGHT } from "./colors";

export default function Durations({ range, data, types }: { range: Range; data: DurationData; types: ErrorType[] }) {   // The card. Called by app/summary/page.tsx
  const count = (isIn: (row: DurationData["counts"][number]) => boolean) => data.counts.filter(isIn).reduce((sum, row) => sum + row.connections, 0);
  const total = count(() => true);
  const tabs = types.map((type) => {
    const all = count((row) => row.type === type);
    const known = count((row) => row.type === type && row.duration !== null);   // the shares are of these
    const { median, nearEnd } = data.types.find((row) => row.type === type) ?? { median: null, nearEnd: 0 };   // no row = no known duration
    const bars = DURATIONS.map((name) => ({ name, errors: count((row) => row.type === type && row.duration === name), everyone: count((row) => row.duration === name) }));
    const most = Math.max(...bars.map((bar) => bar.errors));
    return { name: ERROR_NAMES[type], content: (
      <>
        <div className="stats">
          <div>Median connection duration<b>{formatSeconds(median)}</b><small>Half lasted this long or less.</small></div>
          <div>Error rate<b>{percent(all, total)}</b><small>{formatNumber(all)} of {formatNumber(total)} connections.</small></div>
          <div>First error near disconnection<b>{percent(nearEnd, known)}</b><small>First logged in the last {NEAR_END_SECONDS} seconds. This does not show the cause.</small></div>
        </div>
        {known < all && <p className="takeaway">The bars show <b>{formatNumber(known)}</b> of the {formatNumber(all)} connections. The other {formatNumber(all - known)} have no connect or no final disconnect in the logs, so how long they lasted is not known.</p>}
        <div className="bars">
          {bars.map(({ name, errors, everyone }) => {
            const tip = `${name}\nConnections with the error: ${formatNumber(errors)} (${percent(errors, known)} of all with it)\nAll connections this long: ${formatNumber(everyone)}\nError rate at this duration: ${percent(errors, everyone)}`;
            return (
              <Link key={name} href={href(range, cohortView({ kind: "type", type, lasted: name }))} prefetch={false} data-tip={tip} aria-label={tip}>
                <span>{name}</span>
                <i><i style={{ width: `${most ? (100 * errors) / most : 0}%`, background: errors === most ? BAR : BAR_LIGHT }} /></i>
                <b>{percent(errors, known)}</b>
              </Link>
            );
          })}
        </div>
      </>
    ) };
  });
  return (
    <section className="card panel" aria-label="Connection duration">
      <div className="panel-head">
        <h2>Connection duration</h2>
        <span className="panel-sub">How long connections with the error lasted, from connecting to the final disconnect. Not the time video played.</span>
      </div>
      <Tabs tabs={tabs} menu="Error type" />
    </section>
  );
}
