// FlowCards.tsx: the top of the page: total, video started (and how the video went after its first frame), no video (and how far it got). Every level adds up. Used by app/page.tsx; each number opens its sheet.

import Link from "next/link";
import { formatNumber, STEP_LABELS } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import { getFlow, type FlowRow, type Range, type Step } from "@backend/queries";

// The lines under each card, with the dot colour each gets.
const VIDEO_LINES: { step: Step; tone: string }[] = [
  { step: "video/no_issues", tone: "ok" }, { step: "video/issues", tone: "warn" }, { step: "video/failure_recorded", tone: "bad" },
];
const NO_VIDEO_LINES: { step: Step; tone: string }[] = [
  { step: "server", tone: "quiet" }, { step: "client", tone: "bad" }, { step: "ice", tone: "bad" },
];

export function inStep(row: FlowRow, step: Step): boolean {   // Whether a flow row belongs to a step (same meaning as backend/queries.ts STEPS). Called by FlowCards and components/Sheet.tsx
  if (step === "no_video") return row.reached !== "video";
  if (step.startsWith("video/")) return row.video_end === step.slice("video/".length);
  return row.reached === step;
}

export default async function FlowCards({ range }: { range: Range }) {   // Reads the flow counts and lays out the three cards. Called by app/page.tsx
  const rows = await getFlow(range);
  const count = (step: Step) => rows.filter((row) => inStep(row, step)).reduce((sum, row) => sum + Number(row.total), 0);   // connections in a step
  const total = rows.reduce((sum, row) => sum + Number(row.total), 0);

  return (
    <section className="summary flow" aria-label="Client connection flow">
      <Link href={href(range, cohortView({ kind: "all", outcome: "all" }))} scroll={false} className="card summary-card card-link">
        <span className="card-label">Total client connections</span>
        <strong className="card-value">{formatNumber(total)}</strong>
      </Link>
      <StepCard range={range} step="video" tone="ok" value={count("video")} lines={VIDEO_LINES.map((line) => ({ ...line, value: count(line.step) }))} />
      <StepCard range={range} step="no_video" tone="bad" value={count("no_video")} lines={NO_VIDEO_LINES.map((line) => ({ ...line, value: count(line.step) }))} />
    </section>
  );
}

function StepCard({ range, step, tone, value, lines }: { range: Range; step: Step; tone: string; value: number; lines: { step: Step; tone: string; value: number }[] }) {   // One step as a card with its sub-steps below; every number opens that step's issues. Called by FlowCards
  return (
    <div className="card summary-card errors-card">
      <Link href={href(range, { list: "step", step })} scroll={false} className="card-link">
        <span className="card-label"><i className={`dot ${tone}`} aria-hidden="true" />{STEP_LABELS[step]}</span>
        <strong className="card-value">{formatNumber(value)}</strong>
      </Link>
      <div className="split-legend">
        {lines.map((line) => (
          <Link key={line.step} href={href(range, { list: "step", step: line.step })} scroll={false} className={`legend ${line.tone}`}>
            <span>{STEP_LABELS[line.step]}</span><strong>{formatNumber(line.value)}</strong>
          </Link>
        ))}
      </div>
    </div>
  );
}
