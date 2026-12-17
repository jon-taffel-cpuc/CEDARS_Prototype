/** Field reference: everything the CET uses, its rule, and where it comes from if a file leaves it out. */

import { FIELD_REF, ZTRM } from '@/lib/cet';

export function FieldReference() {
  return (
    <details className="cet-card">
      <summary className="cursor-pointer text-lg font-bold">Field reference: everything the CET uses, and where it comes from</summary>
      <div className="mt-3 overflow-x-auto">
        <table className="bptbl">
          <thead>
            <tr><th>Field</th><th>Rule</th><th>Meaning</th><th>Source if you leave it out</th></tr>
          </thead>
          <tbody>
            {FIELD_REF.map((f) => (
              <tr key={f.field}>
                <td><code className="text-[12.5px]">{f.field}</code></td>
                <td>{f.rule}</td>
                <td>{f.meaning}</td>
                <td>{f.source.startsWith('**') ? <b>{f.source.replace(/\*\*/g, '')}</b> : f.source}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="cet-note mt-2">
        Optional: UnitIncentiveToOthers, UnitDirectInstallLab and UnitDirectInstallMat (0 when left out). The other ReCET Measure columns (2nd baseline, water energy, refrigerant
        and miscellaneous costs, rate schedules, flags) come from the {ZTRM} template claim; a 2nd-baseline value keeps the template’s ratio to its 1st baseline.
      </p>
    </details>
  );
}
