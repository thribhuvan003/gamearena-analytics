"use client";
// BarChart.tsx: one bar per label on /stats (fps ranges, OS · browser), each labelled with its value, so there is no value axis.
// Clicking a bar opens its connections.

import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { formatNumber, formatReading } from "@/lib/format";
import { BARE_AXIS, GREY_INK, useChart, type ChartOption } from "../charts/useChart";

// value = the bar's length; n = its connections; link = their list
export type Bar = { label: string; value: number; n: number; link: string };

// valueName set: the tooltip shows "<valueName> <value> · n connections"; unset: the value is the connection count.
function chartOption(bars: Bar[], color: string, horizontal: boolean, valueName?: string): ChartOption {
  const category = { type: "category" as const, data: bars.map(({ label }) => label), ...BARE_AXIS, axisLabel: { color: GREY_INK } };
  const value = { type: "value" as const, show: false };
  return {
    grid: { left: horizontal ? 150 : 8, right: 40, top: horizontal ? 8 : 28, bottom: 24 },
    xAxis: horizontal ? value : category,
    yAxis: horizontal ? { ...category, inverse: true } : value,
    tooltip: {
      trigger: "axis", confine: true,
      formatter: (items: unknown) => {
        const bar = bars[(items as { dataIndex: number }[])[0]?.dataIndex];
        if (!bar) return "";
        return `<b>${bar.label}</b><br>${valueName ? `${valueName} ${formatReading(bar.value)} · ` : ""}${formatNumber(bar.n)} connections<br>Click to open them`;
      },
    },
    series: [{
      type: "bar", color, barMaxWidth: horizontal ? 16 : 40, itemStyle: { borderRadius: horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0] },
      label: { show: true, position: horizontal ? "right" : "top", color: GREY_INK, formatter: ({ dataIndex }: { dataIndex: number }) => formatReading(bars[dataIndex].value) },
      data: bars.map((bar) => bar.value),
    }],
  };
}

export default function BarChart({ bars, color, label, horizontal = false, valueName }: { bars: Bar[]; color: string; label: string; horizontal?: boolean; valueName?: string }) {
  const router = useRouter();
  const box = useChart(useMemo(() => chartOption(bars, color, horizontal, valueName), [bars, color, horizontal, valueName]), ([x, y]) => {
    const bar = bars[Math.round(horizontal ? y : x)];
    if (bar) router.push(bar.link);
  });
  const height = horizontal ? Math.max(120, bars.length * 28 + 44) : 200;
  return <div ref={box} role="img" aria-label={label} style={{ height, cursor: "pointer" }} />;
}
