'use client';

import { AgainstPlan } from '@/components/home/against-plan';
import { Sel } from '@/components/home/controls';
import { MeasureMix, SitesServed } from '@/components/home/mix-sites';
import { PulseKpis } from '@/components/home/pulse';
import { HomeTiles, StatusCheck } from '@/components/home/status';
import { PAS } from '@/lib/cedars-meta';
import { useMeta } from '@/lib/use-meta';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

/** Home: Portfolio Pulse on the loaded claims, then the status timeline and links into the platform. */
export function HomeView() {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const { data: meta } = useMeta();
  const years = meta?.years.map((y) => String(y.year)) ?? [];
  // Default: the latest program year with all four quarters loaded.
  const fullYear = meta?.years.filter((y) => y.quarters.length === 4).at(-1)?.year;
  const year = params.get('year') ?? (fullYear ? String(fullYear) : 'All');
  const pa = params.get('pa') ?? 'All';

  const set = (k: 'year' | 'pa', v: string) => {
    const next = new URLSearchParams(params.toString());
    next.set(k, v);
    if (k === 'year' && !params.get('pa')) next.set('pa', pa);
    if (k === 'pa' && !params.get('year')) next.set('year', year);
    router.replace(`${path}?${next.toString()}`, { scroll: false });
  };
  const yearLabel = (y: string) => {
    const q = meta?.years.find((x) => String(x.year) === y)?.quarters.length ?? 4;
    return q < 4 ? `PY${y} (${q === 1 ? 'Q1' : `Q1–Q${q}`})` : `PY${y}`;
  };

  return (
    <div>
      <h1 className="sr-only">Home</h1>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <h2 className="text-[26px] font-bold">Portfolio Pulse</h2>
        <div className="flex flex-wrap items-end gap-2.5">
          <Sel
            id="hY"
            label="Program year"
            value={year}
            options={[['All', 'All loaded years'], ...years.map((y) => [y, yearLabel(y)] as [string, string])]}
            onChange={(v) => set('year', v)}
          />
          <Sel
            id="hPa"
            label="Program administrator"
            value={pa}
            options={[['All', 'All PAs'], ...PAS.map((p) => [p.id, p.short] as [string, string])]}
            onChange={(v) => set('pa', v)}
          />
        </div>
      </div>
      {meta ? (
        <>
          <PulseKpis year={year} pa={pa} />
          <div className="mt-5">
            <AgainstPlan year={year} pa={pa} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <MeasureMix year={year} pa={pa} />
            <SitesServed year={year} pa={pa} />
          </div>
        </>
      ) : (
        <div className="kpis" aria-busy="true" role="status" aria-label="Loading">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="kpi h-[88px]" />
          ))}
        </div>
      )}
      <StatusCheck />
      <HomeTiles />
    </div>
  );
}
