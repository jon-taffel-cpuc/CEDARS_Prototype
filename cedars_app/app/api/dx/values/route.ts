/**
 * A column's values under the other filters, for its filter popover: the top
 * 300 with counts, or the range of a number.
 *
 * POST /api/dx/values  { table, version?, filters?, col }
 */

import { body, columnValues, dxError } from '@/lib/dx-server';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const b = await body(req);
    return Response.json(await columnValues({ table: String(b.table ?? ''), version: (b.version as string) ?? null, filters: b.filters, col: String(b.col ?? '') }));
  } catch (e) {
    return dxError('dx values', e);
  }
}
