/**
 * The CEDARS assistant's tools, as in the prototype (portfolio_summary,
 * find_programs, evaluation_overview, platform_digest), on the real tables,
 * plus explore_table over the Data Explorer catalog. Each tool validates its
 * arguments, runs fixed SQL with binds, and returns small JSON. Server only.
 */

import { DB, DIM_SQL, n, nOrNull, quartersLoaded, rows, T } from '@/lib/cedars';
import { CLAIM_CALENDAR, PAS, paShort } from '@/lib/cedars-meta';
import { CATALOG, ENTRY } from '@/lib/dx-catalog';
import { cleanFilters, dataHref } from '@/lib/dx';
import { summarizeTable, tableMeta } from '@/lib/dx-server';
import { E, openWindows } from '@/lib/eval-server';

export type ToolArgs = Record<string, unknown>;
export type ToolResult = Record<string, unknown> & { link?: { href: string; label: string } };

const round = (v: unknown, d = 0) => {
  const x = nOrNull(v);
  return x === null ? null : Number(x.toFixed(d));
};

/** A PA from a code or a name ("PG&E", "pge", "BayREN"), or null for all. */
export function paOf(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const t = String(v).toLowerCase().replace(/[^a-z0-9&-]/g, '');
  if (!t || t === 'all') return null;
  return PAS.find((p) => p.id.toLowerCase() === t || p.short.toLowerCase().replace(/[^a-z0-9&-]/g, '') === t || p.name.toLowerCase().replace(/[^a-z0-9&-]/g, '') === t)?.id ?? null;
}
export function yearOf(v: unknown): number | null {
  const y = Number(String(v ?? '').replace(/^py/i, ''));
  return Number.isInteger(y) && y >= 2020 && y <= 2035 ? y : null;
}
const BY = ['PA', 'Sector', 'Segment', 'Year', 'Program', 'Measure', 'Measure type'] as const;
const byOf = (v: unknown) => (BY as readonly string[]).find((b) => b.toLowerCase() === String(v ?? '').toLowerCase()) ?? 'PA';

function scopeWhere(pa: string | null, year: number | null) {
  const parts: string[] = [];
  const binds: (string | number)[] = [];
  if (pa) {
    parts.push('PA = ?');
    binds.push(pa);
  }
  if (year) {
    parts.push('PROGRAM_YEAR = ?');
    binds.push(year);
  }
  return { sql: parts.length ? parts.join(' AND ') : 'TRUE', binds };
}

