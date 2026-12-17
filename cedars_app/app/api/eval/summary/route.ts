/**
 * Home "Evaluation Updates": study counts, what is open for comment and the
 * latest realization rate (once results are published).
 *
 * GET /api/eval/summary
 */

import { errorResponse } from '@/lib/cedars';
import { evalSummary } from '@/lib/eval-results';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    return Response.json(await evalSummary());
  } catch (e) {
    return errorResponse('eval summary route', e);
  }
}
