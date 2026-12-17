/** Validation of what the Evaluation page sends to the write routes. Pure; no server imports. */

import { SECTORS, SEGMENTS } from '@/lib/cedars-meta';
import { ADMIN_LABEL, COMMENT_ROLES, DELIVERABLE_STATUSES, KINDS, STUDY_STATUSES } from '@/lib/eval';

type Out<T> = { ok: true; value: T } | { ok: false; error: string };

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const date = (v: unknown) => (typeof v === 'string' && ISO.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);
const strings = (v: unknown, allowed?: readonly string[], max = 40) =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string').map((x) => x.trim().slice(0, 80)))].filter((x) => x && (!allowed || allowed.includes(x))).slice(0, max) : [];

export type StudyForm = {
  name: string;
  admin: string;
  lead: string | null;
  firm: string | null;
  contract: string | null;
  budget: number | null;
  start: string | null;
  end: string | null;
  status: string | null;
  segments: string[];
  sectors: string[];
  pys: number[];
  measures: string[];
  details: string | null;
};

/** A study from the New project / Edit form. `extraSectors` keeps PDA sector tags on edit. */
export function readStudy(b: Record<string, unknown>, extraSectors: string[] = []): Out<StudyForm> {
  const name = str(b.name, 200);
  if (!name) return { ok: false, error: 'Add a name.' };
  const admin = str(b.admin, 20);
  if (!(admin in ADMIN_LABEL)) return { ok: false, error: 'Pick an administrator.' };
  const budget = b.budget === '' || b.budget === null || b.budget === undefined ? null : Number(b.budget);
  if (budget !== null && (!Number.isFinite(budget) || budget < 0 || budget > 1e10)) return { ok: false, error: 'Budget must be a positive amount.' };
  const start = date(b.start);
  const end = date(b.end);
  if (start && end && end < start) return { ok: false, error: 'The end date is before the start date.' };
  const status = b.status === undefined || b.status === null || b.status === '' || b.status === 'Inferred' ? null : str(b.status, 20);
  if (status !== null && !(STUDY_STATUSES as readonly string[]).includes(status)) return { ok: false, error: 'Pick a status.' };
  const pys = Array.isArray(b.pys) ? [...new Set(b.pys.map(Number).filter((y) => Number.isInteger(y) && y >= 2006 && y <= 2040))].sort() : [];
  return {
    ok: true,
    value: {
      name,
      admin,
      lead: str(b.lead, 120) || null,
      firm: str(b.firm, 200) || null,
      contract: str(b.contract, 200) || null,
      budget,
      start,
      end,
      status,
      segments: strings(b.segments, SEGMENTS),
      sectors: strings(b.sectors, [...SECTORS, ...extraSectors]),
      pys,
      measures: strings(b.measures).filter((m) => /^[\w.\-]{1,40}$/.test(m)),
      details: str(b.details, 4000) || null,
    },
  };
}

export function readKinds(v: unknown): string[] {
  return strings(v, KINDS as readonly string[], 20);
}

export type CommentForm = { author: string; org: string | null; role: string; onBehalf: string | null; section: string | null; body: string };

export function readComment(b: Record<string, unknown>): Out<CommentForm> {
  const author = str(b.author, 120);
  const body = str(b.body, 8000);
  if (!author) return { ok: false, error: 'Add your name.' };
  if (!body) return { ok: false, error: 'Write a comment.' };
  const role = (COMMENT_ROLES as readonly string[]).includes(String(b.role)) ? String(b.role) : 'Public';
  const onBehalf = str(b.onBehalf, 20);
  return {
    ok: true,
    value: { author, org: str(b.org, 160) || null, role, onBehalf: onBehalf && onBehalf in ADMIN_LABEL ? onBehalf : null, section: str(b.section, 120) || null, body },
  };
}

export type DeliverableForm = { status?: string; due?: string | null; closeComments?: boolean; commentClose?: string | null; title?: string };

export function readDeliverableChange(b: Record<string, unknown>): Out<DeliverableForm> {
  const out: DeliverableForm = {};
  if (b.status !== undefined) {
    if (!(DELIVERABLE_STATUSES as readonly string[]).includes(String(b.status))) return { ok: false, error: 'Unknown status.' };
    out.status = String(b.status);
  }
  if (b.due !== undefined) out.due = b.due === null || b.due === '' ? null : date(b.due) ?? undefined;
  if (b.due !== undefined && b.due !== null && b.due !== '' && out.due === undefined) return { ok: false, error: 'Due date must be YYYY-MM-DD.' };
  if (b.commentClose !== undefined) {
    const d = b.commentClose === null || b.commentClose === '' ? null : date(b.commentClose);
    if (b.commentClose && !d) return { ok: false, error: 'Comment close date must be YYYY-MM-DD.' };
    out.commentClose = d;
  }
  if (b.closeComments === true) out.closeComments = true;
  if (typeof b.title === 'string' && b.title.trim()) out.title = str(b.title, 300);
  if (!Object.keys(out).length) return { ok: false, error: 'Nothing to change.' };
  return { ok: true, value: out };
}
