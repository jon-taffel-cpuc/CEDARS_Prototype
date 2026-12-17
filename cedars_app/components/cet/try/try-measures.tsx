'use client';

/**
 * Try measures: Program -> Claims -> Review -> Run, on ReCET (prototype #cet).
 * The program step reads ProgramCost on record (or estimates it), the claims
 * step reads a CSV (drop, choose, paste or a sample built from the program's
 * real measures), the review step is lib/cet.review over the zTRM lookup, and
 * the run step writes a real ReCET job. Nothing here is filed.
 */

import { useProgram, usePrograms, useShares, lookupIds, type ProgramDetail } from '@/components/cet/api';
import { FieldReference } from '@/components/cet/try/field-reference';
import { ReviewStep } from '@/components/cet/try/review';
import { RunStep } from '@/components/cet/try/run';
import { SelectField, TextField, NumField } from '@/components/bp/editor';
import {
  COST_FIELDS,
  MIN_FIELDS,
  NO_TOGGLES,
  ZTRM,
  ZTRM_LONG,
  nextQuarter,
  programCost,
  readClaims,
  review,
  SEGMENT_OPTIONS,
  SECTORS,
  SRC,
  toCsv,
  zoneLabel,
  type CostField,
  type Lookup,
  type ProgramCtx,
  type ReadClaims,
  type Toggles,
} from '@/lib/cet';
import { PAS, paShort, usd } from '@/lib/cedars-meta';
import { useMemo, useState } from 'react';

const IOU = ['PGE', 'SCE', 'SCG', 'SDGE'];
type Mode = ProgramCtx['mode'];
type Sample = 'min' | 'messy' | 'all';

