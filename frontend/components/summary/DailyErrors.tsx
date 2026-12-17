// DailyErrors.tsx: the connections with an error per day (UTC), twice: as a curve, and as a calendar like GitHub's, where a darker blue is a day with
// more of them. One tab per error type, and one with all. The number and its % are on hover; a day in the calendar opens its connections.

import Link from "next/link";
import Tabs from "@/components/charts/Tabs";
import TrendChart, { type Day } from "@/components/charts/TrendChart";
import { ERROR_NAMES, formatDay, formatNumber, percent } from "@/lib/format";
import { cohortView, href, type View } from "@/lib/links";
import { weeksOf, type Days, type Week } from "@/lib/weeks";
import type { DayCount, ErrorType } from "@backend/queries";
import { blueFor } from "./colors";

const STEPS = [0.05, 0.1, 0.2, 0.3, 0.5, 0.75, 1];   // smaller at the start, so one very bad day does not make all the others pale
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const monthOf = (day: string) => new Date(day + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
const describe = ({ errors, total }: Day) => `${formatNumber(errors)} of ${formatNumber(total)} connections (${percent(errors, total)})`;

function monthNames(weeks: Week[]): string[] {   // The month above each week where a new one starts, else ""
  const months = weeks.map((week) => monthOf(week.findLast((day) => day !== null)!));
  return months.map((name, i) => {
    const isNew = name !== months[i - 1];
    const touchesNext = i === 0 && months[2] !== name;   // a first month of one or two weeks has no room for its name
    return isNew && !touchesNext ? name : "";
  });
}

function highestDay(days: Day[]): number {   // The position of the day with the most errors, the first one when several are equal
  const most = Math.max(...days.map(({ errors }) => errors));
  return days.findIndex(({ errors }) => errors === most);
}

function Square({ count, most, view, org }: { count: Day; most: number; view: View; org: string | null }) {   // One day; it opens its connections
  if (count.total === 0) return <span className="day none" data-tip={`${formatDay(count.day)}: no connections`} />;
  const tip = `${formatDay(count.day)}: ${describe(count)}`;
  const hasErrors = count.errors > 0;
  return (
    <Link href={href({ from: count.day, to: count.day, org }, view)} prefetch={false} className={hasErrors ? "day" : "day zero"}
      style={hasErrors ? blueFor(count.errors, most, STEPS) : undefined} data-tip={tip} aria-label={tip} />
  );
}

function Calendar({ weeks, months, days, most, view, org }: { weeks: Week[]; months: string[]; days: Day[]; most: number; view: View; org: string | null }) {   // One column per week; most = the highest day's errors, view = the list a day opens
  const byDay = new Map(days.map((count) => [count.day, count]));
  return (
    <div className="calendar">
      <div className="calendar-week"><i />{WEEKDAYS.map((name) => <i key={name}>{name}</i>)}</div>
      {weeks.map((week, i) => (
        <div key={i} className={i < weeks.length / 2 ? "calendar-week" : "calendar-week right"}>
          <i>{months[i]}</i>
          {week.map((day, weekday) => <span key={weekday}>{day && <Square count={byDay.get(day)!} most={most} view={view} org={org} />}</span>)}
        </div>
      ))}
    </div>
  );
}

export default function DailyErrors({ counts, days, types, partial, org }: { counts: DayCount[]; days: Days; types: ErrorType[]; partial: string[]; org: string | null }) {   // partial = days that are not whole   // The card, or nothing for a single day
  if (days.first === days.last) return null;
  const weeks = weeksOf(days);
  const months = monthNames(weeks);
  const rowsByDay = Map.groupBy(counts, (row) => row.day);

  const countDays = (isCounted: (type: ErrorType | null) => boolean): Day[] =>   // every day shown, with its connections and those with a counted error
    weeks.flat().filter((day) => day !== null).map((day) => {
      let total = 0, errors = 0;
      for (const row of rowsByDay.get(day) ?? []) {
        total += row.connections;
        if (isCounted(row.type)) errors += row.connections;
      }
      return { day, total, errors };
    });

  const tab = (name: string, perDay: Day[], view: View) => {
    const highest = highestDay(perDay);
    return { name, content: (
      <>
        <p className="takeaway">Highest day: <b>{formatDay(perDay[highest].day)}</b>, {describe(perDay[highest])}.</p>
        <TrendChart days={perDay} highest={highest} label={`Connections per day, ${name}`} partial={partial} />
        <Calendar weeks={weeks} months={months} days={perDay} most={perDay[highest].errors} view={view} org={org} />
      </>
    ) };
  };

  const tabs = types.map((type) => tab(ERROR_NAMES[type], countDays((each) => each === type), cohortView({ kind: "type", type })));
  if (types.length > 1) tabs.push(tab("All errors", countDays((type) => type !== null), {}));
  return (
    <section className="card panel" aria-label="Daily errors">
      <div className="panel-head">
        <h2>Daily errors</h2>
        <span className="panel-sub">Number of connections with the error, per day. Click a square to open that day.</span>
      </div>
      <Tabs tabs={tabs} />
    </section>
  );
}
