/**
 * Sample rows of one model entity, for one dataset version, searchable.
 *
 * GET /api/cet/model/rows?entity=<key>&version=<id>&q=<text>&limit=<n>
 */

import { entityRows } from '@/lib/cet-hood';
import { errorResponse } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const entity = p.get('entity') ?? '';
  const version = p.get('version');
  const q = (p.get('q') ?? '').slice(0, 80);
  const limit = Number(p.get('limit')) || 25;
  if (version !== null && !/^[\w.\- ]{0,64}$/.test(version)) return Response.json({ error: 'Bad version.' }, { status: 400 });
  try {
    const r = await entityRows(entity, version || null, q, limit);
    if (!r) return Response.json({ error: 'Unknown entity.' }, { status: 400 });
    return Response.json(r);
  } catch (e) {
    return errorResponse('cet model rows', e);
  }
}
