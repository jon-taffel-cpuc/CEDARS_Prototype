/**
 * Under the hood, server side: the live data model (row counts, dataset
 * versions, sample rows, link integrity checks, version compares) and one
 * claim followed through the pipeline from ReCET's own trace of it
 * (EEOPS_BCA_TRACE*). Every SQL string is fixed; entity, link and version
 * keys are looked up in whitelists, values are binds. Server only.
 */

import { C, JOB_RE } from '@/lib/cet-server';
import { DB, n, nOrNull, rows } from '@/lib/cedars';
import { snowflake } from '@/lib/snowflake';

const T = {
  batch: `${DB}.CEDARS_PROTO_BATCH`,
  budget: `${DB}.CEDARS_PROTO_BUDGET_FILING`,
  cycle: `${DB}.CEDARS_PROTO_PROGRAM_CYCLE`,
  cube: `${DB}.CEDARS_PROTO_CUBE`,
  release: `${DB}.EEOPS_REF_BCA_CET_RELEASE`,
  summary: `${DB}.EEOPS_BCA_SUMMARY`,
  file: `${DB}.EEOPS_BCA_FILE`,
  acc2022: `${DB}.EEOPS_RECET_ACC_2022_ELECTRIC_HOURLY`,
  acc2021: `${DB}.EEOPS_RECET_ACC_2021_ELECTRIC_HOURLY`,
} as const;
const ACC_TABLE: Record<string, string> = { '2026': C.acc2026, '2024': C.acc2024, '2022': T.acc2022, '2021': T.acc2021 };

/** Table (or view) behind each model entity, for live stats. */
export const ENTITY_TABLES: Record<string, string[]> = {
  pa: ['CEDARS_PROTO_CLAIM'],
  program: ['CEDARS_PROTO_PROGRAM_CYCLE', 'CEDARS_PROTO_CLAIM'],
  budget: ['CEDARS_PROTO_BUDGET_FILING'],
  programCost: ['CEDARS_PROTO_CET_PROGRAM_COST_V'],
  batch: ['CEDARS_PROTO_BATCH'],
  rawClaim: ['CEDARS_PROTO_RAW_CLAIM'],
  claim: ['CEDARS_PROTO_CLAIM', 'CEDARS_PROTO_CUBE'],
  measure: ['CEDARS_PROTO_CET_CLAIM_INPUT_V'],
  ztrm: ['CEDARS_PROTO_CET_ZTRM'],
  accElec: ['EEOPS_RECET_ACC_2026_ELECTRIC_HOURLY', 'EEOPS_RECET_ACC_2024_ELECTRIC_HOURLY', 'EEOPS_RECET_ACC_2022_ELECTRIC_HOURLY', 'EEOPS_RECET_ACC_2021_ELECTRIC_HOURLY'],
  accGas: ['EEOPS_RECET_Q2026_ACC2026_GAS_E3AVOIDEDCOSTGASSEQ2028'],
  profiles: ['EEOPS_RECET_IMPACT_PROFILES_CATALOG', 'EEOPS_RECET_PROFILE_SHAPE'],
  runParams: ['CEDARS_PROTO_CET_RUN_PARAMETERS'],
  release: ['EEOPS_REF_BCA_CET_RELEASE'],
  combo: ['CEDARS_PROTO_CET_COMBO'],
  job: ['EEOPS_BCA_JOB', 'EEOPS_BCA_JOB_INPUT'],
  result: ['EEOPS_BCA_RESULT'],
  summary: ['EEOPS_BCA_SUMMARY'],
  hourly: ['EEOPS_BCA_HOURLY'],
  trace: ['EEOPS_BCA_TRACE', 'EEOPS_BCA_TRACE_QTR', 'EEOPS_BCA_TRACE_HOURLY', 'EEOPS_BCA_TRACE_BENEFIT'],
  checks: ['EEOPS_BCA_CHECK', 'EEOPS_BCA_RECEIPT', 'EEOPS_BCA_FINDING'],
};

const TS = `'YYYY-MM-DD"T"HH24:MI:SSTZH:TZM'`;

export async function modelStats() {
  const names = [...new Set(Object.values(ENTITY_TABLES).flat())];
  const [t, versions] = await Promise.all([
    rows(
      `SELECT TABLE_NAME, TABLE_TYPE, ROW_COUNT, BYTES, TO_VARCHAR(LAST_ALTERED, ${TS}) LA, COMMENT
         FROM CPUC_ED_DB.INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = 'ENERGY_EFFICIENCY' AND TABLE_NAME IN (${names.map(() => '?').join(', ')})`,
      names,
    ),
    datasetVersions(),
  ]);
  const tables = Object.fromEntries(
    t.map((r) => [String(r.TABLE_NAME), { type: String(r.TABLE_TYPE), rows: nOrNull(r.ROW_COUNT), bytes: nOrNull(r.BYTES), altered: String(r.LA ?? ''), comment: r.COMMENT ? String(r.COMMENT) : null }]),
  );
  return { tables, versions };
}

/** Dataset versions that really exist, per entity: claim batches, budget vintages, ACC versions, CET versions, runs. */
export async function datasetVersions() {
  const [b, v, rp, jobs] = await Promise.all([
    rows(`SELECT BATCH_ID, LABEL, STATUS, N_ROWS, TO_VARCHAR(LOADED_AT, ${TS}) AT FROM ${T.batch} ORDER BY BATCH_ID`),
    rows(`SELECT VINTAGE, COUNT(*) N, COUNT(DISTINCT SOURCE_FILE) F FROM ${T.budget} GROUP BY 1 ORDER BY 1`),
    rows(`SELECT CET_VERSION, ANY_VALUE(ACC_VERSION) ACC, ANY_VALUE(AVOIDED_COST_VERSION) ACV, COUNT(*) N FROM ${C.runParams} GROUP BY 1 ORDER BY 1`),
    rows(
      `SELECT JOB_ID, NAME, PURPOSE, MEASURES, STATUS, TO_VARCHAR(CREATED_AT, ${TS}) AT FROM ${C.job}
        WHERE PURPOSE IN ('cedars_sandbox', 'cedars_trace') AND STATUS = 'SUCCEEDED' ORDER BY CREATED_AT DESC LIMIT 20`,
    ),
  ]);
  const batches = b.map((x) => ({ id: String(x.BATCH_ID), label: `${x.BATCH_ID} · ${x.LABEL ?? ''}`, note: `${x.STATUS} · ${n(x.N_ROWS).toLocaleString()} claims${x.AT ? ` · loaded ${String(x.AT).slice(0, 10)}` : ''}` }));
  return {
    rawClaim: batches,
    claim: batches,
    measure: batches,
    batch: [],
    budget: v.map((x) => ({ id: String(x.VINTAGE), label: String(x.VINTAGE), note: `${n(x.N).toLocaleString()} values from ${n(x.F)} files` })),
    accElec: ['2026', '2024', '2022', '2021'].map((a) => ({ id: a, label: `${a} ACC`, note: a === '2026' ? 'current: 2026-2055, hourly' : 'hourly, per IOU x zone x cost test' })),
    combo: ['2026', '2024'].map((a) => ({ id: a, label: `${a} ACC`, note: 'built for every combo the loaded claims use' })),
    runParams: rp.map((x) => ({ id: String(x.CET_VERSION), label: `CET version ${x.CET_VERSION}`, note: `ACC ${x.ACC ?? 'n/a'} · avoided-cost version ${x.ACV} · ${n(x.N)} PAs` })),
    job: jobs.map((x) => ({ id: String(x.JOB_ID), label: String(x.JOB_ID), note: `${String(x.NAME ?? '').replace(/^CEDARS: /, '').slice(0, 70)} · ${n(x.MEASURES)} rows` })),
    result: jobs.map((x) => ({ id: String(x.JOB_ID), label: String(x.JOB_ID), note: String(x.NAME ?? '').replace(/^CEDARS: /, '').slice(0, 70) })),
    hourly: jobs.filter((x) => x.PURPOSE === 'cedars_sandbox').map((x) => ({ id: String(x.JOB_ID), label: String(x.JOB_ID), note: String(x.NAME ?? '').replace(/^CEDARS: /, '').slice(0, 70) })),
  };
}

