/**
 * Upload a quarterly claims file (CSV, CEDARS claims-records columns): check
 * it, then save it as a held batch that File claims can load.
 *
 * POST /api/programs/upload?mode=preview|save&year=YYYY   body: CSV text, header x-file-name
 */

import { actor } from '@/lib/bp-server';
import { checkClaims, parseCsv } from '@/lib/claims-csv';
import { claimColumns, existingIds, knownPas, knownPrograms, saveBatch } from '@/lib/claims-server';
import { errorResponse } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

const MAX_BYTES = 40 * 1024 * 1024;
const MAX_ROWS = 100_000;
const bad = (error: string, status = 400) => Response.json({ error }, { status });

export async function POST(req: Request) {
  const p = new URL(req.url).searchParams;
  const mode = p.get('mode') === 'save' ? 'save' : 'preview';
  const year = /^\d{4}$/.test(p.get('year') ?? '') ? Number(p.get('year')) : undefined;
  let file = req.headers.get('x-file-name') ?? 'claims.csv';
  try {
    file = decodeURIComponent(file);
  } catch {
    // keep it as sent
  }
  file = file.replace(/[^\w .()-]/g, '_').slice(0, 120);
  const text = await req.text();
  if (!text.trim()) return bad('The file is empty.');
  if (text.length > MAX_BYTES) return bad('The file is larger than 40 MB. Split it by quarter or PA.');
  try {
    const table = parseCsv(text);
    if (table.length - 1 > MAX_ROWS) return bad(`The file has more than ${MAX_ROWS.toLocaleString('en-US')} claims. Split it.`);
    const columns = await claimColumns();
    // First pass for the IDs, then the real check with the IDs already on file.
    const idCol = table[0]?.findIndex((h) => h.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '') === 'CLAIMID') ?? -1;
    const ids = idCol >= 0 ? table.slice(1).map((r) => (r[idCol] ?? '').trim()).filter(Boolean) : [];
    const [existing, programs] = await Promise.all([existingIds(ids), knownPrograms()]);
    const c = checkClaims(table, { columns, pas: knownPas(), programs, existing, year });
    const out = {
      file,
      rows: c.rows,
      columns: c.columns,
      ignored: c.ignored,
      issues: c.issues,
      ok: c.ok,
      byProgram: c.byProgram.slice(0, 50),
      quarters: c.quarters,
      pas: c.pas,
      sample: c.records.slice(0, 5).map((r) =>
        Object.fromEntries(['CLAIM_ID', 'PA', 'PROGRAM_ID', 'CLAIM_YEAR_QUARTER', 'MEASURE_DESCRIPTION', 'NUMBER_OF_UNITS', 'TOTAL_SYSTEM_BENEFIT'].map((k) => [k, r[k] ?? null])),
      ),
    };
    if (mode === 'preview') return Response.json(out);
    if (!c.ok) return Response.json({ ...out, error: 'Fix the errors before saving.' }, { status: 400 });
    const saved = await saveBatch({ records: c.records, columns: c.columns, file, actor: await actor() });
    return Response.json({ ...out, batch: saved.batch });
  } catch (e) {
    return errorResponse('programs upload route', e);
  }
}
