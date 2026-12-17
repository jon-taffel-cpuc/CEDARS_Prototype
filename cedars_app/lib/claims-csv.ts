/**
 * Claims upload: a small RFC 4180 CSV parser, header matching against the
 * CEDARS claims-records columns, and the checks run before a batch is saved.
 * Pure: the route supplies the column list, known PAs and programs, and the
 * claim IDs already on file.
 */

export type ColType = 'TEXT' | 'FLOAT' | 'NUMBER' | 'DATE';

export const REQUIRED = ['CLAIM_ID', 'PA', 'PROGRAM_ID', 'CLAIM_YEAR_QUARTER', 'NUMBER_OF_UNITS'] as const;
/** Missing any of these only warns: the build reads them for names, savings and costs. */
export const RECOMMENDED = [
  'PROGRAM_NAME', 'PRIMARY_SECTOR', 'PROGRAM_SEGMENT', 'MEASURE_DESCRIPTION', 'SITE_ID',
  'TOTAL_SYSTEM_BENEFIT', 'END_USER_REBATE', 'WEIGHTED_PROGRAM_COST', 'TRC_COST', 'PAC_COST', 'BENEFITS',
  'FIRST_YEAR_NET_KWH', 'FIRST_YEAR_NET_THERM',
] as const;
/** Columns the app sets itself. */
export const MANAGED = ['BATCH_ID', 'LOADED_AT'] as const;

/** Parse CSV text into rows of strings. Handles quotes, escaped quotes, CRLF and a BOM. */
export function parseCsv(text: string): string[][] {
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let f = '';
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          f += '"';
          i++;
        } else q = false;
      } else f += c;
    } else if (c === '"' && f === '') q = true;
    else if (c === ',') {
      row.push(f);
      f = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(f);
      f = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else f += c;
  }
  row.push(f);
  if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

/** "Claim Year Quarter", "claim_year_quarter", "ClaimYearQuarter" -> CLAIM_YEAR_QUARTER-style key. */
export const normHeader = (h: string) => h.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '');

export type Header = { index: number; raw: string; column: string | null };

export function matchHeaders(header: string[], columns: Record<string, ColType>): Header[] {
  // Exact names win: CEDARS has look-alikes (SITE_ID and SITEID) that normalize the same.
  const exact = new Set(Object.keys(columns));
  const byNorm = new Map<string, string>();
  for (const c of exact) if (!byNorm.has(normHeader(c))) byNorm.set(normHeader(c), c);
  const seen = new Set<string>();
  return header.map((raw, index) => {
    const up = raw.trim().toUpperCase().replace(/\s+/g, '_');
    const c = exact.has(up) ? up : (byNorm.get(normHeader(raw)) ?? null);
    if (!c || seen.has(c) || (MANAGED as readonly string[]).includes(c)) return { index, raw, column: null };
    seen.add(c);
    return { index, raw, column: c };
  });
}

export type Issue = { check: string; level: 'error' | 'warning'; message: string; rows: number[]; count: number };

export type Checked = {
  rows: number;
  columns: string[];
  ignored: string[];
  issues: Issue[];
  ok: boolean;
  /** Parsed records, keyed by column, only when there are no errors. */
  records: Record<string, string | null>[];
  byProgram: { pa: string; programId: string; claims: number; tsb: number; incentives: number }[];
  quarters: string[];
  pas: string[];
};

export type CheckContext = {
  columns: Record<string, ColType>;
  pas: string[];
  /** "PA|PROGRAM_ID" pairs on record (claims or budgets) */
  programs: Set<string>;
  /** Claim IDs already loaded or held */
  existing: Set<string>;
  /** The program year being filed, when the upload comes from one */
  year?: number;
};

const MAX_LISTED = 8;

