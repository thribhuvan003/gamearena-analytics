"use client";
// DeviceDonut.tsx: Summary's "Connections by device": one slice per device type (Unknown included), with its count and share. A slice,
// or its row in the list beside it, opens its connections.

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { formatNumber, percent } from "@/lib/format";
import { useChart, type ChartOption } from "../charts/useChart";

export type Slice = { device: string; connections: number; link: string };

// One colour per device type, whatever its size; Unknown and anything new are grey.
const COLORS: Record<string, string> = { Desktop: "#547fa5", Mobile: "#e0963a", Tablet: "#3f9e8f", "Smart TV": "#9a6fb0" };
const colorOf = (device: string) => COLORS[device] ?? "#b8b8bd";

export default function DeviceDonut({ slices, showDenominator = false }: { slices: Slice[]; showDenominator?: boolean }) {
  const router = useRouter();
  const total = slices.reduce((sum, { connections }) => sum + connections, 0);
  const option = useMemo((): ChartOption => ({
    tooltip: {
      trigger: "item",
      formatter: (item: unknown) => {
        const { device, connections } = slices[(item as { dataIndex: number }).dataIndex];
        return `<b>${device}</b><br>${formatNumber(connections)}${showDenominator ? ` / ${formatNumber(total)}` : ""} connections (${percent(connections, total)})<br>Click to open them`;
      },
    },
    series: [{
      type: "pie", radius: ["52%", "78%"], label: { show: false }, itemStyle: { borderColor: "#fff", borderWidth: 2 },
      data: slices.map(({ device, connections }) => ({ name: device, value: connections, itemStyle: { color: colorOf(device) } })),
    }],
  }), [slices, total, showDenominator]);
  const box = useChart(option, ([index]) => router.push(slices[index].link));
  return (
    <section className="card panel donut-card" aria-label="Connections by device">
      <div className="panel-head"><h2>Connections by device</h2></div>
      <div className="donut">
        <div ref={box} role="img" aria-label="Connections by device type" style={{ height: 260, cursor: "pointer" }} />
        <ul className="donut-key">
          {slices.map(({ device, connections, link }) => (
            <li key={device}>
              <i style={{ background: colorOf(device) }} />{device}
              <Link href={link} prefetch={false} className="num-link">{formatNumber(connections)}{showDenominator && ` / ${formatNumber(total)}`}</Link>
              <span>{percent(connections, total)}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
