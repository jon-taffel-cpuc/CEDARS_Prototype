/**
 * API page (/developers): the proposed developer API for CEDARS and the CET,
 * as data. Nothing here exists in Snowflake yet: the CEDARS_API schema, its
 * views, routines and roles are a design for a developer to build, and each
 * entry names the objects it would wrap today. Client-safe.
 */

import { COST_FIELDS } from '@/lib/cet';

/** Proposed home of the API objects. */
export const API_SCHEMA = 'CPUC_ED_DB.CEDARS_API';
/** Where the data lives today. */
export const SOURCE_SCHEMA = 'CPUC_ED_DB.ENERGY_EFFICIENCY';
/** Account identifier (drivers) and host (REST, Power BI), from SYSTEM$ALLOWLIST(). */
export const ACCOUNT = 'CALIFORNIAPUBLICUTILITIESCOMMISSION-CPUC_AWS_US_WEST_2';
export const HOST = 'californiapublicutilitiescommission-cpuc_aws_us_west_2.snowflakecomputing.com';
/** Proposed warehouse for API callers, kept apart from staff and app compute. */
export const API_WH = 'CEDARS_API_WH';
/** ReCET job PURPOSE for API runs, so they stay apart from app sandbox runs (cedars_sandbox). */
export const API_PURPOSE = 'cedars_api';

// ---------------------------------------------------------------- data model
export type ApiGroup = 'CEDARS' | 'CET' | 'Evaluation' | 'Reference';
export const API_GROUPS: ApiGroup[] = ['CEDARS', 'CET', 'Evaluation', 'Reference'];

export type ApiView = {
  name: string;
  group: ApiGroup;
  desc: string;
  /** One row per … */
  grain: string;
  keys: string[];
  /** Joins to other API views, as "COLUMN → VIEW". */
  joins: string[];
  /** Objects in SOURCE_SCHEMA the view would read. */
  sources: string[];
  /** Data Explorer entry with the same rows, for live columns on the page. */
  catalogKey?: string;
  /** Row scope under the PA_SCOPE policy, when it is not "everyone sees every row". */
  scope?: string;
  note?: string;
  placeholder?: boolean;
};

