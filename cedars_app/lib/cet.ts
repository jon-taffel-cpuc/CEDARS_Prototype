/**
 * CET sandbox: field reference, CSV reading, and the review step's lookup and
 * corrections (every cell gets a source and a reason). Pure and client-safe:
 * the Try measures page runs it in the browser on the zTRM rows the lookup
 * route returns; tests cover it (__tests__/lib/cet.test.ts).
 *
 * zTRM is a PLACEHOLDER for the eTRM measure lookup: medians of the filed
 * 2024-2026 claims of each measure (sql/06_cet.sql CEDARS_PROTO_CET_ZTRM).
 */

export const ZTRM = 'zTRM';
export const ZTRM_LONG = 'zTRM (placeholder for eTRM: medians of 2024–2026 filed claims)';

// ---------------------------------------------------------------- sources
export type Src = 'u' | 'z' | 'd' | 'c' | 'a' | 'r' | 'x' | 't';
export const SRC: Record<Src, { label: string; cls: string }> = {
  r: { label: 'On record', cls: 's-r' },
  u: { label: 'You supplied', cls: 's-u' },
  z: { label: `${ZTRM} lookup`, cls: 's-z' },
  d: { label: 'Derived', cls: 's-d' },
  c: { label: 'Auto-corrected', cls: 's-c' },
  a: { label: 'Needs attention', cls: 's-a' },
  x: { label: 'Estimated', cls: 's-x' },
  t: { label: 'Template claim', cls: 's-d' },
};
export const SRC_ORDER: Src[] = ['r', 'u', 'z', 'd', 'c', 'a'];

// ---------------------------------------------------------------- fields
export const SECTORS = ['Residential', 'Commercial', 'Industrial', 'Agricultural', 'Public'] as const;
export const MIN_FIELDS: [string, string][] = [
  ['PrgID', 'Program ID'],
  ['Date', 'Date'],
  ['MeasureID', 'Measure ID'],
  ['Sector', 'Sector'],
  ['E3ClimateZone', 'Climate zone'],
  ['NumUnits', 'Number of units'],
  ['NormUnit', 'Normalizing unit'],
];

/** zTRM-filled numeric fields: CSV name -> zTRM key and its ReCET Measure column. */
export const LIB_NUM = [
  ['UnitkW1stBaseline', 'kw'],
  ['UnitkWh1stBaseline', 'kwh'],
  ['UnitTherm1stBaseline', 'therm'],
  ['UnitMeaCost1stBaseline', 'cost'],
  ['UnitEndUserRebate', 'rebate'],
  ['UnitRefrigBens', 'refrig'],
  ['NTGRkW', 'ntgKw'],
  ['NTGRkWh', 'ntgKwh'],
  ['NTGRTherm', 'ntgTherm'],
  ['NTGRCost', 'ntgCost'],
  ['EUL_Yrs', 'eul'],
  ['InstallationRatekWh', 'ir'],
  ['RealizationRatekWh', 'rr'],
] as const;
/** zTRM-filled text fields: CSV name -> zTRM key (ReCET column in brackets in the reference). */
export const LIB_TXT = [
  ['MeasDescription', 'desc'],
  ['E3MeaElecEndUseShape', 'shape'],
  ['E3GasSavProfile', 'gasProfile'],
  ['MeasAppType', 'appType'],
  ['FuelID', 'fuelId'],
] as const;
/** Optional incentive fields: 0 unless the file gives them. */
export const OPT_NUM = ['UnitIncentiveToOthers', 'UnitDirectInstallLab', 'UnitDirectInstallMat'] as const;

