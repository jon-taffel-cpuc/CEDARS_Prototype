/**
 * Evaluation studies: every study (PDA and made here) for the Projects list,
 * the deliverables open for comment today, and how many files are on the stage.
 * POST creates a project with its planned deliverables.
 *
 * GET  /api/eval/studies
 * POST /api/eval/studies   { name, admin, lead, firm, budget, start, end, status, segments, sectors, pys, measures, details, kinds }
 */

import { actor } from '@/lib/bp-server';
import { errorResponse } from '@/lib/cedars';
import { readKinds, readStudy } from '@/lib/eval-input';
import { createStudy, fileCounts, listStudies, openWindows, today } from '@/lib/eval-server';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const [t, studies, open, files] = await Promise.all([today(), listStudies(), openWindows(), fileCounts()]);
    return Response.json({ today: t, studies, open, files });
  } catch (e) {
    return errorResponse('eval studies route', e);
  }
}

export async function POST(req: Request) {
  try {
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const s = readStudy(b);
    if (!s.ok) return Response.json({ error: s.error }, { status: 400 });
    const id = await createStudy({ ...s.value, status: s.value.status ?? 'Planning' }, readKinds(b.kinds), await actor());
    return Response.json({ id });
  } catch (e) {
    return errorResponse('eval studies create', e);
  }
}
