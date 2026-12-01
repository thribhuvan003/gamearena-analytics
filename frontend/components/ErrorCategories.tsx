// ErrorCategories.tsx: client errors in WebRTC, WebSocket, Media / decoding and Other cards; inside each, one row per event (e.g. pipeline.connect.failure)
// that opens to its code + reason/text rows. Every number is distinct connections and opens its drill-down. Used by app/page.tsx.

import Link from "next/link";
import { formatNumber } from "@/lib/format";
import { cohortView, href } from "@/lib/links";
import { CATEGORIES, getCategories, getGroups, getSignatures, type Cohort, type Counts, type GroupRow, type Range, type SignatureRow } from "@backend/queries";

export default async function ErrorCategories({ range }: { range: Range }) {   // Reads category, code-group and text counts, and shows each category that has errors. Called by app/page.tsx
  const [categories, groups, signatures] = await Promise.all([getCategories(range), getGroups(range), getSignatures(range)]);
  const shown = CATEGORIES.filter((name) => categories.some((row) => row.category === name));
  if (shown.length === 0) return <p className="empty">No error-level events associated with client connections in this range.</p>;

  return (
    <div className="categories">
      {shown.map((name) => {
        const totals = categories.find((row) => row.category === name)!;
        const slug = `cat-${name.replace(/\W+/g, "-")}`;
        return (
          <section key={name} className="card category" aria-labelledby={slug}>
            <header className="category-head">
              <h3 id={slug}>{name}</h3>
              <Numbers range={range} counts={totals} cohort={(outcome) => ({ kind: "category", category: name, outcome })} />
            </header>
            <ul className="signatures">
              {groups.filter((group) => group.category === name).map((group) => (
                <Group key={groupKey(group)} range={range} group={group} texts={signatures.filter((row) => inGroup(row, group))} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function groupKey(group: GroupRow): string {   // The group's identity as JSON [category, event]; also its drill-down key. Called by ErrorCategories and Group
  return JSON.stringify([group.category, group.event]);
}

function inGroup(row: SignatureRow, group: GroupRow): boolean {   // True when a code + text row belongs under this event group (same rule as the SQL). Called by ErrorCategories
  return row.category === group.category && row.event === group.event;
}

function Detail({ row }: { row: SignatureRow }) {   // A row's code tag and its recorded reason/text, as stored; blank when the payload has none. Called by Group
  return <p className="signature-text">{row.code !== null && <span className="event-tag">code {row.code}</span>}{row.text ?? ""}</p>;
}

function Group({ range, group, texts }: { range: Range; group: GroupRow; texts: SignatureRow[] }) {   // One event row; with several code/text rows it opens to list them, with one it shows it inline. Called by ErrorCategories
  const key = groupKey(group);
  const title = group.event;
  const numbers = <Numbers range={range} counts={group} cohort={(outcome) => ({ kind: "group", key, outcome })} />;
  if (texts.length === 1) {
    const [only] = texts;
    return (
      <li className="signature">
        <div className="signature-name">
          <span className="mono">{title}</span>
          <Detail row={only} />
        </div>
        {numbers}
      </li>
    );
  }
  return (
    <li className="group">
      <details>
        <summary className="signature">
          <div className="signature-name">
            <span className="mono"><span className="disclosure-arrow" aria-hidden="true">›</span>{title}</span>
            <p className="signature-text">{texts.length} code / reason rows. A connection with two of them is counted once here.</p>
          </div>
          {numbers}
        </summary>
        <ul className="texts">
          {texts.map((row) => (
            <li key={`${row.code}|${row.text}`} className="signature text-row">
              <div className="signature-name">
                <Detail row={row} />
              </div>
              <Numbers range={range} counts={row} cohort={(outcome) => ({ kind: "signature", signature: row, outcome })} />
            </li>
          ))}
        </ul>
      </details>
    </li>
  );
}

function Numbers({ range, counts, cohort }: { range: Range; counts: Counts; cohort: (outcome: Cohort["outcome"]) => Cohort }) {   // Distinct connections, with and without recorded pipeline success, each linking to its matching list. Called for each category, group and text
  const cell = (outcome: Cohort["outcome"], label: string, value: string, tone?: string) => (   // One labelled number linking to its outcome's connections. Called three times below
    <Link href={href(range, cohortView(cohort(outcome)))} prefetch={false} scroll={false} className={`num${tone ? ` ${tone}` : ""}`}>
      <span>{label}</span><strong>{formatNumber(value)}</strong>
    </Link>
  );
  return (
    <div className="numbers">
      <div className="num-row">
        {cell("all", "Total", counts.total)}
        {cell("connected", "Pipeline success recorded", counts.connected)}
        {cell("not_connected", "Pipeline success not recorded", counts.not_connected)}
      </div>
    </div>
  );
}
