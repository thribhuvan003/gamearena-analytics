"use client";
// ErrorMatrix.tsx: one row per device group, one column per error type, the % of the group's connections in each cell. A darker cell is a higher %,
// on one scale for the whole table. The last row is all groups together. The counts are on hover; a cell opens its connections; a column header sorts. Used by AffectedDevices.tsx.

import Link from "next/link";
import { useState } from "react";
import { formatNumber, percent } from "@/lib/format";
import { BLUES, blueFor } from "./colors";

export type Row = { name: string; total: number; affected: number; cells: { errors: number; href: string }[] };   // affected = with any error; cells are in the order of the columns

const MIN_CONNECTIONS = 100;   // a smaller group has no colour and is last when sorting by %: 3 of 5 connections is 60% and says nothing
const STEPS = BLUES.map((_, i) => (i + 1) / BLUES.length);   // equal steps, up to the highest %
const ROWS = 8;                // shown before "Show all"
const isSmall = (row: Row) => row.total < MIN_CONNECTIONS;
const rate = (row: Row, column: number) => row.cells[column].errors / row.total;

export default function ErrorMatrix({ title, columns, rows }: { title: string; columns: string[]; rows: Row[] }) {   // The table; title = what a row is, columns = the error names. Called by AffectedDevices.tsx
  const [sort, setSort] = useState("Connections");
  const [showAll, setShowAll] = useState(false);
  const column = columns.indexOf(sort);   // -1 = not sorted by an error's %
  const sorted = rows.toSorted((a, b) =>
    column >= 0 ? Number(isSmall(a)) - Number(isSmall(b)) || rate(b, column) - rate(a, column)
      : sort === "With an error" ? b.affected - a.affected : b.total - a.total);
  const highest = Math.max(0, ...rows.filter((row) => !isSmall(row)).flatMap((row) => columns.map((_, i) => rate(row, i))));

  const add = (count: (row: Row) => number) => rows.reduce((sum, row) => sum + count(row), 0);   // over all groups, also those not shown yet
  const total = add((row) => row.total);

  const header = (name: string, text = name) => (
    <th key={name} scope="col" aria-sort={sort === name ? "descending" : undefined}>
      <button type="button" title={`Sort by ${name}`} onClick={() => setSort(name)}>{text}{sort === name && " ▼"}</button>
    </th>
  );
  const cell = (row: Row, i: number) => {
    const { errors, href } = row.cells[i];
    const tip = `${row.name} · ${columns[i]}\nAffected connections: ${formatNumber(errors)}\nTotal connections: ${formatNumber(row.total)}\nError rate: ${percent(errors, row.total)}`;
    if (errors === 0) return <span className="cell zero" data-tip={tip}>0%</span>;
    const style = isSmall(row) ? undefined : blueFor(rate(row, i), highest, STEPS);
    return <Link href={href} prefetch={false} className="cell" style={style} data-tip={tip} aria-label={tip}>{percent(errors, row.total)}</Link>;
  };

  return (
    <div>
      <table className="matrix">
        <thead>
          <tr><th scope="col">{title}</th>{header("Connections")}{header("With an error")}{columns.map((name) => header(name, name.split(" ")[0]))}</tr>
        </thead>
        <tbody>
          {(showAll ? sorted : sorted.slice(0, ROWS)).map((row) => (
            <tr key={row.name} className={isSmall(row) ? "small" : undefined}>
              <th scope="row">{row.name}{isSmall(row) && <small title={`Fewer than ${MIN_CONNECTIONS} connections: the rate is not reliable`}>low sample</small>}</th>
              <td>{formatNumber(row.total)}</td>
              <td>{formatNumber(row.affected)}</td>
              {columns.map((name, i) => <td key={name}>{cell(row, i)}</td>)}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">All {rows.length} groups</th>
            <td>{formatNumber(total)}</td>
            <td>{formatNumber(add((row) => row.affected))}</td>
            {columns.map((name, i) => <td key={name}>{percent(add((row) => row.cells[i].errors), total)}</td>)}
          </tr>
        </tfoot>
      </table>
      {rows.length > ROWS && <button type="button" className="show-all" onClick={() => setShowAll(!showAll)}>{showAll ? "Show fewer" : `Show all ${rows.length}`}</button>}
    </div>
  );
}
