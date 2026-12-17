/**
 * Data Explorer, shared by the page, the routes and the AI agent: filter shape
 * and validation, the operator labels, URL state, and the phrase rules that
 * read a sentence when Cortex is unavailable. No server imports here.
 */

export type ColType = 'n' | 't' | 'd' | 'b';
export type Col = { name: string; type: ColType };
export type Op = 'eq' | 'ne' | 'in' | 'contains' | 'gt' | 'ge' | 'lt' | 'le' | 'blank' | 'notblank';
export type Filter = { c: string; op: Op; v?: string | number | (string | number)[] };
export type Version = { id: string; label: string; note?: string };

/** How each operator reads in a filter pill ("Sector is Commercial"). */
export const OPS: Record<Op, string> = {
  eq: 'is',
  ne: 'is not',
  in: 'is one of',
  contains: 'contains',
  gt: 'above',
  ge: 'at least',
  lt: 'below',
  le: 'at most',
  blank: 'is blank',
  notblank: 'is not blank',
};
const OP_KEYS = Object.keys(OPS) as Op[];
const NUM_OPS: Op[] = ['eq', 'ne', 'in', 'gt', 'ge', 'lt', 'le', 'blank', 'notblank'];

export const MAX_FILTERS = 20;
export const MAX_IN = 300;
export const PAGE_ROWS = 200;

/** CSV export cap: 500,000 rows, or fewer for wide tables (15M cells). */
export const CSV_MAX_ROWS = 500_000;
const CSV_MAX_CELLS = 15_000_000;
export const csvCap = (ncols: number) => Math.max(1000, Math.min(CSV_MAX_ROWS, Math.floor(CSV_MAX_CELLS / Math.max(1, ncols))));

/**
 * Keep only filters on known columns with an operator that fits the column's
 * type and a usable value. Text values are trimmed and capped; numbers must be
 * finite. Anything else is dropped, never passed on.
 */
export function cleanFilters(raw: unknown, cols: Col[]): Filter[] {
  if (!Array.isArray(raw)) return [];
  const byName = new Map(cols.map((c) => [c.name, c]));
  const out: Filter[] = [];
  for (const f of raw.slice(0, MAX_FILTERS)) {
    if (!f || typeof f !== 'object') continue;
    const { c, op, v } = f as Record<string, unknown>;
    const col = byName.get(String(c));
    if (!col || !OP_KEYS.includes(op as Op)) continue;
    const o = op as Op;
    if (col.type === 'n' && !NUM_OPS.includes(o)) continue;
    if (o === 'blank' || o === 'notblank') {
      out.push({ c: col.name, op: o });
      continue;
    }
    const one = (x: unknown): string | number | null => {
      if (col.type === 'n') {
        const n = typeof x === 'number' ? x : Number(String(x ?? '').replace(/[$,\s]/g, ''));
        return x !== '' && x !== null && Number.isFinite(n) ? n : null;
      }
      return x === null || x === undefined ? null : String(x).trim().slice(0, 200);
    };
    if (o === 'in') {
      const list = (Array.isArray(v) ? v : [v]).slice(0, MAX_IN).map(one).filter((x) => x !== null) as (string | number)[];
      if (list.length) out.push({ c: col.name, op: o, v: list });
      continue;
    }
    const val = one(Array.isArray(v) ? v[0] : v);
    if (val === null || (o === 'contains' && val === '')) continue;
    out.push({ c: col.name, op: o, v: val });
  }
  return out;
}

/** "Sector is Commercial", "TSB at least 1,000". */
export function filterText(f: Filter): string {
  if (f.op === 'blank' || f.op === 'notblank') return `${f.c} ${OPS[f.op]}`;
  const vals = ([] as (string | number)[]).concat(f.v ?? []);
  const s = vals.map((x) => (typeof x === 'number' && !/YEAR/.test(f.c) ? x.toLocaleString('en-US') : x === '' ? '(blank)' : String(x)));
  return `${f.c} ${OPS[f.op]} ${s.length > 6 ? `${s.slice(0, 5).join(', ')} and ${s.length - 5} more` : s.join(', ')}`;
}

/** URL state: /data?t=claims&v=2025&f=<json>. Short enough for links from the agent. */
export function dataHref(table: string, filters: Filter[] = [], version?: string | null): string {
  const p = new URLSearchParams({ t: table });
  if (version) p.set('v', version);
  if (filters.length) p.set('f', JSON.stringify(filters));
  return `/data?${p.toString()}`;
}

