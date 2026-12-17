/**
 * "How measures deliver value": one measure at one place, from the real data.
 * When it saves (the ReCET impact profile ReCET would pick), what energy is
 * worth then (the ACC's hourly TRC avoided costs), and the two multiplied;
 * plus a quick lifetime value (each ACC year's shaped value, discounted at the
 * PA's CET rate; gas from the ACC's quarterly gas table). Server only.
 */

import { C, type Acc } from '@/lib/cet-server';
import { n, nOrNull, rows } from '@/lib/cedars';

export const PLACE_ZONES: Record<string, string[]> = {
  PGE: ['1', '2', '3A', '3B', '4', '5', '11', '12', '13', '16'],
  SCE: ['6', '8', '9', '10', '13', '14', '15', '16'],
  SDGE: ['7', '10', '14', '15'],
};
const ACC_IOU: Record<string, string> = { PGE: 'PG&E', SCE: 'SCE', SDGE: 'SDG&E' };
const CET_VERSION: Record<Acc, number> = { '2026': 2027, '2024': 2026 };
const GAS_SECTOR: Record<string, string> = { Residential: 'Residential', Commercial: 'Commercial', Industrial: 'Commercial', Agricultural: 'Commercial', Public: 'Commercial' };

/** The ACC zone a claim zone prices on (ReCET real_avoided_cost_v2 stand-ins), as in sql/06 combos. */
export function accZone(iou: string, z: string): { zone: string; route: string } {
  if (PLACE_ZONES[iou]?.includes(z)) return { zone: `CZ${z}`, route: 'native' };
  if (iou === 'SCE' && z === '5') return { zone: 'CZ9', route: 'stand-in (SCE CZ5 uses CZ9)' };
  if (iou === 'SDGE' && (z === '6' || z === '8')) return { zone: 'CZ7', route: `stand-in (SDG&E CZ${z} uses CZ7)` };
  const first = PLACE_ZONES[iou]?.[0] ?? '12';
  return { zone: `CZ${first}`, route: `not in ${ACC_IOU[iou]}'s ACC; CZ${first} shown` };
}

