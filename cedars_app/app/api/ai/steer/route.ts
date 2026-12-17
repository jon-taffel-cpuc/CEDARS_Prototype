/**
 * Send a message while an answer is being worked on. The agent reads it
 * between steps (lib/ai-agent takeSteers) and follows it.
 *
 * POST /api/ai/steer  { runId, text }  ->  { ok }
 */

import { addSteer, RUN_ID_RE } from '@/lib/ai-agent';
import { actor } from '@/lib/bp-server';
import { errorResponse } from '@/lib/cedars';
import { body } from '@/lib/dx-server';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const b = await body(req);
    const runId = String(b.runId ?? '');
    const text = String(b.text ?? '').trim().slice(0, 2000);
    if (!RUN_ID_RE.test(runId)) return Response.json({ error: 'No answer is running.' }, { status: 400 });
    if (!text) return Response.json({ error: 'Write a message.' }, { status: 400 });
    await addSteer(await actor(), runId, text);
    return Response.json({ ok: true });
  } catch (e) {
    return errorResponse('ai steer', e);
  }
}
