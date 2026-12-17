/**
 * Evaluation, server side: reads of studies, deliverables, comments, files and
 * ex post results, and the writes the page makes. Every write is logged in
 * CEDARS_PROTO_EVAL_EVENT. Server only.
 */

import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DB, n, nOrNull, rows } from '@/lib/cedars';
import { safeFileName, type ResultRow } from '@/lib/eval';
import type { CommentForm, DeliverableForm, StudyForm } from '@/lib/eval-input';
import type {
  CommentRow,
  Deliverable,
  DeliverableDetail,
  Dot,
  FileRow,
  OpenWindow,
  ResultSet,
  StoredResult,
  StudyDetail,
  StudyListRow,
} from '@/lib/eval-types';
import { snowflake } from '@/lib/snowflake';

export const E = {
  study: `${DB}.CEDARS_PROTO_EVAL_STUDY`,
  studyV: `${DB}.CEDARS_PROTO_EVAL_STUDY_V`,
  deliv: `${DB}.CEDARS_PROTO_EVAL_DELIVERABLE`,
  delivV: `${DB}.CEDARS_PROTO_EVAL_DELIVERABLE_V`,
  comment: `${DB}.CEDARS_PROTO_EVAL_COMMENT`,
  file: `${DB}.CEDARS_PROTO_EVAL_FILE`,
  event: `${DB}.CEDARS_PROTO_EVAL_EVENT`,
  set: `${DB}.CEDARS_PROTO_EVAL_RESULT_SET`,
  result: `${DB}.CEDARS_PROTO_EVAL_RESULT`,
  current: `${DB}.CEDARS_PROTO_EVAL_RESULT_CURRENT`,
  base: `${DB}.CEDARS_PROTO_EVAL_CLAIM_BASE`,
  claimV: `${DB}.CEDARS_PROTO_EVAL_CLAIM_V`,
  stage: `@${DB}.CEDARS_PROTO_EVAL_FILES`,
} as const;

/** Study IDs: PDA S0001–S9999, or EE-YYYY-NNN made here. */
export const STUDY_ID_RE = /^(S\d{4}|EE-\d{4}-\d{3})$/;
export const DELIVERABLE_ID_RE = /^(P\d{1,7}|D-[0-9a-f]{10})$/;
export const COMMENT_ID_RE = /^(K\d{1,7}|C-[0-9a-f]{10})$/;
export const FILE_ID_RE = /^(F\d{1,7}|F-[0-9a-f]{10})$/;

const D = (c: string) => `TO_VARCHAR(${c}, 'YYYY-MM-DD')`;
const TS = (c: string) => `TO_VARCHAR(${c}, 'YYYY-MM-DD"T"HH24:MI:SSTZH:TZM')`;
const S = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v));
const list = (v: unknown) => (v ? String(v).split('|').filter(Boolean) : []);
const newId = (p: string) => `${p}-${randomBytes(5).toString('hex')}`;

export async function today(): Promise<string> {
  const r = await rows<{ T: string }>(`SELECT ${D('CURRENT_DATE()')} AS T`);
  return String(r[0]?.T);
}

export async function logEvent(e: { by: string; entity: string; id: string; study: string | null; action: string; detail?: unknown }) {
  await rows(
    `INSERT INTO ${E.event} (EVENT_ID, AT, BY_USER, ENTITY, ENTITY_ID, STUDY_ID, ACTION, DETAIL)
     SELECT ?, CURRENT_TIMESTAMP(), ?, ?, ?, ?, ?, PARSE_JSON(?)`,
    [newId('E'), e.by, e.entity, e.id, e.study ?? '', e.action, JSON.stringify(e.detail ?? {})],
  );
}

/* ---------------------------------------------------------------- reads */

const STUDY_COLS = `STUDY_ID, NAME, ADMIN, ARRAY_TO_STRING(ADMINS, '|') AS ADMINS, FIRM, CONTRACT, STATUS_NOW, STATUS_INFERRED,
  ARRAY_TO_STRING(SECTORS, '|') AS SECTORS, ARRAY_TO_STRING(TECH_TAGS, '|') AS TECH, ARRAY_TO_STRING(RESEARCH_TYPES, '|') AS RTYPES,
  ARRAY_TO_STRING(PROGRAM_YEARS, '|') AS PYS, ${D('FIRST_POSTED')} AS FIRST_POSTED, ${D('LAST_POSTED')} AS LAST_POSTED,
  N_DELIVERABLES, N_OPEN, N_COMMENTS, ${D('NEXT_CLOSE')} AS NEXT_CLOSE, TO_JSON(DOTS) AS DOTS, SOURCE`;

