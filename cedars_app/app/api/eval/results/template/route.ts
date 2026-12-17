/**
 * The ex post results upload template: the columns, and the results in effect
 * now (so a download, edit and upload round-trips).
 *
 * GET /api/eval/results/template
 */

import { errorResponse } from '@/lib/cedars';
import { RESULT_COLUMNS, toCsv } from '@/lib/eval';
import { currentResults } from '@/lib/eval-server';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const cur = await currentResults();
    const csv = toCsv(
      RESULT_COLUMNS,
      cur.map((r) => [r.studyId, r.programYear, r.pa, r.sector, r.measureId, r.grrKwh, r.grrTherm, r.ntgKwh, r.ntgTherm, r.note]),
    );
    return new Response(csv, {
      headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="ex_post_results.csv"' },
    });
  } catch (e) {
    return errorResponse('eval results template', e);
  }
}
