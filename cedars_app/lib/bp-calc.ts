/**
 * Business plan drafts: the document a PA builds on the Business plans page,
 * and the arithmetic that turns it into budget, TSB, TRC, PAC and savings.
 * Pure functions, shared by the client (live recalculation) and the server
 * (validation and the stored summary).
 *
 * Nothing is projected from claims. Every per-unit value on a measure is
 * entered by the user, from a CSV, or (once the API is connected) from eTRM.
 * A result whose inputs are missing stays null and shows as blank.
 *
 * Per program and period (4 program years; period 2 scaled by the program's
 * mid-cycle participation adjustment):
 *   incentives   = sum(quantity x incentive per unit) x years
 *   other costs  = admin + marketing + direct implementation + EM&V, per year x years
 *   budget       = incentives + other costs
 *   TSB          = sum(quantity x TSB per unit) x years
 *   TRC          = benefits / (other costs + net participant cost),
 *                  net participant cost = quantity x measure cost x NTG
 *   PAC          = benefits / (other costs + incentives)
 *   net GWh / yr = sum(quantity x unit kWh x NTG) / 1e6
 */

export const BP_CYCLE = '2028-2035';
export const BP_YEARS = [2028, 2029, 2030, 2031, 2032, 2033, 2034, 2035];

export type Period = 'p1' | 'p2' | 'all';
export const PERIODS: Record<Period, { label: string; years: string; first: number; last: number }> = {
  p1: { label: 'Period 1', years: '2028–2031', first: 2028, last: 2031 },
  p2: { label: 'Period 2', years: '2032–2035', first: 2032, last: 2035 },
  all: { label: 'Full cycle', years: '2028–2035', first: 2028, last: 2035 },
};

/** Milestones of the 8-year cycle (illustrative dates, as in the prototype). */
export const MILESTONES: { key: string; label: string; date: string; detail: string }[] = [
  { key: 'draft', label: 'Draft', date: '2026-06-15', detail: 'Build the 2028–2035 portfolio' },
  { key: 'file', label: 'File', date: '2027-02-15', detail: 'File the application with the CPUC' },
  { key: 'decision', label: 'Decision', date: '2027-11-15', detail: 'CPUC decision on the 8-year plan' },
  { key: 'mcfile', label: 'Mid-cycle filing', date: '2031-03-01', detail: 'Adjust budgets and programs for 2032–2035' },
  { key: 'mcdecision', label: 'Mid-cycle decision', date: '2031-11-15', detail: 'CPUC decision on the adjustment' },
];

export const COSTS = [
  ['admin', 'Administration'],
  ['marketing', 'Marketing and outreach'],
  ['di', 'Direct implementation'],
  ['emv', 'EM&V'],
] as const;
export type CostKey = (typeof COSTS)[number][0];
export const BUDGET_KEYS = ['Incentives', ...COSTS.map((c) => c[1])];

export const BP_SECTORS = ['Residential', 'Commercial', 'Industrial', 'Agricultural', 'Public', 'Cross-Cutting'];
export const BP_SEGMENTS = ['Resource Acquisition', 'Market Support', 'Equity', 'Codes and Standards', 'EM&V'];
export const CLIMATE_ZONES = Array.from({ length: 16 }, (_, i) => `CZ${String(i + 1).padStart(2, '0')}`);
/** eTRM building type codes most used in CEDARS claims, offered as suggestions. */
export const BUILDING_TYPES: [string, string][] = [
  ['Any', 'Any'],
  ['SFm', 'Single family'],
  ['MFm', 'Multifamily'],
  ['DMo', 'Double-wide mobile home'],
  ['Res', 'Residential (any)'],
  ['Com', 'Commercial (any)'],
  ['OfS', 'Office, small'],
  ['OfL', 'Office, large'],
  ['RtS', 'Retail, small'],
  ['Gro', 'Grocery'],
  ['Htl', 'Hotel'],
  ['ESe', 'Education, secondary'],
  ['EPr', 'Education, primary'],
  ['Hsp', 'Hospital'],
  ['Asm', 'Assembly'],
  ['Ind', 'Industrial (any)'],
  ['Ag', 'Agricultural (any)'],
];

