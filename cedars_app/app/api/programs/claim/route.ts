/**
 * One claim record: every field as filed, its status and history; amend,
 * withdraw or restore it. Writes go through the 05 procedures, which log the
 * change in CEDARS_PROTO_CLAIM_EVENT and rebuild the claims cube.
 *
 * GET    /api/programs/claim?id=<claim id>
 * PATCH  /api/programs/claim?id=<claim id>   { changes: {FIELD: value}, reason }
 * DELETE /api/programs/claim?id=<claim id>   { reason }            withdraw
 * POST   /api/programs/claim?id=<claim id>   { action: 'restore', reason }
 */

import { actor } from '@/lib/bp-server';
import { callProc, DB, errorResponse, rows, T } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

const TS = `'YYYY-MM-DD"T"HH24:MI:SSTZH:TZM'`;
const ID_RE = /^[\w\-.:/# ]{1,120}$/;
/** Fields the amend form may change, and how each value is checked. */
const EDITABLE: Record<string, 'quarter' | 'num' | 'text'> = {
  CLAIM_YEAR_QUARTER: 'quarter',
  NUMBER_OF_UNITS: 'num',
  CLIMATE_ZONE: 'text',
  BUILDING_TYPE: 'text',
  END_USER_REBATE: 'num',
  INCENTIVE_TO_OTHERS: 'num',
};

const bad = (error: string, status = 400) => Response.json({ error }, { status });

function readId(req: Request): string | null {
  const id = new URL(req.url).searchParams.get('id') ?? '';
  return ID_RE.test(id) ? id : null;
}

async function body(req: Request): Promise<Record<string, unknown>> {
  try {
    return (await req.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

const reasonOf = (b: Record<string, unknown>, fallback: string) =>
  String(b.reason ?? '').trim().slice(0, 500) || fallback;

export async function GET(req: Request) {
  const id = readId(req);
  if (!id) return bad('Unknown claim.');
  try {
    const [loaded, held, wd, events] = await Promise.all([
      rows(`SELECT * FROM ${T.rawClaim} WHERE CLAIM_ID = ?`, [id]),
      rows(`SELECT * FROM ${T.holdClaim} WHERE CLAIM_ID = ?`, [id]),
      rows(`SELECT * FROM ${T.withdrawn} WHERE CLAIM_ID = ?`, [id]),
      rows(
        `SELECT TO_VARCHAR(AT, ${TS}) AS AT, ACTION, FIELD, FROM_VALUE, TO_VALUE, REASON, ACTOR
           FROM ${T.claimEvent} WHERE CLAIM_ID = ? ORDER BY AT DESC, FIELD`,
        [id],
      ),
    ]);
    const rec = loaded[0] ?? held[0] ?? wd[0];
    if (!rec) return bad('No such claim.', 404);
    return Response.json({
      id,
      status: loaded[0] ? 'LOADED' : held[0] ? 'HELD' : 'WITHDRAWN',
      fields: rec,
      events: events.map((e) => ({
        at: String(e.AT),
        action: String(e.ACTION),
        field: (e.FIELD as string) ?? null,
        from: (e.FROM_VALUE as string) ?? null,
        to: (e.TO_VALUE as string) ?? null,
        reason: (e.REASON as string) ?? null,
        actor: (e.ACTOR as string) ?? null,
      })),
    });
  } catch (e) {
    return errorResponse('claim route GET', e);
  }
}

type Proc = 'CEDARS_PROTO_AMEND_CLAIM' | 'CEDARS_PROTO_WITHDRAW_CLAIM' | 'CEDARS_PROTO_RESTORE_CLAIM';

/** Call a 05 procedure; it returns {ok, error?, build?}. */
const call = (proc: Proc, args: (string | number)[], params: string) =>
  callProc<{ ok: boolean; error?: string; build?: unknown }>(`CALL ${DB}.${proc}(${params})`, args);

export async function PATCH(req: Request) {
  const id = readId(req);
  if (!id) return bad('Unknown claim.');
  const b = await body(req);
  const changes: Record<string, string | number> = {};
  for (const [k, v] of Object.entries((b.changes as Record<string, unknown>) ?? {})) {
    const kind = EDITABLE[k];
    if (!kind || v === null || v === undefined || v === '') continue;
    const s = String(v).trim();
    if (kind === 'quarter' && !/^\d{4}Q[1-4]$/.test(s)) return bad('Quarter must look like 2026Q3.');
    if (kind === 'num' && !Number.isFinite(Number(s))) return bad(`${k} must be a number.`);
    if (kind === 'text' && s.length > 60) return bad(`${k} is too long.`);
    changes[k] = kind === 'num' ? Number(s) : s;
  }
  if (!Object.keys(changes).length) return bad('Nothing to change.');
  try {
    const who = await actor();
    const r = await call('CEDARS_PROTO_AMEND_CLAIM', [id, JSON.stringify(changes), reasonOf(b, 'Claim amended'), who], '?, PARSE_JSON(?), ?, ?');
    if (!r.ok) return bad(r.error ?? 'Amend failed.');
    return Response.json(r);
  } catch (e) {
    return errorResponse('claim route PATCH', e);
  }
}

export async function DELETE(req: Request) {
  const id = readId(req);
  if (!id) return bad('Unknown claim.');
  const b = await body(req);
  try {
    const r = await call('CEDARS_PROTO_WITHDRAW_CLAIM', [id, reasonOf(b, 'Claim withdrawn'), await actor()], '?, ?, ?');
    if (!r.ok) return bad(r.error ?? 'Withdraw failed.');
    return Response.json(r);
  } catch (e) {
    return errorResponse('claim route DELETE', e);
  }
}

export async function POST(req: Request) {
  const id = readId(req);
  if (!id) return bad('Unknown claim.');
  const b = await body(req);
  if (b.action !== 'restore') return bad('Unknown action.');
  try {
    const r = await call('CEDARS_PROTO_RESTORE_CLAIM', [id, reasonOf(b, 'Claim restored'), await actor()], '?, ?, ?');
    if (!r.ok) return bad(r.error ?? 'Restore failed.');
    return Response.json(r);
  } catch (e) {
    return errorResponse('claim route POST', e);
  }
}