// ---------------------------------------------------------------- portfolio_summary
export async function portfolioSummary(a: ToolArgs): Promise<ToolResult> {
  const pa = paOf(a.pa);
  const year = yearOf(a.year);
  const by = byOf(a.by);
  const evaluated = String(a.view ?? '').toLowerCase() === 'evaluated';
  const w = scopeWhere(pa, year);
  const dim = DIM_SQL[by];
  const src = evaluated ? E.claimV : T.cube;
  const tsb = evaluated ? 'EV_TSB' : 'TSB';
  const ben = evaluated ? 'EV_CE_BENEFITS' : 'CE_BENEFITS';
  const kwh = evaluated ? 'EV_FY_NET_KWH' : 'FY_NET_KWH';
  const thm = evaluated ? 'EV_FY_NET_THERM' : 'FY_NET_THERM';
  const [tot, groups, plan, loaded] = await Promise.all([
    rows(
      `SELECT SUM(${tsb}) TSB, ${evaluated ? 'NULL' : `SUM(IFF(IS_CS, ${tsb}, 0))`} TSB_CS, SUM(EXPENDITURE) SPEND, ${evaluated ? 'NULL' : 'SUM(INCENTIVES)'} INC,
              SUM(${ben}) / NULLIF(SUM(TRC_COST), 0) TRC, SUM(${ben}) / NULLIF(SUM(PAC_COST), 0) PAC,
              SUM(${kwh}) KWH, SUM(${thm}) THM, SUM(N_CLAIMS) CLAIMS
         FROM ${src} WHERE ${w.sql}`,
      w.binds,
    ),
    rows(
      `SELECT ${dim} K, SUM(${tsb}) TSB, ${evaluated ? 'NULL' : `SUM(IFF(IS_CS, ${tsb}, 0))`} TSB_CS, SUM(EXPENDITURE) SPEND, SUM(${ben}) / NULLIF(SUM(TRC_COST), 0) TRC
         FROM ${src} WHERE ${w.sql} GROUP BY 1 ORDER BY 2 DESC NULLS LAST LIMIT 10`,
      w.binds,
    ),
    rows(
      `SELECT SUM(BUDGET) BUDGET, SUM(TSB_GOAL) GOAL FROM ${T.budgetPy}
        WHERE ${w.sql} AND PROGRAM_YEAR IN (SELECT DISTINCT PROGRAM_YEAR FROM ${T.cube})`,
      w.binds,
    ),
    quartersLoaded(),
  ]);
  const t = tot[0] ?? {};
  return {
    scope: { pa: pa ? paShort(pa) : 'All PAs', year: year ?? 'All years (2024 onward)', values: evaluated ? 'evaluated (ex post, approximate)' : 'filed' },
    quarters_loaded: loaded,
    TSB: round(t.TSB),
    TSB_codes_and_standards: round(t.TSB_CS),
    spending: round(t.SPEND),
    incentives: round(t.INC),
    TRC: round(t.TRC, 2),
    PAC: round(t.PAC, 2),
    net_GWh: round(n(t.KWH) / 1e6, 1),
    net_therms: round(t.THM),
    claims: round(t.CLAIMS),
    budget_filed: round(plan[0]?.BUDGET),
    TSB_goal: round(plan[0]?.GOAL),
    note:
      'TSB includes Codes and Standards (C&S) advocacy, filed mostly under Cross-Cutting; Home and TSB goals leave C&S out, so say so when C&S is a large share. ' +
      'TSB goals exist for IOU PA-years only; a year under way is partly loaded (see quarters_loaded).',
    by,
    groups: groups.map((g) => ({ name: by === 'PA' ? paShort(String(g.K)) : String(g.K), TSB: round(g.TSB), TSB_codes_and_standards: round(g.TSB_CS), spending: round(g.SPEND), TRC: round(g.TRC, 2) })),
  };
}

// ---------------------------------------------------------------- find_programs
export async function findPrograms(a: ToolArgs): Promise<ToolResult> {
  const pa = paOf(a.pa);
  const loaded = await quartersLoaded();
  const latest = Math.max(...Object.keys(loaded).map(Number));
  const year = yearOf(a.year) ?? latest;
  const q = String(a.query ?? '').trim().slice(0, 60);
  const below = nOrNull(a.trc_below);
  const above = nOrNull(a.trc_above);
  const binds: (string | number)[] = [year];
  let where = 'c.PROGRAM_YEAR = ?';
  if (pa) {
    where += ' AND c.PA = ?';
    binds.push(pa);
  }
  if (q) {
    where += ` AND (c.PROGRAM_NAME ILIKE ? OR c.PROGRAM_ID ILIKE ? OR c.SECTOR ILIKE ? OR c.SEGMENT ILIKE ?)`;
    binds.push(...Array(4).fill(`%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`));
  }
  const having: string[] = [];
  if (below !== null) {
    having.push('TRC < ?');
    binds.push(below);
  }
  if (above !== null) {
    having.push('TRC > ?');
    binds.push(above);
  }
  const r = await rows(
    `WITH p AS (
       SELECT c.PA, c.PROGRAM_ID, ANY_VALUE(c.PROGRAM_NAME) NAME, MODE(c.SECTOR) SECTOR, MODE(c.SEGMENT) SEGMENT,
              SUM(c.TSB) TSB, SUM(c.EXPENDITURE) SPEND, SUM(c.CE_BENEFITS) / NULLIF(SUM(c.TRC_COST), 0) TRC, SUM(c.N_CLAIMS) CLAIMS
         FROM ${T.cube} c WHERE ${where} GROUP BY 1, 2
     )
     SELECT p.*, b.BUDGET, COUNT(*) OVER () N FROM p
       LEFT JOIN ${T.programPy} b ON b.PROGRAM_ID = p.PROGRAM_ID AND b.PA = p.PA AND b.PROGRAM_YEAR = ${year}
      ${having.length ? `WHERE ${having.join(' AND ')}` : ''}
      ORDER BY TSB DESC NULLS LAST LIMIT 8`,
    binds,
  );
  return {
    year,
    quarters_loaded_that_year: loaded[year] ?? 0,
    count: n(r[0]?.N),
    programs: r.map((x) => ({
      id: String(x.PROGRAM_ID),
      name: String(x.NAME ?? x.PROGRAM_ID),
      pa: paShort(String(x.PA)),
      sector: x.SECTOR,
      segment: x.SEGMENT,
      budget: round(x.BUDGET),
      spent: round(x.SPEND),
      TSB: round(x.TSB),
      TRC: round(x.TRC, 2),
      claims: round(x.CLAIMS),
    })),
    link: { href: '/programs', label: 'Open Programs and Claims' },
  };
}

