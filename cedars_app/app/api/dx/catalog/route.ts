/**
 * Data Explorer table list, by group, for the side nav.
 *
 * GET /api/dx/catalog
 */

import { catalogList } from '@/lib/dx-server';

export const dynamic = 'force-dynamic';

export async function GET() {
  return Response.json({ groups: catalogList() });
}
