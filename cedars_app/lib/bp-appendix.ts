/**
 * Reads a business plan application appendix (the CPUC budget filing
 * appendix workbook a PA files with its application) into the long rows of
 * CEDARS_PROTO_BP_FILED. Mirrors etl/compile_budgets.py parse_bp_appendix and
 * adds the program and segment tables:
 *
 *   README          PA name (A2) and reference years (A3)
 *   0 Validations   "Tab 4 - PA Spending Budget Request" by year      -> PA BUDGET
 *   7.1 ...Seg      requested budget, TSB, TRC, PAC, kWh by segment   -> SEGMENT, and
 *                   "TOTAL Portfolio" / "8-Yr Total"                  -> PA TSB, TRC, PAC
 *   4.x Program Budget (yearly "PA Spending Budget Request" columns)  -> PROGRAM BUDGET, FY_NET_KWH
 */

import { Workbook, type Cell, type Rows } from '@/lib/xlsx-lite';

export type FiledRow = {
  LEVEL: 'PA' | 'SEGMENT' | 'PROGRAM';
  SEGMENT: string | null;
  SECTOR: string | null;
  PROGRAM_ID: string | null;
  PROGRAM_NAME: string | null;
  PROGRAM_YEAR: number | null; // null = cycle total as filed
  METRIC: 'BUDGET' | 'TSB' | 'TRC' | 'PAC' | 'FY_NET_KWH';
  VALUE: number;
  SHEET: string;
  SOURCE_ROW: number;
};

export type Appendix = {
  paName: string;
  pa: string | null;
  cycle: string;
  years: number[];
  rows: FiledRow[];
  programs: number;
  warnings: string[];
};

/** PA name as typed in the README -> PA code (same table as the ETL). */
const PA_NAME: [string, string][] = [
  ['pacific gas', 'PGE'],
  ['san diego gas', 'SDGE'],
  ['southern california edison', 'SCE'],
  ['southern california gas', 'SCG'],
  ['bay area', 'BAY'],
  ['bayren', 'BAY'],
  ['marin', 'MCE'],
  ['mce', 'MCE'],
  ['peninsula', 'PCE'],
  ['pce', 'PCE'],
  ['san jose', 'SJCE'],
  ['san josé', 'SJCE'],
  ['sonoma', 'SCP'],
  ['northern california rural', 'RRN'],
  ['rural ren north', 'RRN'],
  ['sdren', 'SDRN'],
  ['san diego ren', 'SDRN'],
  ['san diego regional', 'SDRN'],
  ['central california rural', 'CCR'],
  ['inland', 'IREN'],
  ['i-ren', 'IREN'],
  ['tri-county', 'TCR'],
  ['3c-ren', 'TCR'],
  ['southern california regional', 'SCR'],
  ['socalren', 'SCR'],
  ['ava', 'AVA'],
  ['east bay', 'AVA'],
  ['cleanpowersf', 'CPSF'],
];
const PID_PREFIX: [string, string][] = [
  ['BAYREN', 'BAY'],
  ['SDGE', 'SDGE'],
  ['SDRN', 'SDRN'],
  ['IREN', 'IREN'],
  ['CCR', 'CCR'],
  ['SCR', 'SCR'],
  ['TCR', 'TCR'],
  ['RRN', 'RRN'],
  ['MCE', 'MCE'],
  ['SCG', 'SCG'],
  ['SCE', 'SCE'],
  ['PGE', 'PGE'],
  ['AVA', 'AVA'],
  ['EBCE', 'AVA'],
  ['PCE', 'PCE'],
  ['SJCE', 'SJCE'],
  ['SCP', 'SCP'],
];
const SEGMENTS: [string, string][] = [
  ['resource acquisition', 'Resource Acquisition'],
  ['market support', 'Market Support'],
  ['equity', 'Equity'],
  ['equty', 'Equity'],
  ['codes and standards', 'Codes and Standards'],
  ['codes & standards', 'Codes and Standards'],
  ['c&s', 'Codes and Standards'],
  ['em&v', 'EM&V'],
];

