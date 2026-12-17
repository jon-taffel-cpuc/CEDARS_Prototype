'use client';

/**
 * Annual report: the program year per program (TSB, spending, budget, TRC,
 * PAC, net savings), downloadable, and the PA totals reconciled to the filed
 * CEDARS claim summaries. A draft until all four quarters are loaded.
 */

import { Card, Empty, Failed, Loading } from '@/components/home/controls';
import { useChecks } from '@/components/programs/api';
import { progLabel } from '@/components/programs/overview';
import type { ViewProps } from '@/components/programs/programs-view';
import { toCsv } from '@/lib/claims-csv';
import { paShort, ratio, usd } from '@/lib/cedars-meta';
import type { PaPlan, ProgramRow } from '@/lib/programs-types';
import { useState } from 'react';

const fm = (v: number) => Math.round(v).toLocaleString('en-US');
const budgetOf = (p: ProgramRow): [number | null, string] =>
  p.pyBudget !== null ? [p.pyBudget, 'PY'] : p.cycleBudget !== null ? [p.cycleBudget, '2024–27'] : [null, ''];

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const CHECK_CLS: Record<string, string> = { MATCH: 'ok', CLOSE: 'ok', OFF: 'bad', NO_STEP: 'bad', PARTIAL: 'warn' };

