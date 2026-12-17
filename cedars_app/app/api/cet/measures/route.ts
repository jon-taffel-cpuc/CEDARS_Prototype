/**
 * zTRM measures to pick from: the most claimed, or those matching a search,
 * with their usual shape, unit and per-unit values.
 *
 * GET /api/cet/measures?q=<text>&limit=<n>
 */

import { C } from '@/lib/cet-server';
import { errorResponse, n, nOrNull, rows } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const q = (p.get('q') ?? '').trim().slice(0, 80);
  const limit = Math.min(200, Math.max(5, Number(p.get('limit')) || 40));
  try {
    const r = await rows(
      `SELECT MEASURE_ID, MEAS_DESCRIPTION, NORM_UNIT, SECTOR, ELEC_SHAPE, GAS_PROFILE, TARGET_SECTOR, UNIT_KWH, UNIT_THERM, UNIT_COST,
              UNIT_REBATE, NTGR_KWH, EUL_YRS, N_CLAIMS, FUEL_SUB, ARRAY_TO_STRING(TERRITORIES, '|') T, ARRAY_TO_STRING(ZONES, '|') Z
         FROM ${C.ztrm}
        WHERE CLIMATE_ZONE = 'ALL' AND (? = '' OR MEASURE_ID ILIKE ? OR MEAS_DESCRIPTION ILIKE ?)
        ORDER BY N_CLAIMS DESC LIMIT ${limit}`,
      [q, `%${q}%`, `%${q}%`],
    );
    return Response.json({
      measures: r.map((m) => ({
        id: String(m.MEASURE_ID),
        desc: String(m.MEAS_DESCRIPTION ?? ''),
        unit: m.NORM_UNIT ? String(m.NORM_UNIT) : null,
        sector: m.SECTOR ? String(m.SECTOR) : null,
        shape: m.ELEC_SHAPE ? String(m.ELEC_SHAPE) : null,
        gasProfile: m.GAS_PROFILE ? String(m.GAS_PROFILE) : null,
        targetSector: m.TARGET_SECTOR ? String(m.TARGET_SECTOR) : null,
        kwh: nOrNull(m.UNIT_KWH),
        therm: nOrNull(m.UNIT_THERM),
        cost: nOrNull(m.UNIT_COST),
        rebate: nOrNull(m.UNIT_REBATE),
        ntg: nOrNull(m.NTGR_KWH),
        eul: nOrNull(m.EUL_YRS),
        claims: n(m.N_CLAIMS),
        fuelSub: String(m.FUEL_SUB) === 'true',
        territories: String(m.T ?? '').split('|').filter(Boolean),
        zones: String(m.Z ?? '').split('|').filter(Boolean),
      })),
    });
  } catch (e) {
    return errorResponse('cet measures', e);
  }
}
