'use client';

import { Sel } from '@/components/home/controls';
import { FileZone } from '@/components/home/file-zone';
import { MiniAgainstPlan, MiniMeasureMix, MiniSitesServed } from '@/components/home/mini-charts';
import { PulseInfo, PulseKpis } from '@/components/home/pulse';
import { HomeTiles } from '@/components/home/status';
import { Skeleton } from '@/components/ui/skeleton';
import { PAS } from '@/lib/cedars-meta';
import { useMeta } from '@/lib/use-meta';
import { CalendarCheck, TrendingUp } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

/** A zone's heading: an icon chip and one word, over an accent rule. */
function ZoneHead({ icon, title, id, children }: { icon: React.ReactNode; title: string; id: string; children?: React.ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h2 id={id} className="flex items-center gap-2.5 text-[24px] font-bold text-heading">
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-background text-heading shadow-sm">{icon}</span>
        {title}
      </h2>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

/**
 * Home, in two zones: File (what is due, the filing timeline, the filing pages)
 * beside Track (Portfolio Pulse and its charts, each popping out to detail),
 * then links into the rest of the platform.
 */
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
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(280px,1fr)_minmax(0,2.5fr)]">
        <section aria-labelledby="hFile" className="rounded-2xl border border-t-4 border-t-gold bg-zone2 p-3 sm:p-4">
          <ZoneHead id="hFile" title="File" icon={<CalendarCheck className="h-5 w-5" aria-hidden="true" />} />
          <FileZone />
        </section>

        <section aria-labelledby="hTrack" className="min-w-0 rounded-2xl border border-t-4 border-t-chart-1 bg-zone2 p-3 sm:p-4">
          <ZoneHead id="hTrack" title="Track" icon={<TrendingUp className="h-5 w-5" aria-hidden="true" />}>
            <Sel
              id="hY"
              label="Year"
              inline
              value={year}
              options={[['All', 'All years'], ...years.map((y) => [y, yearLabel(y)] as [string, string])]}
              onChange={(v) => set('year', v)}
            />
            <Sel
              id="hPa"
              label="PA"
              inline
              value={pa}
              options={[['All', 'All PAs'], ...PAS.map((p) => [p.id, p.short] as [string, string])]}
              onChange={(v) => set('pa', v)}
            />
            {meta && <PulseInfo year={year} pa={pa} />}
          </ZoneHead>
          {meta ? (
            <>
              <PulseKpis year={year} pa={pa} />
              <div className="mt-3 grid gap-3 md:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_minmax(0,1fr)]">
                <MiniAgainstPlan year={year} pa={pa} />
                <MiniMeasureMix year={year} pa={pa} />
                <MiniSitesServed year={year} pa={pa} />
              </div>
            </>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3" aria-busy="true" role="status" aria-label="Loading">
              {Array.from({ length: 6 }, (_, i) => (
                <Skeleton key={i} className="h-[124px]" />
              ))}
            </div>
          )}
        </section>
      </div>
      <HomeTiles />
    </div>
  );
}