export function AnnualTab({ v, set, programs, program, cal, plan }: ViewProps & { plan: PaPlan[] }) {
  const [all, setAll] = useState(false);
  const rows = (program ? [program] : programs).filter((p) => p.claims > 0);
  const complete = ['Q1', 'Q2', 'Q3', 'Q4'].every((q) => cal.loaded.includes(`${v.year}${q}`));
  const quarters = ['Q1', 'Q2', 'Q3', 'Q4'].filter((q) => cal.loaded.includes(`${v.year}${q}`));
  const shown = all ? rows : rows.slice(0, 30);
  const tot = (f: (p: ProgramRow) => number) => rows.reduce((a, p) => a + f(p), 0);
  const csv = () =>
    download(
      `annual_report_PY${v.year}${v.pa === 'All' ? '' : `_${v.pa}`}.csv`,
      toCsv(
        ['PA', 'Program ID', 'Program', 'Sector', 'Segment', 'TSB', 'Spending', 'Incentives', 'Budget', 'Budget basis', 'TRC', 'PAC', 'Net kWh', 'Net therms', 'Claims'],
        rows.map((p) => {
          const [b, basis] = budgetOf(p);
          return [p.pa, p.id, p.name, p.sector, p.segment, p.tsb.toFixed(2), p.spend.toFixed(2), p.incentives.toFixed(2), b?.toFixed(2) ?? '', basis, p.trc?.toFixed(3) ?? '', p.pac?.toFixed(3) ?? '', p.netKwh.toFixed(0), p.netTherm.toFixed(0), p.claims];
        }),
      ),
    );
  return (
    <div>
      <p className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        {complete ? (
          <span className="ptag ok">Full year on file</span>
        ) : (
          <span className="ptag warn">Draft from data on file</span>
        )}
        <span className="text-muted-foreground">
          PY{v.year}: {quarters.length ? `${quarters.join(', ')} loaded` : 'no quarters loaded yet'}. The annual report is due {`May 1 ’${String(v.year + 1).slice(2)}`}.
        </span>
      </p>
      <Card>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[22px] font-bold">By program</h2>
          <button type="button" disabled={!rows.length} onClick={csv} className="min-h-9 rounded-lg border px-3 text-sm font-semibold disabled:opacity-50">
            Download report table
          </button>
        </div>
        {!rows.length ? (
          <Empty>No claims for PY{v.year} yet.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="ptab">
              <thead>
                <tr>
                  <th>Program</th>
                  <th className="n">TSB</th>
                  <th className="n">Spending</th>
                  <th className="n">Budget</th>
                  <th className="n">TRC</th>
                  <th className="n">PAC</th>
                  <th className="n">Net MWh</th>
                  <th className="n">Net therms</th>
                  <th className="n">Claims</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((p) => {
                  const [b, basis] = budgetOf(p);
                  return (
                    <tr key={`${p.pa}|${p.id}`} data-click="" tabIndex={0} onClick={() => set({ prg: p.id, tab: 'overview' })}>
                      <td className="pname">
                        <div className="font-semibold">{progLabel(p, v.pa)}</div>
                        <div className="font-mono text-[12px] text-muted-foreground">{p.id}</div>
                      </td>
                      <td className="n">{usd(p.tsb)}</td>
                      <td className="n">{usd(p.spend)}</td>
                      <td className="n">
                        {b !== null ? usd(b) : '–'}
                        {basis && <div className="text-[11px] text-muted-foreground">{basis}</div>}
                      </td>
                      <td className={`n ${p.trc !== null && p.trc < 1 ? 'hot' : ''}`}>{ratio(p.trc)}</td>
                      <td className="n">{ratio(p.pac)}</td>
                      <td className="n">{fm(p.netKwh / 1000)}</td>
                      <td className="n">{fm(p.netTherm)}</td>
                      <td className="n">{p.claims.toLocaleString('en-US')}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td>{rows.length.toLocaleString('en-US')} programs</td>
                  <td className="n">{usd(tot((p) => p.tsb))}</td>
                  <td className="n">{usd(tot((p) => p.spend))}</td>
                  <td className="n">
                    {program ? '' : usd(plan.reduce((a, x) => a + (x.budget ?? 0), 0))}
                    {!program && <div className="text-[11px] text-muted-foreground">PA budgets, PY{v.year}</div>}
                  </td>
                  <td className="n">{ratio(tot((p) => p.trcCost) ? tot((p) => p.benefits) / tot((p) => p.trcCost) : null)}</td>
                  <td className="n">{ratio(tot((p) => p.pacCost) ? tot((p) => p.benefits) / tot((p) => p.pacCost) : null)}</td>
                  <td className="n">{fm(tot((p) => p.netKwh) / 1000)}</td>
                  <td className="n">{fm(tot((p) => p.netTherm))}</td>
                  <td className="n">{tot((p) => p.claims).toLocaleString('en-US')}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        {rows.length > shown.length && (
          <button type="button" className="mt-2 text-sm font-semibold text-link underline" onClick={() => setAll(true)}>
            Show all {rows.length.toLocaleString('en-US')} programs
          </button>
        )}
        <p className="mt-2 text-[13px] text-muted-foreground">
          Budget: the program-year budget where one is filed (PY), else the 2024–2027 program budget. TSB and costs are 0 on claims excluded from
          cost-effectiveness, as in the filed summaries.
        </p>
      </Card>
      <Card className="mt-4">
        <Reconcile year={v.year} pa={program ? program.pa : v.pa} />
      </Card>
    </div>
  );
}

function Reconcile({ year, pa }: { year: number; pa: string }) {
  const { data, isPending, error } = useChecks(year, pa);
  const byPa = new Map<string, Record<string, { build: number | null; filed: number | null; status: string; note: string | null }>>();
  for (const c of data?.checks ?? []) (byPa.get(c.pa) ?? byPa.set(c.pa, {}).get(c.pa)!)[c.metric] = c;
  const M: [string, string, (x: number | null) => string][] = [
    ['TSB', 'TSB', usd],
    ['EXPENDITURE', 'Spending', usd],
    ['TRC', 'TRC', ratio],
    ['PAC', 'PAC', ratio],
  ];
  return (
    <>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[22px] font-bold">Reconciled to the filed summaries</h2>
        <span className="text-[13px] text-muted-foreground">Claims as loaded here against the CEDARS quarterly claim summaries, per PA.</span>
      </div>
      {error ? (
        <Failed error={error} />
      ) : isPending ? (
        <Loading rows={4} />
      ) : !byPa.size ? (
        <Empty>No checks for PY{year} yet.</Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className="ptab">
            <thead>
              <tr>
                <th>PA</th>
                {M.map(([, l]) => (
                  <th key={l} className="n">
                    {l} here / filed
                  </th>
                ))}
                <th>Basis</th>
              </tr>
            </thead>
            <tbody>
              {[...byPa.entries()].map(([p, m]) => (
                <tr key={p}>
                  <td className="font-semibold">{paShort(p)}</td>
                  {M.map(([k, , f]) => {
                    const c = m[k];
                    return (
                      <td key={k} className="n">
                        {c ? (
                          <>
                            {f(c.build)} / {f(c.filed)} <span className={`ptag ${CHECK_CLS[c.status] ?? ''}`}>{c.status === 'MATCH' ? '✓' : c.status.toLowerCase()}</span>
                          </>
                        ) : (
                          '–'
                        )}
                      </td>
                    );
                  })}
                  <td className="text-[12.5px] text-muted-foreground">{Object.values(m)[0]?.note ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