export function TryMeasures() {
  // ---------------- program
  const [mode, setMode] = useState<Mode>('existing');
  const [pa, setPa] = useState('PGE');
  const [prgId, setPrgId] = useState<string | null>(null);
  const [np, setNp] = useState({ name: '', segment: 'Resource Acquisition', sector: 'Residential', budget: null as number | null, territory: 'PGE' });
  const [overhead, setOverhead] = useState(false);
  const [typed, setTyped] = useState<Partial<Record<CostField, number | null>>>({});
  const programs = usePrograms(pa);
  const list = programs.data?.programs ?? [];
  const chosen = prgId && list.some((p) => p.id === prgId) ? prgId : list[0]?.id ?? null;
  const detail = useProgram(mode === 'existing' ? chosen : null);
  const shareSeg = mode === 'shell' ? 'Resource Acquisition' : np.segment;
  const shares = useShares(pa, shareSeg, mode === 'new' || (mode === 'shell' && overhead));
  const isIou = IOU.includes(pa);
  const territory = mode === 'existing' ? detail.data?.territory ?? (isIou ? pa : 'PGE') : isIou ? pa : np.territory;
  const ctx: ProgramCtx | null = useMemo(() => {
    const zones = programs.data?.zones?.[territory] ?? [];
    if (mode === 'existing') {
      const d = detail.data;
      if (!d) return null;
      return { mode, prgId: d.id, name: d.name, pa: d.pa, territory, zones, known: [d.id], defaultQuarter: '2026Q4' };
    }
    if (mode === 'new') return { mode, prgId: `${pa}_NEW1`, name: np.name.trim() || `${paShort(pa)} new program`, pa, territory, zones, known: [], defaultQuarter: '2026Q4' };
    return { mode, prgId: 'SANDBOX-001', name: 'Measure sandbox (shell program)', pa, territory, zones, known: [], defaultQuarter: '2026Q4' };
  }, [mode, detail.data, pa, np.name, territory, programs.data]);

  // ---------------- claims
  const [text, setText] = useState('');
  const [read, setRead] = useState<ReadClaims | null>(null);
  const [lib, setLib] = useState<Lookup | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [toggles, setToggles] = useState<Toggles>(NO_TOGGLES);
  const [dropped, setDropped] = useState<number[]>([]);
  const [over, setOver] = useState(false);

  const raw = useMemo(() => (read ? read.rows.filter((_, i) => !dropped.includes(i)) : []), [read, dropped]);
  const rev = useMemo(() => (ctx && lib && raw.length ? review(raw, lib, ctx, toggles) : null), [raw, lib, ctx, toggles]);
  const incentives = useMemo(
    () => (rev ? rev.rows.reduce((a, r) => a + Number(r.v.NumUnits || 0) * Number(r.v.UnitEndUserRebate || 0) + Number(r.v.NumUnits || 0) * (Number(r.v.UnitIncentiveToOthers || 0) + Number(r.v.UnitDirectInstallLab || 0) + Number(r.v.UnitDirectInstallMat || 0)), 0) : 0),
    [rev],
  );
  const costs = useMemo(
    () =>
      programCost(mode, {
        onRecord: detail.data?.onRecord,
        year: detail.data?.year,
        shares: shares.data?.shares,
        incentives,
        budget: np.budget,
        overhead,
        typed,
        label: shares.data?.basis,
      }),
    [mode, detail.data, shares.data, incentives, np.budget, overhead, typed],
  );

  async function look(csv: string) {
    setErr(null);
    const r = readClaims(csv);
    if (!r.rows.length) {
      setErr('No claim rows found. The first line must be the column names.');
      return;
    }
    if (r.rows.length > 500) {
      setErr(`That file has ${r.rows.length.toLocaleString()} rows; the sandbox takes up to 500.`);
      return;
    }
    const missing = MIN_FIELDS.filter(([f]) => f !== 'PrgID' && f !== 'Date' && !r.cols.includes(f)).map(([, l]) => l);
    setBusy(`Looking up ${new Set(r.rows.map((x) => x.MeasureID)).size} measures in ${ZTRM}…`);
    try {
      const l = await lookupIds(r.rows.map((x) => x.MeasureID ?? '').filter(Boolean));
      setRead(r);
      setLib(l);
      setToggles(NO_TOGGLES);
      setDropped([]);
      if (missing.length) setErr(`Missing column${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}. Those cells need attention below.`);
      setTimeout(() => document.getElementById('cet-review')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Lookup failed');
    } finally {
      setBusy(null);
    }
  }

  async function sample(kind: Sample) {
    if (!ctx) return;
    setBusy('Building a sample from real measures…');
    try {
      const sector = mode === 'existing' ? detail.data?.sector ?? 'Residential' : mode === 'new' ? np.sector : 'Residential';
      const csv = await buildSample(kind, ctx, detail.data ?? null, (SECTORS as readonly string[]).includes(sector) ? sector : 'Residential');
      setText(csv);
      await look(csv);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not build the sample');
      setBusy(null);
    }
  }

  async function addMeasure(id: string) {
    const l = await lookupIds([id]);
    setLib((cur) => (cur ? { entries: { ...cur.entries, ...l.entries }, match: { ...cur.match, ...l.match } } : l));
  }

  const loaded = !!rev;
  const attention = rev ? rev.rows.filter((r) => r.attention).length : 0;
  const steps = [
    { label: 'Program', done: !!ctx },
    { label: 'Claims', done: loaded },
    { label: 'Review', done: loaded && attention === 0 },
    { label: 'Run', done: false },
  ];

  return (
    <div className="grid gap-5">
      <p className="cet-note">Ad-hoc runs on ReCET, the CET rebuild that runs in Snowflake. Nothing here is filed.</p>
      <ol className="cet-steps" aria-label="Steps">
        {steps.map((s, i) => (
          <li key={s.label} className={`cet-step ${s.done ? 'done' : ''} ${!s.done && steps.slice(0, i).every((x) => x.done) ? 'on' : ''}`}>
            <span className="dot" aria-hidden="true">{s.done ? '✓' : i + 1}</span>
            <span>{s.label}</span>
          </li>
        ))}
      </ol>

      <div className="grid gap-5 lg:grid-cols-2">
        {/* ---------------- 1. Program */}
        <section className="cet-card" aria-labelledby="cet-s1">
          <h2 id="cet-s1" className="text-xl font-bold">1. Program</h2>
          <p className="cet-note mt-1">
            Every claim belongs to a program, even here. Add what-if claims to a real program, sketch a hypothetical one, or use a shell just to see how measures perform.
          </p>
          <div className="cet-seg mt-3 grid w-full grid-cols-3" role="group" aria-label="Program mode">
            {([['existing', 'What-if on a program'], ['new', 'Hypothetical program'], ['shell', 'Shell program']] as [Mode, string][]).map(([m, l]) => (
              <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)}>{l}</button>
            ))}
          </div>
          <div className="cet-ctl mt-3">
            <div className="w-44"><SelectField label="Program administrator" value={pa} options={PAS.map((p) => [p.id, p.short])} onChange={(v) => { setPa(v); setPrgId(null); }} /></div>
            {mode === 'existing' && (
              <div className="min-w-0 flex-1 basis-64">
                <SelectField
                  label={programs.isLoading ? 'Program (loading…)' : 'Program'}
                  value={chosen ?? ''}
                  options={list.map((p) => [p.id, `${p.name} (${p.id})`])}
                  onChange={setPrgId}
                  disabled={!list.length}
                />
              </div>
            )}
            {mode !== 'existing' && !isIou && (
              <div className="w-40"><SelectField label="Avoided costs of" value={np.territory} options={IOU.map((t) => [t, paShort(t)])} onChange={(v) => setNp({ ...np, territory: v })} /></div>
            )}
          </div>
          {mode === 'existing' && programs.data && !list.length && <p className="cet-note mt-2">{paShort(pa)} has no resource programs with incentives in the loaded claims.</p>}
          {programs.isError && <p className="mt-2 text-sm text-destructive">{(programs.error as Error).message}</p>}
          {mode === 'new' && (
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <TextField label="Program name" value={np.name} placeholder="e.g. Heat Pump Ready Homes" onChange={(v) => setNp({ ...np, name: v })} />
              <SelectField label="Segment" value={np.segment} options={[...SEGMENT_OPTIONS]} onChange={(v) => setNp({ ...np, segment: v })} />
              <SelectField label="Main sector" value={np.sector} options={[...SECTORS]} onChange={(v) => setNp({ ...np, sector: v })} />
              <NumField label="Total budget, optional ($)" hint="leave blank to estimate" value={np.budget} min={0} onChange={(v) => setNp({ ...np, budget: v })} />
            </div>
          )}
          {mode === 'shell' && (
            <label className="mt-3 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={overhead} onChange={(e) => setOverhead(e.target.checked)} /> Add typical program overhead
            </label>
          )}
          {ctx && (
            <p className="mt-3 flex flex-wrap items-center gap-2">
              <b className="min-w-0 break-words">{ctx.name}</b>
              <span className="cet-tag">{ctx.prgId}</span>
              {mode === 'existing' && detail.data?.segment && <span className="cet-tag">{detail.data.segment}</span>}
              {mode === 'new' && <span className="cet-tag">{np.segment}</span>}
              <span className="cet-tag">{paShort(ctx.pa)}</span>
              <span className="cet-tag run">{paShort(ctx.territory)} avoided costs</span>
            </p>
          )}
          {mode === 'existing' && detail.isLoading && <p className="cet-note mt-3">Loading the program’s costs on record…</p>}
          <CostTable lines={costs} mode={mode} detail={detail.data ?? null} typed={typed} setTyped={setTyped} basis={shares.data?.basis} />
          {mode === 'shell' && <p className="cet-note mt-2">Sandbox runs are never submitted and never change official results.</p>}
        </section>

        {/* ---------------- 2. Claims */}
        <section className="cet-card" aria-labelledby="cet-s2">
          <h2 id="cet-s2" className="text-xl font-bold">2. Claims</h2>
          <p className="cet-note mt-1">Seven fields are enough. Add more columns whenever you have them; your values always win over the lookup.</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {MIN_FIELDS.map(([, l]) => <span key={l} className="cet-tag">{l}</span>)}
          </div>
          <div
            className={`pdrop mt-3 ${over ? 'over' : ''}`}
            onDragOver={(e) => { e.preventDefault(); setOver(true); }}
            onDragLeave={() => setOver(false)}
            onDrop={async (e) => {
              e.preventDefault();
              setOver(false);
              const f = e.dataTransfer.files?.[0];
              if (f) { const t = await f.text(); setText(t); look(t); }
            }}
          >
            <p className="font-semibold">Drop a CSV here, choose a file, or try a sample</p>
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              <label className="bpbtn inline-flex cursor-pointer items-center">
                Choose file
                <input type="file" accept=".csv,text/csv" className="sr-only" onChange={async (e) => { const f = e.target.files?.[0]; if (f) { const t = await f.text(); setText(t); look(t); } }} />
              </label>
              <button type="button" className="bpbtn" disabled={!ctx || !!busy} onClick={() => sample('min')}>Bare minimum</button>
              <button type="button" className="bpbtn" disabled={!ctx || !!busy} onClick={() => sample('messy')}>Messy file</button>
              <button type="button" className="bpbtn" disabled={!ctx || !!busy} onClick={() => sample('all')}>All fields</button>
            </div>
            <p className="cet-note mt-2">Samples use the {mode === 'existing' ? 'program’s most claimed' : 'most claimed'} real measures and their filed climate zones.</p>
          </div>
          <label className="bpfld mt-3">
            <span>Or paste CSV</span>
            <textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} className="min-w-0 rounded-lg border bg-background p-2 font-mono text-[12.5px]" placeholder="Program ID,Date,Measure ID,Sector,Climate zone,Number of units,Normalizing unit" />
          </label>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button type="button" className="bpbtn pri" disabled={!text.trim() || !!busy || !ctx} onClick={() => look(text)}>{busy ? `Calling ${ZTRM}…` : 'Look up and review'}</button>
            {busy && <span className="cet-note" role="status">{busy}</span>}
          </div>
          {err && <p className="mt-2 text-sm text-destructive" role="alert">{err}</p>}
          <p className="cet-note mt-3"><b className="text-foreground">{ZTRM}</b> is a placeholder for the eTRM lookup: {ZTRM_LONG.split(': ')[1]}. It shows what the eTRM connection will fill in; its values are not eTRM’s.</p>
        </section>
      </div>

      {/* ---------------- 3. Review */}
      <section id="cet-review" className="cet-card scroll-mt-24" aria-labelledby="cet-s3">
        <h2 id="cet-s3" className="text-xl font-bold">3. Review assumptions and corrections</h2>
        {!rev ? (
          <p className="cet-note mt-1">Load claims to see what the lookup filled in and what was corrected.</p>
        ) : (
          <ReviewStep
            rev={rev}
            read={read!}
            raw={raw}
            lib={lib!}
            toggles={toggles}
            setToggles={setToggles}
            dropAttention={() => {
              const bad = rev.rows.filter((r) => r.attention).map((r) => r.i);
              const keepIdx = read!.rows.map((_, i) => i).filter((i) => !dropped.includes(i));
              setDropped([...dropped, ...bad.map((i) => keepIdx[i])]);
              setToggles(NO_TOGGLES);
            }}
            addMeasure={addMeasure}
          />
        )}
      </section>

      {/* ---------------- 4. Run */}
      <section className="cet-card" aria-labelledby="cet-s4">
        <h2 id="cet-s4" className="text-xl font-bold">4. Run cost-effectiveness</h2>
        <RunStep ctx={ctx} rev={rev} costs={costs} programName={ctx?.name ?? ''} segment={mode === 'existing' ? detail.data?.segment ?? '' : mode === 'new' ? np.segment : 'Sandbox'} detail={detail.data ?? null} />
      </section>

      <FieldReference />
      <p className="cet-note">
        The engine is ReCET {''}(EE Ops’ CET rebuild, run unmodified inside Snowflake) on the real 2024 and 2026 ACC hourly avoided costs and ReCET’s impact-profile library. Sandbox
        claims take every per-unit value from your file or from {ZTRM}; the fields neither sets come from the {ZTRM} template claim, a filed claim of the same measure.
      </p>
    </div>
  );
}

