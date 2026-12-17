/**
 * Sites served: distinct sites (HLL estimate, so a site in two programs counts
 * once in a PA or sector), incentives, or bill savings, by program, PA, sector
 * or measure type.
 *
 * GET /api/home/sites?year=&pa=&by=Program|PA|Sector|Measure&m=n|d|b
 */

import { paShort } from '@/lib/cedars-meta';
import { DIM_SQL, errorResponse, labelFor, n, pick, readFilters, rows, T, whereFor } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

const BY = ['Program', 'PA', 'Sector', 'Measure'] as const;
const MODES = ['n', 'd', 'b'] as const;

export async function GET(req: Request) {
  try {
    const f = readFilters(req);
    const p = new URL(req.url).searchParams;
    const by = pick(p.get('by'), BY, 'Program');
    const m = pick(p.get('m'), MODES, 'n');
    const w = whereFor(f);
    // Program bars are keyed by ID (names repeat across PAs) and carry the PA for the label.
    const dim = by === 'Program' ? 'PROGRAM_ID' : by === 'Measure' ? DIM_SQL['Measure type'] : DIM_SQL[by];
    const metric =
      m === 'n'
        ? 'HLL_ESTIMATE(HLL_COMBINE(HLL_IMPORT(SITES_HLL)))'
        : m === 'd'
          ? 'SUM(INCENTIVES)'
          : 'SUM(BILL_SAVINGS)';
    const r = await rows(
      `SELECT ${dim} AS K, ANY_VALUE(${DIM_SQL.Program}) AS NAME, ANY_VALUE(PA) AS PA,
              ${metric} AS V,
              HLL_ESTIMATE(HLL_COMBINE(HLL_IMPORT(SITES_HLL))) AS SITES, SUM(INCENTIVES) AS INC,
              COUNT(*) OVER () AS TOTAL
         FROM ${T.cube} WHERE ${w.sql} AND ${dim} IS NOT NULL
        GROUP BY 1 HAVING ${metric} > 0
        ORDER BY 4 DESC LIMIT 12`,
      w.binds,
    );
    return Response.json({
      filters: f,
      by,
      m,
      rows: r.map((x) => ({
        label: by === 'Program' ? `${paShort(String(x.PA))} ${x.NAME}` : labelFor(by, x.K),
        v: n(x.V),
        sites: n(x.SITES),
        incentives: n(x.INC),
      })),
      total: n(r[0]?.TOTAL),
    });
  } catch (e) {
    return errorResponse('home sites route', e);
  }
}
