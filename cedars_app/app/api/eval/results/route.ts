/**
 * Evaluated results: claimed vs evaluated expenditures, TSB and net savings,
 * by PA, measure, program or sector, with the results in effect and every
 * published result set.
 *
 * GET /api/eval/results?year=All|YYYY&pa=All|<PA>&by=PA|Measure|Program|Sector
 */

import { errorResponse, pick, readFilters } from '@/lib/cedars';
import { RESULT_BY, resultsSummary } from '@/lib/eval-results';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const f = readFilters(req);
    const by = pick(new URL(req.url).searchParams.get('by'), RESULT_BY, 'Measure');
    return Response.json(await resultsSummary({ year: f.year, pa: f.pa }, by));
  } catch (e) {
    return errorResponse('eval results route', e);
  }
}
