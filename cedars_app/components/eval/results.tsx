'use client';

/**
 * Evaluated results (prototype #eval, first tab): claimed vs evaluated values
 * once ex post results are published, the realization rate by PA, measure,
 * program or sector, how much of the portfolio has been evaluated, and the
 * results in effect. Results are uploaded here as CSV; each upload publishes a
 * new version and the previous ones stay restorable.
 */

import { Card, Failed, Loading, Seg, Sel } from '@/components/home/controls';
import { sendJson, uploadResults, useRefreshEval, useResults } from '@/components/eval/api';
import type { EvalNav } from '@/components/eval/eval-view';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { PAS, paShort, ratio, usd } from '@/lib/cedars-meta';
import { RESULT_COLUMNS } from '@/lib/eval';
import type { ResultGroup, ResultsUpload, StoredResult } from '@/lib/eval-types';
import { shortDate } from '@/lib/programs-calendar';
import { useMemo, useState } from 'react';

const BY = ['Measure', 'Program', 'Sector', 'PA'] as const;
type Pair = { tsb: number; evTsb: number; nk: number; evNk: number; nt: number; evNt: number };
const METRIC = {
  tsb: ['TSB', (g: Pair) => [g.tsb, g.evTsb]],
  nk: ['Net kWh', (g: Pair) => [g.nk, g.evNk]],
  nt: ['Net therms', (g: Pair) => [g.nt, g.evNt]],
} as const;
type Metric = keyof typeof METRIC;
const fmtM = (m: Metric, v: number) => (m === 'tsb' ? usd(v) : `${Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : Math.abs(v) >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : v.toFixed(0)} ${m === 'nk' ? 'kWh' : 'therms'}`);
const pctS = (p: number) => (!Number.isFinite(p) ? '–' : p > 0 && p < 0.01 ? '<1%' : `${Math.round(p * 100)}%`);
const f2 = (v: number | null) => (v === null ? '–' : v.toFixed(2));

/** "Applies to" for a result row. */
export const appliesTo = (r: Pick<StoredResult, 'pa' | 'sector' | 'measureId'>) =>
  [r.pa !== 'All' ? paShort(r.pa) : '', r.sector !== 'All' ? r.sector : '', r.measureId !== 'All' ? `Measure ${r.measureId}` : ''].filter(Boolean).join(' · ') || 'All claims';

