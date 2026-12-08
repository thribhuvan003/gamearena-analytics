// Devices.tsx: which errors happen on which devices. One card with three closed dropdowns: device type, operating system and browser.
// Each opens to its names (most connections first, Unknown last): connections, how many had errors, its most common errors, and the
// rest of its errors in a closed "more errors" dropdown.
// Every number opens its connections. Used by app/page.tsx.

import TreeRow, { Dropdown } from "./TreeRow";
import { AGENT_TITLES, FAMILY_LABELS, formatNumber, percent } from "@/lib/format";
import { AGENT_DIMS, getAgentErrors, getAgents, type AgentDim, type AgentErrorRow, type AgentRow, type Range } from "@backend/queries";

const TOP_ERRORS = 4;   // errors shown open per device type, OS or browser; the rest are one click away

export default async function Devices({ range }: { range: Range }) {   // Reads the numbers once and lays out the three dropdowns. Called by app/page.tsx
  const [rows, errors] = await Promise.all([getAgents(range), getAgentErrors(range)]);
  const devices = rows.filter((row) => row.dim === "device");
  const total = String(devices.reduce((sum, row) => sum + Number(row.connections), 0));
  if (total === "0") return null;

  return (
    <section className="card tree devices" aria-label="Errors by device, operating system and browser">
      <div className="tree-head"><span>Errors by device, operating system and browser</span></div>
      <p className="tree-hint">From each connection&apos;s user agent. Brave sends Chrome&apos;s exact user agent, so it counts as Chrome.</p>
      {AGENT_DIMS.map((dim) => (
        <Dropdown key={dim} row={<Heading label={AGENT_TITLES[dim]} depth={0} />}>
          {namesOf(rows, dim).map((name) => <Name key={name.grp} range={range} dim={dim} name={name} total={total}
            errors={errors.filter((row) => row.dim === dim && row.grp === name.grp)} />)}
        </Dropdown>
      ))}
    </section>
  );
}

function namesOf(rows: AgentRow[], dim: AgentDim): AgentRow[] {   // One dimension's names, most connections first, Unknown last. Called by Devices
  const names = rows.filter((row) => row.dim === dim);
  return [...names.filter((row) => row.grp !== "Unknown"), ...names.filter((row) => row.grp === "Unknown")];
}

function Heading({ label, depth }: { label: string; depth: number }) {   // A dropdown row with no number of its own. Called by Devices and Name
  return <span className="tree-row" style={{ paddingLeft: `${18 + depth * 22}px` }}><span className="tree-label">{label}</span><span /><span /></span>;
}

function Name({ range, dim, name, total, errors }: { range: Range; dim: AgentDim; name: AgentRow; total: string; errors: AgentErrorRow[] }) {   // One name: how many had errors, its most common errors, then the rest. Called by Devices
  const label = <>{name.grp}<span className="muted"> · {formatNumber(name.with_errors)} ({percent(name.with_errors, name.connections)}) had errors</span></>;
  return (
    <Dropdown row={<TreeRow range={range} label={label} tone={name.grp === "Unknown" ? "quiet" : "ok"} count={name.connections} whole={total} cohort={{ kind: "agent", dim, group: name.grp }} depth={1} />}>
      <p className="tree-hint" style={{ paddingLeft: "84px" }}>{errors.length === 0 ? "No errors recorded" : "Most common errors (share of these connections; one connection can have several)"}</p>
      {errors.slice(0, TOP_ERRORS).map((error) => <ErrorRow key={`${error.event_family} ${error.signature}`} range={range} dim={dim} name={name} error={error} />)}
      {errors.length > TOP_ERRORS && (
        <Dropdown row={<Heading label={`${errors.length - TOP_ERRORS} more ${errors.length - TOP_ERRORS === 1 ? "error" : "errors"}`} depth={3} />}>
          {errors.slice(TOP_ERRORS).map((error) => <ErrorRow key={`${error.event_family} ${error.signature}`} range={range} dim={dim} name={name} error={error} />)}
        </Dropdown>
      )}
    </Dropdown>
  );
}

function ErrorRow({ range, dim, name, error }: { range: Range; dim: AgentDim; name: AgentRow; error: AgentErrorRow }) {   // One exact error: how many of this name's connections had it. Called by Name
  return <TreeRow range={range} tone="bad" count={error.connections} whole={name.connections} depth={3}
    label={<><span className="family-name">{FAMILY_LABELS[error.event_family] ?? error.event_family}</span><span className="mono error-text">{error.signature}</span></>}
    cohort={{ kind: "agent", dim, group: name.grp, family: error.event_family, signature: error.signature }} />;
}
