/**
 * Typical program-cost lines as shares of incentives, for a PA and segment
 * (statewide for the segment when the PA has none). Estimates for a
 * hypothetical program or a shell program's optional overhead.
 *
 * GET /api/cet/shares?pa=<PA>&segment=<segment>
 */

import { SEGMENT_OPTIONS } from '@/lib/cet';
import { costShares } from '@/lib/cet-server';
import { errorResponse } from '@/lib/cedars';
import { PA_IDS } from '@/lib/cedars-meta';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const pa = p.get('pa') ?? '';
  const segment = p.get('segment') ?? 'Resource Acquisition';
  if (!PA_IDS.includes(pa) || !(SEGMENT_OPTIONS as readonly string[]).includes(segment))
    return Response.json({ error: 'Unknown PA or segment.' }, { status: 400 });
  try {
    return Response.json(await costShares(pa, segment));
  } catch (e) {
    return errorResponse('cet shares', e);
  }
}