export const VIEWS: ApiView[] = [
  // CEDARS
  {
    name: 'PROGRAMS_V1',
    group: 'CEDARS',
    desc: 'Budgets and forecast savings for each program and year, from the latest budget filing.',
    grain: 'program × program year',
    keys: ['PROGRAM_ID', 'PROGRAM_YEAR'],
    joins: ['PROGRAM_ID, PROGRAM_YEAR → CLAIMS_V1', 'PROGRAM_ID → PROGRAM_COSTS_V1'],
    sources: ['CEDARS_PROTO_PROGRAM_PY'],
    catalogKey: 'programs',
  },
  {
    name: 'PROGRAM_FILINGS_V1',
    group: 'CEDARS',
    desc: 'Every budget and target value filed, by PA, segment, sector and program, with the file and sheet it came from.',
    grain: 'filed value',
    keys: ['SOURCE_FILE', 'SHEET', 'SOURCE_ROW', 'METRIC'],
    joins: ['PROGRAM_ID → PROGRAMS_V1'],
    sources: ['CEDARS_PROTO_BUDGET_FILING'],
    catalogKey: 'program_filings',
  },
  {
    name: 'CLAIMS_V1',
    group: 'CEDARS',
    desc: 'Every loaded claim, standardized: program, measure, sector, climate zone, units, savings, costs and benefits.',
    grain: 'claim line',
    keys: ['CLAIM_ID'],
    joins: ['PROGRAM_ID, PROGRAM_YEAR → PROGRAMS_V1', 'BATCH_ID → BATCHES_V1', 'CLAIM_ID → CET_RESULTS_CLAIM_V1', 'CLAIM_ID → EVAL_CLAIMS_V1'],
    sources: ['CEDARS_PROTO_CLAIM'],
    catalogKey: 'claims',
    note: 'Claims as of a batch: filter BATCH_ID to the loaded batches up to it (BATCHES_V1.SEQ).',
  },
  {
    name: 'CLAIMS_RAW_V1',
    group: 'CEDARS',
    desc: 'The same claims in the raw CEDARS upload shape: all 367 fields, as each PA filed them.',
    grain: 'claim line, as filed',
    keys: ['CLAIM_ID'],
    joins: ['CLAIM_ID → CLAIMS_V1'],
    sources: ['CEDARS_PROTO_RAW_CLAIM'],
    catalogKey: 'raw_claims',
  },
  {
    name: 'PROGRAM_COSTS_V1',
    group: 'CEDARS',
    desc: 'Non-measure costs for each program and year (admin, marketing, direct implementation, EM&V), as the CET reads them.',
    grain: 'program × program year',
    keys: ['PROGRAM_ID', 'PROGRAM_YEAR'],
    joins: ['PROGRAM_ID, PROGRAM_YEAR → PROGRAMS_V1'],
    sources: ['CEDARS_PROTO_CET_PROGRAM_COST_V'],
    catalogKey: 'program_costs',
  },
  {
    name: 'BATCHES_V1',
    group: 'CEDARS',
    desc: 'Each claims batch: the quarters it covers, its rows and TSB, and whether it is loaded or held.',
    grain: 'claims batch',
    keys: ['BATCH_ID'],
    joins: ['BATCH_ID → CLAIMS_V1'],
    sources: ['CEDARS_PROTO_BATCH'],
    catalogKey: 'batches',
    scope: 'Loaded batches for everyone; held batches only for the PA that submitted them and CPUC staff.',
  },
  {
    name: 'CHANGE_LOG_V1',
    group: 'CEDARS',
    desc: 'One row per change: claim amendments and withdrawals, batch loads and rollbacks, and evaluation edits.',
    grain: 'change event',
    keys: ['WHEN', 'AREA', 'RECORD_ID'],
    joins: ['RECORD_ID → CLAIMS_V1 (AREA = Claim)', 'RECORD_ID → BATCHES_V1 (AREA = Batch)'],
    sources: ['CEDARS_PROTO_CLAIM_EVENT', 'CEDARS_PROTO_BATCH_EVENT', 'CEDARS_PROTO_EVAL_EVENT'],
    catalogKey: 'change_log',
  },
  {
    name: 'CHECKS_V1',
    group: 'CEDARS',
    desc: 'Claims against the filed quarterly summaries, and budget filings against each other.',
    grain: 'check × PA × year × metric',
    keys: ['CHECK_KIND', 'PROGRAM_YEAR', 'PA', 'METRIC'],
    joins: [],
    sources: ['CEDARS_PROTO_CHECK', 'CEDARS_PROTO_BUDGET_CHECK'],
    catalogKey: 'checks',
  },
  // CET
  {
    name: 'CET_JOBS_V1',
    group: 'CET',
    desc: 'CET runs, from the app sandbox and the API: program, avoided costs, claim counts, who ran it, and the job status.',
    grain: 'CET job',
    keys: ['JOB_ID'],
    joins: ['JOB_ID → CET_RESULTS_CLAIM_V1', 'JOB_ID → CET_RESULTS_PROGRAM_V1', 'JOB_ID → CET_HOURLY_V1'],
    sources: ['CEDARS_PROTO_CET_RUN', 'EEOPS_BCA_JOB'],
    catalogKey: 'cet_runs',
    scope: 'Your own jobs and the published examples; CPUC staff see all.',
    note: 'Poll STATUS here after RUN_CET: QUEUED → RUNNING → SUCCEEDED or FAILED (with ERROR).',
  },
  {
    name: 'CET_RESULTS_CLAIM_V1',
    group: 'CET',
    desc: 'ReCET outputs for each claim in a run: TSB, benefits and costs by test, and net savings.',
    grain: 'job × claim',
    keys: ['JOB_ID', 'CLAIM_ID'],
    joins: ['JOB_ID → CET_JOBS_V1', 'CLAIM_ID → CLAIMS_V1 (filed claims in what-if runs)'],
    sources: ['EEOPS_BCA_RESULT', 'EEOPS_BCA_JOB'],
    catalogKey: 'results_claim',
    scope: 'Follows CET_JOBS_V1.',
  },
  {
    name: 'CET_RESULTS_PROGRAM_V1',
    group: 'CET',
    desc: 'Claims in a run rolled up with program costs into TRC, PAC and TSB.',
    grain: 'job × program',
    keys: ['JOB_ID', 'PROGRAM_ID'],
    joins: ['JOB_ID → CET_JOBS_V1', 'PROGRAM_ID → PROGRAMS_V1'],
    sources: ['EEOPS_BCA_RESULT', 'EEOPS_BCA_JOB'],
    catalogKey: 'results_program',
    scope: 'Follows CET_JOBS_V1.',
  },
  {
    name: 'CET_HOURLY_V1',
    group: 'CET',
    desc: 'Hourly net savings and avoided-cost value for a run, split by sector, end use and climate zone.',
    grain: 'job × year × split × category × hour',
    keys: ['JOB_ID', 'CAL_YEAR', 'SPLIT_KIND', 'CATEGORY', 'HOUR_OF_YEAR'],
    joins: ['JOB_ID → CET_JOBS_V1'],
    sources: ['EEOPS_BCA_HOURLY'],
    scope: 'Follows CET_JOBS_V1.',
  },
  {
    name: 'ZTRM_MEASURES_V1',
    group: 'CET',
    desc: 'The measure lookup RUN_CET fills claims from: medians of 2024–2026 filed claims by measure and climate zone.',
    grain: 'measure × climate zone',
    keys: ['MEASURE_ID', 'CLIMATE_ZONE'],
    joins: ['MEASURE_ID → CLAIMS_V1'],
    sources: ['CEDARS_PROTO_CET_ZTRM'],
    catalogKey: 'ztrm',
    placeholder: true,
    note: 'zTRM is a placeholder, an example of what the real eTRM lookup would provide. Swap the source for eTRM when it exists; the view keeps its columns.',
  },
  {
    name: 'AVOIDED_COST_COMBOS_V1',
    group: 'CET',
    desc: 'Territory, climate zone, sector and load-shape combinations the loaded claims use, with first-year avoided cost by component.',
    grain: 'ACC × territory × zone × sector × shape',
    keys: ['ACC_VERSION', 'COMBO_ID'],
    joins: [],
    sources: ['CEDARS_PROTO_CET_COMBO', 'CEDARS_PROTO_CET_COMBO_KEY'],
    catalogKey: 'combos',
  },
  // Evaluation
  {
    name: 'EVAL_RESULTS_V1',
    group: 'Evaluation',
    desc: 'Ex post gross realization rates and net-to-gross ratios, by published result set.',
    grain: 'result set × year × PA × sector × measure',
    keys: ['SET_ID', 'RESULT_ID'],
    joins: ['STUDY_ID → EVAL_STUDIES_V1'],
    sources: ['CEDARS_PROTO_EVAL_RESULT', 'CEDARS_PROTO_EVAL_RESULT_SET', 'CEDARS_PROTO_EVAL_RESULT_CURRENT'],
    catalogKey: 'eval_results',
    note: 'No result set is published yet.',
  },
  {
    name: 'EVAL_CLAIMS_V1',
    group: 'Evaluation',
    desc: 'Claim groups with filed and evaluated TSB and net savings, and the result applied to each.',
    grain: 'claim group (year × quarter × program × sector × measure)',
    keys: ['PROGRAM_YEAR', 'QUARTER', 'PROGRAM_ID', 'SECTOR', 'MEASURE_ID'],
    joins: ['PROGRAM_ID → PROGRAMS_V1'],
    sources: ['CEDARS_PROTO_EVAL_CLAIM_V'],
    catalogKey: 'eval_claims',
    note: 'Evaluated values apply published factors without a CET rerun, so they are approximate.',
  },
  {
    name: 'EVAL_STUDIES_V1',
    group: 'Evaluation',
    desc: 'Evaluation studies by all program administrators and the CPUC, from the Public Document Area and added in the app.',
    grain: 'study',
    keys: ['STUDY_ID'],
    joins: ['STUDY_ID → EVAL_DELIVERABLES_V1'],
    sources: ['CEDARS_PROTO_EVAL_STUDY_V'],
    catalogKey: 'eval_projects',
    note: 'Administrator and status are inferred from PDA postings unless entered in the app.',
  },
  {
    name: 'EVAL_DELIVERABLES_V1',
    group: 'Evaluation',
    desc: 'Workplans, drafts and reports posted through evaluation studies, with their comment windows.',
    grain: 'deliverable',
    keys: ['DELIVERABLE_ID'],
    joins: ['STUDY_ID → EVAL_STUDIES_V1', 'DELIVERABLE_ID → EVAL_COMMENTS_V1'],
    sources: ['CEDARS_PROTO_EVAL_DELIVERABLE_V'],
    catalogKey: 'eval_deliverables',
    note: 'Comment windows are inferred from PDA posting text unless entered in the app.',
  },
  {
    name: 'EVAL_COMMENTS_V1',
    group: 'Evaluation',
    desc: 'Public comments on evaluation deliverables, with the responses.',
    grain: 'comment',
    keys: ['COMMENT_ID'],
    joins: ['DELIVERABLE_ID → EVAL_DELIVERABLES_V1'],
    sources: ['CEDARS_PROTO_EVAL_COMMENT'],
    catalogKey: 'eval_comments',
  },
  // Reference
  {
    name: 'FIELD_DICTIONARY_V1',
    group: 'Reference',
    desc: 'Every field in the claims, program, cost and evaluation views: meaning, type, an example and whether it has a value list.',
    grain: 'table × field',
    keys: ['TABLE', 'FIELD'],
    joins: ['TABLE, FIELD → VALUE_LISTS_V1'],
    sources: ['CEDARS_PROTO_DX_FIELD', 'CEDARS_PROTO_DX_FIELD_NOTE'],
    catalogKey: 'field_dictionary',
  },
  {
    name: 'VALUE_LISTS_V1',
    group: 'Reference',
    desc: 'The allowed values of each coded field, with how many rows use each value.',
    grain: 'table × field × value',
    keys: ['TABLE', 'FIELD', 'VALUE'],
    joins: ['TABLE, FIELD → FIELD_DICTIONARY_V1'],
    sources: ['CEDARS_PROTO_DX_VALUE'],
    catalogKey: 'value_lists',
  },
];

