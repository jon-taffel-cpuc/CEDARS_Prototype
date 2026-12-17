'use client';

import { BarRows, Legend, StackRows } from '@/components/home/bars';
import { Card, Empty, Failed, Loading, Seg, Sel } from '@/components/home/controls';
import { usd } from '@/lib/cedars-meta';
import { getJson } from '@/lib/use-meta';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';

type Mix = { keys: string[]; rows: { label: string; v: Record<string, number> }[]; total: number };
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
      {error ? (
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
              : m === 'd'
                ? 'Incentives paid: rebates, incentives to others and direct install.'
                : 'Electric plus gas bill reduction as claimed (CEDARS BILL_REDUCTION_ELECTRIC and _GAS).'}
          </p>
        </div>
      )}
    </Card>
  );
}
