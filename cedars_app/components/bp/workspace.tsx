'use client';

import { planAction, type PlanResp } from '@/components/bp/api';
import { ApplicationCard } from '@/components/bp/application';
import { BatchUpload } from '@/components/bp/batch';
import { PortfolioCharts, ProgramEditor, show } from '@/components/bp/editor';
import { BP_YEARS, PERIODS, calcPrograms, newProgram, portfolio, type Period, type PlanDoc, type Program, type Totals } from '@/lib/bp-calc';
import { paShort, ratio, usd } from '@/lib/cedars-meta';
import { formatRelative } from '@/lib/format';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';

const fm1 = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const fm0 = (v: number) => Math.round(v).toLocaleString('en-US');

/** ▲ / ▼ change since the last edit. */
function Delta({ a, b, f = (x: number) => x.toFixed(2) }: { a: number | null; b: number | null | undefined; f?: (x: number) => string }) {
  if (a === null || b === null || b === undefined || !Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a - b) < 0.005) return null;
  return <span className={`dl ${a > b ? 'up' : 'dn'}`}>{`${a > b ? '▲' : '▼'} ${f(Math.abs(a - b))}`}</span>;
}

const ACTION_LABEL: Record<string, string> = {
  CREATE: 'Draft started',
  SAVE: 'Saved',
  BRANCH: 'Branch created',
  PROMOTE: 'Branch made the application',
  FILE: 'Application filed',
  DECIDE: 'CPUC decision recorded',
  REOPEN: 'Returned to draft',
  RUN: 'CET run saved',
  DELETE: 'Branch removed',
};

