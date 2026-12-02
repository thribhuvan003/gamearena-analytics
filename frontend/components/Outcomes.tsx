// Outcomes.tsx: the whole picture in one tree, each number shown once. Client connections, then Video started / No video (closed
// dropdowns), then the five outcomes (every connection is in exactly one, so they add up). "With errors" opens to its error families and
// their common errors; "no recorded errors" without video opens to how far it got. Every number opens its connections. Used by app/page.tsx.

import Link from "next/link";
import ErrorFamilies from "./ErrorFamilies";
import TreeRow, { Dropdown } from "./TreeRow";
import { formatNumber, formatSeconds, OUTCOME_LABELS, STEP_LABELS } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import { getErrors, getFamilies, getStepSeconds, getOverview, STEPS, type Outcome, type Range } from "@backend/queries";

const TONES: Record<Outcome, string> = {
  completed_without_errors: "ok", video_with_errors: "bad", video_incomplete_without_errors: "quiet", no_video_with_errors: "bad", no_video_without_errors: "quiet",
};

export default async function Outcomes({ range }: { range: Range }) {   // Reads the numbers once and lays out the tree. Called by app/page.tsx
  const [overview, families, errors, stepSeconds] = await Promise.all([getOverview(range), getFamilies(range), getErrors(range), getStepSeconds(range)]);
  const line = (outcome: Outcome) => <TreeRow range={range} label={OUTCOME_LABELS[outcome]} tone={TONES[outcome]} count={overview[outcome]} whole={overview.total} cohort={{ kind: "outcome", outcome }} depth={1} />;
  const withErrors = (video: boolean, outcome: Outcome) => (   // an outcome with errors, opening to its families
    <Dropdown row={line(outcome)}>
      <ErrorFamilies range={range} video={video} families={families.filter((row) => row.video === video)} errors={errors.filter((row) => row.video === video)} />
    </Dropdown>
  );

  return (
    <section className="card tree" aria-label="Client connection outcomes">
      <div className="tree-head">
        <span>Client connections</span>
        <Link href={href(range, cohortView({ kind: "all" }))} prefetch={false} scroll={false} className="num-link">{formatNumber(overview.total)}</Link>
      </div>

      <Dropdown row={<TreeRow range={range} label="Video started" tone="ok" count={overview.video} whole={overview.total} cohort={{ kind: "video", video: true }} depth={0} />}>
        {line("completed_without_errors")}
        {withErrors(true, "video_with_errors")}
        {line("video_incomplete_without_errors")}
      </Dropdown>

      <Dropdown row={<TreeRow range={range} label="No video" tone="bad" count={overview.no_video} whole={overview.total} cohort={{ kind: "video", video: false }} depth={0} />}>
        {withErrors(false, "no_video_with_errors")}
        <Dropdown row={line("no_video_without_errors")}>
          {STEPS.map((step) => <TreeRow key={step} range={range} label={<>{STEP_LABELS[step]}{stepSeconds[step] !== undefined && <span className="muted"> · connected for {formatSeconds(stepSeconds[step]!)} (median)</span>}</>} tone="quiet" count={overview[step]} whole={overview.total} cohort={{ kind: "step", step }} depth={2} />)}
        </Dropdown>
      </Dropdown>
    </section>
  );
}