export type FieldRef = { field: string; rule: string; meaning: string; source: string };
const REQ = '**Required**';
export const FIELD_REF: FieldRef[] = [
  { field: 'ClaimID', rule: 'Unique per row', meaning: 'Your ID for this claim line; links the Claim and Measure tables (ReCET CEInputID)', source: 'Derived' },
  { field: 'PA', rule: 'Must be a CEDARS PA code', meaning: 'Who is filing', source: 'Derived from the program' },
  { field: 'PrgID', rule: 'Must exist in ProgramCost', meaning: 'Which program the measure belongs to', source: REQ },
  { field: 'ClaimYearQuarter', rule: 'Format YYYYQn, e.g. 2026Q4', meaning: 'When the measure was installed and paid', source: 'Derived from Date' },
  { field: 'MeasureID', rule: 'Persistent measure identifier', meaning: 'Which measure (deemed package or custom)', source: REQ },
  { field: 'MeasDescription', rule: 'Free text', meaning: 'Plain description of the measure', source: `${ZTRM} lookup` },
  { field: 'Sector', rule: 'Residential, Commercial, Industrial, Agricultural or Public', meaning: 'Customer sector served', source: REQ },
  { field: 'MeasAppType', rule: 'e.g. NR, RET, AOE, AR, BRO-Op', meaning: 'New, retrofit, add-on, accelerated replacement or behavioral', source: `${ZTRM} lookup` },
  { field: 'E3ClimateZone', rule: 'CZ01 to CZ16 (3A, 3B for PG&E)', meaning: 'Climate zone, used to pick the load shape zone and avoided costs', source: REQ },
  { field: 'E3TargetSector', rule: 'Res, Non_Res, …', meaning: 'Sector used for the load-shape match', source: 'Template claim' },
  { field: 'E3MeaElecEndUseShape', rule: 'Must match a ReCET impact profile', meaning: 'When during the year electricity is saved', source: `${ZTRM} lookup` },
  { field: 'E3GasSavProfile', rule: 'Annual, Winter Only, Summer Only, …', meaning: 'When during the year gas is saved', source: `${ZTRM} lookup` },
  { field: 'NumUnits', rule: 'Greater than 0', meaning: 'How many units were installed', source: REQ },
  { field: 'NormUnit', rule: 'e.g. Each, Cap-Tons, Household', meaning: 'What one unit means', source: `${REQ} (checked against ${ZTRM})` },
  { field: 'UnitkW1stBaseline', rule: 'Any number', meaning: 'Peak demand saved per unit', source: `${ZTRM} lookup` },
  { field: 'UnitkWh1stBaseline', rule: 'Any number (negative = added load)', meaning: 'Annual electricity saved per unit', source: `${ZTRM} lookup` },
  { field: 'UnitTherm1stBaseline', rule: 'Any number', meaning: 'Annual gas saved per unit', source: `${ZTRM} lookup` },
  { field: 'UnitMeaCost1stBaseline', rule: '0 or more', meaning: 'Gross incremental or installed cost per unit', source: `${ZTRM} lookup` },
  { field: 'UnitEndUserRebate', rule: '0 or more', meaning: 'Incentive paid to the customer per unit', source: `${ZTRM} lookup` },
  { field: 'NTGRkW', rule: '0 to 1', meaning: 'Share of demand savings caused by the program', source: `${ZTRM} lookup` },
  { field: 'NTGRkWh', rule: '0 to 1', meaning: 'Share of electric savings caused by the program', source: `${ZTRM} lookup` },
  { field: 'NTGRTherm', rule: '0 to 1', meaning: 'Share of gas savings caused by the program', source: `${ZTRM} lookup` },
  { field: 'NTGRCost', rule: '0 to 1', meaning: 'Share of measure cost attributed to the program', source: `${ZTRM} lookup` },
  { field: 'EUL_Yrs', rule: '1 to 40', meaning: 'How many years savings last', source: `${ZTRM} lookup` },
  { field: 'RealizationRatekWh', rule: '0 to 2', meaning: 'Ex post adjustment to claimed savings', source: `${ZTRM} lookup` },
  { field: 'InstallationRatekWh', rule: '0 to 1', meaning: 'Share of units actually installed and operating', source: `${ZTRM} lookup` },
  { field: 'IOU_AC_Territory', rule: 'PGE, SCE, SCG or SDGE', meaning: 'Whose avoided costs apply', source: 'Derived from the program' },
];

// ---------------------------------------------------------------- program costs
export const COST_FIELDS = [
  'AdminCostsOverheadAndGA',
  'AdminCostsOther',
  'MarketingOutreach',
  'DIActivity',
  'DIInstallation',
  'DIHardwareAndMaterials',
  'DIRebateAndInspection',
  'EMV',
  'UserInputIncentive',
  'OnBillFinancing',
  'CostsRecoveredFromOtherSources',
] as const;
export type CostField = (typeof COST_FIELDS)[number];
export type CostLine = { field: CostField; amount: number; source: Src; why: string };
/** Cost groups of the "Where the costs go" view. */
export const COST_GROUP: Record<CostField, string> = {
  AdminCostsOverheadAndGA: 'Admin',
  AdminCostsOther: 'Admin',
  MarketingOutreach: 'Marketing & outreach',
  DIActivity: 'Direct implementation',
  DIInstallation: 'Direct implementation',
  DIHardwareAndMaterials: 'Direct implementation',
  DIRebateAndInspection: 'Direct implementation',
  EMV: 'EM&V',
  UserInputIncentive: 'Admin',
  OnBillFinancing: 'Admin',
  CostsRecoveredFromOtherSources: 'Admin',
};
export const SEGMENT_OPTIONS = ['Resource Acquisition', 'Market Support', 'Equity'] as const;