export function paFromName(name: string): string | null {
  const s = name.toLowerCase();
  return PA_NAME.find(([k]) => s.includes(k))?.[1] ?? null;
}
const paFromPid = (pid: string) => PID_PREFIX.find(([pre]) => pid.toUpperCase().startsWith(pre))?.[1] ?? null;
const segOf = (label: Cell) => {
  const s = String(label ?? '').trim().toLowerCase();
  return SEGMENTS.find(([k]) => s.startsWith(k))?.[1] ?? null;
};
const yearOf = (v: Cell) => {
  const m = /(20\d\d)/.exec(String(v ?? ''));
  return m ? Number(m[1]) : null;
};
function num(v: Cell | undefined): number | null {
  if (v === null || v === undefined || typeof v === 'boolean') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = v.trim().replace(/[,$]/g, '');
  if (s === '' || s.startsWith('#')) return null;
  if (s === '-') return 0;
  const x = Number(s);
  return Number.isFinite(x) ? x : null;
}
const text = (v: Cell | undefined) => (v === null || v === undefined ? '' : String(v).trim());

export function parseAppendix(buf: Buffer): Appendix {
  const wb = Workbook.from(buf);
  const warnings: string[] = [];
  const rows: FiledRow[] = [];
  if (!wb.sheetNames.includes('README') || !wb.sheetNames.includes('0 Validations')) {
    throw new Error(
      'This is not a business plan application appendix: it needs the README and "0 Validations" tabs of the CPUC budget filing appendix.',
    );
  }
  const readme = wb.rows('README');
  const paName = text(readme[1]?.[0]);
  const cycle = text(readme[2]?.[0]).replace(/\s+/g, '').replace(/[–—]/g, '-');

  // Blank template: the sample program names "abc" and "def" in 4.1
  const t41 = wb.find('4.1');
  if (t41) {
    const names = wb
      .rows(t41)
      .slice(6, 30)
      .map((r) => text(r[3]).toLowerCase());
    if (names.includes('abc') && names.includes('def'))
      throw new Error(`This is the blank appendix template (sample programs "abc" and "def" under "${paName}").`);
  }

  // PA budget request by year
  const val = wb.rows('0 Validations').slice(0, 14);
  const hi = val.findIndex((r) => text(r[1]).startsWith('Spending Budget Comparison'));
  const ri = val.findIndex((r) => text(r[1]).startsWith('Tab 4 - PA Spending Budget Request'));
  if (hi < 0 || ri < 0) warnings.push('0 Validations has no "Tab 4 - PA Spending Budget Request" row; PA budgets come from 7.1.');
  else
    for (let j = 2; j < 2 + 12; j++) {
      const y = yearOf(val[hi][j]);
      const v = num(val[ri][j]);
      if (y && v !== null)
        rows.push({ LEVEL: 'PA', SEGMENT: null, SECTOR: null, PROGRAM_ID: null, PROGRAM_NAME: null, PROGRAM_YEAR: y, METRIC: 'BUDGET', VALUE: v, SHEET: '0 Validations', SOURCE_ROW: ri + 1 });
    }

  // Segment table
  const s71 = wb.find('7.1');
  if (!s71) warnings.push('No 7.1 segment table; TSB, TRC and PAC are not available.');
  else parseSegments(wb.rows(s71), s71, rows, warnings);

  // Program tables
  let programs = 0;
  const pids: string[] = [];
  for (const name of wb.sheetNames.filter((n) => /^4\.\d/.test(n.trim()) && /program budget/i.test(n))) {
    const n = parsePrograms(wb.rows(name), name, rows, pids);
    programs = Math.max(programs, n);
  }
  if (!programs) warnings.push('No program table with yearly "PA Spending Budget Request" columns was found.');

  const pa = paFromName(paName) ?? pids.map(paFromPid).find((x) => x) ?? null;
  if (!pa) warnings.push(`Could not tell which PA "${paName}" is.`);
  const years = [...new Set(rows.map((r) => r.PROGRAM_YEAR).filter((y): y is number => y !== null))].sort();
  return { paName, pa, cycle: cycle || (years.length ? `${years[0]}-${years.at(-1)}` : ''), years, rows, programs, warnings };
}

