/**
 * Data Explorer catalog: every table the page (and the AI agent) can read,
 * grouped as in the prototype. Each entry is fixed SQL: a base object whose
 * columns come from INFORMATION_SCHEMA, or a derived query with declared
 * columns. Versions are binds against a whitelisted column, or pick one of a
 * fixed set of tables. Server only.
 */

import { DB, n, rows } from '@/lib/cedars';
import type { Col, ColType, Version } from '@/lib/dx';

export type Group = 'CEDARS' | 'CET' | 'Evaluation' | 'Reference';
export const GROUPS: Group[] = ['CEDARS', 'CET', 'Evaluation', 'Reference'];

type VersionSpec = {
  /** Versions, oldest first; the newest is the default unless `defaultId` says otherwise. */
  list: () => Promise<Version[]>;
  /** WHERE fragment on the inner query, with one ? for the version id. */
  where?: string;
  defaultId?: string;
};

export type Entry = {
  key: string;
  group: Group;
  name: string;
  desc: string;
  /** Shown under the description, e.g. that a value is inferred or a placeholder. */
  note?: string;
  /** Base table or view in CPUC_ED_DB.ENERGY_EFFICIENCY; columns read from INFORMATION_SCHEMA. */
  object?: string;
  /** Columns to leave out of a base object (sketches, internal ids). */
  hide?: string[];
  /** Derived query: the inner FROM for a version (fixed SQL only), and its columns. */
  sql?: (version: string | null) => string;
  cols?: [string, ColType][];
  version?: VersionSpec;
  /** Columns shown first; the rest stay available in the column chooser. */
  show: string[];
  /** ORDER BY on the inner query's (quoted) columns. */
  order: string;
  /** Group-by suggestion for the chart. */
  chart?: string;
};

const O = (name: string) => `${DB}.${name}`;
const TS = (c: string) => `TO_VARCHAR(${c}, 'YYYY-MM-DD HH24:MI')`;
const D = (c: string) => `TO_VARCHAR(${c}, 'YYYY-MM-DD')`;
const YN = (c: string) => `IFF(${c}, 'Yes', IFF(${c} IS NULL, NULL, 'No'))`;

// ---------------------------------------------------------------- versions
const batches = async (): Promise<Version[]> => {
  const r = await rows(
    `SELECT BATCH_ID, LABEL, N_ROWS, ${D('LOADED_AT')} AS AT FROM ${O('CEDARS_PROTO_BATCH')} WHERE STATUS = 'LOADED' ORDER BY SEQ`,
  );
  return r.map((x) => ({ id: String(x.BATCH_ID), label: `Through ${x.BATCH_ID}`, note: `${x.LABEL} · ${n(x.N_ROWS).toLocaleString()} claims · loaded ${x.AT ?? '—'}` }));
};
/** Claims as of a batch: every loaded batch up to and including it. */
const AS_OF_BATCH = `BATCH_ID IN (SELECT BATCH_ID FROM ${O('CEDARS_PROTO_BATCH')} WHERE STATUS = 'LOADED'
  AND SEQ <= (SELECT SEQ FROM ${O('CEDARS_PROTO_BATCH')} WHERE BATCH_ID = ?))`;

const VINTAGE_LABEL: Record<string, string> = {
  ANNUAL_FILING: 'Annual budget filing',
  BP_APP: 'Business plan application',
  MCAL: 'Mid-cycle advice letter',
  TUAL: 'True-up advice letter',
};
/** Filing kinds, not a sequence: "All filings" first and the default. */
const vintages = async (): Promise<Version[]> => {
  const r = await rows(`SELECT VINTAGE, COUNT(*) N, COUNT(DISTINCT SOURCE_FILE) F FROM ${O('CEDARS_PROTO_BUDGET_FILING')} GROUP BY 1 ORDER BY 1`);
  return [
    { id: 'ALL', label: 'All filings', note: `${r.reduce((s, x) => s + n(x.N), 0).toLocaleString()} values` },
    ...r.map((x) => ({ id: String(x.VINTAGE), label: VINTAGE_LABEL[String(x.VINTAGE)] ?? String(x.VINTAGE), note: `${n(x.N).toLocaleString()} values from ${n(x.F)} files` })),
  ];
};
const accs = async (): Promise<Version[]> => [
  { id: '2024', label: '2024 ACC', note: 'Avoided cost calculator, 2024 vintage' },
  { id: '2026', label: '2026 ACC', note: 'Avoided cost calculator, 2026 vintage (current)' },
];
const cetJobs = async (): Promise<Version[]> => {
  const r = await rows(
    `SELECT JOB_ID, NAME, MEASURES, ${D('CREATED_AT')} AS AT FROM ${O('EEOPS_BCA_JOB')}
      WHERE PURPOSE IN ('cedars_sandbox', 'cedars_trace') AND STATUS = 'SUCCEEDED' ORDER BY CREATED_AT`,
  );
  return r.map((x) => ({ id: String(x.JOB_ID), label: String(x.JOB_ID), note: `${String(x.NAME ?? '').replace(/^CEDARS: /, '').slice(0, 70)} · ${n(x.MEASURES)} rows · ${x.AT}` }));
};
const resultSets = async (): Promise<Version[]> => {
  const r = await rows(`SELECT SET_ID, ${D('PUBLISHED_AT')} AS AT, N_ROWS, NOTE FROM ${O('CEDARS_PROTO_EVAL_RESULT_SET')} ORDER BY SEQ`);
  return r.map((x) => ({ id: String(x.SET_ID), label: `${x.SET_ID} · ${x.AT}`, note: `${n(x.N_ROWS)} factors${x.NOTE ? ` · ${x.NOTE}` : ''}` }));
};

