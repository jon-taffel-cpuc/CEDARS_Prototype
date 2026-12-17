-- ==========================================================================
-- 09 -- CEDARS prototype: Data Explorer reference tables and AI chats
-- ==========================================================================
-- Field dictionary and value lists, profiled from the live tables (too slow
-- to compute on every page view: claims have 1.6M rows and the raw CEDARS
-- shape 367 columns). Rebuilt by CEDARS_PROTO_DX_PROFILE() after a load.
--   CEDARS_PROTO_DX_FIELD   one row per field of each profiled table: type,
--                           description, example, filled and distinct counts,
--                           and whether it has a value list
--   CEDARS_PROTO_DX_VALUE   the values of each coded field, with row counts
--
-- AI chats (the assistant in the top bar and on AI Chats), one owner per chat:
--   CEDARS_PROTO_AI_CHAT     one row per thread
--   CEDARS_PROTO_AI_MESSAGE  questions and answers, with the tools each answer
--                            called
-- ==========================================================================

USE ROLE CPUC_ED_TITLE20_RL;
USE WAREHOUSE CPUC_ED_TITLE20_S_WH;
USE SCHEMA CPUC_ED_DB.ENERGY_EFFICIENCY;

-- ---------------------------------------------------------------- field dictionary
CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_DX_FIELD (
  TABLE_KEY VARCHAR, TABLE_LABEL VARCHAR, SOURCE_OBJECT VARCHAR, FIELD VARCHAR, ORDINAL NUMBER,
  DATA_TYPE VARCHAR, FIELD_TYPE VARCHAR, DESCRIPTION VARCHAR, DESCRIPTION_SOURCE VARCHAR,
  EXAMPLE VARCHAR, N_ROWS NUMBER, N_FILLED NUMBER, N_DISTINCT NUMBER, HAS_VALUE_LIST BOOLEAN,
  PROFILED_AT TIMESTAMP_TZ
) COMMENT = 'CEDARS prototype: Data Explorer field dictionary, profiled from the live tables by CEDARS_PROTO_DX_PROFILE';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_DX_VALUE (
  TABLE_KEY VARCHAR, TABLE_LABEL VARCHAR, FIELD VARCHAR, VALUE VARCHAR, N_ROWS NUMBER, PROFILED_AT TIMESTAMP_TZ
) COMMENT = 'CEDARS prototype: Data Explorer value lists (coded fields: 2 to 40 values), with row counts';

-- Descriptions for the standardized fields; the raw CEDARS fields take theirs
-- from DATA_CLEAN_CLAIMS_DATA_DICTIONARY, and anything else its own name.
CREATE OR REPLACE TABLE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_DX_FIELD_NOTE (FIELD VARCHAR, DESCRIPTION VARCHAR)
  COMMENT = 'CEDARS prototype: descriptions of the standardized Data Explorer fields'
