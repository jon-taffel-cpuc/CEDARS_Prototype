/**
 * CET sandbox runs on ReCET. A run is never filed.
 *
 * POST /api/cet/run          { mode, programId, programName, pa, segment, territory, acc, includePrior, costs, rows, review }
 *                            -> { jobId }   writes the ReCET job and starts it (detached CALL EEOPS_BCA_RUN_JOB)
 * GET  /api/cet/run?id=<job> -> the job's state (ReCET's own stage and fraction), the run record, and once
 *                               it has SUCCEEDED its checks, findings and receipt
 * GET  /api/cet/run          -> the most recent sandbox runs
 */

import { actor } from '@/lib/bp-server';
import { C, checkRequest, createRun, JOB_RE, jobStatus, RunError, runChecks, runRecord } from '@/lib/cet-server';
import { errorResponse, n, rows } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: 'Send the run as JSON.' }, { status: 400 });
  }
  try {
    const r = checkRequest(body);
    const out = await createRun(r, await actor());
    return Response.json(out, { status: 202 });
  } catch (e) {
    if (e instanceof RunError) return Response.json({ error: e.message }, { status: 400 });
    return errorResponse('cet run POST', e);
  }
}

export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get('id');
  try {
    if (!id) {
      const r = await rows(
        `SELECT r.RUN_ID, r.MODE, r.PROGRAM_NAME, r.PA, r.NEW_CLAIMS, r.PRIOR_CLAIMS, r.ACC_VERSION, r.CREATED_BY,
                TO_VARCHAR(r.CREATED_AT, 'YYYY-MM-DD"T"HH24:MI:SSTZH:TZM') AT, j.STATUS
           FROM ${C.run} r LEFT JOIN ${C.job} j ON j.JOB_ID = r.RUN_ID ORDER BY r.CREATED_AT DESC LIMIT 12`,
      );
      return Response.json({
        runs: r.map((x) => ({
          id: String(x.RUN_ID), mode: String(x.MODE), program: String(x.PROGRAM_NAME), pa: String(x.PA), claims: n(x.NEW_CLAIMS),
          prior: n(x.PRIOR_CLAIMS), acc: String(x.ACC_VERSION), by: String(x.CREATED_BY ?? ''), at: String(x.AT), status: String(x.STATUS ?? ''),
        })),
      });
    }
    if (!JOB_RE.test(id)) return Response.json({ error: 'Unknown run.' }, { status: 400 });
    const run = await runRecord(id);
    if (!run) return Response.json({ error: 'No such sandbox run.' }, { status: 404 });
    const job = await jobStatus(id, run.ref);
    const { ref: _ref, ...rec } = run;
    void _ref;
    const extra = job && ['SUCCEEDED', 'FAILED_CHECK', 'FAILED', 'REFUSED'].includes(job.status) ? await runChecks(id) : null;
    return Response.json({ run: rec, job, ...(extra ?? {}) });
  } catch (e) {
    return errorResponse('cet run GET', e);
  }
}
