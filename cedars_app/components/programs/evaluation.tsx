'use client';

/**
 * Evaluation results for a program year: claimed against evaluated TSB by
 * program, from the ex post results published on the Evaluation page. Until a
 * result covers a program, its evaluated columns stay empty.
 */

import { Card, Empty } from '@/components/home/controls';
import { useProgramEval } from '@/components/eval/api';
import { progLabel } from '@/components/programs/overview';
import type { ViewProps } from '@/components/programs/programs-view';
import { ratio, usd } from '@/lib/cedars-meta';
import { isoToday, shortDate } from '@/lib/programs-calendar';
import Link from 'next/link';
import { useMemo, useState } from 'react';

export function EvaluationTab({ v, set, programs, program }: ViewProps) {
  const [all, setAll] = useState(false);
  const { data: ev } = useProgramEval(v.year, v.pa);
  const E = useMemo(() => new Map((ev?.programs ?? []).map((p) => [`${p.pa}|${p.id}`, p])), [ev]);
  const rows = (program ? [program] : programs).filter((p) => p.claims > 0).sort((a, b) => b.tsb - a.tsb);
  const shown = all ? rows : rows.slice(0, 25);
  const mx = Math.max(1, ...rows.map((r) => r.tsb));
  const tsb = rows.reduce((a, p) => a + p.tsb, 0);
  const evaluated = rows.filter((p) => E.get(`${p.pa}|${p.id}`)?.evaluated);
  const evTsb = rows.reduce((a, p) => a + (E.get(`${p.pa}|${p.id}`)?.evTsb ?? p.tsb), 0);
  const due = `${v.year + 1}-10-20`;
  return (
    <Card>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[22px] font-bold">Claimed and evaluated TSB, PY{v.year}</h2>
        <div className="leg !m-0">
          <span>
            <i style={{ background: 'var(--border)' }} />
            Claimed
          </span>
          <span>
            <i style={{ background: 'var(--pnav)' }} />
            Evaluated
          </span>
          <Link href={`/evaluation?tab=res&y=${v.year}`} className="ptag text-link">
            Open Evaluation
          </Link>
        </div>
      </div>
      {evaluated.length ? (
        <p className="mb-3 rounded-lg border bg-zone2 px-3 py-2 text-sm">
          Ex post results cover <b>{evaluated.length}</b> of {rows.length} programs in view. Evaluated TSB <b>{usd(evTsb)}</b> against{' '}
          <b>{usd(tsb)}</b> claimed (realization rate {ratio(tsb ? evTsb / tsb : null)}). Programs without a result keep their claimed values.
        </p>
      ) : (
        <p className="mb-3 rounded-lg border bg-zone2 px-3 py-2 text-sm">
          No ex post results for PY{v.year} are published yet (they {due < isoToday() ? 'were' : 'are'} due {shortDate(due)}). Until they
          are, the evaluated columns stay empty. Claimed TSB in view: <b>{usd(tsb)}</b>.
        </p>
      )}
      {!rows.length ? (
        <Empty>No claims for this year yet.</Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className="ptab">
            <thead>
              <tr>
                <th>Program</th>
                <th>Claimed vs evaluated TSB</th>
                <th className="n">Claimed</th>
                <th className="n">Evaluated</th>
                <th className="n">Realization</th>
                <th className="n">TRC claimed</th>
                <th className="n">TRC evaluated</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((p) => {
                const e = E.get(`${p.pa}|${p.id}`);
                const has = !!e?.evaluated;
                return (
                  <tr key={`${p.pa}|${p.id}`} data-click="" tabIndex={0} onClick={() => set({ prg: p.id, tab: 'overview' })}>
                    <td className="pname">
                      <div className="font-semibold">{progLabel(p, v.pa)}</div>
                      <div className="font-mono text-[12px] text-muted-foreground">{p.id}</div>
                    </td>
                    <td>
                      <span className="cev">
                        <i style={{ width: `${((Math.max(0, p.tsb) / mx) * 100).toFixed(1)}%` }} />
                        {has && <b style={{ width: `${((Math.max(0, e.evTsb) / mx) * 100).toFixed(1)}%` }} />}
                      </span>
                    </td>
                    <td className="n">{usd(p.tsb)}</td>
                    <td className={`n ${has ? '' : 'text-muted-foreground'}`}>{has ? usd(e.evTsb) : '–'}</td>
                    <td className={`n ${has ? '' : 'text-muted-foreground'}`}>{has && e.tsb ? ratio(e.evTsb / e.tsb) : '–'}</td>
                    <td className={`n ${p.trc !== null && p.trc < 1 ? 'hot' : ''}`}>{ratio(p.trc)}</td>
                    <td className={`n ${has ? '' : 'text-muted-foreground'}`}>{has && e.trcCost ? ratio(e.evCeb / e.trcCost) : '–'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > shown.length && (
        <button type="button" className="mt-2 text-sm font-semibold text-link underline" onClick={() => setAll(true)}>
          Show all {rows.length.toLocaleString('en-US')} programs
        </button>
      )}
    </Card>
  );
}
