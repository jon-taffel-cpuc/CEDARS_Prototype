/**
 * Server side of the CET sandbox and Under the hood. Server only.
 *
 * A sandbox run is a ReCET job, written exactly as EE Ops writes one
 * (eeops/recet/jobs.py): an EEOPS_BCA_JOB row, its frozen Measure and
 * ProgramCost rows in EEOPS_BCA_JOB_INPUT, then CALL EEOPS_BCA_RUN_JOB(job),
 * submitted detached so the run outlives the request. Results are read back
 * from EEOPS_BCA_RESULT / _HOURLY / _CHECK / _FINDING / _RECEIPT. Every SQL
 * string here is fixed; values are binds and identifiers come from whitelists.
 */

import {
  COMPONENT_GROUP,
  COST_FIELDS,
  LIB_NUM,
  LIB_TXT,
  OPT_NUM,
  type CostLine,
  type LibEntry,
  type LibValues,
  type Lookup,
  measureCandidates,
} from '@/lib/cet';
import { DB, n, nOrNull, rows } from '@/lib/cedars';
import { snowflake } from '@/lib/snowflake';

export const C = {
  ztrm: `${DB}.CEDARS_PROTO_CET_ZTRM`,
  programCost: `${DB}.CEDARS_PROTO_CET_PROGRAM_COST_V`,
  costShare: `${DB}.CEDARS_PROTO_CET_COST_SHARE_V`,
  combo: `${DB}.CEDARS_PROTO_CET_COMBO`,
  run: `${DB}.CEDARS_PROTO_CET_RUN`,
  example: `${DB}.CEDARS_PROTO_CET_EXAMPLE`,
  runParams: `${DB}.CEDARS_PROTO_CET_RUN_PARAMETERS`,
  claimInput: `${DB}.CEDARS_PROTO_CET_CLAIM_INPUT_V`,
  job: `${DB}.EEOPS_BCA_JOB`,
  jobV: `${DB}.EEOPS_BCA_JOB_V`,
  jobInput: `${DB}.EEOPS_BCA_JOB_INPUT`,
  result: `${DB}.EEOPS_BCA_RESULT`,
  hourly: `${DB}.EEOPS_BCA_HOURLY`,
  check: `${DB}.EEOPS_BCA_CHECK`,
  finding: `${DB}.EEOPS_BCA_FINDING`,
  receipt: `${DB}.EEOPS_BCA_RECEIPT`,
  engine: `${DB}.EEOPS_BCA_ENGINE`,
  trace: `${DB}.EEOPS_BCA_TRACE`,
  traceQtr: `${DB}.EEOPS_BCA_TRACE_QTR`,
  traceHourly: `${DB}.EEOPS_BCA_TRACE_HOURLY`,
  traceGas: `${DB}.EEOPS_BCA_TRACE_GAS`,
  traceBenefit: `${DB}.EEOPS_BCA_TRACE_BENEFIT`,
  catalog: `${DB}.EEOPS_RECET_IMPACT_PROFILES_CATALOG`,
  profile: `${DB}.EEOPS_RECET_PROFILE_SHAPE`,
  profileZone: `${DB}.EEOPS_RECET_PROFILE_ZONE`,
  acc2026: `${DB}.EEOPS_RECET_ACC_2026_ELECTRIC_HOURLY`,
  acc2024: `${DB}.EEOPS_RECET_ACC_2024_ELECTRIC_HOURLY`,
  gas2026: `${DB}.EEOPS_RECET_Q2026_ACC2026_GAS_E3AVOIDEDCOSTGASSEQ2028`,
  rawClaim: `${DB}.CEDARS_PROTO_RAW_CLAIM`,
  claim: `${DB}.CEDARS_PROTO_CLAIM`,
} as const;

export const JOB_RE = /^cedars-\d{8}-\d{4,}$/;
export const ACCS = ['2026', '2024'] as const;
export type Acc = (typeof ACCS)[number];
export const accTable = (a: Acc) => (a === '2026' ? C.acc2026 : C.acc2024);
export const IOUS = ['PGE', 'SCE', 'SCG', 'SDGE'];
/** CEDARS passes a non-IOU program's costs to CET as SCE's (ReCET docs/CALCULATIONS.md). */
export const costPa = (pa: string) => (IOUS.includes(pa) ? pa : 'SCE');
export const MAX_ROWS = 500;
export const MAX_PRIOR = 100_000;
const SANDBOX = 'SBX-';

// ---------------------------------------------------------------- zTRM lookup
type ZRow = Record<string, unknown>;
const s = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v));
function libValues(r: ZRow): LibValues {
  return {
    desc: s(r.MEAS_DESCRIPTION),
    unit: s(r.NORM_UNIT),
    sector: s(r.SECTOR),
    bldg: s(r.BLDG_TYPE),
    shape: s(r.ELEC_SHAPE),
    gasProfile: s(r.GAS_PROFILE),
    appType: s(r.MEAS_APP_TYPE),
    fuelId: s(r.FUEL_ID),
    kw: nOrNull(r.UNIT_KW),
    kwh: nOrNull(r.UNIT_KWH),
    therm: nOrNull(r.UNIT_THERM),
    cost: nOrNull(r.UNIT_COST),
    rebate: nOrNull(r.UNIT_REBATE),
    refrig: nOrNull(r.UNIT_REFRIG_BENS),
    ntgKw: nOrNull(r.NTGR_KW),
    ntgKwh: nOrNull(r.NTGR_KWH),
    ntgTherm: nOrNull(r.NTGR_THERM),
    ntgCost: nOrNull(r.NTGR_COST),
    eul: nOrNull(r.EUL_YRS),
    ir: nOrNull(r.INSTALL_RATE_KWH),
    rr: nOrNull(r.REALIZATION_RATE_KWH),
    n: n(r.N_CLAIMS),
    template: s(r.TEMPLATE_CLAIM_ID),
  };
}
const arr = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? (JSON.parse(v || '[]') as string[]) : []);

