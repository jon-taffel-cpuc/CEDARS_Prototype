/**
 * The pipeline from a filed claim to published results, in OpenBCA's layers
 * (Base, Mappings, Precompute, Finalization) plus two added stages (Quality,
 * Publish). Each step shows the code that really runs (excerpts copied from
 * the files named, trimmed where marked …) and ReCET's own formula reference
 * (recet/docs/CALCULATIONS.md, recet-0.1.95.zip). Client-safe.
 */

export type Layer = 'Base' | 'Mappings' | 'Precompute' | 'Finalization' | 'Quality' | 'Publish';
export type Snippet = { file: string; lang: 'sql' | 'python' | 'ts' | 'text'; code: string };
export type Step = { n: number; title: string; layer: Layer; added?: boolean; what: string; why: string; inputs: string[]; output: string; docs?: string; code: Snippet[] };

export const LAYER_COLOR: Record<Layer, string> = {
  Base: '#1d6dc4',
  Mappings: '#0b2e5f',
  Precompute: '#0a7a52',
  Finalization: '#c2410c',
  Quality: '#6a4ce2',
  Publish: '#5b6675',
};

export const STEPS: Step[] = [
  {
    n: 1, title: 'Ingest', layer: 'Base',
    what: 'The PA’s claims file lands as a batch: every row keeps the filing’s exact 365 columns, plus the batch it came in and when it was loaded.',
    why: 'Files arrive in many shapes. Keeping the raw row untouched means any later result can be traced back to exactly what was filed, and a batch can be rolled back whole.',
    inputs: ['upload'], output: 'rawClaim',
    code: [
      { file: 'sql/02_claims_landing.sql', lang: 'sql', code: `CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM
  LIKE CPUC_ED_DB.ENERGY_EFFICIENCY.DATA_CLEAN_ALL_PAS_CLAIMS_RECORDS;
ALTER TABLE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM ADD COLUMN IF NOT EXISTS BATCH_ID VARCHAR;
ALTER TABLE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM ADD COLUMN IF NOT EXISTS LOADED_AT TIMESTAMP_LTZ;` },
      { file: 'sql/03_build.sql · CEDARS_PROTO_LOAD_BATCH', lang: 'sql', code: `  BEGIN TRANSACTION;
  INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM
    SELECT * FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_HOLD_CLAIM WHERE BATCH_ID = :P_BATCH_ID;
  UPDATE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM SET LOADED_AT = CURRENT_TIMESTAMP() WHERE BATCH_ID = :P_BATCH_ID;
  DELETE FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_HOLD_CLAIM WHERE BATCH_ID = :P_BATCH_ID;
  …
  COMMIT;
  CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUILD() INTO :v_build;` },
    ],
  },
  {
    n: 2, title: 'Validate', layer: 'Base',
    what: 'ReCET’s preflight checks every input row before pricing: IDs unique, quarters well formed, a known territory, numbers numeric, lives not negative, RUL within EUL, an ACC that applies to the program year. Errors stop the run; warnings are kept with it.',
    why: 'Bad inputs make bad results. A run that prices anyway records exactly which rows broke which rule, so the filer can fix the file rather than the number.',
    inputs: ['measureRow'], output: 'findings', docs: 'C17 Validation, deliberate differences from CET, and limitations',
    code: [
      { file: 'recet/preflight.py (ReCET 0.1.95)', lang: 'python', code: `        rep.add("error", "duplicate_id", "CEInputID must be unique (results are keyed on it)", int(dup.nunique()), dup.unique(), _cells("Measure", dupmask, "CEInputID"))
    …
        rep.add("error", "bad_claim_year_quarter", "ClaimYearQuarter must look like 2028Q1", int(bad_cyq.sum()), df["ClaimYearQuarter"][bad_cyq].unique(),
    …
        rep.add("error", "bad_iou", f"IOU_AC_Territory must be one of {sorted(VALID_PA)} (the run prices each measure in that territory)",
    …
            rep.add("error", "blank_required_value", f"{col} is blank (CET requires a value; enter 0 if there is none)", int(blank.sum()),
    …
        rep.add("error", "rul_above_eul", "RUL_Yrs is greater than EUL_Yrs: the remaining useful life of the existing equipment cannot exceed the measure's life",` },
      { file: 'deploy/sql/vendor/recet_sf_run.py (EE Ops) · findings', lang: 'python', code: `# ReCET's preflight issues and CEDARS filing-rule findings land in EEOPS_BCA_FINDING
# (SOURCE preflight | filing_rules, SEVERITY error | warning | info, RULE_ID = ReCET issue code),
# and "preflight_errors" is recorded as a check: reported, never a failure.` },
    ],
  },
  {
    n: 3, title: 'Map to combos', layer: 'Mappings',
    what: 'The claim becomes a CET Measure row, then is routed: which ReCET impact profile spreads its kWh (end use x territory x target sector, else sector-loose; its zone, else System), and whose hourly avoided costs price it (the utility’s own zone, a documented stand-in, or the utility’s mean).',
    why: 'A REN in the Bay Area uses PG&E avoided costs; SoCalGas electric savings use SCE’s, except in PG&E zones. A claim on a route with no profile cannot be shaped at all.',
    inputs: ['rawClaim', 'profiles', 'accElec'], output: 'route', docs: 'C3 Avoided-cost data · C4 Load shapes',
    code: [
      { file: 'sql/06_cet.sql · CEDARS_PROTO_CET_CLAIM_INPUT_V (EE Ops 05-15 field map)', lang: 'sql', code: `SELECT c.CLAIM_ID, …,
  OBJECT_CONSTRUCT_KEEP_NULL(
    'CEInputID', c.CLAIM_ID, 'PrgID', c.PROGRAM_ID, 'ClaimYearQuarter', c.CLAIM_YEAR_QUARTER, 'Sector', c.MEASURE_SECTOR,
    …
    'AC_Elec_Impact_Profile', c.MEASURE_ELECTRIC_END_USE_SHAPE, 'AC_Elec_Target_Sector', c.TARGET_SECTOR,
    …
    'NumUnits', c.NUMBER_OF_UNITS, 'UnitkWh1stBaseline', c.UNIT_KWH_FIRST_BASELINE, …
    'IOU_AC_Territory', COALESCE(c.IOU_AC_TERRITORY, IFF(c.PA IN ('PGE', 'SCE', 'SCG', 'SDGE'), c.PA, NULL)), …
  ) AS MEASURE_ROW, …
FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW_CLAIM c;` },
      { file: 'recet/pipeline/real_impact_profiles.py', lang: 'python', code: `def match_profile_id(shape_key: str, iou: str, target_sector: str) -> tuple[int | None, bool]:
    """Returns (profile_id, exact_match). profile_id is None if even the
    loose (end_use_name, iou) fallback found nothing."""
    key = (shape_key, iou, str(target_sector).upper())
    pid = _exact_key_index().get(key)
    if pid is not None:
        return pid, True
    pid = _loose_key_index().get((shape_key, iou))
    return pid, False` },
      { file: 'recet/pipeline/real_avoided_cost_v2.py', lang: 'python', code: `def _resolve_zone(iou_label: str, cz_label: str) -> tuple[str, str, bool]:
    """Shared (iou, zone) -> real (iou, zone) resolution: the documented missing-zone
    substitution first, then real coverage, else a signal to fall back to a blended mean
    across that IOU's own covered zones. …"""
    if (iou_label, cz_label) in MISSING_ZONE_SUBSTITUTE:
        iou_label, cz_label = MISSING_ZONE_SUBSTITUTE[(iou_label, cz_label)]
        return iou_label, cz_label, False
    covered = _covered_zones()[iou_label]
    if cz_label in covered:
        return iou_label, cz_label, False
    return iou_label, cz_label, True` },
    ],
  },
  {
    n: 4, title: 'Savings factors', layer: 'Precompute',
    what: 'Per-unit savings become the claim’s quantities: units x installation rate x realization rate x unit savings, first year and over the life (with a second baseline after the remaining useful life), net = gross x (NTG + market effects).',
    why: 'Claimed savings are adjusted to what was installed, verified, and caused by the program. CEDARS files claims with CET’s 5% market effects, so the sandbox does too.',
    inputs: ['measureRow'], output: 'savings', docs: 'C19 Savings quantities, discounted savings and levelized values',
    code: [
      { file: 'recet/run_poc.py · savings_outputs', lang: 'python', code: `    """CET's savings quantities per measure (CalcSavings …), gross and net (net = x (NTG + MEB)):

        FirstYear = Q x IR x RR x ( w1 x a1 + w2 x a2 )                           (w1 / w2 from _first_year_weights)
        Lifecycle = Q x IR x RR x EUL x a1                                       when RUL = 0
                  = Q x IR x RR x ( a1 x RUL + a2 x (EUL - RUL) )                 when RUL > 0
        Annual    = Lifecycle / EUL                                              (the lifetime average)
    …"""
    for name, (units_x_ir_x_rr, unit_amount_1st_baseline, unit_amount_2nd_baseline, ntg) in _savings_quantities(m).items():
        first_year_gross = units_x_ir_x_rr * (first_year_share_1st * unit_amount_1st_baseline + first_year_share_2nd * unit_amount_2nd_baseline)
        …
        ntg_plus_meb = ntg + meb
        out[f"FirstYearGross{name}"], out[f"FirstYearNet{name}"] = first_year_gross.to_numpy(), (first_year_gross * ntg_plus_meb).to_numpy()` },
    ],
  },
  {
    n: 5, title: 'Avoided-cost combos', layer: 'Precompute',
    what: 'The route’s profile is priced against each ACC component hour by hour: the sum over 8,760 hours of profile share x component $/kWh is what one annual kWh on this shape, here, is worth in a year.',
    why: 'Savings at 5 pm in August are worth far more than at 3 am in April. A combo captures that once, so every claim on the same shape and place reuses it, and it shows which components carry the value.',
    inputs: ['profiles', 'accElec'], output: 'combo', docs: 'C5.1 (implementation note: U is computed once per route)',
    code: [
      { file: 'sql/06_cet.sql · CEDARS_PROTO_CET_BUILD_COMBOS', lang: 'sql', code: `  v AS (
    SELECT r.T, r.CZ, r.TS, r.SHAPE, SUM(s.W) WSUM,
           SUM(s.W * x.EN) EN, SUM(s.W * x.LO) LO, SUM(s.W * x.AN) AN, SUM(s.W * x.GC) GC, SUM(s.W * x.TR) TR, SUM(s.W * x.DI) DI,
           SUM(s.W * x.GCAP) GCAP, SUM(s.W * x.GA) GA, SUM(s.W * x.GR) GR, SUM(s.W * x.ME) ME, SUM(s.W * x.AQ) AQ, SUM(s.W * x.TOT) TOT,
           SUM(IFF(x.HR BETWEEN 16 AND 20, s.W, 0)) W49, SUM(IFF(x.HR BETWEEN 16 AND 20, s.W * x.TOT, 0)) V49,
           MAX_BY(x.HR, s.W * x.TOT) PK
      FROM r JOIN s ON s.T = r.T AND s.CZ = r.CZ AND s.TS = r.TS AND s.SHAPE = r.SHAPE
      JOIN (SELECT * FROM a UNION ALL SELECT * FROM ab) x ON x.IOU = r.AIOU AND x.ZONE = COALESCE(r.AZONE, '*') AND x.H = s.H
     GROUP BY 1, 2, 3, 4
  )` },
    ],
  },
  {
    n: 6, title: 'Hourly allocation', layer: 'Precompute',
    what: 'For each year of the claim’s life the profile is aligned to the ACC calendar’s weekdays and multiplied by that year’s hourly price; within each calendar quarter the products are summed into U, $ per annual kWh. ReCET does this join in Snowflake SQL.',
    why: 'Pricing each hour before summing is what makes the CET hourly: a measure that saves at the 5 pm peak earns far more than one saving the same kWh overnight.',
    inputs: ['profiles', 'accElec'], output: 'hours', docs: 'C2.2 Hours in a quarter · C4.2 calendar alignment · C5.1',
    code: [
      { file: 'recet/pipeline/real_impact_profiles.py', lang: 'python', code: `def alignment_offset_days(represents_year: int, acc_year: int | None = None) -> int:
    """Days to rotate a profile drawn on \`represents_year\`'s calendar so its weekdays land on the ACC's (2018's): the signed weekday difference, taken as the
    shorter way round the week (-3..+3), so a profile's seasons move at most three days. …"""
    acc_year = acc_calendar_year() if acc_year is None else acc_year
    d = (datetime.date(acc_year, 1, 1).weekday() - datetime.date(represents_year, 1, 1).weekday()) % 7
    return d - 7 if d > 3 else d` },
      { file: 'deploy/sql/vendor/recet_sf.py (EE Ops) · make_price_real_hourly_sql', lang: 'python', code: `    """ReCET's engine.price_real_hourly with U from SQL. The body is ReCET's (0.1.95) apart from fill_value_per_unit_quantity and the
    batched query before it; a route whose profile or series is not lazy (a user-supplied profile) is priced exactly as ReCET does."""
    …
        for g, (shape, represents_year) in profile_by_route.items():
            if sql_ok and isinstance(shape, LazyShape):
                offsets[g] = rip.alignment_offset_days(int(represents_year))
                wanted += backend.u_wanted(shape, offsets[g], acc_by_route[g])
        backend.quarter_sums(wanted)` },
    ],
  },
  {
    n: 7, title: 'Discount factors', layer: 'Precompute',
    what: 'Every quarter of the claim’s life gets its weight (1, or the fraction of a partial last quarter) and its discount factor DF(k) = 1 / Rqf ^ Qac, with Rqf = 1 + the PA’s quarterly CET rate and Qac counted from Q1 of the run’s First Year.',
    why: 'Benefits arrive over many years; discounting puts them in today’s dollars. CET discounts quarterly, at each PA’s own rate (PG&E 7.66% a year, 1.915% a quarter).',
    inputs: ['runParams'], output: 'quarters', docs: 'C2.1 The quarters a measure delivers savings · C2.4 Discounting',
    code: [
      { file: 'recet/pipeline/engine.py · price_real_hourly_per_measure', lang: 'python', code: `        quarterly_discount_factor = 1.0 + get_discount_rate_qtr(m)          # CalcCE's Rqf

        eul_quarters = float(m["EUL_Yrs"]) * 4.0                            # CalcCE's eulq
        whole_quarters = int(eul_quarters)
        last_quarter_fraction = eul_quarters - whole_quarters  # prorates the final quarter, per real CalcCE
        n_priced_quarters = whole_quarters + (1 if last_quarter_fraction > 1e-9 else 0)
        …
        for k in range(n_priced_quarters):
            quarters_since_claim_year = (claim_quarter - 1) + k  # 0-based quarters elapsed since the claim year's own Q1
            priced_year = claim_year + quarters_since_claim_year // 4
            priced_quarter = quarters_since_claim_year % 4  # 0=Q1 .. 3=Q4
            …
            quarters_from_first_year = (priced_year - base_year) * 4 + priced_quarter  # CalcCE's Qac: quarters since the First Year's own Q1
            discount_factor = 1.0 / (quarterly_discount_factor ** quarters_from_first_year)` },
    ],
  },
  {
    n: 8, title: 'Value calculation', layer: 'Finalization',
    what: 'Each quarter’s value is QTY x weight x DF x U; their sum is the claim’s lifetime electric value. Gas is the same with monthly gas profiles and the ACC’s gas prices. A fuel-substitution claim’s negative value is booked as a supply cost, not a negative benefit.',
    why: 'This is where energy saved becomes dollars the system does not spend. With the components setting ReCET prices each ACC component on its own, so the value splits into energy, capacity, T&D and GHG.',
    inputs: ['quarters', 'hours', 'accGas'], output: 'benefits', docs: 'C5 Lifetime value of each fuel · C6 Benefit / supply-cost split',
    code: [
      { file: 'recet/pipeline/engine.py · price_real_hourly_per_measure', lang: 'python', code: `            quantity_this_quarter = _baseline_quantity_in_quarter(k, rul_quarters, quantity_1st, quantity_2nd)
            hourly_value = profile_x_price_by_year[priced_year] * quantity_this_quarter

            q_start, q_end = QUARTER_BOUNDS[priced_quarter]
            is_last = k == n_priced_quarters - 1
            quarter_weight = last_quarter_fraction if (is_last and last_quarter_fraction > 1e-9) else 1.0

            quarter_value = float(hourly_value[q_start:q_end].sum()) * quarter_weight
            …
            rows.append({ "CEInputID": m["CEInputID"], "Year": priced_year, "Quarter": priced_quarter + 1,
                          "QuarterValuePV": quarter_value * discount_factor })` },
      { file: 'recet/docs/CALCULATIONS.md · C5.1, C6.1', lang: 'text', code: `V_elec = SUM over k of  phased(k; S1e', S2e') * w(k) * DF(k) * SUM over hours i in quarter(k) of  shape_year(k)(i) * AC(y*(k), i)

fuel-substitution measure (Fuel_Sub_Flag):   Ben = pos(V)        SupplyCost = pos(-V)
every other measure:                           Ben = V (signed)    SupplyCost = 0` },
    ],
  },
  {
    n: 9, title: 'Cost assembly', layer: 'Finalization',
    what: 'Participant costs are one-time flows at the claim quarter: measure cost less incentives, x the cost NTG, plus market effects. Program costs are summed per program, discounted annually, and shared over the program’s measures in proportion to their positive benefits (Wtd* fields).',
    why: 'TRC counts what everyone pays; PAC counts only what the program administrator pays. How program overhead is spread decides which measures look cost-effective.',
    inputs: ['programCost', 'measureRow'], output: 'costs', docs: 'C8 Participant costs and incentives · C11 Program costs and their weighting',
    code: [
      { file: 'recet/docs/CALCULATIONS.md · C8, C11', lang: 'text', code: `RebatesandIncentsPV = (IncentsDI + Rebates) / PVF
GrossParticipantCostPV       = GrossMeasCostPV - (IncentsDI + Rebates) / PVF
NetParticipantCostPV         = NTGc * (GrossParticipantCostPV + ExcessIncentivesPV)
NetParticipantCostAdjustedPV = NetParticipantCostPV + MarkEffectPlusExcessIncPV                     (what the TRC / SCT costs use)

SumCostsNPV    (program) = SUM_r T_r / Raf(PA_r) ^ (Year_r - F)                     annual discounting
share_m = B_m / SUM over the program's measures of B      (B_m = pos(ElecBen) + pos(GasBen) + pos(WaterEnergyBen) + pos(OtherBen))
WeightedProgramCost = share_m * SumCosts                 nominal (undiscounted) dollars
Wtd<field>        = share_m * SUM_r <field>_r` },
      { file: 'lib/cet-server.ts · createRun (the sandbox’s ProgramCost row)', lang: 'ts', code: `  const pc: Record<string, unknown> = {
    PrgID: req.programId,
    PrgYear: priorYear ?? Math.max(...years),
    ClaimYearQuarter: req.rows.map((r) => String(r.ClaimYearQuarter)).sort()[0],
    PA: costPa(req.pa),          // CEDARS passes a non-IOU program's costs to CET as SCE's
  };
  for (const f of COST_FIELDS) pc[f] = Number(req.costs.find((c) => c.field === f)?.amount ?? 0);` },
    ],
  },
  {
    n: 10, title: 'Cost tests', layer: 'Finalization',
    what: 'Benefits and costs are combined by the cost-test set in force (EE-2026): TSB, TRC, PAC and RIM (and the societal tests when on), each ratio = benefits / costs, at claim level and summed for programs, PAs and the portfolio.',
    why: 'Each test answers a different question: good for California (TRC), for the program budget (PAC), for rates (RIM). TSB is the CPUC’s goal metric.',
    inputs: ['benefits', 'costs'], output: 'tests', docs: 'C12 The cost tests and ratios',
    code: [
      { file: 'recet/docs/CALCULATIONS.md · C12 (generated from cost-test set EE-2026)', lang: 'text', code: `TotalSystemBenefit = ElecBen + GasBen + WaterEnergyBen + OtherBen - ElecSupplyCost - GasSupplyCost - WaterEnergyCost - OtherCost

TRC  (Total Resource Cost; TRC avoided costs, primary discount rate; program costs shared as share_TRC)
  TRCBen = ElecBen + GasBen + WaterEnergyBen + OtherBen + TaxCredits
  TRCCostNoAdmin = RebatesandIncentsPV + NetParticipantCostAdjustedPV + ElecSupplyCost + GasSupplyCost + WaterEnergyCost + OtherCost
  TRCCost = share_TRC * SumCostsNPV + TRCCostNoAdmin
  TRCRatio = ratio(TRCBen, TRCCost)

PAC  (Program Administrator Cost)
  PACBen = ElecBen + GasBen + WaterEnergyBen + OtherBen
  PACCostNoAdmin = RebatesandIncentsPV + ElecSupplyCost + GasSupplyCost + WaterEnergyCost + OtherCost
  PACCost = share_TRC * SumCostsNPV + PACCostNoAdmin
  PACRatio = ratio(PACBen, PACCost)` },
    ],
  },
  {
    n: 11, title: 'Reconcile', layer: 'Quality', added: true,
    what: 'Before anything is published the run checks itself: every output summed over the measures must equal the portfolio row, the row counts must match, the engine zip’s hash must match the registry, and a traced claim’s quarter rows must add up to ReCET’s own value. Here the claim’s ReCET value is also set beside what was filed.',
    why: 'Staff asked for a system that checks itself. A job is SUCCEEDED only when every check passes, and a difference from the filed CET is visible, not hidden.',
    inputs: ['tests', 'rawClaim'], output: 'checks',
    code: [
      { file: 'deploy/sql/vendor/recet_sf_run.py (EE Ops) · ingest', lang: 'python', code: `        ok = check(s, job_id, "row_count", len(priced) >= n_in, expected=n_in, actual=len(priced),
                   detail="measure-level rows vs input rows (a statewide allocation adds rows)")
        got = rows(s, f"SELECT COUNT(*) FROM {FQ}.EEOPS_BCA_RESULT WHERE JOB_ID = ?", [job_id])[0][0]
        ok &= check(s, job_id, "rows_loaded", got == len(ml), expected=len(ml), actual=got)
        port = ps[ps["group"] == "portfolio"]
        for metric in ("TotalSystemBenefit", "TRCBen", "TRCCost", "PACBen", "PACCost", "ElecBen", "GasBen"):
            …
            ok &= check(s, job_id, f"{metric}_sum", abs(have - ex - want) <= 1e-9 * max(1.0, abs(want)) + 1e-6, expected=want, actual=have - ex,
                        detail="sum of the priced measure rows (less excluded groups) = the portfolio row")` },
    ],
  },
  {
    n: 12, title: 'Publish', layer: 'Publish', added: true,
    what: 'The results are written to versioned output tables keyed by the job, with a receipt that names the engine release and the SHA-256 of the engine zip, the adapter and every reference table read, the package versions and the settings. The run folder’s files are kept for download.',
    why: 'Anyone can reproduce or audit the result later because each output points back to its exact inputs: the frozen rows, the reference tables and the code.',
    inputs: ['checks'], output: 'receipt',
    code: [
      { file: 'deploy/sql/05_cet/05-12_bca_tables.sql (EE Ops) · EEOPS_BCA_RECEIPT', lang: 'sql', code: `CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_BCA_RECEIPT (
  JOB_ID          VARCHAR NOT NULL,
  ENGINE_RELEASE  VARCHAR,
  ZIP_SHA256      VARCHAR COMMENT 'SHA-256 of the ReCET zip the procedure imported',
  ADAPTER_SHA256  VARCHAR COMMENT 'SHA-256 of recet_sf.py + recet_sf_run.py',
  REFERENCE       VARIANT COMMENT '[{rel_path, table, sha256, rows}] of every EEOPS_RECET_ table the run read (EEOPS_RECET_LIBRARY)',
  PACKAGES        VARIANT COMMENT 'pandas / numpy / pyarrow versions in the procedure',
  RUN_SETTINGS    VARIANT COMMENT 'ReCET run_settings.json (config, ACC, cost-test set, totals)',
  …
  PINS_MATCH      BOOLEAN COMMENT 'zip and reference SHA-256 equal what the job and the engine registry expect',
  …
) COMMENT = 'EE Ops BCA: how each run was made (traceability)';` },
    ],
  },
];

