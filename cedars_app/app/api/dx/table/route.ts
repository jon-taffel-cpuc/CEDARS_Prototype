/**
 * One Data Explorer table: description, columns and types, versions, and the
 * columns shown first.
 *
 * GET /api/dx/table?t=<key>&v=<version>
 */

import { dxError, tableMeta } from '@/lib/dx-server';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const p = new URL(req.url).searchParams;
    return Response.json(await tableMeta(p.get('t') ?? '', p.get('v')));
  } catch (e) {
    return dxError('dx table', e);
  }
}
