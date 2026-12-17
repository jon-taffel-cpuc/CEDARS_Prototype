/**
 * Annual report reconciliation: the build's TSB, spending, TRC and PAC per PA
 * against the filed CEDARS claim summaries (CEDARS_PROTO_CHECK, from 03).
 *
 * GET /api/programs/checks?year=YYYY&pa=All|<PA>
 */

import { errorResponse, nOrNull, readFilters, rows, T } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const f = readFilters(req);
    const year = f.year === 'All' ? 2026 : Number(f.year);
    const r = await rows(
      `SELECT PA, METRIC, BUILD_VALUE, SOT_VALUE, STATUS, NOTE FROM ${T.check}
        WHERE PROGRAM_YEAR = ? AND (? = 'All' OR PA = ?) ORDER BY PA, METRIC`,
      [year, f.pa, f.pa],
    );
    return Response.json({
      year,
      checks: r.map((x) => ({
        pa: String(x.PA),
        metric: String(x.METRIC),
        build: nOrNull(x.BUILD_VALUE),
        filed: nOrNull(x.SOT_VALUE),
        status: String(x.STATUS),
        note: (x.NOTE as string) ?? null,
      })),
    });
  } catch (e) {
    return errorResponse('programs checks route', e);
  }
}
