// Freshness.tsx: how new the numbers are: the newest telemetry in them and when the pipeline last finished. Says so when its latest round did not finish.
// Used by app/page.tsx and app/summary/page.tsx.

import { formatClock } from "@/lib/format";
import { getFreshness } from "@backend/queries";

const toMinute = (time: Date) => `${formatClock(time).slice(0, 16)} UTC`;

export default async function Freshness() {
  const { dataUntil, latest, lastOk } = await getFreshness();
  return (
    <>
      <p className="subtitle">
        {dataUntil ? `Data until ${toMinute(dataUntil)}` : "No data yet"} · {lastOk?.finished_at ? `pipeline last finished ${toMinute(lastOk.finished_at)}` : "the pipeline has not finished a run yet"}
      </p>
      {latest?.status === "running" && <p className="note" role="status">The latest pipeline round has not finished: it is still running, or it stopped. Numbers may be incomplete until a round finishes.</p>}
      {latest?.status === "failed" && <p className="note" role="status">The latest pipeline round failed{latest.error ? ` (${latest.error})` : ""}. Numbers may be incomplete until a round finishes.</p>}
    </>
  );
}