/** Run every check. Row numbers are 1-based file lines (the header is line 1). */
export function checkClaims(table: string[][], ctx: CheckContext): Checked {
  const [header = [], ...body] = table;
  const H = matchHeaders(header, ctx.columns);
  const cols = H.filter((h) => h.column).map((h) => h.column!) as string[];
  const ignored = H.filter((h) => !h.column && h.raw.trim()).map((h) => h.raw);
  const issues = new Map<string, Issue>();
  const add = (check: string, level: Issue['level'], message: string, line?: number) => {
    const k = `${level}|${check}|${message}`;
    const it = issues.get(k) ?? { check, level, message, rows: [], count: 0 };
    it.count++;
    if (line !== undefined && it.rows.length < MAX_LISTED) it.rows.push(line);
    issues.set(k, it);
  };

  const missing = REQUIRED.filter((c) => !cols.includes(c));
  for (const c of missing) add('Required columns', 'error', `Missing column ${c}`);
  const absent = RECOMMENDED.filter((c) => !cols.includes(c));
  if (absent.length) add('Recommended columns', 'warning', `Not in the file, so left empty: ${absent.join(', ')}`);
  if (ignored.length) add('Unknown columns', 'warning', `${ignored.length} column(s) not in the CEDARS claims layout are ignored: ${ignored.slice(0, 6).join(', ')}${ignored.length > 6 ? '…' : ''}`);
  if (!body.length) add('Rows', 'error', 'The file has no claim rows');

  const records: Record<string, string | null>[] = [];
  const ids = new Map<string, number>();
  const prog = new Map<string, { pa: string; programId: string; claims: number; tsb: number; incentives: number }>();
  const quarters = new Set<string>();
  const pas = new Set<string>();
  const num = (v: string | null) => (v === null || v === '' ? 0 : Number(v.replace(/[$,]/g, '')));

  body.forEach((r, i) => {
    const line = i + 2;
    const rec: Record<string, string | null> = {};
    for (const h of H) if (h.column) {
      const v = (r[h.index] ?? '').trim();
      rec[h.column] = v === '' ? null : v;
    }
    if (r.length > header.length) add('Row shape', 'warning', 'Rows with more values than headers (extra values ignored)', line);

    // types
    for (const c of cols) {
      const v = rec[c];
      if (v === null) continue;
      const t = ctx.columns[c];
      if ((t === 'FLOAT' || t === 'NUMBER') && !Number.isFinite(Number(v.replace(/[$,]/g, '')))) add('Numbers', 'error', `${c} is not a number`, line);
      if (t === 'DATE' && !/^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isNaN(Date.parse(v))) add('Dates', 'error', `${c} is not a date`, line);
      if ((t === 'FLOAT' || t === 'NUMBER') && v.includes(',')) rec[c] = v.replace(/[$,]/g, '');
      else if (t === 'FLOAT' || t === 'NUMBER') rec[c] = v.replace(/\$/g, '');
    }
    if (missing.length) {
      records.push(rec);
      return;
    }
    const id = rec.CLAIM_ID;
    if (!id) add('Claim ID', 'error', 'CLAIM_ID is empty', line);
    else if (ids.has(id)) add('Duplicate claim IDs', 'error', 'Claim ID appears twice in the file', line);
    else {
      ids.set(id, line);
      if (ctx.existing.has(id)) add('Duplicate claim IDs', 'error', 'Claim ID is already loaded or held', line);
    }
    const pa = rec.PA ?? '';
    if (!ctx.pas.includes(pa)) add('Program administrator', 'error', pa ? `Unknown PA code "${pa}"` : 'PA is empty', line);
    const q = rec.CLAIM_YEAR_QUARTER ?? '';
    if (!/^20\d\dQ[1-4]$/.test(q)) add('Quarter', 'error', 'CLAIM_YEAR_QUARTER must look like 2026Q3', line);
    else {
      quarters.add(q);
      if (ctx.year && Number(q.slice(0, 4)) !== ctx.year) add('Quarter', 'warning', `Quarter outside PY${ctx.year}`, line);
    }
    const units = rec.NUMBER_OF_UNITS;
    if (units === null) add('Units', 'error', 'NUMBER_OF_UNITS is empty', line);
    else if (Number(units) < 0) add('Units', 'error', 'NUMBER_OF_UNITS is negative', line);
    const pid = rec.PROGRAM_ID ?? '';
    if (!pid) add('Program', 'error', 'PROGRAM_ID is empty', line);
    else if (pa && !ctx.programs.has(`${pa}|${pid}`)) add('Program', 'warning', `Program ${pa} ${pid} is not on record (new program)`, line);
    if (pa) pas.add(pa);
    const k = `${pa}|${pid}`;
    const p = prog.get(k) ?? { pa, programId: pid, claims: 0, tsb: 0, incentives: 0 };
    p.claims++;
    p.tsb += num(rec.TOTAL_SYSTEM_BENEFIT ?? null) || 0;
    p.incentives += (num(rec.END_USER_REBATE ?? null) || 0) + (num(rec.INCENTIVE_TO_OTHERS ?? null) || 0)
      + (num(rec.DIRECT_INSTALL_LABOR ?? null) || 0) + (num(rec.DIRECT_INSTALL_MATERIALS ?? null) || 0);
    prog.set(k, p);
    records.push(rec);
  });

  const list = [...issues.values()].sort((a, b) => (a.level === b.level ? 0 : a.level === 'error' ? -1 : 1));
  const ok = !list.some((x) => x.level === 'error');
  return {
    rows: body.length,
    columns: cols,
    ignored,
    issues: list,
    ok,
    records: ok ? records : [],
    byProgram: [...prog.values()].sort((a, b) => b.claims - a.claims),
    quarters: [...quarters].sort(),
    pas: [...pas].sort(),
  };
}

/** Quote a value for CSV output. */
export const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (header: string[], rows: unknown[][]) =>
  [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
