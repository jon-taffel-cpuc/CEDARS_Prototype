/**
 * Filtered rows of a Data Explorer table: the first 200, and how many match.
 *
 * POST /api/dx/rows  { table, version?, filters?, cols?, sort?: { c, dir } }
 */

import { body, dxError, tableRows } from '@/lib/dx-server';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const b = await body(req);
    return Response.json(await tableRows({ table: String(b.table ?? ''), version: (b.version as string) ?? null, filters: b.filters, cols: b.cols, sort: b.sort }));
  } catch (e) {
    return dxError('dx rows', e);
  }
}
