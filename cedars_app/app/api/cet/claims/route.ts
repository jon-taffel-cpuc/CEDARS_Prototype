/**
 * Loaded claims to follow through the pipeline, by text and filters.
 *
 * GET /api/cet/claims?text=&pa=&zone=&year=&fs=1&gas=1
 */

import { searchClaims } from '@/lib/cet-hood';
import { errorResponse } from '@/lib/cedars';
import { PA_IDS } from '@/lib/cedars-meta';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const pa = p.get('pa') ?? '';
  const zone = p.get('zone') ?? '';
  const year = Number(p.get('year')) || undefined;
  if ((pa && !PA_IDS.includes(pa)) || (zone && !/^\d{1,2}[AB]?$/.test(zone))) return Response.json({ error: 'Bad filter.' }, { status: 400 });
  try {
    return Response.json({ claims: await searchClaims({ text: (p.get('text') ?? '').slice(0, 80), pa, zone, year, fuelSub: p.get('fs') === '1', gasOnly: p.get('gas') === '1' }) });
  } catch (e) {
    return errorResponse('cet claims', e);
  }
}
