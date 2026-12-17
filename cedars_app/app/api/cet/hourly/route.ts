/**
 * When a sandbox run's savings happen: net kWh and undiscounted avoided-cost $
 * for each of the 8,760 hours of the run's hourly year (ReCET portfolio_8760
 * arithmetic, EEOPS_BCA_HOURLY), for one split and category.
 *
 * GET /api/cet/hourly?id=<job>&split=all|sector|end_use|climate_zone&cat=<category>
 */

import { HOURLY_SPLITS, hourly, JOB_RE, runRecord } from '@/lib/cet-server';
import { errorResponse } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const id = p.get('id') ?? '';
  const split = (p.get('split') ?? 'all') as keyof typeof HOURLY_SPLITS;
  const cat = p.get('cat');
  if (!JOB_RE.test(id) || !(split in HOURLY_SPLITS) || (cat !== null && cat.length > 200))
    return Response.json({ error: 'Unknown run or split.' }, { status: 400 });
  try {
    if (!(await runRecord(id))) return Response.json({ error: 'No such sandbox run.' }, { status: 404 });
    return Response.json({ split, splits: HOURLY_SPLITS, ...(await hourly(id, split, split === 'all' ? null : cat)) });
  } catch (e) {
    return errorResponse('cet hourly', e);
  }
}
