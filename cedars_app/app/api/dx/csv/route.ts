/**
 * Every column of the filtered rows as CSV, streamed. Capped (see csvCap) so a
 * wide table cannot exhaust the app; the page says when the cap applies.
 *
 * GET /api/dx/csv?t=<key>&v=<version>&f=<filters json>
 */

import { readFiltersParam } from '@/lib/dx';
import { csvStream, dxError } from '@/lib/dx-server';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const p = new URL(req.url).searchParams;
    const { body, name } = await csvStream({ table: p.get('t') ?? '', version: p.get('v'), filters: readFiltersParam(p.get('f')) }, req.signal);
    return new Response(body, {
      headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store' },
    });
  } catch (e) {
    return dxError('dx csv', e);
  }
}
