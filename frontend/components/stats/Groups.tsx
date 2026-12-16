// Groups.tsx: the device · OS · browser card of /stats: every group, the most connections first, with how many sent stats, how many have low fps,
// and the typical (median) fps, latency, jitter and bitrate of its measured connections.

import Link from "next/link";
import { formatNumber, formatReading, percent } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import type { Range, StatsFact, StatsGroup } from "@backend/queries";

export default function Groups({ range, groups }: { range: Range; groups: StatsGroup[] }) {   // The card
  return (
    <section className="card panel" aria-label="By device, OS and browser">
      <div className="panel-head">
        <h2>By device, OS and browser</h2>
        <span className="panel-sub">Every group, the most connections first. Typical = the median of its measured connections; — = none measured. Units of latency, jitter and bitrate are not confirmed.</span>
      </div>
      <div className="scroll-x">
        <table className="matrix full">
          <thead>
            <tr>
              <th scope="col">device_type · os_name · browser_name</th><th scope="col">Connections</th><th scope="col">With stats</th><th scope="col">No stats</th>
              <th scope="col">Low fps</th><th scope="col">fps</th><th scope="col">latency</th><th scope="col">jitter</th><th scope="col">bitrate</th>
            </tr>
          </thead>
          <tbody>{groups.map((group) => {
            const open = (fact: StatsFact, value: number) => (
              <Link href={href(range, cohortView({ kind: "stats", fact, device: group.device, os: group.os, browser: group.browser }))} prefetch={false} className="num-link">{formatNumber(value)}</Link>
            );
            const noStats = group.connections - group.with_stats;
            return (
              <tr key={`${group.device} ${group.os} ${group.browser}`}>
                <th scope="row">{group.device} · {group.os} · {group.browser}</th>
                <td>{formatNumber(group.connections)}</td>
                <td>{open("with_stats", group.with_stats)}<small>{percent(group.with_stats, group.connections)}</small></td>
                <td>{open("no_stats", noStats)}<small>{percent(noStats, group.connections)}</small></td>
                <td>{open("low_fps", group.low_fps)}<small>{group.judged > 0 ? `${percent(group.low_fps, group.judged)} of ${formatNumber(group.judged)}` : "none measured"}</small></td>
                <td>{formatReading(group.fps)}</td>
                <td>{formatReading(group.latency)}</td>
                <td>{formatReading(group.jitter)}</td>
                <td>{formatReading(group.bitrate)}</td>
              </tr>
            );
          })}</tbody>
        </table>
      </div>
    </section>
  );
}