export function Workspace({
  plan,
  versionKey,
  onVersion,
  period,
  onDirty,
}: {
  plan: PlanResp;
  versionKey: string;
  onVersion: (k: string) => void;
  period: Period;
  onDirty: (d: boolean) => void;
}) {
  const qc = useQueryClient();
  const version = plan.versions.find((v) => v.key === versionKey) ?? plan.versions.find((v) => v.key === 'main');
  const isNew = !plan.versions.length;
  const resetKey = `${plan.pa}|${version?.key ?? 'seed'}|${version?.savedAt ?? ''}`;
  const [doc, setDoc] = useState<PlanDoc>(() => version?.doc ?? plan.seed!);
  const [dirty, setDirty] = useState(false);
  const [selKey, setSelKey] = useState<string | null>(null);
  const [prev, setPrev] = useState<{ tot: Totals; sel: Totals | null; key: string | null } | null>(null);
  const [flash, setFlash] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');

  useEffect(() => {
    setDoc(version?.doc ?? plan.seed!);
    setDirty(false);
    setPrev(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey]);
  useEffect(() => setFlash(''), [version?.key]);
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  // One column on narrow screens: bring the editor into view when a program is picked.
  useEffect(() => {
    if (selKey && window.innerWidth < 900) document.getElementById('program-or-portfolio')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [selKey]);
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  const status = plan.status;
  const isBranch = version ? version.key !== 'main' : false;
  const locked = !isBranch && status !== 'Draft';
  const results = useMemo(() => calcPrograms(doc, period), [doc, period]);
  const tot = useMemo(() => portfolio(results), [results]);
  const sel = results.find((r) => r.p.key === selKey) ?? null;
  const p1 = useMemo(() => portfolio(calcPrograms(doc, 'p1')), [doc]);
  const p2 = useMemo(() => portfolio(calcPrograms(doc, 'p2')), [doc]);

  // Filed application values (PA level) by year
  const filed = useMemo(() => {
    const o: Record<number, Record<string, number>> = {};
    for (const v of plan.filed) if (v.level === 'PA' && v.year !== null) (o[v.year] ??= {})[v.metric] = v.value;
    return o;
  }, [plan.filed]);
  const inPeriod = (y: number) => y >= PERIODS[period].first && y <= PERIODS[period].last;
  const filedYears = Object.keys(filed).map(Number).filter(inPeriod);
  const filedSum = (m: string) => (filedYears.some((y) => filed[y][m] !== undefined) ? filedYears.reduce((a, y) => a + (filed[y][m] ?? 0), 0) : null);

  const mut = (next: PlanDoc, msg = 'Recalculated') => {
    setPrev({ tot, sel: sel?.t ?? null, key: selKey });
    setDoc(next);
    setDirty(true);
    setFlash(msg);
  };
  const setProgram = (p: Program, msg?: string) => mut({ ...doc, programs: doc.programs.map((x) => (x.key === p.key ? p : x)) }, msg);

  const act = async (action: string, extra: { doc?: PlanDoc; confirm?: string } = {}) => {
    if (extra.confirm && !window.confirm(extra.confirm)) return;
    setBusy(true);
    setErr('');
    try {
      const resp = await planAction({ pa: plan.pa, action, key: version?.key ?? 'main', doc: extra.doc });
      qc.setQueryData(['bp', 'plan', plan.pa], resp);
      qc.invalidateQueries({ queryKey: ['bp', 'overview'] });
      setDirty(false);
      if (resp.selected && resp.selected !== versionKey) onVersion(resp.selected);
      setFlash(ACTION_LABEL[action === 'SAVE' && isNew ? 'CREATE' : action] ?? 'Done');
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const pv = prev?.tot;
  const pps = prev && prev.key === selKey ? prev.sel : null;
  const lastRun = plan.history.find((h) => h.action === 'RUN');
  const list = q ? results.filter((r) => `${r.p.name} ${r.p.id}`.toLowerCase().includes(q.toLowerCase())) : results;

  return (
    <div className="bpws">
      <div className="bplive" aria-live="polite" id="live-results">
        <div className="bpl">
          <span className="bpk">Portfolio · {PERIODS[period].years}</span>
          <div className="bpm">
            <span>
              <b>{usd(tot.budget)}</b>
              <small>
                Budget <Delta a={tot.budget} b={pv?.budget} f={usd} />
              </small>
            </span>
            <span>
              <b>{show(tot.tsb, usd)}</b>
              <small>
                TSB <Delta a={tot.tsb} b={pv?.tsb} f={usd} />
              </small>
            </span>
            <span>
              <b className={tot.trc !== null && tot.trc < 1 ? 'hot' : ''}>{show(tot.trc, ratio)}</b>
              <small>
                TRC <Delta a={tot.trc} b={pv?.trc} />
              </small>
            </span>
            <span>
              <b>{show(tot.pac, ratio)}</b>
              <small>PAC</small>
            </span>
            <span>
              <b>{show(tot.gwh, fm1)}</b>
              <small>Net GWh / yr</small>
            </span>
            <span title="Budget request in the uploaded application for the same years">
              <b className="!text-muted-foreground">{show(filedSum('BUDGET'), usd)}</b>
              <small>Filed budget</small>
            </span>
          </div>
        </div>
        {sel && (
          <div className="bpl sel">
            <span className="bpk">{sel.p.name}</span>
            <div className="bpm">
              <span>
                <b>{usd(sel.t.budget)}</b>
                <small>
                  Budget <Delta a={sel.t.budget} b={pps?.budget} f={usd} />
                </small>
              </span>
              <span>
                <b>{show(sel.t.tsb, usd)}</b>
                <small>
                  TSB <Delta a={sel.t.tsb} b={pps?.tsb} f={usd} />
                </small>
              </span>
              <span>
                <b className={sel.t.trc !== null && sel.t.trc < 1 ? 'hot' : ''}>{show(sel.t.trc, ratio)}</b>
                <small>
                  TRC <Delta a={sel.t.trc} b={pps?.trc} />
                </small>
              </span>
            </div>
          </div>
        )}
        <span className="bpflash">{dirty ? `${flash || 'Edited'} · unsaved` : flash}</span>
      </div>

      {isNew && (
        <p className="bpbanner">
          <b>New draft, not saved yet.</b>{' '}
          {doc.programs.length
            ? `It starts from ${paShort(plan.pa)}'s ${doc.programs.length} programs in the 2024–2027 mid-cycle program table${plan.seedSource ? ` (${plan.seedSource})` : ''}, with no measures or costs.`
            : `${paShort(plan.pa)} has no 2024–2027 program table on record, so the draft starts blank.`}{' '}
          Results stay blank until values are entered.
        </p>
      )}
      {locked && <p className="bpbanner">Filed and locked until the CPUC decides. Make a branch to keep exploring.</p>}
      {isBranch && <p className="bpbanner">Branch. Changes here never touch the application.</p>}
      {err && <p className="mb-3 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">{err}</p>}

      <div className="bpgrid">
        <section className="bpc bplist min-w-0 rounded-xl border bg-card p-3.5" id="programs">
          <div className="mb-1 flex items-center justify-between gap-2">
            <h3 className="text-lg font-bold">Programs</h3>
            {!locked && (
              <button
                type="button"
                className="bpbtn pri"
                onClick={() => {
                  const made = newProgram(doc);
                  mut(made.doc, 'Program added');
                  setSelKey(made.program.key);
                }}
              >
                + Add program
              </button>
            )}
          </div>
          {results.length > 10 && (
            <input
              type="search"
              aria-label="Find a program"
              placeholder={`Find among ${results.length} programs`}
              className="min-h-9 rounded-lg border bg-background px-2.5 text-sm"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          )}
          <div className="grid max-h-[560px] gap-1.5 overflow-y-auto pr-0.5">
            {list.map((r) => (
              <button key={r.p.key} type="button" className="bpi" aria-pressed={r.p.key === selKey} onClick={() => setSelKey(r.p.key === selKey ? null : r.p.key)}>
                <span className="n">{r.p.name}</span>
                <span className="id">{r.p.id}</span>
                <span className="m">
                  {r.p.sector || '—'} · {r.p.segment || '—'} · {r.p.ms.length} measure{r.p.ms.length === 1 ? '' : 's'}
                </span>
                <span className="k">
                  <b>{r.t.budget ? usd(r.t.budget) : '—'}</b>
                  <i className={r.t.trc === null ? 'none' : r.t.trc < 1 ? 'bad' : ''}>TRC {show(r.t.trc, ratio)}</i>
                </span>
              </button>
            ))}
            {!list.length && <p className="text-sm text-muted-foreground">{q ? 'No program matches.' : 'No programs yet.'}</p>}
          </div>
          {!locked && (
            <BatchUpload
              doc={doc}
              defaultKey={selKey ?? undefined}
              onImport={(r) => mut(r.doc, 'Batch loaded')}
            />
          )}
          <div className="mt-3 flex flex-wrap gap-2 border-t pt-3">
            {!locked && (
              <button type="button" className="bpbtn pri" disabled={busy || (!dirty && !isNew)} onClick={() => act('SAVE', { doc })}>
                {isNew ? 'Save draft' : dirty ? 'Save changes' : 'Saved'}
              </button>
            )}
            <button type="button" className="bpbtn" disabled={busy} onClick={() => act('BRANCH', { doc })}>
              New branch
            </button>
            {!isBranch && status === 'Draft' && (
              <button
                type="button"
                className="bpbtn"
                disabled={busy}
                onClick={() => act('FILE', { doc, confirm: 'File the application? It locks until the CPUC decides; branches stay editable.' })}
              >
                File application
              </button>
            )}
            {isBranch && status === 'Draft' && (
              <button type="button" className="bpbtn" disabled={busy} onClick={() => act('PROMOTE', { doc, confirm: 'Replace the application with this branch?' })}>
                Use this branch
              </button>
            )}
            {!isBranch && status === 'Filed' && (
              <button type="button" className="bpbtn" disabled={busy} onClick={() => act('DECIDE', { confirm: 'Record the CPUC decision approving this application?' })}>
                Record CPUC decision
              </button>
            )}
            {!isBranch && status !== 'Draft' && (
              <button type="button" className="bpbtn" disabled={busy} onClick={() => act('REOPEN', { confirm: 'Return the application to draft?' })}>
                Return to draft
              </button>
            )}
            <button type="button" className="bpbtn" disabled={busy} onClick={() => act('RUN', { doc })} title="Save a snapshot of this version and its results">
              Save CET run
            </button>
            {isBranch && (
              <button type="button" className="bpbtn" disabled={busy} onClick={() => act('DELETE', { confirm: `Remove ${version!.name}?` })}>
                Remove branch
              </button>
            )}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            {lastRun
              ? `Last saved run ${formatRelative(lastRun.savedAt)} by ${lastRun.savedBy} on ${lastRun.name}: TRC ${show(lastRun.trc, ratio)}, TSB ${show(lastRun.tsb, usd)} (full cycle).`
              : 'Results update live. Save a CET run to keep a snapshot.'}{' '}
            Filing and decisions are prototype workflow; there are no roles yet.
          </p>
        </section>

        <section className="bpc min-w-0 rounded-xl border bg-card p-4 sm:p-[18px]" id="program-or-portfolio">
          {sel ? (
            <ProgramEditor
              key={sel.p.key}
              r={sel}
              period={period}
              locked={locked}
              onChange={setProgram}
              onBack={() => setSelKey(null)}
              onRemove={() => {
                mut({ ...doc, programs: doc.programs.filter((x) => x.key !== sel.p.key) }, 'Program removed');
                setSelKey(null);
              }}
            />
          ) : (
            <PortfolioCharts results={results} />
          )}
        </section>
      </div>

      <div className="mt-4 grid gap-4 2xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <section className="bpc min-w-0 rounded-xl border bg-card p-4 sm:p-[18px]" id="draft-by-year">
          <h3 className="text-xl font-bold">Draft by program year</h3>
          <p className="mb-2 text-sm text-muted-foreground">
            Each year of a period carries a quarter of its total. Filed columns stay blank until an application is uploaded.
          </p>
          <div className="overflow-x-auto">
            <table className="bptbl">
              <thead>
                <tr>
                  <th>Year</th>
                  <th className="n">Draft budget</th>
                  <th className="n">Draft TSB</th>
                  <th className="n">Filed budget</th>
                  <th className="n">Filed TSB</th>
                  <th className="n">Filed TRC</th>
                  <th className="n" title={plan.reference.priorFile ?? undefined}>
                    Earlier forecast
                  </th>
                </tr>
              </thead>
              <tbody>
                {BP_YEARS.map((y) => {
                  const t = y <= 2031 ? p1 : p2;
                  return (
                    <tr key={y} className={inPeriod(y) ? '' : 'text-muted-foreground'}>
                      <td>{y}</td>
                      <td className="n">{t.budget ? usd(t.budget / 4) : '—'}</td>
                      <td className="n">{show(t.tsb === null ? null : t.tsb / 4, usd)}</td>
                      <td className="n">{show(filed[y]?.BUDGET, usd)}</td>
                      <td className="n">{show(filed[y]?.TSB, usd)}</td>
                      <td className="n">{show(filed[y]?.TRC, ratio)}</td>
                      <td className="n">{show(plan.reference.priorApp[y], usd)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-[13px] text-muted-foreground">
            Budget of record 2024–2027:{' '}
            {Object.keys(plan.reference.authorized).length
              ? Object.entries(plan.reference.authorized)
                  .sort()
                  .map(([y, v]) => `${y} ${usd(v)}`)
                  .join(' · ')
              : '—'}
            . Earlier forecast = 2028–2031 years of {paShort(plan.pa)}&rsquo;s 2024–2031 application, where it filed non-zero values.
          </p>
          <p className="mt-1 text-[13px] text-muted-foreground">
            Draft totals: {doc.programs.length} programs, {results.reduce((a, r) => a + r.p.ms.length, 0)} measure lines,{' '}
            {tot.complete} with quantity and benefits entered · net therms / yr {show(tot.therms, fm0)}.
          </p>
        </section>

        <section className="bpc min-w-0 rounded-xl border bg-card p-4 sm:p-[18px]" id="plan-history">
          <h3 className="mb-2 text-xl font-bold">History</h3>
          {plan.history.length ? (
            <ol className="grid max-h-[360px] gap-2 overflow-y-auto text-sm">
              {plan.history.map((h, i) => (
                <li key={i} className="border-b pb-2 last:border-0">
                  <b>{ACTION_LABEL[h.action] ?? h.action}</b> · {h.name}
                  <div className="text-[13px] text-muted-foreground">
                    {formatRelative(h.savedAt)} · {h.savedBy}
                    {h.budget !== null ? ` · ${usd(h.budget)} budget, TRC ${show(h.trc, ratio)} (8 years)` : ''}
                    {h.note ? ` · ${h.note}` : ''}
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-sm text-muted-foreground">Nothing saved yet. Saves, branches, filings and CET runs show here.</p>
          )}
        </section>
      </div>

      <ApplicationCard plan={plan} onChanged={() => {
        qc.invalidateQueries({ queryKey: ['bp', 'plan', plan.pa] });
        qc.invalidateQueries({ queryKey: ['bp', 'overview'] });
      }} />
    </div>
  );
}
