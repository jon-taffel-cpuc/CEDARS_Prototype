/**
 * Program-year calendar for Programs and Claims: the jobs of a program year
 * (business plan, TUAL, the year itself, four quarterly claim filings, the
 * annual report, ex post), their state, the year's status, and which tabs are
 * open. Pure functions; client and server import this file.
 *
 * Claim jobs follow the data: a quarter is done when its claims are loaded,
 * "held" when a batch is waiting, late when the due date has passed without
 * either. Other jobs follow the CEDARS calendar dates.
 */

/** Claims are loaded from PY2016; 2028-2031 are business-plan (planning) years. */
export const FIRST_YEAR = 2016;
export const LAST_YEAR = 2031;
export const PROGRAM_YEARS: readonly number[] = Array.from({ length: LAST_YEAR - FIRST_YEAR + 1 }, (_, i) => FIRST_YEAR + i);
/** The cycle with program budgets loaded. Other years show budgets as "none loaded". */
export const CYCLE = { from: 2024, to: 2027 } as const;
export const budgetsLoaded = (year: number) => year >= CYCLE.from && year <= CYCLE.to;

/** Four-year cycles aligned to 2024-2027 (2016-19, 2020-23, 2024-27, 2028-31) and eight-year spans of two cycles. */
export const cycleStart = (year: number) => CYCLE.from + Math.floor((year - CYCLE.from) / 4) * 4;
export const spanStart = (year: number) => FIRST_YEAR + Math.floor((year - FIRST_YEAR) / 8) * 8;
export const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);
export const yearsLabel = (from: number, n: number) => `${from}–${from + n - 1}`;

export type TabKey = 'overview' | 'claims' | 'annual' | 'evres';
/** Evaluation results is not in the tab bar; ?tab=evres still opens it. */
export const TABS: [TabKey, string][] = [
  ['overview', 'Overview'],
  ['claims', 'Quarterly claims'],
  ['annual', 'Annual report'],
];
export const ALL_TABS: TabKey[] = ['overview', 'claims', 'annual', 'evres'];

export type JobState = 'done' | 'held' | 'late' | 'todo';
export type Job = {
  key: string;
  label: string;
  date: string; // YYYY-MM-DD
  /** Tab it opens, or a page it links to. */
  tab: TabKey | null;
  href: string | null;
  quarter: string | null; // 'Q1'.. for claim jobs
  state: JobState;
  detail: string;
};

export type YearStatus = 'Planned' | 'Approved' | 'Active' | 'Reporting' | 'Closed';

/** Quarterly claims due dates: Q1 Jun 1, Q2 Sep 1, Q3 Dec 1, Q4 Mar 1 of the next year. */
export function dueDate(year: number, q: string): string {
  return { Q1: `${year}-06-01`, Q2: `${year}-09-01`, Q3: `${year}-12-01`, Q4: `${year + 1}-03-01` }[q] ?? `${year}-12-31`;
}

export type CalendarData = {
  /** Claim quarters loaded, e.g. ['2026Q1'] */
  loaded: string[];
  /** Claim quarters in held batches */
  held: string[];
  /** Programs with claims per quarter in this year, and programs in scope */
  filed?: Partial<Record<string, number>>;
  programs?: number;
};

export function jobs(year: number, today: string, d: CalendarData): Job[] {
  const loaded = new Set(d.loaded);
  const held = new Set(d.held);
  const byDate = (date: string): JobState => (date <= today ? 'done' : 'todo');
  const out: Job[] = [
    {
      key: 'plan', label: 'Business plan', date: '2023-06-29', tab: null, href: '/business-plans', quarter: null,
      state: 'done', detail: '2024–2027 portfolio approved by the CPUC',
    },
    {
      key: 'tual', label: 'TUAL', date: `${year - 1}-09-01`, tab: null, href: '/tual', quarter: null,
      state: byDate(`${year - 1}-09-01`), detail: `True-up advice letter: sets the PY${year} budgets`,
    },
    {
      key: 'start', label: 'Program year', date: `${year}-01-01`, tab: 'overview', href: null, quarter: null,
      state: byDate(`${year}-01-01`), detail: `PY${year} begins`,
    },
  ];
  for (const q of ['Q1', 'Q2', 'Q3', 'Q4']) {
    const date = dueDate(year, q);
    const key = `${year}${q}`;
    const state: JobState = loaded.has(key) ? 'done' : held.has(key) ? 'held' : date < today ? 'late' : 'todo';
    const n = d.filed?.[q];
    const of = n !== undefined && d.programs ? ` · ${n} of ${d.programs} programs` : '';
    out.push({
      key: q.toLowerCase(), label: `${q} claims`, date, tab: 'claims', href: null, quarter: q, state,
      detail: `${q} claims filing${state === 'done' ? of : state === 'held' ? ' · batch waiting to load' : ''}`,
    });
  }
  const all = ['Q1', 'Q2', 'Q3', 'Q4'].every((q) => loaded.has(`${year}${q}`));
  const ar = `${year + 1}-05-01`;
  out.push({
    key: 'ar', label: 'Annual report', date: ar, tab: 'annual', href: null, quarter: null,
    state: all && ar <= today ? 'done' : ar < today ? 'late' : 'todo',
    detail: all ? 'Results for the program year' : 'Needs all four quarters of claims',
  });
  const ep = `${year + 1}-10-20`;
  out.push({
    key: 'ep', label: 'Ex post', date: ep, tab: 'evres', href: null, quarter: null, state: byDate(ep),
    detail: 'Ex post evaluation results (CPUC calendar date; no results are loaded here yet)',
  });
  return out;
}

export function yearStatus(year: number, today: string, d: CalendarData): YearStatus {
  if (today < `${year}-01-01`) return today >= `${year - 1}-09-01` ? 'Approved' : 'Planned';
  if (today <= `${year}-12-31`) return 'Active';
  const J = jobs(year, today, d);
  return J.every((j) => j.state === 'done') ? 'Closed' : 'Reporting';
}

/** Before the year starts only the Overview (the plan) is open. */
export const tabOpen = (tab: TabKey, year: number, today: string) => tab === 'overview' || today >= `${year}-01-01`;

/** The quarter to show first on File claims: the latest done, else the next due. */
export function defaultQuarter(year: number, today: string, d: CalendarData): string {
  const J = jobs(year, today, d).filter((j) => j.quarter);
  return (J.filter((j) => j.state === 'done').pop() ?? J.find((j) => j.date >= today) ?? J[0]).quarter!;
}

/** Share of a year's plan expected by now: quarters loaded / 4 (0 before, 1 after). */
export function yearPace(year: number, quartersLoaded: number, today: string): number {
  if (today < `${year}-01-01`) return 0;
  return Math.min(1, quartersLoaded / 4);
}

/** Share of the 2024-2027 cycle expected by the end of `year`: quarters loaded 2024..year / 16. */
export function cyclePace(year: number, quartersByYear: Record<number, number>): number {
  let q = 0;
  for (let y = CYCLE.from; y <= Math.min(year, CYCLE.to); y++) q += quartersByYear[y] ?? 0;
  return Math.min(1, q / 16);
}

export const STATUS_COLOR: Record<YearStatus, string> = {
  Planned: 'var(--muted-foreground)',
  Approved: 'var(--primary)',
  Active: 'var(--success)',
  Reporting: 'var(--link)',
  Closed: 'var(--muted-foreground)',
};

export function shortDate(d: string): string {
  const D = new Date(`${d}T12:00:00`);
  return `${D.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ’${String(D.getFullYear()).slice(2)}`;
}

export function isoToday(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}
