/**
 * Upload ex post results (CSV: StudyID, PrgYear, PA, Sector, MeasureID, GRR_kWh,
 * GRR_Therm, NTG_kWh, NTG_Therm, Note). preview checks it and shows what the
 * next result set would hold; save publishes that set. Uploaded rows replace
 * results with the same year, PA, sector and measure; replace=1 replaces all.
 *
 * POST /api/eval/results/upload?mode=preview|save&replace=0|1&note=...   body: CSV text, header x-file-name
 */

import { actor } from '@/lib/bp-server';
import { errorResponse } from '@/lib/cedars';
import { checkResults, mergeResults, parseCsvText, resultKey } from '@/lib/eval';
import { uploadContext } from '@/lib/eval-results';
import { currentResults, publishResults } from '@/lib/eval-server';

export const dynamic = 'force-dynamic';

const MAX_BYTES = 5 * 1024 * 1024;
const bad = (error: string, status = 400) => Response.json({ error }, { status });

export async function POST(req: Request) {
  const p = new URL(req.url).searchParams;
  const mode = p.get('mode') === 'save' ? 'save' : 'preview';
  const replaceAll = p.get('replace') === '1';
  const note = (p.get('note') ?? '').trim().slice(0, 300);
  let file = req.headers.get('x-file-name') ?? 'results.csv';
  try {
    file = decodeURIComponent(file);
  } catch {
    // keep it as sent
  }
  file = file.replace(/[^\w .()-]/g, '_').slice(0, 120);
  const text = await req.text();
  if (!text.trim()) return bad('The file is empty.');
  if (text.length > MAX_BYTES) return bad('The file is larger than 5 MB.');
  try {
    const [ctx, cur] = await Promise.all([uploadContext(), currentResults()]);
    const c = checkResults(parseCsvText(text), ctx);
    const curKeys = new Set(cur.map(resultKey));
    const replaced = c.rows.filter((r) => curKeys.has(resultKey(r))).length;
    const next = mergeResults(cur, c.rows, replaceAll);
    const out = {
      file,
      rows: c.rows.length,
      issues: c.issues.slice(0, 200),
      ok: c.ok,
      preview: c.rows.slice(0, 20),
      next: { rows: next.length, replaced: replaceAll ? cur.length : replaced, added: c.rows.length - (replaceAll ? 0 : replaced), kept: next.length - c.rows.length },
    };
    if (mode === 'preview') return Response.json(out);
    if (!c.ok) return Response.json({ ...out, error: 'Fix the errors before publishing.' }, { status: 400 });
    // Keep each kept row's publish date; new rows are published today.
    const keep = new Map(cur.map((r) => [resultKey(r), r.published]));
    const up = new Set(c.rows.map(resultKey));
    const rowsOut = next.map((r) => ({ ...r, published: up.has(resultKey(r)) ? null : (keep.get(resultKey(r)) ?? null) }));
    const set = await publishResults({ rows: rowsOut, added: c.rows.length, note: note || `Uploaded ${file}`, file, by: await actor() });
    return Response.json({ ...out, set });
  } catch (e) {
    return errorResponse('eval results upload', e);
  }
}