// ---------------------------------------------------------------- avoided-cost components
/** ReCET component columns (ElecValue_<c> / GasValue_<c>) -> the prototype's benefit groups. */
export const COMPONENT_GROUP: Record<string, string> = {
  energy: 'Energy & losses',
  losses: 'Energy & losses',
  avoided_as_procurement: 'Energy & losses',
  generation_capacity: 'Generation capacity',
  transmission: 'T&D capacity',
  distribution: 'T&D capacity',
  ghg_cap_and_invest: 'Electric GHG',
  ghg_cap_and_trade: 'Electric GHG',
  ghg_adder: 'Electric GHG',
  ghg_portfolio_rebalancing: 'Electric GHG',
  methane_leakage: 'Electric GHG',
  air_quality_adder: 'Electric GHG',
  market: 'Gas commodity',
  td: 'Gas T&D',
  co2: 'Gas GHG',
  nox: 'Gas GHG',
  upstream_methane: 'Gas GHG',
  behind_meter_methane: 'Gas GHG',
  air_quality: 'Gas GHG',
};
export const BENEFIT_GROUPS = [
  'Energy & losses',
  'Generation capacity',
  'T&D capacity',
  'Electric GHG',
  'Gas commodity',
  'Gas T&D',
  'Gas GHG',
  'Other',
] as const;
export const COMPONENT_LABEL: Record<string, string> = {
  energy: 'Energy',
  losses: 'Losses',
  avoided_as_procurement: 'Ancillary services',
  generation_capacity: 'Generation capacity',
  transmission: 'Transmission',
  distribution: 'Distribution',
  ghg_cap_and_invest: 'Cap-and-Invest',
  ghg_cap_and_trade: 'Cap-and-Trade',
  ghg_adder: 'GHG adder',
  ghg_portfolio_rebalancing: 'GHG rebalancing',
  methane_leakage: 'Methane leakage',
  air_quality_adder: 'Air quality adder',
  market: 'Gas commodity',
  td: 'Gas T&D',
  co2: 'Gas CO₂',
  nox: 'Gas NOx',
  upstream_methane: 'Gas upstream methane',
  behind_meter_methane: 'Gas behind-meter methane',
};

// ---------------------------------------------------------------- CSV
/** RFC 4180-ish CSV: quoted fields, doubled quotes, CRLF. Blank lines are dropped. */
export function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) out.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) out.push(row);
  return out;
}

export const toCsv = (rows: (string | number | null | undefined)[][]) =>
  rows.map((r) => r.map((v) => (v === null || v === undefined ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v))).join(',')).join('\n');

const key = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '');
const ALIAS: Record<string, string> = {
  prgid: 'PrgID', programid: 'PrgID', program: 'PrgID',
  date: 'Date', installdate: 'Date', claimdate: 'Date', claimyearquarter: 'Date', quarter: 'Date',
  measureid: 'MeasureID', measure: 'MeasureID',
  sector: 'Sector', measuresector: 'Sector',
  climatezone: 'E3ClimateZone', cz: 'E3ClimateZone', e3climatezone: 'E3ClimateZone',
  numunits: 'NumUnits', numberofunits: 'NumUnits', units: 'NumUnits', quantity: 'NumUnits',
  normunit: 'NormUnit', normalizingunit: 'NormUnit', unit: 'NormUnit',
  buildingtype: 'BldgType', bldgtype: 'BldgType', building: 'BldgType',
  claimid: 'ClaimID', ceinputid: 'ClaimID',
};
for (const [f] of [...LIB_NUM, ...LIB_TXT]) ALIAS[key(f)] = f;
for (const f of OPT_NUM) ALIAS[key(f)] = f;

export type ReadClaims = { cols: string[]; rows: Record<string, string>[]; renames: [string, string][]; unknown: string[] };

/** CSV text -> rows keyed by canonical field names, with the headers recognized. */
export function readClaims(text: string): ReadClaims {
  const grid = parseCsv(text.replace(/^\uFEFF/, ''));
  if (!grid.length) return { cols: [], rows: [], renames: [], unknown: [] };
  const head = grid[0].map((h) => h.trim());
  const cols = head.map((h) => ALIAS[key(h)] ?? '');
  const renames: [string, string][] = [];
  const unknown: string[] = [];
  head.forEach((h, i) => {
    if (!cols[i]) unknown.push(h);
    else if (cols[i] !== h) renames.push([h, cols[i]]);
  });
  const rows = grid.slice(1).map((r) => {
    const o: Record<string, string> = {};
    cols.forEach((c, i) => {
      if (c && !(c in o)) o[c] = (r[i] ?? '').trim();
    });
    return o;
  });
  return { cols: [...new Set(cols.filter(Boolean))], rows, renames, unknown };
}

