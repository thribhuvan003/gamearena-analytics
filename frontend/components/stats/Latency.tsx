// Latency.tsx: internal only. The reported latency of each connection (its mean over all readings, raw value) in bins, split by the
// provisional low-FPS rule. The unit and the definition are not confirmed, so this is no latency diagnosis and has no threshold.

import { formatNumber, percent } from "@/lib/format";
import { LATENCY_BINS, type LatencyRow } from "@backend/queries";

const COLUMNS = [
  { fps: "affected", title: "Low FPS" },
  { fps: "not_affected", title: "Low-FPS rule not triggered" },
  { fps: "not_judged", title: "Not judged on FPS" },
] as const;

export default function Latency({ rows }: { rows: LatencyRow[] }) {   // One row per bin, one column per FPS status, the share of the column in each cell
  const count = (bin: number, fps: string) => rows.find((row) => row.bin === bin && row.fps === fps)?.connections ?? 0;
  const column = (fps: string) => rows.filter((row) => row.fps === fps).reduce((sum, row) => sum + row.connections, 0);
  const binName = (i: number) => (i + 1 < LATENCY_BINS.length ? `${LATENCY_BINS[i]}–${LATENCY_BINS[i + 1]}` : `${LATENCY_BINS[i]} and up`);
  return (
    <section className="card panel" aria-label="Latency">
      <div className="panel-head">
        <h2>Reported latency (internal, raw values)</h2>
        <span className="panel-sub">
          Each connection&apos;s mean reported latency. Unit and definition not confirmed: the values are shown as reported, with no unit and no threshold.
          Compared with the low-FPS rule as evidence of overlap, not of a cause.
        </span>
      </div>
      <table className="matrix">
        <thead>
          <tr><th scope="col">Mean latency (raw)</th>{COLUMNS.map(({ fps, title }) => <th key={fps} scope="col">{title} · {formatNumber(column(fps))}</th>)}</tr>
        </thead>
        <tbody>
          {LATENCY_BINS.map((bin, i) => (
            <tr key={bin}>
              <th scope="row">{binName(i)}</th>
              {COLUMNS.map(({ fps }) => <td key={fps}>{percent(count(bin, fps), column(fps))} <span className="muted">· {formatNumber(count(bin, fps))}</span></td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