// ---------------------------------------------------------------- routines
export type Routine = {
  name: string;
  kind: 'Procedure' | 'Table function';
  signature: string;
  returns: string;
  desc: string;
  /** Objects or app code it would wrap today. */
  wraps: string[];
  role: string;
};

export const ROUTINES: Routine[] = [
  {
    name: 'RUN_CET',
    kind: 'Procedure',
    signature: 'RUN_CET(REQUEST OBJECT)',
    returns: "OBJECT { job_id, status: 'QUEUED', claims, prior_claims, warnings[] }",
    desc: 'Checks a run request, fills each claim from zTRM, freezes the job inputs and queues the job. Returns at once; the CET_WORKER task runs it.',
    wraps: ['EEOPS_BCA_JOB', 'EEOPS_BCA_JOB_INPUT', 'CEDARS_PROTO_CET_CLAIM_INPUT_V', 'CEDARS_PROTO_CET_RUN', 'lib/cet-server.ts checkRequest + createRun'],
    role: 'CEDARS_API_CET_RUNNER',
  },
  {
    name: 'CANCEL_CET',
    kind: 'Procedure',
    signature: 'CANCEL_CET(JOB_ID VARCHAR)',
    returns: "OBJECT { job_id, status: 'CANCELLED' }",
    desc: 'Cancels one of your queued jobs. A running job finishes.',
    wraps: ['EEOPS_BCA_JOB'],
    role: 'CEDARS_API_CET_RUNNER',
  },
  {
    name: 'ZTRM_LOOKUP',
    kind: 'Table function',
    signature: 'ZTRM_LOOKUP(MEASURE_IDS ARRAY, CLIMATE_ZONE VARCHAR)',
    returns: 'TABLE (MEASURE_ID, CLIMATE_ZONE, MEAS_DESCRIPTION, NORM_UNIT, UNIT_KWH, UNIT_THERM, UNIT_COST, EUL_YRS, NTGR_KWH, …)',
    desc: 'The values RUN_CET would use for each measure in a zone, falling back to the all-zone median, so a tool can show them before a run.',
    wraps: ['CEDARS_PROTO_CET_ZTRM', 'app/api/cet/lookup'],
    role: 'CEDARS_API_READER',
  },
  {
    name: 'SUBMIT_CLAIMS',
    kind: 'Procedure',
    signature: "SUBMIT_CLAIMS(FILE VARCHAR, PROGRAM_YEAR NUMBER, MODE VARCHAR DEFAULT 'preview')",
    returns: 'OBJECT { batch_id, rows, tsb, errors[], warnings[], status }',
    desc: "Checks a claims CSV staged at @CEDARS_API.INBOX/<PA>/… In 'save' mode it stores it as a held batch for CPUC review; CPUC staff load it.",
    wraps: ['CEDARS_PROTO_HOLD_CLAIM', 'CEDARS_PROTO_BATCH', 'lib/claims-csv.ts checkClaims', 'lib/claims-server.ts saveBatch'],
    role: 'CEDARS_API_PA_SUBMITTER',
  },
  {
    name: 'SUBMIT_EVAL_RESULTS',
    kind: 'Procedure',
    signature: "SUBMIT_EVAL_RESULTS(FILE VARCHAR, NOTE VARCHAR, MODE VARCHAR DEFAULT 'preview')",
    returns: 'OBJECT { candidate_set_id, rows, replaced, errors[], warnings[] }',
    desc: 'Checks an ex post results CSV (StudyID, PrgYear, PA, Sector, MeasureID, GRR_kWh, GRR_Therm, NTG_kWh, NTG_Therm, Note) and saves it as a candidate result set. CPUC staff publish it.',
    wraps: ['CEDARS_PROTO_EVAL_RESULT', 'CEDARS_PROTO_EVAL_RESULT_SET', 'lib/eval.ts checkResults', 'app/api/eval/results/upload'],
    role: 'CEDARS_API_EVALUATOR',
  },
];

