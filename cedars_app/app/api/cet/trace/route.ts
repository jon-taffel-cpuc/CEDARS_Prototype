/**
 * Claims ReCET traced (how it priced them), for the ETL walkthrough.
 *
 * GET  /api/cet/trace                         -> traced claims (seeded examples, sandbox claims, on-demand traces)
 * GET  /api/cet/trace?claim=<id>[&job=<id>]   -> everything the 12 steps show for that claim
 * POST /api/cet/trace  { claimId, label }     -> queue a traced ReCET job for a loaded claim (about a minute)
 */

import { queueTrace, traceDetail, traceList } from '@/lib/cet-hood';
import { JOB_RE } from '@/lib/cet-server';
import { errorResponse } from '@/lib/cedars';

export const dynamic = 'force-dynamic';
const ID_RE = /^[A-Za-z0-9_.:\-/ ]{1,120}$/;

export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const claim = p.get('claim');
  const job = p.get('job');
  try {
    if (!claim) return Response.json({ traces: await traceList() });
    if (!ID_RE.test(claim) || (job && !JOB_RE.test(job))) return Response.json({ error: 'Unknown claim.' }, { status: 400 });
    const d = await traceDetail(claim, job);
    if (!d) return Response.json({ error: 'No finished trace for that claim yet.' }, { status: 404 });
    return Response.json(d);
  } catch (e) {
    return errorResponse('cet trace GET', e);
  }
}

export async function POST(req: Request) {
  let b: { claimId?: string; label?: string } = {};
  try {
    b = await req.json();
  } catch {
    b = {};
  }
  const id = String(b.claimId ?? '');
  if (!ID_RE.test(id)) return Response.json({ error: 'Give a loaded claim ID.' }, { status: 400 });
  try {
    const out = await queueTrace(id, String(b.label ?? id));
    if (!out.ok) return Response.json({ error: out.error ?? 'Could not queue the trace.' }, { status: 400 });
    return Response.json(out, { status: 202 });
  } catch (e) {
    return errorResponse('cet trace POST', e);
  }
}
