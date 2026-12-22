// Health.tsx: the Overview card on /summary: all connections, how many had no error or an error, and whether those with an error got video.

import { formatNumber, percent } from "@/lib/format";
import type { Range } from "@backend/queries";
import { BAR, BAR_LIGHT, ERROR } from "./colors";
import SplitBar, { type Part } from "./SplitBar";

type Props = { range: Range; total: number; errors: number; after: number; noVideo: number };   // errors = with an error; of those: after = the first one came after video started, noVideo = no video start was logged

export default function Health({ range, total, errors, after, noVideo }: Props) {
  const before = errors - after - noVideo;
  const parts: Part[] = [
    { name: "No video", value: noVideo, color: ERROR, cohort: { kind: "outcome", outcome: "no_video_with_errors" } },
    { name: "Error after video started", value: after, color: BAR, cohort: { kind: "when", after: true } },
  ];
  if (before > 0) parts.push({ name: "Error before video started", value: before, color: BAR_LIGHT, cohort: { kind: "when", after: false } });   // rare: an early error, and video came anyway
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
          <p className="takeaway">Did the <b>{formatNumber(errors)}</b> with an error get video?</p>
          <SplitBar range={range} parts={parts} />
        </>
      )}
    </section>
  );
}
