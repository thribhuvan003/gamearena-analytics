// Durations.tsx: how long the connections with an error lasted, from connect to final disconnect (not how long video played). A dropdown picks the
// error type. One bar per duration, as a share of the connections with that error; hover says what a bar means, a click opens its connections.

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
    const bars = DURATIONS.map((name) => ({ name, errors: count((row) => row.type === type && row.duration === name) }));
    const most = Math.max(...bars.map((bar) => bar.errors));
    return { name: ERROR_NAMES[type], content: (
      <>
        <div className="stats">
          <div>Typical duration<b>{formatSeconds(median)}</b><small>Half of them lasted this long or less.</small></div>
          <div>Connections with this error<b>{percent(all, total)}</b><small>{formatNumber(all)} of all {formatNumber(total)} connections.</small></div>
          <div>Got the error just before the end<b>{percent(nearEnd, known)}</b><small>{formatNumber(nearEnd)} of {formatNumber(known)} got it in the last {NEAR_END_SECONDS} seconds before they disconnected.</small></div>
        </div>
        {known < all && <p className="takeaway">The bars show <b>{formatNumber(known)}</b> of the {formatNumber(all)} connections. The other {formatNumber(all - known)} have no connect or no final disconnect in the logs, so how long they lasted is not known.</p>}
        <div className="bars">
          {bars.map(({ name, errors }) => {
            const tip = `${formatNumber(errors)} ${errors === 1 ? "connection" : "connections"} lasted ${name.toLowerCase()}\nThat is ${percent(errors, known)} of the ${formatNumber(known)} ${known < all ? "shown here" : "with this error"}\nClick to see them`;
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
