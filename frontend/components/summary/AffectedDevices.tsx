// AffectedDevices.tsx: which devices have which errors, from the user agent: a table of device groups by error types. Tabs pick the groups:
// OS, device, browser, or the three together.

import Tabs from "@/components/charts/Tabs";
import { ERROR_NAMES } from "@/lib/format";
import { cohortView, hrefString } from "@/lib/links";
import { getGroups, type ErrorType, type GroupDim, type Range } from "@backend/queries";
import ErrorMatrix from "./ErrorMatrix";

const TABS: { dim: GroupDim; name: string }[] = [
  { dim: "os", name: "OS" }, { dim: "device", name: "Device" }, { dim: "browser", name: "Browser" }, { dim: "combo", name: "OS · Device · Browser" },
];

export default async function AffectedDevices({ range, types }: { range: Range; types: ErrorType[] }) {   // The card. Called by app/summary/page.tsx
  const groups = await getGroups(range);
  const rows = (dim: GroupDim) => groups.filter((group) => group.dim === dim).map(({ name, total, errors }) => ({
    name, total, affected: types.reduce((sum, type) => sum + errors[type], 0),
    cells: types.map((type) => ({ errors: errors[type], href: hrefString(range, cohortView({ kind: "type", type, group: { dim, name } })) })),
  }));
  return (
    <section className="card panel" aria-label="Affected devices">
      <div className="panel-head">
        <h2>Affected devices</h2>
        <span className="panel-sub">Share of each group&apos;s connections with the error. A connection is in one error column only, by priority: WebRTC, ICE, WebSocket, other.</span>
      </div>
      <Tabs tabs={TABS.map(({ dim, name }) => ({ name, content: <ErrorMatrix title={name} columns={types.map((type) => ERROR_NAMES[type])} rows={rows(dim)} /> }))} />
    </section>
  );
}