type RowSpec = { sql: (version: string | null) => { from: string; binds: (string | number)[] }; cols: string[]; order: string };
/** Sample rows per entity: fixed SQL, the version as a bind or a whitelisted table. */
const ROWS: Record<string, RowSpec> = {
  pa: { sql: () => ({ from: `(SELECT PA, COUNT(DISTINCT PROGRAM_ID) PROGRAMS, COUNT(*) CLAIMS, SUM(TSB) TSB, SUM(EXPENDITURE) EXPENDITURE FROM ${C.claim} GROUP BY PA)`, binds: [] }), cols: ['PA', 'PROGRAMS', 'CLAIMS', 'TSB', 'EXPENDITURE'], order: 'CLAIMS DESC' },
  program: { sql: () => ({ from: T.cycle, binds: [] }), cols: ['PA', 'PROGRAM_ID', 'PROGRAM_NAME', 'SEGMENT', 'SECTOR', 'BUDGET', 'TSB', 'VINTAGE'], order: 'BUDGET DESC NULLS LAST' },
  budget: { sql: (v) => ({ from: `(SELECT * FROM ${T.budget} WHERE ? = '' OR VINTAGE = ?)`, binds: [v ?? '', v ?? ''] }), cols: ['VINTAGE', 'PA', 'LEVEL', 'SEGMENT', 'PROGRAM_ID', 'PROGRAM_YEAR', 'METRIC', 'VALUE', 'SOURCE_FILE', 'SHEET'], order: 'PA, PROGRAM_YEAR' },
  programCost: { sql: () => ({ from: C.programCost, binds: [] }), cols: ['PROGRAM_ID', 'PROGRAM_YEAR', 'PA', 'PROGRAM_NAME', 'SEGMENT', 'CLAIMS', 'ADMIN_COSTS_OVERHEAD_AND_GA', 'ADMIN_COSTS_OTHER', 'MARKETING_OUTREACH', 'DI_ACTIVITY', 'EMV', 'INCENTIVES', 'FILED_TSB'], order: 'INCENTIVES DESC' },
  batch: { sql: () => ({ from: T.batch, binds: [] }), cols: ['BATCH_ID', 'LABEL', 'SOURCE_FILE', 'SOURCE_PERIOD', 'CLAIM_QUARTERS', 'N_ROWS', 'STATUS', 'LOADED_AT'], order: 'BATCH_ID' },
  rawClaim: { sql: (v) => ({ from: `(SELECT * FROM ${C.rawClaim} WHERE ? = '' OR BATCH_ID = ?)`, binds: [v ?? '', v ?? ''] }), cols: ['CLAIM_ID', 'BATCH_ID', 'PA', 'PROGRAM_ID', 'CLAIM_YEAR_QUARTER', 'MEASURE_ID', 'MEASURE_DESCRIPTION', 'MEASURE_SECTOR', 'CLIMATE_ZONE', 'NUMBER_OF_UNITS', 'UNIT_KWH_FIRST_BASELINE', 'NTGR_KWH', 'EUL_YEARS', 'TOTAL_SYSTEM_BENEFIT', 'TRC'], order: 'CLAIM_ID' },
  claim: { sql: (v) => ({ from: `(SELECT * FROM ${C.claim} WHERE ? = '' OR BATCH_ID = ?)`, binds: [v ?? '', v ?? ''] }), cols: ['CLAIM_ID', 'BATCH_ID', 'PROGRAM_YEAR', 'QUARTER', 'PA', 'PROGRAM_ID', 'SECTOR', 'SEGMENT', 'MEASURE_GROUP', 'NUM_UNITS', 'TSB', 'EXPENDITURE', 'TRC_COST', 'FY_NET_KWH'], order: 'CLAIM_ID' },
  measure: {
    sql: (v) => ({
      from: `(SELECT CLAIM_ID, BATCH_ID, PROGRAM_ID, IOU_AC_TERRITORY, MEASURE_ROW:MeasureID::VARCHAR MEASUREID, MEASURE_ROW:NumUnits::FLOAT NUMUNITS, MEASURE_ROW:UnitkWh1stBaseline::FLOAT UNITKWH1STBASELINE,
                     MEASURE_ROW:NTGRkWh::FLOAT NTGRKWH, MEASURE_ROW:EUL_Yrs::FLOAT EUL_YRS, MEASURE_ROW:AC_Elec_Impact_Profile::VARCHAR AC_ELEC_IMPACT_PROFILE, MEASURE_ROW:AC_Climate_Zone::VARCHAR AC_CLIMATE_ZONE,
                     PROGRAMCOST_ROW:AdminCostsOverheadAndGA::FLOAT WTD_ADMIN_GA FROM ${C.claimInput} WHERE ? = '' OR BATCH_ID = ?)`,
      binds: [v ?? '', v ?? ''],
    }),
    cols: ['CLAIM_ID', 'BATCH_ID', 'PROGRAM_ID', 'MEASUREID', 'NUMUNITS', 'UNITKWH1STBASELINE', 'NTGRKWH', 'EUL_YRS', 'AC_ELEC_IMPACT_PROFILE', 'AC_CLIMATE_ZONE', 'IOU_AC_TERRITORY', 'WTD_ADMIN_GA'],
    order: 'CLAIM_ID',
  },
  ztrm: { sql: () => ({ from: `(SELECT * EXCLUDE (PAS, TERRITORIES, ZONES) FROM ${C.ztrm})`, binds: [] }), cols: ['MEASURE_ID', 'CLIMATE_ZONE', 'MEAS_DESCRIPTION', 'NORM_UNIT', 'ELEC_SHAPE', 'UNIT_KWH', 'UNIT_THERM', 'UNIT_COST', 'NTGR_KWH', 'EUL_YRS', 'N_CLAIMS', 'TEMPLATE_CLAIM_ID'], order: 'N_CLAIMS DESC' },
  accElec: {
    sql: (v) => ({ from: `(SELECT * FROM ${ACC_TABLE[v ?? '2026'] ?? C.acc2026} WHERE "cost_test" = 'TRC' AND "year" = (SELECT MIN("year") FROM ${ACC_TABLE[v ?? '2026'] ?? C.acc2026} WHERE "year" >= 2024) AND "hour_of_year" BETWEEN 5497 AND 5520)`, binds: [] }),
    cols: ['iou', 'climate_zone', 'year', 'hour_of_year', 'month', 'day', 'hour', 'energy', 'generation_capacity', 'transmission', 'distribution', 'ghg_adder', 'total_avoided_cost'],
    order: '"iou", "climate_zone", "hour_of_year"',
  },
  accGas: { sql: () => ({ from: C.gas2026, binds: [] }), cols: ['PA', 'GS', 'GP', 'Qtr', 'Qac', 'Commodity', 'TD', 'Total'], order: '"PA", "GS", "GP", "Qac"' },
  profiles: { sql: () => ({ from: C.catalog, binds: [] }), cols: ['id', 'end_use_name', 'iou_ac_territory', 'target_sector', 'climate_zones', 'start_year', 'source_impact_type', 'hourly_source'], order: '"id"' },
  runParams: { sql: (v) => ({ from: `(SELECT * FROM ${C.runParams} WHERE ? = '' OR CET_VERSION = TRY_TO_NUMBER(?))`, binds: [v ?? '', v ?? ''] }), cols: ['PA', 'CET_VERSION', 'ACC_VERSION', 'AVOIDED_COST_VERSION', 'DISCOUNT_RATE_ANNUAL', 'DISCOUNT_RATE_QTR', 'BASE_YEAR', 'CO2_GAS', 'DISCOUNT_RATE_ANNUAL_SCT'], order: 'CET_VERSION DESC, PA' },
  release: { sql: () => ({ from: T.release, binds: [] }), cols: ['FILING_KIND', 'FROM_PERIOD', 'TO_PERIOD', 'CET_RELEASE', 'ACC_VERSION', 'CONFIRMED', 'SOURCE_NOTE'], order: 'FROM_PERIOD DESC' },
  combo: { sql: (v) => ({ from: `(SELECT * FROM ${C.combo} WHERE ACC_VERSION = ?)`, binds: [v ?? '2026'] }), cols: ['COMBO_ID', 'PROFILE_ID', 'PROFILE_MATCH', 'ACC_IOU', 'ACC_ZONE', 'ROUTE', 'ENERGY', 'GEN_CAPACITY', 'TRANSMISSION', 'DISTRIBUTION', 'GHG_ADDER', 'TOTAL', 'VALUE_SHARE_4_9PM', 'SOURCE'], order: 'TOTAL DESC NULLS LAST' },
  job: { sql: () => ({ from: `(SELECT * EXCLUDE (SETTINGS, INPUT_SHA256), SETTINGS::VARCHAR SETTINGS FROM ${C.job})`, binds: [] }), cols: ['JOB_ID', 'NAME', 'PURPOSE', 'CALCULATION', 'ACC_VERSION', 'MEASURES', 'STATUS', 'SETTINGS', 'CREATED_BY', 'CREATED_AT'], order: 'CREATED_AT DESC' },
  result: {
    sql: (v) => ({ from: `(SELECT JOB_ID, CE_INPUT_ID, PRG_ID, PA, CLAIM_YEAR, SECTOR, CLIMATE_ZONE, TSB, TRC_BEN, TRC_COST, PAC_COST, ELEC_BEN, GAS_BEN, FY_NET_KWH, LC_NET_KWH FROM ${C.result} WHERE ? = '' OR JOB_ID = ?)`, binds: [v ?? '', v ?? ''] }),
    cols: ['JOB_ID', 'CE_INPUT_ID', 'PRG_ID', 'PA', 'CLAIM_YEAR', 'SECTOR', 'CLIMATE_ZONE', 'TSB', 'TRC_BEN', 'TRC_COST', 'PAC_COST', 'ELEC_BEN', 'GAS_BEN', 'FY_NET_KWH', 'LC_NET_KWH'],
    order: 'JOB_ID DESC, CE_INPUT_ID',
  },
  summary: { sql: () => ({ from: `(SELECT * FROM ${T.summary} WHERE JOB_ID IN (SELECT JOB_ID FROM ${C.job} WHERE PURPOSE LIKE 'cedars%'))`, binds: [] }), cols: ['JOB_ID', 'RUN_ACC', 'GROUP_KIND', 'GROUP_VALUE', 'METRIC', 'VALUE'], order: 'JOB_ID DESC, GROUP_KIND, METRIC' },
  hourly: { sql: (v) => ({ from: `(SELECT * FROM ${C.hourly} WHERE (? = '' OR JOB_ID = ?) AND HOUR_OF_YEAR BETWEEN 5497 AND 5520)`, binds: [v ?? '', v ?? ''] }), cols: ['JOB_ID', 'RUN_ACC', 'CAL_YEAR', 'SPLIT_KIND', 'CATEGORY', 'HOUR_OF_YEAR', 'NET_KWH', 'AVOIDED_USD'], order: 'JOB_ID DESC, SPLIT_KIND, CATEGORY, HOUR_OF_YEAR' },
  trace: { sql: () => ({ from: `(SELECT JOB_ID, CLAIM_ID, PRICED_ID, RUN_ACC, RECONCILES, CREATED_AT FROM ${C.trace})`, binds: [] }), cols: ['JOB_ID', 'CLAIM_ID', 'PRICED_ID', 'RUN_ACC', 'RECONCILES', 'CREATED_AT'], order: 'CREATED_AT DESC' },
  checks: { sql: () => ({ from: `(SELECT * FROM ${C.check} WHERE JOB_ID IN (SELECT JOB_ID FROM ${C.job} WHERE PURPOSE LIKE 'cedars%'))`, binds: [] }), cols: ['JOB_ID', 'CHECK_NAME', 'EXPECTED', 'ACTUAL', 'PASSED', 'DETAIL'], order: 'JOB_ID DESC, CHECK_NAME' },
};

