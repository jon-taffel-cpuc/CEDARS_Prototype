import { describe, expect, it } from 'vitest';
import { checkClaims, matchHeaders, parseCsv, toCsv, type ColType } from '@/lib/claims-csv';

const COLS: Record<string, ColType> = {
  CLAIM_ID: 'TEXT', PA: 'TEXT', PROGRAM_ID: 'TEXT', CLAIM_YEAR_QUARTER: 'TEXT', NUMBER_OF_UNITS: 'FLOAT',
  TOTAL_SYSTEM_BENEFIT: 'FLOAT', END_USER_REBATE: 'FLOAT', SITE_ID: 'TEXT', SITEID: 'TEXT', INSTALLATION_DATE: 'DATE',
  BATCH_ID: 'TEXT',
};
const ctx = (over: Partial<Parameters<typeof checkClaims>[1]> = {}) => ({
  columns: COLS, pas: ['PGE', 'SCE'], programs: new Set(['PGE|P1']), existing: new Set<string>(), year: 2026, ...over,
});
const levels = (r: ReturnType<typeof checkClaims>, level: 'error' | 'warning') => r.issues.filter((i) => i.level === level).map((i) => i.check);

describe('parseCsv', () => {
  it('handles quotes, escaped quotes, CRLF, a BOM and blank lines', () => {
    expect(parseCsv('\ufeffa,b\r\n"x, y","he said ""hi"""\r\n\r\n1,2')).toEqual([['a', 'b'], ['x, y', 'he said "hi"'], ['1', '2']]);
  });
  it('keeps newlines inside quoted fields', () => {
    expect(parseCsv('a\n"line1\nline2"\n')).toEqual([['a'], ['line1\nline2']]);
  });
  it('round-trips through toCsv', () => {
    const rows = [['x,1', 'a"b', ''], ['2', 'plain', 'z']];
    expect(parseCsv(toCsv(['h1', 'h2', 'h3'], rows))).toEqual([['h1', 'h2', 'h3'], ...rows]);
  });
});

describe('matchHeaders', () => {
  it('matches any case and spacing, prefers exact names, skips app-managed columns', () => {
    const h = matchHeaders(['Claim ID', 'site_id', 'SiteID', 'Batch ID', 'Nope'], COLS);
    expect(h.map((x) => x.column)).toEqual(['CLAIM_ID', 'SITE_ID', 'SITEID', null, null]);
  });
});

describe('checkClaims', () => {
  const head = 'CLAIM_ID,PA,PROGRAM_ID,CLAIM_YEAR_QUARTER,NUMBER_OF_UNITS,TOTAL_SYSTEM_BENEFIT,END_USER_REBATE';
  it('passes a clean file and totals it by program', () => {
    const r = checkClaims(parseCsv(`${head}\nA1,PGE,P1,2026Q2,3,"1,000",50\nA2,PGE,P1,2026Q2,1,500,$25`), ctx());
    expect(r.ok).toBe(true);
    expect(levels(r, 'error')).toEqual([]);
    expect(r.byProgram).toEqual([{ pa: 'PGE', programId: 'P1', claims: 2, tsb: 1500, incentives: 75 }]);
    expect(r.records[0].TOTAL_SYSTEM_BENEFIT).toBe('1000');
    expect(r.quarters).toEqual(['2026Q2']);
  });
  it('blocks missing required columns', () => {
    const r = checkClaims(parseCsv('CLAIM_ID,PA\nA1,PGE'), ctx());
    expect(r.ok).toBe(false);
    expect(r.issues.filter((i) => i.check === 'Required columns').length).toBe(3);
    expect(r.records).toEqual([]);
  });
  it('flags bad values row by row, with file line numbers', () => {
    const r = checkClaims(
      parseCsv(`${head}\nA1,PGE,P1,2026Q5,abc,1,1\nA1,ZZZ,,2026Q2,-1,1,1\nA3,PGE,P1,2026Q1,1,1,1`),
      ctx({ existing: new Set(['A3']) }),
    );
    expect(r.ok).toBe(false);
    const by = Object.fromEntries(r.issues.map((i) => [`${i.check}|${i.message}`, i.rows]));
    expect(by['Numbers|NUMBER_OF_UNITS is not a number']).toEqual([2]);
    expect(by['Quarter|CLAIM_YEAR_QUARTER must look like 2026Q3']).toEqual([2]);
    expect(by['Duplicate claim IDs|Claim ID appears twice in the file']).toEqual([3]);
    expect(by['Duplicate claim IDs|Claim ID is already loaded or held']).toEqual([4]);
    expect(by['Program administrator|Unknown PA code "ZZZ"']).toEqual([3]);
    expect(by['Units|NUMBER_OF_UNITS is negative']).toEqual([3]);
    expect(by['Program|PROGRAM_ID is empty']).toEqual([3]);
  });
  it('warns, without blocking, on a new program or a quarter outside the year', () => {
    const r = checkClaims(parseCsv(`${head}\nA1,SCE,NEW,2025Q4,1,1,1`), ctx());
    expect(r.ok).toBe(true);
    expect(levels(r, 'warning')).toEqual(expect.arrayContaining(['Program', 'Quarter']));
  });
  it('checks dates', () => {
    const r = checkClaims(parseCsv(`${head},INSTALLATION_DATE\nA1,PGE,P1,2026Q2,1,1,1,not a date`), ctx());
    expect(levels(r, 'error')).toEqual(['Dates']);
  });
});
