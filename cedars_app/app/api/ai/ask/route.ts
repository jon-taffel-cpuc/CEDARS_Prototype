/**
 * Ask the CEDARS assistant. Starts a chat when there is no chatId (or it is
 * not the asker's), answers with the tool loop (or rules without Cortex),
 * and saves the question and answer. `runId` (from the client) is the id
 * messages sent while this answer runs are posted under (/api/ai/steer);
 * `files` are attachments from /api/ai/attach; `model` is one of lib/ai MODELS.
 *
 * POST /api/ai/ask  { q, chatId?, page?, runId?, model?, files? }
 *   ->  { chatId, title, message, steered, unread }
 * `unread` lists messages that arrived after the answer was done, for the
 * client to ask as the next question.
 */

import { cleanAttachments } from '@/lib/ai-files';
import { addMessages, answer, chatFiles, createChat, getChat, RUN_ID_RE, takeSteers, type Msg } from '@/lib/ai-agent';
import { actor } from '@/lib/bp-server';
import { errorResponse } from '@/lib/cedars';
import { body } from '@/lib/dx-server';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const b = await body(req);
    const q = String(b.q ?? '').trim().slice(0, 4000);
    const files = cleanAttachments(b.files);
    if (!q && !files.length) return Response.json({ error: 'Ask a question.' }, { status: 400 });
    const question = q || `Look at the attached file${files.length > 1 ? 's' : ''}.`;
    const page = /^\/[a-z-]*$/.test(String(b.page ?? '')) ? String(b.page) : '/';
    const runId = RUN_ID_RE.test(String(b.runId ?? '')) ? String(b.runId) : null;
    const user = await actor();
    const existing = typeof b.chatId === 'string' ? await getChat(user, b.chatId) : null;
    const history: Msg[] = existing ? existing.messages.map((m) => ({ role: m.role, text: m.text })) : [];
    // Files from earlier in the chat stay available to follow-ups.
    const earlier = existing ? (await chatFiles(existing.chat.id)).filter((f) => !files.some((x) => x.id === f.id)) : [];
    const a = await answer(question, history, page, { user, runId, model: String(b.model ?? ''), files: [...files, ...earlier] });
    const chatId = existing ? existing.chat.id : await createChat(user, question, page);
    await addMessages(chatId, question, a, files);
    const unread = await takeSteers(user, runId);
    return Response.json({
      chatId,
      title: existing ? existing.chat.title : question.length > 70 ? `${question.slice(0, 67)}…` : question,
      message: { role: 'assistant', text: a.text, link: a.link, tools: a.tools, by: a.by, ms: a.ms },
      steered: a.steered,
      unread,
    });
  } catch (e) {
    return errorResponse('ai ask', e);
  }
}
