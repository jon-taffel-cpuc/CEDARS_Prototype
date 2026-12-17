/**
 * How one measure delivers value at one place: its ReCET impact profile, the
 * ACC's hourly TRC avoided costs, the two multiplied, and a quick lifetime value.
 *
 * GET /api/cet/story?measure=<zTRM measure id>&iou=PGE|SCE|SDGE&zone=<filed zone>&acc=2026|2024
 */

import { ACCS, type Acc } from '@/lib/cet-server';
import { PLACE_ZONES, story } from '@/lib/cet-story';
import { errorResponse } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const measure = p.get('measure') ?? '';
  const iou = p.get('iou') ?? 'PGE';
  const zone = p.get('zone') ?? '12';
  const acc = (p.get('acc') ?? '2026') as Acc;
  if (!/^[A-Za-z0-9_\-.]{1,60}$/.test(measure) || !(iou in PLACE_ZONES) || !/^\d{1,2}[AB]?$/.test(zone) || !ACCS.includes(acc))
    return Response.json({ error: 'Unknown measure or place.' }, { status: 400 });
  try {
    const s = await story(measure, iou, zone, acc);
    if (!s) return Response.json({ error: 'No such measure in zTRM.' }, { status: 404 });
    return Response.json({ ...s, places: PLACE_ZONES });
  } catch (e) {
    return errorResponse('cet story', e);
  }
}
