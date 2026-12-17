import { describe, expect, it } from 'vitest';
import {
  calcPrograms,
  emptyCost,
  emptyMeasure,
  importCSV,
  normCZ,
  parseCSV,
  portfolio,
  sanitizeDoc,
  summarize,
  toCSV,
  type PlanDoc,
} from '@/lib/bp-calc';

const doc = (): PlanDoc => ({
  v: 1,
  pa: 'PGE',
  cycle: '2028-2035',
  seq: 1,
  programs: [
    {
      key: 'a',
      id: 'PGE21012_BP',
      from: 'PGE21012',
      name: 'Commercial Deemed Incentives',
      sector: 'Commercial',
      segment: 'Resource Acquisition',
      ref: 4_000_000,
      adj: 1.5,
      cost: { admin: 100, marketing: 50, di: 0, emv: null },
      ms: [emptyMeasure({ mid: 'SWHC045', qty: 10, inc: 20, cost: 50, ntg: 0.8, kwh: 1000, tsb: 30, ben: 100 })],
    },
  ],
});

describe('bp-calc', () => {
  it('computes period 1 from entered values only', () => {
    const [r] = calcPrograms(doc(), 'p1');
    // 10 units x 4 years
    expect(r.t.incentives).toBe(10 * 4 * 20);
    expect(r.t.other).toBe((100 + 50) * 4);
    expect(r.t.budget).toBe(800 + 600);
    expect(r.t.tsb).toBe(40 * 30);
    expect(r.t.ben).toBe(4000);
    // TRC = benefits / (other + qty x cost x NTG)
    expect(r.t.trc).toBeCloseTo(4000 / (600 + 40 * 50 * 0.8));
    expect(r.t.pac).toBeCloseTo(4000 / (600 + 800));
    expect(r.t.gwh).toBeCloseTo((10 * 1000 * 0.8) / 1e6);
  });

  it('scales period 2 by the participation adjustment and averages GWh over the full cycle', () => {
    const [p2] = calcPrograms(doc(), 'p2');
    expect(p2.t.incentives).toBe(10 * 1.5 * 4 * 20);
    const [all] = calcPrograms(doc(), 'all');
    expect(all.t.incentives).toBe(800 + 1200);
    expect(all.t.gwh).toBeCloseTo(((10 + 15) * 1000 * 0.8) / 2 / 1e6);
  });

  it('leaves results blank when their inputs are missing', () => {
    const d = doc();
    d.programs[0].ms = [emptyMeasure({ mid: 'X', qty: 5 })];
    d.programs[0].cost = emptyCost();
    const t = portfolio(calcPrograms(d, 'p1'));
    expect(t.budget).toBe(0);
    expect(t.tsb).toBeNull();
    expect(t.trc).toBeNull();
    expect(t.pac).toBeNull();
    expect(t.gwh).toBeNull();
    expect(t.complete).toBe(0);
  });

  it('summarizes every period', () => {
    const s = summarize(doc());
    expect(s.programs).toBe(1);
    expect(s.measures).toBe(1);
    expect(s.all.budget).toBeCloseTo(s.p1.budget + s.p2.budget);
  });

  it('sanitizes untrusted documents', () => {
    const d = sanitizeDoc({ programs: [{ name: 'x'.repeat(500), adj: 9, cost: { admin: '1,000' }, ms: [{ qty: '$12', ntg: 'abc' }] }] }, 'SCE');
    expect(d.pa).toBe('SCE');
    expect(d.programs[0].name.length).toBe(160);
    expect(d.programs[0].adj).toBe(3);
    expect(d.programs[0].cost.admin).toBe(1000);
    expect(d.programs[0].ms[0].qty).toBe(12);
    expect(d.programs[0].ms[0].ntg).toBeNull();
  });
});

describe('CSV import', () => {
  it('parses quoted fields', () => {
    const { cols, rows } = parseCSV('a,b\r\n"x, y","say ""hi"""\n');
    expect(cols).toEqual(['a', 'b']);
    expect(rows[0]).toEqual({ a: 'x, y', b: 'say "hi"' });
  });

  it('round-trips through toCSV', () => {
    const text = toCSV(['Program', 'Measure ID'], [{ Program: 'A, B', 'Measure ID': 'M1' }]);
    expect(parseCSV(text).rows[0]).toEqual({ Program: 'A, B', 'Measure ID': 'M1' });
  });

  it('normalizes climate zones', () => {
    expect(normCZ('cz3')).toBe('CZ03');
    expect(normCZ('12')).toBe('CZ12');
    expect(normCZ('3A')).toBe('3A');
  });

  it('adds rows, creates new programs and leaves missing values blank', () => {
    const csv = toCSV(
      ['Program', 'Measure ID', 'Climate zone', 'Building type', 'Quantity per year', 'Incentive per unit', 'NTG'],
      [
        { Program: 'Commercial Deemed Incentives', 'Measure ID': 'SWHC045', 'Climate zone': 'cz4', 'Building type': 'single family', 'Quantity per year': '1,200', NTG: '85' },
        { Program: 'Heat Pump Ready Homes', 'Measure ID': 'SWWH042', 'Climate zone': 'CZ12', 'Quantity per year': 300, 'Incentive per unit': '$500' },
        { Program: 'Heat Pump Ready Homes', 'Measure ID': '', 'Quantity per year': 5 },
      ],
    );
    const r = importCSV(doc(), csv);
    expect(r.added).toBe(2);
    expect(r.newPrograms).toBe(1);
    expect(r.skipped).toBe(1);
    const a = r.doc.programs[0].ms.at(-1)!;
    expect(a).toMatchObject({ cz: 'CZ04', bt: 'SFm', qty: 1200, ntg: 0.85, inc: null, tsb: null, src: 'csv' });
    const p = r.doc.programs.find((x) => x.name === 'Heat Pump Ready Homes')!;
    expect(p.id).toBe('PGE-002_BP');
    expect(p.ms[0].inc).toBe(500);
  });

  it('rejects files without the required columns', () => {
    const r = importCSV(doc(), 'Program,Climate zone\nA,CZ03\n');
    expect(r.added).toBe(0);
    expect(r.message).toMatch(/Measure ID/);
  });
});
