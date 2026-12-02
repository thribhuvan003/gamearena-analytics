// Pathway.tsx: the whole page in one tree. Every client connection is in exactly one leaf, and every node is the sum of the nodes under it, so nothing is shown twice:
// video started (how it ended: normal ends green, problem ends red, each opening to its exact message) and no video (how far it got, then how it ended,
// then the error group and message, or the last stage). Used by app/page.tsx; every number opens its connections.

import Link from "next/link";
import { END_REASON_LABELS, formatNumber, GROUP_LABELS, percent, REACHED_LABELS, stageLabel } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import { END_REASONS, getOverview, getPathway, type EndReason, type PathKey, type PathRow, type Range } from "@backend/queries";

type Node = { label: string; tone: string; path: PathKey; count: number; mono?: boolean; children: Node[] };

const PROBLEM_ENDS: readonly EndReason[] = ["client_vanished", "network_lost", "server_closed"];   // ends decided by the server's socket message
const NORMAL_ENDS: readonly EndReason[] = ["client_closed", "host_left"];

const total = (rows: PathRow[]) => rows.reduce((sum, row) => sum + Number(row.connections), 0);   // connections in these rows

function split<K>(rows: PathRow[], key: (row: PathRow) => K): [K, PathRow[]][] {   // Rows grouped by one value, biggest group first. Called by the node builders below
  const groups = new Map<K, PathRow[]>();
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row]);
  return [...groups].sort((a, b) => total(b[1]) - total(a[1]));
}

function details(rows: PathRow[], base: PathKey): Node[] {   // Leaves: the exact message that decided the ending. Called by endings
  return split(rows, (row) => row.end_detail).map(([detail, sub]) => ({ label: detail ?? "No message recorded", tone: "bad", mono: true, path: { ...base, detail }, count: total(sub), children: [] }));
}

function endings(rows: PathRow[], base: PathKey, video: boolean): Node[] {   // How these connections ended, in the fixed order; each problem ending opens to its group and message, a normal end without video to its last stage. Called by buildTree
  return END_REASONS.flatMap((reason) => {
    const sub = rows.filter((row) => row.end_reason === reason);
    if (sub.length === 0) return [];
    const path = { ...base, reason };
    const tone = reason === "no_end_recorded" ? "quiet" : NORMAL_ENDS.includes(reason) ? (video ? "ok" : "quiet") : "bad";
    const children = reason === "error"
      ? split(sub, (row) => row.cause_group).map(([group, inGroup]) => ({ label: GROUP_LABELS[group ?? ""] ?? "No group", tone: "bad", path: { ...path, group }, count: total(inGroup), children: details(inGroup, { ...path, group }) }))
      : PROBLEM_ENDS.includes(reason) ? details(sub, path)
      : !video && NORMAL_ENDS.includes(reason) ? split(sub, (row) => row.last_stage).map(([stage, atStage]) => ({ label: stageLabel(stage), tone: "quiet", path: { ...path, stage }, count: total(atStage), children: [] }))
      : [];
    return [{ label: END_REASON_LABELS[reason], tone, path, count: total(sub), children }];
  });
}

function buildTree(rows: PathRow[]): Node[] {   // Video started and no video, with everything under them. Called by Pathway
  const video = rows.filter((row) => row.video);
  const none = rows.filter((row) => !row.video);
  const reached = ["server", "client", "ice"].flatMap((step) => {
    const sub = none.filter((row) => row.reached === step);
    return sub.length === 0 ? [] : [{ label: REACHED_LABELS[step], tone: "bad", path: { video: false, reached: step }, count: total(sub), children: endings(sub, { video: false, reached: step }, false) }];
  });
  return [
    { label: "Video started", tone: "ok", path: { video: true }, count: total(video), children: endings(video, { video: true }, true) },
    { label: "No video", tone: "bad", path: { video: false }, count: total(none), children: reached },
  ];
}

export default async function Pathway({ range }: { range: Range }) {   // Reads the pathway counts and lays out the tree. Called by app/page.tsx
  const [overview, rows] = await Promise.all([getOverview(range), getPathway(range)]);
  const tree = buildTree(rows);
  return (
    <section className="card tree" aria-label="Client connection pathway">
      <div className="tree-head">
        <span>Client connections</span>
        <Link href={href(range, cohortView({ kind: "all" }))} prefetch={false} scroll={false} className="num-link">{formatNumber(overview.total)}</Link>
      </div>
      {tree.map((node) => <Branch key={node.label} range={range} node={node} depth={0} whole={Number(overview.total)} />)}
    </section>
  );
}

function fold(node: Node): Node & { notes: string[] } {   // A node with a single child shows that child on its own line, not as a second row with the same number. Called by Branch
  const notes: string[] = [];
  let current = node;
  while (current.children.length === 1) {
    const child = current.children[0];
    notes.push(child.label);
    current = { ...current, path: child.path, children: child.children };
  }
  return { ...current, notes };
}

function Branch({ range, node: raw, depth, whole }: { range: Range; node: Node; depth: number; whole: number }) {   // One node: its label and count (a link to its connections), and its children when it has any. Called by Pathway and by itself
  const node = fold(raw);
  const row = (
    <span className="tree-row" style={{ paddingLeft: `${18 + depth * 22}px` }}>
      <span className={`tree-label ${node.mono ? "mono" : ""}`}><i className={`dot ${node.tone}`} aria-hidden="true" />
        <span>{node.label}{node.notes.map((note) => <small key={note} className="tree-note mono">{note}</small>)}</span>
      </span>
      {depth === 0 && <span className="muted">{percent(node.count, whole)}</span>}
      <Link href={href(range, cohortView({ kind: "path", path: node.path }))} prefetch={false} scroll={false} className={`num-link ${node.tone === "bad" ? "bad" : ""}`}>{formatNumber(node.count)}</Link>
    </span>
  );
  if (node.children.length === 0) return <div className="tree-leaf">{row}</div>;
  return (
    <details open={depth === 0}>
      <summary>{row}</summary>
      {node.children.map((child) => <Branch key={JSON.stringify(child.path)} range={range} node={child} depth={depth + 1} whole={whole} />)}
    </details>
  );
}