// ---------------------------------------------------------------- value readers
/** A date or quarter -> YYYYQn, with whether it had to be converted from a US date. */
export function quarterOf(v: string): { q: string | null; us: boolean } {
  const s = v.trim();
  let m = s.match(/^(\d{4})\s*-?\s*Q([1-4])$/i);
  if (m) return { q: `${m[1]}Q${m[2]}`, us: false };
  m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m && +m[2] >= 1 && +m[2] <= 12) return { q: `${m[1]}Q${Math.ceil(+m[2] / 3)}`, us: false };
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m && +m[1] >= 1 && +m[1] <= 12) return { q: `${m[3]}Q${Math.ceil(+m[1] / 3)}`, us: true };
  return { q: null, us: false };
}

/** A climate zone as CEDARS files it ('2', '3A', '12'), or null. */
export function zoneOf(v: string): string | null {
  const m = v.trim().toUpperCase().match(/^(?:CZ|ZONE|CLIMATE ZONE)?[\s-]*0*(\d{1,2})([AB])?$/);
  if (!m) return null;
  const n = +m[1];
  if (n < 1 || n > 16) return null;
  if (m[2] && n !== 3) return null;
  return `${n}${m[2] ?? ''}`;
}
/** Display form: CZ02, CZ3A, CZ12. */
export const zoneLabel = (z: string | null | undefined) =>
  !z ? '—' : /^\d+$/.test(z) ? `CZ${z.padStart(2, '0')}` : /^\d+[AB]$/.test(z) ? `CZ${z}` : z;

const SECAL: Record<string, string> = {
  res: 'Residential', resi: 'Residential', residential: 'Residential', residence: 'Residential',
  com: 'Commercial', comm: 'Commercial', commercial: 'Commercial', nonres: 'Commercial',
  ind: 'Industrial', industrial: 'Industrial',
  ag: 'Agricultural', agr: 'Agricultural', agri: 'Agricultural', agricultural: 'Agricultural', agriculture: 'Agricultural',
  pub: 'Public', public: 'Public', government: 'Public', gov: 'Public',
};
export const sectorOf = (v: string) => SECAL[key(v)] ?? null;

/** A number from a cell: thousands separators allowed (reported), blanks are null. */
export function numOf(v: string | undefined): { n: number | null; sep: boolean; bad: boolean } {
  const s = (v ?? '').trim();
  if (!s) return { n: null, sep: false, bad: false };
  const sep = /\d,\d{3}/.test(s);
  const n = Number(s.replace(/[,$\s]/g, ''));
  return Number.isFinite(n) ? { n, sep, bad: false } : { n: null, sep: false, bad: true };
}

/** Measure IDs match case-insensitively, then with the number zero-padded (SWHC45 -> SWHC045). */
export function measureCandidates(raw: string): string[] {
  const u = raw.trim().toUpperCase();
  const c = new Set([u]);
  const m = u.replace(/[^A-Z0-9]/g, '').match(/^([A-Z]+)(\d+)([A-Z]*)$/);
  if (m) c.add(`${m[1]}${m[2].padStart(3, '0')}${m[3]}`);
  return [...c].filter(Boolean);
}

export const sameUnit = (a: string, b: string) => key(a).replace(/s+$/, '') === key(b).replace(/s+$/, '');

// ---------------------------------------------------------------- zTRM rows
export type LibValues = {
  desc: string | null;
  unit: string | null;
  sector: string | null;
  bldg: string | null;
  shape: string | null;
  gasProfile: string | null;
  appType: string | null;
  fuelId: string | null;
  kw: number | null;
  kwh: number | null;
  therm: number | null;
  cost: number | null;
  rebate: number | null;
  refrig: number | null;
  ntgKw: number | null;
  ntgKwh: number | null;
  ntgTherm: number | null;
  ntgCost: number | null;
  eul: number | null;
  ir: number | null;
  rr: number | null;
  n: number;
  template: string | null;
};
export type LibEntry = LibValues & { id: string; fuelSub: boolean; zones: string[]; pas: string[]; byZone: Record<string, LibValues> };
export type Lookup = { entries: Record<string, LibEntry>; match: Record<string, string> };

// ---------------------------------------------------------------- program context
export type ProgramCtx = {
  mode: 'existing' | 'new' | 'shell';
  prgId: string;
  name: string;
  pa: string;
  territory: string;
  /** Zones the territory's avoided costs cover (filed forms). */
  zones: string[];
  /** Program IDs the existing mode accepts as written. */
  known: string[];
  defaultQuarter: string;
};