function CostTable({ lines, mode, detail, typed, setTyped, basis }: {
  lines: ReturnType<typeof programCost>;
  mode: Mode;
  detail: ProgramDetail | null;
  typed: Partial<Record<CostField, number | null>>;
  setTyped: (t: Partial<Record<CostField, number | null>>) => void;
  basis?: string;
}) {
  const shown = mode === 'existing' ? lines.filter((l) => l.amount !== 0 || l.source === 'u') : lines;
  const total = lines.reduce((a, l) => a + l.amount, 0);
  return (
    <div className="mt-4 min-w-0">
      <div className="overflow-x-auto">
        <table className="bptbl">
          <thead>
            <tr><th>Program cost</th><th className="n">Amount</th><th>Source</th></tr>
          </thead>
          <tbody>
            {shown.map((l) => (
              <tr key={l.field}>
                <td className="font-mono text-[12.5px]">{l.field}</td>
                <td className={`n ${SRC[l.source].cls}`}>{usd(l.amount)}</td>
                <td title={l.why}><span className={`cet-tag ${l.source === 'u' ? 'ok' : l.source === 'x' ? 'warn' : ''}`}>{SRC[l.source].label}</span></td>
              </tr>
            ))}
            {!shown.length && (
              <tr><td colSpan={3} className="cet-note">No program costs on record for this program year.</td></tr>
            )}
          </tbody>
          <tfoot>
            <tr><td className="font-semibold">Total</td><td className="n font-semibold">{usd(total)}</td><td /></tr>
          </tfoot>
        </table>
      </div>
      <p className="cet-note mt-1">
        {mode === 'existing' && detail
          ? `On record: PY${detail.year} (claims through ${detail.lastQuarter}), the program’s ${detail.claims.toLocaleString()} claims’ weighted costs summed. Filed TSB ${usd(detail.filed.tsb)}, TRC cost ${usd(detail.filed.trcCost)}.`
          : mode === 'new'
            ? `Estimated from ${basis ?? 'typical'} program-cost shares of incentives in the loaded claims.`
            : 'Costs ReCET spreads over the run’s claims by its share rules.'}
      </p>
      <details className="mt-2">
        <summary className="cursor-pointer text-sm font-semibold text-link">Enter or upload cost lines instead</summary>
        <p className="cet-note mt-2">Minimum ProgramCost fields are PrgID and PrgYear. Any cost line you give wins; the rest stay as shown.</p>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {COST_FIELDS.slice(0, 8).map((f) => (
            <NumField key={f} label={f} value={typed[f] ?? null} min={0} onChange={(v) => setTyped({ ...typed, [f]: v })} />
          ))}
        </div>
        <PasteCosts onRead={(o) => setTyped({ ...typed, ...o })} />
      </details>
    </div>
  );
}