const ACC_HOURLY: Record<string, string> = {
  '2026': O('EEOPS_RECET_ACC_2026_ELECTRIC_HOURLY'),
  '2024': O('EEOPS_RECET_ACC_2024_ELECTRIC_HOURLY'),
};

// ---------------------------------------------------------------- the tables
export const CATALOG: Entry[] = [
  {
    key: 'programs',
    group: 'CEDARS',
    name: 'Programs',
    desc: 'Budgets and forecast savings for each program and year, from the latest budget filing.',
    object: 'CEDARS_PROTO_PROGRAM_PY',
    show: ['PA', 'PROGRAM_ID', 'PROGRAM_NAME', 'PROGRAM_YEAR', 'BUDGET', 'BUDGET_INCENTIVE', 'FY_NET_KWH', 'FY_NET_THERM', 'SOURCE_FILE'],
    order: '"PA", "PROGRAM_ID", "PROGRAM_YEAR"',
    chart: 'PA',
  },
  {
    key: 'program_filings',
    group: 'CEDARS',
    name: 'Program filings',
    desc: 'Every budget and target value filed, by PA, segment, sector and program, with the file and sheet it came from.',
    object: 'CEDARS_PROTO_BUDGET_FILING',
    hide: ['SOURCE_SHA'],
    version: { list: vintages, where: "(? = 'ALL' OR VINTAGE = ?)", defaultId: 'ALL' },
    show: ['PA', 'PROGRAM_YEAR', 'LEVEL', 'SEGMENT', 'SECTOR', 'PROGRAM_ID', 'METRIC', 'VALUE', 'SOURCE_FILE'],
    order: '"PA", "PROGRAM_YEAR", "LEVEL"',
    chart: 'METRIC',
  },
  {
    key: 'claims',
    group: 'CEDARS',
    name: 'Claims',
    desc: 'Every claim loaded, standardized: program, measure, sector, climate zone, units, savings, costs and benefits.',
    sql: (v) => `SELECT c.BATCH_ID, c.CLAIM_ID, c.PROGRAM_YEAR, c.QUARTER, c.PA, c.PROGRAM_ID, c.PROGRAM_NAME, c.SECTOR, c.SEGMENT,
        r.CLIMATE_ZONE, r.IOU_AC_TERRITORY, r.BUILDING_TYPE, r.MEASURE_ID, c.MEASURE_DESCRIPTION, c.MEASURE_GROUP,
        r.MEASURE_APPLICATION_TYPE, c.DELIVERY_TYPE, c.RESOURCE, ${YN('c.IS_CS')} AS IS_CS, ${YN('c.IS_ESA')} AS IS_ESA,
        ${YN('c.EXCLUDE_FROM_CE')} AS EXCLUDE_FROM_CE, c.NUM_UNITS, c.TSB, c.EXPENDITURE, c.INCENTIVES, c.ADMIN_COST,
        c.CE_BENEFITS, c.TRC_COST, c.PAC_COST, c.FY_NET_KWH, c.FY_NET_KW, c.FY_NET_THERM, c.LC_NET_KWH, c.LC_NET_THERM, c.BILL_SAVINGS
      FROM ${O('CEDARS_PROTO_CLAIM')} c
      JOIN ${O('CEDARS_PROTO_RAW_CLAIM')} r ON r.CLAIM_ID = c.CLAIM_ID AND r.BATCH_ID = c.BATCH_ID
      ${v ? `WHERE c.${AS_OF_BATCH}` : ''}`,
    cols: [
      ['BATCH_ID', 't'], ['CLAIM_ID', 't'], ['PROGRAM_YEAR', 'n'], ['QUARTER', 't'], ['PA', 't'], ['PROGRAM_ID', 't'], ['PROGRAM_NAME', 't'],
      ['SECTOR', 't'], ['SEGMENT', 't'], ['CLIMATE_ZONE', 't'], ['IOU_AC_TERRITORY', 't'], ['BUILDING_TYPE', 't'], ['MEASURE_ID', 't'],
      ['MEASURE_DESCRIPTION', 't'], ['MEASURE_GROUP', 't'], ['MEASURE_APPLICATION_TYPE', 't'], ['DELIVERY_TYPE', 't'], ['RESOURCE', 't'],
      ['IS_CS', 'b'], ['IS_ESA', 'b'], ['EXCLUDE_FROM_CE', 'b'], ['NUM_UNITS', 'n'], ['TSB', 'n'], ['EXPENDITURE', 'n'], ['INCENTIVES', 'n'],
      ['ADMIN_COST', 'n'], ['CE_BENEFITS', 'n'], ['TRC_COST', 'n'], ['PAC_COST', 'n'], ['FY_NET_KWH', 'n'], ['FY_NET_KW', 'n'],
      ['FY_NET_THERM', 'n'], ['LC_NET_KWH', 'n'], ['LC_NET_THERM', 'n'], ['BILL_SAVINGS', 'n'],
    ],
    version: { list: batches },
    show: ['CLAIM_ID', 'QUARTER', 'PA', 'PROGRAM_ID', 'SECTOR', 'CLIMATE_ZONE', 'MEASURE_DESCRIPTION', 'NUM_UNITS', 'TSB', 'EXPENDITURE'],
    order: '"CLAIM_ID"',
    chart: 'SECTOR',
  },
  {
    key: 'raw_claims',
    group: 'CEDARS',
    name: 'Claims, as filed',
    desc: 'The same claims in the raw CEDARS upload shape: all 367 fields, as each PA filed them.',
    object: 'CEDARS_PROTO_RAW_CLAIM',
    version: { list: batches, where: AS_OF_BATCH },
    show: ['CLAIM_ID', 'BATCH_ID', 'PA', 'PROGRAM_ID', 'CLAIM_YEAR_QUARTER', 'MEASURE_ID', 'MEASURE_DESCRIPTION', 'CLIMATE_ZONE', 'NUMBER_OF_UNITS', 'TOTAL_SYSTEM_BENEFIT'],
    order: '"CLAIM_ID"',
    chart: 'MEASURE_SECTOR',
  },
  {
    key: 'program_costs',
    group: 'CEDARS',
    name: 'Program costs',
    desc: 'Non-measure costs for each program and year (admin, marketing, direct implementation, EM&V), as the CET reads them.',
    object: 'CEDARS_PROTO_CET_PROGRAM_COST_V',
    show: ['PROGRAM_ID', 'PROGRAM_YEAR', 'PA', 'PROGRAM_NAME', 'SEGMENT', 'CLAIMS', 'ADMIN_COSTS_OVERHEAD_AND_GA', 'MARKETING_OUTREACH', 'EMV', 'INCENTIVES', 'FILED_TSB'],
    order: '"INCENTIVES" DESC NULLS LAST',
    chart: 'PA',
  },
  {
    key: 'batches',
    group: 'CEDARS',
    name: 'Claim batches',
    desc: 'Each claims upload: the quarters it covers, its rows and TSB, and whether it is loaded or waiting.',
    object: 'CEDARS_PROTO_BATCH',
    show: ['BATCH_ID', 'LABEL', 'STATUS', 'CLAIM_QUARTERS', 'N_ROWS', 'N_PAS', 'TSB', 'SOURCE_FILE', 'LOADED_AT'],
    order: '"SEQ"',
    chart: 'STATUS',
  },
  {
    key: 'change_log',
    group: 'CEDARS',
    name: 'Change log',
    desc: 'One row per change made: claim amendments and withdrawals, batch loads and rollbacks, and evaluation edits.',
    sql: () => `SELECT ${TS('AT')} AS "WHEN", 'Claim' AS "AREA", CLAIM_ID AS RECORD_ID, PA, PROGRAM_ID, ACTION, FIELD,
          FROM_VALUE, TO_VALUE, REASON AS DETAIL, ACTOR AS "BY"
        FROM ${O('CEDARS_PROTO_CLAIM_EVENT')}
      UNION ALL
      SELECT ${TS('AT')}, 'Batch', BATCH_ID, NULL, NULL, ACTION, NULL, NULL, TO_VARCHAR(N_ROWS), LEFT(TO_VARCHAR(DETAIL), 300), ACTOR
        FROM ${O('CEDARS_PROTO_BATCH_EVENT')}
      UNION ALL
      SELECT ${TS('AT')}, 'Evaluation', ENTITY_ID, NULL, NULL, ACTION, ENTITY, NULL, NULLIF(STUDY_ID, ''), LEFT(TO_VARCHAR(DETAIL), 300), BY_USER
        FROM ${O('CEDARS_PROTO_EVAL_EVENT')}`,
    cols: [['WHEN', 'd'], ['AREA', 't'], ['RECORD_ID', 't'], ['PA', 't'], ['PROGRAM_ID', 't'], ['ACTION', 't'], ['FIELD', 't'], ['FROM_VALUE', 't'], ['TO_VALUE', 't'], ['DETAIL', 't'], ['BY', 't']],
    show: ['WHEN', 'AREA', 'RECORD_ID', 'PA', 'PROGRAM_ID', 'ACTION', 'FIELD', 'FROM_VALUE', 'TO_VALUE', 'BY'],
    order: '"WHEN" DESC',
    chart: 'ACTION',
  },
  {
    key: 'checks',
    group: 'CEDARS',
    name: 'Checks',
    desc: 'Claims against the filed quarterly summaries, and budget filings against each other.',
    sql: () => `SELECT 'Claims vs filed summary' AS CHECK_KIND, PROGRAM_YEAR, PA, METRIC, BUILD_VALUE AS VALUE, SOT_VALUE AS REFERENCE_VALUE,
          BUILD_VALUE - SOT_VALUE AS DIFF, STATUS, NOTE
        FROM ${O('CEDARS_PROTO_CHECK')}
      UNION ALL
      SELECT 'Budget filing vs filing', PROGRAM_YEAR, PA, SERIES || ' vs ' || REF_SERIES, BUDGET, REF_BUDGET, DIFF, STATUS, SOURCE_FILE
        FROM ${O('CEDARS_PROTO_BUDGET_CHECK')}`,
    cols: [['CHECK_KIND', 't'], ['PROGRAM_YEAR', 'n'], ['PA', 't'], ['METRIC', 't'], ['VALUE', 'n'], ['REFERENCE_VALUE', 'n'], ['DIFF', 'n'], ['STATUS', 't'], ['NOTE', 't']],
    show: ['CHECK_KIND', 'PROGRAM_YEAR', 'PA', 'METRIC', 'VALUE', 'REFERENCE_VALUE', 'DIFF', 'STATUS', 'NOTE'],
    order: '"STATUS" DESC, "PROGRAM_YEAR", "PA"',
    chart: 'STATUS',
  },
  {
    key: 'cet_runs',
    group: 'CET',
    name: 'CET runs',
    desc: 'Saved CET sandbox runs on programs, with the avoided costs they used and how each ReCET job finished.',
    sql: () => `SELECT r.RUN_ID, r.MODE, r.PROGRAM_ID, r.PROGRAM_NAME, r.PA, r.SEGMENT, r.ACC_VERSION, r.NEW_CLAIMS, r.PRIOR_CLAIMS,
          r.PRIOR_SCOPE, j.STATUS, j.MEASURES, r.CREATED_BY, ${TS('r.CREATED_AT')} AS CREATED_AT, ${TS('j.FINISHED_AT')} AS FINISHED_AT
        FROM ${O('CEDARS_PROTO_CET_RUN')} r LEFT JOIN ${O('EEOPS_BCA_JOB')} j ON j.JOB_ID = r.RUN_ID`,
    cols: [
      ['RUN_ID', 't'], ['MODE', 't'], ['PROGRAM_ID', 't'], ['PROGRAM_NAME', 't'], ['PA', 't'], ['SEGMENT', 't'], ['ACC_VERSION', 't'],
      ['NEW_CLAIMS', 'n'], ['PRIOR_CLAIMS', 'n'], ['PRIOR_SCOPE', 't'], ['STATUS', 't'], ['MEASURES', 'n'], ['CREATED_BY', 't'], ['CREATED_AT', 'd'], ['FINISHED_AT', 'd'],
    ],
    show: ['RUN_ID', 'MODE', 'PROGRAM_ID', 'PROGRAM_NAME', 'PA', 'ACC_VERSION', 'NEW_CLAIMS', 'PRIOR_CLAIMS', 'STATUS', 'CREATED_AT'],
    order: '"CREATED_AT" DESC',
    chart: 'PA',
  },
  {
    key: 'results_claim',
    group: 'CET',
    name: 'Results by claim',
    desc: 'ReCET outputs for each claim in a CEDARS run: TSB, benefits and costs by test, and net savings.',
    sql: (v) => `SELECT JOB_ID, CE_INPUT_ID AS CLAIM_ID, PRG_ID AS PROGRAM_ID, PA, PROGRAM_SEGMENT, CLAIM_YEAR, CLAIM_QUARTER, SECTOR,
          CLIMATE_ZONE, USE_CATEGORY, TSB, TRC_BEN, TRC_COST, PAC_BEN, PAC_COST, ELEC_BEN, GAS_BEN, WEIGHTED_PROGRAM_COST,
          FY_NET_KWH, LC_NET_KWH, FY_NET_THM, LC_NET_THM
        FROM ${O('EEOPS_BCA_RESULT')}
       WHERE JOB_ID IN (SELECT JOB_ID FROM ${O('EEOPS_BCA_JOB')} WHERE PURPOSE IN ('cedars_sandbox', 'cedars_trace'))
         ${v ? 'AND JOB_ID = ?' : ''}`,
    cols: [
      ['JOB_ID', 't'], ['CLAIM_ID', 't'], ['PROGRAM_ID', 't'], ['PA', 't'], ['PROGRAM_SEGMENT', 't'], ['CLAIM_YEAR', 'n'], ['CLAIM_QUARTER', 'n'],
      ['SECTOR', 't'], ['CLIMATE_ZONE', 't'], ['USE_CATEGORY', 't'], ['TSB', 'n'], ['TRC_BEN', 'n'], ['TRC_COST', 'n'], ['PAC_BEN', 'n'],
      ['PAC_COST', 'n'], ['ELEC_BEN', 'n'], ['GAS_BEN', 'n'], ['WEIGHTED_PROGRAM_COST', 'n'], ['FY_NET_KWH', 'n'], ['LC_NET_KWH', 'n'],
      ['FY_NET_THM', 'n'], ['LC_NET_THM', 'n'],
    ],
    version: { list: cetJobs },
    show: ['CLAIM_ID', 'PROGRAM_ID', 'PA', 'SECTOR', 'CLIMATE_ZONE', 'TSB', 'TRC_BEN', 'TRC_COST', 'PAC_COST', 'FY_NET_KWH'],
    order: '"CLAIM_ID"',
    chart: 'SECTOR',
  },
  {
    key: 'results_program',
    group: 'CET',
    name: 'Results by program',
    desc: 'Claims in a CEDARS run rolled up with program costs into TRC, PAC and TSB.',
    sql: (v) => `SELECT JOB_ID, PRG_ID AS PROGRAM_ID, PA, ANY_VALUE(PROGRAM_SEGMENT) AS PROGRAM_SEGMENT, COUNT(*) AS CLAIMS,
          SUM(TSB) AS TSB, SUM(TRC_BEN) AS TRC_BENEFITS, SUM(TRC_COST) AS TRC_COST, SUM(TRC_BEN) / NULLIF(SUM(TRC_COST), 0) AS TRC,
          SUM(PAC_BEN) AS PAC_BENEFITS, SUM(PAC_COST) AS PAC_COST, SUM(PAC_BEN) / NULLIF(SUM(PAC_COST), 0) AS PAC,
          SUM(FY_NET_KWH) AS FY_NET_KWH, SUM(FY_NET_THM) AS FY_NET_THM
        FROM ${O('EEOPS_BCA_RESULT')}
       WHERE JOB_ID IN (SELECT JOB_ID FROM ${O('EEOPS_BCA_JOB')} WHERE PURPOSE IN ('cedars_sandbox', 'cedars_trace'))
         ${v ? 'AND JOB_ID = ?' : ''}
       GROUP BY JOB_ID, PRG_ID, PA`,
    cols: [
      ['JOB_ID', 't'], ['PROGRAM_ID', 't'], ['PA', 't'], ['PROGRAM_SEGMENT', 't'], ['CLAIMS', 'n'], ['TSB', 'n'], ['TRC_BENEFITS', 'n'],
      ['TRC_COST', 'n'], ['TRC', 'n'], ['PAC_BENEFITS', 'n'], ['PAC_COST', 'n'], ['PAC', 'n'], ['FY_NET_KWH', 'n'], ['FY_NET_THM', 'n'],
    ],
    version: { list: cetJobs },
    show: ['JOB_ID', 'PROGRAM_ID', 'PA', 'PROGRAM_SEGMENT', 'CLAIMS', 'TSB', 'TRC', 'PAC', 'FY_NET_KWH', 'FY_NET_THM'],
    order: '"TSB" DESC NULLS LAST',
    chart: 'PA',
  },
  {
    key: 'combos',
    group: 'CET',
    name: 'Avoided cost combos',
    desc: 'Territory, climate zone, sector and load shape combinations the loaded claims use, with their first-year avoided cost by component.',
    object: 'CEDARS_PROTO_CET_COMBO',
    version: { list: accs, where: 'ACC_VERSION = ?', defaultId: '2026' },
    show: ['COMBO_ID', 'IOU_AC_TERRITORY', 'CLIMATE_ZONE', 'TARGET_SECTOR', 'SHAPE', 'ENERGY', 'GEN_CAPACITY', 'TRANSMISSION', 'DISTRIBUTION', 'TOTAL'],
    order: '"TOTAL" DESC NULLS LAST',
    chart: 'IOU_AC_TERRITORY',
  },
  {
    key: 'acc_day',
    group: 'CET',
    name: 'Avoided costs, sample day',
    desc: 'Hourly electric avoided cost components (TRC) for one summer day (Aug 18) of the first year, by utility and climate zone.',
    sql: (v) => {
      const t = ACC_HOURLY[v ?? '2026'] ?? ACC_HOURLY['2026'];
      return `SELECT "iou" AS IOU, "climate_zone" AS CLIMATE_ZONE, "year" AS YEAR, "hour" AS HOUR, "energy" AS ENERGY,
          "generation_capacity" AS GENERATION_CAPACITY, "transmission" AS TRANSMISSION, "distribution" AS DISTRIBUTION,
          "losses" AS LOSSES, "ghg_adder" AS GHG_ADDER, "air_quality_adder" AS AIR_QUALITY, "methane_leakage" AS METHANE,
          "total_avoided_cost" AS TOTAL
        FROM ${t}
       WHERE "cost_test" = 'TRC' AND "year" = (SELECT MIN("year") FROM ${t} WHERE "year" >= 2024) AND "hour_of_year" BETWEEN 5497 AND 5520`;
    },
    cols: [
      ['IOU', 't'], ['CLIMATE_ZONE', 't'], ['YEAR', 'n'], ['HOUR', 'n'], ['ENERGY', 'n'], ['GENERATION_CAPACITY', 'n'], ['TRANSMISSION', 'n'],
      ['DISTRIBUTION', 'n'], ['LOSSES', 'n'], ['GHG_ADDER', 'n'], ['AIR_QUALITY', 'n'], ['METHANE', 'n'], ['TOTAL', 'n'],
    ],
    version: { list: accs, defaultId: '2026' },
    show: ['IOU', 'CLIMATE_ZONE', 'HOUR', 'ENERGY', 'GENERATION_CAPACITY', 'TRANSMISSION', 'DISTRIBUTION', 'GHG_ADDER', 'TOTAL'],
    order: '"IOU", "CLIMATE_ZONE", "HOUR"',
    chart: 'HOUR',
  },
  {
    key: 'ztrm',
    group: 'CET',
    name: 'zTRM measures',
    desc: 'The measure lookup the CET sandbox fills claims from: medians of 2024–2026 filed claims by measure and climate zone.',
    note: 'zTRM is a placeholder, an example of what the real eTRM lookup would provide.',
    object: 'CEDARS_PROTO_CET_ZTRM',
    show: ['MEASURE_ID', 'CLIMATE_ZONE', 'MEAS_DESCRIPTION', 'NORM_UNIT', 'UNIT_KWH', 'UNIT_THERM', 'UNIT_COST', 'NTGR_KWH', 'EUL_YRS', 'N_CLAIMS'],
    order: '"N_CLAIMS" DESC NULLS LAST',
    chart: 'TECH_GROUP',
  },
  {
    key: 'eval_results',
    group: 'Evaluation',
    name: 'Evaluation results',
    desc: 'Ex post gross realization rates and net-to-gross ratios, by published result set.',
    note: 'No result set is published yet. Staff publish one by uploading a CSV on the Evaluation page.',
    object: 'CEDARS_PROTO_EVAL_RESULT',
    version: { list: resultSets, where: 'SET_ID = ?' },
    show: ['RESULT_ID', 'STUDY_ID', 'PROGRAM_YEAR', 'PA', 'SECTOR', 'MEASURE_ID', 'GRR_KWH', 'GRR_THERM', 'NTG_KWH', 'NTG_THERM'],
    order: '"PROGRAM_YEAR", "RESULT_ID"',
    chart: 'PA',
  },
  {
    key: 'eval_claims',
    group: 'Evaluation',
    name: 'Evaluated claims',
    desc: 'Claim groups with filed and evaluated TSB and net savings, and the result applied to each.',
    note: 'Evaluated values apply published factors without a CET rerun, so they are approximate. Until a result set is published they equal the filed values.',
    object: 'CEDARS_PROTO_EVAL_CLAIM_V',
    hide: ['TSB_ELEC', 'CE_BENEFITS_ELEC', 'F_ELEC', 'F_GAS', 'BUILT_AT'],
    show: ['PROGRAM_YEAR', 'QUARTER', 'PA', 'PROGRAM_ID', 'SECTOR', 'MEASURE_ID', 'TSB', 'EV_TSB', 'FY_NET_KWH', 'EV_FY_NET_KWH', 'EVALUATED'],
    order: '"TSB" DESC NULLS LAST',
    chart: 'PA',
  },
  {
    key: 'eval_projects',
    group: 'Evaluation',
    name: 'Evaluation projects',
    desc: 'Evaluation studies by all program administrators and the CPUC, from the Public Document Area and added here.',
    note: 'Administrator and status are inferred from PDA postings unless entered in the app.',
    object: 'CEDARS_PROTO_EVAL_STUDY_V',
    hide: ['DOTS'],
    show: ['STUDY_ID', 'NAME', 'ADMIN', 'FIRM', 'STATUS_NOW', 'STATUS_INFERRED', 'N_DELIVERABLES', 'N_OPEN', 'N_COMMENTS', 'LAST_POSTED'],
    order: '"LAST_POSTED" DESC NULLS LAST',
    chart: 'STATUS_NOW',
  },
  {
    key: 'eval_deliverables',
    group: 'Evaluation',
    name: 'Deliverables',
    desc: 'Workplans, drafts and reports posted through evaluation projects, with their comment windows.',
    note: 'Comment windows are inferred from PDA posting text unless entered in the app.',
    object: 'CEDARS_PROTO_EVAL_DELIVERABLE_V',
    show: ['DELIVERABLE_ID', 'STUDY_ID', 'KIND', 'TITLE', 'STATUS', 'POSTED_AT', 'COMMENT_CLOSE', 'IS_OPEN', 'N_COMMENTS', 'N_FILES'],
    order: '"POSTED_AT" DESC NULLS LAST',
    chart: 'KIND',
  },
  {
    key: 'eval_comments',
    group: 'Evaluation',
    name: 'Public comments',
    desc: 'Comments posted on evaluation deliverables, with the responses.',
    object: 'CEDARS_PROTO_EVAL_COMMENT',
    hide: ['ATTACHMENT_PATH'],
    show: ['COMMENT_ID', 'STUDY_ID', 'DELIVERABLE_ID', 'AUTHOR', 'ORG', 'ROLE', 'SECTION', 'SUBMITTED_AT', 'BODY'],
    order: '"SUBMITTED_AT" DESC NULLS LAST',
    chart: 'ORG',
  },
  {
    key: 'field_dictionary',
    group: 'Reference',
    name: 'Field dictionary',
    desc: 'Every field in the claims, program, cost and evaluation tables: what it means, its type, an example and whether it has a value list.',
    sql: () => `SELECT TABLE_LABEL AS "TABLE", FIELD, DESCRIPTION, FIELD_TYPE AS TYPE, EXAMPLE, N_FILLED AS FILLED, N_DISTINCT AS DISTINCT_VALUES,
          IFF(HAS_VALUE_LIST, 'Yes', '') AS VALUE_LIST, DESCRIPTION_SOURCE, ORDINAL, ${TS('PROFILED_AT')} AS PROFILED_AT
        FROM ${O('CEDARS_PROTO_DX_FIELD')}`,
    cols: [
      ['TABLE', 't'], ['FIELD', 't'], ['DESCRIPTION', 't'], ['TYPE', 't'], ['EXAMPLE', 't'], ['FILLED', 'n'], ['DISTINCT_VALUES', 'n'],
      ['VALUE_LIST', 't'], ['DESCRIPTION_SOURCE', 't'], ['ORDINAL', 'n'], ['PROFILED_AT', 'd'],
    ],
    show: ['TABLE', 'FIELD', 'DESCRIPTION', 'TYPE', 'EXAMPLE', 'FILLED', 'DISTINCT_VALUES', 'VALUE_LIST'],
    order: '"TABLE", "ORDINAL"',
    chart: 'TABLE',
  },
  {
    key: 'value_lists',
    group: 'Reference',
    name: 'Value lists',
    desc: 'The allowed values of each coded field, with how many rows use each value.',
    sql: () => `SELECT TABLE_LABEL AS "TABLE", FIELD, VALUE, N_ROWS AS "ROWS" FROM ${O('CEDARS_PROTO_DX_VALUE')}`,
    cols: [['TABLE', 't'], ['FIELD', 't'], ['VALUE', 't'], ['ROWS', 'n']],
    show: ['TABLE', 'FIELD', 'VALUE', 'ROWS'],
    order: '"TABLE", "FIELD", "ROWS" DESC',
    chart: 'FIELD',
  },
];