/** Per-unit fields of a measure, in entry order. */
export const UNIT_FIELDS = [
  ['inc', 'Incentive per unit', '$'],
  ['cost', 'Measure cost per unit', '$'],
  ['kwh', 'Unit kWh', 'kWh / yr'],
  ['kw', 'Unit kW', 'kW'],
  ['therm', 'Unit therms', 'therms / yr'],
  ['ntg', 'NTG', '0–1'],
  ['eul', 'EUL', 'years'],
  ['tsb', 'TSB per unit', '$, lifecycle'],
  ['ben', 'Benefits per unit', '$, lifecycle'],
] as const;
export type UnitKey = (typeof UNIT_FIELDS)[number][0];

export type Measure = {
  mid: string;
  desc: string;
  cz: string;
  bt: string;
  unit: string;
  qty: number | null; // per program year
  src: 'manual' | 'csv' | 'etrm';
} & Record<UnitKey, number | null>;

export type Program = {
  key: string; // stable within the plan
  id: string; // program ID as it will be filed, e.g. PGE21012_BP
  from: string | null; // 2024-2027 program it carries forward
  name: string;
  sector: string;
  segment: string;
  ref: number | null; // 2024-2027 filed budget (4 years), reference only
  adj: number; // 2032-2035 participation, 1 = unchanged
  cost: Record<CostKey, number | null>; // per program year
  ms: Measure[];
};

export type PlanDoc = { v: 1; pa: string; cycle: string; seq: number; programs: Program[] };

export type Totals = {
  budget: number;
  incentives: number;
  other: number;
  cost: Record<CostKey, number>;
  tsb: number | null;
  ben: number | null;
  trc: number | null;
  pac: number | null;
  gwh: number | null; // net first-year GWh per program year
  therms: number | null; // net first-year therms per program year
  npc: number | null; // net participant cost (TRC side)
  measures: number;
  complete: number; // measures with quantity and benefits entered
};

export type ProgramResult = { p: Program; t: Totals; byMeasure: { m: Measure; t: Totals }[] };

export type Summary = { programs: number; measures: number } & Record<Period, Totals>;

const num = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? null : v);
const add = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : a + b);

export function emptyCost(): Record<CostKey, number | null> {
  return { admin: null, marketing: null, di: null, emv: null };
}

export function emptyMeasure(over: Partial<Measure> = {}): Measure {
  return {
    mid: '',
    desc: '',
    cz: '',
    bt: '',
    unit: '',
    qty: null,
    inc: null,
    cost: null,
    kwh: null,
    kw: null,
    therm: null,
    ntg: null,
    eul: null,
    tsb: null,
    ben: null,
    src: 'manual',
    ...over,
  };
}

/** One measure line for one period: 4 years, scaled by the participation factor. */
function measureTotals(m: Measure, years: number, scale: number): Totals {
  const q = (num(m.qty) ?? 0) * years * scale;
  const per = (k: UnitKey) => (num(m[k]) === null ? null : q * (m[k] as number));
  const ntg = num(m.ntg) ?? 1;
  const inc = per('inc') ?? 0;
  const ben = per('ben');
  const npc = num(m.cost) === null ? null : q * (m.cost as number) * ntg;
  const fy = (k: 'kwh' | 'therm') => (num(m[k]) === null ? null : ((num(m.qty) ?? 0) * scale * (m[k] as number) * ntg));
  const kwh = fy('kwh');
  return {
    budget: inc,
    incentives: inc,
    other: 0,
    cost: { admin: 0, marketing: 0, di: 0, emv: 0 },
    tsb: per('tsb'),
    ben,
    trc: ben !== null && npc !== null && npc > 0 ? ben / npc : null,
    pac: ben !== null && inc > 0 ? ben / inc : null,
    gwh: kwh === null ? null : kwh / 1e6,
    therms: fy('therm'),
    npc,
    measures: 1,
    complete: num(m.qty) !== null && ben !== null ? 1 : 0,
  };
}

function sumTotals(list: Totals[], other: Record<CostKey, number>): Totals {
  const o = COSTS.reduce((a, [k]) => a + other[k], 0);
  let incentives = 0,
    tsb: number | null = null,
    ben: number | null = null,
    npc: number | null = null,
    gwh: number | null = null,
    therms: number | null = null,
    measures = 0,
    complete = 0;
  for (const t of list) {
    incentives += t.incentives;
    tsb = add(tsb, t.tsb);
    ben = add(ben, t.ben);
    npc = add(npc, t.npc);
    gwh = add(gwh, t.gwh);
    therms = add(therms, t.therms);
    measures += t.measures;
    complete += t.complete;
  }
  const trcDen = o + (npc ?? 0);
  const pacDen = o + incentives;
  return {
    budget: incentives + o,
    incentives,
    other: o,
    cost: other,
    tsb,
    ben,
    trc: ben !== null && trcDen > 0 ? ben / trcDen : null,
    pac: ben !== null && pacDen > 0 ? ben / pacDen : null,
    gwh,
    therms,
    npc,
    measures,
    complete,
  };
}

