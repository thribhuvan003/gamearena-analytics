"use client";
// TrendChart.tsx: the connections with an error per day, as a curve. The highest day has its number on it, the others show theirs on hover.
// Opens on the latest 30 days, with a scrollbar for earlier ones; partial days are dashed. Used by DailyErrors.tsx.

import { useMemo } from "react";
import { formatDay, formatNumber, formatShortDay, percent } from "@/lib/format";
import { CURVE } from "../summary/colors";
import DayScroll from "./DayScroll";
import { BARE_AXIS, dayAxis, GREY_INK, INK, partialSplit, useChart, useDayWindow, ZOOM_ROOM, type ChartOption } from "./useChart";

export type Day = { day: string; total: number; errors: number };   // day = "2026-10-01"; total = all its connections, errors = those with the error

function chartOption(days: Day[], highest: number, partial: string[]): ChartOption {   // highest = the position of the highest day; partial = days that are not whole
  const isPartial = days.map(({ day }) => partial.includes(day));
  const hoverText = ({ day, total, errors }: Day, i: number) =>
    `<b>${formatDay(day)}</b>${isPartial[i] ? " · partial day" : ""}<br>${total === 0 ? "No connections" : `${formatNumber(errors)} of ${formatNumber(total)} connections (<b>${percent(errors, total)}</b>)`}`;
  const { solid, dashed } = partialSplit(days.map(({ errors }) => errors), isPartial);
  const withLabel = (values: (number | "-")[]) => values.map((value, i) => ({
    value, label: { show: i === highest && value !== "-", position: "top" as const, fontSize: 14, fontWeight: 700, color: INK, formatter: formatNumber(days[i].errors) },
  }));
  return {
    grid: { left: 40, right: 32, top: 28, bottom: ZOOM_ROOM },
    ...dayAxis(days.map(({ day }) => formatShortDay(day))),
    yAxis: { type: "value", min: 0, splitNumber: 2, minInterval: 1, ...BARE_AXIS, axisLabel: { color: GREY_INK } },
    tooltip: {
      trigger: "axis", confine: true, axisPointer: { lineStyle: { color: "#d2d2d7", type: "solid" } },
      formatter: (items: unknown) => {
        const i = (items as { dataIndex: number }[])[0].dataIndex;
        return hoverText(days[i], i);
      },
    },
    series: [
      { type: "line", showAllSymbol: true, symbolSize: 0, color: CURVE, smooth: true, smoothMonotone: "x", lineStyle: { width: 2 }, areaStyle: { opacity: 0.08 }, data: withLabel(solid) },
      { type: "line", showAllSymbol: true, symbolSize: 0, color: CURVE, lineStyle: { width: 2, type: "dashed" }, data: withLabel(dashed) },
    ],
  };
}

export default function TrendChart({ days, highest, label, partial }: { days: Day[]; highest: number; label: string; partial: string[] }) {   // The chart; label = what a screen reader says it is
  const [start, setStart] = useDayWindow(days.length);
  const box = useChart(useMemo(() => chartOption(days, highest, partial), [days, highest, partial]), undefined, start);
  const spoken = days.map(({ day, errors }) => `${formatShortDay(day)} ${errors}`).join(", ");
  return (
    <>
      <div ref={box} role="img" aria-label={`${label}: ${spoken}`} style={{ height: 260 }} />
      <DayScroll count={days.length} start={start} onChange={setStart} />
    </>
  );
}
