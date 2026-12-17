/**
 * One study: its details, deliverables and the ex post results it published.
 * PATCH edits the study (status '' or 'Inferred' goes back to the inferred status).
 *
 * GET   /api/eval/study?id=S1508
 * PATCH /api/eval/study?id=S1508   { name, admin, ... }
 */

import { actor } from '@/lib/bp-server';
import { errorResponse } from '@/lib/cedars';
import { readStudy } from '@/lib/eval-input';
import { STUDY_ID_RE, studyDetail, updateStudy } from '@/lib/eval-server';

export const dynamic = 'force-dynamic';

const idOf = (req: Request) => {
  const id = new URL(req.url).searchParams.get('id') ?? '';
  return STUDY_ID_RE.test(id) ? id : null;
};

export async function GET(req: Request) {
  const id = idOf(req);
  if (!id) return Response.json({ error: 'Unknown study ID.' }, { status: 400 });
  try {
    const s = await studyDetail(id);
    return s ? Response.json(s) : Response.json({ error: `No study ${id}.` }, { status: 404 });
  } catch (e) {
    return errorResponse('eval study route', e);
  }
}

export async function PATCH(req: Request) {
  const id = idOf(req);
  if (!id) return Response.json({ error: 'Unknown study ID.' }, { status: 400 });
  try {
    const cur = await studyDetail(id);
    if (!cur) return Response.json({ error: `No study ${id}.` }, { status: 404 });
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    // PDA sector tags (Low Income, Cross Cutting, ...) stay valid on edit.
    const s = readStudy(b, cur.sectors);
    if (!s.ok) return Response.json({ error: s.error }, { status: 400 });
    await updateStudy(id, s.value, await actor());
    return Response.json({ id });
  } catch (e) {
    return errorResponse('eval study update', e);
  }
}
