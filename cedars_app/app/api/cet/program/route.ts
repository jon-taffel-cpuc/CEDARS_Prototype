/**
 * One program for the sandbox: its ProgramCost on record (latest program year,
 * summed from its claims), its avoided-cost territory, and its most claimed
 * measures (for the sample files).
 *
 * GET /api/cet/program?id=<program id>
 */

import { programDetail } from '@/lib/cet-server';
import { errorResponse, PROGRAM_ID_RE } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get('id') ?? '';
  if (!PROGRAM_ID_RE.test(id)) return Response.json({ error: 'Unknown program.' }, { status: 400 });
  try {
    const p = await programDetail(id);
    if (!p) return Response.json({ error: 'No such program.' }, { status: 404 });
    return Response.json(p);
  } catch (e) {
    return errorResponse('cet program', e);
  }
}