const quote = (c: string) => (/^[A-Z0-9_]+$/.test(c) ? c : `"${c}"`);

export async function entityRows(entity: string, version: string | null, search: string, limit: number) {
  const spec = ROWS[entity];
  if (!spec) return null;
  const { from, binds } = spec.sql(version);
  const cols = spec.cols.map(quote);
  const text = `CONCAT_WS('|', ${cols.map((c) => `COALESCE(TO_VARCHAR(${c}), '')`).join(', ')})`;
  const r = await rows(
    `SELECT ${cols.map((c, i) => `${c} AS "${spec.cols[i]}"`).join(', ')}, COUNT(*) OVER () AS "__N"
       FROM ${from} t WHERE ? = '' OR ${text} ILIKE ? ORDER BY ${spec.order} LIMIT ${Math.max(1, Math.min(400, limit))}`,
    [...binds, search, `%${search}%`],
  );
  return { cols: spec.cols, rows: r.map(({ __N, ...rest }) => rest), matching: r.length ? n(r[0].__N) : 0 };
}

// ---------------------------------------------------------------- link checks
type Check = { sql: string; text: (r: Record<string, unknown>) => { ok: boolean; text: string } };
/** One integrity check per link of the model; each returns one row. */
const CHECKS: Record<string, Check> = {
  'pa-program': {
    sql: `SELECT COUNT(DISTINCT PROGRAM_ID) N, COUNT(DISTINCT IFF(PA IS NULL, PROGRAM_ID, NULL)) BAD FROM ${C.claim}`,
    text: (r) => ({ ok: n(r.BAD) === 0, text: `${n(r.N).toLocaleString()} programs in the loaded claims; ${n(r.BAD)} without a PA.` }),
  },
  'program-rawClaim': {
    sql: `SELECT COUNT(*) N, COUNT_IF(p.PROGRAM_ID IS NULL) BAD, COUNT(DISTINCT IFF(p.PROGRAM_ID IS NULL, c.PROGRAM_ID, NULL)) BADP
            FROM ${C.claim} c LEFT JOIN (SELECT DISTINCT PROGRAM_ID FROM ${T.cycle}) p ON p.PROGRAM_ID = c.PROGRAM_ID`,
    text: (r) => ({ ok: n(r.BAD) === 0, text: `${n(r.N).toLocaleString()} claims checked: ${n(r.BAD).toLocaleString()} (from ${n(r.BADP)} programs) name a program with no 2024-2027 budget filed.` }),
  },
  'program-budget': {
    sql: `SELECT COUNT(DISTINCT PROGRAM_ID) N, COUNT(DISTINCT IFF(LEVEL = 'PROGRAM', PROGRAM_ID, NULL)) P FROM ${T.budget}`,
    text: (r) => ({ ok: true, text: `${n(r.P).toLocaleString()} programs have program-level budget values filed.` }),
  },
  'program-programCost': {
    sql: `SELECT COUNT(*) N, COUNT_IF(INCENTIVES > 0) INC, COUNT_IF(ADMIN_COSTS_OVERHEAD_AND_GA + ADMIN_COSTS_OTHER + MARKETING_OUTREACH + DI_ACTIVITY + EMV = 0) ZERO FROM ${C.programCost}`,
    text: (r) => ({ ok: true, text: `${n(r.N).toLocaleString()} program-years on record; ${n(r.ZERO).toLocaleString()} have no admin, marketing, DI or EM&V costs on their claims.` }),
  },
  'batch-rawClaim': {
    sql: `SELECT COUNT(*) N, COUNT_IF(b.BATCH_ID IS NULL) BAD FROM ${C.rawClaim} c LEFT JOIN ${T.batch} b ON b.BATCH_ID = c.BATCH_ID`,
    text: (r) => ({ ok: n(r.BAD) === 0, text: `${n(r.N).toLocaleString()} loaded claims: every one belongs to a batch${n(r.BAD) ? ` except ${n(r.BAD)}` : ''}.` }),
  },
  'rawClaim-claim': {
    sql: `SELECT (SELECT COUNT(*) FROM ${C.rawClaim}) R, (SELECT COUNT(*) FROM ${C.claim}) C`,
    text: (r) => ({ ok: n(r.R) === n(r.C), text: `${n(r.R).toLocaleString()} raw claims, ${n(r.C).toLocaleString()} standardized: ${n(r.R) === n(r.C) ? 'one to one' : 'out of step: rebuild (03)'}.` }),
  },
  'rawClaim-measure': {
    sql: `SELECT COUNT(*) N, COUNT_IF(MEASURE_ROW:IOU_AC_Territory IS NULL) NT, COUNT_IF(MEASURE_ROW:AC_Elec_Impact_Profile IS NULL) NS FROM ${C.claimInput}`,
    text: (r) => ({ ok: n(r.NT) === 0, text: `${n(r.N).toLocaleString()} claims mapped to ReCET Measure rows; ${n(r.NT)} without an avoided-cost territory, ${n(r.NS).toLocaleString()} without an electric load shape.` }),
  },
  'ztrm-measure': {
    sql: `SELECT COUNT(*) N, COUNT_IF(z.MEASURE_ID IS NOT NULL) HIT FROM ${C.rawClaim} c LEFT JOIN (SELECT MEASURE_ID FROM ${C.ztrm} WHERE CLIMATE_ZONE = 'ALL') z ON z.MEASURE_ID = c.MEASURE_ID`,
    text: (r) => ({ ok: true, text: `${((n(r.HIT) / Math.max(1, n(r.N))) * 100).toFixed(1)}% of loaded claims have their measure in zTRM (${n(r.HIT).toLocaleString()} of ${n(r.N).toLocaleString()}); the rest have no Measure ID or a customer sector zTRM leaves out.` }),
  },
  'ztrm-template': {
    sql: `SELECT COUNT(*) N, COUNT_IF(c.CLAIM_ID IS NULL) BAD FROM ${C.ztrm} z LEFT JOIN ${C.rawClaim} c ON c.CLAIM_ID = z.TEMPLATE_CLAIM_ID WHERE z.CLIMATE_ZONE = 'ALL'`,
    text: (r) => ({ ok: n(r.BAD) === 0, text: `${n(r.N).toLocaleString()} zTRM measures; ${n(r.BAD)} have a template claim that is no longer loaded.` }),
  },
  'measure-profiles': {
    sql: `SELECT COUNT(*) N, COUNT_IF(PROFILE_MATCH = 'none') NONE, COUNT_IF(PROFILE_MATCH = 'sector-loose') LOOSE FROM ${C.combo} WHERE ACC_VERSION = '2026'`,
    text: (r) => ({ ok: n(r.NONE) === 0, text: `${n(r.N).toLocaleString()} shape x territory x sector x zone routes used by claims: ${n(r.NONE)} have no ReCET hourly profile (their kWh go unshaped), ${n(r.LOOSE)} match only loosely on sector.` }),
  },
  'measure-accElec': {
    sql: `SELECT COUNT(*) N, COUNT_IF(ROUTE = 'native') NAT, COUNT_IF(ROUTE = 'stand-in') ST, COUNT_IF(ROUTE = 'blended') BL FROM ${C.combo} WHERE ACC_VERSION = '2026'`,
    text: (r) => ({ ok: true, text: `Of ${n(r.N).toLocaleString()} routes: ${n(r.NAT)} on the zone's own ACC rows, ${n(r.ST)} on a documented stand-in zone, ${n(r.BL)} on the utility's mean (zone not in its ACC, e.g. a System zone).` }),
  },
  'measure-accGas': {
    sql: `SELECT COUNT(*) N, COUNT_IF(UNIT_THERM_FIRST_BASELINE <> 0) G, COUNT(DISTINCT GAS_SAVINGS_PROFILE) P FROM ${C.rawClaim}`,
    text: (r) => ({ ok: true, text: `${n(r.G).toLocaleString()} claims save or add gas, on ${n(r.P)} gas profiles.` }),
  },
  'accElec-combo': {
    sql: `SELECT ACC_VERSION, COUNT(*) N, COUNT_IF(TOTAL IS NULL) NV FROM ${C.combo} GROUP BY 1 ORDER BY 1 DESC`,
    text: (r) => ({ ok: true, text: `${r.ACC_VERSION} ACC: ${n(r.N).toLocaleString()} combos built, ${n(r.NV)} with no hourly profile to price.` }),
  },
  'profiles-combo': {
    sql: `SELECT COUNT(DISTINCT PROFILE_ID) P, COUNT(*) N FROM ${C.combo} WHERE ACC_VERSION = '2026' AND PROFILE_ID IS NOT NULL`,
    text: (r) => ({ ok: true, text: `${n(r.N).toLocaleString()} combos reuse ${n(r.P)} distinct ReCET impact profiles.` }),
  },
  'runParams-job': {
    sql: `SELECT COUNT(DISTINCT c.PA) N, COUNT(DISTINCT IFF(p.PA IS NULL, c.PA, NULL)) BAD, LISTAGG(DISTINCT IFF(p.PA IS NULL, c.PA, NULL), ', ') L
            FROM ${C.claim} c LEFT JOIN (SELECT PA FROM ${C.runParams} WHERE CET_VERSION = 2027) p ON p.PA = c.PA`,
    text: (r) => ({ ok: true, text: `On the 2026 ACC (CET version 2027) ReCET has discount rates for the IOUs only; ${n(r.BAD)} of ${n(r.N)} PAs (${r.L}) are costed on SCE's, as CEDARS passes them to CET.` }),
  },
  'release-rawClaim': {
    sql: `SELECT COUNT(DISTINCT c.CLAIM_YEAR_QUARTER) N, COUNT(DISTINCT IFF(r.FROM_PERIOD IS NULL, c.CLAIM_YEAR_QUARTER, NULL)) BAD, COUNT_IF(r.CONFIRMED) CF
            FROM ${C.rawClaim} c LEFT JOIN ${T.release} r ON r.FILING_KIND = 'claims' AND r.FROM_PERIOD = c.CLAIM_YEAR_QUARTER`,
    text: (r) => ({ ok: n(r.BAD) === 0, text: `${n(r.N)} claim quarters loaded; ${n(r.BAD)} have no CET release on record (the releases are seeded by rule, not yet confirmed by Energy Division).` }),
  },
  'measure-job': {
    sql: `SELECT COUNT(DISTINCT JOB_ID) J, COUNT(*) N FROM ${C.jobInput} WHERE JOB_ID IN (SELECT JOB_ID FROM ${C.job} WHERE PURPOSE LIKE 'cedars%') AND KIND = 'measure'`,
    text: (r) => ({ ok: true, text: `${n(r.J)} CEDARS ReCET jobs froze ${n(r.N).toLocaleString()} Measure rows; a job's inputs never change after it is queued.` }),
  },
  'programCost-job': {
    sql: `SELECT COUNT(*) N FROM ${C.jobInput} WHERE JOB_ID IN (SELECT JOB_ID FROM ${C.job} WHERE PURPOSE LIKE 'cedars%') AND KIND = 'programcost'`,
    text: (r) => ({ ok: true, text: `${n(r.N).toLocaleString()} ProgramCost rows frozen with CEDARS jobs.` }),
  },
  'job-result': {
    sql: `SELECT COUNT(*) J, COUNT_IF(j.STATUS = 'SUCCEEDED') OK, SUM(IFF(j.STATUS = 'SUCCEEDED' AND r.N IS NULL, 1, 0)) EMPTY
            FROM ${C.job} j LEFT JOIN (SELECT JOB_ID, COUNT(*) N FROM ${C.result} GROUP BY 1) r ON r.JOB_ID = j.JOB_ID WHERE j.PURPOSE LIKE 'cedars%'`,
    text: (r) => ({ ok: n(r.EMPTY) === 0, text: `${n(r.J)} CEDARS jobs, ${n(r.OK)} succeeded; ${n(r.EMPTY)} succeeded with no result rows.` }),
  },
  'result-summary': {
    sql: `SELECT COUNT(DISTINCT JOB_ID) J, COUNT(*) N FROM ${T.summary} WHERE JOB_ID IN (SELECT JOB_ID FROM ${C.job} WHERE PURPOSE LIKE 'cedars%')`,
    text: (r) => ({ ok: true, text: `${n(r.N).toLocaleString()} portfolio summary values over ${n(r.J)} jobs; each job's measure rows sum to its portfolio row (the tsb_sum and <metric>_sum checks).` }),
  },
  'result-hourly': {
    sql: `SELECT COUNT(DISTINCT JOB_ID) J, COUNT(*) N FROM ${C.hourly} WHERE JOB_ID IN (SELECT JOB_ID FROM ${C.job} WHERE PURPOSE LIKE 'cedars%')`,
    text: (r) => ({ ok: true, text: `${n(r.N).toLocaleString()} hourly rows for ${n(r.J)} sandbox jobs (8,760 per split category).` }),
  },
  'job-trace': {
    sql: `SELECT COUNT(*) N, COUNT_IF(RECONCILES) OK FROM ${C.trace} WHERE JOB_ID IN (SELECT JOB_ID FROM ${C.job} WHERE PURPOSE LIKE 'cedars%')`,
    text: (r) => ({ ok: n(r.N) === n(r.OK), text: `${n(r.N)} traced claims; ${n(r.OK)} reconcile with ReCET's own lifetime values to the cent.` }),
  },
  'job-checks': {
    sql: `SELECT COUNT(*) N, COUNT_IF(NOT PASSED) BAD FROM ${C.check} WHERE JOB_ID IN (SELECT JOB_ID FROM ${C.job} WHERE PURPOSE LIKE 'cedars%')`,
    text: (r) => ({ ok: n(r.BAD) === 0, text: `${n(r.N).toLocaleString()} self-checks on CEDARS jobs; ${n(r.BAD)} failed.` }),
  },
};
export const LINK_IDS = Object.keys(CHECKS);

