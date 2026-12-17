import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('../../lib/snowflake', () => ({ snowflake: { query: mocks.query }, asCaller: vi.fn() }));

import { CATALOG, innerFor } from '@/lib/dx-catalog';
import { whereSql, tableRows } from '@/lib/dx-server';
import type { Col } from '@/lib/dx';

const COLS: Col[] = [
  { name: 'PA', type: 't' },
  { name: 'TSB', type: 'n' },
  { name: 'POSTED_AT', type: 'd' },
];

describe('whereSql', () => {
  it('quotes identifiers and binds every value', () => {
    const w = whereSql(
      [
        { c: 'PA', op: 'eq', v: "pge'; drop table x; --" },
        { c: 'TSB', op: 'ge', v: 10 },
        { c: 'PA', op: 'in', v: ['SCE', ''] },
        { c: 'PA', op: 'contains', v: '50%_off' },
        { c: 'POSTED_AT', op: 'lt', v: '2026-01-01' },
      ],
      COLS,
    );
    expect(w.sql).not.toContain('drop table');
    expect(w.sql).toContain('UPPER(TO_VARCHAR("PA")) = ?');
    expect(w.sql).toContain('"TSB" >= ?');
    expect(w.sql).toContain(`(UPPER(TO_VARCHAR("PA")) IN (?) OR "PA" IS NULL OR TO_VARCHAR("PA") = '')`);
    expect(w.sql).toContain('TO_VARCHAR("POSTED_AT") < ?');
    expect(w.binds).toEqual(["PGE'; DROP TABLE X; --", 10, 'SCE', '%50\\%\\_off%', '2026-01-01']);
  });

  it('ignores filters on columns it was not given', () => {
    expect(whereSql([{ c: 'EVIL"', op: 'eq', v: 'x' }], COLS)).toEqual({ sql: 'TRUE', binds: [] });
  });

  it('treats ne as "not this value, or empty"', () => {
    expect(whereSql([{ c: 'TSB', op: 'ne', v: 0 }], COLS).sql).toBe('("TSB" IS NULL OR "TSB" <> ?)');
  });
});

describe('catalog', () => {
  it('has unique keys, a default column list and a known group for every table', () => {
    const keys = CATALOG.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const e of CATALOG) {
      expect(e.object || e.sql).toBeTruthy();
      expect(e.show.length).toBeGreaterThan(0);
      if (e.cols) for (const c of e.show) expect(e.cols.map(([n]) => n)).toContain(c);
    }
  });

  it('binds the version once per placeholder and never interpolates it', async () => {
    mocks.query.mockResolvedValue({ rows: [] });
    const evil = "x' OR 1=1 --";
    const claims = CATALOG.find((e) => e.key === 'claims')!;
    const c = await innerFor(claims, evil);
    expect(c.sql).not.toContain(evil);
    expect(c.binds).toEqual([evil]);
    const day = CATALOG.find((e) => e.key === 'acc_day')!;
    const d = await innerFor(day, evil);
    expect(d.sql).toContain('EEOPS_RECET_ACC_2026_ELECTRIC_HOURLY');
    expect(d.binds).toEqual([]);
  });
});

describe('tableRows', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('puts the filter binds before the version bind in the count query', async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      // The claims query names the batch table too, so match the count first.
      if (sql.includes('COUNT_IF')) return { rows: [{ M: '5', T: '9' }] };
      if (sql.startsWith('SELECT BATCH_ID, LABEL, N_ROWS')) return { rows: [{ BATCH_ID: '2025', LABEL: 'PY2025', N_ROWS: '1', AT: '2026-12-16' }] };
      return { rows: [{ CLAIM_ID: 'A' }] };
    });
    const r = await tableRows({ table: 'claims', version: '2025', filters: [{ c: 'PA', op: 'eq', v: 'SCE' }], cols: ['CLAIM_ID'] });
    expect(r).toMatchObject({ version: '2025', matching: 5, total: 9 });
    const count = mocks.query.mock.calls.find(([sql]) => String(sql).includes('COUNT_IF'))!;
    expect(count[1].binds).toEqual(['SCE', '2025']);
    const data = mocks.query.mock.calls.find(([sql]) => String(sql).includes('LIMIT 200'))!;
    expect(data[1].binds).toEqual(['2025', 'SCE']);
  });

  it('rejects an unknown table', async () => {
    await expect(tableRows({ table: 'users' })).rejects.toThrow('Unknown table.');
  });
});
