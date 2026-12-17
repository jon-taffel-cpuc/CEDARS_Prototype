/**
 * One PA's business plan for the 2028-2035 cycle.
 *
 * GET  /api/bp/plan?pa=PGE
 *   versions (application + branches, current rows), history, a starting
 *   draft when nothing is saved yet, uploaded applications with the latest
 *   one's filed values, and reference budgets.
 *
 * POST /api/bp/plan   { pa, action, key, doc?, name?, note? }
 *   SAVE     save a version's document (the application only while Draft)
 *   BRANCH   copy the posted document into a new branch
 *   PROMOTE  make a branch the application (application must be Draft)
 *   FILE     file the application (Draft -> Filed)
 *   DECIDE   record the CPUC decision (Filed -> Approved)
 *   REOPEN   return the application to Draft (prototype workflow only)
 *   RUN      save a CET run: a snapshot of the version with its results
 *   DELETE   remove a branch
 * Every action appends a row to CEDARS_PROTO_BP_VERSION; nothing is updated in place.
 */

import { BP_CYCLE, sanitizeDoc, summarize, type PlanDoc } from '@/lib/bp-calc';
import { PA_IDS } from '@/lib/cedars-meta';
import { errorResponse, rows, T } from '@/lib/cedars';
import { actor, loadFiled, loadHistory, loadReference, loadUploads, loadVersions, seedDoc, type Status, type Version } from '@/lib/bp-server';

export const dynamic = 'force-dynamic';

const ACTIONS = ['SAVE', 'BRANCH', 'PROMOTE', 'FILE', 'DECIDE', 'REOPEN', 'RUN', 'DELETE'] as const;
type Action = (typeof ACTIONS)[number];

const bad = (error: string, status = 400) => Response.json({ error }, { status });

async function plan(pa: string) {
  const [versions, history, uploads, reference] = await Promise.all([
    loadVersions(pa),
    loadHistory(pa),
    loadUploads(pa),
    loadReference(pa),
  ]);
  const main = versions.find((v) => v.key === 'main');
  const seed = main ? null : await seedDoc(pa);
  const filed = uploads[0] ? await loadFiled(uploads[0].id) : [];
  return {
    pa,
    cycle: BP_CYCLE,
    status: (main?.status ?? 'Draft') as Status,
    versions,
    history,
    seed: seed?.doc ?? null,
    seedSource: seed?.source ?? null,
    uploads,
    filed,
    reference: {
      authorized: reference.authorized[pa] ?? {},
      priorApp: reference.priorApp[pa] ?? {},
      priorFile: reference.priorFile[pa] ?? null,
    },
  };
}

export async function GET(req: Request) {
  const pa = new URL(req.url).searchParams.get('pa') ?? '';
  if (!PA_IDS.includes(pa)) return bad('Pick a program administrator.');
  try {
    return Response.json(await plan(pa));
  } catch (e) {
    return errorResponse('bp plan GET', e);
  }
}

async function append(r: {
  pa: string;
  key: string;
  name: string;
  action: Action | 'CREATE';
  status: Status;
  filedAt: string | null;
  decidedAt: string | null;
  note: string | null;
  doc: PlanDoc;
  by: string;
}) {
  await rows(
    `INSERT INTO ${T.bpVersion} (PA, CYCLE, VERSION_KEY, VERSION_NAME, ACTION, STATUS, FILED_AT, DECIDED_AT, NOTE, DOC, SUMMARY, SAVED_BY, SAVED_AT)
     SELECT ?, ?, ?, ?, ?, ?, TRY_TO_DATE(?), TRY_TO_DATE(?), ?, PARSE_JSON(?), PARSE_JSON(?), ?, CURRENT_TIMESTAMP()`,
    [
      r.pa,
      BP_CYCLE,
      r.key,
      r.name,
      r.action,
      r.status,
      r.filedAt ?? '',
      r.decidedAt ?? '',
      r.note ?? '',
      JSON.stringify(r.doc),
      JSON.stringify(summarize(r.doc)),
      r.by,
    ],
  );
}