function programPeriod(p: Program, years: number, scale: number) {
  const byMeasure = p.ms.map((m) => ({ m, t: measureTotals(m, years, scale) }));
  const other = Object.fromEntries(COSTS.map(([k]) => [k, (num(p.cost[k]) ?? 0) * years * scale])) as Record<
    CostKey,
    number
  >;
  return { p, t: sumTotals(byMeasure.map((x) => x.t), other), byMeasure };
}

/** Results per program for a period. Full cycle = period 1 + period 2; GWh/yr is the 8-year average. */
export function calcPrograms(doc: PlanDoc, period: Period): ProgramResult[] {
  return doc.programs.map((p) => {
    if (period === 'p1') return programPeriod(p, 4, 1);
    if (period === 'p2') return programPeriod(p, 4, num(p.adj) ?? 1);
    const a = programPeriod(p, 4, 1);
    const b = programPeriod(p, 4, num(p.adj) ?? 1);
    const other = Object.fromEntries(COSTS.map(([k]) => [k, a.t.cost[k] + b.t.cost[k]])) as Record<CostKey, number>;
    const byMeasure = a.byMeasure.map((x, i) => {
      const t = sumTotals([x.t, b.byMeasure[i].t], { admin: 0, marketing: 0, di: 0, emv: 0 });
      return { m: x.m, t: { ...t, gwh: half(t.gwh), therms: half(t.therms), measures: 1, complete: x.t.complete } };
    });
    const t = sumTotals([...a.byMeasure, ...b.byMeasure].map((x) => x.t), other);
    return { p, t: { ...t, gwh: half(t.gwh), therms: half(t.therms), measures: a.t.measures, complete: a.t.complete }, byMeasure };
  });
}

const half = (v: number | null) => (v === null ? null : v / 2);

export function portfolio(results: ProgramResult[]): Totals {
  const other = Object.fromEntries(
    COSTS.map(([k]) => [k, results.reduce((a, r) => a + r.t.cost[k], 0)]),
  ) as Record<CostKey, number>;
  return sumTotals(
    results.map((r) => r.t),
    other,
  );
}

export function summarize(doc: PlanDoc): Summary {
  const out = { programs: doc.programs.length, measures: doc.programs.reduce((a, p) => a + p.ms.length, 0) } as Summary;
  for (const per of ['p1', 'p2', 'all'] as Period[]) {
    out[per] = portfolio(calcPrograms(doc, per));
  }
  return out;
}

// ------------------------------------------------------------------ editing

export function newProgramKey(doc: PlanDoc): { key: string; id: string; seq: number } {
  const seq = doc.seq + 1;
  return { key: `n${seq}`, id: `${doc.pa}-${String(seq).padStart(3, '0')}_BP`, seq };
}

export function newProgram(doc: PlanDoc, over: Partial<Program> = {}): { doc: PlanDoc; program: Program } {
  const { key, id, seq } = newProgramKey(doc);
  const program: Program = {
    key,
    id,
    from: null,
    name: `New program ${seq}`,
    sector: 'Residential',
    segment: 'Resource Acquisition',
    ref: null,
    adj: 1,
    cost: emptyCost(),
    ms: [],
    ...over,
  };
  return { doc: { ...doc, seq, programs: [...doc.programs, program] }, program };
}

// ------------------------------------------------------------------ validation

const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.slice(0, max) : v === null || v === undefined ? '' : String(v).slice(0, max));
const nn = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const x = typeof v === 'number' ? v : Number(String(v).replace(/[$,\s]/g, ''));
  return Number.isFinite(x) ? x : null;
};

export const LIMITS = { programs: 400, measures: 6000 };

