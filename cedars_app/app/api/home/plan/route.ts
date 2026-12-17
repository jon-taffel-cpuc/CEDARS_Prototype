/**
 * Against plan: TSB vs target and spending vs budget, as bullet rows.
 *
 * GET /api/home/plan?year=&pa=&bar=PA|Sector|Segment|Year&stk=<TSB stack>&stk2=<spend stack>
 *
 * Bars group delivered values the same way their plan is filed:
 *   TSB targets   per IOU x year (CPUC goals; Codes & Standards excluded on both sides)
 *   budgets       per PA x year, per segment x year (TUAL to 2025, MCAL from 2026),
 *                 per sector x year (annual filing summaries, 2024-2025)
 * "Pace" is the plan scaled by the share of quarters loaded in each year.
 */

import { BAR_DIMS, OTHER_COSTS, SPEND_STACKS, orderFor } from '@/lib/cedars-meta';
import {
  DIM_SQL,
  errorResponse,
  labelFor,
  n,
  pick,
  quartersLoaded,
  readFilters,
  rows,
  T,
  whereFor,
} from '@/lib/cedars';

export const dynamic = 'force-dynamic';

type Row = { label: string; v: Record<string, number>; tgt: number | null; pace: number | null };

function planSql(bar: string, kind: 'goal' | 'budget', where: string): string | null {
  const years = `PROGRAM_YEAR IN (SELECT DISTINCT PROGRAM_YEAR FROM ${T.cube})`;
  if (kind === 'goal') {
    if (bar !== 'PA' && bar !== 'Year') return null;
    return `SELECT ${DIM_SQL[bar]} AS B, PROGRAM_YEAR AS Y, TSB_GOAL AS V FROM ${T.budgetPy}
             WHERE ${where} AND ${years} AND TSB_GOAL IS NOT NULL`;
  }
  if (bar === 'PA' || bar === 'Year')
    return `SELECT ${DIM_SQL[bar]} AS B, PROGRAM_YEAR AS Y, BUDGET AS V FROM ${T.budgetPy} WHERE ${where} AND ${years}`;
  if (bar === 'Segment')
    return `SELECT SEGMENT AS B, PROGRAM_YEAR AS Y, BUDGET AS V FROM ${T.budgetSeg} WHERE ${where} AND ${years}`;
  return `SELECT SECTOR AS B, PROGRAM_YEAR AS Y, BUDGET AS V FROM ${T.budgetSec} WHERE ${where} AND ${years}`;
}

export async function GET(req: Request) {
  try {
    const f = readFilters(req);
    const p = new URL(req.url).searchParams;
    const bar = pick(p.get('bar'), BAR_DIMS, 'PA');
    const tsbStacks = (['Sector', 'Segment', 'PA', 'Year'] as const).filter((d) => d !== bar);
    const stk = pick(p.get('stk'), tsbStacks, tsbStacks[0]);
    const spendStacks = SPEND_STACKS.filter((d) => d !== bar);
    const stk2 = pick(p.get('stk2'), spendStacks, 'Cost type');
    const w = whereFor(f);

    const spendSql =
      stk2 === 'Cost type'
        ? `SELECT ${DIM_SQL[bar]} AS B, 'Incentives' AS S, SUM(INCENTIVES) AS V FROM ${T.cube} WHERE ${w.sql} GROUP BY 1
           UNION ALL
           SELECT ${DIM_SQL[bar]}, '${OTHER_COSTS}', SUM(EXPENDITURE - INCENTIVES) FROM ${T.cube} WHERE ${w.sql} GROUP BY 1`
        : `SELECT ${DIM_SQL[bar]} AS B, ${DIM_SQL[stk2]} AS S, SUM(EXPENDITURE) AS V FROM ${T.cube} WHERE ${w.sql} GROUP BY 1, 2`;
    const goalSql = planSql(bar, 'goal', w.sql);
    const budgetSql = planSql(bar, 'budget', w.sql);

    const [tsb, spend, goals, budgets, loaded] = await Promise.all([
      rows(
        `SELECT ${DIM_SQL[bar]} AS B, ${DIM_SQL[stk]} AS S, SUM(TSB) AS V FROM ${T.cube}
          WHERE ${w.sql} AND NOT IS_CS GROUP BY 1, 2`,
        w.binds,
      ),
      rows(spendSql, stk2 === 'Cost type' ? [...w.binds, ...w.binds] : w.binds),
      goalSql ? rows(goalSql, w.binds) : Promise.resolve([]),
      budgetSql ? rows(budgetSql, w.binds) : Promise.resolve([]),
      quartersLoaded(),
    ]);
    const fr = (y: number) => (loaded[y] ?? 4) / 4;

    function build(
      actual: Record<string, unknown>[],
      plan: Record<string, unknown>[],
      stackDim: string,
    ): { rows: Row[]; keys: string[]; planYears: number[] } {
      const byBar = new Map<string, Row>();
      const keys = new Set<string>();
      const get = (b: string) => {
        if (!byBar.has(b)) byBar.set(b, { label: b, v: {}, tgt: null, pace: null });
        return byBar.get(b)!;
      };
      for (const r of actual) {
        const v = n(r.V);
        if (!v) continue;
        const k = labelFor(stackDim, r.S);
        keys.add(k);
        const row = get(labelFor(bar, r.B));
        row.v[k] = (row.v[k] ?? 0) + v;
      }
      const planYears = new Set<number>();
      for (const r of plan) {
        const v = n(r.V);
        const y = Number(r.Y);
        planYears.add(y);
        const row = get(labelFor(bar, r.B));
        row.tgt = (row.tgt ?? 0) + v;
        row.pace = (row.pace ?? 0) + v * fr(y);
      }
      const order = orderFor(bar);
      const keyOrder = stackDim === 'Cost type' ? () => 0 : orderFor(stackDim);
      return {
        rows: [...byBar.values()]
          .filter((r) => Object.values(r.v).some((x) => x > 0) || (r.tgt ?? 0) > 0)
          .sort((a, b) => order(a.label, b.label)),
        keys: [...keys].sort(keyOrder),
        planYears: [...planYears].sort(),
      };
    }

    const t = build(tsb, goals, stk);
    const s = build(spend, budgets, stk2);
    const spendKeys = stk2 === 'Cost type' ? ['Incentives', OTHER_COSTS].filter((k) => s.keys.includes(k)) : s.keys;
    const yearsInView = f.year === 'All' ? Object.keys(loaded).map(Number).sort() : [Number(f.year)];

    return Response.json({
      filters: f,
      bar,
      stk,
      stk2,
      tsbStacks,
      spendStacks,
      tsb: { rows: t.rows, keys: t.keys, planYears: t.planYears, hasPlan: goalSql !== null },
      spend: { rows: s.rows, keys: spendKeys, planYears: s.planYears, hasPlan: budgetSql !== null },
      yearsInView,
      quartersLoaded: loaded,
    });
  } catch (e) {
    return errorResponse('home plan route', e);
  }
}