export async function linkCheck(id: string) {
  const c = CHECKS[id];
  if (!c) return null;
  const r = await rows(c.sql);
  return r.map((x) => c.text(x));
}

// ---------------------------------------------------------------- compare versions
export async function compare(entity: string, a: string, b: string) {
  if (entity === 'combo' && ['2024', '2026'].includes(a) && ['2024', '2026'].includes(b)) {
    const r = await rows(
      `SELECT COALESCE(x.COMBO_ID, y.COMBO_ID) K, x.TOTAL A, y.TOTAL B, x.GEN_CAPACITY GA, y.GEN_CAPACITY GB, x.VALUE_SHARE_4_9PM SA, y.VALUE_SHARE_4_9PM SB
         FROM (SELECT * FROM ${C.combo} WHERE ACC_VERSION = ?) x FULL JOIN (SELECT * FROM ${C.combo} WHERE ACC_VERSION = ?) y ON x.COMBO_ID = y.COMBO_ID
        ORDER BY ABS(COALESCE(y.TOTAL, 0) - COALESCE(x.TOTAL, 0)) DESC NULLS LAST LIMIT 200`,
      [a, b],
    );
    return { key: 'COMBO_ID', cols: ['TOTAL ($/kWh)', 'GEN_CAPACITY', 'VALUE_SHARE_4_9PM'], rows: r.map((x) => ({ key: String(x.K), a: [nOrNull(x.A), nOrNull(x.GA), nOrNull(x.SA)], b: [nOrNull(x.B), nOrNull(x.GB), nOrNull(x.SB)] })) };
  }
  if (entity === 'accElec' && a in ACC_TABLE && b in ACC_TABLE) {
    const part = (t: string) => `SELECT "iou" || ' ' || "climate_zone" K, AVG("total_avoided_cost") TOT, AVG("generation_capacity") GC, AVG("energy") EN
                                  FROM ${t} WHERE "cost_test" = 'TRC' AND "year" = (SELECT MIN("year") FROM ${t} WHERE "year" >= 2026) GROUP BY 1`;
    const r = await rows(
      `SELECT COALESCE(x.K, y.K) K, x.TOT A, y.TOT B, x.GC GA, y.GC GB, x.EN EA, y.EN EB FROM (${part(ACC_TABLE[a])}) x FULL JOIN (${part(ACC_TABLE[b])}) y ON x.K = y.K ORDER BY 1`,
    );
    return { key: 'IOU and zone (first year from 2026, mean $/MWh)', cols: ['total_avoided_cost', 'generation_capacity', 'energy'], rows: r.map((x) => ({ key: String(x.K), a: [nOrNull(x.A), nOrNull(x.GA), nOrNull(x.EA)], b: [nOrNull(x.B), nOrNull(x.GB), nOrNull(x.EB)] })) };
  }
  if (entity === 'runParams' && /^\d{4}$/.test(a) && /^\d{4}$/.test(b)) {
    const r = await rows(
      `SELECT COALESCE(x.PA, y.PA) K, x.DISCOUNT_RATE_ANNUAL A, y.DISCOUNT_RATE_ANNUAL B, x.BASE_YEAR BA, y.BASE_YEAR BB, x.CO2_GAS CA, y.CO2_GAS CB
         FROM (SELECT * FROM ${C.runParams} WHERE CET_VERSION = ?) x FULL JOIN (SELECT * FROM ${C.runParams} WHERE CET_VERSION = ?) y ON x.PA = y.PA ORDER BY 1`,
      [Number(a), Number(b)],
    );
    return { key: 'PA', cols: ['DISCOUNT_RATE_ANNUAL', 'BASE_YEAR', 'CO2_GAS'], rows: r.map((x) => ({ key: String(x.K), a: [nOrNull(x.A), nOrNull(x.BA), nOrNull(x.CA)], b: [nOrNull(x.B), nOrNull(x.BB), nOrNull(x.CB)] })) };
  }
  if (['rawClaim', 'claim', 'measure'].includes(entity) && /^[\w.-]{1,40}$/.test(a) && /^[\w.-]{1,40}$/.test(b)) {
    const r = await rows(
      `SELECT PA K, SUM(IFF(BATCH_ID = ?, 1, 0)) A, SUM(IFF(BATCH_ID = ?, 1, 0)) B, SUM(IFF(BATCH_ID = ?, TSB, 0)) TA, SUM(IFF(BATCH_ID = ?, TSB, 0)) TB,
              SUM(IFF(BATCH_ID = ?, FY_NET_KWH, 0)) KA, SUM(IFF(BATCH_ID = ?, FY_NET_KWH, 0)) KB
         FROM ${C.claim} WHERE BATCH_ID IN (?, ?) GROUP BY 1 ORDER BY 1`,
      [a, b, a, b, a, b, a, b],
    );
    return { key: 'PA', cols: ['claims', 'TSB', 'first-year net kWh'], rows: r.map((x) => ({ key: String(x.K), a: [n(x.A), n(x.TA), n(x.KA)], b: [n(x.B), n(x.TB), n(x.KB)] })) };
  }
  return null;
}

