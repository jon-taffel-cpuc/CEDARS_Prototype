'use client';

/**
 * Under the hood, ETL pipeline: follow one real claim through the 12 steps.
 * Every number shown comes from that claim's ReCET job (EEOPS_BCA_TRACE*,
 * _RESULT, _JOB_INPUT, _CHECK, _RECEIPT) or the tables it read; where a step
 * can be recomputed from its inputs, the page does it and shows the match.
 */

import { send } from '@/components/cet/api';
import { Line24, fmtNum } from '@/components/cet/charts';
import { DATASETS, LAYER_COLOR, STEPS, type Step } from '@/components/cet/hood/etl-steps';
import { COMPONENT_LABEL, zoneLabel } from '@/lib/cet';
import { paShort, usd } from '@/lib/cedars-meta';
import { getJson } from '@/lib/use-meta';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';

type Row = Record<string, unknown>;
type TraceItem = { claimId: string; jobId: string; label: string; kind: string; status: string; acc: string; reconciles: boolean | null; at: string };
type Part = { stream: string; test: string; part: number; profile?: string; shape_id?: number; shape_zone?: string; zone?: string; iou?: string; represents_year?: number; shift_days?: number;
  rate_qtr?: number; eul?: number; rul?: number; q0?: number; y0?: number; base_year?: number; qty_1st?: number; sector?: string; terms?: { acc: string; cz: string; iou: string; test: string; column: string; coef: number }[] };
type Detail = {
  claimId: string; label: string; job: Row & { SETTINGS: Record<string, unknown> } | null; sandbox: { mode: string; program: string } | null;
  raw: Row | null; measureRow: Row | null; programCostRow: Row | null; result: Row | null; components: Record<string, number>;
  trace: { meta: { parts?: Part[]; base_year?: number; acc_calendar_year?: number; discount_rate_annual?: number; elec_components?: string[] } | null; checks: { name: string; expected?: number; actual?: number; passed: boolean; detail: string }[]; reconciles: boolean; acc: string; pricedId: string } | null;
  quarters: Row[]; benefit: Row[]; gasMonths: (Row & { C: Record<string, number> })[]; day: Row[]; months: Row[]; firstAcc: number | null; combo: Row[];
  checks: Row[]; findings: Row[]; receipt: { engine: string; zip: string; adapter: string; pinsMatch: boolean; seconds: number | null; at: string; reference: { rel_path: string; table: string; sha256: string; rows: number }[]; packages: Record<string, string>; settings: Record<string, unknown>; backend: Record<string, unknown> } | null;
  files: Row[];
};

const num = (v: unknown) => {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
};
const f = (v: unknown, d = 4) => {
  const x = num(v);
  if (x === null || Number.isNaN(x)) return v === null || v === undefined || v === '' ? '—' : String(v);
  if (Math.abs(x) >= 1e5) return x.toLocaleString(undefined, { maximumFractionDigits: 0 });
  return String(+x.toPrecision(d + 2));
};
const pct = (a: number | null, b: number | null) => (a === null || b === null || !b ? '—' : `${a >= b ? '+' : ''}${(((a - b) / Math.abs(b)) * 100).toFixed(2)}%`);
const close = (a: number | null, b: number | null, rel = 1e-6) => a !== null && b !== null && Math.abs(a - b) <= Math.max(0.01, rel * Math.abs(b));