export function ResultTable({ rows, studies, onStudy }: { rows: StoredResult[]; studies?: Record<string, string>; onStudy?: (id: string) => void }) {
  return (
    <div className="overflow-x-auto">
      <table className="ptab">
        <thead>
          <tr>
            {onStudy && <th>Project</th>}
            <th>Program year</th>
            <th>Applies to</th>
            <th className="n">Gross RR kWh</th>
            <th className="n">Gross RR therms</th>
            <th className="n">NTG kWh</th>
            <th className="n">NTG therms</th>
            <th>Published</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.resultId}>
              {onStudy && (
                <td>
                  <button type="button" className="text-left text-link underline" title={studies?.[r.studyId]} onClick={() => onStudy(r.studyId)}>
                    {r.studyId}
                  </button>
                </td>
              )}
              <td>PY{r.programYear}</td>
              <td>{appliesTo(r)}</td>
              <td className="n">{f2(r.grrKwh)}</td>
              <td className="n">{f2(r.grrTherm)}</td>
              <td className="n">{f2(r.ntgKwh)}</td>
              <td className="n">{f2(r.ntgTherm)}</td>
              <td>{r.published ? shortDate(r.published) : '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ResultsTab({ nav, year, onYear }: { nav: EvalNav; year: string; onYear: (y: string) => void }) {
  const [pa, setPa] = useState('All');
  const [by, setBy] = useState<(typeof BY)[number]>('Measure');
  const [m, setM] = useState<Metric>('tsb');
  const [cov, setCov] = useState<'exp' | 'tsb'>('exp');
  const [eo, setEo] = useState(false);
  const [upload, setUpload] = useState(false);
  const { data, error, isLoading, isFetching } = useResults(year, pa, by);
  const refresh = useRefreshEval();

  const view = useMemo(() => {
    if (!data) return null;
    const t = data.totals;
    const mf = METRIC[m][1];
    const rr = (c: number, e: number) => (Math.abs(c) > 1e-9 ? e / c : 1);
    const [tc, te] = mf(t);
    let L = data.groups.map((g) => {
      const [c, e] = mf(g);
      return { k: g.k, label: g.label, c, e, ev: g.evaluated };
    });
    L = L.filter((r) => Math.abs(r.c) > 1e-6);
    if (eo) L = L.filter((r) => r.ev);
    L.sort((a, b) => Math.abs(b.c) - Math.abs(a.c));
    const rest = L.slice(14);
    L = L.slice(0, 14);
    if (rest.length) L.push({ k: '__rest', label: `Other (${rest.length + (eo ? 0 : data.moreGroups)})`, c: rest.reduce((a, r) => a + r.c, 0), e: rest.reduce((a, r) => a + r.e, 0), ev: rest.some((r) => r.ev) });
    const tr = rr(tc, te);
    const mx = Math.max(1.25, tr, ...L.map((r) => rr(r.c, r.e))) * 1.04;
    const share = (r: { c: number }) => (Math.abs(tc) > 0 ? Math.abs(r.c) / Math.abs(tc) : 0);
    const shM = Math.max(0.0001, ...L.map(share));
    // coverage
    const cf = (g: ResultGroup) => (cov === 'exp' ? [g.exp, g.expEv] : [g.tsb, g.tsbEv]);
    const CG = data.groups.map((g) => ({ k: g.label, t: cf(g)[0], e: cf(g)[1] })).filter((r) => r.t > 0).sort((a, b) => b.t - a.t);
    const cTop = CG.slice(0, 10);
    const cRest = CG.slice(10);
    if (cRest.length) cTop.push({ k: `Other (${cRest.length + data.moreGroups})`, t: cRest.reduce((a, r) => a + r.t, 0), e: cRest.reduce((a, r) => a + r.e, 0) });
    const cTot = cov === 'exp' ? t.exp : t.tsb;
    const cEv = cov === 'exp' ? t.expEv : t.tsbEv;
    const cM = Math.max(1, ...cTop.map((r) => r.t));
    const gap = [...CG].sort((a, b) => b.t - b.e - (a.t - a.e))[0];
    return { t, tc, te, tr, L, mx, share, shM, rr, cTop, cTot, cEv, cM, gap };
  }, [data, m, cov, eo]);

  if (error) return <Failed error={error as Error} />;
  if (isLoading || !data || !view) return <Card><Loading rows={10} /></Card>;
  const { t, tc, te, tr, L, mx, share, shM, rr, cTop, cTot, cEv, cM, gap } = view;
  const ticks = [0, 0.5, 1, 1.5, 2].filter((x) => x <= mx);
  const yl = year === 'All' ? 'all program years' : `PY${year}`;
  const none = data.inEffect.length === 0;
  const row = (r: { k: string; label: string; c: number; e: number; ev: boolean }, tot = false) => {
    const v = rr(r.c, r.e);
    return (
      <div key={r.k} className={`rr ${tot ? 'tot' : ''} ${r.ev ? '' : 'ne'}`} title={`${r.label}\nRealization rate ${v.toFixed(2)}\nClaimed ${fmtM(m, r.c)}, evaluated ${fmtM(m, r.e)}${r.ev ? '' : '\nNot evaluated: filed values pass through'}`}>
        <span className="rl">{r.label}</span>
        <span className="rt">
          <i className="rb" style={{ width: `${(Math.max(0, v) / mx) * 100}%` }} />
          <i className="r1" style={{ left: `${100 / mx}%` }} />
          {!tot && <i className="rp" style={{ left: `${(tr / mx) * 100}%` }} />}
        </span>
        <span className="rv">{v.toFixed(2)}</span>
        <span className="rs">
          {tot ? '100%' : (
            <>
              <i style={{ width: `${(share(r) / shM) * 36}px` }} />
              {pctS(share(r))}
            </>
          )}
        </span>
      </div>
    );
  };

  return (
    <div className={`grid gap-4 ${isFetching ? 'opacity-80' : ''}`}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <Sel id="erY" label="Program year" value={year} onChange={onYear} options={[['All', 'All years'], ...data.years.map((y) => String(y))]} />
          <Sel id="erPa" label="Program administrator" value={pa} onChange={setPa} options={[['All', 'All'], ...PAS.map((p) => [p.id, p.short] as const)]} />
          <div className="grid gap-1 text-sm text-muted-foreground">
            Results by
            <Seg label="Results by" value={by} onChange={setBy} options={BY.map((b) => [b, b])} />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="min-h-10 rounded-lg bg-navy px-4 font-semibold text-white dark:bg-primary" onClick={() => setUpload(true)}>
            Upload results
          </button>
          <a className="inline-flex min-h-10 items-center rounded-lg border px-3 font-semibold no-underline hover:bg-zone" href="/api/eval/results/template">
            Template
          </a>
          <a
            className="inline-flex min-h-10 items-center rounded-lg border px-3 font-semibold no-underline hover:bg-zone"
            href={`/api/eval/results/download?year=${encodeURIComponent(year)}&pa=${encodeURIComponent(pa)}`}
          >
            Download evaluated claims
          </a>
        </div>
      </div>

      {none && (
        <p className="rounded-lg border bg-zone2 px-3 py-2 text-sm">
          <b>No ex post results are published for {yl} yet.</b> Evaluated values equal claimed values until results are uploaded, so every
          rate below is 1.00 and coverage is 0%. Upload a results CSV (gross realization rates and net-to-gross ratios by program year, PA,
          sector and measure) to apply them.
        </p>
      )}

      <div className="kpis">
        <div className="kpi">
          <div className="v">{usd(t.exp)}</div>
          <div className="l">
            Claimed portfolio expenditures · <b>{pctS(t.exp ? t.expEv / t.exp : 0)}</b> evaluated
          </div>
          <span className="kbar" aria-hidden="true">
            <i style={{ width: `${Math.min(100, t.exp ? (t.expEv / t.exp) * 100 : 0)}%` }} />
          </span>
        </div>
        <div className="kpi">
          <div className="v">{usd(t.tsb)}</div>
          <div className="l">
            Claimed TSB · <b>{pctS(t.tsb ? t.tsbEv / t.tsb : 0)}</b> evaluated
          </div>
          <span className="kbar" aria-hidden="true">
            <i style={{ width: `${Math.min(100, t.tsb ? (t.tsbEv / t.tsb) * 100 : 0)}%` }} />
          </span>
        </div>
        <div className="kpi">
          <div className="v">{usd(t.evTsb)}</div>
          <div className="l">
            Evaluated TSB · realization rate <b>{t.tsb ? ratio(t.evTsb / t.tsb) : '–'}</b>
          </div>
        </div>
        <div className="kpi">
          <div className="v">
            {ratio(t.trcCost ? t.ceb / t.trcCost : null)} → {ratio(t.trcCost ? t.evCeb / t.trcCost : null)}
          </div>
          <div className="l">TRC, claimed → evaluated</div>
        </div>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Card>
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-lg font-bold">Realization rate</h3>
            <Seg label="Metric" value={m} onChange={setM} options={Object.entries(METRIC).map(([k, v]) => [k as Metric, v[0]])} />
          </div>
          <div className="rrw">
            <div className="rr rrh">
              <span />
              <span className="rt">
                {ticks.map((x) => (
                  <em key={x} style={{ left: `${(x / mx) * 100}%` }}>
                    {x.toFixed(1)}
                  </em>
                ))}
              </span>
              <span className="rv">Rate</span>
              <span className="rs">Share</span>
            </div>
            {row({ k: '__tot', label: 'Portfolio', c: tc, e: te, ev: t.tsbEv > 0 }, true)}
            {L.length ? L.map((r) => row(r)) : <p className="text-sm text-muted-foreground">Nothing in view.</p>}
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[13px] text-muted-foreground">
            <span className="rleg">
              <span>
                <i className="k1" />
                Claimed (1.0)
              </span>
              <span>
                <i className="kp" />
                Portfolio {tr.toFixed(2)}
              </span>
              <span>
                <i className="kn" />
                Not evaluated
              </span>
            </span>
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={eo} onChange={(e) => setEo(e.target.checked)} /> Evaluated only
            </label>
          </div>
        </Card>

        <Card>
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-lg font-bold">Evaluation coverage</h3>
            <Seg label="Coverage by" value={cov} onChange={setCov} options={[['exp', 'Expenditures'], ['tsb', 'TSB']]} />
          </div>
          <div className="mb-3 flex items-baseline gap-3">
            <b className="text-[34px] leading-none text-heading">{pctS(cTot ? cEv / cTot : 0)}</b>
            <span className="text-sm text-muted-foreground">
              of claimed {cov === 'exp' ? 'expenditures' : 'TSB'} evaluated
              <br />
              <small>
                {usd(cEv)} of {usd(cTot)}
              </small>
            </span>
          </div>
          <div className="grid gap-1.5">
            {cTop.map((r) => (
              <div key={r.k} className="cvrow" title={`${r.k}\nEvaluated ${usd(r.e)} of ${usd(r.t)}`}>
                <span>{r.k}</span>
                <span>
                  <span className="cvb" style={{ width: `${(r.t / cM) * 100}%` }}>
                    <i style={{ width: `${r.t ? (r.e / r.t) * 100 : 0}%` }} />
                  </span>
                </span>
                <span className="text-right tabular-nums">{pctS(r.t ? r.e / r.t : 0)}</span>
              </div>
            ))}
          </div>
          <p className="rleg mt-2 text-[13px] text-muted-foreground">
            <span>
              <i className="kb" />
              Evaluated
            </span>
            <span>
              <i className="kn" />
              Not evaluated
            </span>
            Bar length: claimed {cov === 'exp' ? 'expenditures' : 'TSB'}.
          </p>
          {gap && gap.t - gap.e > 0 && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-zone2 px-3 py-2 text-sm">
              <span>
                Largest gap: <b>{gap.k}</b>, {usd(gap.t - gap.e)} not yet evaluated
              </span>
              <button
                type="button"
                className="min-h-9 rounded-lg border bg-background px-3 font-semibold hover:bg-zone"
                onClick={() =>
                  nav.newProject({
                    name: `${year === 'All' ? '' : `PY${year} `}${gap.k} impact evaluation`,
                    pys: year === 'All' ? [] : [Number(year)],
                    sectors: by === 'Sector' ? [gap.k] : [],
                    admin: by === 'PA' ? (PAS.find((p) => p.short === gap.k)?.id ?? 'CPUC') : 'CPUC',
                    details: `Covers ${usd(gap.t - gap.e)} of claimed ${cov === 'exp' ? 'expenditures' : 'TSB'} with no ex post results yet.`,
                  })
                }
              >
                Start a project
              </button>
            </div>
          )}
        </Card>
      </div>

      <Card>
        <h3 className="mb-2 text-lg font-bold">Results in effect</h3>
        {data.inEffect.length ? (
          <ResultTable rows={data.inEffect} studies={data.studies} onStudy={(id) => nav.openStudy(id)} />
        ) : (
          <p className="text-sm text-muted-foreground">None yet for {yl}{pa === 'All' ? '' : ` and ${paShort(pa)}`}.</p>
        )}
        <p className="mt-2 text-[13px] text-muted-foreground">
          The most specific result applies to each claim group (measure, then sector, then PA). A gross realization rate scales gross
          savings; a net-to-gross ratio replaces the claimed one. kW follows kWh, and therms fall back to the kWh rate. Costs stay as filed
          and the CET is not rerun, so evaluated TSB and TRC are approximate. Claims without a result keep their claimed values.
        </p>
        {data.sets.length > 0 && <Versions sets={data.sets} onRestored={refresh} />}
      </Card>

      {upload && <UploadDialog onClose={() => setUpload(false)} onDone={refresh} />}
    </div>
  );
}

