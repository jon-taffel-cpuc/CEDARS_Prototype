/**
 * AI filter: "Commercial customers in climate zone 4" → row filters for the
 * table, read by Cortex AI_COMPLETE, or by phrase rules when it is unavailable.
 *
 * POST /api/dx/ai-filter  { table, version?, q }
 */

import { aiFilter } from '@/lib/dx-ai';
import { body, dxError } from '@/lib/dx-server';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const b = await body(req);
    const q = String(b.q ?? '').trim().slice(0, 300);
    if (!q) return Response.json({ error: 'Describe the rows you want.' }, { status: 400 });
    return Response.json(await aiFilter(String(b.table ?? ''), (b.version as string) ?? null, q));
  } catch (e) {
    return dxError('dx ai filter', e);
  }
}