export function Etl() {
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ['cet', 'traces'],
    queryFn: () => getJson<{ traces: TraceItem[] }>('/api/cet/trace'),
    refetchInterval: (q) => (q.state.data?.traces.some((t) => ['QUEUED', 'RUNNING', 'INGESTING', 'DRAFT'].includes(t.status)) ? 5000 : false),
  });
  const traces = list.data?.traces ?? [];
  const [claim, setClaim] = useState<string | null>(null);
  const cur = claim ?? traces.find((t) => t.status === 'SUCCEEDED')?.claimId ?? null;
  const curItem = traces.find((t) => t.claimId === cur);
  const d = useQuery({
    queryKey: ['cet', 'trace', cur, curItem?.jobId],
    queryFn: () => getJson<Detail>(`/api/cet/trace?claim=${encodeURIComponent(cur!)}`),
    enabled: !!cur && curItem?.status === 'SUCCEEDED',
    staleTime: 600_000,
  });
  const [step, setStep] = useState(0);
  const [mode, setMode] = useState<'io' | 'code'>('io');
  const [ds, setDs] = useState<string | null>(null);
  const s = STEPS[step];
  const dsKey = ds && [...s.inputs, s.output].includes(ds) ? ds : s.output;

  return (
    <div className="grid gap-4">
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="cet-card min-w-0">
          <label className="bpfld"><span>Follow one claim</span>
            <select value={cur ?? ''} onChange={(e) => { setClaim(e.target.value); setDs(null); }}>
              {traces.map((t) => (
                <option key={t.claimId} value={t.claimId} disabled={t.status !== 'SUCCEEDED'}>
                  {t.kind === 'seeded' ? 'Example · ' : t.kind === 'sandbox' ? 'Sandbox · ' : 'Traced · '}{t.label}{t.status !== 'SUCCEEDED' ? ` (${t.status.toLowerCase()})` : ''}
                </option>
              ))}
            </select>
          </label>
          {list.isLoading && <p className="cet-note mt-2">Loading traced claims…</p>}
          {d.data && <ClaimChip d={d.data} />}
          {curItem && curItem.status !== 'SUCCEEDED' && <p className="cet-note mt-2">ReCET is pricing this claim ({curItem.status.toLowerCase()}); it appears here when done.</p>}
        </div>
        <Ask traced={traces} onPick={(id) => { setClaim(id); setDs(null); }} onQueued={() => qc.invalidateQueries({ queryKey: ['cet', 'traces'] })} />
      </div>

      <div className="cet-etl-steps" role="group" aria-label="Pipeline steps">
        {STEPS.map((x, i) => (
          <button key={x.n} type="button" aria-pressed={i === step} onClick={() => { setStep(i); setDs(null); }}>
            <span className="n">{x.n}</span>
            <span>{x.title}<span className="block cet-layer" style={{ color: LAYER_COLOR[x.layer] }}>{x.added ? `Added: ${x.layer}` : x.layer}</span></span>
          </button>
        ))}
      </div>

      <section className="cet-zone grid gap-3" aria-labelledby="etl-step">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="etl-step" className="text-xl font-bold">{s.n}. {s.title}</h2>
          <span className="cet-tag" style={{ background: LAYER_COLOR[s.layer], color: '#fff' }}>{s.added ? `Added stage: ${s.layer}` : `OpenBCA layer: ${s.layer}`}</span>
          {s.docs && <span className="cet-tag">ReCET docs {s.docs}</span>}
        </div>
        <p className="cet-plain"><b>What happens.</b> {s.what}</p>
        <p className="cet-plain"><b>Why it matters.</b> {s.why}</p>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="bpbtn" disabled={step === 0} onClick={() => { setStep(step - 1); setDs(null); }}>Previous step</button>
          <button type="button" className="bpbtn pri" disabled={step === STEPS.length - 1} onClick={() => { setStep(step + 1); setDs(null); }}>Next step</button>
          <div className="cet-seg ml-auto" role="group" aria-label="Show">
            <button type="button" aria-pressed={mode === 'io'} onClick={() => setMode('io')}>Input and output</button>
            <button type="button" aria-pressed={mode === 'code'} onClick={() => setMode('code')}>Code</button>
          </div>
        </div>
        {mode === 'code' ? <Code s={s} /> : d.isLoading ? <p className="cet-note">Loading the claim’s trace…</p> : d.isError ? <p className="text-sm text-destructive">{(d.error as Error).message}</p> : d.data ? <Io s={s} d={d.data} /> : <p className="cet-note">Pick a traced claim.</p>}
      </section>

      <section className="cet-card grid gap-3" aria-labelledby="etl-ds">
        <h3 id="etl-ds" className="font-bold">Datasets combined in this step</h3>
        <p className="cet-note -mt-2">Click a dataset to see its rows for this claim.</p>
        <div className="cet-flow">
          {s.inputs.map((k, i) => (
            <span key={k} className="contents">
              {i > 0 && <span className="ar">+</span>}
              <button type="button" aria-pressed={dsKey === k} onClick={() => setDs(k)}>{DATASETS[k]}</button>
            </span>
          ))}
          <span className="ar">→</span>
          <span className="cet-tag" style={{ background: LAYER_COLOR[s.layer], color: '#fff' }}>{s.title}</span>
          <span className="ar">→</span>
          <button type="button" aria-pressed={dsKey === s.output} onClick={() => setDs(s.output)}>{DATASETS[s.output]}</button>
        </div>
        {d.data && <Dataset k={dsKey} d={d.data} />}
      </section>
    </div>
  );
}

function ClaimChip({ d }: { d: Detail }) {
  const r = d.raw ?? {};
  return (
    <div className="mt-3 grid gap-1 text-sm">
      <p className="flex flex-wrap items-center gap-1.5">
        <code className="break-all text-[12.5px]">{d.claimId}</code>
        <span className="cet-tag">{paShort(String(r.PA ?? d.measureRow?.IOU_AC_Territory ?? ''))}</span>
        <span className="cet-tag">{String(r.CLAIM_YEAR_QUARTER ?? d.measureRow?.ClaimYearQuarter ?? '')}</span>
        <span className="cet-tag">{zoneLabel(String(r.CLIMATE_ZONE ?? d.measureRow?.AC_Climate_Zone ?? ''))}</span>
        <span className={`cet-tag ${d.trace?.reconciles ? 'ok' : 'warn'}`}>{d.trace?.reconciles ? 'trace reconciles' : 'trace not reconciled'}</span>
      </p>
      <p className="min-w-0 break-words">{String(r.MEASURE_DESCRIPTION ?? d.measureRow?.MeasDescription ?? '')} · {String(r.PROGRAM_NAME ?? d.sandbox?.program ?? '')}</p>
      <p className="cet-note">ReCET job <span className="font-mono">{String(d.job?.JOB_ID ?? '')}</span> · ReCET hourly on the {d.trace?.acc} ACC{d.sandbox ? ' · a sandbox claim (not filed)' : ` · filed in batch ${String(r.BATCH_ID ?? '')}`}</p>
    </div>
  );
}

