/**
 * Claim batches: load a held batch, roll a loaded one back, or discard an
 * uploaded batch that was never loaded. Load and rollback use the 03
 * procedures, which rebuild the claims cube.
 *
 * POST /api/programs/batch?id=<batch id>&action=load|rollback|discard
 */

import { actor } from '@/lib/bp-server';
import { callProc, DB, errorResponse, rows, T } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

const bad = (error: string, status = 400) => Response.json({ error }, { status });

export async function POST(req: Request) {
  const p = new URL(req.url).searchParams;
  const id = p.get('id') ?? '';
  const action = p.get('action');
  if (!/^[\w-]{1,40}$/.test(id)) return bad('Unknown batch.');
  try {
    const b = await rows(`SELECT STATUS FROM ${T.batch} WHERE BATCH_ID = ?`, [id]);
    const status = b[0]?.STATUS;
    if (!status) return bad('No such batch.', 404);
    if (action === 'load' || action === 'rollback') {
      if (action === 'load' && status !== 'HELD') return bad('Only a waiting batch can be loaded.');
      if (action === 'rollback' && status !== 'LOADED') return bad('Only a loaded batch can be rolled back.');
      const proc = action === 'load' ? 'CEDARS_PROTO_LOAD_BATCH' : 'CEDARS_PROTO_ROLLBACK_BATCH';
      const out = await callProc(`CALL ${DB}.${proc}(?)`, [id]);
      if (!out.ok) return bad(out.error ?? 'The batch did not change.');
      return Response.json(out);
    }
    if (action === 'discard') {
      if (!id.startsWith('U') || status !== 'HELD') return bad('Only an uploaded batch that is still waiting can be discarded.');
      const who = await actor();
      const n = await rows(`SELECT COUNT(*) AS N FROM ${T.holdClaim} WHERE BATCH_ID = ?`, [id]);
      await rows(`DELETE FROM ${T.holdClaim} WHERE BATCH_ID = ?`, [id]);
      await rows(`DELETE FROM ${T.batch} WHERE BATCH_ID = ?`, [id]);
      await rows(
        `INSERT INTO ${T.batchEvent} (AT, BATCH_ID, ACTION, N_ROWS, ACTOR, DETAIL)
         SELECT CURRENT_TIMESTAMP(), ?, 'DISCARD', ?, ?, NULL`,
        [id, Number(n[0]?.N ?? 0), who],
      );
      return Response.json({ ok: true, batch: id });
    }
    return bad('Unknown action.');
  } catch (e) {
    return errorResponse('programs batch route', e);
  }
}
