/**
 * Evaluation: reference values and the pure logic shared by the routes and the
 * page (administrator labels, deliverable states, the comment window, the ex
 * post results CSV and which result applies to a claim). No server imports.
 */

import { PAS, SECTORS } from '@/lib/cedars-meta';

/** Administrators of evaluation studies: the PAs, the CPUC, and other PDA posting parties. */
export const ADMIN_LABEL: Record<string, string> = {
  CPUC: 'CPUC',
  ...Object.fromEntries(PAS.map((p) => [p.id, p.short])),
  SEMPRA: 'Sempra (SDG&E/SoCalGas)',
  IOU: 'IOU (unspecified)',
  REN: 'REN (unspecified)',
  CALMTA: 'CalMTA',
  ESAWG: 'ESA / Low Income WG',
  MFWG: 'Multifamily WG',
  CALADV: 'Cal Advocates',
  NRDC: 'NRDC',
  TURN: 'TURN',
};
export const adminLabel = (a: string | null | undefined) => (a ? (ADMIN_LABEL[a] ?? a) : 'Not stated');
/** Who can be chosen as the administrator of a new project. */
export const PROJECT_ADMINS = ['CPUC', ...PAS.map((p) => p.id)];

export const STUDY_STATUSES = ['Planning', 'Active', 'Completed', 'Inactive'] as const;
export type StudyStatus = (typeof STUDY_STATUSES)[number];

/** Deliverable kinds, in the order a study produces them (PDA work products map onto these). */
export const KINDS = [
  'Scope of work',
  'Workplan',
  'Sample design',
  'Survey instruments',
  'Data and instruments',
  'Interim memo',
  'Presentation',
  'Draft report',
  'Report',
  'Final report',
  'Appendix',
  'Response to comments',
  'Comments filed',
  'Other',
] as const;
/** Kinds offered when planning deliverables for a new project. */
export const PLAN_KINDS = ['Workplan', 'Sample design', 'Survey instruments', 'Interim memo', 'Presentation', 'Draft report', 'Final report'];

export const DELIVERABLE_STATUSES = ['Pending', 'Draft', 'Draft Comment Closed', 'Final'] as const;
export type DeliverableStatus = (typeof DELIVERABLE_STATUSES)[number];
export const STATUS_WORD: Record<DeliverableStatus, string> = {
  Pending: 'Pending',
  Draft: 'Draft (open for comment)',
  'Draft Comment Closed': 'Draft, comments closed',
  Final: 'Final',
};

export type DeliverableState = 'Open for comment' | 'Final' | 'Comments closed' | 'Pending';
/** Dot class for a deliverable state (list dots and the deliverables timeline). */
export const STATE_DOT: Record<DeliverableState, string> = {
  'Open for comment': 'open',
  Final: 'done',
  'Comments closed': 'half',
  Pending: '',
};

/** Days a posted draft is open for comment when the posting names no deadline. */
export const COMMENT_DAYS = 14;