function studyRow(x: Record<string, unknown>): StudyListRow {
  return {
    id: String(x.STUDY_ID),
    name: String(x.NAME ?? x.STUDY_ID),
    admin: S(x.ADMIN),
    admins: list(x.ADMINS),
    firm: S(x.FIRM),
    contract: S(x.CONTRACT),
    status: String(x.STATUS_NOW),
    statusInferred: x.STATUS_INFERRED === true || x.STATUS_INFERRED === 'true',
    sectors: list(x.SECTORS),
    tech: list(x.TECH),
    rtypes: list(x.RTYPES),
    pys: list(x.PYS).map(Number),
    first: S(x.FIRST_POSTED),
    last: S(x.LAST_POSTED),
    nDeliverables: n(x.N_DELIVERABLES),
    nOpen: n(x.N_OPEN),
    nComments: n(x.N_COMMENTS),
    nextClose: S(x.NEXT_CLOSE),
    dots: (x.DOTS ? (JSON.parse(String(x.DOTS)) as Dot[]) : []).map((d) => ({ k: d.k, s: d.s, d: d.d ?? null })),
    source: x.SOURCE === 'APP' ? 'APP' : 'PDA',
  };
}

export async function listStudies(): Promise<StudyListRow[]> {
  const r = await rows(`SELECT ${STUDY_COLS} FROM ${E.studyV} ORDER BY COALESCE(LAST_POSTED, START_DATE, '1900-01-01') DESC, STUDY_ID DESC`);
  return r.map(studyRow);
}

export async function openWindows(): Promise<OpenWindow[]> {
  const r = await rows(
    `SELECT d.STUDY_ID, s.NAME, d.DELIVERABLE_ID, d.KIND, d.TITLE, ${D('d.POSTED_AT')} AS POSTED, ${D('d.COMMENT_CLOSE')} AS CLOSE,
            d.CLOSE_SOURCE, d.N_COMMENTS
       FROM ${E.delivV} d JOIN ${E.study} s ON s.STUDY_ID = d.STUDY_ID
      WHERE d.IS_OPEN ORDER BY d.COMMENT_CLOSE, d.DELIVERABLE_ID`,
  );
  return r.map((x) => ({
    studyId: String(x.STUDY_ID),
    studyName: String(x.NAME),
    deliverableId: String(x.DELIVERABLE_ID),
    kind: String(x.KIND),
    title: String(x.TITLE ?? x.KIND),
    posted: S(x.POSTED),
    close: String(x.CLOSE),
    closeSource: S(x.CLOSE_SOURCE),
    nComments: n(x.N_COMMENTS),
  }));
}

export async function fileCounts(): Promise<{ listed: number; onStage: number }> {
  const r = await rows<{ L: string; S: string }>(
    `SELECT (SELECT COUNT(*) FROM ${E.file} WHERE AVAILABLE AND REMOVED_AT IS NULL) AS L,
            (SELECT COUNT(*) FROM DIRECTORY(${E.stage})) AS S`,
  );
  return { listed: n(r[0]?.L), onStage: n(r[0]?.S) };
}

const DELIV_COLS = `DELIVERABLE_ID, STUDY_ID, PDA_ID, KIND, TITLE, WORK_PRODUCT, STATUS, STATE, ${D('POSTED_AT')} AS POSTED_AT,
  ${D('DRAFT_AT')} AS DRAFT_AT, ${D('FINAL_AT')} AS FINAL_AT, ${D('DUE_DATE')} AS DUE_DATE, ${D('COMMENT_CLOSE')} AS COMMENT_CLOSE,
  CLOSE_SOURCE, CLOSE_TEXT, POSTING_PARTY, SUMMARY, PDA_LINK, CALMAC_ID, N_COMMENTS, N_FILES, SOURCE`;

