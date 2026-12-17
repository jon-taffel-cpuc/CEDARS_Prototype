/**
 * Publish an earlier result set again as the newest one (an undo that keeps history).
 *
 * POST /api/eval/results/restore   { set: "v2" }
 */

import { actor } from '@/lib/bp-server';
import { errorResponse } from '@/lib/cedars';
import { publishResults, setRows } from '@/lib/eval-server';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const b = (await req.json().catch(() => ({}))) as { set?: unknown };
    const id = typeof b.set === 'string' && /^v\d{1,4}$/.test(b.set) ? b.set : null;
    if (!id) return Response.json({ error: 'Pick a result set.' }, { status: 400 });
    const r = await setRows(id);
    const set = await publishResults({ rows: r, added: 0, note: `Restored ${id}`, file: null, by: await actor() });
    return Response.json({ set, rows: r.length });
  } catch (e) {
    return errorResponse('eval results restore', e);
  }
}
