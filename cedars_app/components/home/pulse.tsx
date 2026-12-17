'use client';

import { Popover } from '@/components/data/popover';
import { SparkLine } from '@/components/home/bars';
import { Failed } from '@/components/home/controls';
import { Skeleton } from '@/components/ui/skeleton';
import { paShort, pct, ratio, usd } from '@/lib/cedars-meta';
import { getJson } from '@/lib/use-meta';
import { useQuery } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { useState } from 'react';

type YearRow = {
  year: number;
  tsb: number | null;
  spend: number;
  incentives: number;
  trc: number | null;
  pac: number | null;
  sites: number | null;
  claims: number;
};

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
  byYear: YearRow[];
  quartersLoaded: Record<string, number>;
};

const VINTAGE: Record<string, string> = {
  ANNUAL_FILING: 'filed annual budgets',
  MCAL: 'the mid-cycle update (MCAL)',
  TUAL: 'the TUAL',
  BP_APP: 'business-plan appendices',
};

const usePulse = (year: string, pa: string) =>
  useQuery({
    queryKey: ['pulse', year, pa],
    queryFn: () => getJson<Pulse>(`/api/home/pulse?year=${year}&pa=${pa}`),
  });

const count = (v: number) => Math.round(v).toLocaleString('en-US');
const GRID = 'grid grid-cols-2 gap-px overflow-hidden rounded-[10px] border bg-border sm:grid-cols-3';

/** Progress toward a target or budget: filled share, a dashed "expected by now" tick, the % at right. */
function Progress({ v, total, pace, word }: { v: number; total: number; pace: number; word: string }) {
  const p = v / total;
  const paced = pace < total - 1;
  const at = (x: number) => `${Math.max(0, Math.min(100, x * 100)).toFixed(1)}%`;
  const title = `${pct(p)} of ${word} (${usd(v)} of ${usd(total)})${paced ? ` · ${pct(pace / total)} expected by now` : ''}`;
  return (
    <div className="mt-1.5 flex items-center gap-2" title={title} role="img" aria-label={title}>
      <span className="relative h-1.5 flex-1 rounded-full bg-zone">
        <span
          className="absolute inset-y-0 left-0 rounded-full animate-grow-x"
          style={{ width: at(p), background: paced && v < pace ? 'var(--gold)' : 'var(--chart-1)' }}
        />
        {paced && <i className="absolute -inset-y-1 border-l-2 border-dashed border-foreground/60" style={{ left: at(pace / total) }} />}
      </span>
      <span className="text-[12px] font-semibold tabular-nums text-heading">{pct(p)}</span>
    </div>
  );
}

function Kpi({
  value,
  label,
  hint,
  hot = false,
  progress,
  spark,
}: {
  value: string;
  label: string;
  hint?: string;
  hot?: boolean;
  progress?: React.ReactNode;
  spark: React.ReactNode;
}) {
  return (
    <div className="kpi flex min-h-[124px] flex-col" title={hint}>
      <div className="v" style={hot ? { color: 'var(--hot)' } : undefined}>
        {value}
      </div>
      <div className="l">{label}</div>
      {progress}
      <div className="mt-auto h-7 pt-1.5">{spark}</div>
    </div>
  );
}

