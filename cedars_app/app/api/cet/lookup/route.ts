/**
 * zTRM lookup (the eTRM placeholder): the library rows for the measure IDs in
 * a claims file, by measure and by climate zone, and how each ID matched.
 *
 * POST /api/cet/lookup   { ids: string[] }
 */

import { lookup } from '@/lib/cet-server';
import { errorResponse } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  let ids: unknown;
  try {
    ids = ((await req.json()) as { ids?: unknown }).ids;
  } catch {
    ids = null;
  }
  if (!Array.isArray(ids)) return Response.json({ error: 'Send { ids: [...] }.' }, { status: 400 });
  try {
    return Response.json(await lookup(ids.map(String)));
  } catch (e) {
    return errorResponse('cet lookup', e);
  }
}