// ---------------------------------------------------------------- the review
export type Cell = { s: Src; why: string };
export type Value = string | number | null;
export type ReviewRow = { i: number; v: Record<string, Value>; src: Record<string, Cell>; attention: boolean; excluded?: boolean };
export type Note = { key: string; kind: 'a' | 'w' | 'c' | 'd' | 'z'; text: string; rows: number[]; action?: string };
export type Toggles = {
  /** auto-corrections the user undid, by action key */
  undo: Record<string, boolean>;
  /** rows where the file's value differs from zTRM and the user chose the zTRM value, by note key */
  useLib: Record<string, boolean>;
  /** cell edits from the grid, by row index and field */
  edit: Record<number, Record<string, Value>>;
};
export const NO_TOGGLES: Toggles = { undo: {}, useLib: {}, edit: {} };

const FAR = 0.25;
const fmtN = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 1 ? v.toFixed(2) : v.toPrecision(3));

/** Look up, fill and correct every row; one cell source each, and the notes that explain them. */
export function review(raw: Record<string, string>[], lib: Lookup, ctx: ProgramCtx, t: Toggles = NO_TOGGLES): { rows: ReviewRow[]; notes: Note[] } {
  const notes = new Map<string, Note>();
  const note = (k: string, kind: Note['kind'], text: string, row: number, action?: string) => {
    const n = notes.get(k) ?? { key: k, kind, text, rows: [], action };
    if (!n.rows.includes(row + 1)) n.rows.push(row + 1);
    notes.set(k, n);
  };
  const ids = new Set<string>();
  const rows = raw.map((r0, i) => {
    const r: Record<string, string> = { ...r0 };
    const ed = t.edit[i] ?? {};
    for (const k of ['MeasureID', 'Sector', 'E3ClimateZone', 'Date', 'PrgID', 'NumUnits', 'NormUnit', 'BldgType'])
      if (ed[k] !== undefined && ed[k] !== null) r[k] = String(ed[k]);
    const v: Record<string, Value> = {};
    const src: Record<string, Cell> = {};
    const set = (f: string, val: Value, s: Src, why: string) => {
      v[f] = val;
      src[f] = { s, why };
    };
    const edited = (f: string) => ed[f] !== undefined;
    const by = (f: string, s: Src) => (edited(f) ? 'u' : s);

    // program
    const p = (r.PrgID ?? '').trim();
    if (ctx.mode !== 'existing') {
      set('PrgID', ctx.prgId, 'd', p && p !== ctx.prgId ? `Replaced “${p}” with the ${ctx.mode === 'shell' ? 'shell' : 'hypothetical'} program` : 'The program chosen in step 1');
      if (p && p !== ctx.prgId) note('prg-replace', 'd', `Program IDs replaced with ${ctx.prgId}`, i);
    } else if (!p) {
      set('PrgID', ctx.prgId, 'd', 'Blank, so the parent program was used');
      note('prg-blank', 'd', `Blank program IDs filled with ${ctx.prgId}`, i);
    } else if (p === ctx.prgId || ctx.known.includes(p)) set('PrgID', p, by('PrgID', 'u'), 'From your file');
    else if (p.toUpperCase() === ctx.prgId.toUpperCase()) {
      set('PrgID', ctx.prgId, 'c', `“${p}” written as ${ctx.prgId}`);
      note('prg-case', 'c', 'Program IDs written as filed', i);
    } else {
      set('PrgID', p, 'a', 'Not this program. Pick the parent program or remove the row.');
      note(`prg-bad:${p}`, 'a', `“${p}” is not ${ctx.prgId}`, i);
    }
    set('PA', ctx.pa, 'd', 'From the parent program');
    set('IOU_AC_Territory', ctx.territory, 'd', ctx.territory === ctx.pa ? `${ctx.pa} prices on its own avoided costs` : `${ctx.pa} uses ${ctx.territory} avoided costs`);

    // date
    const d = (r.Date ?? '').trim();
    if (!d) {
      set('ClaimYearQuarter', ctx.defaultQuarter, 'd', 'Blank, so the next claim quarter was used');
      note('q-blank', 'd', `Blank dates set to ${ctx.defaultQuarter}`, i);
    } else {
      const { q, us } = quarterOf(d);
      if (!q) {
        set('ClaimYearQuarter', d, 'a', 'Could not read this date. Use YYYY-MM-DD or YYYYQn.');
        note(`q-bad:${d}`, 'a', `Could not read the date “${d}”`, i);
      } else if (us) {
        const undone = t.undo.date;
        set('ClaimYearQuarter', q, undone ? 'd' : 'c', `Read “${d}” as a US date (month first)`);
        note('q-us', 'c', 'US-style dates (M/D/YYYY) read and converted to quarters', i, 'date');
      } else set('ClaimYearQuarter', q, d === q ? by('Date', 'u') : 'd', d === q ? 'From your file' : `Quarter of ${d}`);
    }

    // measure
    const mraw = (r.MeasureID ?? '').trim();
    const mid = lib.match[mraw.toUpperCase()] ?? lib.match[mraw];
    const fuzzy = mid && mid.toUpperCase() !== mraw.toUpperCase();
    let entry: LibEntry | undefined = mid ? lib.entries[mid] : undefined;
    if (!mraw) {
      set('MeasureID', '', 'a', 'Blank. Choose the measure.');
      note('m-blank', 'a', 'Measure ID is blank', i);
    } else if (!entry) {
      set('MeasureID', mraw, 'a', `Not found in ${ZTRM}. Choose the measure.`);
      note(`m-bad:${mraw}`, 'a', `“${mraw}” not found in ${ZTRM}`, i);
    } else if (fuzzy) {
      const act = `meas:${mraw}`;
      if (t.undo[act]) {
        set('MeasureID', mraw, 'a', `Not found in ${ZTRM}. Undo the match or choose the measure.`);
        entry = undefined;
      } else set('MeasureID', entry.id, 'c', `“${mraw}” matched to ${ZTRM} ${entry.id}`);
      note(`m-fuzzy:${mraw}`, 'c', `Measure “${mraw}” matched to ${entry?.id ?? mid} ${lib.entries[mid!]?.desc ?? ''}`.trim(), i, act);
    } else set('MeasureID', entry.id, by('MeasureID', 'u'), 'From your file, found in zTRM');

    // sector
    const sraw = (r.Sector ?? '').trim();
    const sec = sectorOf(sraw);
    if (!sraw) {
      if (entry?.sector) {
        set('Sector', entry.sector, 'z', `Blank, so the measure's usual sector in ${ZTRM}`);
        note('s-blank', 'd', 'Blank sectors filled with the measure’s usual sector', i);
      } else {
        set('Sector', '', 'a', 'Blank. Choose a sector.');
        note('s-none', 'a', 'Sector is blank', i);
      }
    } else if (!sec) {
      set('Sector', sraw, 'a', 'Use Residential, Commercial, Industrial, Agricultural or Public');
      note(`s-bad:${sraw}`, 'a', `Sector “${sraw}” is not a customer sector`, i);
    } else if (sec !== sraw) {
      if (t.undo.sec) set('Sector', sraw, 'a', 'Use Residential, Commercial, Industrial, Agricultural or Public');
      else set('Sector', sec, 'c', `“${sraw}” → ${sec}`);
      note('s-fix', 'c', `Sector spellings standardized (e.g. “${sraw}” → ${sec})`, i, 'sec');
    } else set('Sector', sec, by('Sector', 'u'), 'From your file');

    // climate zone
    const zraw = (r.E3ClimateZone ?? '').trim();
    const z = zoneOf(zraw);
    if (!z) {
      set('E3ClimateZone', zraw, 'a', zraw ? 'Could not read this zone. Use CZ01 to CZ16.' : 'Blank. Choose a climate zone.');
      note(`z-bad:${zraw}`, 'a', zraw ? `Climate zone “${zraw}” not recognized` : 'Climate zone is blank', i);
    } else if (ctx.zones.length && !ctx.zones.includes(z)) {
      set('E3ClimateZone', z, 'a', `${zoneLabel(z)} is outside ${ctx.territory} territory`);
      note(`z-out:${z}`, 'a', `${zoneLabel(z)} is outside ${ctx.territory} territory`, i);
    } else if (zraw.toUpperCase() !== zoneLabel(z) && zraw !== z) {
      if (t.undo.cz) set('E3ClimateZone', zraw, 'a', 'Write zones as CZ01 to CZ16');
      else set('E3ClimateZone', z, 'c', `“${zraw}” written as ${zoneLabel(z)}`);
      note('z-fix', 'c', `Climate zones written in standard form (e.g. “${zraw}” → ${zoneLabel(z)})`, i, 'cz');
    } else set('E3ClimateZone', z, by('E3ClimateZone', 'u'), 'From your file');

    // units
    const u = numOf(r.NumUnits);
    if (u.n === null || u.n <= 0) {
      set('NumUnits', r.NumUnits ?? '', 'a', 'Must be a number greater than 0');
      note('u-bad', 'a', 'Unit counts that are blank, zero or not numbers', i);
    } else if (u.sep) {
      set('NumUnits', u.n, 'c', `Thousands separator removed from “${r.NumUnits}”`);
      note('u-sep', 'c', 'Thousands separators removed from unit counts', i);
    } else set('NumUnits', u.n, by('NumUnits', 'u'), 'From your file');

    // the measure's values: per zone when zTRM has the zone, else the measure's
    const lv: LibValues | undefined = entry ? (z && entry.byZone[z]) || entry : undefined;
    const where = entry ? `${ZTRM}, ${entry.id}${z && entry.byZone[z] ? ` in ${zoneLabel(z)}` : ''} (median of ${(lv?.n ?? 0).toLocaleString()} filed claims)` : '';

    const nu = (r.NormUnit ?? '').trim();
    if (!nu) {
      if (lv?.unit) set('NormUnit', lv.unit, 'z', `Blank, so ${where}`);
      else set('NormUnit', '', 'a', 'Blank. Give the normalizing unit.');
    } else if (!lv?.unit || nu === lv.unit) set('NormUnit', nu, by('NormUnit', 'u'), 'From your file');
    else if (sameUnit(nu, lv.unit)) {
      set('NormUnit', lv.unit, 'c', `“${nu}” written as ${ZTRM}'s “${lv.unit}”`);
      note('nu-fix', 'c', `Normalizing units standardized to ${ZTRM} spelling`, i);
    } else {
      set('NormUnit', nu, 'a', `${ZTRM} ${entry!.id} is per “${lv.unit}”, not “${nu}”. Convert the unit count or confirm.`);
      note(`nu-bad:${entry!.id}:${nu}`, 'a', `${entry!.id} is per “${lv.unit}” in ${ZTRM}, not “${nu}”`, i);
    }

    const b = (r.BldgType ?? '').trim();
    if (b) set('BldgType', b, by('BldgType', 'u'), 'From your file');
    else set('BldgType', lv?.bldg ?? null, lv?.bldg ? 'd' : 'a', lv?.bldg ? `Usual building type for this measure in ${ZTRM}` : 'Blank, and the measure has no usual building type');

    // zTRM-filled fields
    for (const [f, k] of LIB_NUM) {
      const mine = numOf(r[f]);
      const theirs = lv ? (lv[k] as number | null) : null;
      if (edited(f)) {
        set(f, ed[f] as number, 'u', 'Edited by you in review');
        continue;
      }
      if (mine.n === null) {
        if (theirs === null || theirs === undefined) set(f, null, 'd', entry ? `${ZTRM} has no value; ReCET uses the template claim's` : 'No measure');
        else set(f, theirs, 'z', where);
        if (entry && theirs !== null) note(`z-fill:${entry.id}`, 'z', `${ZTRM} filled the measure values for ${entry.id} ${entry.desc ?? ''}`.trim(), i);
        continue;
      }
      if (theirs !== null && theirs !== undefined && Math.abs(theirs) > 1e-9 && Math.abs(mine.n - theirs) / Math.abs(theirs) > FAR) {
        const nk = `far:${f}:${entry!.id}`;
        const pct = Math.round((Math.abs(mine.n - theirs) / Math.abs(theirs)) * 100);
        if (t.useLib[nk]) set(f, theirs, 'z', `${ZTRM} value used instead of your ${fmtN(mine.n)}`);
        else set(f, mine.n, 'u', `Yours (${fmtN(mine.n)}) differs from ${ZTRM} (${fmtN(theirs)}) by ${pct}%`);
        note(nk, 'w', `${f} for ${entry!.id} differs from ${ZTRM} (${fmtN(theirs)}) by more than ${FAR * 100}%`, i);
      } else set(f, mine.n, 'u', lv ? `From your file, consistent with ${ZTRM}` : 'From your file');
    }
    for (const [f, k] of LIB_TXT) {
      const mine = (ed[f] !== undefined && ed[f] !== null ? String(ed[f]) : r[f] ?? '').trim();
      const theirs = lv ? (lv[k] as string | null) : null;
      if (mine) set(f, mine, 'u', edited(f) ? 'Edited by you in review' : 'From your file');
      else set(f, theirs, theirs ? 'z' : 'd', theirs ? where : `${ZTRM} has none; ReCET uses the template claim's`);
    }
    for (const f of OPT_NUM) {
      const mine = numOf(r[f]);
      set(f, mine.n ?? 0, mine.n === null ? 'd' : 'u', mine.n === null ? 'Not in your file, so 0' : 'From your file');
    }

    // claim id
    let cid = (r.ClaimID ?? '').trim();
    if (!cid || ids.has(cid)) cid = `SBX-${String(i + 1).padStart(4, '0')}-${ctx.pa}`;
    ids.add(cid);
    set('ClaimID', cid, r.ClaimID ? 'u' : 'd', r.ClaimID ? 'From your file' : 'Generated for this run');
    v.Template = lv?.template ?? entry?.template ?? null;
    v.FuelSub = entry?.fuelSub ? 'Yes' : 'No';
    const attention = Object.values(src).some((c) => c.s === 'a');
    return { i, v, src, attention };
  });
  const rank = { a: 0, w: 1, c: 2, d: 3, z: 4 } as const;
  return { rows, notes: [...notes.values()].sort((a, b) => rank[a.kind] - rank[b.kind] || a.text.localeCompare(b.text)) };
}