/** zTRM entries for the measure IDs (and descriptions) in a file: exact, case-insensitive, or zero-padded. */
export async function lookup(raw: string[]): Promise<Lookup> {
  const wanted = [...new Set(raw.map((x) => x.trim()).filter((x) => x && x.length <= 120))].slice(0, 300);
  const cands = new Map<string, string[]>();
  for (const w of wanted) cands.set(w, measureCandidates(w));
  const all = [...new Set([...cands.values()].flat())];
  if (!all.length) return { entries: {}, match: {} };
  const ph = all.map(() => '?').join(', ');
  const found = await rows(
    `SELECT z.* EXCLUDE (PAS, TERRITORIES, ZONES), ARRAY_TO_STRING(z.ZONES, '|') AS ZONE_LIST, ARRAY_TO_STRING(z.PAS, '|') AS PA_LIST
       FROM ${C.ztrm} z
      WHERE z.MEASURE_ID IN (SELECT MEASURE_ID FROM ${C.ztrm}
                              WHERE CLIMATE_ZONE = 'ALL' AND (UPPER(MEASURE_ID) IN (${ph}) OR UPPER(MEAS_DESCRIPTION) IN (${ph})))`,
    [...all, ...all],
  );
  const entries: Record<string, LibEntry> = {};
  for (const r of found.filter((x) => x.CLIMATE_ZONE === 'ALL')) {
    const id = String(r.MEASURE_ID);
    entries[id] = {
      ...libValues(r),
      id,
      fuelSub: String(r.FUEL_SUB) === 'true',
      zones: String(r.ZONE_LIST ?? '').split('|').filter(Boolean),
      pas: String(r.PA_LIST ?? '').split('|').filter(Boolean),
      byZone: {},
    };
  }
  for (const r of found.filter((x) => x.CLIMATE_ZONE !== 'ALL')) {
    const e = entries[String(r.MEASURE_ID)];
    if (e) e.byZone[String(r.CLIMATE_ZONE)] = libValues(r);
  }
  const upper = new Map(Object.keys(entries).map((id) => [id.toUpperCase(), id]));
  const desc = new Map(Object.values(entries).map((e) => [String(e.desc ?? '').toUpperCase(), e.id]));
  const match: Record<string, string> = {};
  for (const [w, cs] of cands) {
    const hit = cs.map((c) => upper.get(c)).find(Boolean) ?? desc.get(w.toUpperCase());
    if (hit) match[w.toUpperCase()] = hit;
  }
  return { entries, match };
}

// ---------------------------------------------------------------- programs
export type ProgramRow = { id: string; name: string; pa: string; segment: string | null; sector: string | null; year: number; claims: number; incentives: number; lastQuarter: string };

export async function programList(pa: string): Promise<ProgramRow[]> {
  const r = await rows(
    `SELECT PROGRAM_ID, PROGRAM_NAME, PA, SEGMENT, MAIN_SECTOR, PROGRAM_YEAR, CLAIMS, INCENTIVES, LAST_QUARTER
       FROM ${C.programCost}
      WHERE PA = ? AND INCENTIVES > 0 AND SEGMENT NOT IN ('Codes and Standards', 'EM&V')
      QUALIFY ROW_NUMBER() OVER (PARTITION BY PROGRAM_ID ORDER BY QUARTERS DESC, PROGRAM_YEAR DESC) = 1
      ORDER BY INCENTIVES DESC LIMIT 200`,
    [pa],
  );
  return r.map((x) => ({
    id: String(x.PROGRAM_ID),
    name: String(x.PROGRAM_NAME ?? x.PROGRAM_ID),
    pa: String(x.PA),
    segment: s(x.SEGMENT),
    sector: s(x.MAIN_SECTOR),
    year: n(x.PROGRAM_YEAR),
    claims: n(x.CLAIMS),
    incentives: n(x.INCENTIVES),
    lastQuarter: String(x.LAST_QUARTER ?? ''),
  }));
}

const COST_COL: Record<(typeof COST_FIELDS)[number], string | null> = {
  AdminCostsOverheadAndGA: 'ADMIN_COSTS_OVERHEAD_AND_GA',
  AdminCostsOther: 'ADMIN_COSTS_OTHER',
  MarketingOutreach: 'MARKETING_OUTREACH',
  DIActivity: 'DI_ACTIVITY',
  DIInstallation: 'DI_INSTALLATION',
  DIHardwareAndMaterials: 'DI_HARDWARE_AND_MATERIALS',
  DIRebateAndInspection: 'DI_REBATE_AND_INSPECTION',
  EMV: 'EMV',
  UserInputIncentive: 'USER_INPUT_INCENTIVE',
  OnBillFinancing: null,
  CostsRecoveredFromOtherSources: 'COSTS_RECOVERED_FROM_OTHER_SOURCES',
};

/** Zones each territory's claims use (filed forms), for the "outside territory" check. */
export async function territoryZones(): Promise<Record<string, string[]>> {
  const r = await rows<{ T: string; Z: string }>(
    `SELECT IOU_AC_TERRITORY T, ARRAY_TO_STRING(ARRAY_SORT(ARRAY_AGG(DISTINCT CLIMATE_ZONE)), '|') Z
       FROM ${C.combo} WHERE ACC_VERSION = '2026' AND CLIMATE_ZONE NOT IN ('System', '-') GROUP BY 1`,
  );
  return Object.fromEntries(r.map((x) => [x.T, String(x.Z).split('|')]));
}