export async function story(measureId: string, iou: string, zone: string, acc: Acc) {
  const accT = acc === '2026' ? C.acc2026 : C.acc2024;
  const ghg = acc === '2026' ? '"ghg_cap_and_invest"' : '"ghg_cap_and_trade" + "ghg_portfolio_rebalancing"';
  const [m] = await rows(
    `SELECT a.MEASURE_ID, a.MEAS_DESCRIPTION, a.NORM_UNIT, a.SECTOR, a.TARGET_SECTOR, a.ELEC_SHAPE, a.GAS_PROFILE, a.FUEL_SUB, a.N_CLAIMS,
            COALESCE(z.UNIT_KWH, a.UNIT_KWH) KWH, COALESCE(z.UNIT_THERM, a.UNIT_THERM) THM, COALESCE(z.UNIT_COST, a.UNIT_COST) COST,
            COALESCE(z.NTGR_KWH, a.NTGR_KWH) NTG, COALESCE(z.NTGR_THERM, a.NTGR_THERM) NTGT, COALESCE(z.NTGR_COST, a.NTGR_COST) NTGC,
            COALESCE(z.EUL_YRS, a.EUL_YRS) EUL, COALESCE(z.INSTALL_RATE_KWH, a.INSTALL_RATE_KWH, 1) IR, COALESCE(z.REALIZATION_RATE_KWH, a.REALIZATION_RATE_KWH, 1) RR,
            COALESCE(z.UNIT_REBATE, a.UNIT_REBATE) REB, z.N_CLAIMS ZN
       FROM ${C.ztrm} a LEFT JOIN ${C.ztrm} z ON z.MEASURE_ID = a.MEASURE_ID AND z.CLIMATE_ZONE = ?
      WHERE a.MEASURE_ID = ? AND a.CLIMATE_ZONE = 'ALL'`,
    [zone, measureId],
  );
  if (!m) return null;
  const shape = String(m.ELEC_SHAPE ?? '');
  const ts = String(m.TARGET_SECTOR ?? '');
  // ReCET's profile match: end use x territory x target sector, else the first profile for end use x territory
  const prof = await rows(
    `WITH hp AS (SELECT DISTINCT "impact_profile_id" PID FROM ${C.profileZone}),
          c AS (SELECT p."id" PID, UPPER(p."target_sector") TSU, p."description" D FROM ${C.catalog} p JOIN hp ON hp.PID = p."id"
                 WHERE p."end_use_name" = ? AND p."iou_ac_territory" = ?)
     SELECT PID, D, IFF(TSU = UPPER(?), 'exact', 'sector-loose') M,
            IFF(EXISTS (SELECT 1 FROM ${C.profileZone} z WHERE z."impact_profile_id" = c.PID AND z."climate_zone" = ?), ?, 'System') PZ
       FROM c ORDER BY IFF(TSU = UPPER(?), 0, 1), PID LIMIT 1`,
    [shape, iou, ts, zone, zone, ts],
  );
  const az = accZone(iou, zone);
  const [{ Y0 }] = await rows<{ Y0: string }>(`SELECT MIN("year") Y0 FROM ${accT} WHERE "year" >= 2026`);
  const y0 = n(Y0);
  const [rp] = await rows(
    `SELECT DISCOUNT_RATE_ANNUAL R, DISCOUNT_RATE_QTR RQ FROM ${C.runParams} WHERE PA = ? AND CET_VERSION = ?`,
    [iou, CET_VERSION[acc]],
  );
  const rate = nOrNull(rp?.R) ?? 0.0766;
  const rateQ = nOrNull(rp?.RQ) ?? rate / 4;
  const eul = Math.max(1, Math.min(40, n(m.EUL) || 1));
  const netKwh = n(m.KWH) * (nOrNull(m.NTG) ?? 1) * n(m.IR) * n(m.RR);
  const netThm = n(m.THM) * (nOrNull(m.NTGT) ?? 1) * n(m.IR) * n(m.RR);
  const pid = prof[0] ? n(prof[0].PID) : null;
  const pz = prof[0] ? String(prof[0].PZ) : null;

  // first-year hours: profile share, price and its components (2018 calendar: hour 1 is Monday 00:00)
  const hours = await rows(
    `WITH s AS (SELECT "hour_of_year" H, "impact" W FROM ${C.profile} WHERE "impact_profile_id" = ? AND "climate_zone" = ?)
     SELECT a."hour_of_year" H, a."month" MO, a."hour" HR, COALESCE(s.W, 0) W, a."total_avoided_cost" TOT,
            a."energy" + a."losses" + a."avoided_as_procurement" EN, a."generation_capacity" GC, a."transmission" + a."distribution" TD,
            ${ghg} + a."ghg_adder" + a."methane_leakage" + a."air_quality_adder" GHG
       FROM ${accT} a LEFT JOIN s ON s.H = a."hour_of_year"
      WHERE a."iou" = ? AND a."climate_zone" = ? AND a."cost_test" = 'TRC' AND a."year" = ? ORDER BY 1`,
    [pid ?? -1, pz ?? 'System', ACC_IOU[iou], az.zone, y0],
  );
  // each ACC year's value of one annual kWh on this shape ($/kWh), for the measure's life
  const years = Math.ceil(eul);
  const life = pid
    ? await rows(
        `WITH s AS (SELECT "hour_of_year" H, "impact" W FROM ${C.profile} WHERE "impact_profile_id" = ? AND "climate_zone" = ?)
         SELECT a."year" Y, SUM(s.W * a."total_avoided_cost") / 1000 V
           FROM ${accT} a JOIN s ON s.H = a."hour_of_year"
          WHERE a."iou" = ? AND a."climate_zone" = ? AND a."cost_test" = 'TRC' AND a."year" BETWEEN ? AND ?
          GROUP BY 1 ORDER BY 1`,
        [pid, pz!, ACC_IOU[iou], az.zone, y0, y0 + years - 1],
      )
    : [];
  const gas =
    acc === '2026' && netThm !== 0
      ? await rows(
          `SELECT "Qac" Q, "Total" T FROM ${C.gas2026}
            WHERE "PA" = ? AND "GS" = ? AND "GP" = ? AND "Qac" < ? ORDER BY 1`,
          [iou, GAS_SECTOR[String(m.SECTOR)] ?? 'Residential', String(m.GAS_PROFILE ?? 'Annual').replace(/^ANNUAL$/i, 'Annual'), years * 4],
        )
      : [];

  // aggregate
  const sumW = hours.reduce((a, h) => a + n(h.W), 0) || 1;
  const prof24 = { summer: new Array(24).fill(0), winter: new Array(24).fill(0) };
  const price24 = { summer: new Array(24).fill(0), winter: new Array(24).fill(0) };
  const cnt = { summer: new Array(24).fill(0), winter: new Array(24).fill(0) };
  const heat = Array.from({ length: 12 }, () => new Array(24).fill(0));
  const heatN = Array.from({ length: 12 }, () => new Array(24).fill(0));
  const comp = { 'Energy & losses': 0, 'Generation capacity': 0, 'T&D capacity': 0, 'Electric GHG': 0 };
  let v49 = 0, vt = 0, pk = 0, pkH = 0, lo = Infinity, loH = 0;
  for (const h of hours) {
    const i = n(h.H) - 1;
    const doy = Math.floor(i / 24);
    const wk = doy % 7 < 5;
    const mo = n(h.MO) - 1;
    const hr = n(h.HR);
    const w = n(h.W) / sumW;
    const tot = n(h.TOT);
    heat[mo][hr] += tot;
    heatN[mo][hr]++;
    const season = [5, 6, 7, 8].includes(mo) ? 'summer' : [11, 0, 1].includes(mo) ? 'winter' : null;
    if (season && wk) {
      prof24[season][hr] += w;
      price24[season][hr] += tot;
      cnt[season][hr]++;
    }
    comp['Energy & losses'] += w * n(h.EN);
    comp['Generation capacity'] += w * n(h.GC);
    comp['T&D capacity'] += w * n(h.TD);
    comp['Electric GHG'] += w * n(h.GHG);
    vt += w * tot;
    if (hr >= 16 && hr < 21) v49 += w * tot;
  }
  const avg = (a: number[], c: number[]) => a.map((v, i) => (c[i] ? v / c[i] : 0));
  const p24 = { summer: avg(price24.summer, cnt.summer), winter: avg(price24.winter, cnt.winter) };
  // kWh per hour on an average weekday: the season's weekday share / weekdays in it x annual net kWh
  const s24 = { summer: avg(prof24.summer, cnt.summer).map((v) => v * netKwh), winter: avg(prof24.winter, cnt.winter).map((v) => v * netKwh) };
  for (const s of ['summer', 'winter'] as const)
    p24[s].forEach((v, hh) => {
      if (v > pk) { pk = v; pkH = hh; }
      if (v < lo) { lo = v; loH = hh; }
    });

  // lifetime: electric by ACC year (mid-year discounting at the PA's CET annual rate), gas by quarter (CET quarterly rate)
  const lifeRows = life.map((r) => ({ year: n(r.Y), perKwh: n(r.V) }));
  let elecPv = 0;
  for (let y = 0; y < years; y++) {
    const row = lifeRows[Math.min(y, lifeRows.length - 1)];
    if (!row) break;
    elecPv += (netKwh * row.perKwh * Math.min(1, eul - y)) / (1 + rate) ** (y + 0.5);
  }
  let gasPv = 0;
  for (const g of gas) {
    const q = n(g.Q);
    gasPv += (netThm * n(g.T) * (q < eul * 4 ? Math.min(1, eul * 4 - q) : 0)) / (1 + rateQ) ** q;
  }
  const cost = n(m.COST) * (nOrNull(m.NTGC) ?? 1);

  return {
    measure: {
      id: String(m.MEASURE_ID), desc: String(m.MEAS_DESCRIPTION ?? ''), unit: String(m.NORM_UNIT ?? 'unit'), sector: String(m.SECTOR ?? ''),
      shape, gasProfile: String(m.GAS_PROFILE ?? ''), fuelSub: String(m.FUEL_SUB) === 'true', claims: n(m.N_CLAIMS), zoneClaims: nOrNull(m.ZN),
      kwh: n(m.KWH), therm: n(m.THM), netKwh, netThm, eul, ntg: nOrNull(m.NTG), cost: n(m.COST), netCost: cost, rebate: nOrNull(m.REB),
    },
    place: { iou, zone, accZone: az.zone, route: az.route, year: y0, acc },
    profile: pid ? { id: pid, zone: pz, match: String(prof[0].M), description: String(prof[0].D ?? '') } : null,
    saves: s24,
    price: p24,
    value: { summer: s24.summer.map((v, i) => (v * p24.summer[i]) / 1000), winter: s24.winter.map((v, i) => (v * p24.winter[i]) / 1000) },
    heat: heat.map((r, i) => r.map((v, j) => (heatN[i][j] ? v / heatN[i][j] : 0))),
    combo: { perMwh: Object.fromEntries(Object.entries(comp).map(([k, v]) => [k, v])), total: vt, share49: vt ? v49 / vt : null },
    firstYear: { value: (netKwh * vt) / 1000, peakHour: pkH, peak: pk, lowHour: loH, low: Number.isFinite(lo) ? lo : 0 },
    lifetime: { elecPv, gasPv, total: elecPv + gasPv, rate, rateQ, years: lifeRows, netCost: cost, ratio: cost > 0 ? (elecPv + gasPv) / cost : null },
  };
}
