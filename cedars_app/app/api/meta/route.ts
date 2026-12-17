/**
 * Data vintage for the shell chip, the filters and the Status Check:
 * claim batches (loaded / held), the latest build, its source-of-truth checks,
 * and the budget files compiled.
 *
 * GET /api/meta
 */

import { errorResponse, n, rows, T } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const [batches, build, checks, budget, years] = await Promise.all([
      rows(
        `SELECT BATCH_ID, LABEL, STATUS, CLAIM_QUARTERS, N_ROWS, N_PAS, TSB, SEQ,
                TO_VARCHAR(LOADED_AT, 'YYYY-MM-DD"T"HH24:MI:SSTZH:TZM') AS LOADED_AT,
                TO_VARCHAR(HELD_AT, 'YYYY-MM-DD"T"HH24:MI:SSTZH:TZM') AS HELD_AT, SOURCE_FILE
           FROM ${T.batch} ORDER BY SEQ`,
      ),
      rows(
        `SELECT TO_VARCHAR(MAX(BUILT_AT), 'YYYY-MM-DD"T"HH24:MI:SSTZH:TZM') AS BUILT_AT, SUM(N_CLAIMS) AS CLAIMS,
                MAX(QUARTER) AS THRU, COUNT(DISTINCT PROGRAM_ID) AS PROGRAMS, COUNT(DISTINCT PA) AS PAS
           FROM ${T.cube}`,
      ),
      rows(`SELECT STATUS, COUNT(*) AS N FROM ${T.check} GROUP BY 1`),
      rows(
        `SELECT COUNT_IF(STATUS = 'USED') AS USED, COUNT(*) AS FILES,
                (SELECT COUNT(*) FROM ${T.budgetFiling}) AS VALUES_
           FROM ${T.budgetSource}`,
      ),
      rows(`SELECT PROGRAM_YEAR AS Y, LISTAGG(DISTINCT QUARTER, ',') WITHIN GROUP (ORDER BY QUARTER) AS QS
              FROM ${T.cube} GROUP BY 1 ORDER BY 1`),
    ]);
    const b = build[0] ?? {};
    return Response.json({
      batches: batches.map((r) => ({
        id: String(r.BATCH_ID),
        label: String(r.LABEL),
        status: String(r.STATUS),
        quarters: String(r.CLAIM_QUARTERS ?? '').split(',').filter(Boolean),
        rows: n(r.N_ROWS),
        pas: n(r.N_PAS),
        tsb: n(r.TSB),
        loadedAt: r.LOADED_AT ?? null,
        heldAt: r.HELD_AT ?? null,
        sourceFile: r.SOURCE_FILE ?? null,
      })),
      build: {
        builtAt: b.BUILT_AT ?? null,
        claims: n(b.CLAIMS),
        thru: b.THRU ?? null,
        programs: n(b.PROGRAMS),
        pas: n(b.PAS),
      },
      checks: Object.fromEntries(checks.map((r) => [String(r.STATUS), n(r.N)])),
      budget: { filesUsed: n(budget[0]?.USED), files: n(budget[0]?.FILES), values: n(budget[0]?.VALUES_) },
      years: years.map((r) => ({ year: Number(r.Y), quarters: String(r.QS).split(',') })),
    });
  } catch (e) {
    return errorResponse('meta route', e);
  }
}