export async function programDetail(id: string) {
  const [p] = await rows(
    // the program's most complete year (2026 has only its first quarter loaded), the latest of equals
    `SELECT * FROM ${C.programCost} WHERE PROGRAM_ID = ? QUALIFY ROW_NUMBER() OVER (ORDER BY QUARTERS DESC, PROGRAM_YEAR DESC) = 1`,
    [id],
  );
  if (!p) return null;
  const year = n(p.PROGRAM_YEAR);
  const [terr, top] = await Promise.all([
    rows<{ T: string; N: string }>(
      `SELECT IOU_AC_TERRITORY T, COUNT(*) N FROM ${C.rawClaim} WHERE PROGRAM_ID = ? AND YEAR = ? GROUP BY 1 ORDER BY 2 DESC LIMIT 1`,
      [id, year],
    ),
    rows(
      `SELECT c.MEASURE_ID, ANY_VALUE(z.MEAS_DESCRIPTION) D, COUNT(*) N, ARRAY_TO_STRING(ARRAY_SLICE(ARRAY_AGG(DISTINCT TO_VARCHAR(c.CLIMATE_ZONE)), 0, 6), '|') ZS,
              MODE(c.MEASURE_SECTOR) SEC, MODE(c.NORMALIZING_UNIT) NU, MEDIAN(c.NUMBER_OF_UNITS) U
         FROM ${C.rawClaim} c JOIN ${C.ztrm} z ON z.MEASURE_ID = c.MEASURE_ID AND z.CLIMATE_ZONE = 'ALL'
        WHERE c.PROGRAM_ID = ? AND c.YEAR = ? AND c.NUMBER_OF_UNITS > 0 AND c.CLIMATE_ZONE <> 'System'
        GROUP BY 1 ORDER BY 3 DESC LIMIT 8`,
      [id, year],
    ),
  ]);
  const onRecord = Object.fromEntries(COST_FIELDS.map((f) => [f, COST_COL[f] ? n(p[COST_COL[f]!]) : 0]));
  return {
    id,
    name: String(p.PROGRAM_NAME ?? id),
    pa: String(p.PA),
    segment: s(p.SEGMENT),
    sector: s(p.MAIN_SECTOR),
    year,
    claims: n(p.CLAIMS),
    lastQuarter: String(p.LAST_QUARTER ?? ''),
    incentives: n(p.INCENTIVES),
    filed: { tsb: n(p.FILED_TSB), trcCost: n(p.FILED_TRC_COST), pacCost: n(p.FILED_PAC_COST) },
    territory: terr[0]?.T ?? (IOUS.includes(String(p.PA)) ? String(p.PA) : 'PGE'),
    onRecord,
    measures: top.map((m) => ({
      id: String(m.MEASURE_ID),
      desc: String(m.D ?? ''),
      claims: n(m.N),
      zones: String(m.ZS ?? '').split('|').filter(Boolean),
      sector: s(m.SEC),
      unit: s(m.NU),
      units: n(m.U),
    })),
  };
}

export async function costShares(pa: string, segment: string) {
  const r = await rows(
    `SELECT * FROM ${C.costShare} WHERE PA = ? AND SEGMENT = ?
     UNION ALL
     SELECT 'ALL', ?, SUM(PROGRAM_YEARS), SUM(INCENTIVES),
            SUM(ADMIN_COSTS_OVERHEAD_AND_GA * INCENTIVES) / SUM(INCENTIVES), SUM(ADMIN_COSTS_OTHER * INCENTIVES) / SUM(INCENTIVES),
            SUM(MARKETING_OUTREACH * INCENTIVES) / SUM(INCENTIVES), SUM(DI_ACTIVITY * INCENTIVES) / SUM(INCENTIVES),
            SUM(DI_INSTALLATION * INCENTIVES) / SUM(INCENTIVES), SUM(DI_HARDWARE_AND_MATERIALS * INCENTIVES) / SUM(INCENTIVES),
            SUM(DI_REBATE_AND_INSPECTION * INCENTIVES) / SUM(INCENTIVES), SUM(EMV * INCENTIVES) / SUM(INCENTIVES)
       FROM ${C.costShare} WHERE SEGMENT = ?`,
    [pa, segment, segment, segment],
  );
  const own = r.find((x) => x.PA === pa);
  const use = own ?? r.find((x) => x.PA === 'ALL');
  const shares = Object.fromEntries(COST_FIELDS.map((f) => [f, use && COST_COL[f] && use[COST_COL[f]!] !== undefined ? n(use[COST_COL[f]!]) : 0]));
  return { shares, basis: own ? `${pa} ${segment}` : `statewide ${segment}`, programYears: n(use?.PROGRAM_YEARS) };
}

// ---------------------------------------------------------------- runs
export type RunRow = Record<string, string | number | null>;
export type RunRequest = {
  mode: 'existing' | 'new' | 'shell';
  programId: string;
  programName: string;
  pa: string;
  segment: string;
  territory: string;
  acc: Acc;
  includePrior: boolean;
  costs: CostLine[];
  rows: RunRow[];
  review?: unknown;
  label?: string;
};

const NUM_FIELDS = new Set<string>([...LIB_NUM.map(([f]) => f), ...OPT_NUM, 'NumUnits']);
const TXT_FIELDS = new Set<string>([...LIB_TXT.map(([f]) => f), 'ClaimID', 'PrgID', 'ClaimYearQuarter', 'MeasureID', 'Sector', 'E3ClimateZone', 'NormUnit', 'BldgType', 'Template']);
/** Sandbox CSV field -> ReCET Measure column (templates.MEASURE_COLUMNS). */
const TO_RECET: Record<string, string> = {
  ClaimID: 'CEInputID',
  PrgID: 'PrgID',
  ClaimYearQuarter: 'ClaimYearQuarter',
  MeasureID: 'MeasureID',
  Sector: 'Sector',
  E3ClimateZone: 'AC_Climate_Zone',
  NumUnits: 'NumUnits',
  NormUnit: 'NormUnit',
  BldgType: 'BldgType',
  MeasDescription: 'MeasDescription',
  E3MeaElecEndUseShape: 'AC_Elec_Impact_Profile',
  E3GasSavProfile: 'AC_Gas_Impact_Profile',
  MeasAppType: 'MeasAppType',
  FuelID: 'FuelID',
  UnitkW1stBaseline: 'UnitkW1stBaseline',
  UnitkWh1stBaseline: 'UnitkWh1stBaseline',
  UnitTherm1stBaseline: 'UnitTherm1stBaseline',
  UnitMeaCost1stBaseline: 'UnitMeaCost1stBaseline',
  UnitEndUserRebate: 'UnitEndUserRebate',
  UnitRefrigBens: 'UnitRefrigBens',
  NTGRkW: 'NTGRkW',
  NTGRkWh: 'NTGRkWh',
  NTGRTherm: 'NTGRTherm',
  NTGRCost: 'NTGRCost',
  EUL_Yrs: 'EUL_Yrs',
  InstallationRatekWh: 'InstallationRatekWh',
  RealizationRatekWh: 'RealizationRatekWh',
  UnitIncentiveToOthers: 'UnitIncentiveToOthers',
  UnitDirectInstallLab: 'UnitDirectInstallLab',
  UnitDirectInstallMat: 'UnitDirectInstallMat',
};
/** When a 1st-baseline value changes, its 2nd baseline keeps the template's ratio to it. */
const SECOND: [string, string][] = [
  ['UnitkW1stBaseline', 'UnitkW2ndBaseline'],
  ['UnitkWh1stBaseline', 'UnitkWh2ndBaseline'],
  ['UnitTherm1stBaseline', 'UnitTherm2ndBaseline'],
  ['UnitMeaCost1stBaseline', 'UnitMeaCost2ndBaseline'],
];

export class RunError extends Error {}