/** YYYY-MM-DD plus n days, in calendar days (no time zone drift). */
export function addDays(iso: string, n: number): string {
  const d = new Date(`${iso.slice(0, 10)}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(`${toIso.slice(0, 10)}T12:00:00Z`) - Date.parse(`${fromIso.slice(0, 10)}T12:00:00Z`)) / 864e5);
}

/** The state a deliverable shows on a given day (mirrors CEDARS_PROTO_EVAL_DELIVERABLE_V). */
export function deliverableState(
  d: { status: string; postedAt: string | null; commentClose: string | null },
  today: string,
): DeliverableState {
  const open = !!d.commentClose && d.status !== 'Draft Comment Closed' && !!d.postedAt && d.postedAt <= today && today <= d.commentClose;
  if (open) return 'Open for comment';
  if (d.status === 'Final') return 'Final';
  if (d.status === 'Draft' || d.status === 'Draft Comment Closed') return 'Comments closed';
  return 'Pending';
}

export const COMMENT_ROLES = ['Public', 'PA staff', 'CPUC staff', 'Evaluator'] as const;

/* ---------------------------------------------------------------- ex post results */

export type ResultRow = {
  studyId: string;
  programYear: number;
  pa: string; // 'All' or a PA code
  sector: string; // 'All' or a sector
  measureId: string; // 'All' or a measure ID
  grrKwh: number | null;
  grrTherm: number | null;
  ntgKwh: number | null;
  ntgTherm: number | null;
  note: string | null;
};

export const RESULT_COLUMNS = ['StudyID', 'PrgYear', 'PA', 'Sector', 'MeasureID', 'GRR_kWh', 'GRR_Therm', 'NTG_kWh', 'NTG_Therm', 'Note'] as const;
export const RESULT_LIMITS = { grr: [0, 3], ntg: [0, 2] } as const;

export type ResultIssue = { row: number; level: 'error' | 'warning'; message: string };

const key = (r: Pick<ResultRow, 'programYear' | 'pa' | 'sector' | 'measureId'>) => `${r.programYear}|${r.pa}|${r.sector}|${r.measureId}`;
export const resultKey = key;

/** RFC 4180 CSV to rows of cells (quoted fields, doubled quotes, CRLF). */
export function parseCsvText(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') row.push(cell), (cell = '');
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((x) => x.trim() !== '')) out.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) out.push(row);
  return out;
}

const norm = (h: string) => h.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '');
const ALIASES: Record<string, (typeof RESULT_COLUMNS)[number]> = {
  STUDYID: 'StudyID', STUDY: 'StudyID', PROJECT: 'StudyID', PRGYEAR: 'PrgYear', PROGRAMYEAR: 'PrgYear', PY: 'PrgYear',
  PA: 'PA', SECTOR: 'Sector', MEASUREID: 'MeasureID', MEASURE: 'MeasureID', GRRKWH: 'GRR_kWh', GRRTHERM: 'GRR_Therm',
  GRRTHERMS: 'GRR_Therm', NTGKWH: 'NTG_kWh', NTGTHERM: 'NTG_Therm', NTGTHERMS: 'NTG_Therm', NOTE: 'Note', NOTES: 'Note',
};

/**
 * Check an ex post results CSV. Errors block saving; warnings do not.
 * `studies` are the known study IDs; `claimKeys` (optional) are the
 * "year|PA|sector|measure" combinations that have claims, to warn when a
 * result would apply to nothing.
 */
export function checkResults(
  table: string[][],
  ctx: { studies: Set<string>; claimYears: number[]; measures?: Set<string> },
): { rows: ResultRow[]; issues: ResultIssue[]; ok: boolean } {
  const issues: ResultIssue[] = [];
  const rows: ResultRow[] = [];
  if (table.length < 2) return { rows, issues: [{ row: 1, level: 'error', message: 'The file has no result rows.' }], ok: false };
  const head = table[0].map((h) => ALIASES[norm(h)] ?? null);
  for (const need of ['StudyID', 'PrgYear'] as const) {
    if (!head.includes(need)) issues.push({ row: 1, level: 'error', message: `Missing column ${need}.` });
  }
  if (!head.some((h) => h && h.startsWith('GRR_')) && !head.some((h) => h && h.startsWith('NTG_'))) {
    issues.push({ row: 1, level: 'error', message: 'Add at least one factor column: GRR_kWh, GRR_Therm, NTG_kWh or NTG_Therm.' });
  }
  if (issues.length) return { rows, issues, ok: false };
  const col = (r: string[], name: (typeof RESULT_COLUMNS)[number]) => {
    const i = head.indexOf(name);
    return i < 0 ? '' : (r[i] ?? '').trim();
  };
  const paIds = new Set(PAS.map((p) => p.id));
  const seen = new Map<string, number>();
  table.slice(1).forEach((r, i) => {
    const line = i + 2;
    const err = (message: string) => issues.push({ row: line, level: 'error', message });
    const warn = (message: string) => issues.push({ row: line, level: 'warning', message });
    const studyId = col(r, 'StudyID');
    const y = Number(col(r, 'PrgYear').replace(/^PY/i, ''));
    const pa = col(r, 'PA') || 'All';
    const secIn = col(r, 'Sector') || 'All';
    const sector = secIn === 'All' ? 'All' : (SECTORS.find((s) => s.toLowerCase() === secIn.toLowerCase()) ?? secIn);
    const measureId = col(r, 'MeasureID') || 'All';
    if (!studyId) err('StudyID is empty.');
    else if (!ctx.studies.has(studyId)) err(`Study ${studyId} is not on record. Create the project first.`);
    if (!Number.isInteger(y) || y < 2006 || y > 2040) err(`PrgYear "${col(r, 'PrgYear')}" is not a program year.`);
    else if (!ctx.claimYears.includes(y)) warn(`No claims are loaded for PY${y}; this result applies to nothing yet.`);
    if (pa !== 'All' && !paIds.has(pa)) err(`PA "${pa}" is not a CEDARS PA code (or All).`);
    if (sector !== 'All' && !SECTORS.includes(sector)) err(`Sector "${secIn}" is not a CEDARS sector (or All).`);
    if (measureId !== 'All' && ctx.measures && !ctx.measures.has(measureId)) warn(`No loaded claim has measure ${measureId}.`);
    const factor = (name: (typeof RESULT_COLUMNS)[number], [lo, hi]: readonly [number, number]) => {
      const v = col(r, name);
      if (v === '' || v === '–' || v === '-') return null;
      const x = Number(v);
      if (!Number.isFinite(x)) return err(`${name} "${v}" is not a number.`), null;
      if (x < lo || x > hi) err(`${name} ${x} is outside ${lo} to ${hi}.`);
      return x;
    };
    const row: ResultRow = {
      studyId,
      programYear: y,
      pa,
      sector,
      measureId,
      grrKwh: factor('GRR_kWh', RESULT_LIMITS.grr),
      grrTherm: factor('GRR_Therm', RESULT_LIMITS.grr),
      ntgKwh: factor('NTG_kWh', RESULT_LIMITS.ntg),
      ntgTherm: factor('NTG_Therm', RESULT_LIMITS.ntg),
      note: col(r, 'Note') || null,
    };
    if ([row.grrKwh, row.grrTherm, row.ntgKwh, row.ntgTherm].every((v) => v === null)) err('The row has no factor.');
    const k = key(row);
    if (seen.has(k)) err(`Same program year, PA, sector and measure as row ${seen.get(k)}.`);
    seen.set(k, line);
    rows.push(row);
  });
  return { rows, issues, ok: !issues.some((x) => x.level === 'error') };
}

/** The next result set: the current rows, with uploaded rows replacing those of the same key. */
export function mergeResults(current: ResultRow[], upload: ResultRow[], replaceAll: boolean): ResultRow[] {
  if (replaceAll) return upload;
  const up = new Set(upload.map(key));
  return [...current.filter((r) => !up.has(key(r))), ...upload];
}

/** Specificity of a result: measure 4, sector 2, PA 1 (the most specific applies). */
export const specificity = (r: Pick<ResultRow, 'pa' | 'sector' | 'measureId'>) =>
  (r.measureId !== 'All' ? 4 : 0) + (r.sector !== 'All' ? 2 : 0) + (r.pa !== 'All' ? 1 : 0);

/** The result that applies to a claim group (mirrors CEDARS_PROTO_EVAL_CLAIM_V), or null. */
export function matchResult<R extends ResultRow>(
  c: { programYear: number; pa: string; sector: string; measureId: string },
  results: R[],
): R | null {
  let best: R | null = null;
  for (const r of results) {
    if (r.programYear !== c.programYear) continue;
    if (r.pa !== 'All' && r.pa !== c.pa) continue;
    if (r.sector !== 'All' && r.sector !== c.sector) continue;
    if (r.measureId !== 'All' && r.measureId !== c.measureId) continue;
    if (!best || specificity(r) > specificity(best)) best = r;
  }
  return best;
}

/** CSV text from rows (quotes only where needed). */
export function toCsv(header: readonly string[], rows: (string | number | null | undefined)[][]): string {
  const q = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [header.map(q).join(','), ...rows.map((r) => r.map(q).join(','))].join('\r\n') + '\r\n';
}

/** A file name safe for a stage path: letters, digits, . _ - (as etl/compile_pda.py). */
export function safeFileName(name: string): string {
  const s = name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+|[._]+$/g, '') || 'file';
  const dot = s.lastIndexOf('.');
  const ext = dot > 0 && s.length - dot - 1 <= 8 ? s.slice(dot + 1) : '';
  const stem = (ext ? s.slice(0, dot) : s).slice(0, 100).replace(/[._-]+$/, '') || 'file';
  return ext ? `${stem}.${ext}` : stem;
}

export function fileSize(bytes: number | null | undefined): string {
  if (!bytes) return '';
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`;
  return `${bytes} B`;
}