// ---------------------------------------------------------------- access
export type ApiRole = { name: string; who: string; can: string[]; cannot: string[] };

export const ROLES: ApiRole[] = [
  {
    name: 'CEDARS_API_READER',
    who: 'Everyone with API access: CPUC staff, PAs, implementers, evaluators.',
    can: ['SELECT on every _V1 view', 'ZTRM_LOOKUP', `USAGE on ${API_WH}`],
    cannot: ['See held batches or CET jobs that are not yours', 'Read the ENERGY_EFFICIENCY schema directly'],
  },
  {
    name: 'CEDARS_API_CET_RUNNER',
    who: 'Analysts who run cost-effectiveness scenarios.',
    can: ['Everything READER can', 'RUN_CET and CANCEL_CET', 'Read the results of their own jobs'],
    cannot: ['Change filed claims', 'Run more than the job limits (see Conventions)'],
  },
  {
    name: 'CEDARS_API_PA_SUBMITTER',
    who: 'A program administrator’s filing team, one PA per user.',
    can: ['Everything READER can', 'PUT files to @CEDARS_API.INBOX/<their PA>/', 'SUBMIT_CLAIMS for their PA'],
    cannot: ['Submit for another PA', 'Load a batch into CEDARS (CPUC staff do that)'],
  },
  {
    name: 'CEDARS_API_EVALUATOR',
    who: 'EM&V contractors working for the CPUC.',
    can: ['Everything READER can', 'PUT files to @CEDARS_API.INBOX/eval/', 'SUBMIT_EVAL_RESULTS'],
    cannot: ['Publish a result set (CPUC staff do that)'],
  },
];

/** Roles on the schema today, for contrast. */
export const CURRENT_ROLES = [
  { name: 'CPUC_ED_TITLE20_RL', note: 'Owns the CEDARS objects: full read and write on CPUC_ED_DB.ENERGY_EFFICIENCY.' },
  { name: 'CPUC_ED_EE_RL', note: 'Schema usage plus create table, stage and Streamlit.' },
];

export type Onboarding = { who: string; user: string; auth: string; steps: string[] };