/** Check a run request's shape: whitelisted fields, sizes and number types. */
export function checkRequest(b: unknown): RunRequest {
  const r = b as RunRequest;
  if (!r || typeof r !== 'object') throw new RunError('Bad request.');
  if (!['existing', 'new', 'shell'].includes(r.mode)) throw new RunError('Unknown program mode.');
  if (!ACCS.includes(r.acc)) throw new RunError('Avoided costs are the 2026 or the 2024 ACC.');
  if (!/^[A-Za-z0-9_\-&. ]{1,80}$/.test(String(r.programId))) throw new RunError('Bad program ID.');
  if (!IOUS.includes(String(r.territory))) throw new RunError('Avoided-cost territory is PGE, SCE, SCG or SDGE.');
  if (!/^[A-Z0-9]{2,6}$/.test(String(r.pa))) throw new RunError('Bad PA.');
  if (!Array.isArray(r.rows) || !r.rows.length) throw new RunError('No claims to run.');
  if (r.rows.length > MAX_ROWS) throw new RunError(`At most ${MAX_ROWS} sandbox claims per run.`);
  if (!Array.isArray(r.costs)) throw new RunError('Bad program costs.');
  for (const c of r.costs) if (!(COST_FIELDS as readonly string[]).includes(c.field) || !Number.isFinite(Number(c.amount))) throw new RunError('Bad program cost line.');
  for (const row of r.rows) {
    for (const [k, v] of Object.entries(row)) {
      if (v === null || v === undefined) continue;
      if (NUM_FIELDS.has(k)) {
        if (!Number.isFinite(Number(v))) throw new RunError(`${k} must be a number.`);
      } else if (TXT_FIELDS.has(k)) {
        if (String(v).length > 300) throw new RunError(`${k} is too long.`);
      }
    }
    if (!(Number(row.NumUnits) > 0)) throw new RunError('Every claim needs units above 0.');
    if (!row.Template) throw new RunError(`Claim ${row.ClaimID}: no zTRM template for measure ${row.MeasureID}.`);
    if (!/^\d{4}Q[1-4]$/.test(String(row.ClaimYearQuarter))) throw new RunError(`Claim ${row.ClaimID}: quarter must be YYYYQn.`);
  }
  return r;
}

/** One sandbox row as a ReCET Measure row: the template claim's row, with this row's values over it. */
export function measureRow(tpl: Record<string, unknown>, row: RunRow, prgId: string, territory: string): Record<string, unknown> {
  const out: Record<string, unknown> = { ...tpl };
  for (const [f, col] of Object.entries(TO_RECET)) {
    const v = row[f];
    if (v === null || v === undefined || v === '') continue;
    out[col] = NUM_FIELDS.has(f) ? Number(v) : String(v);
  }
  for (const [first, second] of SECOND) {
    const t1 = Number(tpl[first]);
    const t2 = tpl[second];
    if (row[first] === null || row[first] === undefined || t2 === null || t2 === undefined) continue;
    out[second] = Number.isFinite(t1) && t1 !== 0 ? (Number(t2) * Number(row[first])) / t1 : Number(row[first]);
  }
  out.PrgID = prgId;
  out.IOU_AC_Territory = territory;
  out.Comments = 'CEDARS CET sandbox claim (not filed)';
  return out;
}

async function insertInputs(job: string, kind: 'measure' | 'programcost', data: Record<string, unknown>[], start = 1) {
  const CHUNK = 200;
  for (let i = 0; i < data.length; i += CHUNK) {
    const part = data.slice(i, i + CHUNK);
    const binds: (string | number)[] = [];
    part.forEach((d, j) => binds.push(job, kind, start + i + j, JSON.stringify(d)));
    await snowflake.query(
      `INSERT INTO ${C.jobInput} (JOB_ID, KIND, ROW_NO, ROW_DATA)
       SELECT column1, column2, column3, PARSE_JSON(column4) FROM VALUES ${part.map(() => '(?, ?, ?, ?)').join(', ')}`,
      { binds },
    );
  }
}

