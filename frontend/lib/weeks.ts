// weeks.ts: the days and weeks behind Daily errors and the /stats weekly card; every day is in a week, also those without connections, so a gap stays visible.

import type { Range } from "@backend/queries";

export type Days = { first: string; last: string };   // the first and last day shown, "2026-08-03"
export type Week = (string | null)[];                 // seven days; null = outside the days shown

const DAY = 86_400_000;

export function shownDays(range: Range, data: { first: string | null; last: string | null }): Days {   // The dates asked for, cut to the days with connections so a chart has no empty years; only used when there are connections
  return { first: range.from && range.from > data.first! ? range.from : data.first!, last: range.to && range.to < data.last! ? range.to : data.last! };
}

export function weeksOf({ first, last }: Days): Week[] {   // Every week (UTC, from Sunday) from the first to the last day
  const start = new Date(first + "T00:00:00Z");
  const firstWeek = start.getTime() - start.getUTCDay() * DAY;
  const weeks: Week[] = [];
  for (let week = firstWeek; week <= Date.parse(last + "T00:00:00Z"); week += 7 * DAY) {
    const days = Array.from({ length: 7 }, (_, i) => new Date(week + i * DAY).toISOString().slice(0, 10));
    weeks.push(days.map((day) => (day >= first && day <= last ? day : null)));
  }
  return weeks;
}
