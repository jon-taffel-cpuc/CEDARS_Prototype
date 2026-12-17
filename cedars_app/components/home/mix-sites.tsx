'use client';

import { BarRows, Legend, SERIES, StackRows } from '@/components/home/bars';
import { Card, Empty, Failed, Loading, Seg, Sel } from '@/components/home/controls';
import { usd } from '@/lib/cedars-meta';
import { getJson } from '@/lib/use-meta';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';

type Mix = { keys: string[]; rows: { label: string; v: Record<string, number> }[]; total: number };
type SiteDist = {
  binsPerDecade: number;
  groups: { label: string; sites: number; total: number; median: number; bins: [number, number][] }[];
};
type Sites = { rows: { label: string; v: number; sites: number; incentives: number }[]; total: number; m: string };

/** Optional program filter, as "&prg=<id>" on the request. */
const prgQs = (prg?: string) => (prg ? `&prg=${encodeURIComponent(prg)}` : '');

export function MeasureMix({ year, pa, prg }: { year: string; pa: string; prg?: string }) {
  const [by, setBy] = useState<'Measure type' | 'Measure'>('Measure type');
  const { data, isPending, error, isFetching } = useQuery({
    queryKey: ['mix', year, pa, by, prg ?? ''],
    queryFn: () => getJson<Mix>(`/api/home/mix?year=${year}&pa=${pa}&by=${encodeURIComponent(by)}${prgQs(prg)}`),
    placeholderData: keepPreviousData,
  });
  return (
    <Card>
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[22px] font-bold">Measure mix</h2>
        <Sel id="hMix" label="By" inline value={by} options={['Measure type', 'Measure'] as const} onChange={setBy} />
      </div>
      {error ? (
        <Failed error={error} />
      ) : isPending ? (
        <Loading rows={8} />
      ) : !data.rows.length ? (
        <Empty>No spending for this selection.</Empty>
      ) : (
        <div className={isFetching ? 'opacity-70' : ''}>
          <StackRows rows={data.rows} keys={data.keys} />
          <Legend keys={data.keys} />
          {data.total > data.rows.length && (
            <p className="text-[13px] text-muted-foreground">
              Top {data.rows.length} of {data.total.toLocaleString('en-US')}, by spending.
              {by === 'Measure type' && ' Measure types follow the EE Ops measure-group rules.'}
            </p>
          )}
        </div>
      )}
    </Card>
  );
}

export function SitesServed({ year, pa, prg }: { year: string; pa: string; prg?: string }) {
  const [by, setBy] = useState<'Program' | 'PA' | 'Sector' | 'Measure'>(prg ? 'Measure' : 'Program');
  const [m, setM] = useState<'n' | 'd' | 'b'>('n');
  const { data, isPending, error, isFetching } = useQuery({
    queryKey: ['sites', year, pa, by, m, prg ?? ''],
    queryFn: () => getJson<Sites>(`/api/home/sites?year=${year}&pa=${pa}&by=${by}&m=${m}${prgQs(prg)}`),
    placeholderData: keepPreviousData,
    enabled: m !== 'b',
  });
  const dist = useQuery({
    queryKey: ['sitesDist', year, pa, by, prg ?? ''],
    queryFn: () => getJson<SiteDist>(`/api/home/sites/dist?year=${year}&pa=${pa}&by=${by}${prgQs(prg)}`),
    placeholderData: keepPreviousData,
    enabled: m === 'b',
  });
  const fmt = m === 'n' ? (v: number) => Math.round(v).toLocaleString('en-US') : usd;
  return (
    <Card>
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[22px] font-bold">Sites served</h2>
        <div className="flex flex-wrap items-center gap-2">
          <Sel
            id="hSite"
            label="By"
            inline
            value={by}
            options={[['Program', 'Program'], ['PA', 'PA'], ['Sector', 'Sector'], ['Measure', 'Measure type']] as const}
            onChange={setBy}
          />
          <Seg
            label="Show"
            value={m}
            options={[
              ['n', 'Count'],
              ['d', 'Dollars'],
              ['b', 'Bill savings'],
            ]}
            onChange={setM}
          />
        </div>
      </div>
      {m === 'b' ? (
        dist.error ? (
          <Failed error={dist.error} />
        ) : dist.isPending ? (
          <Loading rows={8} />
        ) : !dist.data.groups.length ? (
          <Empty>No bill savings for this selection.</Empty>
        ) : (
          <div className={dist.isFetching ? 'opacity-70' : ''}>
            <Mountains d={dist.data} />
            <p className="mt-2 text-[13px] text-muted-foreground">
              How bill savings are spread across sites: each site&apos;s claimed electric plus gas bill reduction (CEDARS BILL_REDUCTION_ELECTRIC
              and _GAS), smoothed on a log scale. Peak height is the share of that group&apos;s sites; the tick marks each median.
            </p>
          </div>
        )
      ) : error ? (
        <Failed error={error} />
      ) : isPending ? (
        <Loading rows={8} />
      ) : !data.rows.length ? (
        <Empty>No sites for this selection.</Empty>
      ) : (
        <div className={isFetching ? 'opacity-70' : ''}>
          <BarRows
            rows={data.rows.map((r) => ({
              label: r.label,
              v: r.v,
              sub: m === 'n' ? `${usd(r.incentives)} incentives` : `${Math.round(r.sites).toLocaleString('en-US')} sites`,
            }))}
            fmt={fmt}
          />
          <p className="mt-2 text-[13px] text-muted-foreground">
            {data.total > data.rows.length ? `Top ${data.rows.length} of ${data.total.toLocaleString('en-US')}. ` : ''}
            {m === 'n'
              ? 'Distinct site IDs on claims (HyperLogLog estimate, so a site counts once across programs).'
              : 'Incentives paid: rebates, incentives to others and direct install.'}
          </p>
        </div>
      )}
    </Card>
  );
}