/** Dataset labels for the flow row; keys match the step inputs/outputs. */
export const DATASETS: Record<string, string> = {
  upload: 'claims file (CSV)',
  rawClaim: 'CEDARS_PROTO_RAW_CLAIM',
  measureRow: 'EEOPS_BCA_JOB_INPUT (Measure row)',
  programCost: 'EEOPS_BCA_JOB_INPUT (ProgramCost row)',
  findings: 'EEOPS_BCA_FINDING',
  profiles: 'EEOPS_RECET_PROFILE_SHAPE',
  accElec: 'EEOPS_RECET_ACC_<v>_ELECTRIC_HOURLY',
  accGas: 'ACC gas (E3AvoidedCostGasSeq)',
  runParams: 'run parameters (E3Settings)',
  route: 'EEOPS_BCA_TRACE.META (route)',
  savings: 'EEOPS_BCA_RESULT (savings)',
  combo: 'CEDARS_PROTO_CET_COMBO',
  hours: 'EEOPS_BCA_TRACE_HOURLY',
  quarters: 'EEOPS_BCA_TRACE_QTR',
  benefits: 'EEOPS_BCA_TRACE_BENEFIT',
  costs: 'EEOPS_BCA_RESULT (costs)',
  tests: 'EEOPS_BCA_RESULT (cost tests)',
  checks: 'EEOPS_BCA_CHECK + TRACE.CHECKS',
  receipt: 'EEOPS_BCA_RECEIPT + _FILE',
};