/** Write the job and its inputs, then start it. Returns the job id. */
export async function createRun(req: RunRequest, user: string): Promise<{ jobId: string; prior: number; priorScope: string | null }> {
  // templates: the zTRM template claims' ReCET rows
  const tplIds = [...new Set(req.rows.map((r) => String(r.Template)))];
  const tpl = await rows<{ CLAIM_ID: string; R: string }>(
    `SELECT CLAIM_ID, MEASURE_ROW::VARCHAR AS R FROM ${C.claimInput} WHERE CLAIM_ID IN (${tplIds.map(() => '?').join(', ')})`,
    tplIds,
  );
  const byId = new Map(tpl.map((t) => [t.CLAIM_ID, JSON.parse(t.R) as Record<string, unknown>]));
  const measures = req.rows.map((r) => {
    const t = byId.get(String(r.Template));
    if (!t) throw new RunError(`Template claim ${r.Template} is not loaded.`);
    return measureRow(t, r, req.programId, req.territory);
  });
  const years = req.rows.map((r) => Number(String(r.ClaimYearQuarter).slice(0, 4)));
  const hourYear = Math.min(2054, Math.max(2026, Math.max(...years) + 1));

  // the program's own filed claims (what-if mode)
  let prior = 0;
  let priorYear: number | null = null;
  let priorWhere = '';
  const priorBinds: (string | number)[] = [];
  let priorScope: string | null = null;
  if (req.mode === 'existing' && req.includePrior) {
    // the year on record (programDetail): the program's most complete year, the latest of equals
    const [c] = await rows(
      `SELECT PROGRAM_YEAR Y, CLAIMS N, LAST_QUARTER Q FROM ${C.programCost} WHERE PROGRAM_ID = ?
        QUALIFY ROW_NUMBER() OVER (ORDER BY QUARTERS DESC, PROGRAM_YEAR DESC) = 1`,
      [req.programId],
    );
    priorYear = n(c?.Y) || null;
    if (priorYear) {
      if (n(c.N) <= MAX_PRIOR) {
        priorWhere = 'PROGRAM_ID = ? AND YEAR = ?';
        priorBinds.push(req.programId, priorYear);
        priorScope = `PY${priorYear}, all loaded quarters`;
      } else {
        priorWhere = 'PROGRAM_ID = ? AND CLAIM_YEAR_QUARTER = ?';
        priorBinds.push(req.programId, String(c.Q));
        priorScope = `${c.Q} only (PY${priorYear} has more than ${MAX_PRIOR.toLocaleString()} claims)`;
      }
    }
  }

  const [{ SEQ }] = await rows<{ SEQ: string }>(`SELECT ${DB}.EEOPS_BCA_JOB_SEQ.NEXTVAL AS SEQ`);
  const [{ D }] = await rows<{ D: string }>(`SELECT TO_CHAR(CURRENT_DATE(), 'YYYYMMDD') AS D`);
  const jobId = `cedars-${D}-${String(SEQ).padStart(4, '0')}`;
  const settings = {
    market_effects: 0.05,
    added_load: 'pac_cost',
    components: true,
    hourly_years: [hourYear],
    hourly_splits: ['all', 'sector', 'end_use', 'climate_zone'],
    // ReCET records how it priced the first sandbox claim (EEOPS_BCA_TRACE*), so Under the hood can follow it
    trace: String(req.rows[0].ClaimID),
  };
  const label = (req.label ?? `${req.mode === 'shell' ? 'Shell program' : req.programName}: ${req.rows.length} sandbox claims`).slice(0, 200);
  await snowflake.query(
    `INSERT INTO ${C.job} (JOB_ID, NAME, MODE, SOURCE_KIND, SOURCE_REF, PURPOSE, CALCULATION, ENGINE_RELEASE, ACC_VERSION, SETTINGS, STATUS, CREATED_BY)
     SELECT ?, ?, 'full', 'upload', ?, 'cedars_sandbox', 'recet', (SELECT MAX(RELEASE) FROM ${C.engine} WHERE STATUS = 'active'), ?, PARSE_JSON(?), 'DRAFT', ?`,
    { binds: [jobId, `CEDARS: ${label}`, req.programId, req.acc, JSON.stringify(settings), user] },
  );
  await insertInputs(jobId, 'measure', measures);
  if (priorWhere) {
    const res = await snowflake.query(
      `INSERT INTO ${C.jobInput} (JOB_ID, KIND, ROW_NO, ROW_DATA)
       SELECT ?, 'measure', ? + ROW_NUMBER() OVER (ORDER BY CLAIM_ID), MEASURE_ROW FROM ${C.claimInput} WHERE ${priorWhere}`,
      { binds: [jobId, measures.length, ...priorBinds] },
    );
    prior = Number(res.affectedRows ?? 0) || n((await rows(`SELECT COUNT(*) N FROM ${C.jobInput} WHERE JOB_ID = ? AND KIND = 'measure'`, [jobId]))[0]?.N) - measures.length;
  }
  const pc: Record<string, unknown> = {
    PrgID: req.programId,
    PrgYear: priorYear ?? Math.max(...years),
    ClaimYearQuarter: req.rows.map((r) => String(r.ClaimYearQuarter)).sort()[0],
    PA: costPa(req.pa),
  };
  for (const f of COST_FIELDS) pc[f] = Number(req.costs.find((c) => c.field === f)?.amount ?? 0);
  await insertInputs(jobId, 'programcost', [pc]);
  await snowflake.query(
    `INSERT INTO ${C.run} (RUN_ID, MODE, PROGRAM_ID, PROGRAM_NAME, PA, SEGMENT, ACC_VERSION, NEW_CLAIMS, PRIOR_CLAIMS, PRIOR_SCOPE, PROGRAM_COST, REVIEW, CREATED_BY)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, PARSE_JSON(?), PARSE_JSON(?), ?`,
    {
      binds: [jobId, req.mode, req.programId, req.programName.slice(0, 200), req.pa, req.segment.slice(0, 80), req.acc, measures.length, prior,
        priorScope ?? '', JSON.stringify(req.costs), JSON.stringify(req.review ?? null), user],
    },
  );
  await snowflake.query(
    `INSERT INTO ${C.example} (CLAIM_ID, JOB_ID, LABEL, KIND, ORDINAL, CREATED_BY) SELECT ?, ?, ?, 'sandbox', 100, ?`,
    { binds: [String(req.rows[0].ClaimID), jobId, `Your sandbox claim: ${String(req.rows[0].MeasDescription ?? req.rows[0].MeasureID).slice(0, 120)}`, user] },
  );
  await startJob(jobId, measures.length + prior);
  return { jobId, prior, priorScope };
}

/** Queue a DRAFT job and submit CALL EEOPS_BCA_RUN_JOB detached; the reference is kept with the run. */
export async function startJob(jobId: string, measures?: number) {
  await snowflake.query(
    `UPDATE ${C.job} SET STATUS = 'QUEUED', QUEUED_AT = CURRENT_TIMESTAMP(), MEASURES = COALESCE(?, MEASURES) WHERE JOB_ID = ? AND STATUS IN ('DRAFT', 'QUEUED')`,
    { binds: [measures ?? null, jobId] as (string | number)[] },
  );
  const ref = await snowflake.submitDetached(`CALL ${DB}.EEOPS_BCA_RUN_JOB(?)`, { binds: [jobId], executionTimeoutMs: 3_600_000 });
  await snowflake.query(`UPDATE ${C.job} SET QUERY_ID = ? WHERE JOB_ID = ?`, { binds: [ref.queryId, jobId] });
  await snowflake.query(
    `UPDATE ${C.run} SET QUERY_REF = PARSE_JSON(?) WHERE RUN_ID = ?`,
    { binds: [JSON.stringify(ref), jobId] },
  );
  return ref;
}

export type JobStatus = {
  jobId: string;
  status: string;
  stage: string | null;
  label: string | null;
  fraction: number;
  seconds: number | null;
  secondsLeft: number | null;
  error: string | null;
  measures: number;
  checks: number;
  failedChecks: number;
  inputErrors: number;
  engine: string | null;
  acc: string | null;
  createdAt: string | null;
};
const TS = `'YYYY-MM-DD"T"HH24:MI:SSTZH:TZM'`;