function delivRow(x: Record<string, unknown>): Deliverable {
  return {
    id: String(x.DELIVERABLE_ID),
    studyId: String(x.STUDY_ID),
    pdaId: nOrNull(x.PDA_ID),
    kind: String(x.KIND ?? 'Other'),
    title: String(x.TITLE ?? x.KIND ?? ''),
    workProduct: S(x.WORK_PRODUCT),
    status: String(x.STATUS ?? 'Pending'),
    state: String(x.STATE) as Deliverable['state'],
    postedAt: S(x.POSTED_AT),
    draftAt: S(x.DRAFT_AT),
    finalAt: S(x.FINAL_AT),
    due: S(x.DUE_DATE),
    commentClose: S(x.COMMENT_CLOSE),
    closeSource: S(x.CLOSE_SOURCE),
    closeText: S(x.CLOSE_TEXT),
    postingParty: S(x.POSTING_PARTY),
    summary: S(x.SUMMARY),
    pdaLink: S(x.PDA_LINK),
    calmac: S(x.CALMAC_ID),
    nComments: n(x.N_COMMENTS),
    nFiles: n(x.N_FILES),
    source: String(x.SOURCE ?? 'PDA'),
  };
}

const RESULT_COLS = `SET_ID, RESULT_ID, STUDY_ID, PROGRAM_YEAR, PA, SECTOR, MEASURE_ID, GRR_KWH, GRR_THERM, NTG_KWH, NTG_THERM, ${D('PUBLISHED')} AS PUBLISHED, NOTE`;
export function resultRow(x: Record<string, unknown>): StoredResult {
  return {
    setId: String(x.SET_ID),
    resultId: String(x.RESULT_ID),
    studyId: String(x.STUDY_ID),
    programYear: n(x.PROGRAM_YEAR),
    pa: String(x.PA ?? 'All'),
    sector: String(x.SECTOR ?? 'All'),
    measureId: String(x.MEASURE_ID ?? 'All'),
    grrKwh: nOrNull(x.GRR_KWH),
    grrTherm: nOrNull(x.GRR_THERM),
    ntgKwh: nOrNull(x.NTG_KWH),
    ntgTherm: nOrNull(x.NTG_THERM),
    published: S(x.PUBLISHED),
    note: S(x.NOTE),
  };
}

export async function currentResults(): Promise<StoredResult[]> {
  return (await rows(`SELECT ${RESULT_COLS} FROM ${E.current} ORDER BY PROGRAM_YEAR, STUDY_ID, RESULT_ID`)).map(resultRow);
}

export async function resultSets(): Promise<ResultSet[]> {
  const r = await rows(
    `SELECT SET_ID, SEQ, ${TS('PUBLISHED_AT')} AS AT, PUBLISHED_BY, NOTE, SOURCE_FILE, N_ROWS, N_NEW FROM ${E.set} ORDER BY SEQ DESC`,
  );
  return r.map((x) => ({
    id: String(x.SET_ID),
    seq: n(x.SEQ),
    at: String(x.AT),
    by: String(x.PUBLISHED_BY ?? ''),
    note: S(x.NOTE),
    file: S(x.SOURCE_FILE),
    rows: n(x.N_ROWS),
    added: n(x.N_NEW),
  }));
}

export async function studyDetail(id: string): Promise<StudyDetail | null> {
  const [s] = await rows(
    `SELECT ${STUDY_COLS}, LEAD, BUDGET, ${D('START_DATE')} AS START_DATE, ${D('END_DATE')} AS END_DATE,
            ARRAY_TO_STRING(SEGMENTS, '|') AS SEGMENTS, ARRAY_TO_STRING(MEASURE_IDS, '|') AS MEASURES, DETAILS,
            PORTFOLIO_CYCLES, CALMAC_IDS, GROUPING_BASIS, CREATED_BY, ${TS('UPDATED_AT')} AS UPDATED_AT, UPDATED_BY
       FROM ${E.studyV} WHERE STUDY_ID = ?`,
    [id],
  );
  if (!s) return null;
  const [dl, res] = await Promise.all([
    rows(`SELECT ${DELIV_COLS} FROM ${E.delivV} WHERE STUDY_ID = ? ORDER BY COALESCE(POSTED_AT, DUE_DATE, '2999-12-31'), DELIVERABLE_ID`, [id]),
    rows(`SELECT ${RESULT_COLS} FROM ${E.current} WHERE STUDY_ID = ? ORDER BY PROGRAM_YEAR, RESULT_ID`, [id]),
  ]);
  return {
    ...studyRow(s),
    lead: S(s.LEAD),
    budget: nOrNull(s.BUDGET),
    start: S(s.START_DATE),
    end: S(s.END_DATE),
    segments: list(s.SEGMENTS),
    measures: list(s.MEASURES),
    details: S(s.DETAILS),
    cycles: S(s.PORTFOLIO_CYCLES),
    calmac: S(s.CALMAC_IDS),
    grouping: S(s.GROUPING_BASIS),
    createdBy: S(s.CREATED_BY),
    updatedAt: S(s.UPDATED_AT),
    updatedBy: S(s.UPDATED_BY),
    deliverables: dl.map(delivRow),
    results: res.map(resultRow),
  };
}