export const ONBOARDING: Onboarding[] = [
  {
    who: 'CPUC staff',
    user: 'Existing CPUC Snowflake user (TYPE = PERSON)',
    auth: 'CPUC single sign-on with MFA',
    steps: ['Ask the CEDARS team for the API role(s) you need', 'Pick the role and CEDARS_API_WH in Snowsight, a notebook or your client'],
  },
  {
    who: 'PA or contractor person',
    user: 'CPUC-issued user (TYPE = PERSON), one per person, on the network policy for their organization',
    auth: 'Password with MFA, or a programmatic access token (PAT) restricted to one API role',
    steps: [
      'Your organization’s contract or data access agreement names you',
      'CPUC creates the user, grants the role and adds your office IP ranges to the network policy',
      'Sign in to Snowsight once and generate a PAT for tools that cannot do MFA',
    ],
  },
  {
    who: 'Scripts and scheduled jobs',
    user: 'Service user (TYPE = SERVICE), one per integration',
    auth: 'Key-pair (JWT) or a PAT; both need a network policy for the service user',
    steps: [
      'Send CPUC the public key and the IP ranges the job runs from',
      'CPUC creates the service user with a default role and warehouse',
      'Keep the private key or PAT in a secret store, never in code',
    ],
  },
];

// ---------------------------------------------------------------- CET request
export type ReqField = { field: string; type: string; req: boolean; rule: string };

export const CET_REQUEST: ReqField[] = [
  { field: 'label', type: 'string', req: false, rule: 'Up to 200 characters; the job is named "CEDARS API: <label>".' },
  { field: 'program_id', type: 'string', req: true, rule: 'A program in PROGRAMS_V1, or a new ID for a shell program.' },
  { field: 'mode', type: "'existing' | 'new' | 'shell'", req: true, rule: 'existing adds claims to a filed program; new and shell price claims on their own.' },
  { field: 'include_prior', type: 'boolean', req: false, rule: "existing mode: also run the program's filed claims (its most complete year, up to 100,000 claims)." },
  { field: 'pa', type: 'string', req: true, rule: 'A CEDARS PA code (PGE, SCE, BAY, MCE, …).' },
  { field: 'territory', type: "'PGE' | 'SCE' | 'SCG' | 'SDGE'", req: true, rule: 'Avoided-cost territory. RENs and CCAs use the IOU they sit in.' },
  { field: 'acc', type: "'2026' | '2024'", req: true, rule: 'Avoided cost calculator vintage.' },
  { field: 'costs', type: 'object', req: false, rule: `Program costs in dollars, keyed by ${COST_FIELDS.length} ReCET ProgramCost fields (${COST_FIELDS.slice(0, 3).join(', ')}, …). Missing fields are 0.` },
  { field: 'claims', type: 'array', req: true, rule: '1–500 claims: ClaimID, MeasureID, ClaimYearQuarter (YYYYQn), NumUnits > 0, E3ClimateZone (CZ01–CZ16), Sector; any zTRM value can be overridden.' },
];

/** Rules RUN_CET applies for you (the "CEDARS → CET" rules the app uses today). */
export const CET_RULES = [
  'Each claim starts from the zTRM template for its measure and zone; your values replace the template’s.',
  'Non-IOU program costs are passed to ReCET as PA SCE, because ReCET has discount rates only for the IOUs on the 2024 and 2026 ACCs.',
  'The hourly year is the year after the latest claim quarter, between 2026 and 2054.',
  'Settings match the CET sandbox: market effects 5%, added load as a PAC cost, components and hourly splits on.',
];

/** How a CET run is started today, from lib/cet-server.ts. RUN_CET would do all of this. */
export const CET_TODAY = `-- 1. A DRAFT job. The app names it cedars-YYYYMMDD-NNNN from EEOPS_BCA_JOB_SEQ.
INSERT INTO ${SOURCE_SCHEMA}.EEOPS_BCA_JOB
  (JOB_ID, NAME, MODE, SOURCE_KIND, SOURCE_REF, PURPOSE, CALCULATION, ENGINE_RELEASE, ACC_VERSION, SETTINGS, STATUS, CREATED_BY)
SELECT :job_id, 'CEDARS: ' || :label, 'full', 'upload', :program_id, 'cedars_sandbox', 'recet',
       (SELECT MAX(RELEASE) FROM ${SOURCE_SCHEMA}.EEOPS_BCA_ENGINE WHERE STATUS = 'active'),
       '2026', PARSE_JSON(:settings), 'DRAFT', CURRENT_USER();

-- 2. Frozen inputs: one Measure row per claim (the zTRM template claim's MEASURE_ROW
--    from CEDARS_PROTO_CET_CLAIM_INPUT_V with your values over it), one ProgramCost row.
INSERT INTO ${SOURCE_SCHEMA}.EEOPS_BCA_JOB_INPUT (JOB_ID, KIND, ROW_NO, ROW_DATA)
SELECT :job_id, 'measure', :row_no, PARSE_JSON(:measure_row);
INSERT INTO ${SOURCE_SCHEMA}.EEOPS_BCA_JOB_INPUT (JOB_ID, KIND, ROW_NO, ROW_DATA)
SELECT :job_id, 'programcost', 1, PARSE_JSON(:program_cost_row);

-- 3. Run it. This takes minutes; the app submits it detached.
CALL ${SOURCE_SCHEMA}.EEOPS_BCA_RUN_JOB(:job_id);

-- 4. Read the outputs.
SELECT * FROM ${SOURCE_SCHEMA}.EEOPS_BCA_RESULT WHERE JOB_ID = :job_id;`;

