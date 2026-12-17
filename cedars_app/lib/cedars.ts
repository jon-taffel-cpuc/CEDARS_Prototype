/**
 * Server-side helpers for the CEDARS routes: filters (validated, bound),
 * dimension expressions (whitelisted), and the error response. Server only.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { snowflake } from '@/lib/snowflake';
import { PA_IDS, paShort } from '@/lib/cedars-meta';
import { isSarError } from '@snowflake/sar-sdk';

export const DB = 'CPUC_ED_DB.ENERGY_EFFICIENCY';
export const T = {
  cube: `${DB}.CEDARS_PROTO_CUBE`,
  batch: `${DB}.CEDARS_PROTO_BATCH`,
  check: `${DB}.CEDARS_PROTO_CHECK`,
  budgetPy: `${DB}.CEDARS_PROTO_BUDGET_PY`,
  budgetSeg: `${DB}.CEDARS_PROTO_BUDGET_PY_SEGMENT`,
  budgetSec: `${DB}.CEDARS_PROTO_BUDGET_PY_SECTOR`,
  budgetSource: `${DB}.CEDARS_PROTO_BUDGET_SOURCE`,
  budgetFiling: `${DB}.CEDARS_PROTO_BUDGET_FILING`,
  bpVersion: `${DB}.CEDARS_PROTO_BP_VERSION`,
  bpCurrent: `${DB}.CEDARS_PROTO_BP_CURRENT`,
  bpSeed: `${DB}.CEDARS_PROTO_BP_SEED`,
  bpUpload: `${DB}.CEDARS_PROTO_BP_UPLOAD`,
  bpFiled: `${DB}.CEDARS_PROTO_BP_FILED`,
  claim: `${DB}.CEDARS_PROTO_CLAIM`,
  rawClaim: `${DB}.CEDARS_PROTO_RAW_CLAIM`,
  holdClaim: `${DB}.CEDARS_PROTO_HOLD_CLAIM`,
  withdrawn: `${DB}.CEDARS_PROTO_WITHDRAWN_CLAIM`,
  claimEvent: `${DB}.CEDARS_PROTO_CLAIM_EVENT`,
  batchEvent: `${DB}.CEDARS_PROTO_BATCH_EVENT`,
  programCycle: `${DB}.CEDARS_PROTO_PROGRAM_CYCLE`,
  programPy: `${DB}.CEDARS_PROTO_PROGRAM_PY`,
} as const;

export type Filters = { year: string; pa: string; prg?: string };

/** Program IDs as CEDARS files them: letters, digits and _ - & . space. */
export const PROGRAM_ID_RE = /^[A-Za-z0-9_\-&. ]{1,80}$/;

/** Program year ('All' or YYYY), PA ('All' or a known code) and an optional program ID. */
export function readFilters(req: Request): Filters {
  const p = new URL(req.url).searchParams;
  const y = p.get('year') ?? 'All';
  const pa = p.get('pa') ?? 'All';
  const prg = p.get('prg') ?? '';
  return {
    year: /^\d{4}$/.test(y) ? y : 'All',
    pa: PA_IDS.includes(pa) ? pa : 'All',
    ...(PROGRAM_ID_RE.test(prg) ? { prg } : {}),
  };
}

/** WHERE fragment and binds for the filters, against columns PROGRAM_YEAR and PA. */
export function whereFor(f: Filters, alias = ''): { sql: string; binds: (string | number)[] } {
  const a = alias ? `${alias}.` : '';
  const parts: string[] = [];
  const binds: (string | number)[] = [];
  if (f.year !== 'All') {
    parts.push(`${a}PROGRAM_YEAR = ?`);
    binds.push(Number(f.year));
  }
  if (f.pa !== 'All') {
    parts.push(`${a}PA = ?`);
    binds.push(f.pa);
  }
  if (f.prg) {
    parts.push(`${a}PROGRAM_ID = ?`);
    binds.push(f.prg);
  }
  return { sql: parts.length ? parts.join(' AND ') : 'TRUE', binds };
}

/** Cube / budget column for each dimension. Only these strings ever reach SQL. */
export const DIM_SQL: Record<string, string> = {
  PA: 'PA',
  Sector: "COALESCE(SECTOR, 'Unassigned')",
  Segment: "COALESCE(SEGMENT, 'Unassigned')",
  Year: 'TO_VARCHAR(PROGRAM_YEAR)',
  Program: "COALESCE(PROGRAM_NAME, PROGRAM_ID, 'Unnamed program')",
  Measure: "COALESCE(MEASURE_DESCRIPTION, 'No description')",
  'Measure type': "COALESCE(MEASURE_GROUP, 'Unclassified')",
};

export function pick<T extends string>(value: string | null, allowed: readonly T[], fallback: T): T {
  return value && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

/** Display label for a dimension value (PA codes become short names). */
export const labelFor = (dim: string, v: unknown) => (dim === 'PA' ? paShort(String(v)) : String(v ?? ''));

export const n = (v: unknown) => (v === null || v === undefined || v === '' ? 0 : Number(v));
export const nOrNull = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));

/** SQL run inside `captureSql`, for the AI assistant's "thinking and code" trace. */
export type SqlRun = { sql: string; binds: (string | number)[]; rows: number; ms: number };
const sqlLog = new AsyncLocalStorage<SqlRun[]>();
export async function captureSql<T>(fn: () => Promise<T>): Promise<{ value: T; sql: SqlRun[] }> {
  const log: SqlRun[] = [];
  const value = await sqlLog.run(log, fn);
  return { value, sql: log };
}

export async function rows<R = Record<string, unknown>>(sql: string, binds: (string | number)[] = []) {
  const t0 = Date.now();
  const res = await snowflake.query<R>(sql, { binds });
  sqlLog.getStore()?.push({ sql: sql.replace(/\n\s+/g, '\n  ').trim(), binds, rows: res.rows.length, ms: Date.now() - t0 });
  return res.rows;
}

/** CALL a procedure that returns an OBJECT ({ok, error?, ...}). OBJECT results need native format. */
export async function callProc<R = { ok: boolean; error?: string }>(sql: string, binds: (string | number)[] = []): Promise<R> {
  const res = await snowflake.query<Record<string, unknown>>(sql, { binds, format: 'native' });
  const v = Object.values(res.rows[0] ?? {})[0];
  return (typeof v === 'string' ? JSON.parse(v) : v) as R;
}

/** Quarters loaded per program year, e.g. { 2024: 4, 2025: 4, 2026: 1 }. */
export async function quartersLoaded(): Promise<Record<number, number>> {
  const r = await rows<{ Y: string; NQ: string }>(
    `SELECT PROGRAM_YEAR AS Y, COUNT(DISTINCT QUARTER) AS NQ FROM ${T.cube} GROUP BY 1`,
  );
  return Object.fromEntries(r.map((x) => [Number(x.Y), Number(x.NQ)]));
}

export function errorResponse(where: string, e: unknown) {
  // The full error, including Snowflake's message, goes to the server log only.
  console.error(new Date().toISOString(), where, e);
  const code = isSarError(e) ? e.details?.errorCode : undefined;
  const message =
    code === '002003'
      ? 'A CEDARS prototype table is missing or not visible to this role. Run sql/01–05.'
      : code === '003001'
        ? 'Your role does not have access to the CEDARS prototype tables.'
        : 'The query failed. Check the server log for details.';
  return Response.json({ error: message, code }, { status: 500 });
}