export async function deliverableDetail(id: string, me: string): Promise<DeliverableDetail | null> {
  const [d] = await rows(`SELECT ${DELIV_COLS} FROM ${E.delivV} WHERE DELIVERABLE_ID = ?`, [id]);
  if (!d) return null;
  const [st, fl, cm, t] = await Promise.all([
    rows(`SELECT STUDY_ID, NAME, ADMIN FROM ${E.study} WHERE STUDY_ID = ?`, [String(d.STUDY_ID)]),
    rows(
      `SELECT FILE_ID, ROLE, FILE_NAME, SIZE_BYTES, AVAILABLE, NOTE, SOURCE, ${TS('UPLOADED_AT')} AS AT, UPLOADED_BY, COMMENT_ID
         FROM ${E.file} WHERE DELIVERABLE_ID = ? AND REMOVED_AT IS NULL
        ORDER BY COMMENT_ID NULLS FIRST, IFF(ROLE = 'Main document', 0, 1), UPLOADED_AT, FILE_NAME`,
      [id],
    ),
    rows(
      `SELECT c.COMMENT_ID, c.AUTHOR, c.AUTHOR_INFERRED, c.ORG, c.ROLE, c.ON_BEHALF, c.SECTION, c.SUBJECT, c.COMMENT_TYPE, c.BODY,
              c.ATTACHMENT_NAME, f.FILE_ID AS ATTACHMENT_FILE_ID, c.RESPONSE, c.RESPONSE_BY, ${D('c.RESPONSE_DATE')} AS RESPONSE_DATE,
              ${TS('c.SUBMITTED_AT')} AS SUBMITTED_AT, ${TS('c.EDITED_AT')} AS EDITED_AT, c.CREATED_BY, c.SOURCE
         FROM ${E.comment} c
         LEFT JOIN ${E.file} f ON f.COMMENT_ID = c.COMMENT_ID AND f.AVAILABLE AND f.REMOVED_AT IS NULL
        WHERE c.DELIVERABLE_ID = ? AND c.DELETED_AT IS NULL
        QUALIFY ROW_NUMBER() OVER (PARTITION BY c.COMMENT_ID ORDER BY f.FILE_ID) = 1
        ORDER BY c.SUBMITTED_AT, c.COMMENT_ID`,
      [id],
    ),
    today(),
  ]);
  const files: FileRow[] = fl.map((x) => ({
    id: String(x.FILE_ID),
    role: String(x.ROLE ?? ''),
    name: String(x.FILE_NAME ?? 'file'),
    size: nOrNull(x.SIZE_BYTES),
    available: x.AVAILABLE === true || x.AVAILABLE === 'true',
    note: S(x.NOTE),
    source: String(x.SOURCE),
    uploadedAt: S(x.AT),
    uploadedBy: S(x.UPLOADED_BY),
    commentId: S(x.COMMENT_ID),
  }));
  const comments: CommentRow[] = cm.map((x) => ({
    id: String(x.COMMENT_ID),
    author: String(x.AUTHOR ?? 'Unknown'),
    authorInferred: x.AUTHOR_INFERRED === true || x.AUTHOR_INFERRED === 'true',
    org: S(x.ORG),
    role: S(x.ROLE),
    onBehalf: S(x.ON_BEHALF),
    section: S(x.SECTION),
    subject: S(x.SUBJECT),
    type: S(x.COMMENT_TYPE),
    body: S(x.BODY),
    attachmentName: S(x.ATTACHMENT_NAME),
    attachmentFileId: S(x.ATTACHMENT_FILE_ID),
    response: S(x.RESPONSE),
    responseBy: S(x.RESPONSE_BY),
    responseDate: S(x.RESPONSE_DATE),
    submittedAt: S(x.SUBMITTED_AT),
    editedAt: S(x.EDITED_AT),
    mine: x.SOURCE === 'APP' && x.CREATED_BY === me,
    source: String(x.SOURCE),
  }));
  const s = st[0] ?? {};
  return {
    today: t,
    me,
    study: { id: String(s.STUDY_ID ?? d.STUDY_ID), name: String(s.NAME ?? ''), admin: S(s.ADMIN) },
    deliverable: delivRow(d),
    files,
    comments,
  };
}

