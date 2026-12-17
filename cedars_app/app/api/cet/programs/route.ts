/**
 * Programs a sandbox run can add what-if claims to, for one PA, and the zones
 * each avoided-cost territory covers.
 *
 * GET /api/cet/programs?pa=<PA code>
 */

import { programList, territoryZones } from '@/lib/cet-server';
import { errorResponse } from '@/lib/cedars';
import { PA_IDS } from '@/lib/cedars-meta';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const pa = new URL(req.url).searchParams.get('pa') ?? 'PGE';
  if (!PA_IDS.includes(pa)) return Response.json({ error: 'Unknown PA.' }, { status: 400 });
  try {
    const [programs, zones] = await Promise.all([programList(pa), territoryZones()]);
    return Response.json({ pa, programs, zones });
  } catch (e) {
    return errorResponse('cet programs', e);
  }
}