// ---------------------------------------------------------------- examples
export type Lang = 'sql' | 'python' | 'bash' | 'text';
export type Snippet = { tab: string; lang: Lang; code: string };
export type Example = { id: string; title: string; intro: string; snippets: Snippet[] };

const RUN_REQUEST = {
  label: 'HPWH add-on, 40 units',
  program_id: 'SCE_SW_PLA',
  mode: 'existing',
  include_prior: false,
  pa: 'SCE',
  territory: 'SCE',
  acc: '2026',
  costs: { AdminCostsOverheadAndGA: 12000, MarketingOutreach: 8000 },
  claims: [{ ClaimID: 'demo-1', MeasureID: 'SWWB008', ClaimYearQuarter: '2026Q3', NumUnits: 40, E3ClimateZone: 'CZ10', Sector: 'Residential' }],
};
const REQ_JSON = JSON.stringify(RUN_REQUEST, null, 2);

export const EXAMPLES: Example[] = [
  {
    id: 'connect',
    title: 'Connect',
    intro: 'Use the same account, role and warehouse from any client. People sign in with MFA; scripts use a service user with a key pair or a PAT.',
    snippets: [
      {
        tab: 'SQL',
        lang: 'sql',
        code: `-- Snowsight worksheet or notebook
USE ROLE CEDARS_API_READER;
USE WAREHOUSE ${API_WH};
USE SCHEMA ${API_SCHEMA};

SHOW VIEWS LIKE '%_V1';`,
      },
      {
        tab: 'Python',
        lang: 'python',
        code: `# pip install "snowflake-connector-python[pandas]"
import os
import snowflake.connector

conn = snowflake.connector.connect(
    account="${ACCOUNT}",
    user="SVC_SCE_CEDARS",                 # your CPUC-issued user
    password=os.environ["CEDARS_PAT"],     # a PAT works as the password
    role="CEDARS_API_READER",
    warehouse="${API_WH}",
    database="CPUC_ED_DB",
    schema="CEDARS_API",
)
# Key pair instead: authenticator="SNOWFLAKE_JWT", private_key_file="rsa_key.p8"`,
      },
      {
        tab: 'REST',
        lang: 'bash',
        code: `# Snowflake SQL API. A PAT goes in the Authorization header.
curl -s -X POST "https://${HOST}/api/v2/statements" \\
  -H "Authorization: Bearer $CEDARS_PAT" \\
  -H "X-Snowflake-Authorization-Token-Type: PROGRAMMATIC_ACCESS_TOKEN" \\
  -H "Content-Type: application/json" -H "Accept: application/json" \\
  -d '{
    "statement": "SELECT COUNT(*) FROM CLAIMS_V1",
    "database": "CPUC_ED_DB", "schema": "CEDARS_API",
    "warehouse": "${API_WH}", "role": "CEDARS_API_READER",
    "timeout": 60
  }'`,
      },
      {
        tab: 'Excel / Power BI',
        lang: 'text',
        code: `Power BI Desktop: Get data → Snowflake
  Server     ${HOST}
  Warehouse  ${API_WH}
  Advanced   Role name: CEDARS_API_READER
  Sign in    CPUC single sign-on, or user name + PAT as the password
  Navigator  CPUC_ED_DB → CEDARS_API → pick the _V1 views

Excel: install the Snowflake ODBC driver and add a DSN with the same
server, role and warehouse, database CPUC_ED_DB and schema CEDARS_API,
then Data → Get Data → From ODBC.`,
      },
    ],
  },
  {
    id: 'query',
    title: 'Query the data model',
    intro: 'Programs with their claimed TSB and filed budget for one PA and year. The same query works from every client; bind values instead of building strings.',
    snippets: [
      {
        tab: 'SQL',
        lang: 'sql',
        code: `SELECT p.PROGRAM_ID, p.PROGRAM_NAME,
       SUM(c.TSB)           AS CLAIMED_TSB,
       ANY_VALUE(p.BUDGET)  AS FILED_BUDGET
  FROM PROGRAMS_V1 p
  LEFT JOIN CLAIMS_V1 c
    ON c.PROGRAM_ID = p.PROGRAM_ID AND c.PROGRAM_YEAR = p.PROGRAM_YEAR
 WHERE p.PA = 'SCE' AND p.PROGRAM_YEAR = 2025
 GROUP BY 1, 2
 ORDER BY CLAIMED_TSB DESC NULLS LAST;`,
      },
      {
        tab: 'Python',
        lang: 'python',
        code: `sql = """
SELECT p.PROGRAM_ID, p.PROGRAM_NAME, SUM(c.TSB) AS CLAIMED_TSB
  FROM PROGRAMS_V1 p
  LEFT JOIN CLAIMS_V1 c
    ON c.PROGRAM_ID = p.PROGRAM_ID AND c.PROGRAM_YEAR = p.PROGRAM_YEAR
 WHERE p.PA = %s AND p.PROGRAM_YEAR = %s
 GROUP BY 1, 2
"""
df = conn.cursor().execute(sql, ("SCE", 2025)).fetch_pandas_all()

# What does a column mean? Ask the dictionary.
fields = conn.cursor().execute(
    "SELECT FIELD, DESCRIPTION FROM FIELD_DICTIONARY_V1 WHERE \\"TABLE\\" = %s", ("Claims",)
).fetch_pandas_all()`,
      },
      {
        tab: 'REST',
        lang: 'bash',
        code: `curl -s -X POST "https://${HOST}/api/v2/statements" \\
  -H "Authorization: Bearer $CEDARS_PAT" \\
  -H "Content-Type: application/json" -H "Accept: application/json" \\
  -d '{
    "statement": "SELECT PROGRAM_ID, SUM(TSB) TSB FROM CLAIMS_V1 WHERE PA = ? AND PROGRAM_YEAR = ? GROUP BY 1",
    "bindings": { "1": {"type": "TEXT", "value": "SCE"}, "2": {"type": "FIXED", "value": "2025"} },
    "database": "CPUC_ED_DB", "schema": "CEDARS_API",
    "warehouse": "${API_WH}", "role": "CEDARS_API_READER"
  }'
# Large results come back in partitions: GET the URLs in the Link header.`,
      },
    ],
  },
  {
    id: 'run',
    title: 'Run the CET',
    intro: 'Queue a run, poll its status, then read the results. This example adds 40 heat pump water heaters (zTRM measure SWWB008, climate zone CZ10) to SCE’s Plug Load and Appliance program.',
    snippets: [
      {
        tab: 'SQL',
        lang: 'sql',
        code: `USE ROLE CEDARS_API_CET_RUNNER;

CALL RUN_CET(PARSE_JSON($$
${REQ_JSON}
$$));
-- → { "job_id": "cedars-api-20261217-0007", "status": "QUEUED", "claims": 1, ... }

SELECT STATUS, ERROR FROM CET_JOBS_V1 WHERE JOB_ID = 'cedars-api-20261217-0007';

SELECT PROGRAM_ID, CLAIMS, TSB, TRC, PAC
  FROM CET_RESULTS_PROGRAM_V1
 WHERE JOB_ID = 'cedars-api-20261217-0007';`,
      },
      {
        tab: 'Python',
        lang: 'python',
        code: `import json, time

request = ${REQ_JSON.replace(/\btrue\b/g, 'True').replace(/\bfalse\b/g, 'False')}

cur = conn.cursor()
cur.execute("USE ROLE CEDARS_API_CET_RUNNER")
out = json.loads(cur.execute("CALL RUN_CET(PARSE_JSON(%s))", (json.dumps(request),)).fetchone()[0])
job = out["job_id"]

while True:
    status, error = cur.execute(
        "SELECT STATUS, ERROR FROM CET_JOBS_V1 WHERE JOB_ID = %s", (job,)
    ).fetchone()
    if status in ("SUCCEEDED", "FAILED", "CANCELLED"):
        break
    time.sleep(15)

if status != "SUCCEEDED":
    raise RuntimeError(f"CET job {job}: {status} {error}")

by_claim = cur.execute(
    "SELECT * FROM CET_RESULTS_CLAIM_V1 WHERE JOB_ID = %s", (job,)
).fetch_pandas_all()`,
      },
      {
        tab: 'REST',
        lang: 'bash',
        code: `# 1. Queue the run
curl -s -X POST "https://${HOST}/api/v2/statements" \\
  -H "Authorization: Bearer $CEDARS_PAT" \\
  -H "Content-Type: application/json" -H "Accept: application/json" \\
  -d @- <<'EOF'
{
  "statement": "CALL RUN_CET(PARSE_JSON(?))",
  "bindings": { "1": { "type": "TEXT", "value": ${JSON.stringify(JSON.stringify(RUN_REQUEST))} } },
  "database": "CPUC_ED_DB", "schema": "CEDARS_API",
  "warehouse": "${API_WH}", "role": "CEDARS_API_CET_RUNNER"
}
EOF

# 2. Poll with the same call shape:
#    SELECT STATUS, ERROR FROM CET_JOBS_V1 WHERE JOB_ID = ?
# 3. Then read CET_RESULTS_PROGRAM_V1 / CET_RESULTS_CLAIM_V1 for the job.`,
      },
    ],
  },
  {
    id: 'submit',
    title: 'Submit claims',
    intro: 'A PA stages its quarterly claims CSV, previews the checks, then saves it as a held batch. CPUC staff review and load it; until then only the PA and staff see it.',
    snippets: [
      {
        tab: 'SQL',
        lang: 'sql',
        code: `USE ROLE CEDARS_API_PA_SUBMITTER;

-- From SnowSQL or the Snowflake CLI (PUT runs on your machine):
PUT file://./SCE_2026Q3_claims.csv @CEDARS_API.INBOX/SCE/ AUTO_COMPRESS = FALSE;

-- Check it: errors, warnings, rows and TSB, nothing saved.
CALL SUBMIT_CLAIMS('SCE/SCE_2026Q3_claims.csv', 2026, 'preview');

-- Save it as a held batch for CPUC review.
CALL SUBMIT_CLAIMS('SCE/SCE_2026Q3_claims.csv', 2026, 'save');

SELECT BATCH_ID, STATUS, N_ROWS, TSB FROM BATCHES_V1 WHERE STATUS = 'HELD';`,
      },
      {
        tab: 'Python',
        lang: 'python',
        code: `cur = conn.cursor()
cur.execute("USE ROLE CEDARS_API_PA_SUBMITTER")
cur.execute("PUT file://./SCE_2026Q3_claims.csv @CEDARS_API.INBOX/SCE/ AUTO_COMPRESS=FALSE")

check = json.loads(cur.execute(
    "CALL SUBMIT_CLAIMS(%s, %s, 'preview')", ("SCE/SCE_2026Q3_claims.csv", 2026)
).fetchone()[0])

if check["errors"]:
    for e in check["errors"][:20]:
        print(e)
else:
    cur.execute("CALL SUBMIT_CLAIMS(%s, %s, 'save')", ("SCE/SCE_2026Q3_claims.csv", 2026))`,
      },
    ],
  },
];

