/**
 * One program's claims in a program year, for the claims table.
 *
 * GET /api/programs/claims?pa=<PA>&prg=<id>&year=YYYY&quarter=All|YYYYQn&q=<search>&limit=20|500
 *
 * Reads the raw claims (climate zone and building type live there), plus the
 * latest amend for each claim and the program's withdrawn claims.
 */

import { PA_IDS } from '@/lib/cedars-meta';
import { errorResponse, n, PROGRAM_ID_RE, rows, T } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

const TS = `'YYYY-MM-DD"T"HH24:MI:SSTZH:TZM'`;
const INC = `COALESCE(r.END_USER_REBATE, 0) + COALESCE(r.INCENTIVE_TO_OTHERS, 0) + COALESCE(r.DIRECT_INSTALL_LABOR, 0) + COALESCE(r.DIRECT_INSTALL_MATERIALS, 0)`;

export async function GET(req: Request) {
  try {
    const p = new URL(req.url).searchParams;
    const pa = p.get('pa') ?? '';
    const prg = p.get('prg') ?? '';
    const year = Number(p.get('year'));
    if (!PA_IDS.includes(pa) || !PROGRAM_ID_RE.test(prg) || !/^\d{4}$/.test(String(year)))
      return Response.json({ error: 'Pick a program and year.' }, { status: 400 });
    const quarter = p.get('quarter') ?? 'All';
    const q = (p.get('q') ?? '').trim().slice(0, 60);
    const limit = Math.min(500, Math.max(1, Number(p.get('limit')) || 20));

    const where = ['r.PA = ?', 'r.PROGRAM_ID = ?', 'r.YEAR = ?'];
    const binds: (string | number)[] = [pa, prg, year];
    if (/^\d{4}Q[1-4]$/.test(quarter)) {
      where.push('r.CLAIM_YEAR_QUARTER = ?');
      binds.push(quarter);
    }
    if (q) {
      where.push(`(r.CLAIM_ID ILIKE ? OR r.MEASURE_DESCRIPTION ILIKE ? OR r.CLIMATE_ZONE ILIKE ? OR r.BUILDING_TYPE ILIKE ?)`);
      const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      binds.push(like, like, like, like);
    }
    const [claims, quarters, withdrawn] = await Promise.all([
      rows(
        `WITH c AS (
           SELECT r.CLAIM_ID, r.CLAIM_YEAR_QUARTER, r.MEASURE_DESCRIPTION, r.BUILDING_TYPE, r.CLIMATE_ZONE,
                  r.NUMBER_OF_UNITS, ${INC} AS INC, IFF(r.EXCLUDE_FROM_CE_FLAG = 'True', 0, r.TOTAL_SYSTEM_BENEFIT) AS TSB,
                  r.BATCH_ID, COUNT(*) OVER () AS TOTAL
             FROM ${T.rawClaim} r WHERE ${where.join(' AND ')}
            ORDER BY r.CLAIM_YEAR_QUARTER DESC, r.CLAIM_ID LIMIT ${limit}
         )
         SELECT c.*, TO_VARCHAR(e.AT, ${TS}) AS EV_AT, e.ACTION AS EV_ACTION
           FROM c LEFT JOIN (
             SELECT CLAIM_ID, AT, ACTION FROM ${T.claimEvent} WHERE PA = ? AND PROGRAM_ID = ?
             QUALIFY ROW_NUMBER() OVER (PARTITION BY CLAIM_ID ORDER BY AT DESC) = 1
           ) e ON e.CLAIM_ID = c.CLAIM_ID
          ORDER BY c.CLAIM_YEAR_QUARTER DESC, c.CLAIM_ID`,
        [...binds, pa, prg],
      ),
      rows(
        `SELECT DISTINCT CLAIM_YEAR_QUARTER AS Q FROM ${T.rawClaim} WHERE PA = ? AND PROGRAM_ID = ? AND YEAR = ? ORDER BY 1`,
        [pa, prg, year],
      ),
      rows(
        `SELECT CLAIM_ID, CLAIM_YEAR_QUARTER, MEASURE_DESCRIPTION, TO_VARCHAR(WITHDRAWN_AT, ${TS}) AS AT
           FROM ${T.withdrawn} WHERE PA = ? AND PROGRAM_ID = ? AND YEAR = ? ORDER BY WITHDRAWN_AT DESC LIMIT 50`,
        [pa, prg, year],
      ),
    ]);
    return Response.json({
      claims: claims.map((r) => ({
        id: String(r.CLAIM_ID),
        quarter: String(r.CLAIM_YEAR_QUARTER),
        measure: (r.MEASURE_DESCRIPTION as string) ?? null,
        building: (r.BUILDING_TYPE as string) ?? null,
        cz: (r.CLIMATE_ZONE as string) ?? null,
        units: n(r.NUMBER_OF_UNITS),
        incentive: n(r.INC),
        tsb: n(r.TSB),
        batch: (r.BATCH_ID as string) ?? null,
        lastChange: r.EV_AT ? { at: String(r.EV_AT), action: String(r.EV_ACTION) } : null,
      })),
      total: n(claims[0]?.TOTAL),
      quarters: quarters.map((r) => String(r.Q)),
      withdrawn: withdrawn.map((r) => ({
        id: String(r.CLAIM_ID),
        quarter: String(r.CLAIM_YEAR_QUARTER),
        measure: (r.MEASURE_DESCRIPTION as string) ?? null,
        at: (r.AT as string) ?? null,
      })),
    });
  } catch (e) {
    return errorResponse('programs claims route', e);
  }
}