export const ENTRY = new Map(CATALOG.map((e) => [e.key, e]));

// ---------------------------------------------------------------- resolved columns
type Resolved = { cols: Col[]; select: string[] };
const TTL = 10 * 60_000;
let infoCache: { at: number; byObject: Map<string, { name: string; type: string }[]> } | null = null;

async function objectColumns(): Promise<Map<string, { name: string; type: string }[]>> {
  if (infoCache && Date.now() - infoCache.at < TTL) return infoCache.byObject;
  const objects = CATALOG.filter((e) => e.object).map((e) => e.object as string);
  const r = await rows<{ T: string; C: string; DT: string }>(
    `SELECT TABLE_NAME AS T, COLUMN_NAME AS C, DATA_TYPE AS DT FROM CPUC_ED_DB.INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = 'ENERGY_EFFICIENCY' AND TABLE_NAME IN (${objects.map(() => '?').join(', ')}) ORDER BY TABLE_NAME, ORDINAL_POSITION`,
    objects,
  );
  const byObject = new Map<string, { name: string; type: string }[]>();
  for (const x of r) byObject.set(x.T, [...(byObject.get(x.T) ?? []), { name: x.C, type: x.DT }]);
  infoCache = { at: Date.now(), byObject };
  return byObject;
}

/** A base column as the explorer shows it: arrays joined, JSON as text, times as ISO text, booleans as Yes / No. */
function colExpr(name: string, dt: string): { expr: string; type: ColType } | null {
  if (!/^[A-Z0-9_]+$/.test(name)) return null;
  const q = `"${name}"`;
  if (dt === 'NUMBER' || dt === 'FLOAT') return { expr: q, type: 'n' };
  if (dt === 'BOOLEAN') return { expr: `${YN(q)} AS ${q}`, type: 'b' };
  if (dt === 'DATE') return { expr: `${D(q)} AS ${q}`, type: 'd' };
  if (dt.startsWith('TIMESTAMP')) return { expr: `${TS(q)} AS ${q}`, type: 'd' };
  if (dt === 'ARRAY') return { expr: `ARRAY_TO_STRING(${q}, '; ') AS ${q}`, type: 't' };
  if (dt === 'VARIANT' || dt === 'OBJECT') return { expr: `LEFT(TO_VARCHAR(${q}), 500) AS ${q}`, type: 't' };
  if (dt === 'TEXT') return { expr: q, type: 't' };
  return null;
}

