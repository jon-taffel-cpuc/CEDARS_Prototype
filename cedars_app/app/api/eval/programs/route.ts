/**
 * Claimed and evaluated TSB and TRC benefits per program, for the Programs and
 * Claims Evaluation tab.
 *
 * GET /api/eval/programs?year=YYYY&pa=All|<PA>
 */

import { errorResponse, readFilters } from '@/lib/cedars';
import { programsEval } from '@/lib/eval-results';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const f = readFilters(req);
    return Response.json({ programs: await programsEval({ year: f.year, pa: f.pa }) });
  } catch (e) {
    return errorResponse('eval programs route', e);
  }
}
