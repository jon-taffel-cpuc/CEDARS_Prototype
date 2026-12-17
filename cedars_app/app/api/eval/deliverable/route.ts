/**
 * One deliverable with its files and comments. POST adds a planned deliverable
 * to a study; PATCH changes status, due date or the comment window.
 *
 * GET   /api/eval/deliverable?id=P5403
 * POST  /api/eval/deliverable            { study, kind, due }
 * PATCH /api/eval/deliverable?id=D-...   { status?, due?, closeComments?, commentClose?, title? }
 */

import { actor } from '@/lib/bp-server';
import { errorResponse } from '@/lib/cedars';
import { KINDS } from '@/lib/eval';
import { readDeliverableChange } from '@/lib/eval-input';
import { addDeliverable, DELIVERABLE_ID_RE, deliverableDetail, STUDY_ID_RE, updateDeliverable } from '@/lib/eval-server';

export const dynamic = 'force-dynamic';

const idOf = (req: Request) => {
  const id = new URL(req.url).searchParams.get('id') ?? '';
  return DELIVERABLE_ID_RE.test(id) ? id : null;
};

export async function GET(req: Request) {
  const id = idOf(req);
  if (!id) return Response.json({ error: 'Unknown deliverable ID.' }, { status: 400 });
  try {
    const d = await deliverableDetail(id, await actor());
    return d ? Response.json(d) : Response.json({ error: `No deliverable ${id}.` }, { status: 404 });
  } catch (e) {
    return errorResponse('eval deliverable route', e);
  }
}

export async function POST(req: Request) {
  try {
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const study = String(b.study ?? '');
    const kind = String(b.kind ?? '');
    const due = typeof b.due === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.due) ? b.due : null;
    if (!STUDY_ID_RE.test(study)) return Response.json({ error: 'Unknown study ID.' }, { status: 400 });
    if (!(KINDS as readonly string[]).includes(kind)) return Response.json({ error: 'Pick a deliverable kind.' }, { status: 400 });
    const id = await addDeliverable(study, kind, due, await actor());
    return Response.json({ id });
  } catch (e) {
    return errorResponse('eval deliverable create', e);
  }
}

export async function PATCH(req: Request) {
  const id = idOf(req);
  if (!id) return Response.json({ error: 'Unknown deliverable ID.' }, { status: 400 });
  try {
    const c = readDeliverableChange((await req.json().catch(() => ({}))) as Record<string, unknown>);
    if (!c.ok) return Response.json({ error: c.error }, { status: 400 });
    const ok = await updateDeliverable(id, c.value, await actor());
    return ok ? Response.json({ id }) : Response.json({ error: `No deliverable ${id}.` }, { status: 404 });
  } catch (e) {
    return errorResponse('eval deliverable update', e);
  }
}