/** Coerce an untrusted document (from the client) into a PlanDoc, or throw. */
export function sanitizeDoc(x: unknown, pa: string): PlanDoc {
  const d = (x ?? {}) as Record<string, unknown>;
  const progs = Array.isArray(d.programs) ? d.programs : [];
  if (progs.length > LIMITS.programs) throw new Error(`A plan can hold up to ${LIMITS.programs} programs.`);
  let total = 0;
  const programs: Program[] = progs.map((raw, i) => {
    const p = (raw ?? {}) as Record<string, unknown>;
    const ms = Array.isArray(p.ms) ? p.ms : [];
    total += ms.length;
    if (total > LIMITS.measures) throw new Error(`A plan can hold up to ${LIMITS.measures} measure lines.`);
    const c = (p.cost ?? {}) as Record<string, unknown>;
    return {
      key: str(p.key, 40) || `k${i}`,
      id: str(p.id, 80),
      from: p.from ? str(p.from, 80) : null,
      name: str(p.name, 160) || 'Unnamed program',
      sector: str(p.sector, 60),
      segment: str(p.segment, 60),
      ref: nn(p.ref),
      adj: Math.min(3, Math.max(0, nn(p.adj) ?? 1)),
      cost: Object.fromEntries(COSTS.map(([k]) => [k, nn(c[k])])) as Record<CostKey, number | null>,
      ms: ms.map((rm) => {
        const m = (rm ?? {}) as Record<string, unknown>;
        const src = m.src === 'csv' || m.src === 'etrm' ? m.src : 'manual';
        return {
          mid: str(m.mid, 80),
          desc: str(m.desc, 200),
          cz: str(m.cz, 12),
          bt: str(m.bt, 40),
          unit: str(m.unit, 40),
          qty: nn(m.qty),
          src,
          ...(Object.fromEntries(UNIT_FIELDS.map(([k]) => [k, nn(m[k])])) as Record<UnitKey, number | null>),
        } as Measure;
      }),
    };
  });
  return { v: 1, pa, cycle: BP_CYCLE, seq: Math.max(0, Math.floor(nn(d.seq) ?? programs.length)), programs };
}

// ------------------------------------------------------------------ CSV batch upload

export const CSV_COLUMNS = [
  'Program',
  'Measure ID',
  'Description',
  'Climate zone',
  'Building type',
  'Unit',
  'Quantity per year',
  'Incentive per unit',
  'Measure cost per unit',
  'Unit kWh',
  'Unit kW',
  'Unit therms',
  'NTG',
  'EUL',
  'TSB per unit',
  'Benefits per unit',
];

/** RFC 4180 CSV: quoted fields, doubled quotes, CRLF or LF. First row is the header. */
export function parseCSV(text: string): { cols: string[]; rows: Record<string, string>[] } {
  const out: string[][] = [];
  let row: string[] = [];
  let f = '';
  let q = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"' && s[i + 1] === '"') {
        f += '"';
        i++;
      } else if (ch === '"') q = false;
      else f += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') {
      row.push(f);
      f = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(f);
      out.push(row);
      row = [];
      f = '';
    } else f += ch;
  }
  if (f !== '' || row.length) {
    row.push(f);
    out.push(row);
  }
  const lines = out.filter((r) => r.some((c) => c.trim() !== ''));
  const cols = (lines.shift() ?? []).map((c) => c.trim());
  return { cols, rows: lines.map((r) => Object.fromEntries(cols.map((c, j) => [c, (r[j] ?? '').trim()]))) };
}

export function toCSV(cols: string[], rows: Record<string, unknown>[]): string {
  const cell = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.map(cell).join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\r\n') + '\r\n';
}

/** 'cz3', '3', 'CZ 03' -> 'CZ03'; anything else is kept as typed. */
export function normCZ(v: string): string {
  const m = /^\s*(?:cz)?\s*0?(\d{1,2})\s*$/i.exec(v);
  if (m && +m[1] >= 1 && +m[1] <= 16) return `CZ${m[1].padStart(2, '0')}`;
  return v.trim();
}

/** Building type code from a code or a name ('single family' -> 'SFm'). */
export function normBT(v: string): string {
  const s = v.trim();
  if (!s) return '';
  const hit = BUILDING_TYPES.find(([c, n]) => c.toLowerCase() === s.toLowerCase() || n.toLowerCase() === s.toLowerCase());
  return hit ? hit[0] : s;
}

export type ImportResult = { doc: PlanDoc; added: number; newPrograms: number; fitted: number; skipped: number; message: string };

/**
 * Add CSV rows to a plan. Columns are matched loosely by name. Measure ID and
 * quantity are required; a new program name creates a new _BP program; every
 * other value stays blank when the column is missing or empty.
 */