// ---------------------------------------------------------------- traced claims
export async function traceList() {
  const r = await rows(
    `SELECT e.CLAIM_ID, e.JOB_ID, e.LABEL, e.KIND, e.ORDINAL, j.STATUS, j.ACC_VERSION, t.RECONCILES, TO_VARCHAR(e.CREATED_AT, ${TS}) AT
       FROM ${C.example} e JOIN ${C.job} j ON j.JOB_ID = e.JOB_ID LEFT JOIN ${C.trace} t ON t.JOB_ID = e.JOB_ID AND t.CLAIM_ID = e.CLAIM_ID
      QUALIFY ROW_NUMBER() OVER (PARTITION BY e.CLAIM_ID ORDER BY IFF(j.STATUS = 'SUCCEEDED', 0, 1), e.CREATED_AT DESC) = 1
      ORDER BY IFF(e.KIND = 'seeded', 0, 1), e.ORDINAL, e.CREATED_AT DESC LIMIT 40`,
  );
  return r.map((x) => ({
    claimId: String(x.CLAIM_ID), jobId: String(x.JOB_ID), label: String(x.LABEL ?? x.CLAIM_ID), kind: String(x.KIND), status: String(x.STATUS),
    acc: String(x.ACC_VERSION), reconciles: x.RECONCILES === null || x.RECONCILES === undefined ? null : String(x.RECONCILES) === 'true', at: String(x.AT ?? ''),
  }));
}

