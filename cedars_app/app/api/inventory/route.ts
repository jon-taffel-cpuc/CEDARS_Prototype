// Databases and warehouses visible to whoever the query runs as, plus the
// current warehouse's state. SHOW commands are metadata-only and need no
// warehouse, but they can take seconds on accounts with thousands of objects,
// so fetch this from the client instead of blocking a server render. Each query
// succeeds or fails on its own, so one missing grant does not fail the others.

import { queryAsCaller, type Identity } from '@/lib/run-as';

export const dynamic = 'force-dynamic';

type Rows = Record<string, unknown>[];

export async function GET() {
  const [session, warehouses, databases] = await Promise.allSettled([
    queryAsCaller('SELECT CURRENT_WAREHOUSE() AS WAREHOUSE'),
    queryAsCaller('SHOW WAREHOUSES'),
    queryAsCaller('SHOW TERSE DATABASES'),
  ]);

  const failures = [session, warehouses, databases].filter((r) => r.status === 'rejected');
  for (const f of failures)
    console.error('Inventory query failed:', (f as PromiseRejectedResult).reason);
  if (failures.length === 3) return Response.json({ error: 'Query failed' }, { status: 500 });

  const rows = (r: PromiseSettledResult<{ rows: Rows; identity: Identity }>) =>
    r.status === 'fulfilled' ? r.value.rows : null;
  const sessionRows = rows(session);
  const warehouseRows = rows(warehouses);
  const databaseRows = rows(databases);

  const name = (sessionRows?.[0]?.WAREHOUSE as string | null | undefined) ?? null;
  const current = warehouseRows?.find((w) => w.name === name);
  const counted = [databases, warehouses].find((r) => r.status === 'fulfilled');

  return Response.json({
    warehouse: sessionRows
      ? name
        ? {
            name,
            state: (current?.state as string) ?? null,
            size: (current?.size as string) ?? null,
          }
        : null
      : undefined,
    warehouseCount: warehouseRows ? warehouseRows.length : null,
    databaseCount: databaseRows ? databaseRows.length : null,
    identity: counted?.status === 'fulfilled' ? counted.value.identity : null,
  });
}