// ---------------------------------------------------------------- evaluation_overview
export async function evaluationOverview(a: ToolArgs): Promise<ToolResult> {
  const year = yearOf(a.year);
  const w = scopeWhere(null, year);
  const [cov, sets, studies, open] = await Promise.all([
    rows(
      `SELECT SUM(TSB) TSB, SUM(EV_TSB) EV_TSB, SUM(IFF(EVALUATED, TSB, 0)) / NULLIF(SUM(TSB), 0) SHARE_TSB,
              SUM(IFF(EVALUATED, EXPENDITURE, 0)) / NULLIF(SUM(EXPENDITURE), 0) SHARE_SPEND
         FROM ${E.claimV} WHERE ${w.sql}`,
      w.binds,
    ),
    rows(`SELECT COUNT(*) N, MAX(SET_ID) LATEST, (SELECT COUNT(*) FROM ${E.current}) FACTORS FROM ${E.set}`),
    rows(`SELECT STATUS_NOW S, COUNT(*) N, COUNT_IF(STATUS_INFERRED) INF FROM ${E.studyV} GROUP BY 1 ORDER BY 2 DESC`),
    openWindows(),
  ]);
  const c = cov[0] ?? {};
  return {
    year: year ?? 'All years',
    claimed_TSB: round(c.TSB),
    evaluated_TSB: round(c.EV_TSB),
    realization_rate: c.TSB && n(c.TSB) ? round(n(c.EV_TSB) / n(c.TSB), 2) : null,
    share_TSB_evaluated: round(c.SHARE_TSB, 3),
    share_expenditure_evaluated: round(c.SHARE_SPEND, 3),
    result_sets_published: n(sets[0]?.N),
    factors_in_effect: n(sets[0]?.FACTORS),
    note: n(sets[0]?.N) ? 'Evaluated values apply published factors without a CET rerun (approximate).' : 'No ex post result set is published yet, so evaluated values equal filed values.',
    projects_by_status: Object.fromEntries(studies.map((s) => [String(s.S), n(s.N)])),
    status_note: 'Study status is inferred from PDA postings unless entered in the app.',
    open_for_comment: open.slice(0, 8).map((o) => ({ study: o.studyName, id: o.studyId, deliverable: o.kind, closes: o.close, comments: o.nComments, window: o.closeSource === 'DEFAULT' ? 'assumed 14 days' : 'from the posting' })),
    open_count: open.length,
    link: { href: '/evaluation', label: 'Open Evaluation' },
  };
}

