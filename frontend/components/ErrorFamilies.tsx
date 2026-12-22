// ErrorFamilies.tsx: inside "with errors", the error families and each one's errors as logged (IPs and IDs masked so they group).
// A connection can be in several, so they overlap. A family with one error shows it on its own line, so no number is shown twice.

import TreeRow, { Dropdown } from "./TreeRow";
import { FAMILY_LABELS } from "@/lib/format";
import type { ErrorRow, FamilyRow, Range } from "@backend/queries";

export default function ErrorFamilies({ range, video, families, errors }: { range: Range; video: boolean; families: FamilyRow[]; errors: ErrorRow[] }) {   // The families of one side (video or not)
  return (
    <>
      <p className="tree-hint" style={{ paddingLeft: "62px" }}>A connection can be in several families. Each error is shown exactly as it was logged.</p>
      {families.map((family) => {
        const own = errors.filter((row) => row.family === family.family);
        const name = <span className="family-name">{FAMILY_LABELS[family.family] ?? family.family}</span>;
        const single = own.length === 1 ? <span className="mono error-text">{own[0].signature}</span> : null;
        const row = <TreeRow range={range} label={<>{name}{single}</>} tone="bad" count={family.connections} cohort={{ kind: "errors", video, family: family.family }} depth={2} />;
        if (own.length <= 1) return <div key={family.family}>{row}</div>;
        return (
          <Dropdown key={family.family} row={row}>
            {own.map((error) => (
              <TreeRow key={error.signature} range={range} label={<span className="mono error-text">{error.signature}</span>} tone="bad" count={error.connections}
                cohort={{ kind: "errors", video, family: family.family, signature: error.signature }} depth={3} />
            ))}
          </Dropdown>
        );
      })}
    </>
  );
}