/** Counts of each source over the review grid's shown fields. */
export function sourceCounts(rows: ReviewRow[], fields: string[]): Record<Src, number> {
  const c: Record<Src, number> = { r: 0, u: 0, z: 0, d: 0, c: 0, a: 0, x: 0, t: 0 };
  for (const r of rows) for (const f of fields) if (r.src[f]) c[r.src[f].s]++;
  return c;
}

/** The review grid's columns: [field, header]. */
export const GRID: [string, string][] = [
  ['ClaimID', 'Claim'],
  ['PrgID', 'Program'],
  ['ClaimYearQuarter', 'Quarter'],
  ['MeasureID', 'Measure ID'],
  ['MeasDescription', 'Measure'],
  ['Sector', 'Sector'],
  ['BldgType', 'Building'],
  ['E3ClimateZone', 'CZ'],
  ['NumUnits', 'Units'],
  ['NormUnit', 'Unit'],
  ['UnitkWh1stBaseline', 'kWh/unit'],
  ['UnitTherm1stBaseline', 'therm/unit'],
  ['EUL_Yrs', 'EUL'],
  ['NTGRkWh', 'NTG'],
  ['E3MeaElecEndUseShape', 'Load shape'],
  ['UnitMeaCost1stBaseline', 'Cost/unit'],
  ['UnitEndUserRebate', 'Rebate/unit'],
  ['IOU_AC_Territory', 'Avoided costs'],
];