function Versions({ sets, onRestored }: { sets: { id: string; at: string; by: string; note: string | null; rows: number }[]; onRestored: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  return (
    <details className="mt-3">
      <summary className="cursor-pointer text-sm font-semibold">
        Result versions ({sets.length}) · in effect: {sets[0].id}
      </summary>
      <table className="ptab mt-2">
        <thead>
          <tr>
            <th>Version</th>
            <th>Published</th>
            <th>By</th>
            <th>Note</th>
            <th className="n">Results</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {sets.map((s, i) => (
            <tr key={s.id}>
              <td className="font-mono">{s.id}</td>
              <td>{shortDate(s.at.slice(0, 10))}</td>
              <td>{s.by}</td>
              <td>{s.note}</td>
              <td className="n">{s.rows}</td>
              <td>
                {i > 0 && (
                  <button
                    type="button"
                    className="text-sm font-semibold text-link underline"
                    onClick={async () => {
                      try {
                        await sendJson('/api/eval/results/restore', 'POST', { set: s.id });
                        onRestored();
                      } catch (e) {
                        setErr((e as Error).message);
                      }
                    }}
                  >
                    Restore
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {err && <p className="text-sm text-destructive">{err}</p>}
    </details>
  );
}

function UploadDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [replace, setReplace] = useState(false);
  const [note, setNote] = useState('');
  const [res, setRes] = useState<ResultsUpload | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const check = async (f: File, rep: boolean) => {
    setBusy(true);
    setErr(null);
    try {
      setRes(await uploadResults(f, 'preview', rep, note));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const errors = res?.issues.filter((i) => i.level === 'error') ?? [];
  const warnings = res?.issues.filter((i) => i.level === 'warning') ?? [];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-[min(820px,96vw)] overflow-y-auto">
        <DialogTitle>Upload ex post results</DialogTitle>
        <DialogDescription>
          One row per result: {RESULT_COLUMNS.join(', ')}. PA, Sector and MeasureID may be All. StudyID must be a study on record. Each
          upload publishes a new version; rows replace results with the same program year, PA, sector and measure.
        </DialogDescription>
        <div className="flex flex-wrap items-end gap-3">
          <label className="inline-flex min-h-10 cursor-pointer items-center rounded-lg border px-3 font-semibold hover:bg-zone">
            {file ? file.name : 'Choose a CSV'}
            <input
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0] ?? null;
                setFile(f);
                setRes(null);
                if (f) void check(f, replace);
              }}
            />
          </label>
          <a className="text-sm font-semibold text-link underline" href="/api/eval/results/template">
            Download the template (with the results in effect)
          </a>
          <label className="flex items-center gap-1.5 text-sm">
            <input
              type="checkbox"
              checked={replace}
              onChange={(e) => {
                setReplace(e.target.checked);
                if (file) void check(file, e.target.checked);
              }}
            />
            Replace all results in effect
          </label>
        </div>
        {busy && <Loading rows={3} />}
        {err && <p className="text-sm text-destructive">{err}</p>}
        {res && (
          <div className="grid gap-2 text-sm">
            <p>
              <b>{res.rows}</b> result rows in {res.file}. The new version would hold <b>{res.next.rows}</b> results: {res.next.added} new,{' '}
              {res.next.replaced} replaced, {res.next.kept} kept.
            </p>
            {errors.length > 0 && (
              <ul className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-destructive">
                {errors.slice(0, 20).map((i, k) => (
                  <li key={k}>
                    Row {i.row}: {i.message}
                  </li>
                ))}
                {errors.length > 20 && <li>…and {errors.length - 20} more</li>}
              </ul>
            )}
            {warnings.length > 0 && (
              <ul className="rounded-lg border px-3 py-2 text-muted-foreground">
                {warnings.slice(0, 10).map((i, k) => (
                  <li key={k}>
                    Row {i.row}: {i.message}
                  </li>
                ))}
                {warnings.length > 10 && <li>…and {warnings.length - 10} more</li>}
              </ul>
            )}
            {res.preview.length > 0 && <ResultTable rows={res.preview.map((r, i) => ({ ...r, setId: 'new', resultId: String(i), published: null }))} />}
            <label className="grid gap-1 text-muted-foreground">
              Note for this version
              <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. PY2025 SEM impact evaluation, final report" className="min-h-10 rounded-lg border bg-background px-2 text-foreground" />
            </label>
            <div className="flex items-center gap-3">
              <button
                type="button"
                disabled={!res.ok || busy || !file}
                className="min-h-11 rounded-lg bg-navy px-5 font-semibold text-white disabled:opacity-50 dark:bg-primary"
                onClick={async () => {
                  if (!file) return;
                  setBusy(true);
                  try {
                    const r = await uploadResults(file, 'save', replace, note);
                    if (r.error) throw new Error(r.error);
                    onDone();
                    onClose();
                  } catch (e) {
                    setErr((e as Error).message);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Publish {res.ok ? '' : '(fix the errors first)'}
              </button>
              <button type="button" className="min-h-11 rounded-lg border px-4" onClick={onClose}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

