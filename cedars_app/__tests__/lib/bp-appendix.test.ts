import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { paFromName, parseAppendix } from '@/lib/bp-appendix';
import { unzip, xmlText } from '@/lib/xlsx-lite';

// The real 2024-2031 application appendices in the workspace's References folder.
const DIR = resolve(__dirname, '../../../References/Budget filings');
const RRN = resolve(DIR, 'budget_filing_appendix_v1 (10).xlsx');
const SDRN = resolve(DIR, 'budget_filing_appendix_v1 (11).xlsx');
const TEMPLATE = resolve(DIR, 'budget_filing_appendix_v1 (12).xlsx');

/** A one-entry zip archive, for the reader's own tests. */
function zip1(name: string, data: Buffer) {
  const body = deflateRawSync(data);
  const n = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(n.length, 26);
  const cen = Buffer.alloc(46);
  cen.writeUInt32LE(0x02014b50, 0);
  cen.writeUInt16LE(8, 10);
  cen.writeUInt32LE(body.length, 20);
  cen.writeUInt32LE(data.length, 24);
  cen.writeUInt16LE(n.length, 28);
  cen.writeUInt32LE(0, 42);
  const cdOff = local.length + n.length + body.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(cen.length + n.length, 12);
  end.writeUInt32LE(cdOff, 16);
  return Buffer.concat([local, n, body, cen, n, end]);
}

describe('xlsx-lite', () => {
  it('unzips deflated entries', () => {
    const files = unzip(zip1('a.txt', Buffer.from('hello world')));
    expect(files.get('a.txt')?.toString()).toBe('hello world');
  });
  it('decodes XML entities', () => {
    expect(xmlText('PG&amp;E &#8211; &#x41;')).toBe('PG&E – A');
  });
  it('rejects non-zip input', () => {
    expect(() => unzip(Buffer.from('not a zip file at all, just text'))).toThrow(/not an \.xlsx/i);
  });
});

describe('parseAppendix', () => {
  it('maps PA names to codes', () => {
    expect(paFromName('Northern California Rural Regional Energy Network')).toBe('RRN');
    expect(paFromName('SDREN')).toBe('SDRN');
    expect(paFromName('Pacific Gas and Electric')).toBe('PGE');
  });

  it.skipIf(!existsSync(RRN))('reads the RuralREN 2024-2031 appendix', () => {
    const a = parseAppendix(readFileSync(RRN));
    expect(a.pa).toBe('RRN');
    expect(a.cycle).toBe('2024-2031');
    expect(a.years).toEqual([2024, 2025, 2026, 2027, 2028, 2029, 2030, 2031]);
    const paBudget = (y: number) => a.rows.find((r) => r.LEVEL === 'PA' && r.METRIC === 'BUDGET' && r.PROGRAM_YEAR === y)?.VALUE;
    // Same values the ETL loaded as BP_APP
    expect(paBudget(2028)).toBeCloseTo(11598919.300654, 3);
    expect(paBudget(2031)).toBeCloseTo(12483010.4679414, 3);
    const tsb2028 = a.rows.find((r) => r.LEVEL === 'PA' && r.METRIC === 'TSB' && r.PROGRAM_YEAR === 2028)?.VALUE;
    expect(tsb2028).toBe(1555846);
    const total = a.rows.find((r) => r.LEVEL === 'PA' && r.METRIC === 'BUDGET' && r.PROGRAM_YEAR === null)?.VALUE;
    expect(total).toBeCloseTo(81963426.218, 2);
    const eq = a.rows.find((r) => r.LEVEL === 'SEGMENT' && r.SEGMENT === 'Equity' && r.METRIC === 'BUDGET' && r.PROGRAM_YEAR === 2028);
    expect(eq?.VALUE).toBeCloseTo(10945976.58, 1);
    const p = a.rows.filter((r) => r.LEVEL === 'PROGRAM' && r.METRIC === 'BUDGET' && r.PROGRAM_YEAR === 2028);
    expect(p.find((r) => r.PROGRAM_ID === 'RRN001')?.VALUE).toBeCloseTo(2048290.16, 1);
    expect(a.programs).toBeGreaterThanOrEqual(9);
  });

  it.skipIf(!existsSync(SDRN))('reads the SDREN appendix, whose program table has no program IDs', () => {
    const a = parseAppendix(readFileSync(SDRN));
    expect(a.pa).toBe('SDRN');
    const b = a.rows.filter((r) => r.LEVEL === 'PA' && r.METRIC === 'BUDGET' && r.PROGRAM_YEAR === 2028);
    expect(b[0]?.VALUE).toBe(41219821);
    expect(a.rows.some((r) => r.LEVEL === 'PROGRAM' && r.PROGRAM_NAME === 'Commercial')).toBe(true);
  });

  it.skipIf(!existsSync(TEMPLATE))('rejects the blank template', () => {
    expect(() => parseAppendix(readFileSync(TEMPLATE))).toThrow(/blank appendix template/);
  });
});