/** Queue a traced ReCET job for one loaded claim (sql/06 CEDARS_PROTO_CET_QUEUE_TRACE) and start it detached. */
export async function queueTrace(claimId: string, label: string) {
  const res = await snowflake.query<Record<string, unknown>>(`CALL ${DB}.CEDARS_PROTO_CET_QUEUE_TRACE(?, ?, 'on_demand', 50)`, { binds: [claimId, label.slice(0, 200)], format: 'native' });
  const v = Object.values(res.rows[0] ?? {})[0];
  const out = (typeof v === 'string' ? JSON.parse(v) : v) as { ok: boolean; error?: string; job_id?: string; acc?: string };
  if (!out.ok || !out.job_id) return out;
  const ref = await snowflake.submitDetached(`CALL ${DB}.EEOPS_BCA_RUN_JOB(?)`, { binds: [out.job_id], executionTimeoutMs: 3_600_000 });
  await snowflake.query(`UPDATE ${C.job} SET QUERY_ID = ? WHERE JOB_ID = ?`, { binds: [ref.queryId, out.job_id] });
  return out;
}

const RAW_COLS = [
  'CLAIM_ID', 'BATCH_ID', 'LOADED_AT', 'PA', 'PROGRAM_ID', 'PROGRAM_NAME', 'CLAIM_YEAR_QUARTER', 'MEASURE_ID', 'MEASURE_DESCRIPTION', 'MEASURE_SECTOR', 'BUILDING_TYPE',
  'CLIMATE_ZONE', 'IOU_AC_TERRITORY', 'TARGET_SECTOR', 'MEASURE_ELECTRIC_END_USE_SHAPE', 'GAS_SAVINGS_PROFILE', 'NUMBER_OF_UNITS', 'NORMALIZING_UNIT',
  'UNIT_KWH_FIRST_BASELINE', 'UNIT_THERM_FIRST_BASELINE', 'UNIT_GROSS_MEASURE_COST_FIRST_BASELINE', 'UNIT_END_USER_REBATE', 'NTGR_KWH', 'NTGR_THERM', 'EUL_YEARS', 'RUL_YEARS',
  'INSTALLATION_RATE_KWH', 'REALIZATION_RATE_KWH', 'TOTAL_SYSTEM_BENEFIT', 'ELECTRIC_BENEFITS', 'GAS_BENEFITS', 'TRC_COST', 'PAC_COST', 'TRC', 'PAC',
  'FIRST_YEAR_NET_KWH', 'LIFECYCLE_NET_KWH', 'FIRST_YEAR_NET_THERM', 'WEIGHTED_PROGRAM_COST',
];
const RESULT_KEYS = [
  'NumUnits', 'InstallationRatekWh', 'RealizationRatekWh', 'NTGRkWh', 'NTGRTherm', 'EUL_Yrs', 'RUL_Yrs', 'FirstYearGrossKWh', 'FirstYearNetKWh', 'AnnualGrossKWh', 'AnnualNetKWh',
  'LifecycleGrossKWh', 'LifecycleNetKWh', 'FirstYearGrossThm', 'FirstYearNetThm', 'AnnualNetThm', 'LifecycleNetThm', 'AC_Net_kWh_1st_Baseline', 'AC_Net_Therms_1st_Baseline',
  'ElecBen', 'ElecSupplyCost', 'GasBen', 'GasSupplyCost', 'OtherBen', 'TotalSystemBenefit', 'RebatesandIncentsPV', 'GrossMeasCostPV', 'GrossParticipantCostPV',
  'ExcessIncentivesPV', 'NetParticipantCostPV', 'NetParticipantCostAdjustedPV', 'MarkEffectPlusExcessIncPV', 'WeightedBenefits', 'WeightedProgramCost',
  'WtdAdminCostsOverheadAndGA', 'WtdAdminCostsOther', 'WtdMarketingOutreach', 'WtdDIActivity', 'WtdDIInstallation', 'WtdDIHardwareAndMaterials', 'WtdDIRebateAndInspection',
  'WtdEMV', 'TRCBen', 'TRCCost', 'TRCCostNoAdmin', 'TRCRatio', 'PACBen', 'PACCost', 'PACRatio', 'RIMBen', 'RIMCost', 'RIMRatio', 'ElecPricingStatus', 'GasPricingStatus',
  'ProfileSource', 'Used_ACCVersion', 'Used_Year', 'Used_Quarter', 'Used_CostTestSet', 'Fuel_Sub_Flag', 'FirstYearNetElecCO2', 'LifecycleNetElecCO2',
];