// ---------------------------------------------------------------- conventions
export const CONVENTIONS: { title: string; body: string }[] = [
  {
    title: 'Versioning',
    body: 'Every object ends in _V1. Within a version, columns are only added at the end, never renamed, retyped or dropped. A breaking change ships as _V2 next to _V1, and _V1 stays for at least six months after the notice.',
  },
  {
    title: 'Units and codes',
    body: 'Savings are kWh, kW and therms; money is nominal dollars; TSB and benefits are present value as ReCET reports them. Coded fields (PA, sector, segment, delivery type, climate zone) use CEDARS values; VALUE_LISTS_V1 lists them.',
  },
  {
    title: 'Names',
    body: 'Columns are UPPER_SNAKE_CASE. CET request fields use ReCET names (ClaimID, MeasureID, NumUnits, …) so a CEDARS upload row maps to them without renaming.',
  },
  {
    title: 'Limits',
    body: `RUN_CET takes up to 500 claims a job (plus up to 100,000 filed claims with include_prior). ${API_WH} is an X-Small warehouse with a 15-minute statement timeout and a monthly credit monitor. CET_WORKER runs a few jobs at a time; the rest wait as QUEUED.`,
  },
  {
    title: 'Audit',
    body: 'Every RUN_CET, SUBMIT_* and CANCEL_CET call records the caller, time and request in CHANGE_LOG_V1. Snowflake also keeps query history for each user.',
  },
  {
    title: 'What is not final',
    body: 'zTRM is a placeholder for eTRM. Evaluation administrators, statuses and comment windows are inferred from PDA postings. Evaluated claim values are approximate (no CET rerun).',
  },
];

