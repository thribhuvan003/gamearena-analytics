"use client";
// DayScroll.tsx: the scrollbar under a time chart: a small thumb that moves its WINDOW_DAYS window to earlier or later days. None when
// every day fits. Used by TrendChart.tsx and DailyChart.tsx.

import { WINDOW_DAYS } from "./useChart";

export default function DayScroll({ count, start, onChange }: { count: number; start: number; onChange: (start: number) => void }) {
  if (count <= WINDOW_DAYS) return null;
  return <input type="range" className="day-scroll" min={0} max={count - WINDOW_DAYS} value={start} onChange={(event) => onChange(Number(event.target.value))} aria-label="Scroll to earlier or later days" />;
}
