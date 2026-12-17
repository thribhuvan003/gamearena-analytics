"use client";
// useChart.ts: draws one Apache ECharts chart into a box and keeps it fitted to the box. Used by every chart. Also the day axis the time
// charts share: the latest WINDOW_DAYS points (DayScroll under the chart moves the window), the last day always labelled, and partial
// days drawn dashed.

import { BarChart, LineChart, PieChart, type BarSeriesOption, type LineSeriesOption, type PieSeriesOption } from "echarts/charts";
import {
  DataZoomComponent, GridComponent, MarkLineComponent, TooltipComponent,
  type DataZoomComponentOption, type GridComponentOption, type MarkLineComponentOption, type TooltipComponentOption,
} from "echarts/components";
import { init, use, type ComposeOption } from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import { useEffect, useRef, useState, type RefObject } from "react";
import type { ECharts } from "echarts/core";

use([LineChart, BarChart, PieChart, GridComponent, TooltipComponent, DataZoomComponent, MarkLineComponent, SVGRenderer]);   // Only what these charts need, to keep the download small

export type ChartOption = ComposeOption<
  LineSeriesOption | BarSeriesOption | PieSeriesOption | GridComponentOption | TooltipComponentOption | DataZoomComponentOption | MarkLineComponentOption
>;

export const INK = "#1d1d1f";
export const GREY_INK = "#6e6e73";
export const BARE_AXIS = { axisLine: { show: false }, axisTick: { show: false }, splitLine: { show: false } };   // an axis with labels only
const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';
export const WINDOW_DAYS = 30;   // the points a time chart shows at once, opening at its newest point

// The x-axis and window of a chart with one point per day (or week), oldest first. The grid needs ZOOM_ROOM px at the bottom.
export const ZOOM_ROOM = 32;
export function dayAxis(labels: string[]): Pick<ChartOption, "xAxis" | "dataZoom"> {
  const last = labels.length - 1, start = Math.max(0, labels.length - WINDOW_DAYS);
  const step = Math.max(1, Math.ceil((last - start + 1) / 7));   // about seven labels in the window, counted back from the last day
  return {
    xAxis: {
      type: "category", data: labels, boundaryGap: false, ...BARE_AXIS, axisLine: { show: true, lineStyle: { color: "#d2d2d7" } },
      axisLabel: { color: GREY_INK, interval: (index: number) => (last - index) % step === 0 },
    },
    dataZoom: start === 0 ? [] : [{ type: "slider", show: false, startValue: start, endValue: last, filterMode: "none" }],   // the window; DayScroll moves it, the scale stays
  };
}

// One line split at partial days: solid where whole, dashed from each partial point to its neighbours. "-" = no point.
export function partialSplit(values: (number | null)[], partial: boolean[]): { solid: (number | "-")[]; dashed: (number | "-")[] } {
  const near = (i: number) => partial[i] || partial[i - 1] === true || partial[i + 1] === true;
  return {
    solid: values.map((value, i) => (value === null || partial[i] ? "-" : value)),
    dashed: values.map((value, i) => (value === null || !near(i) ? "-" : value)),
  };
}

// The first point of a time chart's window: the newest WINDOW_DAYS points, until it is moved; back to the newest when new days arrive.
export function useDayWindow(count: number): [number, (start: number) => void] {
  const latest = Math.max(0, count - WINDOW_DAYS);
  const [moved, setMoved] = useState({ latest, start: latest });
  return [moved.latest === latest ? moved.start : latest, (start) => setMoved({ latest, start })];
}

// The ref for the chart's box; redraws when the option changes (memoize it). onClick, if given, gets the clicked grid position [x, y],
// or [dataIndex] for a pie slice. start, if given, moves a time chart's window to that first point.
export function useChart(option: ChartOption, onClick?: (position: number[]) => void, start?: number): RefObject<HTMLDivElement | null> {
  const box = useRef<HTMLDivElement>(null);
  const shown = useRef<ECharts | null>(null);
  const click = useRef(onClick);
  click.current = onClick;
  useEffect(() => {
    if (!box.current) return;
    const chart = init(box.current, undefined, { renderer: "svg" });
    shown.current = chart;
    chart.setOption({ textStyle: { fontFamily: FONT }, animation: false, ...option });
    // Anywhere in the plot, not only on a point or bar: the clicked pixel's position on the axes.
    chart.getZr().on("click", ({ offsetX, offsetY }) => {
      if (!click.current || !option.grid || !chart.containPixel("grid", [offsetX, offsetY])) return;
      click.current(chart.convertFromPixel("grid", [offsetX, offsetY]));
    });
    chart.on("click", ({ seriesType, dataIndex }) => { if (seriesType === "pie") click.current?.([dataIndex]); });
    const resize = new ResizeObserver(() => chart.resize());
    resize.observe(box.current);
    return () => { resize.disconnect(); chart.dispose(); };
  }, [option]);
  useEffect(() => {
    if (start !== undefined) shown.current?.dispatchAction({ type: "dataZoom", startValue: start, endValue: start + WINDOW_DAYS - 1 });
  }, [option, start]);
  return box;
}
