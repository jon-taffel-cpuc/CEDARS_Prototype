/**
 * Two dataset versions of one entity side by side (combos and ACC by version,
 * run parameters by CET version, claims by batch).
 *
 * GET /api/cet/model/compare?entity=<key>&a=<version>&b=<version>
 */

import { compare } from '@/lib/cet-hood';
import { errorResponse } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  try {
    const r = await compare(p.get('entity') ?? '', p.get('a') ?? '', p.get('b') ?? '');
    if (!r) return Response.json({ error: 'These versions cannot be compared.' }, { status: 400 });
    return Response.json(r);
  } catch (e) {
    return errorResponse('cet model compare', e);
  }
}