AS SELECT * FROM VALUES
  ('BATCH_ID', 'Claim batch the row was loaded in'),
  ('CLAIM_ID', 'Unique claim identifier'),
  ('PROGRAM_YEAR', 'Program year'),
  ('QUARTER', 'Year and quarter the claim was filed in (e.g. 2026Q1)'),
  ('PA', 'Program administrator code'),
  ('PROGRAM_ID', 'Program identifier'),
  ('PROGRAM_NAME', 'Program name'),
  ('SECTOR', 'Customer sector'),
  ('SEGMENT', 'Portfolio segment: Resource Acquisition, Market Support, Equity, Codes and Standards'),
  ('IS_CS', 'Codes and Standards claim'),
  ('IS_ESA', 'Energy Savings Assistance claim'),
  ('EXCLUDE_FROM_CE', 'Excluded from cost-effectiveness'),
  ('RESOURCE', 'Resource or non-resource program'),
  ('DELIVERY_TYPE', 'Delivery channel (upstream, midstream, downstream, direct install)'),
  ('MEASURE_DESCRIPTION', 'Measure description'),
  ('MEASURE_GROUP', 'Measure type, classified from the measure description'),
  ('SITE_ID', 'Site identifier, for counting sites served'),
  ('NUM_UNITS', 'Quantity installed, in normalized units'),
  ('TSB', 'Total System Benefit'),
  ('EXPENDITURE', 'Total expenditure claimed'),
  ('INCENTIVES', 'Incentives paid'),
  ('ADMIN_COST', 'Administrative cost allocated to the claim'),
  ('CE_BENEFITS', 'Cost-effectiveness benefits (TRC numerator)'),
  ('TRC_COST', 'Total Resource Cost test cost'),
  ('PAC_COST', 'Program Administrator Cost test cost'),
  ('FY_NET_KWH', 'First-year net electric savings, kWh'),
  ('FY_NET_KW', 'First-year net peak demand savings, kW'),
  ('FY_NET_THERM', 'First-year net gas savings, therms'),
  ('LC_NET_KWH', 'Lifecycle net electric savings, kWh'),
  ('LC_NET_THERM', 'Lifecycle net gas savings, therms'),
  ('BILL_SAVINGS', 'Participant bill savings'),
  ('BUILT_AT', 'When the row was built'),
  ('BUDGET', 'Program budget for the year'),
  ('BUDGET_ADMIN', 'Budget: administration'),
  ('BUDGET_MARKETING', 'Budget: marketing and outreach'),
  ('BUDGET_DI', 'Budget: direct implementation'),
  ('BUDGET_INCENTIVE', 'Budget: incentives'),
  ('SOURCE_FILE', 'File the value was read from'),
  ('SHEET', 'Sheet the value was read from'),
  ('SOURCE_ROW', 'Row in the sheet'),
  ('SOURCE_SHA', 'Checksum of the source file'),
  ('PERIOD', 'Filing period'),
  ('VINTAGE', 'Filing vintage (which filing the value came from)'),
  ('LEVEL', 'Level of the value: PA, segment, sector or program'),
  ('PROGRAM_TYPE', 'Program type'),
  ('TARGET_EXEMPT', 'Exempt from savings targets'),
  ('METRIC', 'What the value measures (budget, TSB goal, savings)'),
  ('VALUE', 'The filed value'),
  ('COLUMN_LABEL', 'Column heading in the filing'),
  ('LOADED_AT', 'When the row was loaded'),
  ('MAIN_SECTOR', 'Sector with the most claims in the program'),
  ('CLAIMS', 'Number of claims'),
  ('LAST_QUARTER', 'Latest quarter claimed'),
  ('QUARTERS', 'Quarters claimed'),
  ('ADMIN_COSTS_OVERHEAD_AND_GA', 'Administrative costs: overhead and G&A'),
  ('ADMIN_COSTS_OTHER', 'Administrative costs: other'),
  ('MARKETING_OUTREACH', 'Marketing and outreach costs'),
  ('DI_ACTIVITY', 'Direct implementation: activity'),
  ('DI_INSTALLATION', 'Direct implementation: installation'),
  ('DI_HARDWARE_AND_MATERIALS', 'Direct implementation: hardware and materials'),
  ('DI_REBATE_AND_INSPECTION', 'Direct implementation: rebate and inspection'),
  ('EMV', 'Evaluation, measurement and verification costs'),
  ('USER_INPUT_INCENTIVE', 'User-input incentive'),
  ('COSTS_RECOVERED_FROM_OTHER_SOURCES', 'Costs recovered from other sources'),
  ('FILED_TSB', 'TSB as filed'),
  ('FILED_TRC_COST', 'TRC cost as filed'),
  ('FILED_PAC_COST', 'PAC cost as filed'),
  ('STUDY_ID', 'Evaluation project identifier'),
  ('NAME', 'Project name'),
  ('ADMIN', 'Lead administrator (inferred from PDA postings)'),
  ('STATUS_NOW', 'Status today (inferred from PDA postings when not set in the app)'),
  ('STATUS_INFERRED', 'Status was inferred, not entered'),
  ('DELIVERABLE_ID', 'Deliverable identifier'),
  ('KIND', 'Deliverable kind (workplan, draft report, final report, ...)'),
  ('COMMENT_CLOSE', 'When the public comment window closes (inferred unless entered)'),
  ('IS_OPEN', 'Open for public comment today')
  AS v(FIELD, DESCRIPTION);

-- Profile the tables Data Explorer offers a dictionary for. Keys match the
-- app's catalog (lib/dx-catalog.ts). One scan per table for the counts, one
-- per coded field for the value lists.
CREATE OR REPLACE PROCEDURE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_DX_PROFILE()
RETURNS OBJECT
LANGUAGE SQL
AS
$$
DECLARE
  v_at TIMESTAMP_TZ DEFAULT CURRENT_TIMESTAMP();
  v_fields NUMBER DEFAULT 0;
  v_values NUMBER DEFAULT 0;
  v_key VARCHAR;
  v_label VARCHAR;
  v_obj VARCHAR;
  v_aggs VARCHAR;
  v_vals VARCHAR;
  c_tables CURSOR FOR SELECT * FROM VALUES
    ('claims', 'Claims', 'CEDARS_PROTO_CLAIM'),
    ('raw_claims', 'Raw claims', 'CEDARS_PROTO_RAW_CLAIM'),
    ('programs', 'Programs', 'CEDARS_PROTO_PROGRAM_PY'),
    ('program_filings', 'Program filings', 'CEDARS_PROTO_BUDGET_FILING'),
    ('program_costs', 'Program costs', 'CEDARS_PROTO_CET_PROGRAM_COST_V'),
    ('eval_projects', 'Evaluation projects', 'CEDARS_PROTO_EVAL_STUDY_V'),
    ('eval_deliverables', 'Deliverables', 'CEDARS_PROTO_EVAL_DELIVERABLE_V')
    AS t(K, L, O);
