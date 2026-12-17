-- ==========================================================================
-- 07 -- CEDARS prototype: seed the traced example claims (run after 06)
-- ==========================================================================
-- Under the hood follows one claim through the pipeline using ReCET's own
-- trace of it (EEOPS_BCA_TRACE*). This queues one traced ReCET hourly job per
-- example and runs them in one call (about a minute each). Re-runnable: it
-- adds new jobs; the app shows the newest succeeded trace of each claim.
-- Chosen 12/2026 from the 2025 claims to cover the main cases (filed values as
-- they are, including CEDARS quirks such as a water heater on a lighting shape).
-- ==========================================================================

USE ROLE CPUC_ED_TITLE20_RL;
USE WAREHOUSE CPUC_ED_TITLE20_S_WH;
USE SCHEMA CPUC_ED_DB.ENERGY_EFFICIENCY;

CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_QUEUE_TRACE(
  'BAY-2025-Com-NMEC-2023-TU-revised', 'BayREN commercial lighting (meter-based), priced on PG&E avoided costs', 'seeded', 1);
CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_QUEUE_TRACE(
  'SCE-2025-Q5_21634477', 'SCE agricultural LED grow lighting, CZ14', 'seeded', 2);
CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_QUEUE_TRACE(
  'SCE-2025-Q3_20733557', 'SCE commercial heat pump water heater replacing gas (fuel substitution)', 'seeded', 3);
CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_QUEUE_TRACE(
  'SCG-2025-SCG3935-13860468-7568418', 'SoCalGas residential duct sealing, CZ13 (electric and gas)', 'seeded', 4);
CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_QUEUE_TRACE(
  'SCG-2025-SCG3890-13822603-7519838', 'SoCalGas greenhouse heat curtain (gas savings)', 'seeded', 5);
CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_QUEUE_TRACE(
  'PGE-2025-HEC-25-02-Audit', 'PG&E home energy checkup (residential HVAC shape, system zone)', 'seeded', 6);

-- Run every queued example in one call (EE Ops 05-14).
EXECUTE IMMEDIATE $$
DECLARE
  ids ARRAY;
  msg VARCHAR;
BEGIN
  SELECT ARRAY_AGG(e.JOB_ID) INTO :ids FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_CET_EXAMPLE e
    JOIN CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_BCA_JOB j ON j.JOB_ID = e.JOB_ID AND j.STATUS = 'QUEUED';
  CALL CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_BCA_RUN_JOBS(:ids) INTO :msg;
  RETURN msg;
END;
$$;
