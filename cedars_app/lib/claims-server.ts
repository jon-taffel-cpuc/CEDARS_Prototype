/**
 * Claims upload, server side: the claims-records columns (from the held-claims
 * table, so the upload has exactly the raw shape), the context the checks
 * need, and the insert of a checked file as a new held batch. Server only.
 */

import { randomBytes } from 'node:crypto';
import { PA_IDS } from '@/lib/cedars-meta';
import { rows, T } from '@/lib/cedars';
import type { ColType } from '@/lib/claims-csv';

/** Set by the app on insert; never read from the file. */
const SET_HERE = new Set(['BATCH_ID', 'LOADED_AT', 'YEAR', 'SOURCE_YEAR', 'SOURCE_FILE', 'SOURCE_PERIOD']);

let columnsCache: Record<string, ColType> | null = null;

export async function claimColumns(): Promise<Record<string, ColType>> {
  if (columnsCache) return columnsCache;
  const r = await rows<{ C: string; T: string }>(
    `SELECT COLUMN_NAME AS C, DATA_TYPE AS T FROM CPUC_ED_DB.INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = 'ENERGY_EFFICIENCY' AND TABLE_NAME = 'CEDARS_PROTO_HOLD_CLAIM' ORDER BY ORDINAL_POSITION`,
  );
  const out: Record<string, ColType> = {};
  for (const x of r) {
    const t = String(x.T);
    // Identifiers reach SQL below, so keep only plain upper-case names.
    if (!/^[A-Z][A-Z0-9_]*$/.test(String(x.C))) continue;
    if (t === 'TEXT' || t === 'FLOAT' || t === 'NUMBER' || t === 'DATE') out[String(x.C)] = t;
  }
  columnsCache = out;
  return out;
}

/** Programs on record (claimed or budgeted), as "PA|PROGRAM_ID". */
export async function knownPrograms(): Promise<Set<string>> {
  const r = await rows<{ K: string }>(
    `SELECT DISTINCT PA || '|' || PROGRAM_ID AS K FROM (
       SELECT PA, PROGRAM_ID FROM ${T.cube}
       UNION SELECT PA, PROGRAM_ID FROM ${T.programCycle}
       UNION SELECT PA, PROGRAM_ID FROM ${T.programPy})`,
  );
  return new Set(r.map((x) => String(x.K)));
}

/** Which of these claim IDs are already loaded, held or withdrawn. */
export async function existingIds(ids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += 20000) {
    const chunk = JSON.stringify(ids.slice(i, i + 20000));
    const r = await rows<{ ID: string }>(
      `WITH u AS (SELECT VALUE::VARCHAR AS ID FROM TABLE(FLATTEN(PARSE_JSON(?))))
       SELECT u.ID FROM u WHERE EXISTS (SELECT 1 FROM ${T.rawClaim} r WHERE r.CLAIM_ID = u.ID)
          OR EXISTS (SELECT 1 FROM ${T.holdClaim} h WHERE h.CLAIM_ID = u.ID)
          OR EXISTS (SELECT 1 FROM ${T.withdrawn} w WHERE w.CLAIM_ID = u.ID)`,
      [chunk],
    );
    for (const x of r) out.add(String(x.ID));
  }
  return out;
}

export const knownPas = () => PA_IDS;

function expr(c: string, t: ColType) {
  const v = `v.value:"${c}"::VARCHAR`;
  return t === 'FLOAT' ? `TRY_TO_DOUBLE(${v})` : t === 'NUMBER' ? `TRY_TO_NUMBER(${v})` : t === 'DATE' ? `TRY_TO_DATE(${v})` : v;
}

/**
 * Insert checked records as a new HELD batch: rows into CEDARS_PROTO_HOLD_CLAIM
 * (JSON chunks), one CEDARS_PROTO_BATCH row, and an UPLOAD event. A failure part
 * way removes what was inserted.
 */
