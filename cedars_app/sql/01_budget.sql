-- ==========================================================================
-- 01 -- CEDARS prototype: budget filings
-- ==========================================================================
-- Budgets compiled from the PAs' filings in References/Budget filings (plus
-- the 2025 all-PA filing summary from the EE Ops workspace) by
-- etl/compile_budgets.py, which loads CEDARS_PROTO_BUDGET_FILING and
-- CEDARS_PROTO_BUDGET_SOURCE. Idempotent: run before the compile script.
--
-- VINTAGE
--   ANNUAL_FILING  CEDARS all-PA filing summary / statewide program filing (one PY)
--   TUAL           advice-letter appendix, TUAL vintage (T2 2.1 / 2.3, 2.1b / 2.3b, A1 "TUAL Filing")
--   MCAL           advice-letter appendix, mid-cycle update (T2 2.1a / 2.3a, A1 "Updated MCAL Forecasts")
--   BP_APP         business-plan application appendix (0 Validations, Tab 4 PA spending request)
-- LEVEL  PA | SECTOR | SEGMENT | PROGRAM
-- METRIC BUDGET | TSB | TSB_GOAL | TRC | PAC | OBF_LOAN_POOL | ED_OVERSIGHT | BUDGET_CAP
--
-- Budget = "Total Budget w/o OBF Loan Pool" (includes EM&V), the same basis as
-- the filing summary's Budget column.
-- ==========================================================================

USE ROLE CPUC_ED_TITLE20_RL;
USE WAREHOUSE CPUC_ED_TITLE20_S_WH;
USE SCHEMA CPUC_ED_DB.ENERGY_EFFICIENCY;

CREATE STAGE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_RAW
  ENCRYPTION = (TYPE = 'SNOWFLAKE_SSE')
  DIRECTORY = (ENABLE = TRUE)
  COMMENT = 'CEDARS prototype: raw uploads (budget/, claims/) kept for provenance';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_SOURCE (
  SOURCE_FILE   VARCHAR,
  SOURCE_SHA    VARCHAR,
  FAMILY        VARCHAR,   -- ANNUAL_FILING_CSV | STATEWIDE_CSV | AL_APPENDIX | AL_PROGRAM_TABLE | BP_APPENDIX | OTHER
  PA            VARCHAR,
  STATUS        VARCHAR,   -- USED | DUPLICATE | EXCLUDED_TEST_TEMPLATE | EXCLUDED_NOTE | EXCLUDED_UNRECOGNIZED
  DUPLICATE_OF  VARCHAR,
  N_ROWS        NUMBER,
  STAGE_PATH    VARCHAR,
  NOTE          VARCHAR,
  LOADED_AT     TIMESTAMP_LTZ
) COMMENT = 'CEDARS prototype: every budget file seen by the compile, what it is and whether it was used';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_FILING (
  PA            VARCHAR,
  PROGRAM_YEAR  NUMBER(4, 0),   -- NULL for multi-year values (PERIOD)
  PERIOD        VARCHAR,        -- '2026' or '2024-2027'
  VINTAGE       VARCHAR,
  LEVEL         VARCHAR,
  SECTOR        VARCHAR,
  SEGMENT       VARCHAR,
  PROGRAM_ID    VARCHAR,
  PROGRAM_NAME  VARCHAR,
  PROGRAM_TYPE  VARCHAR,
  TARGET_EXEMPT BOOLEAN,
  METRIC        VARCHAR,
  VALUE         FLOAT,
  COLUMN_LABEL  VARCHAR,        -- header as filed, e.g. 'PY 2024-Actual'
  SOURCE_FILE   VARCHAR,
  SOURCE_SHA    VARCHAR,
  SHEET         VARCHAR,
  SOURCE_ROW    NUMBER,
  LOADED_AT     TIMESTAMP_LTZ
) COMMENT = 'CEDARS prototype: budget filings, long format, one value per PA x year x level x metric with provenance';

-- One budget per PA x program year: the annual filing summary, else (2026 on)
-- the mid-cycle update, else the TUAL, else the business-plan application.
CREATE OR REPLACE VIEW CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_PY
  COMMENT = 'CEDARS prototype: one budget and TSB goal per PA x program year (ANNUAL_FILING > MCAL > TUAL > BP_APP)'
