"use client";
// DailyChart.tsx: one metric's typical value per UTC start day (or week) on /stats. A point under the minimum is a gap, never a
// zero. Clicking anywhere in the plot opens the connections of the nearest point. Used by stats/Trend.tsx.

import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { formatNumber, formatReading, formatShortDay } from "@/lib/format";
import { BARE_AXIS, GREY_INK, useChart, type ChartOption } from "../charts/useChart";

// typical null = not plotted (fewer than the minimum, or none); link = that day's or week's list
export type DayPoint = { day: string; n: number; typical: number | null; link: string };

// overall = the typical value for the whole period, drawn as a dashed line; the connections per point are in the tooltip
function chartOption(points: DayPoint[], min: number, grain: "day" | "week", color: string, overall: number): ChartOption {
  const name = (day: string) => (grain === "week" ? `Week of ${formatShortDay(day)}` : formatShortDay(day));
  return {
    grid: { left: 44, right: 16, top: 16, bottom: 28 },
    xAxis: { type: "category", data: points.map(({ day }) => formatShortDay(day)), boundaryGap: false, ...BARE_AXIS, axisLine: { show: true, lineStyle: { color: "#d2d2d7" } }, axisLabel: { color: GREY_INK, hideOverlap: true } },
    yAxis: { type: "value", scale: true, splitNumber: 4, ...BARE_AXIS, splitLine: { show: true, lineStyle: { color: "#ececf0" } }, axisLabel: { color: GREY_INK } },
    tooltip: {
      trigger: "axis", confine: true, axisPointer: { type: "line", lineStyle: { color: "#c7c7cc" } },
      formatter: (items: unknown) => {
        const [item] = items as { dataIndex: number }[];
        const point = item && points[item.dataIndex];
        if (!point) return "";
        const head = `<b>${name(point.day)}</b><br>`;
        if (point.typical === null) return `${head}${point.n === 0 ? "No connections measured it" : `Only ${formatNumber(point.n)} connections (under ${min}): not plotted`}`;
        return `${head}Typical ${formatReading(point.typical)} (period ${formatReading(overall)})<br>from ${formatNumber(point.n)} connections started that ${grain}<br>Click to open them`;
      },
    },
    series: [
      { type: "line", color, showSymbol: true, symbol: "circle", symbolSize: 6, connectNulls: false, lineStyle: { width: 2 }, z: 2, data: points.map(({ typical }) => typical ?? "-") },
      { type: "line", silent: true, showSymbol: false, color: GREY_INK, lineStyle: { type: "dashed", width: 1 }, z: 1, data: points.map(() => overall) },
    ],
  };
}

export default function DailyChart({ points, min, label, grain, color, overall }: { points: DayPoint[]; min: number; label: string; grain: "day" | "week"; color: string; overall: number }) {   // min = connections a point needs to be plotted
  const router = useRouter();
  const box = useChart(useMemo(() => chartOption(points, min, grain, color, overall), [points, min, grain, color, overall]), ([x]) => {
    const point = points[Math.round(x)];
    if (point?.n) router.push(point.link);
  });
  return (
    <>
      <div ref={box} role="img" aria-label={label} style={{ height: 240, cursor: "pointer" }} />
      <p className="chart-key">Dashed: whole period</p>
    </>
  );
}
