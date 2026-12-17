"use client";
// DotChart.tsx: one dot per OS · browser group at its typical value, against a line at all connections' value; the axis does not start
// at 0, so differences show. Clicking a row opens its connections.

import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { formatNumber, formatReading } from "@/lib/format";
import { BARE_AXIS, GREY_INK, useChart, type ChartOption } from "../charts/useChart";

export type Dot = { label: string; value: number; n: number; link: string };

function chartOption(dots: Dot[], color: string, overall: number, valueName: string): ChartOption {
  return {
    grid: { left: 190, right: 48, top: 30, bottom: 24 },
    xAxis: { type: "value", scale: true, splitNumber: 4, ...BARE_AXIS, splitLine: { show: true, lineStyle: { color: "#ececf0" } }, axisLabel: { color: GREY_INK } },
    yAxis: { type: "category", inverse: true, data: dots.map(({ label, n }) => `${label} (${formatNumber(n)})`), ...BARE_AXIS, axisLabel: { color: GREY_INK } },
    tooltip: {
      trigger: "axis", confine: true, axisPointer: { type: "shadow" },
      formatter: (items: unknown) => {
        const dot = dots[(items as { dataIndex: number }[])[0]?.dataIndex];
        return dot ? `<b>${dot.label}</b><br>${valueName} ${formatReading(dot.value)} (all ${formatReading(overall)})<br>${formatNumber(dot.n)} connections · click to open them` : "";
      },
    },
    series: [{
      type: "scatter", color, symbolSize: 11, itemStyle: { borderColor: "#fff", borderWidth: 2 },
      label: { show: true, position: "right", color: GREY_INK, formatter: ({ dataIndex }: { dataIndex: number }) => formatReading(dots[dataIndex].value) },
      data: dots.map(({ value }) => value),
      markLine: { silent: true, symbol: "none", lineStyle: { color: GREY_INK, type: "dashed" }, label: { formatter: `all ${formatReading(overall)}`, color: GREY_INK, position: "end" }, data: [{ xAxis: overall }] },
    }],
  };
}

export default function DotChart({ dots, color, overall, valueName }: { dots: Dot[]; color: string; overall: number; valueName: string }) {
  const router = useRouter();
  const box = useChart(useMemo(() => chartOption(dots, color, overall, valueName), [dots, color, overall, valueName]), ([, y]) => {
    const dot = dots[Math.round(y)];
    if (dot) router.push(dot.link);
  });
  return <div ref={box} role="img" aria-label={`${valueName} per OS · browser`} style={{ height: dots.length * 30 + 56, cursor: "pointer" }} />;
}
