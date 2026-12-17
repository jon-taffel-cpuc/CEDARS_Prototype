/**
 * A sandbox run's results from ReCET: totals for the sandbox claims and for
 * every claim in the run, one dimension's groups (with excluded values left
 * out), benefits by ACC component, costs by line, and savings by year.
 *
 * GET /api/cet/results?id=<job>&dim=<dimension>&scope=mine|all&ex=<json array of excluded values>
 */

import { JOB_RE, RESULT_DIMS, results, runRecord, savingsByYear } from '@/lib/cet-server';
import { errorResponse } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const id = p.get('id') ?? '';
  const dim = p.get('dim') ?? 'Measure';
  const scope = p.get('scope') === 'all' ? 'all' : 'mine';
  let ex: string[] = [];
  try {
    const v = JSON.parse(p.get('ex') ?? '[]');
    if (Array.isArray(v)) ex = v.map(String).filter((x) => x.length <= 200);
  } catch {
    ex = [];
  }
  if (!JOB_RE.test(id) || !(dim in RESULT_DIMS)) return Response.json({ error: 'Unknown run or dimension.' }, { status: 400 });
  try {
    if (!(await runRecord(id))) return Response.json({ error: 'No such sandbox run.' }, { status: 404 });
    const [r, years] = await Promise.all([results(id, dim, scope, ex), savingsByYear(id, scope)]);
    return Response.json({ id, dim, scope, dims: Object.keys(RESULT_DIMS), ...r, years });
  } catch (e) {
    return errorResponse('cet results', e);
  }
}
