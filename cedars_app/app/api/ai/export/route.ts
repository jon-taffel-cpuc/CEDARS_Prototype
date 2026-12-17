/**
 * A chat as a PDF download.
 *
 * GET /api/ai/export?id=CH-…&mode=chat|thinking|code
 *   chat      the questions and answers
 *   thinking  plus the assistant's reasoning at each step, the tools it called
 *             and messages sent while it worked
 *   code      plus each tool's arguments, result excerpt and the SQL it ran
 */

import { getChat } from '@/lib/ai-agent';
import { chatPdf, type ExportMode } from '@/lib/chat-pdf';
import { actor } from '@/lib/bp-server';
import { errorResponse, pick } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

const MODES = ['chat', 'thinking', 'code'] as const;

export async function GET(req: Request) {
  try {
    const p = new URL(req.url).searchParams;
    const mode: ExportMode = pick(p.get('mode'), MODES, 'chat');
    const user = await actor();
    const c = await getChat(user, p.get('id') ?? '');
    if (!c) return Response.json({ error: 'That chat does not exist or is not yours.' }, { status: 404 });
    const pdf = chatPdf(c, mode, user);
    const file = `${c.chat.title.replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '_').slice(0, 60) || 'chat'}_${mode}.pdf`;
    return new Response(new Uint8Array(pdf), {
      headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${file}"`, 'cache-control': 'no-store' },
    });
  } catch (e) {
    return errorResponse('ai export', e);
  }
}