// ---------------------------------------------------------------- program cost estimates
export type Shares = Partial<Record<CostField, number>>;

/**
 * The ProgramCost lines for a run. On record: the program's filed lines. New program: typical PA x
 * segment shares of incentives, scaled to a total budget when one is given. Shell: zeros, or typical
 * overhead when asked. A line the user typed always wins.
 */
export function programCost(
  mode: ProgramCtx['mode'],
  p: { onRecord?: Partial<Record<CostField, number>>; year?: number; shares?: Shares; incentives: number; budget?: number | null; overhead?: boolean; typed?: Partial<Record<CostField, number | null>>; label?: string },
): CostLine[] {
  const typed = p.typed ?? {};
  const lines: CostLine[] = [];
  const est = (f: CostField) => (p.shares?.[f] ?? 0) * p.incentives;
  const estTotal = COST_FIELDS.reduce((a, f) => a + est(f), 0);
  const k = p.budget && p.budget > 0 && estTotal + p.incentives > 0 ? p.budget / (estTotal + p.incentives) : 1;
  for (const f of COST_FIELDS) {
    const t = typed[f];
    if (t !== undefined && t !== null && Number.isFinite(t)) {
      lines.push({ field: f, amount: t, source: 'u', why: 'Entered by you' });
      continue;
    }
    if (mode === 'existing') {
      const v = p.onRecord?.[f] ?? 0;
      lines.push({ field: f, amount: v, source: 'r', why: `On record: the program's PY${p.year ?? ''} claims' weighted ${f} summed` });
    } else if (mode === 'shell' && !p.overhead) {
      lines.push({ field: f, amount: 0, source: 'd', why: 'Shell program: no program costs, so results show measure economics only' });
    } else {
      const v = est(f) * k;
      const why =
        mode === 'shell'
          ? `Typical ${p.label ?? ''} share of incentives, added so measure results include overhead`
          : p.budget
            ? `Estimated: your ${Math.round(p.budget).toLocaleString()} total budget split by typical ${p.label ?? ''} shares`
            : `Estimated from typical ${p.label ?? ''} shares of incentives (${Math.round(p.incentives).toLocaleString()} from your claims)`;
      lines.push({ field: f, amount: v, source: 'x', why });
    }
  }
  return lines;
}

export const nextQuarter = (q: string) => {
  const m = q.match(/^(\d{4})Q([1-4])$/);
  if (!m) return q;
  const y = +m[1];
  const n = +m[2];
  return n === 4 ? `${y + 1}Q1` : `${y}Q${n + 1}`;
};
