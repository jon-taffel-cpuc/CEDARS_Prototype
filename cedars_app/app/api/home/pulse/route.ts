/**
 * Portfolio Pulse: the KPI strip and a per-year series behind each KPI's spark.
 *
 * GET /api/home/pulse?year=All|YYYY&pa=All|<PA>
 *
 * TSB vs target leaves out Codes & Standards (the goals' basis) and counts only
 * PA-years that have a goal (the IOUs). Spending vs budget counts PA-years with
 * a filed budget; years under way are paced by the quarters loaded.
 */

import { errorResponse, n, nOrNull, quartersLoaded, readFilters, rows, T, whereFor } from '@/lib/cedars';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const f = readFilters(req);
    const w = whereFor(f);
    // The per-year series runs across every loaded year, whatever year is picked.
    const wAll = whereFor({ ...f, year: 'All' });
    const [kpi, byPaYear, plan, series, loaded] = await Promise.all([
      rows(
        `SELECT SUM(TSB) AS TSB_ALL, SUM(IFF(IS_CS, 0, TSB)) AS TSB, SUM(IFF(IS_CS, TSB, 0)) AS TSB_CS,
                SUM(EXPENDITURE) AS SPEND, SUM(INCENTIVES) AS INCENTIVES,
                SUM(CE_BENEFITS) / NULLIF(SUM(TRC_COST), 0) AS TRC, SUM(CE_BENEFITS) / NULLIF(SUM(PAC_COST), 0) AS PAC,
                HLL_ESTIMATE(HLL_COMBINE(HLL_IMPORT(SITES_HLL))) AS SITES, SUM(N_CLAIMS) AS CLAIMS
           FROM ${T.cube} WHERE ${w.sql}`,
        w.binds,
      ),
      rows(
        `SELECT PA, PROGRAM_YEAR AS Y, SUM(IFF(IS_CS, 0, TSB)) AS TSB, SUM(EXPENDITURE) AS SPEND
           FROM ${T.cube} WHERE ${w.sql} GROUP BY 1, 2`,
        w.binds,
      ),
      rows(
        `SELECT PA, PROGRAM_YEAR AS Y, BUDGET, BUDGET_VINTAGE, TSB_GOAL FROM ${T.budgetPy}
          WHERE ${w.sql} AND PROGRAM_YEAR IN (SELECT DISTINCT PROGRAM_YEAR FROM ${T.cube})`,
        w.binds,
      ),
      rows(
        `SELECT TO_VARCHAR(PROGRAM_YEAR) AS Q, SUM(IFF(IS_CS, 0, TSB)) AS TSB, SUM(EXPENDITURE) AS SPEND,
                SUM(INCENTIVES) AS INCENTIVES,
                SUM(CE_BENEFITS) / NULLIF(SUM(TRC_COST), 0) AS TRC, SUM(CE_BENEFITS) / NULLIF(SUM(PAC_COST), 0) AS PAC,
                HLL_ESTIMATE(HLL_COMBINE(HLL_IMPORT(SITES_HLL))) AS SITES, SUM(N_CLAIMS) AS CLAIMS
           FROM ${T.cube} WHERE ${wAll.sql} GROUP BY 1 ORDER BY 1`,
        wAll.binds,
      ),
      quartersLoaded(),
    ]);

    const k = kpi[0] ?? {};
    const fr = (y: number) => (loaded[y] ?? 4) / 4;
    const actual = new Map(byPaYear.map((r) => [`${r.PA}|${r.Y}`, { tsb: n(r.TSB), spend: n(r.SPEND) }]));
    let goal = 0, goalPace = 0, tsbVsGoal = 0, budget = 0, budgetPace = 0, spendVsBudget = 0;
    const budgeted = new Set<string>();
    const vintages = new Set<string>();
    for (const r of plan) {
      const key = `${r.PA}|${r.Y}`;
      const a = actual.get(key) ?? { tsb: 0, spend: 0 };
      const g = nOrNull(r.TSB_GOAL);
      if (g) {
        goal += g;
        goalPace += g * fr(Number(r.Y));
        tsbVsGoal += a.tsb;
      }
      const b = nOrNull(r.BUDGET);
      if (b !== null) {
        budget += b;
        budgetPace += b * fr(Number(r.Y));
        spendVsBudget += a.spend;
        budgeted.add(key);
        vintages.add(String(r.BUDGET_VINTAGE));
      }
    }
    // PA-years with spending but no filed budget (left out of "% of budget").
    const unbudgeted = [...actual.entries()]
      .filter(([key, a]) => !budgeted.has(key) && a.spend > 0)
      .map(([key, a]) => ({ pa: key.split('|')[0], year: Number(key.split('|')[1]), spend: a.spend }));

    return Response.json({
      filters: f,
      kpi: {
        tsb: n(k.TSB),
        tsbAll: n(k.TSB_ALL),
        tsbCs: n(k.TSB_CS),
        spend: n(k.SPEND),
        incentives: n(k.INCENTIVES),
        trc: nOrNull(k.TRC),
        pac: nOrNull(k.PAC),
        sites: n(k.SITES),
        claims: n(k.CLAIMS),
      },
      target: goal ? { goal, pace: goalPace, tsb: tsbVsGoal } : null,
      budget: budget ? { budget, pace: budgetPace, spend: spendVsBudget, vintages: [...vintages] } : null,
      unbudgeted,
      // Every KPI by program year (PA filter only), for the sparklines. TSB (before
      // PY2022) and site IDs (before PY2023) were not reported, so 0 there is a gap.
      byYear: series.map((r) => ({
        year: Number(r.Q),
        tsb: n(r.TSB) || null,
        spend: n(r.SPEND),
        incentives: n(r.INCENTIVES),
        trc: nOrNull(r.TRC),
        pac: nOrNull(r.PAC),
        sites: n(r.SITES) || null,
        claims: n(r.CLAIMS),
      })),
      quartersLoaded: loaded,
    });
  } catch (e) {
    return errorResponse('home pulse route', e);
  }
}
