/**
 * The CET data model as it really is in CPUC_ED_DB.ENERGY_EFFICIENCY: each
 * entity names its tables, keys, plain and technical descriptions and its
 * OpenBCA role; each link names its join and the live check behind it
 * (lib/cet-hood.ts CHECKS, same ids). Layout is fixed (4 columns). Client-safe.
 */

export type Kind = 'par' | 'in' | 'ref' | 'pre' | 'run' | 'out';
export const KIND_LABEL: Record<Kind, string> = {
  par: 'Parent records and filings',
  in: 'Filer data (claims)',
  ref: 'Reference data',
  pre: 'Precomputed (combos)',
  run: 'ReCET run',
  out: 'CET outputs',
};
export const KIND_COLOR: Record<Kind, string> = {
  par: '#0b2e5f',
  in: '#1d6dc4',
  ref: '#5b6675',
  pre: '#0a7a52',
  run: '#6a4ce2',
  out: '#c2410c',
};

export type Field = [name: string, key?: 'PK' | 'FK' | 'PK FK'];
export type Entity = {
  id: string;
  name: string;
  kind: Kind;
  col: number;
  tables: string[];
  fields: Field[];
  plain: string;
  tech: string;
  openbca?: string;
  explorer?: boolean;
  compare?: boolean;
};

