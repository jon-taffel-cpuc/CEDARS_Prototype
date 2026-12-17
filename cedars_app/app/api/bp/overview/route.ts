/**
 * Applications for the 2028-2035 cycle, one row per PA: draft status and
 * results as last saved, the filed application (blank until one is
 * uploaded), and reference budgets.
 *
 * GET /api/bp/overview
 */

import { BP_CYCLE } from '@/lib/bp-calc';
import { loadReference } from '@/lib/bp-server';
import { PAS } from '@/lib/cedars-meta';
import { errorResponse, n, nOrNull, rows, T } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

const TS = `'YYYY-MM-DD"T"HH24:MI:SSTZH:TZM'`;

export async function GET() {
  try {
    const [drafts, branches, uploads, seeds, ref] = await Promise.all([
      rows(
        `SELECT PA, STATUS, TO_VARCHAR(FILED_AT) AS FILED_AT, SAVED_BY, TO_VARCHAR(SAVED_AT, ${TS}) AS SAVED_AT,
                SUMMARY:programs::NUMBER AS PROGRAMS, SUMMARY:measures::NUMBER AS MEASURES,
                SUMMARY:all:budget::FLOAT AS BUDGET, SUMMARY:all:tsb::FLOAT AS TSB, SUMMARY:all:trc::FLOAT AS TRC,
                SUMMARY:p1:budget::FLOAT AS BUDGET_P1
           FROM ${T.bpCurrent} WHERE CYCLE = ? AND VERSION_KEY = 'main'`,
        [BP_CYCLE],
      ),
      rows(`SELECT PA, COUNT(*) AS N FROM ${T.bpCurrent} WHERE CYCLE = ? AND VERSION_KEY <> 'main' GROUP BY 1`, [BP_CYCLE]),
      rows(
        `WITH u AS (
           SELECT * FROM ${T.bpUpload} WHERE REMOVED_AT IS NULL
           QUALIFY ROW_NUMBER() OVER (PARTITION BY PA ORDER BY UPLOADED_AT DESC) = 1)
         SELECT u.PA, u.SOURCE_FILE, u.CYCLE, TO_VARCHAR(u.UPLOADED_AT, ${TS}) AS AT,
                SUM(IFF(f.METRIC = 'BUDGET' AND f.PROGRAM_YEAR BETWEEN 2028 AND 2035, f.VALUE, NULL)) AS BUDGET,
                SUM(IFF(f.METRIC = 'BUDGET' AND f.PROGRAM_YEAR BETWEEN 2028 AND 2031, f.VALUE, NULL)) AS BUDGET_P1,
                SUM(IFF(f.METRIC = 'TSB' AND f.PROGRAM_YEAR BETWEEN 2028 AND 2035, f.VALUE, NULL)) AS TSB,
                LISTAGG(DISTINCT IFF(f.PROGRAM_YEAR BETWEEN 2028 AND 2035, f.PROGRAM_YEAR, NULL), ',') AS YEARS
           FROM u LEFT JOIN ${T.bpFiled} f ON f.UPLOAD_ID = u.UPLOAD_ID AND f.LEVEL = 'PA'
          GROUP BY 1, 2, 3, 4`,
      ),
      rows(`SELECT PA, COUNT(*) AS N FROM ${T.bpSeed} GROUP BY 1`),
      loadReference(null),
    ]);
    const by = <R extends Record<string, unknown>>(rs: R[]) => new Map(rs.map((r) => [String(r.PA), r]));
    const D = by(drafts),
      B = by(branches),
      U = by(uploads),
      S = by(seeds);
    const total = (o: Record<number, number> | undefined) => (o && Object.keys(o).length ? Object.values(o).reduce((a, b) => a + b, 0) : null);
    return Response.json({
      cycle: BP_CYCLE,
      rows: PAS.map((p) => {
        const d = D.get(p.id);
        const u = U.get(p.id);
        return {
          pa: p.id,
          short: p.short,
          name: p.name,
          type: p.type,
          status: d ? String(d.STATUS) : 'Not started',
          filedAt: (d?.FILED_AT as string) ?? null,
          savedBy: (d?.SAVED_BY as string) ?? null,
          savedAt: (d?.SAVED_AT as string) ?? null,
          programs: d ? n(d.PROGRAMS) : null,
          measures: d ? n(d.MEASURES) : null,
          budget: d ? nOrNull(d.BUDGET) : null,
          budgetP1: d ? nOrNull(d.BUDGET_P1) : null,
          tsb: d ? nOrNull(d.TSB) : null,
          trc: d ? nOrNull(d.TRC) : null,
          branches: n(B.get(p.id)?.N),
          seedPrograms: n(S.get(p.id)?.N),
          filed: u
            ? {
                file: String(u.SOURCE_FILE),
                cycle: String(u.CYCLE ?? ''),
                uploadedAt: String(u.AT),
                budget: nOrNull(u.BUDGET),
                budgetP1: nOrNull(u.BUDGET_P1),
                tsb: nOrNull(u.TSB),
                years: String(u.YEARS ?? '').split(',').filter(Boolean).map(Number).sort(),
              }
            : null,
          authorized: total(ref.authorized[p.id]),
          priorApp: total(ref.priorApp[p.id]),
        };
      }),
    });
  } catch (e) {
    return errorResponse('bp overview route', e);
  }
}
