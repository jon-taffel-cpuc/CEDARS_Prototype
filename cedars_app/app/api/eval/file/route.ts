/**
 * Study files on @CEDARS_PROTO_EVAL_FILES. GET redirects to a one-hour presigned
 * URL; POST stores a file posted on a deliverable (draft opens a 14-day comment
 * window, final marks it final, attachment just adds it).
 *
 * GET  /api/eval/file?id=F123
 * POST /api/eval/file?deliverable=D-...&kind=draft|final|attachment   body: the file, header x-file-name
 */

import { actor } from '@/lib/bp-server';
import { errorResponse } from '@/lib/cedars';
import { DELIVERABLE_ID_RE, FILE_ID_RE, fileUrl, postFile } from '@/lib/eval-server';

export const dynamic = 'force-dynamic';

const MAX_BYTES = 50 * 1024 * 1024;
const bad = (error: string, status = 400) => Response.json({ error }, { status });

export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get('id') ?? '';
  if (!FILE_ID_RE.test(id)) return bad('Unknown file ID.');
  try {
    const f = await fileUrl(id);
    if (!f) return bad('That file is not on the stage.', 404);
    return Response.redirect(f.url, 302);
  } catch (e) {
    return errorResponse('eval file route', e);
  }
}

export async function POST(req: Request) {
  const p = new URL(req.url).searchParams;
  const deliverable = p.get('deliverable') ?? '';
  const kind = p.get('kind');
  if (!DELIVERABLE_ID_RE.test(deliverable)) return bad('Unknown deliverable ID.');
  if (kind !== 'draft' && kind !== 'final' && kind !== 'attachment') return bad('kind must be draft, final or attachment.');
  let name = req.headers.get('x-file-name') ?? 'file';
  try {
    name = decodeURIComponent(name);
  } catch {
    // keep it as sent
  }
  name = name.replace(/[\u0000-\u001f]/g, '').slice(0, 200) || 'file';
  try {
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (!bytes.byteLength) return bad('The file is empty.');
    if (bytes.byteLength > MAX_BYTES) return bad('Files must be 50 MB or smaller.');
    const out = await postFile({ deliverable, name, bytes, kind, by: await actor() });
    return Response.json(out);
  } catch (e) {
    return errorResponse('eval file upload', e);
  }
}
