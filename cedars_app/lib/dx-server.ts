/**
 * Data Explorer queries: filtered rows and counts, a column's values, the
 * chart aggregate and the CSV stream, for any catalog table. Identifiers come
 * only from the resolved column list (quoted), operators from a fixed map,
 * and every value is a bind. Server only.
 */

import { errorResponse, rows } from '@/lib/cedars';
import { CATALOG, ENTRY, GROUPS, innerFor, resolve, versionsFor, type Entry } from '@/lib/dx-catalog';
import { cleanFilters, csvCap, PAGE_ROWS, type Col, type Filter } from '@/lib/dx';
import { snowflake } from '@/lib/snowflake';

export class DxError extends Error {}

/** 400 for a bad table or column name, the shared 500 otherwise. */
export function dxError(where: string, e: unknown) {
  if (e instanceof DxError) return Response.json({ error: e.message }, { status: 400 });
  return errorResponse(where, e);
}

/** JSON body of a POST, or {} when it is missing or not JSON. */
export async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    const b = await req.json();
    return b && typeof b === 'object' ? (b as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function entryOr404(key: string | null): Entry {
  const e = key ? ENTRY.get(key) : undefined;
  if (!e) throw new DxError('Unknown table.');
  return e;
}

const qi = (c: string) => `"${c.replace(/"/g, '""')}"`;
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

/** WHERE clause and binds for validated filters on the inner query's columns. */
export function whereSql(filters: Filter[], cols: Col[]): { sql: string; binds: (string | number)[] } {
  const type = new Map(cols.map((c) => [c.name, c.type]));
  const parts: string[] = [];
  const binds: (string | number)[] = [];
  for (const f of filters) {
    const t = type.get(f.c);
    if (!t) continue;
    const c = qi(f.c);
    const txt = `TO_VARCHAR(${c})`;
    if (f.op === 'blank') {
      parts.push(t === 'n' ? `${c} IS NULL` : `(${c} IS NULL OR ${txt} = '')`);
      continue;
    }
    if (f.op === 'notblank') {
      parts.push(t === 'n' ? `${c} IS NOT NULL` : `(${c} IS NOT NULL AND ${txt} <> '')`);
      continue;
    }
    const vals = ([] as (string | number)[]).concat(f.v ?? []);
    if (t === 'n') {
      const nums = vals.map(Number).filter(Number.isFinite);
      if (!nums.length) continue;
      const cmp = { eq: '=', ne: '<>', gt: '>', ge: '>=', lt: '<', le: '<=' } as const;
      if (f.op === 'in') {
        parts.push(`${c} IN (${nums.map(() => '?').join(', ')})`);
        binds.push(...nums);
      } else if (f.op in cmp) {
        parts.push(f.op === 'ne' ? `(${c} IS NULL OR ${c} <> ?)` : `${c} ${cmp[f.op as keyof typeof cmp]} ?`);
        binds.push(nums[0]);
      }
      continue;
    }
    const strs = vals.map(String);
    if (f.op === 'in') {
      const blank = strs.includes('');
      const rest = strs.filter((s) => s !== '');
      const ors: string[] = [];
      if (rest.length) {
        ors.push(`UPPER(${txt}) IN (${rest.map(() => '?').join(', ')})`);
        binds.push(...rest.map((s) => s.toUpperCase()));
      }
      if (blank) ors.push(`${c} IS NULL OR ${txt} = ''`);
      if (ors.length) parts.push(`(${ors.join(' OR ')})`);
    } else if (f.op === 'eq') {
      parts.push(`UPPER(${txt}) = ?`);
      binds.push(strs[0].toUpperCase());
    } else if (f.op === 'ne') {
      parts.push(`(${c} IS NULL OR UPPER(${txt}) <> ?)`);
      binds.push(strs[0].toUpperCase());
    } else if (f.op === 'contains') {
      parts.push(`${txt} ILIKE ? ESCAPE '\\\\'`);
      binds.push(`%${likeEscape(strs[0])}%`);
    } else {
      // Dates and times are ISO text, so ranges compare as strings.
      const cmp = { gt: '>', ge: '>=', lt: '<', le: '<=' } as const;
      if (f.op in cmp) {
        parts.push(`${txt} ${cmp[f.op as keyof typeof cmp]} ?`);
        binds.push(strs[0]);
      }
    }
  }
  return { sql: parts.length ? parts.join(' AND ') : 'TRUE', binds };
}

/** The table list for the side nav. */
export function catalogList() {
  return GROUPS.map((g) => ({
    group: g,
    tables: CATALOG.filter((e) => e.group === g).map((e) => ({ key: e.key, name: e.name })),
  }));
}

/** One table's description, columns, versions and defaults. */
export async function tableMeta(key: string, requested: string | null) {
  const e = entryOr404(key);
  const [{ cols }, v] = await Promise.all([resolve(e), versionsFor(e, requested)]);
  const names = new Set(cols.map((c) => c.name));
  return {
    key: e.key,
    group: e.group,
    name: e.name,
    desc: e.desc,
    note: e.note ?? null,
    cols,
    show: e.show.filter((c) => names.has(c)),
    chart: e.chart && names.has(e.chart) ? e.chart : null,
    versions: v.versions,
    version: v.version,
  };
}

type Query = { table: string; version?: string | null; filters?: unknown; cols?: unknown; sort?: unknown };

async function prepare(q: Query) {
  const e = entryOr404(q.table);
  const { version } = await versionsFor(e, typeof q.version === 'string' ? q.version : null);
  const inner = await innerFor(e, version);
  const filters = cleanFilters(q.filters, inner.cols);
  const w = whereSql(filters, inner.cols);
  return { e, version, inner, filters, w };
}

function sortSql(e: Entry, sort: unknown, cols: Col[]): string {
  const s = sort as { c?: string; dir?: string } | null;
  if (s && cols.some((c) => c.name === s.c)) return `${qi(String(s.c))} ${s.dir === 'desc' ? 'DESC' : 'ASC'} NULLS LAST`;
  return e.order;
}

/** First rows (selected columns only) and the matching and total counts. */
export async function tableRows(q: Query) {
  const { e, version, inner, filters, w } = await prepare(q);
  const want = Array.isArray(q.cols) ? q.cols.map(String) : [];
  const cols = want.length ? inner.cols.filter((c) => want.includes(c.name)) : inner.cols;
  const list = (cols.length ? cols : inner.cols).map((c) => qi(c.name)).join(', ');
  const from = `(${inner.sql}) t`;
  const [data, count] = await Promise.all([
    rows(`SELECT ${list} FROM ${from} WHERE ${w.sql} ORDER BY ${sortSql(e, q.sort, inner.cols)} LIMIT ${PAGE_ROWS}`, [...inner.binds, ...w.binds]),
    // The filter sits in the select list here, before the inner query's version bind.
    rows<{ M: string; T: string }>(
      `SELECT COUNT_IF(${w.sql}) AS M, COUNT(*) AS T FROM ${from}`,
      [...w.binds, ...inner.binds],
    ),
  ]);
  return { version, filters, rows: data, matching: Number(count[0]?.M ?? 0), total: Number(count[0]?.T ?? 0) };
}

/** A column's values under the other filters: the top 300 with counts, or a number's range. */
export async function columnValues(q: Query & { col: string }) {
  const { inner, filters } = await prepare(q);
  const col = inner.cols.find((c) => c.name === q.col);
  if (!col) throw new DxError('Unknown column.');
  const w = whereSql(filters.filter((f) => f.c !== col.name), inner.cols);
  const from = `(${inner.sql}) t WHERE ${w.sql}`;
  const binds = [...inner.binds, ...w.binds];
  if (col.type === 'n') {
    const r = await rows<{ LO: string; HI: string; N: string }>(`SELECT MIN(${qi(col.name)}) LO, MAX(${qi(col.name)}) HI, COUNT(${qi(col.name)}) N FROM ${from}`, binds);
    return { col: col.name, type: col.type, min: r[0]?.LO ?? null, max: r[0]?.HI ?? null, values: [], distinct: Number(r[0]?.N ?? 0) };
  }
  const r = await rows<{ V: string | null; N: string; D: string }>(
    `SELECT COALESCE(TO_VARCHAR(${qi(col.name)}), '') V, COUNT(*) N, COUNT(*) OVER () D FROM ${from} GROUP BY 1 ORDER BY N DESC, V LIMIT 300`,
    binds,
  );
  return { col: col.name, type: col.type, values: r.map((x) => ({ v: String(x.V ?? ''), n: Number(x.N) })), distinct: Number(r[0]?.D ?? 0) };
}

/** Bars for the chart: top 12 groups by row count or a numeric sum, then "Other (n)". */
export async function chart(q: Query & { by: string; value?: string | null }) {
  const { inner, w } = await prepare(q);
  const by = inner.cols.find((c) => c.name === q.by);
  if (!by) throw new DxError('Unknown column to group by.');
  const val = q.value && q.value !== 'Rows' ? inner.cols.find((c) => c.name === q.value && c.type === 'n') : null;
  const agg = val ? `SUM(${qi(val.name)})` : 'COUNT(*)';
  const r = await rows<{ K: string; V: string; G: string; T: string }>(
    `SELECT K, V, COUNT(*) OVER () G, SUM(V) OVER () T FROM (
       SELECT COALESCE(TO_VARCHAR(${qi(by.name)}), '') K, ${agg} V FROM (${inner.sql}) t WHERE ${w.sql} GROUP BY 1
     ) ORDER BY V DESC NULLS LAST, K LIMIT 12`,
    [...inner.binds, ...w.binds],
  );
  const bars = r.map((x) => ({ label: x.K || '(blank)', v: Number(x.V ?? 0) }));
  const groups = Number(r[0]?.G ?? 0);
  const total = Number(r[0]?.T ?? 0);
  const shown = bars.reduce((s, b) => s + b.v, 0);
  if (groups > bars.length) bars.push({ label: `Other (${groups - bars.length})`, v: total - shown });
  return { by: by.name, value: val?.name ?? 'Rows', bars, groups, total };
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** CSV of every column of the filtered rows, streamed, up to csvCap rows. */
export async function csvStream(q: Query, signal?: AbortSignal) {
  const { e, version, inner, filters, w } = await prepare(q);
  const cap = csvCap(inner.cols.length);
  const names = inner.cols.map((c) => c.name);
  const stream = await snowflake.stream<Record<string, unknown>>(
    `SELECT ${names.map(qi).join(', ')} FROM (${inner.sql}) t WHERE ${w.sql} ORDER BY ${e.order} LIMIT ${cap}`,
    { binds: [...inner.binds, ...w.binds], signal, consumeTimeoutMs: 15 * 60_000 },
  );
  const enc = new TextEncoder();
  const it = stream[Symbol.asyncIterator]();
  let started = false;
  // Pull-based, so a slow download reads rows only as fast as they are sent.
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (!started) {
          started = true;
          controller.enqueue(enc.encode(names.map(csvCell).join(',') + '\r\n'));
          return;
        }
        const buf: string[] = [];
        while (buf.length < 2000) {
          const r = await it.next();
          if (r.done) {
            if (buf.length) controller.enqueue(enc.encode(buf.join('\r\n') + '\r\n'));
            controller.close();
            return;
          }
          buf.push(names.map((c) => csvCell(r.value[c])).join(','));
        }
        controller.enqueue(enc.encode(buf.join('\r\n') + '\r\n'));
      } catch (err) {
        console.error(new Date().toISOString(), 'dx csv stream', err);
        controller.error(err);
      }
    },
    async cancel() {
      await stream.close();
    },
  });
  const name = `${e.key}${version ? `_${version}` : ''}${filters.length ? '_filtered' : ''}.csv`.replace(/[^A-Za-z0-9._-]+/g, '_');
  return { body, name };
}

/**
 * For the AI agent: a filtered count, an optional grouped summary, and a few
 * sample rows of the default columns, from the same whitelisted catalog.
 */
export async function summarizeTable(q: Query & { by?: string | null; value?: string | null }) {
  const meta = await tableMeta(q.table, typeof q.version === 'string' ? q.version : null);
  const r = await tableRows({ ...q, version: meta.version, cols: meta.show.slice(0, 8) });
  const by = q.by && meta.cols.some((c) => c.name === q.by) ? q.by : null;
  const groups = by ? await chart({ ...q, version: meta.version, by, value: q.value ?? null }) : null;
  return {
    table: meta.name,
    ...(meta.note ? { note: meta.note } : {}),
    version: meta.version,
    filters: r.filters,
    matching_rows: r.matching,
    total_rows: r.total,
    columns: meta.cols.map((c) => c.name).slice(0, 60),
    sample: r.rows.slice(0, 5),
    groups: groups ? { by: groups.by, value: groups.value, bars: groups.bars.slice(0, 10) } : null,
  };
}