/* ---------------------------------------------------------------- writes: studies */

export type StudyInput = StudyForm;

const arr = (a: (string | number)[]) => JSON.stringify(a);

export async function createStudy(x: StudyInput, kinds: string[], by: string): Promise<string> {
  const yr = (await today()).slice(0, 4);
  const [m] = await rows<{ N: string }>(
    `SELECT COALESCE(MAX(TRY_TO_NUMBER(SPLIT_PART(STUDY_ID, '-', 3))), 0) AS N FROM ${E.study} WHERE STUDY_ID LIKE ?`,
    [`EE-${yr}-%`],
  );
  const id = `EE-${yr}-${String(n(m?.N) + 1).padStart(3, '0')}`;
  await rows(
    `INSERT INTO ${E.study} (STUDY_ID, NAME, ADMIN, ADMINS, LEAD, FIRM, CONTRACT, SEGMENTS, SECTORS, TECH_TAGS, RESEARCH_TYPES,
       PROGRAM_YEARS, MEASURE_IDS, BUDGET, START_DATE, END_DATE, STATUS, DETAILS, SOURCE, CREATED_AT, CREATED_BY, UPDATED_AT, UPDATED_BY)
     SELECT ?, ?, ?, ARRAY_CONSTRUCT(?), ?, ?, ?, PARSE_JSON(?), PARSE_JSON(?), ARRAY_CONSTRUCT(), ARRAY_CONSTRUCT(),
            PARSE_JSON(?), PARSE_JSON(?), TRY_TO_NUMBER(?), TRY_TO_DATE(?), TRY_TO_DATE(?), ?, ?, 'APP',
            CURRENT_TIMESTAMP(), ?, CURRENT_TIMESTAMP(), ?`,
    [
      id, x.name, x.admin, x.admin, x.lead ?? '', x.firm ?? '', x.contract ?? '', arr(x.segments), arr(x.sectors), arr(x.pys), arr(x.measures),
      x.budget === null ? '' : String(x.budget), x.start ?? '', x.end ?? '', x.status ?? 'Planning', x.details ?? '', by, by,
    ],
  );
  for (const k of kinds) await addDeliverable(id, k, null, by, false);
  await logEvent({ by, entity: 'STUDY', id, study: id, action: 'CREATE', detail: { ...x, deliverables: kinds } });
  return id;
}

export async function updateStudy(id: string, x: StudyInput, by: string): Promise<boolean> {
  const r = await rows<{ 'number of rows updated': string }>(
    `UPDATE ${E.study} SET NAME = ?, ADMIN = ?, LEAD = NULLIF(?, ''), FIRM = NULLIF(?, ''), CONTRACT = NULLIF(?, ''),
            BUDGET = TRY_TO_NUMBER(?), START_DATE = TRY_TO_DATE(?), END_DATE = TRY_TO_DATE(?), STATUS = NULLIF(?, ''),
            SEGMENTS = PARSE_JSON(?), SECTORS = PARSE_JSON(?), PROGRAM_YEARS = PARSE_JSON(?), MEASURE_IDS = PARSE_JSON(?),
            DETAILS = NULLIF(?, ''), UPDATED_AT = CURRENT_TIMESTAMP(), UPDATED_BY = ?
      WHERE STUDY_ID = ?`,
    [
      x.name, x.admin, x.lead ?? '', x.firm ?? '', x.contract ?? '', x.budget === null ? '' : String(x.budget), x.start ?? '', x.end ?? '',
      x.status ?? '', arr(x.segments), arr(x.sectors), arr(x.pys), arr(x.measures), x.details ?? '', by, id,
    ],
  );
  const ok = n(Object.values(r[0] ?? {})[0]) > 0;
  if (ok) await logEvent({ by, entity: 'STUDY', id, study: id, action: 'UPDATE', detail: x });
  return ok;
}

/* ---------------------------------------------------------------- writes: deliverables */

export async function addDeliverable(study: string, kind: string, due: string | null, by: string, log = true): Promise<string> {
  const id = newId('D');
  await rows(
    `INSERT INTO ${E.deliv} (DELIVERABLE_ID, STUDY_ID, KIND, TITLE, STATUS, DUE_DATE, SOURCE, CREATED_AT, CREATED_BY, UPDATED_AT, UPDATED_BY)
     SELECT ?, ?, ?, ?, 'Pending', TRY_TO_DATE(?), 'APP', CURRENT_TIMESTAMP(), ?, CURRENT_TIMESTAMP(), ?`,
    [id, study, kind, kind, due ?? '', by, by],
  );
  if (log) await logEvent({ by, entity: 'DELIVERABLE', id, study, action: 'CREATE', detail: { kind, due } });
  return id;
}

