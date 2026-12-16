"use client";
// DailyChart.tsx: one metric's typical value per UTC start day on /stats. A day with too few connections measuring it is a gap, never a
// zero. Clicking a day opens its connections. Used by stats/Trend.tsx.

import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { formatNumber, formatReading, formatShortDay } from "@/lib/format";
import { CURVE } from "../summary/colors";
import { BARE_AXIS, GREY_INK, useChart, type ChartOption } from "../charts/useChart";

// typical null = not plotted (fewer than the minimum, or none); link = that day's list
export type DayPoint = { day: string; n: number; typical: number | null; link: string };

function chartOption(points: DayPoint[], min: number): ChartOption {
  return {
    grid: { left: 48, right: 24, top: 20, bottom: 28 },
    xAxis: { type: "category", data: points.map(({ day }) => formatShortDay(day)), boundaryGap: false, ...BARE_AXIS, axisLabel: { color: GREY_INK, hideOverlap: true } },
    yAxis: { type: "value", splitNumber: 3, ...BARE_AXIS, axisLabel: { color: GREY_INK } },
    tooltip: {
      trigger: "axis", confine: true,
      formatter: (items: unknown) => {
        const [item] = items as { dataIndex: number }[];
        const point = item && points[item.dataIndex];
        if (!point) return "";
        const head = `<b>${formatShortDay(point.day)}</b><br>`;
        if (point.typical === null) return `${head}${point.n === 0 ? "No connections measured it" : `Only ${formatNumber(point.n)} connections (under ${min}): not plotted`}`;
        return `${head}Typical ${formatReading(point.typical)}<br>from ${formatNumber(point.n)} connections<br>Click to open them`;
      },
    },
    series: [{ type: "line", color: CURVE, showSymbol: false, connectNulls: false, lineStyle: { width: 2 }, data: points.map(({ typical }) => typical ?? "-") }],
  };
}

export default function DailyChart({ points, min, label }: { points: DayPoint[]; min: number; label: string }) {   // min = connections a day needs to be plotted
  const router = useRouter();
  const box = useChart(useMemo(() => chartOption(points, min), [points, min]), (index) => {
    if (points[index]?.n) router.push(points[index].link);
  });
  return <div ref={box} role="img" aria-label={label} style={{ height: 200, cursor: "pointer" }} />;
}
