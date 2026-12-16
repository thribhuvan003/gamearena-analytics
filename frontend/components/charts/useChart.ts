"use client";
// useChart.ts: draws one Apache ECharts chart into a box and keeps it fitted to the box. Used by every chart.

import { BarChart, LineChart, type BarSeriesOption, type LineSeriesOption } from "echarts/charts";
import { GridComponent, TooltipComponent, type GridComponentOption, type TooltipComponentOption } from "echarts/components";
import { init, use, type ComposeOption } from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import { useEffect, useRef, type RefObject } from "react";

use([LineChart, BarChart, GridComponent, TooltipComponent, SVGRenderer]);   // Only what these charts need, to keep the download small

export type ChartOption = ComposeOption<LineSeriesOption | BarSeriesOption | GridComponentOption | TooltipComponentOption>;

export const INK = "#1d1d1f";
export const GREY_INK = "#6e6e73";
export const BARE_AXIS = { axisLine: { show: false }, axisTick: { show: false }, splitLine: { show: false } };   // an axis with labels only
const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';

// The ref for the chart's box; redraws when the option changes (memoize it). onClick, if given, gets the clicked grid position [x, y].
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
      if (!click.current || !chart.containPixel("grid", [offsetX, offsetY])) return;
      click.current(chart.convertFromPixel("grid", [offsetX, offsetY]));
    });
    const resize = new ResizeObserver(() => chart.resize());
    resize.observe(box.current);
    return () => { resize.disconnect(); chart.dispose(); };
  }, [option]);
  return box;
}
