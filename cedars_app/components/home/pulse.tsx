'use client';

import { SparkLine } from '@/components/home/bars';
import { Failed } from '@/components/home/controls';
import { Skeleton } from '@/components/ui/skeleton';
import { paShort, pct, ratio, usd } from '@/lib/cedars-meta';
import { getJson } from '@/lib/use-meta';
import { useQuery } from '@tanstack/react-query';

type Pulse = {
  kpi: {
    tsb: number;
    tsbAll: number;
    tsbCs: number;
    spend: number;
    incentives: number;
    trc: number | null;
    pac: number | null;
    sites: number;
    claims: number;
  };
  target: { goal: number; pace: number; tsb: number } | null;
  budget: { budget: number; pace: number; spend: number; vintages: string[] } | null;
  unbudgeted: { pa: string; year: number; spend: number }[];
  trcByQuarter: { q: string; trc: number | null }[];
  quartersLoaded: Record<string, number>;
};

const VINTAGE: Record<string, string> = {
  ANNUAL_FILING: 'filed annual budgets',
  MCAL: 'the mid-cycle update (MCAL)',
  TUAL: 'the TUAL',
  BP_APP: 'business-plan appendices',
};

export function PulseKpis({ year, pa }: { year: string; pa: string }) {
  const { data, isPending, error } = useQuery({
    queryKey: ['pulse', year, pa],
    queryFn: () => getJson<Pulse>(`/api/home/pulse?year=${year}&pa=${pa}`),
  });
  if (error) return <Failed error={error} />;
  if (isPending)
    return (
      <div className="kpis" role="status" aria-busy="true" aria-label="Loading KPIs">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="kpi">
            <Skeleton className="h-8 w-24" />
            <Skeleton className="mt-2 h-4 w-28" />
          </div>
        ))}
      </div>
    );
  const { kpi, target, budget } = data;
  if (!kpi.claims) return <p className="text-sm text-muted-foreground">No claims loaded for this selection.</p>;
  const paced = (b: { pace: number; goal?: number; budget?: number }, total: number) =>
    b.pace < total - 1 ? ` · ${pct(b.pace / total)} expected by now` : '';

  return (
    <>
      <div className="kpis animate-rise">
        <div className="kpi" title={`Codes & Standards excluded (${usd(kpi.tsbCs)}). With C&S: ${usd(kpi.tsbAll)}.`}>
          <div className="v">{usd(kpi.tsb)}</div>
          <div className="l">Total System Benefit</div>
          <div className="s">
            {target ? `${pct(target.tsb / target.goal)} of IOU target${paced(target, target.goal)}` : 'No CPUC TSB goal'}
          </div>
        </div>
        <div className="kpi">
          <div className="v">{usd(kpi.spend)}</div>
          <div className="l">Spending</div>
          <div className="s">
            {budget ? `${pct(budget.spend / budget.budget)} of budget${paced(budget, budget.budget)}` : 'No budget filed'}
          </div>
        </div>
        <div className="kpi">
          <div className="v">{usd(kpi.incentives)}</div>
          <div className="l">Incentives</div>
          <div className="s">{kpi.spend ? `${pct(kpi.incentives / kpi.spend)} of spending` : ''}</div>
        </div>
        <div className="kpi flex items-end gap-3">
          <div className="min-w-0">
            <div className="v" style={kpi.trc !== null && kpi.trc < 1 ? { color: 'var(--hot)' } : undefined}>
              {ratio(kpi.trc)}
            </div>
            <div className="l">TRC</div>
            <div className="s">by quarter</div>
          </div>
          <div className="h-[38px] min-w-[80px] flex-1">
            <SparkLine xs={data.trcByQuarter.map((t) => t.q)} vs={data.trcByQuarter.map((t) => t.trc)} refLine={1} name="TRC" />
          </div>
        </div>
        <div className="kpi">
          <div className="v">{ratio(kpi.pac)}</div>
          <div className="l">PAC</div>
        </div>
        <div className="kpi">
          <div className="v">{Math.round(kpi.sites).toLocaleString('en-US')}</div>
          <div className="l">Sites served</div>
          <div className="s">{kpi.claims.toLocaleString('en-US')} claims</div>
        </div>
      </div>
      <p className="mt-2 text-[13px] text-muted-foreground">
        TSB excludes Codes &amp; Standards ({usd(kpi.tsbCs)}), as the CPUC goals do; targets exist for the four IOUs only. Budgets
        are {budget ? budget.vintages.map((v) => VINTAGE[v] ?? v).join(', ') : 'not filed for this selection'}.
        {data.unbudgeted.length > 0 &&
          ` No budget filed for ${data.unbudgeted.map((u) => `${paShort(u.pa)} ${u.year} (${usd(u.spend)} spent)`).join(', ')}; left out of % of budget.`}
        {Object.entries(data.quartersLoaded)
          .filter(([y, q]) => q < 4 && (year === 'All' || y === year))
          .map(([y, q]) => ` PY${y} has ${q} of 4 quarters loaded.`)
          .join('')}
      </p>
    </>
  );
}
