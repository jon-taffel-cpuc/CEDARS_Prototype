/**
 * Under the hood, data model: live stats of every table behind the model
 * (rows, bytes, last altered, comment) and the dataset versions that exist.
 *
 * GET /api/cet/model
 */

import { modelStats } from '@/lib/cet-hood';
import { errorResponse } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    return Response.json(await modelStats());
  } catch (e) {
    return errorResponse('cet model', e);
  }
}
