"use client";
// useChart.ts: draws one Apache ECharts chart into a box and keeps it fitted to the box. Used by every chart. Also the day axis the time
// charts share: zoom on the latest ZOOM_DAYS points, the last day always labelled, and partial days drawn dashed.

import { BarChart, LineChart, PieChart, ScatterChart, type BarSeriesOption, type LineSeriesOption, type PieSeriesOption, type ScatterSeriesOption } from "echarts/charts";
import {
  DataZoomComponent, GridComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent,
  type DataZoomComponentOption, type GridComponentOption, type MarkAreaComponentOption, type MarkLineComponentOption, type TooltipComponentOption,
} from "echarts/components";
import { init, use, type ComposeOption } from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import { useEffect, useRef, type RefObject } from "react";

use([LineChart, BarChart, PieChart, ScatterChart, GridComponent, TooltipComponent, DataZoomComponent, MarkLineComponent, MarkAreaComponent, SVGRenderer]);   // Only what these charts need, to keep the download small

export type ChartOption = ComposeOption<
  LineSeriesOption | BarSeriesOption | PieSeriesOption | ScatterSeriesOption | GridComponentOption | TooltipComponentOption | DataZoomComponentOption | MarkLineComponentOption | MarkAreaComponentOption
>;

export const INK = "#1d1d1f";
export const GREY_INK = "#6e6e73";
export const BARE_AXIS = { axisLine: { show: false }, axisTick: { show: false }, splitLine: { show: false } };   // an axis with labels only
const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';
const ZOOM_DAYS = 30;   // the window a time chart opens on, ending at its newest point

// The x-axis and zoom of a chart with one point per day (or week), oldest first. The grid needs ZOOM_ROOM px at the bottom.
export const ZOOM_ROOM = 64;
export function dayAxis(labels: string[]): Pick<ChartOption, "xAxis" | "dataZoom"> {
  const last = labels.length - 1, start = Math.max(0, labels.length - ZOOM_DAYS);
  const step = Math.max(1, Math.ceil((last - start + 1) / 7));   // about seven labels in the window, counted back from the last day
  return {
    xAxis: {
      type: "category", data: labels, boundaryGap: false, ...BARE_AXIS, axisLine: { show: true, lineStyle: { color: "#d2d2d7" } },
      axisLabel: { color: GREY_INK, interval: (index: number) => (last - index) % step === 0 },
    },
    dataZoom: last < 1 ? [] : [
      { type: "inside", startValue: start, endValue: last },
      { type: "slider", startValue: start, endValue: last, height: 18, bottom: 8, showDetail: false, brushSelect: false, labelFormatter: "" },
    ],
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

// The ref for the chart's box; redraws when the option changes (memoize it). onClick, if given, gets the clicked grid position [x, y],
// or [dataIndex] for a pie slice.
export function useChart(option: ChartOption, onClick?: (position: number[]) => void): RefObject<HTMLDivElement | null> {
  const box = useRef<HTMLDivElement>(null);
  const click = useRef(onClick);
  click.current = onClick;
  useEffect(() => {
    if (!box.current) return;
    const chart = init(box.current, undefined, { renderer: "svg" });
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
  return box;
}