// ---------------------------------------------------------------- build checklist
export type BuildStep = { area: string; items: string[]; from: string };

export const BUILD: BuildStep[] = [
  {
    area: 'Schema and compute',
    items: [`CREATE SCHEMA ${API_SCHEMA}`, `${API_WH} (X-Small, auto-suspend 60s) with a resource monitor`, 'Stage CEDARS_API.INBOX with a directory table'],
    from: 'new sql/10_api.sql',
  },
  {
    area: 'Views',
    items: [`${VIEWS.length} _V1 views over the sources listed above; columns frozen per version`, 'Secure views where PA_SCOPE applies', 'COMMENT on every view and column, from the field dictionary'],
    from: 'sql/01–09 objects; lib/dx-catalog.ts has the SQL for the derived ones',
  },
  {
    area: 'Roles and policy',
    items: [`${ROLES.length} API roles, granted up to CPUC_ED_TITLE20_RL`, 'PA_ACCESS mapping table (user → PA) and the PA_SCOPE row access policy', 'Future grants on the schema'],
    from: 'new',
  },
  {
    area: 'CET',
    items: [
      `RUN_CET and CANCEL_CET (EXECUTE AS OWNER), PURPOSE = '${API_PURPOSE}'`,
      'CET_WORKER task: takes QUEUED jobs and calls EEOPS_BCA_RUN_JOB',
      `Include '${API_PURPOSE}' in the Data Explorer CET filters`,
      'ZTRM_LOOKUP table function',
    ],
    from: 'lib/cet-server.ts (checkRequest, measureRow, createRun, startJob), sql/06_cet.sql',
  },
  {
    area: 'Submissions',
    items: ['SUBMIT_CLAIMS: the claims CSV checks, saved as a held batch', 'SUBMIT_EVAL_RESULTS: candidate result sets; publish stays in the app'],
    from: 'lib/claims-csv.ts, lib/claims-server.ts, lib/eval.ts, sql/02, sql/08',
  },
  {
    area: 'Access',
    items: ['Network policy per organization', 'Authentication policy: MFA for people; key pair or PAT (with ROLE_RESTRICTION) for services', 'Onboarding form and a data access agreement'],
    from: 'new',
  },
  {
    area: 'Tests',
    items: ['Column contract test per _V1 view', 'RUN_CET gives the same TRC/PAC/TSB as the same claims run from the CET sandbox', 'Policy tests: each role sees only what it should'],
    from: 'new, next to __tests__',
  },
];

export const TOC = [
  { id: 'overview', label: 'Overview' },
  { id: 'access', label: 'Access and roles' },
  { id: 'model', label: 'Data model' },
  { id: 'cet', label: 'Running the CET' },
  { id: 'submit', label: 'Submitting data' },
  { id: 'examples', label: 'Code examples' },
  { id: 'conventions', label: 'Conventions' },
  { id: 'build', label: 'Build checklist' },
] as const;
