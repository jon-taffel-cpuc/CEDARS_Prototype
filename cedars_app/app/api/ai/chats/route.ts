/**
 * The signed-in user's chats, newest first, optionally searched by title and
 * message text.
 *
 * GET /api/ai/chats?q=<text>
 */

import { listChats } from '@/lib/ai-agent';
import { actor } from '@/lib/bp-server';
import { errorResponse } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const q = (new URL(req.url).searchParams.get('q') ?? '').trim().slice(0, 100);
    return Response.json({ chats: await listChats(await actor(), q) });
  } catch (e) {
    return errorResponse('ai chats', e);
  }
}