export async function saveBatch(opts: {
  records: Record<string, string | null>[];
  columns: string[];
  file: string;
  actor: string;
}): Promise<{ batch: string; rows: number }> {
  const all = await claimColumns();
  const cols = opts.columns.filter((c) => all[c] && !SET_HERE.has(c));
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
  const batch = `U${stamp}${randomBytes(2).toString('hex').toUpperCase()}`;
  const yearExpr = `TRY_TO_NUMBER(LEFT(v.value:"CLAIM_YEAR_QUARTER"::VARCHAR, 4))`;
  const sql = `INSERT INTO ${T.holdClaim} (BATCH_ID, LOADED_AT, YEAR, SOURCE_YEAR, SOURCE_FILE, SOURCE_PERIOD, ${cols.join(', ')})
    SELECT ?, NULL, ${yearExpr}, ${yearExpr}, ?, 'Upload', ${cols.map((c) => expr(c, all[c])).join(', ')}
      FROM TABLE(FLATTEN(PARSE_JSON(?))) v`;
  try {
    let chunk: Record<string, string | null>[] = [];
    let size = 0;
    const flush = async () => {
      if (!chunk.length) return;
      await rows(sql, [batch, opts.file, JSON.stringify(chunk)]);
      chunk = [];
      size = 0;
    };
    for (const r of opts.records) {
      const s = JSON.stringify(r).length;
      if (size + s > 4_000_000) await flush();
      chunk.push(r);
      size += s;
    }
    await flush();
    await rows(
      `INSERT INTO ${T.batch} (BATCH_ID, LABEL, SOURCE_FILE, SOURCE_PERIOD, CLAIM_QUARTERS, N_ROWS, N_PAS, TSB,
                               TOTAL_EXPENDITURE, STATUS, SEQ, LOADED_AT, HELD_AT, UPDATED_AT, NOTE)
       SELECT ?, 'Upload: ' || ?, ?, 'Upload',
              LISTAGG(DISTINCT CLAIM_YEAR_QUARTER, ',') WITHIN GROUP (ORDER BY CLAIM_YEAR_QUARTER),
              COUNT(*), COUNT(DISTINCT PA),
              SUM(IFF(EXCLUDE_FROM_CE_FLAG = 'True', 0, TOTAL_SYSTEM_BENEFIT)),
              SUM(COALESCE(WEIGHTED_PROGRAM_COST, 0) + COALESCE(END_USER_REBATE, 0) + COALESCE(INCENTIVE_TO_OTHERS, 0)
                  + COALESCE(DIRECT_INSTALL_LABOR, 0) + COALESCE(DIRECT_INSTALL_MATERIALS, 0)),
              'HELD', (SELECT COALESCE(MAX(SEQ), 0) + 1 FROM ${T.batch}), NULL, CURRENT_TIMESTAMP(), CURRENT_TIMESTAMP(),
              'Uploaded by ' || ?
         FROM ${T.holdClaim} WHERE BATCH_ID = ?`,
      [batch, opts.file, opts.file, opts.actor, batch],
    );
    await rows(
      `INSERT INTO ${T.batchEvent} (AT, BATCH_ID, ACTION, N_ROWS, ACTOR, DETAIL)
       SELECT CURRENT_TIMESTAMP(), ?, 'UPLOAD', ?, ?, OBJECT_CONSTRUCT('file', ?)`,
      [batch, opts.records.length, opts.actor, opts.file],
    );
    await rows(
      `INSERT INTO ${T.claimEvent} (AT, CLAIM_ID, BATCH_ID, PA, PROGRAM_ID, ACTION, FIELD, FROM_VALUE, TO_VALUE, REASON, ACTOR)
       SELECT CURRENT_TIMESTAMP(), CLAIM_ID, BATCH_ID, PA, PROGRAM_ID, 'UPLOAD', NULL, NULL, NULL, ?, ?
         FROM ${T.holdClaim} WHERE BATCH_ID = ?`,
      [`Uploaded in ${opts.file}`, opts.actor, batch],
    );
  } catch (e) {
    await rows(`DELETE FROM ${T.holdClaim} WHERE BATCH_ID = ?`, [batch]).catch(() => undefined);
    await rows(`DELETE FROM ${T.batch} WHERE BATCH_ID = ?`, [batch]).catch(() => undefined);
    throw e;
  }
  return { batch, rows: opts.records.length };
}