/* ------------------------------------------------- bill savings mountains */

/** Smooth a log-binned histogram (Gaussian kernel, sigma in bins) onto a dense grid. */
function smooth(bins: [number, number][], lo: number, hi: number, step: number, sigma = 1.3): number[] {
  const out: number[] = [];
  for (let x = lo; x <= hi + 1e-9; x += step) {
    let s = 0;
    for (const [k, c] of bins) {
      const d = (x - (k + 0.5)) / sigma;
      s += c * Math.exp(-0.5 * d * d);
    }
    out.push(s);
  }
  return out;
}

/** Catmull-Rom through the points, as cubic Beziers: a soft ridge line. */
function curve(pts: [number, number][]): string {
  if (pts.length < 2) return '';
  let d = `M${pts[0][0]},${pts[0][1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const [p0, p1, p2, p3] = [pts[i - 1] ?? pts[i], pts[i], pts[i + 1], pts[i + 2] ?? pts[i + 1]];
    d += ` C${p1[0] + (p2[0] - p0[0]) / 6},${p1[1] + (p2[1] - p0[1]) / 6} ${p2[0] - (p3[0] - p1[0]) / 6},${p2[1] - (p3[1] - p1[1]) / 6} ${p2[0]},${p2[1]}`;
  }
  return d;
}

const money = (v: number) =>
  v >= 1e6 ? `$${v / 1e6}M` : v >= 1e3 ? `$${v / 1e3}k` : v >= 1 ? `$${v}` : `$${v.toFixed(v >= 0.1 ? 1 : 2)}`;

function Mountains({ d }: { d: SiteDist }) {
  const uid = useId().replace(/:/g, '');
  const W = 560, H = 210, padL = 8, padR = 8, padT = 12, padB = 26;
  const bpd = d.binsPerDecade;
  const ks = d.groups.flatMap((g) => g.bins.map(([k]) => k));
  const lo = Math.floor(Math.min(...ks) / bpd) * bpd;
  const hi = Math.ceil((Math.max(...ks) + 1) / bpd) * bpd;
  const step = 0.25;
  // Each curve is scaled to its group's site count so shapes compare as shares.
  const series = d.groups.map((g, i) => {
    const ys = smooth(g.bins, lo, hi, step).map((v) => v / Math.max(1, g.sites));
    return { g, ys, c: g.label === 'Other' ? 'var(--muted-foreground)' : SERIES[i % SERIES.length] };
  });
  const top = Math.max(...series.flatMap((s) => s.ys), 1e-9);
  const X = (k: number) => padL + ((k - lo) / (hi - lo)) * (W - padL - padR);
  const Y = (v: number) => H - padB - (v / top) * (H - padT - padB);
  const base = H - padB;
  const decades = [];
  for (let e = lo / bpd; e <= hi / bpd; e++) decades.push(e);
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img" aria-label="Distribution of bill savings per site">
        <defs>
          {series.map((s, i) => (
            <linearGradient key={i} id={`${uid}m${i}`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor={s.c} stopOpacity="0.55" />
              <stop offset="100%" stopColor={s.c} stopOpacity="0.06" />
            </linearGradient>
          ))}
        </defs>
        {decades.map((e) => (
          <g key={e}>
            <line x1={X(e * bpd)} x2={X(e * bpd)} y1={padT} y2={base} stroke="var(--border)" strokeDasharray="2 4" />
            <text x={X(e * bpd)} y={H - 8} textAnchor="middle" fontSize="11" fill="var(--muted-foreground)">
              {money(10 ** e)}
            </text>
          </g>
        ))}
        {/* back to front: largest group behind */}
        {[...series].reverse().map((s) => {
          const i = series.indexOf(s);
          const pts = s.ys.map((v, j) => [X(lo + j * step), Y(v)] as [number, number]);
          const line = curve(pts);
          const mk = Math.log10(Math.max(s.g.median, 1e-9)) * bpd;
          return (
            <g key={s.g.label}>
              <title>{`${s.g.label}\n${Math.round(s.g.sites).toLocaleString('en-US')} sites · median ${usdShort(s.g.median)} · total ${usdShort(s.g.total)}`}</title>
              <path d={`${line} L${X(hi)},${base} L${X(lo)},${base} Z`} fill={`url(#${uid}m${i})`} />
              <path d={line} fill="none" stroke={s.c} strokeWidth="1.8" strokeLinejoin="round" />
              {mk >= lo && mk <= hi && <line x1={X(mk)} x2={X(mk)} y1={base} y2={base - 7} stroke={s.c} strokeWidth="2.5" strokeLinecap="round" />}
            </g>
          );
        })}
        <line x1={padL} x2={W - padR} y1={base} y2={base} stroke="var(--border)" />
      </svg>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
        {series.map((s) => (
          <span key={s.g.label} className="inline-flex items-center gap-1.5">
            <i className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: s.c }} />
            <span className="font-semibold">{s.g.label}</span>
            <span className="text-muted-foreground">
              {Math.round(s.g.sites).toLocaleString('en-US')} sites · median {usdShort(s.g.median)}
            </span>
          </span>
        ))}
      </div>
    </div>
  );
}

const usdShort = (v: number) => (v >= 1000 ? usd(v) : `$${v.toFixed(v >= 10 ? 0 : 2)}`);