/** Everything the 12 ETL steps show for one traced claim, from the job's own tables. */
export async function traceDetail(claimId: string, jobId?: string | null) {
  const [ex] = await rows(
    `SELECT e.JOB_ID, e.LABEL FROM ${C.example} e JOIN ${C.job} j ON j.JOB_ID = e.JOB_ID AND j.STATUS = 'SUCCEEDED'
      WHERE e.CLAIM_ID = ? AND (? = '' OR e.JOB_ID = ?) ORDER BY e.CREATED_AT DESC LIMIT 1`,
    [claimId, jobId ?? '', jobId ?? ''],
  );
  if (!ex) return null;
  const job = String(ex.JOB_ID);
  if (!JOB_RE.test(job)) return null;
  const [raw, input, result, trace, qtr, benefit, gasm, checks, findings, receipt, files, jobRow, run] = await Promise.all([
    rows(`SELECT ${RAW_COLS.join(', ')} FROM ${C.rawClaim} WHERE CLAIM_ID = ?`, [claimId]),
    rows(`SELECT KIND, ROW_NO, ROW_DATA::VARCHAR R FROM ${C.jobInput} WHERE JOB_ID = ? AND (KIND = 'programcost' OR ROW_DATA:CEInputID::VARCHAR = ? OR SPLIT_PART(ROW_DATA:PrgID::VARCHAR, '~', 2) = ?) ORDER BY KIND, ROW_NO LIMIT 4`, [job, claimId, claimId]),
    rows(`SELECT ROW_DATA::VARCHAR R, TSB, TRC_BEN, TRC_COST, PAC_COST FROM ${C.result} WHERE JOB_ID = ? AND (CE_INPUT_ID = ? OR SPLIT_PART(CE_INPUT_ID, '~', 1) = ?) LIMIT 1`, [job, claimId, claimId]),
    rows(`SELECT META::VARCHAR M, CHECKS::VARCHAR C, RECONCILES, RUN_ACC, PRICED_ID FROM ${C.trace} WHERE JOB_ID = ? AND CLAIM_ID = ?`, [job, claimId]),
    rows(`SELECT STREAM, COST_TEST, PART, K, CAL_YEAR, QUARTER, ACC_YEAR, WEIGHT, SHARE_1ST, QTY, DISCOUNT, U, VALUE FROM ${C.traceQtr} WHERE JOB_ID = ? AND CLAIM_ID = ? ORDER BY STREAM, COST_TEST, PART, K LIMIT 1200`, [job, claimId]),
    rows(`SELECT FUEL, COMPONENT, SUM(USD) USD, SUM(USD_PV) PV FROM ${C.traceBenefit} WHERE JOB_ID = ? AND CLAIM_ID = ? GROUP BY 1, 2 ORDER BY 1, 4 DESC`, [job, claimId]),
    rows(`SELECT ACC_YEAR, MONTH, SHARE, PRICE, COMPONENTS::VARCHAR C FROM ${C.traceGas} WHERE JOB_ID = ? AND CLAIM_ID = ? ORDER BY 1, 2 LIMIT 24`, [job, claimId]),
    rows(`SELECT CHECK_NAME, PASSED, EXPECTED, ACTUAL, DETAIL FROM ${C.check} WHERE JOB_ID = ? ORDER BY CHECK_NAME`, [job]),
    rows(`SELECT SOURCE, SEVERITY, RULE_ID, ROWS_HIT, MESSAGE FROM ${C.finding} WHERE JOB_ID = ? ORDER BY ORDINAL LIMIT 40`, [job]),
    rows(`SELECT ENGINE_RELEASE, ZIP_SHA256, ADAPTER_SHA256, REFERENCE::VARCHAR REF, PACKAGES::VARCHAR P, RUN_SETTINGS::VARCHAR S, BACKEND::VARCHAR B, PINS_MATCH, SECONDS, TO_VARCHAR(LOADED_AT, ${TS}) AT FROM ${C.receipt} WHERE JOB_ID = ?`, [job]),
    rows(`SELECT NAME, BYTES, SHA256 FROM ${T.file} WHERE JOB_ID = ? ORDER BY NAME LIMIT 30`, [job]),
    rows(`SELECT JOB_ID, NAME, PURPOSE, CALCULATION, ACC_VERSION, ENGINE_RELEASE, SETTINGS::VARCHAR S, MEASURES, STATUS, TO_VARCHAR(CREATED_AT, ${TS}) CA, TO_VARCHAR(FINISHED_AT, ${TS}) FA, CREATED_BY FROM ${C.job} WHERE JOB_ID = ?`, [job]),
    rows(`SELECT MODE, PROGRAM_NAME FROM ${C.run} WHERE RUN_ID = ?`, [job]),
  ]);
  const t = trace[0];
  const meta = t ? (JSON.parse(String(t.M ?? '{}')) as Record<string, unknown>) : null;
  type Part = { stream: string; test: string; part: number; shape_id?: number; zone?: string; acc_years?: number[]; terms?: { iou: string; cz: string; acc: string; test: string }[] };
  const elec = ((meta?.parts as Part[] | undefined) ?? []).find((p) => p.stream === 'elec' && p.test === 'TRC');
  // the hourly lookup for one summer weekday (Aug 19 on the ACC calendar: hours 5497-5520) and the shape's share by month, first ACC year
  // the first ACC year the claim's life priced (the trace stores one 8,760 per ACC year used)
  const [fa] = elec ? await rows<{ Y: string }>(`SELECT MIN(ACC_YEAR) Y FROM ${C.traceHourly} WHERE JOB_ID = ? AND CLAIM_ID = ? AND PART = 0`, [job, claimId]) : [];
  const firstAcc = fa?.Y ? n(fa.Y) : null;
  const [day, months] = elec
    ? await Promise.all([
        rows(`SELECT HOUR_OF_YEAR H, SHAPE, PRICE, PRICE_TD FROM ${C.traceHourly} WHERE JOB_ID = ? AND CLAIM_ID = ? AND PART = 0 AND ACC_YEAR = ? AND HOUR_OF_YEAR BETWEEN 5497 AND 5520 ORDER BY 1`, [job, claimId, firstAcc ?? 0]),
        rows(
          `SELECT MONTH(DATEADD('hour', HOUR_OF_YEAR - 1, '2018-01-01'::TIMESTAMP_NTZ)) M, SUM(SHAPE) S, SUM(SHAPE * PRICE) SP, COUNT(*) N FROM ${C.traceHourly}
            WHERE JOB_ID = ? AND CLAIM_ID = ? AND PART = 0 AND ACC_YEAR = ? GROUP BY 1 ORDER BY 1`,
          [job, claimId, firstAcc ?? 0],
        ),
      ])
    : [[], []];
  const combo = raw[0]
    ? await rows(
        `SELECT ACC_VERSION, COMBO_ID, PROFILE_ID, PROFILE_MATCH, PROFILE_ZONE, ACC_IOU, ACC_ZONE, ROUTE, ACC_YEAR, ENERGY, LOSSES, ANCILLARY, GEN_CAPACITY, TRANSMISSION, DISTRIBUTION,
                GHG_CAP, GHG_ADDER, GHG_REBALANCING, METHANE, AIR_QUALITY, TOTAL, KWH_SHARE_4_9PM, VALUE_SHARE_4_9PM, PEAK_HOUR, SOURCE
           FROM ${C.combo} WHERE IOU_AC_TERRITORY = ? AND CLIMATE_ZONE = ? AND TARGET_SECTOR = COALESCE(?, '-') AND SHAPE = ? ORDER BY ACC_VERSION DESC`,
        [String(raw[0].IOU_AC_TERRITORY ?? ''), String(raw[0].CLIMATE_ZONE ?? ''), raw[0].TARGET_SECTOR ? String(raw[0].TARGET_SECTOR) : '-', String(raw[0].MEASURE_ELECTRIC_END_USE_SHAPE ?? '')],
      )
    : [];
  const res = result[0] ? (JSON.parse(String(result[0].R)) as Record<string, unknown>) : null;
  const pick = (o: Record<string, unknown> | null, keys: string[]) => (o ? Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]])) : null);
  const rec = receipt[0];
  return {
    claimId,
    label: String(ex.LABEL ?? claimId),
    job: jobRow[0] ? { ...jobRow[0], SETTINGS: JSON.parse(String(jobRow[0].S ?? '{}')) } : null,
    sandbox: run[0] ? { mode: String(run[0].MODE), program: String(run[0].PROGRAM_NAME) } : null,
    raw: raw[0] ?? null,
    measureRow: input.filter((i) => i.KIND === 'measure').map((i) => JSON.parse(String(i.R)))[0] ?? null,
    programCostRow: input.filter((i) => i.KIND === 'programcost').map((i) => JSON.parse(String(i.R)))[0] ?? null,
    result: pick(res, RESULT_KEYS),
    components: res ? Object.fromEntries(Object.entries(res).filter(([k]) => /^(Elec|Gas)Value_/.test(k))) : {},
    trace: t ? { meta, checks: JSON.parse(String(t.C ?? '[]')), reconciles: String(t.RECONCILES) === 'true', acc: String(t.RUN_ACC ?? ''), pricedId: String(t.PRICED_ID ?? '') } : null,
    quarters: qtr,
    benefit,
    gasMonths: gasm.map((g) => ({ ...g, C: JSON.parse(String(g.C ?? '{}')) })),
    day,
    months,
    firstAcc,
    combo,
    checks,
    findings,
    receipt: rec
      ? {
          engine: rec.ENGINE_RELEASE, zip: rec.ZIP_SHA256, adapter: rec.ADAPTER_SHA256, pinsMatch: String(rec.PINS_MATCH) === 'true', seconds: nOrNull(rec.SECONDS), at: rec.AT,
          reference: JSON.parse(String(rec.REF ?? '[]')), packages: JSON.parse(String(rec.P ?? '{}')), settings: JSON.parse(String(rec.S ?? '{}')), backend: JSON.parse(String(rec.B ?? '{}')),
        }
      : null,
    files,
  };
}