export function readFiltersParam(s: string | null): unknown[] {
  if (!s) return [];
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- phrase rules
/**
 * Climate zones by summer heat, from the CZ cooling-degree pattern: the hot
 * inland valleys and deserts, and the mild coast. Used to read "hot" / "mild".
 */
export const HOT_ZONES = ['10', '11', '12', '13', '14', '15'];
export const MILD_ZONES = ['1', '2', '3', '3A', '3B', '5', '6', '7'];

const SECTOR_WORDS: [RegExp, string][] = [
  [/\bresidential|homes?|households?\b/, 'Residential'],
  [/\bcommercial|business(es)?\b/, 'Commercial'],
  [/\bindustrial\b/, 'Industrial'],
  [/\bagricultur(al|e)|farms?\b/, 'Agricultural'],
  [/\bpublic\b/, 'Public'],
];
const PA_WORDS: [RegExp, string][] = [
  [/\bpg&?e\b|\bpge\b|pacific gas/, 'PGE'],
  [/\bsce\b|southern california edison/, 'SCE'],
  [/\bsocalgas\b|\bscg\b/, 'SCG'],
  [/\bsdg&?e\b|\bsdge\b/, 'SDGE'],
  [/\bbayren\b/, 'BAY'],
  [/\bsocalren\b/, 'SCR'],
  [/\b3c-?ren\b|tri-county/, 'TCR'],
  [/\bi-?ren\b|inland/, 'IREN'],
  [/\bmce\b|marin/, 'MCE'],
];
const STOP = new Set(['commercial', 'residential', 'industrial', 'agricultural', 'public', 'customers', 'claims', 'programs', 'program', 'climate', 'zone', 'where', 'which', 'with', 'from', 'that', 'show', 'only', 'above', 'below', 'under', 'more', 'less', 'than', 'over', 'filed', 'quarter']);

const pick = (cols: Col[], re: RegExp) => cols.find((c) => re.test(c.name));

/**
 * Read a request with simple rules, as the prototype does without the model:
 * climate zones (by number, hot, mild), sector, PA, year, quarter, amounts
 * ("TSB above 1m"), fuel substitution, and a measure word.
 */
export function ruleFilters(q: string, cols: Col[]): Filter[] {
  const t = ` ${q.toLowerCase()} `;
  const f: Filter[] = [];
  const has = (name: string) => cols.find((c) => c.name === name);
  const cz = pick(cols, /^(CLIMATE_ZONE|E3_?CLIMATE_?ZONE|AC_CLIMATE_ZONE)$/);
  if (cz) {
    const z = t.match(/(?:\bcz|climate zones?|\bzone)\s*0?(\d{1,2}[ab]?)\b/);
    if (z) f.push({ c: cz.name, op: 'eq', v: z[1].toUpperCase() });
    else if (/\bhot\b|inland|desert/.test(t)) f.push({ c: cz.name, op: 'in', v: HOT_ZONES });
    else if (/\bmild\b|coastal|\bcool\b/.test(t)) f.push({ c: cz.name, op: 'in', v: MILD_ZONES });
  }
  const sec = has('SECTOR') ?? has('MEASURE_SECTOR') ?? has('MAIN_SECTOR') ?? has('PRIMARY_SECTOR');
  if (sec) for (const [re, v] of SECTOR_WORDS) if (re.test(t)) { f.push({ c: sec.name, op: 'eq', v }); break; }
  const pa = has('PA') ?? has('ADMIN');
  if (pa) {
    const hits = PA_WORDS.filter(([re]) => re.test(t)).map(([, v]) => v);
    if (hits.length === 1) f.push({ c: pa.name, op: 'eq', v: hits[0] });
    else if (hits.length > 1) f.push({ c: pa.name, op: 'in', v: hits });
  }
  const yc = has('PROGRAM_YEAR') ?? has('YEAR') ?? has('CLAIM_YEAR');
  const y = t.match(/\b(?:py\s?)?(20[12]\d)\b/);
  const qm = t.match(/\bq([1-4])\b/);
  const qc = has('QUARTER') ?? has('CLAIM_YEAR_QUARTER');
  if (qm && qc && y) f.push({ c: qc.name, op: 'eq', v: `${y[1]}Q${qm[1]}` });
  else if (y && yc) f.push({ c: yc.name, op: 'eq', v: Number(y[1]) });
  if (/fuel.?sub|gas to electric|electrif/.test(t)) {
    const fs = has('FUEL_SUB') ?? has('FUEL_ID');
    if (fs) f.push(fs.name === 'FUEL_SUB' ? { c: fs.name, op: 'eq', v: 'Yes' } : { c: fs.name, op: 'notblank' });
  }
  if (/open for comment|comment window|open for public/.test(t) && has('IS_OPEN')) f.push({ c: 'IS_OPEN', op: 'eq', v: 'Yes' });
  for (const m of t.matchAll(/\b([a-z_ ]{2,30}?)\s+(below|under|less than|<|above|over|more than|>|at least|at most)\s+\$?([\d.,]+)\s*(k|m|million|thousand)?\b/g)) {
    const word = m[1].trim().split(' ').pop() ?? '';
    const col = cols.find((c) => c.type === 'n' && (c.name.toLowerCase() === word || c.name.toLowerCase().replace(/_/g, '') === word.replace(/_/g, '')));
    if (!col) continue;
    const mult = m[4] === 'k' || m[4] === 'thousand' ? 1e3 : m[4] === 'm' || m[4] === 'million' ? 1e6 : 1;
    const op: Op = /at least/.test(m[2]) ? 'ge' : /at most/.test(m[2]) ? 'le' : /below|under|less|</.test(m[2]) ? 'lt' : 'gt';
    f.push({ c: col.name, op, v: Number(m[3].replace(/,/g, '')) * mult });
  }
  const mc = has('MEASURE_DESCRIPTION') ?? has('MEAS_DESCRIPTION') ?? has('MEASURE_GROUP') ?? has('PROGRAM_NAME') ?? has('NAME');
  if (mc) {
    const quoted = q.match(/"([^"]{3,60})"/);
    const word = quoted?.[1] ?? t.replace(/[^a-z0-9 -]/g, ' ').split(/\s+/).find((w) => w.length > 5 && !STOP.has(w) && !/^20\d\d$/.test(w));
    const phrase = t.match(/\b(heat pumps?(?: water heaters?)?|water heaters?|lighting|led|insulation|thermostats?|refrigerat\w+|hvac|furnaces?|boilers?|pumps?)\b/)?.[1];
    const v = quoted?.[1] ?? phrase ?? word;
    if (v) f.push({ c: mc.name, op: 'contains', v: v.replace(/s$/, '') });
  }
  return cleanFilters(f, cols);
}
