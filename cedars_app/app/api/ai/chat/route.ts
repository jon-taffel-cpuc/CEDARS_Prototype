/**
 * One chat: read it, rename it, or delete it. Only the chat's owner can.
 *
 * GET    /api/ai/chat?id=CH-…
 * PATCH  /api/ai/chat  { id, title }
 * DELETE /api/ai/chat?id=CH-…
 */

import { deleteChat, getChat, renameChat } from '@/lib/ai-agent';
import { actor } from '@/lib/bp-server';
import { errorResponse } from '@/lib/cedars';
import { body } from '@/lib/dx-server';

export const dynamic = 'force-dynamic';

const notFound = () => Response.json({ error: 'That chat does not exist or is not yours.' }, { status: 404 });

export async function GET(req: Request) {
  try {
    const c = await getChat(await actor(), new URL(req.url).searchParams.get('id') ?? '');
    return c ? Response.json(c) : notFound();
  } catch (e) {
    return errorResponse('ai chat get', e);
  }
}

export async function PATCH(req: Request) {
  try {
    const b = await body(req);
    const title = String(b.title ?? '').trim();
    if (!title) return Response.json({ error: 'Give the chat a name.' }, { status: 400 });
    return (await renameChat(await actor(), String(b.id ?? ''), title)) ? Response.json({ ok: true }) : notFound();
  } catch (e) {
    return errorResponse('ai chat rename', e);
  }
}

export async function DELETE(req: Request) {
  try {
    return (await deleteChat(await actor(), new URL(req.url).searchParams.get('id') ?? '')) ? Response.json({ ok: true }) : notFound();
  } catch (e) {
    return errorResponse('ai chat delete', e);
  }
}
