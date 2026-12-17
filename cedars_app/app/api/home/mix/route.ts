/**
 * Measure mix: program spending by measure or measure type, split into
 * incentives and other program costs (the claims' weighted program costs).
 *
 * GET /api/home/mix?year=&pa=&by=Measure|Measure type
 */

import { OTHER_COSTS } from '@/lib/cedars-meta';
import { DIM_SQL, errorResponse, n, pick, readFilters, rows, T, whereFor } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

const BY = ['Measure type', 'Measure'] as const;

export async function GET(req: Request) {
  try {
    const f = readFilters(req);
    const by = pick(new URL(req.url).searchParams.get('by'), BY, 'Measure type');
    const w = whereFor(f);
    const r = await rows(
      `SELECT ${DIM_SQL[by]} AS LABEL, SUM(INCENTIVES) AS INC, SUM(EXPENDITURE - INCENTIVES) AS OTHER,
              COUNT(*) OVER () AS TOTAL
         FROM ${T.cube} WHERE ${w.sql}
        GROUP BY 1 HAVING SUM(EXPENDITURE) > 0
        ORDER BY SUM(EXPENDITURE) DESC LIMIT 12`,
      w.binds,
    );
    return Response.json({
      filters: f,
      by,
      keys: ['Incentives', OTHER_COSTS],
      rows: r.map((x) => ({ label: String(x.LABEL), v: { Incentives: n(x.INC), [OTHER_COSTS]: n(x.OTHER) } })),
      total: n(r[0]?.TOTAL),
    });
  } catch (e) {
    return errorResponse('home mix route', e);
  }
}