/** `repost`: a newly posted file restarts the dates (and, for a draft, the comment window). */
export type DeliverableChange = DeliverableForm & { repost?: boolean };

export async function updateDeliverable(id: string, c: DeliverableChange, by: string): Promise<boolean> {
  const sets: string[] = [];
  const binds: (string | number)[] = [];
  if (c.title !== undefined) sets.push('TITLE = ?'), binds.push(c.title);
  if (c.due !== undefined) sets.push('DUE_DATE = TRY_TO_DATE(?)'), binds.push(c.due ?? '');
  // Closing ends the window today; a draft is marked closed, a final stays final.
  if (c.closeComments)
    sets.push(`STATUS = IFF(STATUS = 'Draft', 'Draft Comment Closed', STATUS)`, 'COMMENT_CLOSE = IFF(COMMENT_CLOSE IS NULL, NULL, LEAST(COMMENT_CLOSE, DATEADD(DAY, -1, CURRENT_DATE())))');
  if (c.commentClose !== undefined) sets.push(`COMMENT_CLOSE = TRY_TO_DATE(?)`, `CLOSE_SOURCE = 'APP'`), binds.push(c.commentClose ?? '');
  if (c.status !== undefined) {
    sets.push('STATUS = ?');
    binds.push(c.status);
    // Marking a draft or final also dates it, and a draft opens its comment window.
    if (c.status === 'Draft' && c.repost)
      sets.push(
        'DRAFT_AT = CURRENT_DATE()',
        'POSTED_AT = CURRENT_DATE()',
        'COMMENT_CLOSE = DATEADD(DAY, 14, CURRENT_DATE())',
        `CLOSE_SOURCE = 'DEFAULT'`,
        'CLOSE_TEXT = NULL',
      );
    else if (c.status === 'Draft')
      sets.push(
        'DRAFT_AT = COALESCE(DRAFT_AT, CURRENT_DATE())',
        'POSTED_AT = COALESCE(POSTED_AT, CURRENT_DATE())',
        `COMMENT_CLOSE = COALESCE(COMMENT_CLOSE, DATEADD(DAY, 14, CURRENT_DATE()))`,
        `CLOSE_SOURCE = COALESCE(CLOSE_SOURCE, 'DEFAULT')`,
      );
    if (c.status === 'Final' && c.repost) sets.push('FINAL_AT = CURRENT_DATE()', 'POSTED_AT = CURRENT_DATE()');
    else if (c.status === 'Final') sets.push('FINAL_AT = COALESCE(FINAL_AT, CURRENT_DATE())', 'POSTED_AT = COALESCE(POSTED_AT, CURRENT_DATE())');
  }
  if (!sets.length) return false;
  const [d] = await rows(`SELECT STUDY_ID FROM ${E.deliv} WHERE DELIVERABLE_ID = ?`, [id]);
  if (!d) return false;
  await rows(`UPDATE ${E.deliv} SET ${sets.join(', ')}, UPDATED_AT = CURRENT_TIMESTAMP(), UPDATED_BY = ? WHERE DELIVERABLE_ID = ?`, [...binds, by, id]);
  await logEvent({ by, entity: 'DELIVERABLE', id, study: String(d.STUDY_ID), action: 'UPDATE', detail: c });
  return true;
}

/**
 * Store a file posted on a deliverable at @CEDARS_PROTO_EVAL_FILES/app/<study>/<deliverable>/
 * and record it. kind 'draft' opens a 14-day comment window; 'final' marks the
 * deliverable final; 'attachment' only adds the file.
 */
