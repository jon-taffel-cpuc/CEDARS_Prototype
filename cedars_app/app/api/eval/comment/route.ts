/**
 * Comments on a deliverable. Anyone can post while the comment window is open;
 * after it closes only staff posting outside the window (outside=true) can.
 * Edit and delete apply to one's own comments only; PDA comments are read-only.
 *
 * POST   /api/eval/comment            { deliverable, author, org, role, onBehalf, section, body, outside? }
 * PATCH  /api/eval/comment?id=C-...   { body }
 * DELETE /api/eval/comment?id=C-...
 */

import { actor } from '@/lib/bp-server';
import { errorResponse } from '@/lib/cedars';
import { readComment } from '@/lib/eval-input';
import { addComment, changeComment, COMMENT_ID_RE, DELIVERABLE_ID_RE, deliverableDetail } from '@/lib/eval-server';

export const dynamic = 'force-dynamic';

const bad = (error: string, status = 400) => Response.json({ error }, { status });
const idOf = (req: Request) => {
  const id = new URL(req.url).searchParams.get('id') ?? '';
  return COMMENT_ID_RE.test(id) ? id : null;
};

export async function POST(req: Request) {
  try {
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const deliverable = String(b.deliverable ?? '');
    if (!DELIVERABLE_ID_RE.test(deliverable)) return bad('Unknown deliverable ID.');
    const c = readComment(b);
    if (!c.ok) return bad(c.error);
    const me = await actor();
    const d = await deliverableDetail(deliverable, me);
    if (!d) return bad(`No deliverable ${deliverable}.`, 404);
    if (d.deliverable.state === 'Pending') return bad('Nothing is posted on this deliverable yet.');
    if (d.deliverable.state !== 'Open for comment' && b.outside !== true) return bad('The comment period is closed.');
    const id = await addComment(deliverable, c.value, me);
    return Response.json({ id });
  } catch (e) {
    return errorResponse('eval comment create', e);
  }
}

export async function PATCH(req: Request) {
  const id = idOf(req);
  if (!id) return bad('Unknown comment ID.');
  try {
    const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const body = typeof b.body === 'string' ? b.body.trim().slice(0, 8000) : '';
    if (!body) return bad('Write a comment.');
    return (await changeComment(id, await actor(), { body })) ? Response.json({ id }) : bad('You can only edit your own comments.', 403);
  } catch (e) {
    return errorResponse('eval comment update', e);
  }
}

export async function DELETE(req: Request) {
  const id = idOf(req);
  if (!id) return bad('Unknown comment ID.');
  try {
    return (await changeComment(id, await actor(), { remove: true })) ? Response.json({ id }) : bad('You can only delete your own comments.', 403);
  } catch (e) {
    return errorResponse('eval comment delete', e);
  }
}
