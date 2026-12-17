'use client';

import type { Status, Version } from '@/components/bp/api';
import { MILESTONES, PERIODS, type Period } from '@/lib/bp-calc';
import { PAS } from '@/lib/cedars-meta';

export const fmtD = (d: string) => {
  const D = new Date(`${d.slice(0, 10)}T12:00:00`);
  return `${D.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ’${String(D.getFullYear()).slice(2)}`;
};

/** Navy hero: title, PA and version pickers, status, the two periods and the milestone track. */
export function Hero({
  pa,
  onPa,
  versions,
  versionKey,
  onVersion,
  status,
  filedAt,
  period,
  onPeriod,
}: {
  pa: string;
  onPa: (pa: string) => void;
  versions: Version[] | null;
  versionKey: string;
  onVersion: (k: string) => void;
  status: Status | null;
  filedAt: string | null;
  period: Period;
  onPeriod: (p: Period) => void;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const next = MILESTONES.findIndex((m) => m.date > today);
  const done = (i: number) =>
    status ? i === 0 || (i === 1 && status !== 'Draft') || (i === 2 && status === 'Approved') : i === 0;
  const opts = versions?.length ? versions : [{ key: 'main', name: 'Application' } as Version];
  return (
    <div className="bphero animate-rise">
      <div className="bph1">
        <div>
          <div className="bpk">Business plan · 8-year cycle</div>
          <h1>Business plans</h1>
          <p>
            Build the 2028–2035 portfolio program by program. Enter each measure&rsquo;s values (eTRM import comes
            once the API is connected), and the results recalculate with every change.
          </p>
        </div>
        <div className="bpctl">
          <label htmlFor="bvPa" className="grid gap-1 text-sm">
            Program administrator
            <select id="bvPa" className="min-h-11 rounded-lg border px-2.5 text-[15px]" value={pa} onChange={(e) => onPa(e.target.value)}>
              <option value="All">All PAs</option>
              {PAS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.short}
                </option>
              ))}
            </select>
          </label>
          {pa !== 'All' && (
            <>
              <label htmlFor="bvBr" className="grid gap-1 text-sm">
                Version
                <select id="bvBr" className="min-h-11 rounded-lg border px-2.5 text-[15px]" value={versionKey} onChange={(e) => onVersion(e.target.value)}>
                  {opts.map((v) => (
                    <option key={v.key} value={v.key}>
                      {v.name}
                      {v.key === 'main' && status && status !== 'Draft' ? ' (filed)' : v.key !== 'main' ? ' (branch)' : ''}
                    </option>
                  ))}
                </select>
              </label>
              {status && <span className={`bpst ${status}`}>{status === 'Filed' && filedAt ? `Filed ${fmtD(filedAt)}` : status}</span>}
            </>
          )}
        </div>
      </div>
      <div className="bpcy">
        <div className="bpper" role="group" aria-label="Period">
          {(['p1', 'p2'] as const).map((k) => (
            <button key={k} type="button" className="bpp" aria-pressed={period === k || period === 'all'} onClick={() => onPeriod(k)}>
              <b>{PERIODS[k].label}</b>
              <span>
                {PERIODS[k].years}
                {k === 'p2' ? ' · mid-cycle adjustment' : ''}
              </span>
              <span className="yrs">
                {Array.from({ length: 4 }, (_, i) => PERIODS[k].first + i).map((y) => (
                  <i key={y}>{y}</i>
                ))}
              </span>
            </button>
          ))}
          <button type="button" className="bpp all" aria-pressed={period === 'all'} onClick={() => onPeriod('all')}>
            <b>Full cycle</b>
            <span>8 years</span>
          </button>
        </div>
        <ol className="bpmile" aria-label="Cycle milestones (illustrative dates)">
          {MILESTONES.map((m, i) => (
            <li key={m.key} className={`${done(i) ? 'done' : ''} ${i === next ? 'tdy' : ''}`} title={`${m.label}: ${m.detail} · ${fmtD(m.date)}`}>
              <b />
              <span>{m.label}</span>
              <small>{fmtD(m.date)}</small>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
