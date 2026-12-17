"use client";
// DailyChart.tsx: one metric's typical value per UTC start day (or week) on /stats. Under the minimum is a gap, never a zero; partial
// days are dashed and left out of the whole-period line. Clicking the plot opens the nearest point's connections. Used by Trend.tsx.

import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { formatNumber, formatReading, formatShortDay } from "@/lib/format";
import DayScroll from "../charts/DayScroll";
import { BARE_AXIS, dayAxis, GREY_INK, partialSplit, useChart, useDayWindow, ZOOM_ROOM, type ChartOption } from "../charts/useChart";

// typical null = not plotted (fewer than the minimum, or none); partial = the day (or week) is not whole; link = its list
export type DayPoint = { day: string; n: number; typical: number | null; partial: boolean; link: string };

// reference = the typical value without partial days, drawn dashed (null = none); the connections per point are in the tooltip
function chartOption(points: DayPoint[], min: number, grain: "day" | "week", color: string, reference: number | null, unit: string): ChartOption {
  const value = (number: number) => `${formatReading(number)}${unit ? ` ${unit}` : ""}`;
  const name = (point: DayPoint) => `${grain === "week" ? `Week of ${formatShortDay(point.day)}` : formatShortDay(point.day)}${point.partial ? ` · partial ${grain}` : ""}`;
  const { solid, dashed } = partialSplit(points.map(({ typical }) => typical), points.map(({ partial }) => partial));
  const line = { type: "line" as const, color, showSymbol: true, symbol: "circle", symbolSize: 6, connectNulls: false, z: 2 };
  return {
    grid: { left: 44, right: 16, top: 16, bottom: ZOOM_ROOM },
    ...dayAxis(points.map(({ day }) => formatShortDay(day))),
    yAxis: { type: "value", scale: true, splitNumber: 4, ...BARE_AXIS, splitLine: { show: true, lineStyle: { color: "#ececf0" } }, axisLabel: { color: GREY_INK, formatter: (number: number) => value(number) } },
    tooltip: {
      trigger: "axis", confine: true, axisPointer: { type: "line", lineStyle: { color: "#c7c7cc" } },
      formatter: (items: unknown) => {
        const point = points[(items as { dataIndex: number }[])[0]?.dataIndex];
        if (!point) return "";
        if (point.typical === null) return `<b>${name(point)}</b><br>${point.n === 0 ? "No connections measured it" : `Only ${formatNumber(point.n)} connections (under ${min}): not plotted`}`;
        return `<b>${name(point)}</b><br>Typical ${value(point.typical)}${reference === null ? "" : ` (whole period ${value(reference)})`}<br>from ${formatNumber(point.n)} connections started that ${grain}<br>Click to open them`;
      },
    },
    series: [
      { ...line, lineStyle: { width: 2 }, data: solid },
      { ...line, lineStyle: { width: 2, type: "dashed" }, itemStyle: { opacity: 0.5 }, data: dashed },
      ...(reference === null ? [] : [{ type: "line" as const, silent: true, showSymbol: false, color: GREY_INK, lineStyle: { type: "dashed" as const, width: 1 }, z: 1, data: points.map(() => reference) }]),
    ],
  };
}

export default function DailyChart({ points, min, label, grain, color, reference, unit }: { points: DayPoint[]; min: number; label: string; grain: "day" | "week"; color: string; reference: number | null; unit: string }) {   // min = connections a point needs to be plotted
  const router = useRouter();
  const [start, setStart] = useDayWindow(points.length);
  const box = useChart(useMemo(() => chartOption(points, min, grain, color, reference, unit), [points, min, grain, color, reference, unit]), ([x]) => {
    const point = points[Math.round(x)];
    if (point?.n) router.push(point.link);
  }, start);
  return (
    <>
      <div ref={box} role="img" aria-label={label} style={{ height: 300, cursor: "pointer" }} />
      <DayScroll count={points.length} start={start} onChange={setStart} />
    </>
  );
}