export const ENTITIES: Entity[] = [
  // -------- column 1: parent records and filings
  { id: 'pa', name: 'Program administrator', kind: 'par', col: 0, tables: ['CEDARS_PROTO_CLAIM (PA)', 'lib/cedars-meta.ts PAS'], fields: [['PA', 'PK'], ['PAType'], ['IOU_AC_Territory']],
    plain: 'Who runs the programs: an IOU, a REN or a CCA.', tech: 'PA codes as CEDARS files them. An IOU prices on its own avoided costs; a REN or CCA on the IOU territory its claims name (IOU_AC_TERRITORY).', openbca: 'Base' },
  { id: 'program', name: 'Program', kind: 'par', col: 0, tables: ['CEDARS_PROTO_PROGRAM_CYCLE'], fields: [['PROGRAM_ID', 'PK'], ['PA', 'FK'], ['PROGRAM_NAME, SEGMENT'], ['BUDGET, TSB (2024-2027)']],
    plain: 'A program the PA runs, with its four-year budget and benefit target.', tech: 'One row per PA x program: the 2024-2027 budget and TSB from the advice-letter A1 tables (mid-cycle update, else TUAL), or the sum of the 4.1 program years (sql/05).', openbca: 'Base' },
  { id: 'budget', name: 'Budget filings', kind: 'par', col: 0, tables: ['CEDARS_PROTO_BUDGET_FILING'], fields: [['PA, LEVEL, PROGRAM_ID', 'FK'], ['PROGRAM_YEAR, METRIC'], ['VALUE'], ['VINTAGE, SOURCE_FILE']],
    plain: 'Every budget and target value the PAs filed, with the file and sheet it came from.', tech: 'Long format, one value per PA x year x level x metric, by vintage (business plan, TUAL, mid-cycle), read from References/Budget filings (sql/01).', openbca: 'Base', explorer: true },
  { id: 'programCost', name: 'ProgramCost', kind: 'par', col: 0, tables: ['CEDARS_PROTO_CET_PROGRAM_COST_V'], fields: [['PROGRAM_ID', 'PK FK'], ['PROGRAM_YEAR', 'PK'], ['AdminCosts…, MarketingOutreach'], ['DI…, EMV'], ['INCENTIVES']],
    plain: 'The program costs the CET spreads over a program’s claims: admin, marketing, direct implementation, EM&V.', tech: 'CET ProgramCost fields per program-year, summed from the claims’ WEIGHTED_* columns (sql/06). ReCET shares a program’s costs over its measures by their benefits (ReCET C11).', openbca: 'Base' },
  // -------- column 2: claims
  { id: 'batch', name: 'Claim batch', kind: 'in', col: 1, tables: ['CEDARS_PROTO_BATCH'], fields: [['BATCH_ID', 'PK'], ['SOURCE_FILE, SOURCE_PERIOD'], ['STATUS (LOADED, HELD)']],
    plain: 'One upload of claims; it can be loaded or rolled back as a unit.', tech: 'The 2024, 2025, 2026Q1 and 2026Q2 batches of the CEDARS all-PA claims records; CEDARS_PROTO_LOAD_BATCH / ROLLBACK_BATCH move a batch and rebuild (sql/02, 03).', openbca: 'Base' },
  { id: 'rawClaim', name: 'Claim (as filed)', kind: 'in', col: 1, tables: ['CEDARS_PROTO_RAW_CLAIM'], fields: [['CLAIM_ID', 'PK'], ['PROGRAM_ID', 'FK'], ['BATCH_ID', 'FK'], ['CLAIM_YEAR_QUARTER, MEASURE_ID'], ['365 filed columns']],
    plain: 'A receipt saying “this program installed something this quarter”, exactly as the PA filed it.', tech: 'The raw upload’s 365 columns (DATA_CLEAN_ALL_PAS_CLAIMS_RECORDS shape) + BATCH_ID and LOADED_AT. Amend / withdraw / restore change it and log CEDARS_PROTO_CLAIM_EVENT (sql/05).', openbca: 'Base', explorer: true, compare: true },
  { id: 'claim', name: 'Claim (standardized)', kind: 'in', col: 1, tables: ['CEDARS_PROTO_CLAIM', 'CEDARS_PROTO_CUBE'], fields: [['CLAIM_ID', 'PK FK'], ['SEGMENT, MEASURE_GROUP'], ['TSB, EXPENDITURE, TRC_COST'], ['SITES_HLL (cube)']],
    plain: 'The same claims with standard metrics, ready for every page’s charts.', tech: 'CEDARS_PROTO_BUILD: standardized metrics (EE Ops CEDARS ETL step 1), C&S and ESA flags, measure group; the cube sums them by year x quarter x PA x program x sector x segment x measure.', openbca: 'Base', explorer: true, compare: true },
  { id: 'measure', name: 'Measure (CET input)', kind: 'in', col: 1, tables: ['CEDARS_PROTO_CET_CLAIM_INPUT_V'], fields: [['CLAIM_ID = CEInputID', 'PK FK'], ['MEASURE_ROW (74 CET fields)'], ['PROGRAMCOST_ROW'], ['IOU_AC_Territory, AC_Climate_Zone'], ['AC_Elec_Impact_Profile']],
    plain: 'Each claim written the way the CET reads it: one Measure row and its own ProgramCost row.', tech: 'The EE Ops 05-15 field map (eeops/recet/catalog.MEASURE_MAP) over the loaded claims: ReCET Measure column names, every filed per-unit input.', openbca: 'Mappings', compare: true },
  { id: 'ztrm', name: 'zTRM (eTRM placeholder)', kind: 'in', col: 1, tables: ['CEDARS_PROTO_CET_ZTRM'], fields: [['MEASURE_ID', 'PK'], ['CLIMATE_ZONE', 'PK'], ['UNIT_KWH, UNIT_THERM, UNIT_COST'], ['NTG, EUL, ELEC_SHAPE'], ['TEMPLATE_CLAIM_ID', 'FK']],
    plain: 'A stand-in for the eTRM lookup: typical per-unit values for each measure, from the claims filed with it.', tech: 'Median per-unit values and modal text fields of the 2024-2026 filed claims per measure and per measure x zone. Not eTRM data: it shows what the eTRM connection will fill in.', openbca: 'Base' },
  // -------- column 3: reference and precompute
  { id: 'accElec', name: 'ACC electric (hourly)', kind: 'ref', col: 2, tables: ['EEOPS_RECET_ACC_2026_ELECTRIC_HOURLY', 'EEOPS_RECET_ACC_2024_ELECTRIC_HOURLY', '… _2022, _2021'], fields: [['iou, climate_zone', 'PK'], ['cost_test, year, hour_of_year', 'PK'], ['energy … distribution, GHG'], ['total_avoided_cost ($/MWh)']],
    plain: 'What a kWh saved is worth in every hour of every year, by utility and zone.', tech: 'The CPUC Avoided Cost Calculator, hourly, per IOU x zone x cost test (TRC, SCT Base, SCT High) x year; 2026 ACC covers 2026-2055 (17.3M rows). Loaded from ReCET’s reference library (EE Ops 05-11).', openbca: 'Base', compare: true },
  { id: 'accGas', name: 'ACC gas (quarterly)', kind: 'ref', col: 2, tables: ['EEOPS_RECET_Q2026_ACC2026_GAS_E3AVOIDEDCOSTGASSEQ2028'], fields: [['PA, GS, GP', 'PK'], ['Qac (quarter)', 'PK'], ['Commodity, TD, Total ($/therm)']],
    plain: 'What a therm saved is worth each quarter, by utility, gas sector and seasonal profile.', tech: 'CET’s E3AvoidedCostGasSeq table for the 2026 ACC: 200 quarters from 2026 per PA x gas sector x profile (fuel-substitution profiles included).', openbca: 'Base' },
  { id: 'profiles', name: 'Impact profiles (load shapes)', kind: 'ref', col: 2, tables: ['EEOPS_RECET_IMPACT_PROFILES_CATALOG', 'EEOPS_RECET_PROFILE_SHAPE'], fields: [['id', 'PK'], ['end_use_name, iou, target_sector'], ['climate_zone, hour_of_year'], ['impact (share of annual kWh)']],
    plain: 'When during the year each kind of measure saves electricity: 8,760 shares that add up to 1.', tech: 'ReCET’s profile library: 21,880 catalog rows, 1.6 billion hourly shares (sorted copy for the SQL join, EE Ops 05-13). ReCET matches end use x territory x target sector, else sector-loose; zone, else System.', openbca: 'Base' },
  { id: 'runParams', name: 'Run parameters (discount rates)', kind: 'ref', col: 2, tables: ['CEDARS_PROTO_CET_RUN_PARAMETERS'], fields: [['PA', 'PK'], ['CET_VERSION', 'PK'], ['DISCOUNT_RATE_ANNUAL, _QTR'], ['BASE_YEAR, CO2_GAS']],
    plain: 'How much less a dollar next year is worth today, for each PA.', tech: 'ReCET’s run_parameters.csv, CET’s dbo.E3Settings export, by PA x CET avoided-cost version. DiscountRateQtr = annual / 4 (PG&E 0.0766 / 4 = 0.01915).', openbca: 'Base', compare: true },
  { id: 'release', name: 'CET release by period', kind: 'ref', col: 2, tables: ['EEOPS_REF_BCA_CET_RELEASE'], fields: [['FILING_KIND, FROM_PERIOD', 'PK'], ['CET_RELEASE, ACC_VERSION'], ['CONFIRMED']],
    plain: 'Which CET release and avoided costs priced each claim quarter.', tech: 'Seeded by rule (the newest release built by 45 days after the quarter; the claim year’s ACC), not yet confirmed by Energy Division (EE Ops 05-15).', openbca: 'Base' },
  { id: 'combo', name: 'Avoided-cost combos', kind: 'pre', col: 2, tables: ['CEDARS_PROTO_CET_COMBO'], fields: [['ACC_VERSION', 'PK'], ['COMBO_ID = territory|zone|sector|shape', 'PK'], ['component $/kWh, TOTAL'], ['ROUTE, PROFILE_MATCH']],
    plain: 'A load shape priced once at one place, so every claim on it can reuse it.', tech: 'OpenBCA avoided_cost_load_shape_combos: first-year sum over 8,760 hours of profile share x each TRC component, for every combo the loaded claims use (1,040 per ACC); a sandbox run adds any it lacks.', openbca: 'Precompute', compare: true },
  // -------- column 4: ReCET run and outputs
  { id: 'job', name: 'ReCET job', kind: 'run', col: 3, tables: ['EEOPS_BCA_JOB', 'EEOPS_BCA_JOB_INPUT'], fields: [['JOB_ID', 'PK'], ['ACC_VERSION, SETTINGS'], ['STATUS, STAGE'], ['frozen Measure + ProgramCost rows']],
    plain: 'One run of the CET: its inputs frozen, its state and its settings.', tech: 'The only place a job’s state lives (EE Ops 05-12). CEDARS writes PURPOSE cedars_sandbox / cedars_trace; CALL EEOPS_BCA_RUN_JOB(job) runs ReCET 0.1.95 unmodified in a Python 3.12 procedure.', openbca: 'Finalization' },
  { id: 'result', name: 'Output: claim (measure level)', kind: 'out', col: 3, tables: ['EEOPS_BCA_RESULT'], fields: [['JOB_ID, CE_INPUT_ID', 'PK'], ['TSB, ElecBen, GasBen'], ['TRC/PAC/RIM Ben, Cost'], ['ROW_DATA (every column)']],
    plain: 'What each claim is worth and what it costs, by every cost test.', tech: 'ReCET’s measure-level output, one row per measure, with the full row (incl. ElecValue_<component> when the components setting is on) in ROW_DATA; field meanings in EEOPS_BCA_FIELD_DEF.', openbca: 'Finalization' },
  { id: 'summary', name: 'Output: portfolio', kind: 'out', col: 3, tables: ['EEOPS_BCA_SUMMARY'], fields: [['JOB_ID, GROUP_KIND, GROUP_VALUE', 'PK'], ['METRIC', 'PK'], ['VALUE']],
    plain: 'The run’s totals, by PA, program, segment and year.', tech: 'ReCET portfolio_summary in long form, so a new cost test needs no schema change.', openbca: 'Finalization' },
  { id: 'hourly', name: 'Output: hourly', kind: 'out', col: 3, tables: ['EEOPS_BCA_HOURLY'], fields: [['JOB_ID, SPLIT_KIND, CATEGORY', 'PK'], ['CAL_YEAR, HOUR_OF_YEAR', 'PK'], ['NET_KWH, AVOIDED_USD']],
    plain: 'When the run’s savings happen, hour by hour.', tech: 'ReCET portfolio_8760 arithmetic done in SQL: each measure’s annual net kWh x its profile share, by split (all, sector, end use, zone), with the hour’s TRC avoided cost.', openbca: 'Precompute' },
  { id: 'trace', name: 'Claim trace', kind: 'out', col: 3, tables: ['EEOPS_BCA_TRACE', 'EEOPS_BCA_TRACE_QTR', 'EEOPS_BCA_TRACE_HOURLY', 'EEOPS_BCA_TRACE_BENEFIT'], fields: [['JOB_ID, CLAIM_ID', 'PK'], ['route (META), CHECKS'], ['quarters: QTY x W x DF x U'], ['hours: SHAPE x PRICE']],
    plain: 'How ReCET got one claim’s number, step by step.', tech: 'Recorded as ReCET prices a job with the trace setting (EE Ops 93d): route, every quarter of life, the hourly lookup, gas months and benefits by component; its sums reconcile to ReCET’s own values.', openbca: 'Finalization' },
  { id: 'checks', name: 'Checks and receipt', kind: 'out', col: 3, tables: ['EEOPS_BCA_CHECK', 'EEOPS_BCA_RECEIPT', 'EEOPS_BCA_FINDING'], fields: [['JOB_ID, CHECK_NAME', 'PK'], ['EXPECTED, ACTUAL, PASSED'], ['zip / reference SHA-256'], ['preflight findings']],
    plain: 'Proof the run is right and can be reproduced.', tech: 'Self-checks (sums vs portfolio rows, row counts, engine zip hash), the receipt (engine, adapter and every reference table’s SHA-256, packages, settings) and ReCET’s input findings.', openbca: 'Quality / Publish' },
];