const today = () => new Date().toISOString().slice(0, 10);

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return bad('Expected a JSON body.');
  }
  const pa = String(body.pa ?? '');
  const action = String(body.action ?? '') as Action;
  const key = String(body.key ?? 'main').slice(0, 20);
  const note = body.note ? String(body.note).slice(0, 500) : null;
  if (!PA_IDS.includes(pa)) return bad('Unknown program administrator.');
  if (!ACTIONS.includes(action)) return bad('Unknown action.');
  if (!/^(main|b\d{1,4})$/.test(key)) return bad('Unknown version.');

  try {
    const by = await actor();
    const versions = await loadVersions(pa);
    const main: Version | undefined = versions.find((v) => v.key === 'main');
    const status: Status = main?.status ?? 'Draft';
    const cur = versions.find((v) => v.key === key);
    let doc: PlanDoc | null = null;
    if (body.doc !== undefined) {
      try {
        doc = sanitizeDoc(body.doc, pa);
      } catch (e) {
        return bad((e as Error).message);
      }
    }
    const base = { pa, by, note, status, filedAt: main?.filedAt ?? null, decidedAt: main?.decidedAt ?? null };

    switch (action) {
      case 'SAVE':
      case 'RUN': {
        if (!doc) return bad('Nothing to save.');
        if (key === 'main' && status !== 'Draft' && action === 'SAVE')
          return bad('The application is filed and locked. Make a branch to keep exploring.', 409);
        if (key !== 'main' && !cur) return bad('That branch no longer exists.', 404);
        const name = key === 'main' ? 'Application' : cur!.name;
        await append({ ...base, key, name, action: !main && key === 'main' && action === 'SAVE' ? 'CREATE' : action, doc });
        break;
      }
      case 'BRANCH': {
        if (!doc) return bad('Nothing to branch from.');
        const nums = versions.map((v) => /^b(\d+)$/.exec(v.key)?.[1]).filter(Boolean).map(Number);
        const hist = await rows<{ N: string }>(
          `SELECT COUNT(DISTINCT VERSION_KEY) AS N FROM ${T.bpVersion} WHERE PA = ? AND CYCLE = ? AND VERSION_KEY <> 'main'`,
          [pa, BP_CYCLE],
        );
        const k = Math.max(Number(hist[0]?.N ?? 0), ...nums, 0) + 1;
        const name = body.name ? String(body.name).slice(0, 80) : `Branch ${k}`;
        if (!main) await append({ ...base, key: 'main', name: 'Application', action: 'CREATE', doc });
        await append({ ...base, key: `b${k}`, name, action: 'BRANCH', note: note ?? `From ${cur?.name ?? 'Application'}`, doc });
        return Response.json({ ...(await plan(pa)), selected: `b${k}` });
      }
      case 'PROMOTE': {
        if (!cur || key === 'main') return bad('Pick a branch to use as the application.');
        if (status !== 'Draft') return bad('The application is filed; it can change again after it returns to draft.', 409);
        await append({ ...base, key: 'main', name: 'Application', action: 'PROMOTE', note: note ?? `From ${cur.name}`, doc: doc ?? cur.doc });
        return Response.json({ ...(await plan(pa)), selected: 'main' });
      }
      case 'FILE': {
        if (status !== 'Draft') return bad('The application is already filed.', 409);
        const d = doc ?? main?.doc;
        if (!d) return bad('Nothing to file.');
        await append({ ...base, key: 'main', name: 'Application', action: 'FILE', status: 'Filed', filedAt: today(), decidedAt: null, doc: d });
        break;
      }
      case 'DECIDE': {
        if (status !== 'Filed' || !main) return bad('Only a filed application can be decided.', 409);
        await append({ ...base, key: 'main', name: 'Application', action: 'DECIDE', status: 'Approved', decidedAt: today(), doc: main.doc });
        break;
      }
      case 'REOPEN': {
        if (!main || status === 'Draft') return bad('The application is already a draft.', 409);
        await append({ ...base, key: 'main', name: 'Application', action: 'REOPEN', status: 'Draft', filedAt: null, decidedAt: null, doc: main.doc });
        break;
      }
      case 'DELETE': {
        if (!cur || key === 'main') return bad('Only a branch can be removed.');
        await append({ ...base, key, name: cur.name, action: 'DELETE', doc: cur.doc });
        return Response.json({ ...(await plan(pa)), selected: 'main' });
      }
    }
    return Response.json({ ...(await plan(pa)), selected: key });
  } catch (e) {
    return errorResponse(`bp plan POST ${action}`, e);
  }
}
