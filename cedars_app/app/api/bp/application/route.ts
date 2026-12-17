/**
 * Filed business plan applications: upload a PA's application appendix
 * (.xlsx, the CPUC budget filing appendix), preview what it holds, save it,
 * or withdraw it.
 *
 * POST   /api/bp/application?pa=PGE&mode=preview|save   body: the .xlsx bytes, header x-file-name
 * DELETE /api/bp/application?pa=PGE&upload=<id>
 *
 * Saved values go to CEDARS_PROTO_BP_FILED with their sheet and row; the
 * upload itself to CEDARS_PROTO_BP_UPLOAD. Withdrawing sets REMOVED_AT and
 * keeps the rows for provenance.
 */

import { createHash, randomUUID } from 'node:crypto';
import { parseAppendix, type Appendix } from '@/lib/bp-appendix';
import { actor } from '@/lib/bp-server';
import { PA_IDS, paShort } from '@/lib/cedars-meta';
import { errorResponse, rows, T } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

const MAX_BYTES = 15 * 1024 * 1024;
const bad = (error: string, status = 400) => Response.json({ error }, { status });

/** What the preview shows: PA-level values by year, segment budgets, counts. */
function preview(a: Appendix, file: string, selected: string) {
  const byYear: Record<string, Record<string, number>> = {};
  for (const r of a.rows.filter((x) => x.LEVEL === 'PA')) (byYear[r.PROGRAM_YEAR ?? 'total'] ??= {})[r.METRIC] = r.VALUE;
  const segments: Record<string, Record<string, number>> = {};
  for (const r of a.rows.filter((x) => x.LEVEL === 'SEGMENT' && x.METRIC === 'BUDGET' && x.PROGRAM_YEAR !== null))
    (segments[r.SEGMENT ?? 'Other'] ??= {})[String(r.PROGRAM_YEAR)] = r.VALUE;
  const warnings = [...a.warnings];
  if (a.pa && a.pa !== selected)
    warnings.unshift(`This file is ${paShort(a.pa)}'s application ("${a.paName}"), not ${paShort(selected)}'s. It will be saved under ${paShort(a.pa)}.`);
  if (a.years.length && !a.years.some((y) => y >= 2028))
    warnings.push('The file has no values for 2028 or later, so nothing in the 2028–2035 cycle will compare against it.');
  return {
    file,
    paName: a.paName,
    pa: a.pa,
    cycle: a.cycle,
    years: a.years,
    byYear,
    segments,
    programs: a.programs,
    values: a.rows.length,
    warnings,
  };
}

export async function POST(req: Request) {
  const p = new URL(req.url).searchParams;
  const selected = p.get('pa') ?? '';
  const mode = p.get('mode') === 'save' ? 'save' : 'preview';
  if (!PA_IDS.includes(selected)) return bad('Pick a program administrator.');
  let file = req.headers.get('x-file-name') ?? 'application.xlsx';
  try {
    file = decodeURIComponent(file);
  } catch {
    // keep it as sent
  }
  file = file.slice(0, 200);
  const buf = Buffer.from(await req.arrayBuffer());
  if (!buf.length) return bad('The file is empty.');
  if (buf.length > MAX_BYTES) return bad('The file is larger than 15 MB.');

  let a: Appendix;
  try {
    a = parseAppendix(buf);
  } catch (e) {
    return bad((e as Error).message, 422);
  }
  if (!a.rows.length) return bad('No budget values were found in this workbook.', 422);
  const out = preview(a, file, selected);
  if (mode === 'preview') return Response.json(out);
  if (!a.pa) return bad(`Could not tell which PA "${a.paName}" is, so the file was not saved.`, 422);

  try {
    const by = await actor();
    const id = randomUUID();
    const sha = createHash('md5').update(buf).digest('hex');
    const values = a.rows.map((r) => ({ ...r }));
    await rows(
      `INSERT INTO ${T.bpFiled} (UPLOAD_ID, PA, CYCLE, LEVEL, SEGMENT, SECTOR, PROGRAM_ID, PROGRAM_NAME, PROGRAM_YEAR, METRIC, VALUE, SHEET, SOURCE_ROW)
       SELECT ?, ?, ?, f.value:LEVEL::VARCHAR, f.value:SEGMENT::VARCHAR, f.value:SECTOR::VARCHAR, f.value:PROGRAM_ID::VARCHAR,
              f.value:PROGRAM_NAME::VARCHAR, f.value:PROGRAM_YEAR::NUMBER, f.value:METRIC::VARCHAR, f.value:VALUE::FLOAT,
              f.value:SHEET::VARCHAR, f.value:SOURCE_ROW::NUMBER
         FROM TABLE(FLATTEN(INPUT => PARSE_JSON(?))) f`,
      [id, a.pa, a.cycle, JSON.stringify(values)],
    );
    await rows(
      `INSERT INTO ${T.bpUpload} (UPLOAD_ID, PA, PA_AS_FILED, CYCLE, SOURCE_FILE, SOURCE_SHA, N_ROWS, NOTE, UPLOADED_BY, UPLOADED_AT)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP()`,
      [id, a.pa, a.paName, a.cycle, file, sha, values.length, out.warnings.join(' ').slice(0, 1000), by],
    );
    return Response.json({ ...out, saved: true, uploadId: id });
  } catch (e) {
    return errorResponse('bp application POST', e);
  }
}

export async function DELETE(req: Request) {
  const p = new URL(req.url).searchParams;
  const pa = p.get('pa') ?? '';
  const id = p.get('upload') ?? '';
  if (!PA_IDS.includes(pa) || !/^[0-9a-f-]{36}$/.test(id)) return bad('Unknown upload.');
  try {
    const by = await actor();
    await rows(
      `UPDATE ${T.bpUpload} SET REMOVED_BY = ?, REMOVED_AT = CURRENT_TIMESTAMP() WHERE UPLOAD_ID = ? AND PA = ? AND REMOVED_AT IS NULL`,
      [by, id, pa],
    );
    return Response.json({ removed: id });
  } catch (e) {
    return errorResponse('bp application DELETE', e);
  }
}
