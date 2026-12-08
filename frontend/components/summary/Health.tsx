// Health.tsx: the first card of /summary: all client connections, how many logged no error and how many logged one (our rules), and
// whether the first error came before or after video was logged as started.

import { formatNumber, percent } from "@/lib/format";
import type { Range } from "@backend/queries";
import { BAR, ERROR } from "./colors";
import SplitBar from "./SplitBar";

export default function Health({ range, total, errors, after, noVideo }: { range: Range; total: number; errors: number; after: number; noVideo: number }) {   // The three numbers and the split; after = connections whose first error came after video started, noVideo = those with an error that never logged a video start. Called by app/summary/page.tsx
  const before = errors - after;
  return (
    <section className="card panel" aria-label="Overview">
      <div className="panel-head"><h2>Overview</h2></div>
      <div className="health">
        <div className="health-item"><b>{formatNumber(total)}</b>connections</div>
        <div className="health-item good"><b>{percent(total - errors, total)}</b>no error · {formatNumber(total - errors)}</div>
        <div className="health-item bad"><b>{percent(errors, total)}</b>with an error · {formatNumber(errors)}</div>
      </div>
      {errors > 0 && (
        <>
          <p className="takeaway">When did the first error come, for the <b>{formatNumber(errors)}</b> with an error?</p>
          <SplitBar range={range} parts={[
            { name: "Before video started", value: before, color: ERROR, cohort: { kind: "when", after: false } },
            { name: "After video started", value: after, color: BAR, cohort: { kind: "when", after: true } },
          ]} />
          {noVideo > 0 && <p className="panel-sub">Of the {formatNumber(before)} before: {formatNumber(noVideo)} have no video start in the logs{before > noVideo && `, ${formatNumber(before - noVideo)} started video after the error`}.</p>}
        </>
      )}
    </section>
  );
}