/** A job's state; a job that looks stuck is checked against its detached CALL and marked FAILED if the CALL ended. */
export async function jobStatus(jobId: string, ref?: unknown): Promise<JobStatus | null> {
  const [j] = await rows(
    `SELECT JOB_ID, STATUS, STAGE, STAGE_LABEL, FRACTION, RUN_SECONDS, SECONDS_LEFT, ERROR, MEASURES, CHECKS, FAILED_CHECKS, INPUT_ERRORS,
            ENGINE_RELEASE, ACC_VERSION, TO_VARCHAR(CREATED_AT, ${TS}) AS CREATED,
            DATEDIFF('second', COALESCE(LAST_PROGRESS_AT, STARTED_AT, QUEUED_AT, CREATED_AT), CURRENT_TIMESTAMP()) AS IDLE
       FROM ${C.jobV} WHERE JOB_ID = ?`,
    [jobId],
  );
  if (!j) return null;
  let status = String(j.STATUS);
  let error = s(j.ERROR);
  if (['QUEUED', 'RUNNING', 'INGESTING'].includes(status) && n(j.IDLE) > 120 && ref) {
    try {
      const out = await snowflake.pollQuery(ref as Parameters<typeof snowflake.pollQuery>[0]);
      if (out.status === 'complete') {
        const [again] = await rows(`SELECT STATUS FROM ${C.job} WHERE JOB_ID = ?`, [jobId]);
        if (['QUEUED', 'RUNNING', 'INGESTING'].includes(String(again?.STATUS))) {
          error = 'The ReCET procedure ended without finishing this job.';
          status = 'FAILED';
        } else status = String(again?.STATUS);
      }
    } catch (e) {
      error = `The ReCET call failed: ${e instanceof Error ? e.message.slice(0, 500) : 'unknown error'}`;
      status = 'FAILED';
    }
    if (status === 'FAILED')
      await snowflake.query(
        `UPDATE ${C.job} SET STATUS = 'FAILED', ERROR = ?, FINISHED_AT = CURRENT_TIMESTAMP() WHERE JOB_ID = ? AND STATUS IN ('QUEUED', 'RUNNING', 'INGESTING')`,
        { binds: [error ?? 'failed', jobId] },
      );
  }
  return {
    jobId,
    status,
    stage: s(j.STAGE),
    label: s(j.STAGE_LABEL),
    fraction: status === 'SUCCEEDED' ? 1 : n(j.FRACTION),
    seconds: nOrNull(j.RUN_SECONDS),
    secondsLeft: nOrNull(j.SECONDS_LEFT),
    error,
    measures: n(j.MEASURES),
    checks: n(j.CHECKS),
    failedChecks: n(j.FAILED_CHECKS),
    inputErrors: n(j.INPUT_ERRORS),
    engine: s(j.ENGINE_RELEASE),
    acc: s(j.ACC_VERSION),
    createdAt: s(j.CREATED),
  };
}

export async function runRecord(jobId: string) {
  const [r] = await rows(
    `SELECT RUN_ID, MODE, PROGRAM_ID, PROGRAM_NAME, PA, SEGMENT, ACC_VERSION, NEW_CLAIMS, PRIOR_CLAIMS, PRIOR_SCOPE,
            PROGRAM_COST::VARCHAR PC, QUERY_REF::VARCHAR QR, CREATED_BY, TO_VARCHAR(CREATED_AT, ${TS}) CREATED
       FROM ${C.run} WHERE RUN_ID = ?`,
    [jobId],
  );
  if (!r) return null;
  return {
    id: String(r.RUN_ID),
    mode: String(r.MODE),
    programId: String(r.PROGRAM_ID),
    programName: String(r.PROGRAM_NAME),
    pa: String(r.PA),
    segment: s(r.SEGMENT),
    acc: String(r.ACC_VERSION),
    newClaims: n(r.NEW_CLAIMS),
    priorClaims: n(r.PRIOR_CLAIMS),
    priorScope: s(r.PRIOR_SCOPE),
    costs: JSON.parse(String(r.PC ?? '[]')) as CostLine[],
    ref: r.QR ? JSON.parse(String(r.QR)) : null,
    createdBy: s(r.CREATED_BY),
    createdAt: s(r.CREATED),
  };
}

// ---------------------------------------------------------------- results
/** Result dimensions: label -> SQL over EEOPS_BCA_RESULT r. Only these strings reach SQL. */
export const RESULT_DIMS: Record<string, string> = {
  Claims: `IFF(r.CE_INPUT_ID LIKE '${SANDBOX}%', 'Sandbox claims', 'Filed claims')`,
  Measure: `COALESCE(r.ROW_DATA:MeasDescription::VARCHAR, r.ROW_DATA:MeasureID::VARCHAR, '(none)')`,
  'Measure ID': `COALESCE(r.ROW_DATA:MeasureID::VARCHAR, '(none)')`,
  'Customer sector': `COALESCE(r.SECTOR, '(blank)')`,
  'Climate zone': `COALESCE(r.CLIMATE_ZONE, '(blank)')`,
  'End-use load shape': `COALESCE(r.ROW_DATA:AC_Elec_Impact_Profile::VARCHAR, '(none)')`,
  Quarter: `r.CLAIM_YEAR || 'Q' || r.CLAIM_QUARTER`,
  'Application type': `COALESCE(r.ROW_DATA:MeasAppType::VARCHAR, '(blank)')`,
  'Avoided-cost territory': `COALESCE(r.PA, '(blank)')`,
};
export const RESULT_METRICS = ['TRC ratio', 'PAC ratio', 'RIM ratio', 'Total System Benefit', 'TRC cost', 'Net lifecycle MWh', 'Net lifecycle therms', 'GHG avoided (t)'] as const;

const AGG = `COUNT(*) N, SUM(r.TSB) TSB, SUM(COALESCE(r.TRC_BEN, r.ROW_DATA:TRCBen::FLOAT)) TRC_BEN, SUM(r.TRC_COST) TRC_COST,
  SUM(COALESCE(r.PAC_BEN, r.ROW_DATA:PACBen::FLOAT)) PAC_BEN, SUM(r.PAC_COST) PAC_COST,
  SUM(COALESCE(r.RIM_BEN, r.ROW_DATA:RIMBen::FLOAT)) RIM_BEN, SUM(r.RIM_COST) RIM_COST,
  SUM(r.ELEC_BEN) ELEC_BEN, SUM(r.GAS_BEN) GAS_BEN, SUM(COALESCE(r.ROW_DATA:OtherBen::FLOAT, 0)) OTHER_BEN,
  SUM(r.LC_NET_KWH) LC_KWH, SUM(r.LC_NET_THM) LC_THM, SUM(r.FY_NET_KWH) FY_KWH, SUM(r.FY_NET_THM) FY_THM,
  SUM(COALESCE(r.LC_NET_ELEC_CO2, 0) + COALESCE(r.LC_NET_GAS_CO2, 0)) CO2`;
