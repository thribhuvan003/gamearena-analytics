"use client";
// EnvironmentTable.tsx: one row per OS · browser with its connections and typical value, the value also as a bar from 0, and every
// smaller group in one "Other" row at the end. Click a column head to sort by it. Every row opens its connections.

import Link from "next/link";
import { useState } from "react";
import { formatNumber, formatReading } from "@/lib/format";

export type Row = { label: string; n: number; value: number; link: string | null };   // link null = unknown OS or browser

export default function EnvironmentTable({ rows, other, name, unit, color, min }: { rows: Row[]; other: { n: number; link: string }; name: string; unit: string; color: string; min: number }) {
  const [by, setBy] = useState<"n" | "value">("n");
  const [desc, setDesc] = useState(true);
  const sorted = [...rows].sort((a, b) => (desc ? b[by] - a[by] : a[by] - b[by]));
  const max = Math.max(0, ...rows.map((row) => row.value));
  const head = (column: "n" | "value", text: string) => (
    <th className="num"><button type="button" onClick={() => (by === column ? setDesc(!desc) : (setBy(column), setDesc(true)))}>
      {text}{by === column ? (desc ? " ↓" : " ↑") : ""}
    </button></th>
  );
  const open = (link: string | null, text: React.ReactNode) => (link ? <Link href={link} prefetch={false}>{text}</Link> : text);
  return (
    <table className="env-table">
      <thead><tr><th>Platform</th>{head("n", "Connections")}{head("value", name)}</tr></thead>
      <tbody>
        {sorted.map((row) => (
          <tr key={row.label}>
            <td>{open(row.link, row.label)}</td>
            <td className="num">{open(row.link, formatNumber(row.n))}</td>
            <td className="num"><span className="env-bar"><i style={{ width: `${(row.value / max) * 100}%`, background: color }} /><span><b>{formatReading(row.value)}</b> {unit}</span></span></td>
          </tr>
        ))}
        {other.n > 0 && (
          <tr className="env-other">
            <td>{open(other.link, `Other (under ${min} connections each)`)}</td>
            <td className="num">{open(other.link, formatNumber(other.n))}</td>
            <td className="num">—</td>
          </tr>
        )}
      </tbody>
    </table>
  );
}
