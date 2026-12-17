"use client";
// FpsBandsChart.tsx: per UTC start day (or week), the share of fps connections in each FPS_BANDS range, stacked to 100%. Under the
// minimum is a gap; partial days are shaded; a click opens that day's connections.

import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { FPS_BAND_COLORS, formatNumber, formatShortDay, fpsBandLabel, percent } from "@/lib/format";
import { BARE_AXIS, dayAxis, GREY_INK, useChart, ZOOM_ROOM, type ChartOption } from "../charts/useChart";

export type BandPoint = { day: string; n: number; bands: number[]; partial: boolean; link: string };

function chartOption(points: BandPoint[], min: number, grain: "day" | "week"): ChartOption {
  const shown = (point: BandPoint) => point.n >= min;
  const tip = (point: BandPoint) => `<b>${grain === "week" ? "Week of " : ""}${formatShortDay(point.day)}${point.partial ? ` · partial ${grain}` : ""}</b><br>` + (shown(point)
    ? point.bands.map((n, band) => `${fpsBandLabel(band)} fps: ${percent(n, point.n)} (${formatNumber(n)})`).join("<br>") + `<br>of ${formatNumber(point.n)} connections · click to open them`
    : `${formatNumber(point.n)} connections (under ${min}): not plotted`);
  // The stretch from each partial point to its neighbours, like the dashed segment of the other charts.
  const partialAreas = points.flatMap((point, i) => (point.partial ? [[{ xAxis: Math.max(0, i - 1) }, { xAxis: Math.min(points.length - 1, i + 1) }]] : []));
  return {
    grid: { left: 44, right: 16, top: 16, bottom: ZOOM_ROOM },
    ...dayAxis(points.map(({ day }) => formatShortDay(day))),
    yAxis: { type: "value", min: 0, max: 100, interval: 25, ...BARE_AXIS, splitLine: { show: true, lineStyle: { color: "#ececf0" } }, axisLabel: { color: GREY_INK, formatter: "{value}%" } },
    tooltip: { trigger: "axis", confine: true, formatter: (items: unknown) => { const point = points[(items as { dataIndex: number }[])[0]?.dataIndex]; return point ? tip(point) : ""; } },
    series: FPS_BAND_COLORS.map((color, band) => ({
      type: "line" as const, stack: "fps", color, showSymbol: false, lineStyle: { width: 0 }, areaStyle: { opacity: 1 }, connectNulls: false,
      data: points.map((point) => (shown(point) ? (100 * point.bands[band]) / point.n : "-")),
      ...(band === 0 && partialAreas.length ? { markArea: { silent: true, itemStyle: { color: "rgba(255,255,255,0.55)" }, data: partialAreas as never } } : {}),
    })),
  };
}

export default function FpsBandsChart({ points, min, grain }: { points: BandPoint[]; min: number; grain: "day" | "week" }) {
  const router = useRouter();
  const box = useChart(useMemo(() => chartOption(points, min, grain), [points, min, grain]), ([x]) => {
    const point = points[Math.round(x)];
    if (point?.n) router.push(point.link);
  });
  return <div ref={box} role="img" aria-label={`Share of connections per fps range, per start ${grain}`} style={{ height: 300, cursor: "pointer" }} />;
}
