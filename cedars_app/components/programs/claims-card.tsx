'use client';

/** One program's claims in the program year: search, quarter, and the record popup. */

import { Card, Empty, Failed, Loading, Sel } from '@/components/home/controls';
import { useClaims } from '@/components/programs/api';
import { ClaimDialog } from '@/components/programs/claim-dialog';
import { paShort, usd } from '@/lib/cedars-meta';
import type { ProgramRow } from '@/lib/programs-types';
import { useState } from 'react';

const ACTION_WORD: Record<string, string> = { AMEND: 'amended', WITHDRAW: 'withdrawn', RESTORE: 'restored', UPLOAD: 'uploaded' };

export function ClaimsCard({ program, year }: { program: ProgramRow; year: number }) {
  const [quarter, setQuarter] = useState('All');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(20);
  const [open, setOpen] = useState<string | null>(null);
  const { data, isPending, error, isFetching } = useClaims({ pa: program.pa, prg: program.id, year, quarter, q, limit });
  return (
    <Card className="mt-4">
      <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-[22px] font-bold">Claims · PY{year}</h2>
          <p className="text-[13px] text-muted-foreground">
            {paShort(program.pa)} {program.name} <span className="font-mono">{program.id}</span>. Open a claim to see every field, amend or withdraw it.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label htmlFor="poQ" className="grid gap-1 text-sm text-muted-foreground">
            Search
            <input
              id="poQ"
              type="search"
              value={text}
              placeholder="Claim ID, measure, CZ, building"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && setQ(text)}
              onBlur={() => setQ(text)}
              className="min-h-11 w-[min(260px,70vw)] rounded-lg border bg-background px-2.5 text-[15px] text-foreground"
            />
          </label>
          <Sel id="poQQ" label="Quarter" value={quarter} options={['All', ...(data?.quarters ?? [])]} onChange={setQuarter} />
        </div>
      </div>
      {error ? (
        <Failed error={error} />
      ) : isPending ? (
        <Loading rows={6} />
      ) : !data.claims.length ? (
        <Empty>{q || quarter !== 'All' ? 'No claims match.' : 'No claims for this program in this year yet.'}</Empty>
      ) : (
        <div className={`overflow-x-auto ${isFetching ? 'opacity-70' : ''}`}>
          <table className="ptab">
            <thead>
              <tr>
                <th>Claim</th>
                <th>Quarter</th>
                <th>Measure</th>
                <th>Building</th>
                <th>CZ</th>
                <th className="n">Units</th>
                <th className="n">Incentive</th>
                <th className="n">TSB</th>
                <th>Last change</th>
              </tr>
            </thead>
            <tbody>
              {data.claims.map((c) => (
                <tr key={c.id} data-click="" tabIndex={0} onClick={() => setOpen(c.id)} onKeyDown={(e) => e.key === 'Enter' && setOpen(c.id)}>
                  <td className="font-mono text-[13px] font-semibold">{c.id}</td>
                  <td>{c.quarter}</td>
                  <td className="max-w-[340px] truncate" title={c.measure ?? ''}>
                    {c.measure ?? '–'}
                  </td>
                  <td>{c.building ?? '–'}</td>
                  <td>{c.cz ?? '–'}</td>
                  <td className="n">{c.units.toLocaleString('en-US', { maximumFractionDigits: 2 })}</td>
                  <td className="n">{usd(c.incentive)}</td>
                  <td className="n">{usd(c.tsb)}</td>
                  <td className="text-[13px]">
                    {c.lastChange ? (
                      <>
                        {c.lastChange.at.slice(0, 10)} <span className="text-muted-foreground">{ACTION_WORD[c.lastChange.action] ?? c.lastChange.action.toLowerCase()}</span>
                      </>
                    ) : (
                      <span className="text-muted-foreground">as filed</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && (
        <p className="mt-2 text-[13px] text-muted-foreground">
          {data.total.toLocaleString('en-US')} claims
          {data.total > data.claims.length && (
            <>
              {' '}
              · showing {data.claims.length}.{' '}
              {limit < 500 && (
                <button type="button" className="font-semibold text-link underline" onClick={() => setLimit(500)}>
                  Show 500
                </button>
              )}
            </>
          )}
        </p>
      )}
      {data?.withdrawn.length ? (
        <details className="mt-3">
          <summary className="cursor-pointer text-sm font-semibold">{data.withdrawn.length} withdrawn claim(s)</summary>
          <ul className="mt-2 grid gap-1 text-sm">
            {data.withdrawn.map((w) => (
              <li key={w.id}>
                <button type="button" className="font-mono text-link underline" onClick={() => setOpen(w.id)}>
                  {w.id}
                </button>{' '}
                {w.quarter} · {w.measure ?? '–'} <span className="text-muted-foreground">withdrawn {w.at?.slice(0, 10)}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <ClaimDialog id={open} onClose={() => setOpen(null)} />
    </Card>
  );
}