function PasteCosts({ onRead }: { onRead: (o: Partial<Record<CostField, number>>) => void }) {
  const [t, setT] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div className="mt-2 grid gap-2">
      <label className="bpfld">
        <span>Or paste a ProgramCost CSV</span>
        <textarea rows={3} value={t} onChange={(e) => setT(e.target.value)} className="rounded-lg border bg-background p-2 font-mono text-[12.5px]" placeholder="PrgID,PrgYear,AdminCostsOverheadAndGA,EMV" />
      </label>
      <div className="flex items-center gap-2">
        <button type="button" className="bpbtn" onClick={() => {
          const lines = t.trim().split(/\r?\n/);
          if (lines.length < 2) { setMsg('Give a header row and one data row.'); return; }
          const h = lines[0].split(',').map((x) => x.trim());
          const v = lines[1].split(',').map((x) => x.trim());
          const o: Partial<Record<CostField, number>> = {};
          h.forEach((k, i) => { if ((COST_FIELDS as readonly string[]).includes(k) && Number.isFinite(Number(v[i])) && v[i] !== '') o[k as CostField] = Number(v[i]); });
          setMsg(Object.keys(o).length ? `Read ${Object.keys(o).length} cost line(s).` : 'No known cost fields in that file.');
          onRead(o);
        }}>Read cost file</button>
        {msg && <span className="cet-note">{msg}</span>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- samples
const DATES = ['2026-10-03', '2026-10-05', '2026-11-07', '2026-11-09', '2026-11-11', '2026-12-13', '2026-12-15', '2026-12-17', '2026-10-19', '2026-11-21'];

type SampleMeasure = { id: string; desc: string; zones: string[]; sector: string | null; unit: string | null; units: number };

async function sampleMeasures(ctx: ProgramCtx, d: ProgramDetail | null, sector: string): Promise<SampleMeasure[]> {
  const clean = (id: string) => /^[A-Za-z0-9][A-Za-z0-9_-]{2,40}$/.test(id);
  const fromProgram = (d?.measures ?? []).filter((m) => clean(m.id) && m.zones.some((z) => ctx.zones.includes(z)));
  if (fromProgram.length >= 3) return fromProgram.slice(0, 6);
  // the program files no usable measure IDs (custom or meter-based): the most claimed zTRM measures in its main sector
  const r = await fetch('/api/cet/measures?limit=200').then((x) => x.json() as Promise<{ measures: { id: string; desc: string; zones: string[]; sector: string | null; unit: string | null; territories: string[] }[] }>);
  const ok = r.measures.filter((m) => clean(m.id) && m.territories.includes(ctx.territory) && m.zones.some((z) => ctx.zones.includes(z)) && m.sector);
  const inSector = ok.filter((m) => m.sector === sector);
  return (inSector.length >= 3 ? inSector : ok)
    .slice(0, 6)
    .map((m) => ({ id: m.id, desc: m.desc, zones: m.zones, sector: m.sector, unit: m.unit, units: 0 }));
}

/** A ten-row claims file for the program, from real measures; 'messy' puts one known problem in each row. */
async function buildSample(kind: Sample, ctx: ProgramCtx, d: ProgramDetail | null, sector: string): Promise<string> {
  const ms = await sampleMeasures(ctx, d, sector);
  if (!ms.length) throw new Error('No measures to sample for this program and territory.');
  const rows = Array.from({ length: 10 }, (_, i) => {
    const m = ms[i % ms.length];
    const zs = m.zones.filter((z) => ctx.zones.includes(z));
    const z = zs[Math.floor(i / ms.length) % zs.length] ?? zs[0];
    const units = Math.max(1, Math.round(m.units > 0 ? Math.min(m.units, 400) * (0.6 + (i % 4) * 0.25) : 5 + 7 * i));
    return { prg: ctx.prgId, date: DATES[i], id: m.id, sector: m.sector ?? 'Residential', z, units, unit: m.unit ?? 'Each' };
  });
  if (kind === 'min') {
    return toCsv([
      ['Program ID', 'Date', 'Measure ID', 'Sector', 'Climate Zone', 'Number of Units', 'Normalizing Unit'],
      ...rows.map((r) => [r.prg, r.date, r.id, r.sector, zoneLabel(r.z), r.units, r.unit]),
    ]);
  }
  if (kind === 'messy') {
    const out = rows.map((r) => [r.prg, r.date, r.id, r.sector, zoneLabel(r.z), String(r.units), r.unit]);
    const outside = ['15', '1', '16', '7', '3A', '2'].find((z) => !ctx.zones.includes(z)) ?? '15';
    out[0][4] = `cz ${rows[0].z}`;
    out[1][4] = `Zone ${rows[1].z}`;
    out[2][1] = `${Number(rows[2].date.slice(5, 7))}/${Number(rows[2].date.slice(8, 10))}/${rows[2].date.slice(0, 4)}`;
    out[3][3] = { Residential: 'res', Commercial: 'comm', Industrial: 'ind', Agricultural: 'ag', Public: 'pub' }[rows[3].sector] ?? 'res';
    out[4][5] = (1250).toLocaleString('en-US');
    out[5][6] = `${rows[5].unit.toLowerCase()}s`;
    out[6][2] = rows[6].id.replace(/^([A-Z]+)0+(\d)/, '$1$2').toLowerCase();
    out[7][0] = '';
    out[8][2] = 'XYZ-999';
    out[9][4] = `CZ${outside}`;
    return toCsv([['Program ID', 'Date', 'Measure ID', 'Sector', 'Climate Zone', 'Number of Units', 'Normalizing Unit'], ...out]);
  }
  const lib = await lookupIds(rows.map((r) => r.id));
  const head = ['PrgID', 'Date', 'MeasureID', 'Sector', 'E3ClimateZone', 'NumUnits', 'NormUnit', 'UnitkWh1stBaseline', 'UnitTherm1stBaseline', 'UnitMeaCost1stBaseline', 'EUL_Yrs', 'NTGRkWh', 'UnitEndUserRebate'];
  const body = rows.map((r, i) => {
    const e = lib.entries[lib.match[r.id.toUpperCase()] ?? r.id];
    const v = (e && (e.byZone[r.z] ?? e)) || null;
    const kwh = v?.kwh ?? null;
    return [r.prg, r.date, r.id, r.sector, zoneLabel(r.z), r.units, v?.unit ?? r.unit, kwh !== null && i === 2 ? +(kwh * 1.6).toFixed(4) : kwh, v?.therm, v?.cost, v?.eul, v?.ntgKwh, v?.rebate];
  });
  return toCsv([head, ...body]);
}
