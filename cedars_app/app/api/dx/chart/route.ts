/**
 * Quick chart: filtered rows grouped by one column, counted or summed, top 12
 * and "Other".
 *
 * POST /api/dx/chart  { table, version?, filters?, by, value?: 'Rows' | <numeric column> }
 */

import { body, chart, dxError } from '@/lib/dx-server';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  try {
    const b = await body(req);
    return Response.json(
      await chart({ table: String(b.table ?? ''), version: (b.version as string) ?? null, filters: b.filters, by: String(b.by ?? ''), value: (b.value as string) ?? null }),
    );
  } catch (e) {
    return dxError('dx chart', e);
  }
}
