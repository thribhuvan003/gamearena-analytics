"use client";
// SessionsChart.tsx: sessions per UTC start day, as a curve. Opens on the latest 30 days with a scrollbar, partial days dashed;
// clicking a day opens its sessions. Used by app/clients/page.tsx.

import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { formatDay, formatNumber, formatShortDay } from "@/lib/format";
import { CURVE } from "../summary/colors";
import { BARE_AXIS, dayAxis, GREY_INK, partialSplit, useChart, ZOOM_ROOM, type ChartOption } from "../charts/useChart";

export type SessionDay = { day: string; sessions: number; link: string };

function chartOption(days: SessionDay[], partial: string[]): ChartOption {
  const isPartial = days.map(({ day }) => partial.includes(day));
  const { solid, dashed } = partialSplit(days.map(({ sessions }) => sessions), isPartial);
  const line = { type: "line" as const, showAllSymbol: true, symbolSize: 0, color: CURVE, smooth: true, smoothMonotone: "x" as const };
  return {
    grid: { left: 40, right: 32, top: 28, bottom: ZOOM_ROOM },
    ...dayAxis(days.map(({ day }) => formatShortDay(day))),
    yAxis: { type: "value", min: 0, splitNumber: 2, minInterval: 1, ...BARE_AXIS, axisLabel: { color: GREY_INK } },
    tooltip: {
      trigger: "axis", confine: true, axisPointer: { lineStyle: { color: "#d2d2d7", type: "solid" } },
      formatter: (items: unknown) => {
        const i = (items as { dataIndex: number }[])[0].dataIndex;
        return `<b>${formatDay(days[i].day)}</b>${isPartial[i] ? " · partial day" : ""}<br>${formatNumber(days[i].sessions)} sessions`;
      },
    },
    series: [
      { ...line, lineStyle: { width: 2 }, areaStyle: { opacity: 0.08 }, data: solid },
      { ...line, smooth: false, lineStyle: { width: 2, type: "dashed" }, data: dashed },
    ],
  };
}

export default function SessionsChart({ days, partial }: { days: SessionDay[]; partial: string[] }) {
  const router = useRouter();
  const box = useChart(useMemo(() => chartOption(days, partial), [days, partial]), ([x]) => {
    const day = days[Math.round(x)];
    if (day?.sessions) router.push(day.link);
  });
  const label = `Sessions per day: ${days.map(({ day, sessions }) => `${formatShortDay(day)} ${sessions}`).join(", ")}`;
  return <div ref={box} role="img" aria-label={label} style={{ height: 260 }} />;
}
