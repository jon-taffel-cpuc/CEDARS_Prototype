-- ==========================================================================
-- 04 -- CEDARS prototype: business plan applications (2028-2035 cycle)
-- ==========================================================================
-- The Business plans page (app/business-plans) builds each PA's next
-- portfolio program by program. Nothing here projects claims: every measure
-- value is entered by the user (or, later, imported from eTRM once that API
-- is connected). Filed results stay blank until a PA's application appendix
-- is uploaded.
--
--   CEDARS_PROTO_BP_VERSION    append-only plan documents: one row per save,
--                              branch, filing, decision or saved CET run. The
--                              latest row per PA x cycle x version is current;
--                              the rest are the history.
--   CEDARS_PROTO_BP_UPLOAD     one row per uploaded application appendix
--   CEDARS_PROTO_BP_FILED      the uploaded values, long format, with
--                              provenance (file, sheet, row)
--   CEDARS_PROTO_BP_CURRENT    view: current row per PA x cycle x version
--   CEDARS_PROTO_BP_SEED       view: the programs a new draft starts from (the
--                              2024-2027 mid-cycle program table), with their
--                              filed 2024-2027 budget and TSB as reference
-- Idempotent.
-- ==========================================================================

USE ROLE CPUC_ED_TITLE20_RL;
USE WAREHOUSE CPUC_ED_TITLE20_S_WH;
USE SCHEMA CPUC_ED_DB.ENERGY_EFFICIENCY;

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BP_VERSION (
  PA            VARCHAR,
  CYCLE         VARCHAR,        -- '2028-2035'
  VERSION_KEY   VARCHAR,        -- 'main' = the application; 'b1', 'b2' ... = branches
  VERSION_NAME  VARCHAR,
  ACTION        VARCHAR,        -- CREATE | SAVE | BRANCH | PROMOTE | FILE | DECIDE | RUN | DELETE
  STATUS        VARCHAR,        -- application status after this row: Draft | Filed | Approved
  FILED_AT      DATE,
  DECIDED_AT    DATE,
  NOTE          VARCHAR,
  DOC           VARIANT,        -- programs, measures and costs as built (lib/bp-calc.ts PlanDoc)
  SUMMARY       VARIANT,        -- budget, TSB, TRC, PAC, net GWh per period at save time
  SAVED_BY      VARCHAR,
  SAVED_AT      TIMESTAMP_LTZ
) COMMENT = 'CEDARS prototype: business plan drafts, append-only (latest row per PA x cycle x version is current)';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BP_UPLOAD (
  UPLOAD_ID     VARCHAR,
  PA            VARCHAR,
  PA_AS_FILED   VARCHAR,
  CYCLE         VARCHAR,        -- reference years as filed, e.g. '2028-2035'
  SOURCE_FILE   VARCHAR,
  SOURCE_SHA    VARCHAR,
  N_ROWS        NUMBER,
  NOTE          VARCHAR,
  UPLOADED_BY   VARCHAR,
  UPLOADED_AT   TIMESTAMP_LTZ,
  REMOVED_BY    VARCHAR,
  REMOVED_AT    TIMESTAMP_LTZ
) COMMENT = 'CEDARS prototype: uploaded business plan application appendices (REMOVED_AT set = withdrawn)';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BP_FILED (
  UPLOAD_ID     VARCHAR,
  PA            VARCHAR,
  CYCLE         VARCHAR,
  LEVEL         VARCHAR,        -- PA | SEGMENT | PROGRAM
  SEGMENT       VARCHAR,
  SECTOR        VARCHAR,
  PROGRAM_ID    VARCHAR,
  PROGRAM_NAME  VARCHAR,
  PROGRAM_YEAR  NUMBER(4, 0),
  METRIC        VARCHAR,        -- BUDGET | TSB | TRC | PAC | FY_NET_KWH | FY_NET_KW | FY_NET_THERM
  VALUE         FLOAT,
  SHEET         VARCHAR,
  SOURCE_ROW    NUMBER
) COMMENT = 'CEDARS prototype: business plan application values as filed, one value per PA x level x year x metric';

CREATE OR REPLACE VIEW CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BP_CURRENT
  COMMENT = 'CEDARS prototype: current business plan version per PA x cycle x version (deleted branches dropped)'
AS
SELECT *
  FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BP_VERSION
QUALIFY ROW_NUMBER() OVER (PARTITION BY PA, CYCLE, VERSION_KEY ORDER BY SAVED_AT DESC) = 1
    AND ACTION <> 'DELETE';

CREATE OR REPLACE VIEW CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BP_SEED
  COMMENT = 'CEDARS prototype: programs a new business plan draft starts from (2024-2027 MCAL program table)'
AS
SELECT PA, PROGRAM_ID,
       ANY_VALUE(PROGRAM_NAME) AS PROGRAM_NAME,
       ANY_VALUE(SECTOR) AS SECTOR,
       ANY_VALUE(SEGMENT) AS SEGMENT,
       ANY_VALUE(PROGRAM_TYPE) AS PROGRAM_TYPE,
       SUM(IFF(METRIC = 'BUDGET', VALUE, 0)) AS BUDGET_2024_2027,
       SUM(IFF(METRIC = 'TSB', VALUE, 0)) AS TSB_2024_2027,
       ANY_VALUE(SOURCE_FILE) AS SOURCE_FILE
  FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_BUDGET_FILING
 WHERE LEVEL = 'PROGRAM' AND VINTAGE = 'MCAL' AND PROGRAM_ID IS NOT NULL
 GROUP BY PA, PROGRAM_ID;