export async function resolve(e: Entry): Promise<Resolved> {
  if (e.cols) return { cols: e.cols.map(([name, type]) => ({ name, type })), select: [] };
  const info = (await objectColumns()).get(e.object as string) ?? [];
  const cols: Col[] = [];
  const select: string[] = [];
  for (const c of info) {
    if (e.hide?.includes(c.name)) continue;
    const x = colExpr(c.name, c.type);
    if (!x) continue;
    cols.push({ name: c.name, type: x.type });
    select.push(x.expr);
  }
  return { cols, select };
}

/** The versions a table offers and the one in use (the request's, if it is one of them). */
export async function versionsFor(e: Entry, requested: string | null): Promise<{ versions: Version[]; version: string | null }> {
  if (!e.version) return { versions: [], version: null };
  const versions = await e.version.list();
  if (!versions.length) return { versions, version: null };
  const ok = requested && versions.some((v) => v.id === requested) ? requested : null;
  const def = e.version.defaultId && versions.some((v) => v.id === e.version?.defaultId) ? e.version.defaultId : versions[versions.length - 1].id;
  return { versions, version: ok ?? def };
}

/** The inner query for a table at a version: fixed SQL, the version as its only bind. */
export async function innerFor(e: Entry, version: string | null): Promise<{ sql: string; binds: (string | number)[]; cols: Col[] }> {
  const { cols, select } = await resolve(e);
  if (e.sql) {
    // acc_day picks its table from a whitelist; the others bind the version.
    const usesBind = !!version && e.key !== 'acc_day';
    return { sql: e.sql(version), binds: usesBind ? [version as string] : [], cols };
  }
  const where = version && e.version?.where ? ` WHERE ${e.version.where}` : '';
  const binds = version && e.version?.where ? Array.from(e.version.where.matchAll(/\?/g), () => version) : [];
  return { sql: `SELECT ${select.join(', ')} FROM ${O(e.object as string)}${where}`, binds, cols };
}