AS
WITH pa_budget AS (
  SELECT PA, PROGRAM_YEAR, VINTAGE, VALUE, SOURCE_FILE,
         CASE VINTAGE WHEN 'ANNUAL_FILING' THEN 1 WHEN 'MCAL' THEN 2 WHEN 'TUAL' THEN 3 WHEN 'BP_APP' THEN 4 END AS RANK_
    FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_FILING
   WHERE LEVEL = 'PA' AND METRIC = 'BUDGET' AND PROGRAM_YEAR IS NOT NULL
     AND NOT (VINTAGE = 'MCAL' AND COLUMN_LABEL ILIKE '%actual%')
  QUALIFY ROW_NUMBER() OVER (PARTITION BY PA, PROGRAM_YEAR ORDER BY RANK_, VALUE DESC) = 1
)
SELECT b.PA, b.PROGRAM_YEAR, b.VALUE AS BUDGET, b.VINTAGE AS BUDGET_VINTAGE, b.SOURCE_FILE AS BUDGET_SOURCE,
       g.TSB_GOAL
  FROM pa_budget b
  LEFT JOIN CPUC_ED_DB.ENERGY_EFFICIENCY.EEOPS_CDB_TSB_GOAL g
    ON g.PA = b.PA AND g.CLAIM_YEAR = b.PROGRAM_YEAR;

-- Budget by segment per PA x year: TUAL for 2024-2025 (equals the filed
-- budgets), MCAL from 2026. Segments include EM&V, as filed.
CREATE OR REPLACE VIEW CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_PY_SEGMENT
  COMMENT = 'CEDARS prototype: budget by portfolio segment per PA x program year (TUAL to 2025, MCAL from 2026)'
AS
SELECT PA, PROGRAM_YEAR, SEGMENT, VALUE AS BUDGET, VINTAGE AS BUDGET_VINTAGE, SOURCE_FILE AS BUDGET_SOURCE
  FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_FILING
 WHERE LEVEL = 'SEGMENT' AND METRIC = 'BUDGET' AND PROGRAM_YEAR IS NOT NULL
   AND ((PROGRAM_YEAR <= 2025 AND VINTAGE = 'TUAL') OR (PROGRAM_YEAR >= 2026 AND VINTAGE = 'MCAL'));

-- Budget by sector per PA x year: the annual filing summaries (2024, 2025).
CREATE OR REPLACE VIEW CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_PY_SECTOR
  COMMENT = 'CEDARS prototype: budget by primary sector per PA x program year (annual filing summaries)'
AS
SELECT PA, PROGRAM_YEAR, SECTOR, VALUE AS BUDGET, SOURCE_FILE AS BUDGET_SOURCE
  FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_FILING
 WHERE LEVEL = 'SECTOR' AND METRIC = 'BUDGET' AND VINTAGE = 'ANNUAL_FILING';

-- Reconciliation: each PA x year budget in every vintage against the annual
-- filing (2024-2025) or the TUAL (2026 on), within $1 = MATCH, 1 % = CLOSE.
CREATE OR REPLACE VIEW CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_CHECK
  COMMENT = 'CEDARS prototype: PA x year budget per vintage vs the reference vintage (MATCH / CLOSE / DIFF / ONLY)'
AS
WITH v AS (
  SELECT PA, PROGRAM_YEAR, VINTAGE, IFF(COLUMN_LABEL ILIKE '%actual%', 'MCAL_ACTUAL', VINTAGE) AS SERIES,
         MAX(VALUE) AS BUDGET, ANY_VALUE(SOURCE_FILE) AS SOURCE_FILE
    FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_FILING
   WHERE LEVEL = 'PA' AND METRIC = 'BUDGET' AND PROGRAM_YEAR IS NOT NULL
   GROUP BY 1, 2, 3, 4
), ref AS (
  SELECT PA, PROGRAM_YEAR, BUDGET AS REF_BUDGET, SERIES AS REF_SERIES
    FROM v
   WHERE SERIES = IFF(PROGRAM_YEAR <= 2025, 'ANNUAL_FILING', 'TUAL')
)
SELECT v.PA, v.PROGRAM_YEAR, v.SERIES, v.BUDGET, r.REF_SERIES, r.REF_BUDGET,
       v.BUDGET - r.REF_BUDGET AS DIFF,
       CASE WHEN r.REF_BUDGET IS NULL THEN 'ONLY'
            WHEN v.SERIES = r.REF_SERIES THEN 'REFERENCE'
            WHEN ABS(v.BUDGET - r.REF_BUDGET) <= 1 THEN 'MATCH'
            WHEN ABS(v.BUDGET - r.REF_BUDGET) <= 0.01 * ABS(r.REF_BUDGET) THEN 'CLOSE'
            WHEN v.SERIES = 'MCAL_ACTUAL' THEN 'ACTUAL_VS_FILED'
            ELSE 'DIFF' END AS STATUS,
       v.SOURCE_FILE
  FROM v LEFT JOIN ref r ON r.PA = v.PA AND r.PROGRAM_YEAR = v.PROGRAM_YEAR;