export function importCSV(doc: PlanDoc, text: string, defaultProgramKey?: string): ImportResult {
  const { cols, rows } = parseCSV(text);
  const k = (c: string) => c.toLowerCase().replace(/[^a-z]/g, '');
  const col = (...names: string[]) => cols.find((c) => names.some((n) => k(c) === n)) ?? cols.find((c) => names.some((n) => k(c).includes(n)));
  const C = {
    prog: col('program', 'programname'),
    mid: col('measureid', 'measure'),
    desc: col('description', 'measuredescription'),
    cz: col('climatezone', 'cz'),
    bt: col('buildingtype', 'building'),
    unit: col('unit', 'normalizingunit', 'normunit'),
    qty: col('quantityperyear', 'quantity', 'unitsperyear', 'units'),
    inc: col('incentiveperunit', 'incentive'),
    cost: col('measurecostperunit', 'measurecost', 'cost'),
    kwh: col('unitkwh', 'kwh'),
    kw: col('unitkw', 'kw'),
    therm: col('unittherms', 'therms', 'therm'),
    ntg: col('ntg', 'ntgr'),
    eul: col('eul', 'eulyears'),
    tsb: col('tsbperunit', 'tsb'),
    ben: col('benefitsperunit', 'benefits'),
  };
  // 'unit' must not swallow 'Unit kWh' and friends
  if (C.unit && /kwh|kw|therm/i.test(C.unit)) C.unit = cols.find((c) => k(c) === 'unit' || k(c) === 'normalizingunit');
  if (!C.mid || !C.qty) {
    return { doc, added: 0, newPrograms: 0, fitted: 0, skipped: rows.length, message: 'The file needs at least Measure ID and Quantity per year columns.' };
  }
  let next = { ...doc, programs: doc.programs.map((p) => ({ ...p, ms: [...p.ms] })) };
  let added = 0,
    newPrograms = 0,
    fitted = 0,
    skipped = 0;
  for (const r of rows) {
    const mid = (r[C.mid] ?? '').trim();
    const qty = nn(r[C.qty]);
    if (!mid || qty === null) {
      skipped++;
      continue;
    }
    const name = (C.prog ? r[C.prog] : '')?.trim();
    let p = name
      ? next.programs.find((x) => x.name.toLowerCase() === name.toLowerCase() || x.id.toLowerCase() === name.toLowerCase())
      : next.programs.find((x) => x.key === defaultProgramKey) ?? next.programs[0];
    if (!p) {
      const made = newProgram(next, name ? { name, segment: /equity/i.test(name) ? 'Equity' : 'Resource Acquisition' } : {});
      next = made.doc;
      p = next.programs[next.programs.length - 1];
      newPrograms++;
    }
    const czRaw = C.cz ? r[C.cz] ?? '' : '';
    const cz = normCZ(czRaw);
    if (czRaw && cz !== czRaw.trim()) fitted++;
    const btRaw = C.bt ? r[C.bt] ?? '' : '';
    const bt = normBT(btRaw);
    if (btRaw && bt !== btRaw.trim()) fitted++;
    let ntg = C.ntg ? nn(r[C.ntg]) : null;
    if (ntg !== null && ntg > 1 && ntg <= 100) {
      ntg /= 100;
      fitted++;
    }
    const m = emptyMeasure({
      mid,
      desc: C.desc ? r[C.desc] ?? '' : '',
      cz,
      bt,
      unit: C.unit ? r[C.unit] ?? '' : '',
      qty,
      src: 'csv',
      inc: C.inc ? nn(r[C.inc]) : null,
      cost: C.cost ? nn(r[C.cost]) : null,
      kwh: C.kwh ? nn(r[C.kwh]) : null,
      kw: C.kw ? nn(r[C.kw]) : null,
      therm: C.therm ? nn(r[C.therm]) : null,
      ntg,
      eul: C.eul ? nn(r[C.eul]) : null,
      tsb: C.tsb ? nn(r[C.tsb]) : null,
      ben: C.ben ? nn(r[C.ben]) : null,
    });
    p.ms.push(m);
    added++;
  }
  const parts = [`Added ${added} measure line${added === 1 ? '' : 's'}`];
  if (newPrograms) parts.push(`including ${newPrograms} new program${newPrograms === 1 ? '' : 's'}`);
  let message = parts.join(', ') + '.';
  if (fitted) message += ` ${fitted} value${fitted === 1 ? '' : 's'} normalized (climate zone, building type or NTG as a percent).`;
  if (skipped) message += ` ${skipped} row${skipped === 1 ? '' : 's'} skipped (no measure ID or quantity).`;
  return { doc: next, added, newPrograms, fitted, skipped, message };
}
