// ErrorFamilies.tsx: inside "with errors", the error families (WebRTC, ICE, WebSocket, media, session, other) and, inside each, its
// common errors in plain words. A connection can be in several families (and several common errors), so they overlap. A family with
// a single common error shows it on the family's own line, so no number is shown twice. Used by Outcomes.tsx.

import TreeRow, { Dropdown } from "./TreeRow";
import { errorLabel, FAMILY_LABELS } from "@/lib/format";
import type { CategoryRow, FamilyRow, Range } from "@backend/queries";

export default function ErrorFamilies({ range, video, families, categories }: { range: Range; video: boolean; families: FamilyRow[]; categories: CategoryRow[] }) {   // The families of one side (video or not). Called by Outcomes
  return (
    <>
      <p className="tree-hint" style={{ paddingLeft: "62px" }}>A connection can be in several families.</p>
      {families.map((family) => {
        const own = categories.filter((row) => row.family === family.family);
        const name = <span className="family-name">{FAMILY_LABELS[family.family] ?? family.family}</span>;
        const single = own.length === 1 ? <span className="muted">{errorLabel(own[0].category, family.family)}</span> : null;
        const row = <TreeRow range={range} label={<>{name}{single}</>} tone="bad" count={family.connections} cohort={{ kind: "errors", video, family: family.family }} depth={2} />;
        if (own.length <= 1) return <div key={family.family}>{row}</div>;
        return (
          <Dropdown key={family.family} row={row}>
            {own.map((category) => (
              <TreeRow key={category.category} range={range} label={errorLabel(category.category, family.family)} tone="bad" count={category.connections}
                cohort={{ kind: "errors", video, family: family.family, category: category.category }} depth={3} />
            ))}
          </Dropdown>
        );
      })}
    </>
  );
}
