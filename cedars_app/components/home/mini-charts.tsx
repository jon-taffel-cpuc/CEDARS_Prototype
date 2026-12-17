'use client';

/**
 * Home thumbnails for Against plan, Measure mix and Sites served: thin bars,
 * no controls. Each asks for the same data as the full chart's default view
 * (same query key), so the pop-out opens on cached data.
 */

import { AgainstPlan } from '@/components/home/against-plan';
import { SERIES, type BulletRow } from '@/components/home/bars';
import { Failed } from '@/components/home/controls';
import { MeasureMix, SitesServed } from '@/components/home/mix-sites';
import { Popout } from '@/components/home/popout';
import { Skeleton } from '@/components/ui/skeleton';
import { usd } from '@/lib/cedars-meta';
import { getJson } from '@/lib/use-meta';
import { useQuery } from '@tanstack/react-query';
import { Layers, MapPin, Target } from 'lucide-react';

const sum = (r: Record<string, number>, keys: string[]) => keys.reduce((a, k) => a + (r[k] ?? 0), 0);
const W = (x: number, mx: number) => `${Math.max(0, Math.min(100, (x / mx) * 100)).toFixed(1)}%`;
const icon = 'h-4 w-4';

/** Programs and Claims, on the same year and PA (it has no "All years"). */
export function programsHref(year: string, pa: string) {
  const q = new URLSearchParams();
  if (year !== 'All') q.set('year', year);
  if (pa !== 'All') q.set('pa', pa);
  const s = q.toString();
  return s ? `/programs?${s}` : '/programs';
}

function MiniLoading({ rows = 5 }: { rows?: number }) {
  return (
    <div className="grid gap-1.5 py-0.5" role="status" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-2.5" style={{ width: `${90 - i * 12}%` }} />
      ))}
    </div>
  );
}

/**
 * One thin row: label, bar (stacked when there are several parts), short value.
 * `above` puts the label over the bar, for long names (measure types, programs).
 */
function MiniRow({
  label,
  parts,
  mx,
  value,
  tgt,
  title,
  above = false,
}: {
  label: string;
  parts: number[];
  mx: number;
  value: string;
  tgt?: number | null;
  title: string;
  above?: boolean;
}) {
  const t = parts.reduce((a, b) => a + b, 0);
  return (
    <div
      className={`grid items-center text-[11px] leading-4 ${above ? 'grid-cols-[minmax(0,1fr)_auto] gap-x-1.5' : 'grid-cols-[minmax(0,38%)_minmax(0,1fr)_auto] gap-1.5'}`}
      title={title}
    >
      <span className={`truncate text-muted-foreground ${above ? 'col-span-2' : ''}`}>{label}</span>
      <span className="relative h-2 rounded-sm bg-zone">
        <span className="absolute inset-y-0 left-0 flex overflow-hidden rounded-sm animate-grow-x" style={{ width: W(t, mx) }}>
          {parts.map((p, j) => (p > 0 ? <i key={j} style={{ flex: p, background: SERIES[j % SERIES.length] }} /> : null))}
        </span>
        {tgt ? <i className="absolute -inset-y-0.5 w-0.5 rounded bg-foreground" style={{ left: W(tgt, mx) }} /> : null}
      </span>
      <span className="font-semibold tabular-nums text-heading">{value}</span>
    </div>
  );
}

type Side = { rows: BulletRow[]; keys: string[] };
type Plan = { tsb: Side; spend: Side };

function PlanSide({ s, label }: { s: Side; label: string }) {
  const rows = s.rows.slice(0, 6);
  // Scaled to the largest target (or value), so the tick reads as "100%".
  const mx = Math.max(1, ...rows.map((r) => Math.max(sum(r.v, s.keys), r.tgt ?? 0)));
  return (
    <div className="min-w-0">
      <div className="mb-1 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="grid gap-1">
        {rows.map((r) => {
          const t = sum(r.v, s.keys);
          return (
            <MiniRow
              key={r.label}
              label={r.label}
              parts={[t]}
              mx={mx}
              tgt={r.tgt}
              value={r.tgt ? `${Math.round((t / r.tgt) * 100)}%` : usd(t)}
              title={`${r.label}: ${usd(t)}${r.tgt ? ` of ${usd(r.tgt)}` : ''}`}
            />
          );
        })}
      </div>
    </div>
  );
}