// ---------------------------------------------------------------- platform_digest
export async function platformDigest(): Promise<ToolResult> {
  const [today, batches, checks, failing, events, runs, open, loaded] = await Promise.all([
    rows<{ T: string }>(`SELECT TO_VARCHAR(CURRENT_DATE(), 'YYYY-MM-DD') T`),
    rows(`SELECT BATCH_ID, LABEL, STATUS, N_ROWS, TSB, TO_VARCHAR(COALESCE(LOADED_AT, HELD_AT), 'YYYY-MM-DD') AT FROM ${T.batch} ORDER BY SEQ`),
    rows(`SELECT STATUS, COUNT(*) N FROM ${T.check} GROUP BY 1`),
    rows(`SELECT PROGRAM_YEAR, PA, METRIC, BUILD_VALUE, SOT_VALUE, NOTE FROM ${T.check} WHERE STATUS <> 'MATCH' ORDER BY ABS(BUILD_VALUE - SOT_VALUE) DESC NULLS LAST LIMIT 5`),
    rows(
      `SELECT * FROM (
         SELECT AT::TIMESTAMP_TZ AS AT, 'Batch ' || BATCH_ID || ': ' || ACTION AS WHAT, ACTOR AS BY_ FROM ${T.batchEvent}
         UNION ALL SELECT AT::TIMESTAMP_TZ, 'Claim ' || CLAIM_ID || ': ' || ACTION, ACTOR FROM ${T.claimEvent}
         UNION ALL SELECT AT::TIMESTAMP_TZ, 'Evaluation ' || ENTITY || ' ' || ENTITY_ID || ': ' || ACTION, BY_USER FROM ${E.event}
       ) ORDER BY AT DESC LIMIT 8`,
    ),
    rows(`SELECT RUN_ID, PROGRAM_NAME, PA, ACC_VERSION, TO_VARCHAR(CREATED_AT, 'YYYY-MM-DD') AT FROM ${DB}.CEDARS_PROTO_CET_RUN ORDER BY CREATED_AT DESC LIMIT 3`),
    openWindows(),
    quartersLoaded(),
  ]);
  const d = today[0]?.T ?? '';
  // The next claims due date on the CEDARS calendar (quarter, month-day, year offset).
  const y = Number(d.slice(0, 4));
  const due = [y - 1, y]
    .flatMap((py) => CLAIM_CALENDAR.map(([q, md, off]) => ({ q: `${py}${q}`, due: `${py + off}-${md}` })))
    .filter((x) => x.due >= d)
    .sort((a, b) => a.due.localeCompare(b.due))[0];
  return {
    date: d,
    claims_batches: batches.map((b) => ({ id: b.BATCH_ID, label: b.LABEL, status: b.STATUS === 'LOADED' ? 'loaded' : 'waiting (held)', claims: n(b.N_ROWS), TSB: round(b.TSB), since: b.AT })),
    quarters_loaded: loaded,
    next_claims_due: due ?? null,
    build_checks: Object.fromEntries(checks.map((c) => [String(c.STATUS), n(c.N)])),
    largest_check_gaps: failing.map((f) => ({ year: n(f.PROGRAM_YEAR), pa: paShort(String(f.PA)), metric: f.METRIC, built: round(f.BUILD_VALUE), filed_summary: round(f.SOT_VALUE), note: f.NOTE })),
    open_for_comment: open.slice(0, 5).map((o) => ({ study: o.studyName, deliverable: o.kind, closes: o.close })),
    open_for_comment_count: open.length,
    recent_activity: events.map((e) => ({ when: String(e.AT ?? '').slice(0, 10), what: e.WHAT, by: e.BY_ })),
    latest_cet_runs: runs.map((r) => ({ id: r.RUN_ID, program: r.PROGRAM_NAME, pa: paShort(String(r.PA)), acc: r.ACC_VERSION, when: r.AT })),
  };
}

// ---------------------------------------------------------------- explore_table
export async function exploreTable(a: ToolArgs): Promise<ToolResult> {
  const key = String(a.table ?? '');
  if (!ENTRY.has(key)) return { error: `Unknown table. Use one of: ${CATALOG.map((e) => e.key).join(', ')}` };
  const meta = await tableMeta(key, typeof a.version === 'string' ? a.version : null);
  const filters = cleanFilters(Array.isArray(a.filters) ? a.filters : [], meta.cols);
  const s = await summarizeTable({ table: key, version: meta.version, filters, by: typeof a.group_by === 'string' ? a.group_by : null, value: typeof a.value === 'string' ? a.value : null });
  const dropped = Array.isArray(a.filters) ? a.filters.length - filters.length : 0;
  return {
    ...s,
    ...(dropped > 0 ? { ignored_filters: `${dropped} filter(s) did not match a column and were ignored` } : {}),
    link: { href: dataHref(key, filters, meta.versions.length > 1 && meta.version !== meta.versions.at(-1)?.id ? meta.version : null), label: `Open ${meta.name} in Data Explorer` },
  };
}

