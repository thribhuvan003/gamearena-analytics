"use client";
// TrendChart.tsx: one value per day or week, as a curve. The highest point can have its number on it, every point shows its text on hover,
// and a point with a link opens it on click. Used by DailyErrors.tsx (TrendChart) and stats/Daily.tsx (Curve, straight).

import { useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import { formatDay, formatNumber, formatShortDay, percent } from "@/lib/format";
import { CURVE } from "../summary/colors";
import { BARE_AXIS, GREY_INK, INK, useChart, type ChartOption } from "./useChart";

export type Day = { day: string; total: number; errors: number };   // day = "2026-10-01"; total = all its connections, errors = those with the error
export type Point = { day: string; value: number | null; tip: string; url?: string };   // value null = nothing to show; tip = the hover text (HTML); url = what a click opens

function chartOption(points: Point[], highest: number, unit: string, straight: boolean): ChartOption {   // highest = the position of the point with its number on it (-1 = none); straight = no curve between points, which would invent peaks between days
  return {
    grid: { left: 40, right: 32, top: 28, bottom: 28 },
    xAxis: { type: "category", data: points.map(({ day }) => formatShortDay(day)), boundaryGap: false, ...BARE_AXIS, axisLabel: { color: GREY_INK, hideOverlap: true } },
    yAxis: {
      type: "value", min: 0, splitNumber: 2, minInterval: points.every(({ value }) => Number.isInteger(value ?? 0)) ? 1 : undefined,
      ...BARE_AXIS, axisLabel: { color: GREY_INK, formatter: `{value}${unit}` },
    },
    tooltip: {
      trigger: "axis", confine: true, axisPointer: { lineStyle: { color: "#d2d2d7", type: "solid" } },
      formatter: (items: unknown) => {
        const [item] = items as { dataIndex: number }[];
        return item ? points[item.dataIndex].tip : "";
      },
    },
    series: [{
      type: "line", showAllSymbol: true, color: CURVE, smooth: !straight, smoothMonotone: "x",
      lineStyle: { width: 2 }, areaStyle: { opacity: 0.08 },
      data: points.map(({ value, url }, i) => ({
        value: value ?? "-", symbolSize: url ? 8 : 0,   // a point that opens a list gets a dot to click
        label: { show: i === highest, position: "top", fontSize: 14, fontWeight: 700, color: INK, formatter: `${formatNumber(value ?? 0)}${unit}` },
      })),
    }],
  };
}

export function Curve({ points, label, highest = -1, unit = "", straight = false }: { points: Point[]; label: string; highest?: number; unit?: string; straight?: boolean }) {   // The chart; label = what a screen reader says it is
  const router = useRouter();
  const open = useCallback((index: number) => { if (points[index].url) router.push(points[index].url); }, [points, router]);
  const box = useChart(useMemo(() => chartOption(points, highest, unit, straight), [points, highest, unit, straight]), open);
  const spoken = points.map(({ day, value }) => `${formatShortDay(day)} ${value ?? "none"}`).join(", ");
  return <div ref={box} role="img" aria-label={`${label}: ${spoken}`} style={{ height: 260 }} />;
}

export default function TrendChart({ days, highest, label }: { days: Day[]; highest: number; label: string }) {   // The connections with an error per day
  const points = useMemo(() => days.map(({ day, total, errors }) => ({
    day, value: errors,
    tip: `<b>${formatDay(day)}</b><br>${total === 0 ? "No connections" : `${formatNumber(errors)} of ${formatNumber(total)} connections (<b>${percent(errors, total)}</b>)`}`,
  })), [days]);
  return <Curve points={points} highest={highest} label={label} />;
}