export function MiniAgainstPlan({ year, pa }: { year: string; pa: string }) {
  // Same key and defaults as AgainstPlan (bars by PA, Sector / Cost type stacks).
  const { data, isPending, error } = useQuery({
    queryKey: ['plan', year, pa, 'PA', 'Sector', 'Cost type'],
    queryFn: () => getJson<Plan>(`/api/home/plan?year=${year}&pa=${pa}&bar=PA&stk=Sector&stk2=${encodeURIComponent('Cost type')}`),
  });
  return (
    <Popout
      title="Against plan"
      icon={<Target className={icon} aria-hidden="true" />}
      href={programsHref(year, pa)}
      hrefLabel="Open Programs and Claims"
      full={<AgainstPlan year={year} pa={pa} />}
    >
      {error ? (
        <Failed error={error} />
      ) : isPending ? (
        <MiniLoading rows={6} />
      ) : (
        <div className="grid grid-cols-2 gap-3">
          <PlanSide s={data.tsb} label="TSB" />
          <PlanSide s={data.spend} label="Spend" />
        </div>
      )}
    </Popout>
  );
}

type Mix = { keys: string[]; rows: { label: string; v: Record<string, number> }[] };

export function MiniMeasureMix({ year, pa }: { year: string; pa: string }) {
  // Same key as MeasureMix's default view (by measure type, no program).
  const { data, isPending, error } = useQuery({
    queryKey: ['mix', year, pa, 'Measure type', ''],
    queryFn: () => getJson<Mix>(`/api/home/mix?year=${year}&pa=${pa}&by=${encodeURIComponent('Measure type')}`),
  });
  const rows = data?.rows.slice(0, 4) ?? [];
  const mx = Math.max(1, ...rows.map((r) => sum(r.v, data!.keys)));
  return (
    <Popout
      title="Measure mix"
      icon={<Layers className={icon} aria-hidden="true" />}
      href={programsHref(year, pa)}
      hrefLabel="Open Programs and Claims"
      full={<MeasureMix year={year} pa={pa} />}
      wide={false}
    >
      {error ? (
        <Failed error={error} />
      ) : isPending ? (
        <MiniLoading rows={4} />
      ) : (
        <div className="grid gap-1">
          {rows.map((r) => {
            const t = sum(r.v, data.keys);
            return (
              <MiniRow
                key={r.label}
                label={r.label}
                parts={data.keys.map((k) => r.v[k] ?? 0)}
                above
                mx={mx}
                value={usd(t)}
                title={`${r.label}: ${usd(t)}\n${data.keys.map((k) => `${k}: ${usd(r.v[k] ?? 0)}`).join('\n')}`}
              />
            );
          })}
        </div>
      )}
    </Popout>
  );
}

type Sites = { rows: { label: string; v: number; incentives: number }[] };

export function MiniSitesServed({ year, pa }: { year: string; pa: string }) {
  // Same key as SitesServed's default view (by program, site counts).
  const { data, isPending, error } = useQuery({
    queryKey: ['sites', year, pa, 'Program', 'n', ''],
    queryFn: () => getJson<Sites>(`/api/home/sites?year=${year}&pa=${pa}&by=Program&m=n`),
  });
  const rows = data?.rows.slice(0, 4) ?? [];
  const mx = Math.max(1, ...rows.map((r) => r.v));
  const count = (v: number) => (v >= 1e4 ? `${Math.round(v / 1e3)}k` : Math.round(v).toLocaleString('en-US'));
  return (
    <Popout
      title="Sites served"
      icon={<MapPin className={icon} aria-hidden="true" />}
      href={programsHref(year, pa)}
      hrefLabel="Open Programs and Claims"
      full={<SitesServed year={year} pa={pa} />}
      wide={false}
    >
      {error ? (
        <Failed error={error} />
      ) : isPending ? (
        <MiniLoading rows={4} />
      ) : (
        <div className="grid gap-1">
          {rows.map((r) => (
            <MiniRow
              key={r.label}
              label={r.label}
              parts={[r.v]}
              mx={mx}
              value={count(r.v)}
              above
              title={`${r.label}: ${Math.round(r.v).toLocaleString('en-US')} sites · ${usd(r.incentives)} incentives`}
            />
          ))}
        </div>
      )}
    </Popout>
  );
}