BEGIN
  CREATE OR REPLACE TEMPORARY TABLE DX_STAT (TABLE_KEY VARCHAR, K VARCHAR, V VARIANT);
  CREATE OR REPLACE TEMPORARY TABLE DX_VAL (TABLE_KEY VARCHAR, FIELD VARCHAR, VALUE VARCHAR, N NUMBER);

  FOR t IN c_tables DO
    v_key := t.K;
    v_label := t.L;
    v_obj := t.O;
    -- COUNT, approximate distinct count and an example per scalar column, in one scan.
    SELECT 'COUNT(*) AS "R:", ' || LISTAGG(
             'COUNT("' || COLUMN_NAME || '") AS "N:' || COLUMN_NAME || '", '
             || 'APPROX_COUNT_DISTINCT("' || COLUMN_NAME || '") AS "D:' || COLUMN_NAME || '", '
             || 'LEFT(TO_VARCHAR(ANY_VALUE("' || COLUMN_NAME || '")), 80) AS "X:' || COLUMN_NAME || '"', ', ')
             WITHIN GROUP (ORDER BY ORDINAL_POSITION)
      INTO :v_aggs
      FROM CPUC_ED_DB.INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = 'ENERGY_EFFICIENCY' AND TABLE_NAME = :v_obj
       AND DATA_TYPE NOT IN ('VARIANT', 'OBJECT', 'ARRAY', 'BINARY', 'GEOGRAPHY', 'GEOMETRY', 'VECTOR');
    EXECUTE IMMEDIATE
      'INSERT INTO DX_STAT SELECT ''' || :v_key || ''', f.KEY, f.VALUE FROM (SELECT OBJECT_CONSTRUCT_KEEP_NULL(*) AS O FROM (SELECT '
      || :v_aggs || ' FROM CPUC_ED_DB.ENERGY_EFFICIENCY.' || :v_obj || ')), LATERAL FLATTEN(INPUT => O) f';

    -- Coded fields: text or yes/no, 2 to 40 values, not an identifier or free text.
    SELECT LISTAGG(
             'SELECT ''' || :v_key || ''', ''' || c.COLUMN_NAME || ''', TO_VARCHAR("' || c.COLUMN_NAME || '"), COUNT(*) FROM CPUC_ED_DB.ENERGY_EFFICIENCY.'
             || :v_obj || ' WHERE "' || c.COLUMN_NAME || '" IS NOT NULL GROUP BY 3', ' UNION ALL ')
      INTO :v_vals
      FROM CPUC_ED_DB.INFORMATION_SCHEMA.COLUMNS c
      JOIN DX_STAT s ON s.TABLE_KEY = :v_key AND s.K = 'D:' || c.COLUMN_NAME
     WHERE c.TABLE_SCHEMA = 'ENERGY_EFFICIENCY' AND c.TABLE_NAME = :v_obj
       AND c.DATA_TYPE IN ('TEXT', 'BOOLEAN')
       AND s.V::NUMBER BETWEEN 2 AND 40
       AND NOT REGEXP_LIKE(c.COLUMN_NAME, '.*(_ID|ID|_IDS|NAME|DESCRIPTION|TITLE|BODY|SUMMARY|DETAILS|FILE|PATH|LINK|SHA|TEXT|DOTS|_AT)$');
    IF (:v_vals IS NOT NULL) THEN
      EXECUTE IMMEDIATE 'INSERT INTO DX_VAL ' || :v_vals;
    END IF;

    DELETE FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_DX_FIELD WHERE TABLE_KEY = :v_key;
    INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_DX_FIELD
    SELECT :v_key, :v_label, :v_obj, c.COLUMN_NAME, c.ORDINAL_POSITION, c.DATA_TYPE,
           CASE WHEN c.DATA_TYPE IN ('NUMBER', 'FLOAT') THEN 'Number'
                WHEN c.DATA_TYPE LIKE 'TIMESTAMP%' OR c.DATA_TYPE IN ('DATE', 'TIME') THEN 'Date'
                WHEN c.DATA_TYPE = 'BOOLEAN' THEN 'Yes/no'
                WHEN c.DATA_TYPE IN ('VARIANT', 'OBJECT', 'ARRAY') THEN 'Structured'
                ELSE 'Text' END,
           COALESCE(nt.DESCRIPTION, dd."description", INITCAP(REPLACE(c.COLUMN_NAME, '_', ' '))),
           IFF(nt.DESCRIPTION IS NOT NULL, 'CEDARS prototype', IFF(dd."description" IS NOT NULL, 'Claims data dictionary', 'Field name')),
           x.V::VARCHAR, r.V::NUMBER, nn.V::NUMBER, d.V::NUMBER,
           EXISTS (SELECT 1 FROM DX_VAL v WHERE v.TABLE_KEY = :v_key AND v.FIELD = c.COLUMN_NAME),
           :v_at
      FROM CPUC_ED_DB.INFORMATION_SCHEMA.COLUMNS c
      LEFT JOIN DX_STAT r ON r.TABLE_KEY = :v_key AND r.K = 'R:'
      LEFT JOIN DX_STAT nn ON nn.TABLE_KEY = :v_key AND nn.K = 'N:' || c.COLUMN_NAME
      LEFT JOIN DX_STAT d ON d.TABLE_KEY = :v_key AND d.K = 'D:' || c.COLUMN_NAME
      LEFT JOIN DX_STAT x ON x.TABLE_KEY = :v_key AND x.K = 'X:' || c.COLUMN_NAME
      LEFT JOIN CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_DX_FIELD_NOTE nt ON nt.FIELD = c.COLUMN_NAME
      LEFT JOIN CPUC_ED_DB.ENERGY_EFFICIENCY.DATA_CLEAN_CLAIMS_DATA_DICTIONARY dd ON dd."column" = LOWER(c.COLUMN_NAME)
     WHERE c.TABLE_SCHEMA = 'ENERGY_EFFICIENCY' AND c.TABLE_NAME = :v_obj;
    v_fields := v_fields + SQLROWCOUNT;

    DELETE FROM CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_DX_VALUE WHERE TABLE_KEY = :v_key;
    INSERT INTO CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_DX_VALUE
    SELECT TABLE_KEY, :v_label, FIELD, VALUE, N, :v_at FROM DX_VAL WHERE TABLE_KEY = :v_key;
    v_values := v_values + SQLROWCOUNT;
  END FOR;

  RETURN OBJECT_CONSTRUCT('fields', :v_fields, 'values', :v_values, 'profiled_at', :v_at);
END;
$$;

CALL CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_DX_PROFILE();

-- ---------------------------------------------------------------- AI chats
CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_AI_CHAT (
  CHAT_ID VARCHAR, USER_NAME VARCHAR, TITLE VARCHAR, PAGE VARCHAR,
  CREATED_AT TIMESTAMP_TZ, UPDATED_AT TIMESTAMP_TZ, DELETED_AT TIMESTAMP_TZ
) COMMENT = 'CEDARS prototype: AI chat threads, one owner each (USER_NAME = CURRENT_USER() of the asker)';

CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_AI_MESSAGE (
  CHAT_ID VARCHAR, SEQ NUMBER, ROLE VARCHAR, BODY VARCHAR, LINK VARIANT, TOOLS VARIANT,
  ANSWERED_BY VARCHAR, MODEL VARCHAR, MS NUMBER, CREATED_AT TIMESTAMP_TZ
) COMMENT = 'CEDARS prototype: AI chat messages. ROLE user or assistant; TOOLS lists the tools an answer called, with arguments; ANSWERED_BY model or rules';

-- Attachments on a question (name, type, size, stage path, how it was read)
-- and the answer's trace (each step's reasoning note, tool call, result
-- excerpt), for "How I got this" and the PDF export.
ALTER TABLE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_AI_MESSAGE ADD COLUMN IF NOT EXISTS ATTACHMENTS VARIANT;
ALTER TABLE CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_AI_MESSAGE ADD COLUMN IF NOT EXISTS TRACE VARIANT;

-- Files attached in AI chats. Server-side encryption so AI_PARSE_DOCUMENT
-- and AI_COMPLETE can read them.
CREATE STAGE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_AI_FILES
  DIRECTORY = (ENABLE = TRUE) ENCRYPTION = (TYPE = 'SNOWFLAKE_SSE')
  COMMENT = 'CEDARS prototype: files attached to AI chat questions, under <chat or run id>/<file id>/';

-- Messages a user sends while an answer is being worked on. The agent reads
-- new rows for its run between steps and steers by them.
CREATE TABLE IF NOT EXISTS CPUC_ED_DB.ENERGY_EFFICIENCY.CEDARS_PROTO_AI_STEER (
  RUN_ID VARCHAR, USER_NAME VARCHAR, SEQ NUMBER, BODY VARCHAR, CREATED_AT TIMESTAMP_TZ, READ_AT TIMESTAMP_TZ
) COMMENT = 'CEDARS prototype: steering messages sent during an AI answer (RUN_ID from the client), read by the agent between steps';