export async function postFile(o: {
  deliverable: string;
  name: string;
  bytes: Uint8Array;
  kind: 'draft' | 'final' | 'attachment';
  commentId?: string;
  by: string;
}): Promise<{ fileId: string }> {
  const [d] = await rows(`SELECT STUDY_ID FROM ${E.deliv} WHERE DELIVERABLE_ID = ?`, [o.deliverable]);
  if (!d) throw new Error('No such deliverable');
  const study = String(d.STUDY_ID);
  const fileId = newId('F');
  const safe = safeFileName(o.name);
  const folder = `app/${study}/${o.deliverable}/${fileId}`;
  const dir = await mkdtemp(join(tmpdir(), 'evalf-'));
  try {
    const local = join(dir, safe);
    await writeFile(local, o.bytes);
    // PUT returns its transfer report in a shape only the native format converts.
    await snowflake.query(`PUT 'file://${local.replace(/'/g, "\\'")}' '${E.stage}/${folder}/' AUTO_COMPRESS = FALSE OVERWRITE = TRUE`, { format: 'native' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  const role = o.commentId ? 'Comment attachment' : o.kind === 'draft' ? 'Draft' : o.kind === 'final' ? 'Final' : 'Attachment';
  await rows(
    `INSERT INTO ${E.file} (FILE_ID, STUDY_ID, DELIVERABLE_ID, COMMENT_ID, ROLE, FILE_NAME, STAGE_PATH, SIZE_BYTES, AVAILABLE, SOURCE, UPLOADED_AT, UPLOADED_BY)
     SELECT ?, ?, ?, NULLIF(?, ''), ?, ?, ?, ?, TRUE, 'APP', CURRENT_TIMESTAMP(), ?`,
    [fileId, study, o.deliverable, o.commentId ?? '', role, o.name.slice(0, 200), `${folder}/${safe}`, o.bytes.byteLength, o.by],
  );
  await snowflake.query(`ALTER STAGE ${E.stage.slice(1)} REFRESH SUBPATH = '${folder}'`, { format: 'native' }).catch(() => undefined);
  if (o.kind === 'draft') await updateDeliverable(o.deliverable, { status: 'Draft', repost: true }, o.by);
  if (o.kind === 'final') await updateDeliverable(o.deliverable, { status: 'Final', repost: true }, o.by);
  await logEvent({ by: o.by, entity: 'FILE', id: fileId, study, action: 'UPLOAD', detail: { deliverable: o.deliverable, name: o.name, kind: o.kind, bytes: o.bytes.byteLength } });
  return { fileId };
}

/** A presigned download URL for a file (1 hour), or null. */
export async function fileUrl(id: string): Promise<{ url: string; name: string } | null> {
  const [f] = await rows(`SELECT STAGE_PATH, FILE_NAME FROM ${E.file} WHERE FILE_ID = ? AND AVAILABLE AND REMOVED_AT IS NULL`, [id]);
  const path = String(f?.STAGE_PATH ?? '');
  // GET_PRESIGNED_URL takes no bind for the path, so only stage-safe paths are inlined.
  if (!/^[A-Za-z0-9._\-/]+$/.test(path) || path.includes('..')) return null;
  const [u] = await rows<{ U: string }>(`SELECT GET_PRESIGNED_URL(${E.stage}, '${path}', 3600) AS U`);
  return u?.U ? { url: String(u.U), name: String(f.FILE_NAME) } : null;
}

/* ---------------------------------------------------------------- writes: comments */

export type CommentInput = CommentForm;

export async function addComment(deliverable: string, c: CommentInput, by: string): Promise<string> {
  const [d] = await rows(`SELECT STUDY_ID FROM ${E.deliv} WHERE DELIVERABLE_ID = ?`, [deliverable]);
  if (!d) throw new Error('No such deliverable');
  const id = newId('C');
  await rows(
    `INSERT INTO ${E.comment} (COMMENT_ID, STUDY_ID, DELIVERABLE_ID, AUTHOR, AUTHOR_INFERRED, ORG, ROLE, ON_BEHALF, SECTION, COMMENT_TYPE, BODY,
       SUBMITTED_AT, CREATED_BY, SOURCE)
     SELECT ?, ?, ?, ?, FALSE, NULLIF(?, ''), ?, NULLIF(?, ''), NULLIF(?, ''), 'Comment', ?, CURRENT_TIMESTAMP(), ?, 'APP'`,
    [id, String(d.STUDY_ID), deliverable, c.author, c.org ?? '', c.role, c.onBehalf ?? '', c.section ?? '', c.body, by],
  );
  await logEvent({ by, entity: 'COMMENT', id, study: String(d.STUDY_ID), action: 'CREATE', detail: { deliverable, ...c } });
  return id;
}

/** Edit or delete one's own comment (comments from PDA are read-only). */
export async function changeComment(id: string, by: string, change: { body: string } | { remove: true }): Promise<boolean> {
  const [c] = await rows(`SELECT STUDY_ID, BODY FROM ${E.comment} WHERE COMMENT_ID = ? AND SOURCE = 'APP' AND CREATED_BY = ? AND DELETED_AT IS NULL`, [id, by]);
  if (!c) return false;
  if ('remove' in change) await rows(`UPDATE ${E.comment} SET DELETED_AT = CURRENT_TIMESTAMP() WHERE COMMENT_ID = ?`, [id]);
  else await rows(`UPDATE ${E.comment} SET BODY = ?, EDITED_AT = CURRENT_TIMESTAMP() WHERE COMMENT_ID = ?`, [change.body, id]);
  await logEvent({ by, entity: 'COMMENT', id, study: String(c.STUDY_ID), action: 'remove' in change ? 'DELETE' : 'UPDATE', detail: { from: c.BODY, ...change } });
  return true;
}

/* ---------------------------------------------------------------- writes: results */

/** Publish a new result set holding `rows`. Returns its ID (v1, v2, ...). */
export async function publishResults(o: { rows: ResultRow[]; added: number; note: string; file: string | null; by: string }): Promise<string> {
  const [m] = await rows<{ N: string }>(`SELECT COALESCE(MAX(SEQ), 0) AS N FROM ${E.set}`);
  const seq = n(m?.N) + 1;
  const id = `v${seq}`;
  const data = JSON.stringify(
    o.rows.map((r, i) => ({ ...r, resultId: `ER-${String(seq).padStart(2, '0')}-${String(i + 1).padStart(4, '0')}` })),
  );
  await rows(
    `INSERT INTO ${E.result} (SET_ID, RESULT_ID, STUDY_ID, PROGRAM_YEAR, PA, SECTOR, MEASURE_ID, GRR_KWH, GRR_THERM, NTG_KWH, NTG_THERM, PUBLISHED, NOTE)
     SELECT ?, v.value:resultId::VARCHAR, v.value:studyId::VARCHAR, v.value:programYear::NUMBER, v.value:pa::VARCHAR, v.value:sector::VARCHAR,
            v.value:measureId::VARCHAR, v.value:grrKwh::FLOAT, v.value:grrTherm::FLOAT, v.value:ntgKwh::FLOAT, v.value:ntgTherm::FLOAT,
            COALESCE(TRY_TO_DATE(v.value:published::VARCHAR), CURRENT_DATE()), v.value:note::VARCHAR
       FROM TABLE(FLATTEN(PARSE_JSON(?))) v`,
    [id, data],
  );
  await rows(
    `INSERT INTO ${E.set} (SET_ID, SEQ, PUBLISHED_AT, PUBLISHED_BY, NOTE, SOURCE_FILE, N_ROWS, N_NEW)
     SELECT ?, ?, CURRENT_TIMESTAMP(), ?, ?, NULLIF(?, ''), ?, ?`,
    [id, seq, o.by, o.note, o.file ?? '', o.rows.length, o.added],
  );
  await logEvent({ by: o.by, entity: 'RESULT_SET', id, study: null, action: 'PUBLISH', detail: { rows: o.rows.length, added: o.added, file: o.file, note: o.note } });
  return id;
}

/** Rows of a result set, for restoring an earlier one. */
export async function setRows(id: string): Promise<(ResultRow & { published: string | null })[]> {
  return (await rows(`SELECT ${RESULT_COLS} FROM ${E.result} WHERE SET_ID = ? ORDER BY RESULT_ID`, [id])).map(resultRow);
}

/** Rebuild the claim groups results apply to when the claims were rebuilt since. */
export async function ensureBase(): Promise<string | null> {
  const [r] = await rows<{ STALE: string | boolean; AT: string }>(
    `SELECT COALESCE((SELECT MAX(BUILT_AT) FROM ${DB}.CEDARS_PROTO_CUBE) > (SELECT MAX(BUILT_AT) FROM ${E.base}), TRUE) AS STALE,
            ${TS(`(SELECT MAX(BUILT_AT) FROM ${E.base})`)} AS AT`,
  );
  if (r?.STALE === true || r?.STALE === 'true') {
    await rows(`CALL ${DB}.CEDARS_PROTO_EVAL_BUILD_BASE()`);
    const [x] = await rows<{ AT: string }>(`SELECT ${TS(`MAX(BUILT_AT)`)} AS AT FROM ${E.base}`);
    return S(x?.AT);
  }
  return S(r?.AT);
}