const ELEC_COMPONENTS = ['energy', 'losses', 'avoided_as_procurement', 'generation_capacity', 'transmission', 'distribution', 'ghg_cap_and_invest', 'ghg_cap_and_trade', 'ghg_adder', 'ghg_portfolio_rebalancing', 'methane_leakage', 'air_quality_adder'];
const GAS_COMPONENTS = ['market', 'td', 'co2', 'nox', 'upstream_methane', 'behind_meter_methane', 'air_quality'];
const COMP_SQL = [
  ...ELEC_COMPONENTS.map((c) => `SUM(COALESCE(r.ROW_DATA:ElecValue_${c}::FLOAT, 0)) "e_${c}"`),
  ...GAS_COMPONENTS.map((c) => `SUM(COALESCE(r.ROW_DATA:GasValue_${c}::FLOAT, 0)) "g_${c}"`),
].join(', ');
const COST_SQL = `SUM(COALESCE(r.ROW_DATA:WtdAdminCostsOverheadAndGA::FLOAT, 0) + COALESCE(r.ROW_DATA:WtdAdminCostsOther::FLOAT, 0)
      + COALESCE(r.ROW_DATA:WtdUserInputIncentive::FLOAT, 0) + COALESCE(r.ROW_DATA:WtdCostsRecoveredFromOtherSources::FLOAT, 0)) C_ADMIN,
  SUM(COALESCE(r.ROW_DATA:WtdMarketingOutreach::FLOAT, 0)) C_MKT,
  SUM(COALESCE(r.ROW_DATA:WtdDIActivity::FLOAT, 0) + COALESCE(r.ROW_DATA:WtdDIInstallation::FLOAT, 0) + COALESCE(r.ROW_DATA:WtdDIHardwareAndMaterials::FLOAT, 0)
      + COALESCE(r.ROW_DATA:WtdDIRebateAndInspection::FLOAT, 0)) C_DI,
  SUM(COALESCE(r.ROW_DATA:WtdEMV::FLOAT, 0)) C_EMV,
  SUM(COALESCE(r.ROW_DATA:NetParticipantCostAdjustedPV::FLOAT, r.ROW_DATA:NetParticipantCostPV::FLOAT, 0)) C_NPC,
  SUM(COALESCE(r.ROW_DATA:ElecSupplyCost::FLOAT, 0) + COALESCE(r.ROW_DATA:GasSupplyCost::FLOAT, 0)) C_SUPPLY`;

export type Agg = {
  n: number; tsb: number; trcBen: number; trcCost: number; pacBen: number; pacCost: number; rimBen: number; rimCost: number;
  elecBen: number; gasBen: number; otherBen: number; lcKwh: number; lcThm: number; fyKwh: number; fyThm: number; co2: number;
  trc: number | null; pac: number | null; rim: number | null;
};
const ratioOf = (a: number, b: number) => (b ? a / b : null);
function agg(r: Record<string, unknown>): Agg {
  const a = {
    n: n(r.N), tsb: n(r.TSB), trcBen: n(r.TRC_BEN), trcCost: n(r.TRC_COST), pacBen: n(r.PAC_BEN), pacCost: n(r.PAC_COST),
    rimBen: n(r.RIM_BEN), rimCost: n(r.RIM_COST), elecBen: n(r.ELEC_BEN), gasBen: n(r.GAS_BEN), otherBen: n(r.OTHER_BEN),
    lcKwh: n(r.LC_KWH), lcThm: n(r.LC_THM), fyKwh: n(r.FY_KWH), fyThm: n(r.FY_THM), co2: n(r.CO2),
  };
  return { ...a, trc: ratioOf(a.trcBen, a.trcCost), pac: ratioOf(a.pacBen, a.pacCost), rim: ratioOf(a.rimBen, a.rimCost) };
}
function components(r: Record<string, unknown>) {
  const out: Record<string, number> = {};
  for (const c of ELEC_COMPONENTS) out[`elec:${c}`] = n(r[`e_${c}`]);
  for (const c of GAS_COMPONENTS) out[`gas:${c}`] = n(r[`g_${c}`]);
  const groups: Record<string, number> = {};
  for (const [k, v] of Object.entries(out)) {
    const g = COMPONENT_GROUP[k.split(':')[1]] ?? 'Other';
    groups[g] = (groups[g] ?? 0) + v;
  }
  return { components: out, groups };
}
function costs(r: Record<string, unknown>, trcCost: number) {
  // TRC cost = program costs (allocated, discounted) + net participant cost + added-load supply cost (a fuel-substitution
  // measure's added electricity or gas, CET's rule: added_load pac_cost). What is left is rounding and market effects.
  const c = {
    Admin: n(r.C_ADMIN),
    'Marketing & outreach': n(r.C_MKT),
    'Direct implementation': n(r.C_DI),
    'EM&V': n(r.C_EMV),
    'Net participant cost': n(r.C_NPC),
    'Added-load supply cost': n(r.C_SUPPLY),
  };
  const sum = Object.values(c).reduce((a, b) => a + b, 0);
  return { ...c, Other: trcCost - sum };
}

