/**
 * A claims file to try the upload with: test copies of a program's claims in
 * a held batch (claim IDs end in -TEST so they pass the duplicate check), or,
 * when nothing is held, the header row with the required and recommended
 * columns.
 *
 * GET /api/programs/sample?pa=<PA>&prg=<program id>
 */

import { RECOMMENDED, REQUIRED, toCsv } from '@/lib/claims-csv';
import { PA_IDS } from '@/lib/cedars-meta';
import { errorResponse, PROGRAM_ID_RE, rows, T } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const pa = p.get('pa') ?? '';
  const prg = p.get('prg') ?? '';
  if (!PA_IDS.includes(pa) || !PROGRAM_ID_RE.test(prg)) return Response.json({ error: 'Pick a program.' }, { status: 400 });
  try {
    const r = await rows(
      `SELECT * EXCLUDE (BATCH_ID, LOADED_AT) FROM ${T.holdClaim} WHERE PA = ? AND PROGRAM_ID = ?
        ORDER BY CLAIM_ID LIMIT 25`,
      [pa, prg],
    );
    const name = `claims_${pa}_${prg.replace(/[^\w-]/g, '_')}_${r.length ? 'test' : 'template'}.csv`;
    let body: string;
    if (r.length) {
      const header = Object.keys(r[0]);
      body = toCsv(header, r.map((x) => header.map((h) => (h === 'CLAIM_ID' ? `${x[h]}-TEST` : x[h]))));
    } else {
      body = toCsv([...REQUIRED, ...RECOMMENDED], []);
    }
    return new Response(body, {
      headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}"` },
    });
  } catch (e) {
    return errorResponse('programs sample route', e);
  }
}
