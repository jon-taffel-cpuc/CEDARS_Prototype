/**
 * Quarterly filings for a program year: claims, incentives and TSB per program
 * and quarter, plus the claim batches (loaded, held, uploaded) behind them.
 *
 * GET /api/programs/filings?year=YYYY&pa=All|<PA>
 */

import { errorResponse, n, readFilters, rows, T } from '@/lib/cedars';
import type { FilingCell } from '@/lib/programs-types';

export const dynamic = 'force-dynamic';

const TS = `'YYYY-MM-DD"T"HH24:MI:SSTZH:TZM'`;

export async function GET(req: Request) {
  try {
    const f = readFilters(req);
    const year = f.year === 'All' ? 2026 : Number(f.year);
    const paSql = f.pa === 'All' ? 'TRUE' : 'PA = ?';
    const paB = f.pa === 'All' ? [] : [f.pa];
    const [cells, batches, held, loaded] = await Promise.all([
      rows(
        `SELECT PA, PROGRAM_ID, RIGHT(QUARTER, 2) AS Q, SUM(N_CLAIMS) AS N, SUM(INCENTIVES) AS INC, SUM(TSB) AS TSB,
                SUM(CE_BENEFITS) AS BEN, SUM(TRC_COST) AS TRCC
           FROM ${T.cube} WHERE PROGRAM_YEAR = ? AND ${paSql} GROUP BY 1, 2, 3`,
        [year, ...paB],
      ),
      rows(
        `SELECT BATCH_ID, LABEL, STATUS, CLAIM_QUARTERS, N_ROWS, N_PAS, TSB, SOURCE_FILE, NOTE, SEQ,
                TO_VARCHAR(COALESCE(IFF(STATUS = 'LOADED', LOADED_AT, HELD_AT), UPDATED_AT), ${TS}) AS AT
           FROM ${T.batch}
          WHERE CLAIM_QUARTERS ILIKE ? OR BATCH_ID LIKE 'U%'
          ORDER BY SEQ`,
        [`%${year}Q%`],
      ),
      rows(`SELECT BATCH_ID, COUNT(*) AS N FROM ${T.holdClaim} WHERE YEAR = ? AND ${paSql} GROUP BY 1`, [year, ...paB]),
      rows(`SELECT BATCH_ID, COUNT(*) AS N FROM ${T.rawClaim} WHERE YEAR = ? AND ${paSql} GROUP BY 1`, [year, ...paB]),
    ]);
    const out: Record<string, Record<string, FilingCell>> = {};
    for (const r of cells) {
      (out[`${r.PA}|${r.PROGRAM_ID}`] ??= {})[String(r.Q)] = {
        claims: n(r.N), incentives: n(r.INC), tsb: n(r.TSB), benefits: n(r.BEN), trcCost: n(r.TRCC),
      };
    }
    const inView = new Map<string, number>([...held, ...loaded].map((r) => [String(r.BATCH_ID), n(r.N)]));
    return Response.json({
      year,
      cells: out,
      batches: batches
        .map((b) => ({
          id: String(b.BATCH_ID),
          label: String(b.LABEL),
          status: String(b.STATUS),
          quarters: String(b.CLAIM_QUARTERS ?? '').split(',').filter(Boolean),
          rows: n(b.N_ROWS),
          pas: n(b.N_PAS),
          tsb: n(b.TSB),
          sourceFile: (b.SOURCE_FILE as string) ?? null,
          at: (b.AT as string) ?? null,
          note: (b.NOTE as string) ?? null,
          uploaded: String(b.BATCH_ID).startsWith('U'),
          inView: inView.get(String(b.BATCH_ID)) ?? 0,
        }))
        .filter((b) => b.quarters.some((q) => q.startsWith(String(year)))),
    });
  } catch (e) {
    return errorResponse('programs filings route', e);
  }
}