// ---------------------------------------------------------------- registry
export const PAGES: Record<string, { href: string; label: string }> = {
  home: { href: '/', label: 'Open Home' },
  'business-plans': { href: '/business-plans', label: 'Open Business plans' },
  tual: { href: '/tual', label: 'Open TUAL' },
  programs: { href: '/programs', label: 'Open Programs and Claims' },
  evaluation: { href: '/evaluation', label: 'Open Evaluation' },
  cet: { href: '/cet', label: 'Open the CET sandbox' },
  data: { href: '/data', label: 'Open Data Explorer' },
  api: { href: '/developers', label: 'Open the API docs' },
};

export type Tool = { name: string; description: string; args: string; run: (a: ToolArgs) => Promise<ToolResult> };

export const TOOLS: Tool[] = [
  {
    name: 'portfolio_summary',
    description: 'Portfolio totals from filed claims (or evaluated values): TSB, spending, incentives, TRC, PAC, net GWh and therms, claims, filed budget and TSB goal, and the top 10 groups.',
    args: `{"pa": PA code or name or "All", "year": 2024|2025|2026|"All", "view": "filed"|"evaluated", "by": ${BY.map((b) => `"${b}"`).join('|')}}`,
    run: portfolioSummary,
  },
  {
    name: 'find_programs',
    description: 'Programs in one program year (default: the latest loaded) with budget, spending, TSB and TRC, largest TSB first (top 8 and the total count).',
    args: '{"query": words in the program name, ID, sector or segment, "pa": PA, "year": YYYY, "trc_below": number, "trc_above": number}',
    run: findPrograms,
  },
  {
    name: 'evaluation_overview',
    description: 'Ex post evaluation status: claimed vs evaluated TSB, realization rate, share of TSB and spending evaluated, result sets published, projects by status, deliverables open for public comment.',
    args: '{"year": YYYY or "All"}',
    run: evaluationOverview,
  },
  {
    name: 'platform_digest',
    description: 'What is happening across the platform today: claim batches loaded and waiting, quarters loaded, the next claims due date, build checks against the filed summaries and the largest gaps, comment windows, recent activity, latest CET runs.',
    args: '{}',
    run: () => platformDigest(),
  },
  {
    name: 'explore_table',
    description:
      'Count and summarize rows of any Data Explorer table with filters, optionally grouped (row count or a numeric sum), with 5 sample rows and a link that opens the same filtered view. Use for questions about specific claims, measures, climate zones, filings, checks, CET results, studies, deliverables or comments.',
    args:
      '{"table": one of ' +
      CATALOG.map((e) => `"${e.key}" (${e.name})`).join(', ') +
      ', "filters": [{"c": COLUMN, "op": "eq"|"ne"|"in"|"contains"|"gt"|"ge"|"lt"|"le"|"blank"|"notblank", "v": value or list}], "group_by": COLUMN, "value": "Rows" or a numeric COLUMN}. Column names are upper case, e.g. claims: CLAIM_ID, PROGRAM_YEAR, QUARTER (2025Q3), PA (code), PROGRAM_ID, SECTOR, SEGMENT, CLIMATE_ZONE (1-16, 3A, 3B), MEASURE_DESCRIPTION, MEASURE_GROUP, NUM_UNITS, TSB, EXPENDITURE, FY_NET_KWH, FY_NET_THERM. If unsure of a table\'s columns, call it once without filters and read "columns".',
    run: exploreTable,
  },
];
export const TOOL = new Map(TOOLS.map((t) => [t.name, t]));
