/**
 * The live integrity check behind one link of the data model.
 *
 * GET /api/cet/model/check?link=<id>
 */

import { linkCheck } from '@/lib/cet-hood';
import { errorResponse } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const link = new URL(req.url).searchParams.get('link') ?? '';
  try {
    const r = await linkCheck(link);
    if (!r) return Response.json({ error: 'Unknown link.' }, { status: 400 });
    return Response.json({ link, results: r });
  } catch (e) {
    return errorResponse('cet model check', e);
  }
}
