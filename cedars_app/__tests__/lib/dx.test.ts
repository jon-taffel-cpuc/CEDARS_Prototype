import { describe, expect, it } from 'vitest';
import { cleanFilters, csvCap, dataHref, filterText, readFiltersParam, ruleFilters, type Col } from '@/lib/dx';

const COLS: Col[] = [
  { name: 'PA', type: 't' },
  { name: 'SECTOR', type: 't' },
  { name: 'CLIMATE_ZONE', type: 't' },
  { name: 'PROGRAM_YEAR', type: 'n' },
  { name: 'QUARTER', type: 't' },
  { name: 'MEASURE_DESCRIPTION', type: 't' },
  { name: 'TSB', type: 'n' },
  { name: 'IS_CS', type: 'b' },
];

describe('cleanFilters', () => {
  it('keeps known columns with fitting operators and drops the rest', () => {
    const out = cleanFilters(
      [
        { c: 'PA', op: 'eq', v: ' PGE ' },
        { c: 'NOPE', op: 'eq', v: 'x' },
        { c: 'TSB', op: 'contains', v: '1' },
        { c: 'TSB', op: 'ge', v: '$1,000' },
        { c: 'TSB', op: 'lt', v: 'abc' },
        { c: 'SECTOR', op: 'drop table', v: 'x' },
        { c: 'SECTOR', op: 'in', v: ['Commercial', 'Public', null] },
        { c: 'CLIMATE_ZONE', op: 'blank', v: 'ignored' },
        'junk',
      ],
      COLS,
    );
    expect(out).toEqual([
      { c: 'PA', op: 'eq', v: 'PGE' },
      { c: 'TSB', op: 'ge', v: 1000 },
      { c: 'SECTOR', op: 'in', v: ['Commercial', 'Public'] },
      { c: 'CLIMATE_ZONE', op: 'blank' },
    ]);
  });

  it('caps the number of filters and of listed values', () => {
    const many = Array.from({ length: 40 }, () => ({ c: 'PA', op: 'eq', v: 'PGE' }));
    expect(cleanFilters(many, COLS)).toHaveLength(20);
    const big = cleanFilters([{ c: 'PA', op: 'in', v: Array.from({ length: 900 }, (_, i) => `P${i}`) }], COLS);
    expect((big[0].v as string[]).length).toBe(300);
  });

  it('returns nothing for a non-array', () => {
    expect(cleanFilters({ c: 'PA' }, COLS)).toEqual([]);
  });
});

describe('filter text and URL state', () => {
  it('reads like the prototype pills', () => {
    expect(filterText({ c: 'SECTOR', op: 'eq', v: 'Commercial' })).toBe('SECTOR is Commercial');
    expect(filterText({ c: 'TSB', op: 'ge', v: 1000 })).toBe('TSB at least 1,000');
    expect(filterText({ c: 'CLIMATE_ZONE', op: 'blank' })).toBe('CLIMATE_ZONE is blank');
    expect(filterText({ c: 'PA', op: 'in', v: ['A', 'B', 'C', 'D', 'E', 'F', 'G'] })).toBe('PA is one of A, B, C, D, E and 2 more');
  });

  it('round-trips filters through the URL', () => {
    const f = [{ c: 'PA', op: 'eq' as const, v: 'SCE' }];
    const href = dataHref('claims', f, '2025');
    const p = new URL(href, 'http://x').searchParams;
    expect(p.get('t')).toBe('claims');
    expect(p.get('v')).toBe('2025');
    expect(readFiltersParam(p.get('f'))).toEqual(f);
    expect(readFiltersParam('not json')).toEqual([]);
    expect(dataHref('claims')).toBe('/data?t=claims');
  });

  it('caps CSV rows by width', () => {
    expect(csvCap(10)).toBe(500_000);
    expect(csvCap(367)).toBe(Math.floor(15_000_000 / 367));
  });
});

describe('ruleFilters', () => {
  it('reads sector and climate zone', () => {
    expect(ruleFilters('Commercial customers in climate zone 4', COLS)).toEqual([
      { c: 'CLIMATE_ZONE', op: 'eq', v: '4' },
      { c: 'SECTOR', op: 'eq', v: 'Commercial' },
    ]);
  });

  it('reads hot zones, a measure, a PA and a year', () => {
    const f = ruleFilters('PG&E heat pump water heaters in hot climate zones in 2025', COLS);
    expect(f).toContainEqual({ c: 'CLIMATE_ZONE', op: 'in', v: ['10', '11', '12', '13', '14', '15'] });
    expect(f).toContainEqual({ c: 'PA', op: 'eq', v: 'PGE' });
    expect(f).toContainEqual({ c: 'PROGRAM_YEAR', op: 'eq', v: 2025 });
    expect(f).toContainEqual({ c: 'MEASURE_DESCRIPTION', op: 'contains', v: 'heat pump water heater' });
  });

  it('reads a quarter and an amount', () => {
    const f = ruleFilters('2025 q3 claims with tsb above 1m', COLS);
    expect(f).toContainEqual({ c: 'QUARTER', op: 'eq', v: '2025Q3' });
    expect(f).toContainEqual({ c: 'TSB', op: 'gt', v: 1_000_000 });
  });

  it('only uses columns the table has', () => {
    expect(ruleFilters('commercial in climate zone 4', [{ name: 'NAME', type: 't' }])).toEqual([]);
  });
});
