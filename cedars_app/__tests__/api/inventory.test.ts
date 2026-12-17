import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ query: vi.fn(), callerQuery: vi.fn(), asCaller: vi.fn() }));

vi.mock('../../lib/snowflake', () => ({
  snowflake: { query: mocks.query },
  asCaller: mocks.asCaller,
}));

import { GET } from '../../app/api/inventory/route';

const bySql = (map: Record<string, unknown[] | Error>) =>
  mocks.query.mockImplementation(async (sql: string) => {
    const key = Object.keys(map).find((k) => sql.includes(k))!;
    const v = map[key];
    if (v instanceof Error) throw v;
    return { rows: v as Record<string, unknown>[] };
  });

describe('GET /api/inventory', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('NODE_ENV', 'development');
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('returns the warehouse, counts and identity', async () => {
    bySql({
      CURRENT_WAREHOUSE: [{ WAREHOUSE: 'WH' }],
      'SHOW WAREHOUSES': [{ name: 'WH', state: 'STARTED', size: 'X-Small' }, { name: 'OTHER' }],
      'SHOW TERSE DATABASES': [{ name: 'A' }, { name: 'B' }, { name: 'C' }],
    });
    const json = await (await GET()).json();
    expect(json).toEqual({
      warehouse: { name: 'WH', state: 'STARTED', size: 'X-Small' },
      warehouseCount: 2,
      databaseCount: 3,
      identity: 'dev',
    });
  });

  it('keeps the tiles that worked when one query fails', async () => {
    bySql({
      CURRENT_WAREHOUSE: [{ WAREHOUSE: 'WH' }],
      'SHOW WAREHOUSES': new Error('Insufficient privileges'),
      'SHOW TERSE DATABASES': [{ name: 'A' }],
    });
    const res = await GET();
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.databaseCount).toBe(1);
    expect(json.warehouseCount).toBeNull();
    expect(json.warehouse).toEqual({ name: 'WH', state: null, size: null });
  });

  it('returns a generic error, not the Snowflake message, when everything fails', async () => {
    mocks.query.mockRejectedValue(new Error('secret SQL text in error'));
    const res = await GET();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Query failed' });
  });

  it('does not query as owner when production requests lack caller context', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const err = Object.assign(new Error('Caller token missing'), {
      name: 'SarError',
      code: 'CALLER_CONTEXT_REQUIRED',
      details: {},
    });
    mocks.asCaller.mockRejectedValue(err);
    const res = await GET();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Query failed' });
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.callerQuery).not.toHaveBeenCalled();
  });

  it('does not expose owner inventory when production caller queries are denied', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    mocks.asCaller.mockResolvedValue({ query: mocks.callerQuery });
    const err = Object.assign(new Error('Insufficient privileges'), {
      name: 'SarError',
      code: 'QUERY_FAILED',
      details: { errorCode: '003001' },
    });
    mocks.callerQuery.mockRejectedValue(err);
    const res = await GET();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Query failed' });
    expect(mocks.callerQuery).toHaveBeenCalledTimes(3);
    expect(mocks.query).not.toHaveBeenCalled();
  });
});
