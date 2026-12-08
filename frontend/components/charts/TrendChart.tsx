"use client";
// TrendChart.tsx: the connections with an error per day, as a curve. The highest day has its number on it, the others show theirs on hover.
// Used by DailyErrors.tsx.

import { useMemo } from "react";
import { formatDay, formatNumber, formatShortDay, percent } from "@/lib/format";
import { CURVE } from "../summary/colors";
import { BARE_AXIS, GREY_INK, INK, useChart, type ChartOption } from "./useChart";

export type Day = { day: string; total: number; errors: number };   // day = "2026-10-01"; total = all its connections, errors = those with the error

function chartOption(days: Day[], highest: number): ChartOption {   // highest = the position of the highest day. Called by TrendChart
  const hoverText = ({ day, total, errors }: Day) =>
    `<b>${formatDay(day)}</b><br>${total === 0 ? "No connections" : `${formatNumber(errors)} of ${formatNumber(total)} connections (<b>${percent(errors, total)}</b>)`}`;
  return {
    grid: { left: 40, right: 32, top: 28, bottom: 28 },
    xAxis: { type: "category", data: days.map(({ day }) => formatShortDay(day)), boundaryGap: false, ...BARE_AXIS, axisLabel: { color: GREY_INK, hideOverlap: true } },
    yAxis: { type: "value", min: 0, splitNumber: 2, minInterval: 1, ...BARE_AXIS, axisLabel: { color: GREY_INK } },
    tooltip: {
      trigger: "axis", confine: true, axisPointer: { lineStyle: { color: "#d2d2d7", type: "solid" } },
      formatter: (items: unknown) => hoverText(days[(items as { dataIndex: number }[])[0].dataIndex]),
    },
    series: [{
      type: "line", showAllSymbol: true, symbolSize: 0, color: CURVE, smooth: true, smoothMonotone: "x",
      lineStyle: { width: 2 }, areaStyle: { opacity: 0.08 },
      data: days.map(({ errors }, i) => ({
        value: errors,
        label: { show: i === highest, position: "top", fontSize: 14, fontWeight: 700, color: INK, formatter: formatNumber(errors) },
      })),
    }],
  };
}

export default function TrendChart({ days, highest, label }: { days: Day[]; highest: number; label: string }) {   // The chart; label = what a screen reader says it is. Called by DailyErrors.tsx
  const box = useChart(useMemo(() => chartOption(days, highest), [days, highest]));
  const spoken = days.map(({ day, errors }) => `${formatShortDay(day)} ${errors}`).join(", ");
  return <div ref={box} role="img" aria-label={`${label}: ${spoken}`} style={{ height: 260 }} />;
}