/** A run's results: totals (sandbox claims, and all claims in the run), one dimension's groups, components and costs. */
export async function results(jobId: string, dim: string, scope: 'mine' | 'all', exclude: string[]) {
  const dsql = RESULT_DIMS[dim] ?? RESULT_DIMS.Measure;
  const scopeSql = scope === 'mine' ? `AND r.CE_INPUT_ID LIKE '${SANDBOX}%'` : '';
  const ex = exclude.slice(0, 200);
  const exSql = ex.length ? `AND ${dsql} NOT IN (${ex.map(() => '?').join(', ')})` : '';
  const [tot, groups, values, byMeasure] = await Promise.all([
    rows(
      `SELECT IFF(r.CE_INPUT_ID LIKE '${SANDBOX}%', 'mine', 'prior') K, ${AGG}, ${COMP_SQL}, ${COST_SQL}
         FROM ${C.result} r WHERE r.JOB_ID = ? GROUP BY 1`,
      [jobId],
    ),
    rows(
      `SELECT ${dsql} G, ${AGG}, ${COMP_SQL}, ${COST_SQL} FROM ${C.result} r WHERE r.JOB_ID = ? ${scopeSql} ${exSql}
        GROUP BY 1 ORDER BY SUM(r.TSB) DESC NULLS LAST LIMIT 40`,
      [jobId, ...ex],
    ),
    rows(`SELECT ${dsql} G, COUNT(*) N FROM ${C.result} r WHERE r.JOB_ID = ? ${scopeSql} GROUP BY 1 ORDER BY 2 DESC LIMIT 60`, [jobId]),
    rows(
      `SELECT ${RESULT_DIMS['Measure ID']} G, ANY_VALUE(${RESULT_DIMS.Measure}) D, ${AGG} FROM ${C.result} r
        WHERE r.JOB_ID = ? AND r.CE_INPUT_ID LIKE '${SANDBOX}%' GROUP BY 1 ORDER BY SUM(r.TSB) DESC LIMIT 30`,
      [jobId],
    ),
  ]);
  const pack = (r: Record<string, unknown> | undefined) => {
    if (!r) return null;
    const a = agg(r);
    return { ...a, ...components(r), costs: costs(r, a.trcCost) };
  };
  const mine = tot.find((x) => x.K === 'mine');
  const prior = tot.find((x) => x.K === 'prior');
  // all = mine + prior, summed
  const allRow: Record<string, unknown> = {};
  for (const r of [mine, prior].filter(Boolean) as Record<string, unknown>[])
    for (const [k, v] of Object.entries(r)) if (k !== 'K') allRow[k] = n(allRow[k]) + n(v);
  return {
    mine: pack(mine),
    all: prior ? pack(allRow) : pack(mine),
    priorClaims: prior ? n(prior.N) : 0,
    groups: groups.map((g) => ({ label: String(g.G), ...pack(g)! })),
    values: values.map((v) => ({ value: String(v.G), n: n(v.N) })),
    byMeasure: byMeasure.map((m) => ({ id: String(m.G), desc: String(m.D ?? ''), ...agg(m) })),
  };
}

/** Lifetime net savings by calendar year (ReCET's annual net kWh / therms over each measure's EUL, part years pro rata). */
export async function savingsByYear(jobId: string, scope: 'mine' | 'all') {
  const r = await rows(
    `WITH m AS (
       SELECT r.CLAIM_YEAR Y0, r.ROW_DATA:AnnualNetKWh::FLOAT K, r.ROW_DATA:AnnualNetThm::FLOAT T, LEAST(40, GREATEST(0, r.ROW_DATA:EUL_Yrs::FLOAT)) E
         FROM ${C.result} r WHERE r.JOB_ID = ? ${scope === 'mine' ? `AND r.CE_INPUT_ID LIKE '${SANDBOX}%'` : ''}),
     y AS (SELECT SEQ4() K FROM TABLE(GENERATOR(ROWCOUNT => 41)))
     SELECT m.Y0 + y.K + 1 AS YEAR, SUM(m.K * LEAST(1, m.E - y.K)) / 1000 MWH, SUM(m.T * LEAST(1, m.E - y.K)) THM
       FROM m JOIN y ON y.K < m.E GROUP BY 1 ORDER BY 1`,
    [jobId],
  );
  return r.map((x) => ({ year: n(x.YEAR), mwh: n(x.MWH), therms: n(x.THM) }));
}

export const HOURLY_SPLITS = { all: 'All claims', sector: 'Customer sector', end_use: 'End use', climate_zone: 'Climate zone' } as const;

/** Net kWh and undiscounted avoided $ for each hour of the run's hourly year, for one split category. */
export async function hourly(jobId: string, split: keyof typeof HOURLY_SPLITS, category: string | null) {
  const [cats, h] = await Promise.all([
    rows(`SELECT CATEGORY C, SUM(NET_KWH) K FROM ${C.hourly} WHERE JOB_ID = ? AND SPLIT_KIND = ? GROUP BY 1 ORDER BY 2 DESC LIMIT 30`, [jobId, split]),
    rows(
      `SELECT CAL_YEAR Y, HOUR_OF_YEAR H, SUM(NET_KWH) K, SUM(AVOIDED_USD) V FROM ${C.hourly}
        WHERE JOB_ID = ? AND SPLIT_KIND = ? ${category ? 'AND CATEGORY = ?' : ''} GROUP BY 1, 2 ORDER BY 2`,
      category ? [jobId, split, category] : [jobId, split],
    ),
  ]);
  const kwh = new Array(8760).fill(0);
  const usd = new Array(8760).fill(0);
  for (const r of h) {
    const i = n(r.H) - 1;
    if (i >= 0 && i < 8760) {
      kwh[i] += n(r.K);
      usd[i] += n(r.V);
    }
  }
  return { year: h.length ? n(h[0].Y) : null, categories: cats.map((c) => String(c.C)), kwh, usd };
}

export async function runChecks(jobId: string) {
  const [checks, findings, receipt] = await Promise.all([
    rows(`SELECT CHECK_NAME, PASSED, EXPECTED, ACTUAL, DETAIL FROM ${C.check} WHERE JOB_ID = ? ORDER BY CHECK_NAME`, [jobId]),
    rows(`SELECT SOURCE, SEVERITY, RULE_ID, ROWS_HIT, MESSAGE FROM ${C.finding} WHERE JOB_ID = ? ORDER BY ORDINAL LIMIT 50`, [jobId]),
    rows(`SELECT ENGINE_RELEASE, ZIP_SHA256, PINS_MATCH, SECONDS, PACKAGES::VARCHAR P, RUN_SETTINGS::VARCHAR S FROM ${C.receipt} WHERE JOB_ID = ?`, [jobId]),
  ]);
  return {
    checks: checks.map((c) => ({ name: String(c.CHECK_NAME), passed: String(c.PASSED) === 'true', expected: nOrNull(c.EXPECTED), actual: nOrNull(c.ACTUAL), detail: s(c.DETAIL) })),
    findings: findings.map((f) => ({ source: String(f.SOURCE), severity: s(f.SEVERITY), rule: s(f.RULE_ID), rows: n(f.ROWS_HIT), message: s(f.MESSAGE) })),
    receipt: receipt[0]
      ? {
          engine: s(receipt[0].ENGINE_RELEASE),
          zip: s(receipt[0].ZIP_SHA256),
          pinsMatch: String(receipt[0].PINS_MATCH) === 'true',
          seconds: nOrNull(receipt[0].SECONDS),
          packages: receipt[0].P ? JSON.parse(String(receipt[0].P)) : null,
          settings: receipt[0].S ? JSON.parse(String(receipt[0].S)) : null,
        }
      : null,
  };
}
