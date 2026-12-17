'use client';

import { BulletLegend, BulletRows, type BulletRow } from '@/components/home/bars';
import { Card, Empty, Failed, Loading, Sel } from '@/components/home/controls';
import { BAR_DIMS, type BarDim } from '@/lib/cedars-meta';
import { getJson } from '@/lib/use-meta';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';

type Side = { rows: BulletRow[]; keys: string[]; planYears: number[]; hasPlan: boolean };
type Plan = {
  bar: BarDim;
  stk: string;
  stk2: string;
  tsbStacks: string[];
  spendStacks: string[];
  tsb: Side;
  spend: Side;
  yearsInView: number[];
};

function planNote(side: Side, years: number[], what: 'target' | 'budget', bar: BarDim) {
  if (!side.hasPlan)
    return what === 'target'
      ? 'CPUC TSB goals are set per IOU and year, not by sector or segment; bars show delivered TSB only.'
      : null;
  const missing = years.filter((y) => !side.planYears.includes(y));
  if (!missing.length) return null;
  return `No ${what}s at this grain for ${missing.map((y) => `PY${y}`).join(', ')}${
    what === 'budget' && bar === 'Sector' ? ' (sector budgets come from the 2024 and 2025 filing summaries)' : ''
  }; those years show delivered values only.`;
}

export function AgainstPlan({ year, pa }: { year: string; pa: string }) {
  const [bar, setBar] = useState<BarDim>('PA');
  const [stk, setStk] = useState('Sector');
  const [stk2, setStk2] = useState('Cost type');
  const { data, isPending, error, isFetching } = useQuery({
    queryKey: ['plan', year, pa, bar, stk, stk2],
    queryFn: () =>
      getJson<Plan>(`/api/home/plan?year=${year}&pa=${pa}&bar=${bar}&stk=${encodeURIComponent(stk)}&stk2=${encodeURIComponent(stk2)}`),
    placeholderData: keepPreviousData,
  });

  const side = (s: Side, word: string, what: 'target' | 'budget') => {
    if (!s.rows.length) return <Empty>No claims for this selection.</Empty>;
    const paced = s.rows.some((r) => r.tgt !== null && r.pace !== null && r.pace < r.tgt - 1);
    const note = planNote(s, data!.yearsInView, what, data!.bar);
    return (
      <>
        <BulletRows rows={s.rows} keys={s.keys} word={word} />
        <BulletLegend keys={s.keys} word={word} paced={paced} />
        {note && <p className="text-[13px] text-muted-foreground">{note}</p>}
      </>
    );
  };

  return (
    <Card className="mb-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[22px] font-bold">Against plan</h2>
        <Sel id="hBar" label="Bars" inline value={bar} options={BAR_DIMS} onChange={setBar} />
      </div>
      {error ? (
        <Failed error={error} />
      ) : isPending ? (
        <div className="grid gap-x-8 gap-y-2 lg:grid-cols-2">
          <Loading />
          <Loading />
        </div>
      ) : (
        <div className={`grid gap-x-8 gap-y-6 lg:grid-cols-2 ${isFetching ? 'opacity-70' : ''}`}>
          <div className="min-w-0">
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-lg font-semibold">TSB vs target</h3>
              <Sel id="hStk" label="Stack" inline value={data.stk} options={data.tsbStacks} onChange={setStk} />
            </div>
            {side(data.tsb, 'target', 'target')}
          </div>
          <div className="min-w-0">
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-lg font-semibold">Spending vs budget</h3>
              <Sel id="hStk2" label="Stack" inline value={data.stk2} options={data.spendStacks} onChange={setStk2} />
            </div>
            {side(data.spend, 'budget', 'budget')}
          </div>
        </div>
      )}
    </Card>
  );
}