function parseSegments(r: Rows, sheet: string, out: FiledRow[], warnings: string[]) {
  const hi = r.findIndex((x) => text(x?.[2]) === 'Segment');
  if (hi < 0) {
    warnings.push('7.1 has no Segment header row.');
    return;
  }
  const hdr = r[hi].map((h) => text(h).toLowerCase());
  const col = (re: RegExp) => hdr.findIndex((h) => re.test(h));
  const C = { budget: col(/^requested budget/), tsb: col(/^tsb$/), trc: col(/^trc$/), pac: col(/^pac$/), kwh: col(/^kwh$/) };
  let year: number | null = null;
  for (let i = hi + 1; i < r.length; i++) {
    const row = r[i] ?? [];
    const b = row[1];
    const total = /8-?yr total/i.test(text(b));
    if (typeof b === 'number' && b >= 2000 && b < 2100) year = b;
    else if (text(b) && !total) break; // '2024-2027 Total' and the notes below
    const label = text(row[2]);
    const isPortfolio = total || /^total portfolio/i.test(label);
    const seg = segOf(label);
    if (!isPortfolio && !seg) continue;
    const put = (metric: FiledRow['METRIC'], j: number) => {
      const v = j >= 0 ? num(row[j]) : null;
      if (v === null) return;
      out.push({
        LEVEL: isPortfolio ? 'PA' : 'SEGMENT',
        SEGMENT: isPortfolio ? null : seg,
        SECTOR: null,
        PROGRAM_ID: null,
        PROGRAM_NAME: null,
        PROGRAM_YEAR: total ? null : year,
        METRIC: metric,
        VALUE: v,
        SHEET: sheet,
        SOURCE_ROW: i + 1,
      });
    };
    // PA budgets by year come from 0 Validations; 7.1 adds the cycle total and segments.
    if (!isPortfolio || total) put('BUDGET', C.budget);
    put('TSB', C.tsb);
    put('TRC', C.trc);
    put('PAC', C.pac);
    put('FY_NET_KWH', C.kwh);
    if (total) break;
  }
}

function parsePrograms(r: Rows, sheet: string, out: FiledRow[], pids: string[]): number {
  const hi = r.findIndex((x) => /^new\s*\/\s*existing program/i.test(text(x?.[1])));
  if (hi < 1) return 0;
  const hdr = r[hi];
  const years = r[hi - 1] ?? [];
  const cols: { y: number; b: number; k: number }[] = [];
  for (let j = 0; j < hdr.length; j++) {
    const y = typeof years[j] === 'number' ? (years[j] as number) : null;
    if (y && /pa spending budget request/i.test(text(hdr[j])))
      cols.push({ y, b: j, k: /first year net kwh/i.test(text(hdr[j + 1])) ? j + 1 : -1 });
  }
  if (!cols.length) return 0;
  let n = 0;
  for (let i = hi + 1; i < r.length; i++) {
    const row = r[i] ?? [];
    const id = text(row[1]);
    const name = text(row[3]);
    if (/^pa program total/i.test(name)) break;
    if (!id && !name) continue;
    if (/total|^em&v|^pa spending|^cec ab/i.test(name) && !id) continue;
    let any = false;
    for (const c of cols) {
      const b = num(row[c.b]);
      const base = { LEVEL: 'PROGRAM' as const, SEGMENT: segOf(row[5]) ?? (text(row[5]) || null), SECTOR: text(row[4]) || null, PROGRAM_ID: id || null, PROGRAM_NAME: name || id, PROGRAM_YEAR: c.y, SHEET: sheet, SOURCE_ROW: i + 1 };
      if (b !== null) {
        out.push({ ...base, METRIC: 'BUDGET', VALUE: b });
        any = true;
      }
      const k = c.k >= 0 ? num(row[c.k]) : null;
      if (k !== null) out.push({ ...base, METRIC: 'FY_NET_KWH', VALUE: k });
    }
    if (any) {
      n++;
      if (id) pids.push(id);
    }
  }
  return n;
}
