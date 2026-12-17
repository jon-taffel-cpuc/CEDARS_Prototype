/**
 * Attach a file to the next question: it goes on @CEDARS_PROTO_AI_FILES and
 * is read into text (lib/ai-files). Any type; 25 MB at most.
 *
 * POST /api/ai/attach?scope=<chat or run id>   body: the file, headers x-file-name, content-type
 *   ->  { attachment }  (sent back with the question to /api/ai/ask)
 */

import { MAX_ATTACH_BYTES, saveAttachment } from '@/lib/ai-files';
import { errorResponse } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

const bad = (error: string, status = 400) => Response.json({ error }, { status });

export async function POST(req: Request) {
  let name = req.headers.get('x-file-name') ?? 'file';
  try {
    name = decodeURIComponent(name);
  } catch {
    // keep it as sent
  }
  name = name.replace(/[\u0000-\u001f]/g, '').slice(0, 200) || 'file';
  const scope = new URL(req.url).searchParams.get('scope') ?? 'chat';
  try {
    const bytes = new Uint8Array(await req.arrayBuffer());
    if (!bytes.byteLength) return bad('The file is empty.');
    if (bytes.byteLength > MAX_ATTACH_BYTES) return bad('Files must be 25 MB or smaller.');
    const type = (req.headers.get('content-type') ?? '').split(';')[0].trim().slice(0, 120);
    const attachment = await saveAttachment({ scope, name, type: type === 'application/octet-stream' ? '' : type, bytes });
    return Response.json({ attachment });
  } catch (e) {
    return errorResponse('ai attach', e);
  }
}