export function PulseKpis({ year, pa }: { year: string; pa: string }) {
  const { data, isPending, error } = usePulse(year, pa);
  if (error) return <Failed error={error} />;
  if (isPending)
    return (
      <div className={GRID} role="status" aria-busy="true" aria-label="Loading KPIs">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="kpi min-h-[124px]">
            <Skeleton className="h-8 w-24" />
            <Skeleton className="mt-2 h-4 w-20" />
            <Skeleton className="mt-6 h-6 w-full" />
          </div>
        ))}
      </div>
    );
  const { kpi, target, budget, byYear } = data;
  if (!kpi.claims) return <p className="text-sm text-muted-foreground">No claims loaded for this selection.</p>;

  const xs = byYear.map((r) => `PY${r.year}`);
  const at = byYear.findIndex((r) => String(r.year) === year);
  const mark = at >= 0 ? at : undefined;
  const hollow = byYear.flatMap((r, i) => ((data.quartersLoaded[r.year] ?? 4) < 4 ? [i] : []));
  const spark = (name: string, vs: (number | null)[], fmt: (v: number) => string, refLine?: number) => (
    <SparkLine xs={xs} vs={vs} name={name} by="year" mark={mark} hollow={hollow} fmt={fmt} refLine={refLine} area={refLine === undefined} />
  );

  return (
    <div className={`${GRID} animate-rise`}>
      <Kpi
        value={usd(kpi.tsb)}
        label="Total System Benefit"
        hint={`Codes & Standards excluded (${usd(kpi.tsbCs)}). With C&S: ${usd(kpi.tsbAll)}.`}
        progress={target && <Progress v={target.tsb} total={target.goal} pace={target.pace} word="IOU target" />}
        spark={spark('TSB', byYear.map((r) => r.tsb), usd)}
      />
      <Kpi
        value={usd(kpi.spend)}
        label="Spending"
        progress={budget && <Progress v={budget.spend} total={budget.budget} pace={budget.pace} word="budget" />}
        spark={spark('Spending', byYear.map((r) => r.spend), usd)}
      />
      <Kpi
        value={usd(kpi.incentives)}
        label="Incentives"
        hint={kpi.spend ? `${pct(kpi.incentives / kpi.spend)} of spending` : undefined}
        spark={spark('Incentives', byYear.map((r) => r.incentives), usd)}
      />
      <Kpi
        value={ratio(kpi.trc)}
        label="TRC"
        hot={kpi.trc !== null && kpi.trc < 1}
        spark={spark('TRC', byYear.map((r) => r.trc), ratio, 1)}
      />
      <Kpi value={ratio(kpi.pac)} label="PAC" spark={spark('PAC', byYear.map((r) => r.pac), ratio, 1)} />
      <Kpi
        value={count(kpi.sites)}
        label="Sites served"
        hint={`${count(kpi.claims)} claims`}
        spark={spark('Sites served', byYear.map((r) => r.sites), count)}
      />
    </div>
  );
}

/** The fine print behind the KPIs (C&S, budget sources, gaps), behind an (i) button. */
export function PulseInfo({ year, pa }: { year: string; pa: string }) {
  const { data } = usePulse(year, pa);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  if (!data) return null;
  const { kpi, budget } = data;
  const partial = Object.entries(data.quartersLoaded).filter(([y, q]) => q < 4 && (year === 'All' || y === year));
  return (
    <>
      <button
        type="button"
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
        aria-expanded={!!anchor}
        aria-label="About these numbers"
        title="About these numbers"
        className="inline-flex h-9 w-9 items-center justify-center rounded-lg border bg-background text-heading hover:border-heading hover:bg-zone"
      >
        <Info className="h-4 w-4" aria-hidden="true" />
      </button>
      {anchor && (
        <Popover anchor={anchor} onClose={() => setAnchor(null)} label="About these numbers" width={340}>
          <ul className="grid list-disc gap-1.5 pl-4 text-[13px] text-muted-foreground">
            <li>
              TSB excludes Codes &amp; Standards ({usd(kpi.tsbCs)}), as the CPUC goals do; targets exist for the four IOUs only.
            </li>
            <li>Budgets are {budget ? budget.vintages.map((v) => VINTAGE[v] ?? v).join(', ') : 'not filed for this selection'}.</li>
            {data.unbudgeted.length > 0 && (
              <li>
                No budget filed for {data.unbudgeted.map((u) => `${paShort(u.pa)} ${u.year} (${usd(u.spend)} spent)`).join(', ')}; left out
                of % of budget.
              </li>
            )}
            {partial.map(([y, q]) => (
              <li key={y}>
                PY{y} has {q} of 4 quarters loaded (open dot on the sparklines).
              </li>
            ))}
            <li>Sparklines run across every loaded year; the loaded claims carry TSB from PY2022 and site IDs from PY2023, so earlier years are gaps.</li>
            <li>Bars: filled share of target or budget; the dashed tick is where the year would be on pace.</li>
          </ul>
        </Popover>
      )}
    </>
  );
}