function Ask({ traced, onPick, onQueued }: { traced: TraceItem[]; onPick: (id: string) => void; onQueued: () => void }) {
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<{ by: string; filters: Record<string, unknown>; relaxed: boolean; claims: { claimId: string; pa: string; program: string; measure: string; quarter: string; zone: string; tsb: number }[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [queued, setQueued] = useState<string | null>(null);
  async function ask() {
    if (!q.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      setOut(await send('/api/cet/ask', 'POST', { q }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Search failed');
    } finally {
      setBusy(false);
    }
  }
  async function trace(id: string, label: string) {
    setErr(null);
    try {
      await send('/api/cet/trace', 'POST', { claimId: id, label });
      setQueued(id);
      onQueued();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not trace that claim');
    }
  }
  const filt = out ? Object.entries(out.filters).filter(([, v]) => v !== '' && v !== false && v !== 0).map(([k, v]) => `${k}: ${String(v)}`).join(' · ') : '';
  return (
    <div className="cet-card min-w-0">
      <form className="cet-ai" onSubmit={(e) => { e.preventDefault(); ask(); }} role="search">
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="10.5" cy="10.5" r="6.5" /><path d="M15.5 15.5L20 20" /><path d="M10.5 7.5l.6 1.6 1.6.6-1.6.6-.6 1.6-.6-1.6-1.6-.6 1.6-.6z" fill="currentColor" strokeWidth="1" /></svg>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Show me an example of a fuel substitution claim" aria-label="Find a claim to follow" />
        <button type="submit" className="bpbtn pri ib" disabled={busy}>{busy ? 'Finding…' : 'Find'}</button>
      </form>
      {err && <p className="mt-2 text-sm text-destructive">{err}</p>}
      {out && (
        <div className="mt-2 grid gap-1.5 text-sm">
          <p className="cet-note">Read by {out.by}{filt ? `: ${filt}` : ''}{out.relaxed ? ' (no match on the measure words, so they were dropped)' : ''}. Largest TSB first.</p>
          {!out.claims.length && <p className="cet-note">No loaded claim matches.</p>}
          <ul className="grid max-h-56 gap-1 overflow-auto">
            {out.claims.map((c) => {
              const t = traced.find((x) => x.claimId === c.claimId);
              return (
                <li key={c.claimId} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
                  <span className="min-w-0 truncate" title={`${c.claimId} · ${c.measure}`}>{paShort(c.pa)} · {c.measure} · {c.quarter} · {zoneLabel(c.zone)} · {usd(c.tsb)}</span>
                  {t?.status === 'SUCCEEDED' ? (
                    <button type="button" className="bpbtn ib" onClick={() => onPick(c.claimId)}>Follow</button>
                  ) : t || queued === c.claimId ? (
                    <span className="cet-tag run">tracing…</span>
                  ) : (
                    <button type="button" className="bpbtn ib" onClick={() => trace(c.claimId, `${paShort(c.pa)} ${c.measure}`.slice(0, 150))} title="Runs a traced ReCET job on this claim (about a minute)">Trace it</button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {!out && <p className="cet-note mt-2">Ask for any kind of claim; Cortex reads the question into filters over the 1.6 million loaded claims. Tracing a new one runs ReCET on it (about a minute).</p>}
    </div>
  );
}

function Code({ s }: { s: Step }) {
  const [copied, setCopied] = useState<number | null>(null);
  return (
    <div className="grid gap-3">
      {s.code.map((c, i) => (
        <div key={i} className="min-w-0">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <code className="text-[12.5px] font-semibold">{c.file}</code>
            <button type="button" className="bpbtn ib ml-auto" onClick={async () => {
              try { await navigator.clipboard.writeText(c.code); setCopied(i); } catch { setCopied(-1); }
              setTimeout(() => setCopied(null), 1500);
            }}>{copied === i ? 'Copied' : copied === -1 ? 'Copy blocked' : 'Copy code'}</button>
          </div>
          <pre className="cet-code">{highlight(c.code, c.lang)}</pre>
        </div>
      ))}
    </div>
  );
}

const KW = /\b(SELECT|FROM|WHERE|JOIN|LEFT|ON|AND|OR|GROUP BY|ORDER BY|INSERT INTO|UPDATE|SET|DELETE|CREATE|TABLE|IF NOT EXISTS|ALTER|ADD COLUMN|AS|WITH|SUM|IFF|COALESCE|BEGIN TRANSACTION|COMMIT|CALL|INTO|UNION ALL|def|for|in|if|else|return|import|from|const|await|elif)\b/g;
function highlight(code: string, lang: string) {
  if (lang === 'text') return code;
  return code.split('\n').map((line, i) => {
    const c = lang === 'sql' ? line.indexOf('--') : line.indexOf('#') >= 0 && !line.includes("'#") ? line.indexOf('#') : lang === 'ts' ? line.indexOf('//') : -1;
    const body = c >= 0 ? line.slice(0, c) : line;
    const cm = c >= 0 ? line.slice(c) : '';
    const parts: React.ReactNode[] = [];
    let last = 0;
    body.replace(KW, (m, _g, off: number) => {
      parts.push(body.slice(last, off), <span key={off} className="k">{m}</span>);
      last = off + m.length;
      return m;
    });
    parts.push(body.slice(last));
    return <span key={i}>{parts}{cm && <span className="c">{cm}</span>}{'\n'}</span>;
  });
}

// ---------------------------------------------------------------- inputs and outputs per step
type KV = [string, unknown][];
function elecPart(d: Detail): Part | undefined {
  return d.trace?.meta?.parts?.find((p) => p.stream === 'elec' && p.test === 'TRC' && (p.part ?? 0) === 0);
}
function gasPart(d: Detail): Part | undefined {
  return d.trace?.meta?.parts?.find((p) => p.stream === 'gas' && p.test === 'TRC');
}
const qrows = (d: Detail, stream: string) => d.quarters.filter((q) => q.STREAM === stream && q.COST_TEST === 'TRC' && String(q.PART) === '0');

function io(s: Step, d: Detail): { input: KV; output: KV; checks?: { label: string; ok: boolean }[]; note?: string; chart?: React.ReactNode } {
  const m = d.measureRow ?? {};
  const r = d.result ?? {};
  const raw = d.raw ?? {};
  const ep = elecPart(d);
  const gp = gasPart(d);
  switch (s.n) {
    case 1:
      return {
        input: d.sandbox ? [['source', 'CET sandbox file (not filed)'], ['program', d.sandbox.program]] : [['batch', raw.BATCH_ID], ['loaded', String(raw.LOADED_AT ?? '').slice(0, 19)], ['file shape', 'DATA_CLEAN_ALL_PAS_CLAIMS_RECORDS (365 columns)']],
        output: d.sandbox
          ? [['CEInputID', m.CEInputID], ['PrgID', m.PrgID], ['MeasureID', m.MeasureID], ['NumUnits', m.NumUnits], ['AC_Climate_Zone', m.AC_Climate_Zone]]
          : (['CLAIM_ID', 'PA', 'PROGRAM_ID', 'CLAIM_YEAR_QUARTER', 'MEASURE_ID', 'MEASURE_DESCRIPTION', 'MEASURE_SECTOR', 'CLIMATE_ZONE', 'NUMBER_OF_UNITS', 'NORMALIZING_UNIT', 'UNIT_KWH_FIRST_BASELINE', 'UNIT_THERM_FIRST_BASELINE'] as const).map((k) => [k, raw[k]]),
      };
    case 2: {
      const rules: { label: string; ok: boolean }[] = [
        { label: 'CEInputID present (blank_id)', ok: !!m.CEInputID },
        { label: 'ClaimYearQuarter looks like 2028Q1 (bad_claim_year_quarter)', ok: /^\d{4}Q[1-4]$/.test(String(m.ClaimYearQuarter ?? '')) },
        { label: 'IOU_AC_Territory is PGE, SCE, SCG or SDGE (bad_iou)', ok: ['PGE', 'SCE', 'SCG', 'SDGE'].includes(String(m.IOU_AC_Territory)) },
        { label: 'NumUnits and EUL_Yrs given (blank_required_value)', ok: m.NumUnits !== null && m.NumUnits !== undefined && m.EUL_Yrs !== null && m.EUL_Yrs !== undefined },
        { label: 'EUL_Yrs and RUL_Yrs not negative (negative_life)', ok: (num(m.EUL_Yrs) ?? 0) >= 0 && (num(m.RUL_Yrs) ?? 0) >= 0 },
        { label: 'RUL_Yrs not above EUL_Yrs (rul_above_eul)', ok: (num(m.RUL_Yrs) ?? 0) <= (num(m.EUL_Yrs) ?? 0) },
      ];
      return {
        input: [['CEInputID', m.CEInputID], ['ClaimYearQuarter', m.ClaimYearQuarter], ['IOU_AC_Territory', m.IOU_AC_Territory], ['NumUnits', m.NumUnits], ['EUL_Yrs', m.EUL_Yrs], ['RUL_Yrs', m.RUL_Yrs]],
        output: [['errors', d.findings.filter((x) => x.SEVERITY === 'error').length], ['warnings', d.findings.filter((x) => x.SEVERITY === 'warning').length], ['info', d.findings.filter((x) => x.SEVERITY === 'info').length], ['job status', d.job?.STATUS]],
        checks: rules,
        note: 'The rules ReCET applies to this row, re-checked here on the frozen Measure row; the job’s own findings are in the dataset below.',
      };
    }
    case 3:
      return {
        input: [['AC_Elec_Impact_Profile', m.AC_Elec_Impact_Profile], ['IOU_AC_Territory', m.IOU_AC_Territory], ['AC_Elec_Target_Sector', m.AC_Elec_Target_Sector], ['AC_Climate_Zone', m.AC_Climate_Zone], ['AC_Gas_Impact_Profile', m.AC_Gas_Impact_Profile], ['AC_Gas_Target_Sector', m.AC_Gas_Target_Sector]],
        output: [
          ['profile', ep?.profile ?? '(no hourly profile: unshaped)'], ['stored shape id', ep?.shape_id], ['shape zone', ep?.shape_zone], ['profile drawn on year', ep?.represents_year], ['days shifted to the ACC calendar', ep?.shift_days],
          ['priced on (ACC rows)', ep?.terms?.map((t) => `${t.iou} ${t.cz}, ${t.test}, ACC ${t.acc}, ${t.column} x ${t.coef}`).join('; ')], ['gas profile, sector', gp ? `${gp.profile}, ${gp.sector}` : '(no gas)'],
          ['ProfileSource', r.ProfileSource],
        ],
      };
    case 4: {
      const Q = num(m.NumUnits), ir = num(m.InstallationRatekWh) ?? 1, rr = num(m.RealizationRatekWh) ?? 1, a1 = num(m.UnitkWh1stBaseline), ntg = num(m.NTGRkWh);
      const meb = num((d.job?.SETTINGS as Record<string, unknown>)?.market_effects) ?? 0;
      const gross = Q !== null && a1 !== null ? Q * ir * rr * a1 : null;
      const rul = num(m.RUL_Yrs) ?? 0;
      return {
        input: [['NumUnits (Q)', m.NumUnits], ['InstallationRatekWh (IR)', m.InstallationRatekWh], ['RealizationRatekWh (RR)', m.RealizationRatekWh], ['UnitkWh1stBaseline (a1)', m.UnitkWh1stBaseline], ['NTGRkWh', m.NTGRkWh], ['market effects (MEB)', meb], ['EUL_Yrs', m.EUL_Yrs], ['UnitTherm1stBaseline', m.UnitTherm1stBaseline]],
        output: [['FirstYearGrossKWh', r.FirstYearGrossKWh], ['FirstYearNetKWh', r.FirstYearNetKWh], ['AnnualNetKWh', r.AnnualNetKWh], ['LifecycleNetKWh', r.LifecycleNetKWh], ['FirstYearNetThm', r.FirstYearNetThm], ['LifecycleNetThm', r.LifecycleNetThm]],
        checks: rul === 0 && gross !== null
          ? [
              { label: `Q x IR x RR x a1 = ${f(gross)} vs FirstYearGrossKWh ${f(r.FirstYearGrossKWh)}`, ok: close(gross, num(r.FirstYearGrossKWh)) },
              { label: `gross x (NTG + MEB) = ${f(gross * ((ntg ?? 0) + meb))} vs FirstYearNetKWh ${f(r.FirstYearNetKWh)}`, ok: close(gross * ((ntg ?? 0) + meb), num(r.FirstYearNetKWh)) },
            ]
          : undefined,
        note: 'Recomputed here from the frozen Measure row with ReCET’s formula (RUL = 0); a mismatch would mean a field read differently.',
      };
    }
    case 5: {
      const c26 = d.combo.find((c) => c.ACC_VERSION === '2026');
      const yr = d.months.reduce((a, x) => a + (num(x.SP) ?? 0), 0);
      return {
        input: [['route', c26?.COMBO_ID ?? `${m.IOU_AC_Territory}|${m.AC_Climate_Zone}|${m.AC_Elec_Target_Sector}|${m.AC_Elec_Impact_Profile}`], ['profile id', c26?.PROFILE_ID ?? ep?.shape_id], ['ACC rows', c26 ? `${c26.ACC_IOU} ${c26.ACC_ZONE} (${c26.ROUTE})` : '—']],
        output: [
          [`this claim’s ACC (${d.firstAcc}) $ per annual kWh`, yr ? `$${yr.toFixed(4)}` : '—'],
          ['library combo, 2026 ACC: total $/kWh', c26 ? `$${f(c26.TOTAL)}` : 'not built'],
          ['  of which generation capacity', c26 ? `$${f(c26.GEN_CAPACITY)}` : '—'], ['  energy', c26 ? `$${f(c26.ENERGY)}` : '—'], ['  transmission + distribution', c26 ? `$${f((num(c26.TRANSMISSION) ?? 0) + (num(c26.DISTRIBUTION) ?? 0))}` : '—'],
          ['share of value 4-9 pm', c26 ? `${Math.round((num(c26.VALUE_SHARE_4_9PM) ?? 0) * 100)}%` : '—'], ['peak-value hour', c26 ? `${c26.PEAK_HOUR}:00` : '—'],
        ],
        note: `The combo library (CEDARS_PROTO_CET_COMBO) is built on the 2026 and 2024 ACCs; this claim was traced on the ${d.trace?.acc} ACC it was filed on, so its first-year value uses that ACC’s ${d.firstAcc} prices.`,
      };
    }
    case 6: {
      const qty = num(ep?.qty_1st);
      const share = d.months.reduce((a, x) => a + (num(x.S) ?? 0), 0);
      const vals = d.day.map((h) => (num(h.SHAPE) ?? 0) * (num(h.PRICE) ?? 0) * (qty ?? 0));
      return {
        input: [['annual net kWh priced (QTY)', ep?.qty_1st], ['profile', ep?.profile], ['ACC year shown', d.firstAcc], ['day shown', 'Aug 19 (a summer weekday on the 2018 ACC calendar)']],
        output: [['shares over the year (should be 1)', share.toFixed(6)], ['peak hour that day', d.day.length ? `${d.day.reduce((b, h, i) => ((num(h.SHAPE) ?? 0) * (num(h.PRICE) ?? 0) > (num(d.day[b].SHAPE) ?? 0) * (num(d.day[b].PRICE) ?? 0) ? i : b), 0)}:00` : '—'], ['that day’s value', usd(vals.reduce((a, b) => a + b, 0))]],
        checks: [{ label: 'the profile’s 8,760 shares add up to 1', ok: Math.abs(share - 1) < 1e-3 }],
        chart: d.day.length === 24 ? (
          <Line24 series={[{ name: 'kWh', values: d.day.map((h) => (num(h.SHAPE) ?? 0) * (qty ?? 0)), color: 'var(--chart-1)' }]} fmt={(v) => `${fmtNum(v)} kWh`} label="Net kWh saved by hour, Aug 19" height={170} />
        ) : null,
      };
    }
    case 7: {
      const rq = num(ep?.rate_qtr ?? gp?.rate_qtr);
      const base = num(d.trace?.meta?.base_year ?? ep?.base_year);
      const q0 = qrows(d, ep ? 'elec' : 'gas')[0];
      const qac = q0 && base !== null ? (Number(q0.CAL_YEAR) - base) * 4 + (Number(q0.QUARTER) - 1) : null;
      const df = rq !== null && qac !== null ? 1 / (1 + rq) ** qac : null;
      return {
        input: [['PA (discounting)', d.programCostRow?.PA ?? m.IOU_AC_Territory], ['DiscountRateQtr', rq], ['DiscountRateAnnual', d.trace?.meta?.discount_rate_annual], ['First Year F', base], ['EUL_Yrs', m.EUL_Yrs], ['claim quarter', m.ClaimYearQuarter]],
        output: [['quarters priced', qrows(d, ep ? 'elec' : 'gas').length], ['k = 0 quarter', q0 ? `${q0.CAL_YEAR} Q${q0.QUARTER}` : '—'], ['Qac(0)', qac], ['DF(0)', q0?.DISCOUNT], ['last quarter weight', qrows(d, ep ? 'elec' : 'gas').slice(-1)[0]?.WEIGHT]],
        checks: df !== null && q0 ? [{ label: `1 / (1 + ${rq}) ^ ${qac} = ${f(df, 8)} vs DF(0) ${f(q0.DISCOUNT, 8)}`, ok: close(df, num(q0.DISCOUNT), 1e-9) }] : undefined,
      };
    }
    case 8: {
      const ev = qrows(d, 'elec').reduce((a, q) => a + (num(q.VALUE) ?? 0), 0);
      const gv = qrows(d, 'gas').reduce((a, q) => a + (num(q.VALUE) ?? 0), 0);
      const comp = Object.entries(d.components).reduce((a, [, v]) => a + v, 0);
      const k0 = qrows(d, 'elec')[0];
      return {
        input: [['quarter 0: QTY', k0?.QTY], ['weight w(0)', k0?.WEIGHT], ['DF(0)', k0?.DISCOUNT], ['U(0) $ per annual kWh', k0?.U]],
        output: [['quarter 0 value = QTY x w x DF x U', k0 ? usd(Number(k0.VALUE)) : '—'], ['electric lifetime value (sum of quarters)', usd(ev)], ['gas lifetime value', usd(gv)], ['ElecBen', usd(num(r.ElecBen))], ['ElecSupplyCost', usd(num(r.ElecSupplyCost))], ['GasBen', usd(num(r.GasBen))], ['sum of ACC components', usd(comp)]],
        checks: [
          { label: `sum of electric quarters ${usd(ev)} = ElecBen - ElecSupplyCost ${usd((num(r.ElecBen) ?? 0) - (num(r.ElecSupplyCost) ?? 0))}`, ok: close(ev, (num(r.ElecBen) ?? 0) - (num(r.ElecSupplyCost) ?? 0), 1e-6) },
          { label: `sum of gas quarters ${usd(gv)} = GasBen - GasSupplyCost ${usd((num(r.GasBen) ?? 0) - (num(r.GasSupplyCost) ?? 0))}`, ok: close(gv, (num(r.GasBen) ?? 0) - (num(r.GasSupplyCost) ?? 0), 1e-6) },
          ...(Object.keys(d.components).length ? [{ label: `sum of the ${Object.keys(d.components).length} ACC components ${usd(comp)} = electric + gas value ${usd(ev + gv)}`, ok: close(comp, ev + gv, 1e-4) }] : []),
        ],
      };
    }
    case 9:
      return {
        input: [['ProgramCost row (frozen)', Object.entries(d.programCostRow ?? {}).filter(([k, v]) => typeof v === 'number' && v !== 0 && k !== 'PrgYear').map(([k, v]) => `${k} ${usd(v as number)}`).join(', ') || 'all 0'], ['UnitMeaCost1stBaseline', m.UnitMeaCost1stBaseline], ['UnitEndUserRebate', m.UnitEndUserRebate], ['NTGRCost', m.NTGRCost]],
        output: [['RebatesandIncentsPV', usd(num(r.RebatesandIncentsPV))], ['GrossMeasCostPV', usd(num(r.GrossMeasCostPV))], ['NetParticipantCostAdjustedPV', usd(num(r.NetParticipantCostAdjustedPV))], ['WeightedBenefits (share)', f(r.WeightedBenefits)], ['WeightedProgramCost', usd(num(r.WeightedProgramCost))],
          ...(['WtdAdminCostsOverheadAndGA', 'WtdMarketingOutreach', 'WtdDIActivity', 'WtdEMV'] as const).map((k) => [k, usd(num(r[k]))] as [string, unknown])],
      };
    case 10: {
      const trc = num(r.TRCBen) !== null && num(r.TRCCost) ? (num(r.TRCBen) as number) / (num(r.TRCCost) as number) : null;
      return {
        input: [['TRCBen', usd(num(r.TRCBen))], ['TRCCost', usd(num(r.TRCCost))], ['PACBen', usd(num(r.PACBen))], ['PACCost', usd(num(r.PACCost))]],
        output: [['TotalSystemBenefit', usd(num(r.TotalSystemBenefit))], ['TRCRatio', f(r.TRCRatio)], ['PACRatio', f(r.PACRatio)], ['RIMRatio', f(r.RIMRatio)], ['cost-test set', r.Used_CostTestSet], ['ACC', r.Used_ACCVersion]],
        checks: trc !== null ? [{ label: `TRCBen / TRCCost = ${trc.toFixed(4)} vs TRCRatio ${f(r.TRCRatio)}`, ok: close(trc, num(r.TRCRatio), 1e-6) }] : undefined,
      };
    }
    case 11: {
      const pairs: [string, unknown, unknown][] = [
        ['TotalSystemBenefit', raw.TOTAL_SYSTEM_BENEFIT, r.TotalSystemBenefit], ['ElecBen', raw.ELECTRIC_BENEFITS, r.ElecBen], ['GasBen', raw.GAS_BENEFITS, r.GasBen],
        ['TRCCost', raw.TRC_COST, r.TRCCost], ['TRC', raw.TRC, r.TRCRatio], ['FirstYearNetKWh', raw.FIRST_YEAR_NET_KWH, r.FirstYearNetKWh],
      ];
      return {
        input: d.sandbox ? [['claim', 'a sandbox claim: nothing filed to compare']] : pairs.map(([k, a]) => [`filed ${k}`, typeof a === 'number' || num(a) !== null ? (k === 'TRC' || k === 'FirstYearNetKWh' ? f(a) : usd(num(a))) : a]),
        output: d.sandbox ? [] : pairs.map(([k, a, b]) => [`ReCET ${k}`, `${k === 'TRC' || k === 'FirstYearNetKWh' ? f(b) : usd(num(b))} (${pct(num(b), num(a))})`]),
        checks: [
          ...(d.trace?.checks ?? []).filter((c) => c.name !== 'capture').map((c) => ({ label: `trace ${c.name}: ${c.detail}`, ok: c.passed })),
          ...d.checks.map((c) => ({ label: `job ${String(c.CHECK_NAME)}${c.DETAIL ? `: ${String(c.DETAIL).slice(0, 90)}` : ''}`, ok: String(c.PASSED) === 'true' })),
        ],
        note: d.sandbox ? undefined : `Filed values came from the CET release that priced the claim (${String(raw.CLAIM_YEAR_QUARTER ?? '')}); this trace is ReCET hourly on the filing’s ACC, so small differences from the filed CET are expected and shown, not hidden.`,
      };
    }
    default: {
      const rc = d.receipt;
      return {
        input: [['job', d.job?.JOB_ID], ['settings', JSON.stringify(d.job?.SETTINGS ?? {})], ['created by', d.job?.CREATED_BY], ['finished', String(d.job?.FA ?? '').slice(0, 19)]],
        output: rc
          ? [['engine', `ReCET ${rc.engine}`], ['zip SHA-256', rc.zip], ['adapter SHA-256', rc.adapter], ['pins match', rc.pinsMatch ? 'yes' : 'no'], ['reference tables read', `${rc.reference.length} (each with its SHA-256)`], ['packages', Object.entries(rc.packages).map(([k, v]) => `${k} ${v}`).join(', ')], ['priced in', rc.seconds ? `${rc.seconds.toFixed(1)} s` : '—'], ['run-folder files', d.files.length]]
          : [['receipt', 'not written']],
      };
    }
  }
}

function Io({ s, d }: { s: Step; d: Detail }) {
  const x = useMemo(() => io(s, d), [s, d]);
  return (
    <div className="grid gap-3">
      <div className="grid gap-3 lg:grid-cols-2">
        <Kv title="Input" rows={x.input} />
        <Kv title="Output" rows={x.output} />
      </div>
      {x.chart && <div className="cet-card">{x.chart}</div>}
      {x.checks && x.checks.length > 0 && (
        <div className="cet-card">
          <b className="text-sm">Checks</b>
          <ul className="mt-1 grid gap-1">
            {x.checks.map((c, i) => <li key={i} className="text-sm"><span className={`cet-tag ${c.ok ? 'ok' : 'bad'}`}>{c.ok ? 'pass' : 'differs'}</span> {c.label}</li>)}
          </ul>
        </div>
      )}
      {x.note && <p className="cet-note">{x.note}</p>}
    </div>
  );
}

function Kv({ title, rows }: { title: string; rows: KV }) {
  return (
    <div className="cet-card min-w-0">
      <b className="text-sm">{title}</b>
      {rows.length ? (
        <table className="cet-kv mt-1"><tbody>{rows.map(([k, v]) => <tr key={k}><th>{k}</th><td>{typeof v === 'string' ? v : f(v)}</td></tr>)}</tbody></table>
      ) : <p className="cet-note">—</p>}
    </div>
  );
}

// ---------------------------------------------------------------- datasets
function Dataset({ k, d }: { k: string; d: Detail }) {
  const qty = num(elecPart(d)?.qty_1st) ?? 0;
  switch (k) {
    case 'upload':
    case 'rawClaim':
      return d.raw ? <KvTable o={d.raw} note="The claim row as loaded (the fields the CET reads; the full row has 365 columns)." /> : <p className="cet-note">A sandbox claim has no filed row: its Measure row is the frozen input.</p>;
    case 'measureRow':
      return <KvTable o={d.measureRow ?? {}} note="The frozen Measure row ReCET priced (EEOPS_BCA_JOB_INPUT, KIND measure): 74 CET fields." />;
    case 'programCost':
      return <KvTable o={d.programCostRow ?? {}} note="The frozen ProgramCost row (this claim is its own pool, PrgID program~claim, so its filed costs are kept)." />;
    case 'findings':
      return <Grid rows={d.findings} note="ReCET’s preflight and filing-rule findings for this job." />;
    case 'route':
      return <Grid rows={(d.trace?.meta?.parts ?? []).map((p) => ({ stream: p.stream, test: p.test, part: p.part, profile: p.profile, shape_id: p.shape_id, zone: p.zone ?? p.sector, iou: p.iou, represents_year: p.represents_year, shift_days: p.shift_days, rate_qtr: p.rate_qtr, eul: p.eul, rul: p.rul, qty_1st: p.qty_1st, terms: p.terms?.map((t) => `${t.iou} ${t.cz} ${t.test} ACC ${t.acc}`).join('; ') }))} note="EEOPS_BCA_TRACE.META: the route ReCET took for each stream and cost test." />;
    case 'combo':
      return <Grid rows={d.combo} note="The combo library rows for this claim’s route (2026 and 2024 ACC), $ per annual kWh by component." />;
    case 'profiles':
      return <Grid rows={d.months.map((x) => ({ month: x.M, hours: x.N, share_of_annual_kWh: x.S, value_per_annual_kWh: x.SP }))} note={`The profile’s share of annual kWh by month, and its value at the ${d.firstAcc} ACC prices (EEOPS_BCA_TRACE_HOURLY summed by month).`} />;
    case 'accElec':
    case 'hours':
      return <Grid rows={d.day.map((h, i) => ({ hour: i, hour_of_year: h.H, shape: h.SHAPE, price_per_kWh: h.PRICE, of_which_TD: h.PRICE_TD, kWh: (num(h.SHAPE) ?? 0) * qty, value: (num(h.SHAPE) ?? 0) * (num(h.PRICE) ?? 0) * qty }))} note={`EEOPS_BCA_TRACE_HOURLY for Aug 19, ${d.firstAcc}: the aligned shape, the TRC avoided cost ($/kWh) of the route’s ACC rows, and kWh / $ for this claim.`} />;
    case 'accGas':
      return <Grid rows={d.gasMonths.map((g) => ({ acc_year: g.ACC_YEAR, month: g.MONTH, share: g.SHARE, price_per_therm: g.PRICE, ...Object.fromEntries(Object.entries(g.C).map(([c, v]) => [COMPONENT_LABEL[c] ?? c, v])) }))} note="EEOPS_BCA_TRACE_GAS: the gas profile’s monthly share and the TRC gas avoided cost by component." />;
    case 'runParams':
      return <KvTable o={{ PA: d.programCostRow?.PA, DiscountRateQtr: elecPart(d)?.rate_qtr ?? gasPart(d)?.rate_qtr, DiscountRateAnnual: d.trace?.meta?.discount_rate_annual, FirstYear: d.trace?.meta?.base_year, ACC_calendar_year: d.trace?.meta?.acc_calendar_year }} note="The run parameters this claim was discounted with (CET E3Settings, via ReCET)." />;
    case 'savings':
      return <KvTable o={Object.fromEntries(Object.entries(d.result ?? {}).filter(([kk]) => /KWh|Thm|NTG|Rate|EUL|RUL|NumUnits/.test(kk)))} note="EEOPS_BCA_RESULT: the claim’s savings quantities." />;
    case 'quarters':
      return <Grid rows={d.quarters.filter((q) => q.COST_TEST === 'TRC')} note="EEOPS_BCA_TRACE_QTR (TRC): one row per quarter of life per stream; SUM(VALUE) = the stream’s lifetime value." />;
    case 'benefits':
      return <Grid rows={d.benefit.map((b) => ({ fuel: b.FUEL, component: COMPONENT_LABEL[String(b.COMPONENT)] ?? b.COMPONENT, nominal: b.USD, present_value: b.PV }))} note="EEOPS_BCA_TRACE_BENEFIT: TRC benefits by ACC component, nominal and discounted to the First Year." />;
    case 'costs':
      return <KvTable o={Object.fromEntries(Object.entries(d.result ?? {}).filter(([kk]) => /Cost|Incent|Wtd|Weighted|Rebate|Participant/.test(kk) && !/Ratio/.test(kk)))} note="EEOPS_BCA_RESULT: participant and program costs." />;
    case 'tests':
      return <KvTable o={Object.fromEntries(Object.entries(d.result ?? {}).filter(([kk]) => /Ben$|Cost$|Ratio|TotalSystemBenefit/.test(kk)))} note="EEOPS_BCA_RESULT: the cost tests." />;
    case 'checks':
      return <Grid rows={[...(d.trace?.checks ?? []).map((c) => ({ source: 'trace', name: c.name, expected: c.expected, actual: c.actual, passed: c.passed, detail: c.detail })), ...d.checks.map((c) => ({ source: 'job', name: c.CHECK_NAME, expected: c.EXPECTED, actual: c.ACTUAL, passed: c.PASSED, detail: c.DETAIL }))]} note="EEOPS_BCA_TRACE.CHECKS and EEOPS_BCA_CHECK." />;
    case 'receipt':
      return d.receipt ? (
        <div className="grid gap-3">
          <Grid rows={d.receipt.reference.map((x) => ({ table: x.table, rows: x.rows, sha256: x.sha256, file: x.rel_path }))} note="Every reference table the run read, with its SHA-256 (EEOPS_BCA_RECEIPT.REFERENCE)." />
          <Grid rows={d.files} note="The run folder’s files (EEOPS_BCA_FILE, on stage EEOPS_BCA_RUNS)." />
        </div>
      ) : <p className="cet-note">No receipt.</p>;
    default:
      return null;
  }
}

function KvTable({ o, note }: { o: Record<string, unknown>; note: string }) {
  const e = Object.entries(o);
  return (
    <div className="grid gap-1">
      <div className="cet-ds"><table><tbody>{e.map(([k, v]) => <tr key={k}><th className="!static">{k}</th><td className={num(v) !== null ? 'num' : ''}>{typeof v === 'object' && v !== null ? JSON.stringify(v) : f(v, 6)}</td></tr>)}</tbody></table></div>
      <p className="cet-note">{note} {e.length} fields.</p>
    </div>
  );
}

function Grid({ rows, note }: { rows: Row[]; note: string }) {
  if (!rows.length) return <p className="cet-note">{note} No rows.</p>;
  const cols = Object.keys(rows[0]);
  return (
    <div className="grid gap-1">
      <div className="cet-ds">
        <table>
          <thead><tr>{cols.map((c) => <th key={c}>{c}</th>)}</tr></thead>
          <tbody>{rows.slice(0, 200).map((r, i) => <tr key={i}>{cols.map((c) => <td key={c} className={num(r[c]) !== null && typeof r[c] !== 'boolean' ? 'num' : ''} title={String(r[c] ?? '')}>{typeof r[c] === 'boolean' ? (r[c] ? 'yes' : 'no') : f(r[c], 6)}</td>)}</tr>)}</tbody>
        </table>
      </div>
      <p className="cet-note">{note} {rows.length.toLocaleString()} row{rows.length > 1 ? 's' : ''}{rows.length > 200 ? ', first 200 shown' : ''}.</p>
    </div>
  );
}
