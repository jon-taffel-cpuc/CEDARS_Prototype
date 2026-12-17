/**
 * TRC and PAC by program year, every loaded year, for the programs in view.
 *
 * GET /api/programs/trend?pa=All|<PA>&prg=<program id>
 */

import { errorResponse, nOrNull, readFilters, rows, T, whereFor } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const f = { ...readFilters(req), year: 'All' };
    const w = whereFor(f);
    const r = await rows(
      `SELECT TO_VARCHAR(PROGRAM_YEAR) AS Q, SUM(CE_BENEFITS) / NULLIF(SUM(TRC_COST), 0) AS TRC,
              SUM(CE_BENEFITS) / NULLIF(SUM(PAC_COST), 0) AS PAC
         FROM ${T.cube} WHERE ${w.sql} GROUP BY 1 ORDER BY 1`,
      w.binds,
    );
    return Response.json({ points: r.map((x) => ({ q: String(x.Q), trc: nOrNull(x.TRC), pac: nOrNull(x.PAC) })) });
  } catch (e) {
    return errorResponse('programs trend route', e);
  }
}
