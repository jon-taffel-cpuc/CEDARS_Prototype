/**
 * Programs for one program year: what each claimed, against its budget.
 *
 * GET /api/programs/list?year=YYYY&pa=All|<PA>
 *
 * Program results come from CEDARS_PROTO_CUBE. Budgets:
 *   pyBudget     filed program-year budget (BP appendix 4.1: six small PAs only)
 *   cycleBudget  2024-2027 program budget (A1 mid-cycle update, else TUAL)
 *   cycleSpend   spending (and TSB) 2024 through the selected year, to compare with it
 * PA plan: the filed PA budget and IOU TSB goal for the year (as on Home).
 * Programs with a budget but no claims this year are listed too.
 */

import { budgetsLoaded, CYCLE } from '@/lib/programs-calendar';
import { errorResponse, n, nOrNull, quartersLoaded, readFilters, rows, T } from '@/lib/cedars';
import type { ProgramRow } from '@/lib/programs-types';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const f = readFilters(req);
    const year = f.year === 'All' ? 2026 : Number(f.year);
    const paSql = f.pa === 'All' ? 'TRUE' : 'PA = ?';
    const paB = f.pa === 'All' ? [] : [f.pa];
    const [res, cyc, budgets, py, plan, loaded] = await Promise.all([
      rows(
        `SELECT PA, PROGRAM_ID, ANY_VALUE(PROGRAM_NAME) AS NAME,
                MODE(SECTOR) AS SECTOR, MODE(SEGMENT) AS SEGMENT,
                SUM(N_CLAIMS) AS CLAIMS, SUM(EXPENDITURE) AS SPEND, SUM(INCENTIVES) AS INC,
                SUM(TSB) AS TSB, SUM(IFF(IS_CS, 0, TSB)) AS TSB_NCS,
                SUM(CE_BENEFITS) AS BEN, SUM(TRC_COST) AS TRCC, SUM(PAC_COST) AS PACC,
                SUM(FY_NET_KWH) AS NK, SUM(FY_NET_THERM) AS NT,
                LISTAGG(DISTINCT RIGHT(QUARTER, 2), ',') WITHIN GROUP (ORDER BY RIGHT(QUARTER, 2)) AS QS
           FROM ${T.cube} WHERE PROGRAM_YEAR = ? AND ${paSql}
          GROUP BY PA, PROGRAM_ID`,
        [year, ...paB],
      ),
      rows(
        `SELECT PA, PROGRAM_ID, SUM(EXPENDITURE) AS SPEND, SUM(TSB) AS TSB FROM ${T.cube}
          WHERE PROGRAM_YEAR BETWEEN ? AND ? AND ${paSql} GROUP BY 1, 2`,
        [CYCLE.from, Math.min(year, CYCLE.to), ...paB],
      ),
      rows(
        `SELECT PA, PROGRAM_ID, PROGRAM_NAME, SECTOR, SEGMENT, CYCLE_BUDGET, CYCLE_TSB, CYCLE_VINTAGE, SOURCE_FILE
           FROM ${T.programCycle} WHERE ${paSql}`,
        paB,
      ),
      rows(
        `SELECT PA, PROGRAM_ID, PROGRAM_NAME, BUDGET, BUDGET_INCENTIVE, FY_NET_KWH, FY_NET_THERM, SOURCE_FILE
           FROM ${T.programPy} WHERE PROGRAM_YEAR = ? AND ${paSql}`,
        [year, ...paB],
      ),
      rows(
        `SELECT PA, BUDGET, BUDGET_VINTAGE, TSB_GOAL FROM ${T.budgetPy} WHERE PROGRAM_YEAR = ? AND ${paSql}`,
        [year, ...paB],
      ),
      quartersLoaded(),
    ]);

    const key = (r: Record<string, unknown>) => `${r.PA}|${r.PROGRAM_ID}`;
    // 2024-2027 program budgets apply to that cycle only; other years have none loaded.
    const inCycle = budgetsLoaded(year);
    if (!inCycle) budgets.length = 0;
    const cycSpend = new Map(cyc.map((r) => [key(r), { spend: n(r.SPEND), tsb: n(r.TSB) }]));
    const bud = new Map(budgets.map((r) => [key(r), r]));
    const pyb = new Map(py.map((r) => [key(r), r]));
    const out = new Map<string, ProgramRow>();
    const make = (k: string, pa: string, id: string, name: string, sector: unknown, segment: unknown): ProgramRow => {
      const b = bud.get(k);
      const p = pyb.get(k);
      return {
        id, pa, name,
        sector: (sector as string) ?? (b?.SECTOR as string) ?? null,
        segment: (segment as string) ?? (b?.SEGMENT as string) ?? null,
        claims: 0, spend: 0, incentives: 0, tsb: 0, tsbNonCs: 0, benefits: 0, trcCost: 0, pacCost: 0,
        trc: null, pac: null, netKwh: 0, netTherm: 0, quarters: [],
        pyBudget: p ? nOrNull(p.BUDGET) : null,
        pyIncentiveBudget: p ? nOrNull(p.BUDGET_INCENTIVE) : null,
        pyNetKwh: p ? nOrNull(p.FY_NET_KWH) : null,
        pyNetTherm: p ? nOrNull(p.FY_NET_THERM) : null,
        cycleBudget: b ? nOrNull(b.CYCLE_BUDGET) : null,
        cycleTsb: b ? nOrNull(b.CYCLE_TSB) : null,
        cycleVintage: b ? String(b.CYCLE_VINTAGE) : null,
        cycleSpend: cycSpend.get(k)?.spend ?? 0,
        cycleTsbClaimed: cycSpend.get(k)?.tsb ?? 0,
        budgetSource: (p?.SOURCE_FILE as string) ?? (b?.SOURCE_FILE as string) ?? null,
      };
    };
    for (const r of res) {
      const k = key(r);
      const row = make(k, String(r.PA), String(r.PROGRAM_ID), String(r.NAME ?? r.PROGRAM_ID), r.SECTOR, r.SEGMENT);
      Object.assign(row, {
        claims: n(r.CLAIMS), spend: n(r.SPEND), incentives: n(r.INC), tsb: n(r.TSB), tsbNonCs: n(r.TSB_NCS),
        benefits: n(r.BEN), trcCost: n(r.TRCC), pacCost: n(r.PACC), netKwh: n(r.NK), netTherm: n(r.NT),
        trc: n(r.TRCC) ? n(r.BEN) / n(r.TRCC) : null,
        pac: n(r.PACC) ? n(r.BEN) / n(r.PACC) : null,
        quarters: String(r.QS ?? '').split(',').filter(Boolean),
      });
      out.set(k, row);
    }
    // Budgeted programs with nothing claimed this year still belong on the list.
    for (const [k, b] of bud) {
      if (out.has(k) || !n(b.CYCLE_BUDGET)) continue;
      if (pyb.has(k) || inCycle) out.set(k, make(k, String(b.PA), String(b.PROGRAM_ID), String(b.PROGRAM_NAME ?? b.PROGRAM_ID), b.SECTOR, b.SEGMENT));
    }
    for (const [k, p] of pyb) if (!out.has(k) && n(p.BUDGET)) out.set(k, make(k, String(p.PA), String(p.PROGRAM_ID), String(p.PROGRAM_NAME ?? p.PROGRAM_ID), null, null));

    const programs = [...out.values()].sort((a, b) => b.spend - a.spend || (b.cycleBudget ?? 0) - (a.cycleBudget ?? 0));
    return Response.json({
      filters: { ...f, year: String(year) },
      programs,
      plan: plan.map((r) => ({ pa: String(r.PA), budget: nOrNull(r.BUDGET), vintage: r.BUDGET_VINTAGE ?? null, goal: nOrNull(r.TSB_GOAL) })),
      quartersLoaded: loaded,
      budgetsLoaded: inCycle,
    });
  } catch (e) {
    return errorResponse('programs list route', e);
  }
}