export type Link = { id: string; from: string; to: string; label: string; card: string; join: string; desc: string };
export const LINKS: Link[] = [
  { id: 'pa-program', from: 'pa', to: 'program', label: 'PA', card: 'One to many', join: 'Program.PA = ProgramAdministrator.PA', desc: 'A PA runs many programs; every program belongs to one PA.' },
  { id: 'program-budget', from: 'program', to: 'budget', label: 'PA, PROGRAM_ID', card: 'One to many', join: 'BudgetFiling.PROGRAM_ID = Program.PROGRAM_ID (LEVEL = PROGRAM)', desc: 'A program’s budget and targets, by year and vintage, as filed.' },
  { id: 'program-programCost', from: 'program', to: 'programCost', label: 'PROGRAM_ID', card: 'One to many', join: 'ProgramCost.PROGRAM_ID = Program.PROGRAM_ID', desc: 'A program has one ProgramCost row per program year.' },
  { id: 'program-rawClaim', from: 'program', to: 'rawClaim', label: 'PROGRAM_ID', card: 'One to many', join: 'Claim.PROGRAM_ID = Program.PROGRAM_ID', desc: 'The program is the parent; every claim is a child record and should point to a program on file.' },
  { id: 'batch-rawClaim', from: 'batch', to: 'rawClaim', label: 'BATCH_ID', card: 'One to many', join: 'Claim.BATCH_ID = Batch.BATCH_ID', desc: 'Claims arrive in batches; loading or rolling one back rebuilds every page.' },
  { id: 'rawClaim-claim', from: 'rawClaim', to: 'claim', label: 'CLAIM_ID', card: 'One to one', join: 'CEDARS_PROTO_BUILD(): Claim(standardized).CLAIM_ID = Claim(raw).CLAIM_ID', desc: 'Every raw claim becomes one standardized claim.' },
  { id: 'rawClaim-measure', from: 'rawClaim', to: 'measure', label: 'CLAIM_ID = CEInputID', card: 'One to one (view)', join: 'MEASURE_ROW:CEInputID = Claim.CLAIM_ID', desc: 'Each claim is written as the CET’s Measure row and its own ProgramCost row.' },
  { id: 'ztrm-measure', from: 'ztrm', to: 'measure', label: 'MeasureID (+ zone)', card: 'Many to one (lookup)', join: 'zTRM.MEASURE_ID = Measure.MeasureID AND zTRM.CLIMATE_ZONE IN (Measure.AC_Climate_Zone, \'ALL\')', desc: 'The lookup the sandbox uses to fill in what a file leaves out (eTRM placeholder).' },
  { id: 'ztrm-template', from: 'ztrm', to: 'rawClaim', label: 'TEMPLATE_CLAIM_ID', card: 'Many to one', join: 'zTRM.TEMPLATE_CLAIM_ID = Claim.CLAIM_ID', desc: 'Each zTRM measure points at a filed claim whose Measure row supplies the fields no one sets.' },
  { id: 'measure-profiles', from: 'measure', to: 'profiles', label: 'end use, territory, sector', card: 'Many to one (lookup)', join: 'catalog.end_use_name = AC_Elec_Impact_Profile AND iou_ac_territory = IOU_AC_Territory AND UPPER(target_sector) = UPPER(AC_Elec_Target_Sector)', desc: 'Which 8,760 shape spreads the claim’s annual kWh.' },
  { id: 'measure-accElec', from: 'measure', to: 'accElec', label: 'territory, zone', card: 'Many to one (lookup)', join: 'ACC.iou = route(IOU_AC_Territory, zone) AND ACC.climate_zone = \'CZ\' || zone (stand-in or mean if not covered)', desc: 'Whose hourly avoided costs price the claim’s electricity.' },
  { id: 'measure-accGas', from: 'measure', to: 'accGas', label: 'PA, gas sector, profile', card: 'Many to one (lookup)', join: 'ACCgas.PA = IOU_AC_Territory AND GS = AC_Gas_Target_Sector AND GP = AC_Gas_Impact_Profile', desc: 'Whose quarterly gas avoided costs price the claim’s therms.' },
  { id: 'accElec-combo', from: 'accElec', to: 'combo', label: 'ACC version', card: 'One to many', join: 'Combo = SUM over hours of profile share x ACC component (first year)', desc: 'A combo is one shape priced on one ACC route.' },
  { id: 'profiles-combo', from: 'profiles', to: 'combo', label: 'profile id', card: 'One to many', join: 'Combo.PROFILE_ID = Catalog.id', desc: 'Many combos share one impact profile.' },
  { id: 'release-rawClaim', from: 'release', to: 'rawClaim', label: 'claim quarter', card: 'One to many', join: 'Release.FROM_PERIOD = Claim.CLAIM_YEAR_QUARTER', desc: 'Which CET release and ACC priced a claim when it was filed.' },
  { id: 'runParams-job', from: 'runParams', to: 'job', label: 'PA, ACC', card: 'Many to one (lookup)', join: 'RunParameters.PA = ProgramCost.PA AND CET_VERSION = the ACC’s version', desc: 'The discount rates a run uses for each PA (non-IOU programs are costed as SCE’s, as CEDARS passes them to CET).' },
  { id: 'measure-job', from: 'measure', to: 'job', label: 'frozen rows', card: 'Many to many', join: 'JOB_INPUT(KIND = measure).ROW_DATA = Measure.MEASURE_ROW', desc: 'A job freezes the Measure rows it prices; a later change to a claim never changes a past run.' },
  { id: 'programCost-job', from: 'programCost', to: 'job', label: 'frozen rows', card: 'Many to many', join: 'JOB_INPUT(KIND = programcost).ROW_DATA = ProgramCost row', desc: 'A job freezes the ProgramCost rows it spreads.' },
  { id: 'job-result', from: 'job', to: 'result', label: 'JOB_ID', card: 'One to many', join: 'Result.JOB_ID = Job.JOB_ID', desc: 'Every priced measure gets one result row.' },
  { id: 'result-summary', from: 'result', to: 'summary', label: 'JOB_ID', card: 'Many to one (sum)', join: 'SUM(Result.metric) = Summary(GROUP_KIND = portfolio).VALUE', desc: 'The portfolio rows are the measure rows summed; a self-check proves it.' },
  { id: 'result-hourly', from: 'result', to: 'hourly', label: 'JOB_ID', card: 'Many to many', join: 'Hourly = SUM over measures of annual net kWh x profile share(hour)', desc: 'The hourly output spreads every measure over the year.' },
  { id: 'job-trace', from: 'job', to: 'trace', label: 'JOB_ID, CLAIM_ID', card: 'One to one', join: 'Trace.JOB_ID = Job.JOB_ID AND Trace.CLAIM_ID = SETTINGS:trace', desc: 'A job with the trace setting records how it priced that one claim.' },
  { id: 'job-checks', from: 'job', to: 'checks', label: 'JOB_ID', card: 'One to many', join: 'Check.JOB_ID = Job.JOB_ID', desc: 'A job is SUCCEEDED only when every self-check passes.' },
];

/** Box geometry: columns at fixed x, boxes stacked with gaps. */
export const BOX_W = 236;
const COL_X = [16, 292, 568, 844];
const HEAD = 30;
const ROW = 19;
export function layout() {
  const y = [16, 16, 16, 16];
  const pos: Record<string, { x: number; y: number; h: number }> = {};
  for (const e of ENTITIES) {
    const h = HEAD + ROW * e.fields.length + 8;
    pos[e.id] = { x: COL_X[e.col], y: y[e.col], h };
    y[e.col] += h + 26;
  }
  return { pos, width: COL_X[3] + BOX_W + 16, height: Math.max(...y) + 4, HEAD, ROW };
}