/** Loaded claims matching filters (the follow-one-claim search). */
export async function searchClaims(f: { text?: string; pa?: string; fuelSub?: boolean; zone?: string; year?: number; gasOnly?: boolean }) {
  const where: string[] = ['NUMBER_OF_UNITS > 0', "MEASURE_ELECTRIC_END_USE_SHAPE IS NOT NULL", "CLAIM_ID NOT LIKE '%\\\\_SW-%' ESCAPE '\\\\'"];
  const binds: (string | number)[] = [];
  if (f.text) {
    where.push('(CLAIM_ID ILIKE ? OR MEASURE_DESCRIPTION ILIKE ? OR MEASURE_ID ILIKE ? OR PROGRAM_NAME ILIKE ?)');
    binds.push(`%${f.text}%`, `%${f.text}%`, `%${f.text}%`, `%${f.text}%`);
  }
  if (f.pa) {
    where.push('PA = ?');
    binds.push(f.pa);
  }
  if (f.zone) {
    where.push('TO_VARCHAR(CLIMATE_ZONE) = ?');
    binds.push(f.zone);
  }
  if (f.year) {
    where.push('YEAR = ?');
    binds.push(f.year);
  }
  if (f.fuelSub) where.push("(GAS_SAVINGS_PROFILE ILIKE '%FuelSub%' OR (UNIT_KWH_FIRST_BASELINE < 0 AND UNIT_THERM_FIRST_BASELINE > 0))");
  if (f.gasOnly) where.push('COALESCE(UNIT_KWH_FIRST_BASELINE, 0) = 0 AND UNIT_THERM_FIRST_BASELINE > 0');
  const r = await rows(
    `SELECT CLAIM_ID, PA, PROGRAM_NAME, MEASURE_DESCRIPTION, CLAIM_YEAR_QUARTER, CLIMATE_ZONE, TOTAL_SYSTEM_BENEFIT FROM ${C.rawClaim}
      WHERE ${where.join(' AND ')} ORDER BY TOTAL_SYSTEM_BENEFIT DESC NULLS LAST LIMIT 12`,
    binds,
  );
  return r.map((x) => ({
    claimId: String(x.CLAIM_ID), pa: String(x.PA), program: String(x.PROGRAM_NAME ?? ''), measure: String(x.MEASURE_DESCRIPTION ?? ''), quarter: String(x.CLAIM_YEAR_QUARTER),
    zone: String(x.CLIMATE_ZONE ?? ''), tsb: n(x.TOTAL_SYSTEM_BENEFIT),
  }));
}
