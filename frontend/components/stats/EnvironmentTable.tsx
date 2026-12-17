"use client";
// EnvironmentTable.tsx: one row per OS · browser with its connections and typical value, the value also as a bar from 0, and every
// smaller group in one "Other" row at the end, which opens to list them (no typical value: too few). Click a column head to sort by it.
// Every count opens its connections.

import Link from "next/link";
import { useState } from "react";
import { formatNumber, formatReading } from "@/lib/format";

export type Row = { label: string; n: number; value: number; link: string | null };   // link null = unknown OS or browser
type Small = Omit<Row, "value">;

export default function EnvironmentTable({ rows, other, name, unit, color, min }: { rows: Row[]; other: { rows: Small[]; link: string }; name: string; unit: string; color: string; min: number }) {
  const [by, setBy] = useState<"n" | "value">("n");
  const [desc, setDesc] = useState(true);
  const [open, setOpen] = useState(false);
  const otherN = other.rows.reduce((all, { n }) => all + n, 0);
  const sorted = [...rows].sort((a, b) => (desc ? b[by] - a[by] : a[by] - b[by]));
  const max = Math.max(0, ...rows.map((row) => row.value));
  const head = (column: "n" | "value", text: string) => (
    <th className="num"><button type="button" onClick={() => (by === column ? setDesc(!desc) : (setBy(column), setDesc(true)))}>
      {text}{by === column ? (desc ? " ↓" : " ↑") : ""}
    </button></th>
  );
  const linked = (link: string | null, text: React.ReactNode) => (link ? <Link href={link} prefetch={false}>{text}</Link> : text);
  return (
    <table className="env-table">
      <thead><tr><th>Platform</th>{head("n", "Connections")}{head("value", name)}</tr></thead>
      <tbody>
        {sorted.map((row) => (
          <tr key={row.label}>
            <td>{linked(row.link, row.label)}</td>
            <td className="num">{linked(row.link, formatNumber(row.n))}</td>
            <td className="num"><span className="env-bar"><i style={{ width: `${(row.value / max) * 100}%`, background: color }} /><span><b>{formatReading(row.value)}</b> {unit}</span></span></td>
          </tr>
        ))}
        {otherN > 0 && (
          <tr className="env-other">
            <td><button type="button" className="env-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
              {open ? "▾" : "▸"} Other: {other.rows.length} platforms under {min} connections each
            </button></td>
            <td className="num">{linked(other.link, formatNumber(otherN))}</td>
            <td className="num">—</td>
          </tr>
        )}
        {open && other.rows.map((row) => (
          <tr key={row.label} className="env-small">
            <td>{linked(row.link, row.label)}</td>
            <td className="num">{linked(row.link, formatNumber(row.n))}</td>
            <td className="num">—</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
