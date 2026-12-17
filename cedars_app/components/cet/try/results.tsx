'use client';

/**
 * A sandbox run's results, all from ReCET's own outputs (EEOPS_BCA_RESULT,
 * _HOURLY, _CHECK, _RECEIPT): outcomes by any dimension with include/exclude
 * chips, benefits by ACC component (ReCET's components setting), costs by
 * line as ReCET allocated them, and when the savings happen (8,760 hours).
 */

import { useHourly, useResults, type Pack, type RunInfo } from '@/components/cet/api';
import { Columns, DAYS, DivRows, Envelope8760, Heat, KeyLegend, MONTHS, RatioBars, fmtNum, hourInfo } from '@/components/cet/charts';
import { BENEFIT_GROUPS, COMPONENT_LABEL } from '@/lib/cet';
import { paShort, usd } from '@/lib/cedars-meta';
import { useMemo, useState } from 'react';

const METRICS: { key: string; label: string; get: (p: Pack) => number | null; fmt: (v: number) => string; ratio?: boolean }[] = [
  { key: 'trc', label: 'TRC ratio', get: (p) => p.trc, fmt: (v) => v.toFixed(2), ratio: true },
  { key: 'pac', label: 'PAC ratio', get: (p) => p.pac, fmt: (v) => v.toFixed(2), ratio: true },
  { key: 'rim', label: 'RIM ratio', get: (p) => p.rim, fmt: (v) => v.toFixed(2), ratio: true },
  { key: 'tsb', label: 'Total System Benefit', get: (p) => p.tsb, fmt: usd },
  { key: 'trcCost', label: 'TRC cost', get: (p) => p.trcCost, fmt: usd },
  { key: 'lcKwh', label: 'Net lifecycle MWh', get: (p) => p.lcKwh / 1000, fmt: (v) => fmtNum(v) },
  { key: 'lcThm', label: 'Net lifecycle therms', get: (p) => p.lcThm, fmt: (v) => fmtNum(v) },
  { key: 'co2', label: 'GHG avoided (t, lifecycle)', get: (p) => p.co2, fmt: (v) => fmtNum(v) },
];
const COST_KEYS = ['Admin', 'Marketing & outreach', 'Direct implementation', 'EM&V', 'Net participant cost', 'Added-load supply cost', 'Other'];
const GROUP_KEYS = [...BENEFIT_GROUPS].filter((g) => g !== 'Other');

export function RunResults({ info }: { info: RunInfo }) {
  const id = info.run.id;
  const [dim, setDim] = useState('Measure');
  const [metric, setMetric] = useState('trc');
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const [ex, setEx] = useState<Record<string, string[]>>({});
  const [asTable, setAsTable] = useState(false);
  const excluded = ex[dim] ?? [];
  const r = useResults(id, dim, scope, excluded);
  const d = r.data;
  const m = d?.mine;
  const met = METRICS.find((x) => x.key === metric)!;
  const shell = info.run.mode === 'shell';

  if (r.isLoading) return <p className="cet-note">Loading ReCET’s results…</p>;
  if (r.isError) return <p className="text-sm text-destructive">{(r.error as Error).message}</p>;
  if (!d || !m) return <p className="cet-note">ReCET priced no sandbox claims in this run.</p>;

  const head = shell ? 'Sandbox results' : 'Results';
  const toggleChip = (v: string) => setEx({ ...ex, [dim]: excluded.includes(v) ? excluded.filter((x) => x !== v) : [...excluded, v] });
  const groupRows = d.groups.slice(0, 10);

  return (
    <div className="grid gap-5">
      <div>
        <h3 className="text-xl font-bold">
          {head}: these claims {m.tsb > 0 ? `deliver ${usd(m.tsb)} in Total System Benefit at a TRC of ${m.trc?.toFixed(2) ?? 'n/a'}` : `add net costs to the system (TRC ${m.trc?.toFixed(2) ?? 'n/a'})`}
        </h3>
        <p className="cet-note mt-1">
          ReCET {info.receipt?.engine ?? ''} on the {info.run.acc} ACC · {info.checks?.filter((c) => c.passed).length ?? 0} of {info.checks?.length ?? 0} self-checks passed
          {info.receipt?.seconds ? ` · priced in ${Math.round(info.receipt.seconds)}s` : ''} · job {id}
        </p>
      </div>
      <div className="kpis">
        <Kpi v={usd(m.tsb)} l="TSB, these claims" s="Lifecycle net PV of avoided costs" />
        <Kpi v={m.trc?.toFixed(2) ?? 'n/a'} l="TRC, these claims" hot={(m.trc ?? 1) < 1} />
        <Kpi v={m.pac?.toFixed(2) ?? 'n/a'} l="PAC, these claims" hot={(m.pac ?? 1) < 1} />
        <Kpi v={m.rim?.toFixed(2) ?? 'n/a'} l="RIM, these claims" />
        <Kpi v={fmtNum(m.lcKwh / 1000)} l="Net lifecycle MWh" />
        <Kpi v={fmtNum(m.lcThm)} l="Net lifecycle therms" />
        <Kpi v={fmtNum(m.co2)} l="GHG avoided (t CO₂)" />
        {d.priorClaims > 0 && d.all && <Kpi v={d.all.trc?.toFixed(2) ?? 'n/a'} l={`Program TRC with ${d.priorClaims.toLocaleString()} filed claims`} s={info.run.priorScope ?? undefined} hot={(d.all.trc ?? 1) < 1} />}
      </div>

      <section className="cet-card" aria-labelledby="r-trc">
        <h4 id="r-trc" className="font-bold">TRC by measure</h4>
        <div className="mt-3">
          <RatioBars rows={d.byMeasure.map((x) => ({ label: `${x.id} · ${x.desc}`, v: x.trc, title: `${x.id} ${x.desc}: TSB ${usd(x.tsb)}, TRC cost ${usd(x.trcCost)}` }))} sub={(i) => usd(d.byMeasure[i].tsb)} />
        </div>
        <p className="cet-note mt-2">Dashed line = 1.0. Ratios include program costs as ReCET shares them over the run’s claims.</p>
      </section>

      <section className="cet-card" aria-labelledby="r-dim">
        <h4 id="r-dim" className="font-bold">Outcomes by dimension</h4>
        <div className="cet-ctl mt-2">
          <label className="bpfld w-52"><span>Group by</span>
            <select value={dim} onChange={(e) => setDim(e.target.value)}>{d.dims.map((x) => <option key={x}>{x}</option>)}</select>
          </label>
          <label className="bpfld w-56"><span>Show</span>
            <select value={metric} onChange={(e) => setMetric(e.target.value)}>{METRICS.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select>
          </label>
          {d.priorClaims > 0 && (
            <div className="cet-seg" role="group" aria-label="Claims">
              <button type="button" aria-pressed={scope === 'mine'} onClick={() => setScope('mine')}>Sandbox claims</button>
              <button type="button" aria-pressed={scope === 'all'} onClick={() => setScope('all')}>With filed claims</button>
            </div>
          )}
          <button type="button" className="bpbtn" onClick={() => setAsTable(!asTable)}>{asTable ? 'Show bars' : 'Show table'}</button>
        </div>
        <div className="cet-zone mt-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <b>Include {dim} values</b>
            <button type="button" className="bpbtn ib" onClick={() => setEx({ ...ex, [dim]: [] })}>All</button>
            <button type="button" className="bpbtn ib" onClick={() => setEx({ ...ex, [dim]: d.values.map((v) => v.value) })}>None</button>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {d.values.map((v) => (
              <button key={v.value} type="button" className="cet-chip" aria-pressed={!excluded.includes(v.value)} onClick={() => toggleChip(v.value)} title={`${v.value} (${v.n} claims)`}>{v.value}</button>
            ))}
          </div>
          <p className="cet-note mt-2">Click a value to filter it in or out. It applies to the charts below.</p>
        </div>
        <div className="mt-3">
          {!d.groups.length ? (
            <p className="cet-note">Every value is filtered out.</p>
          ) : asTable ? (
            <div className="overflow-x-auto">
              <table className="bptbl">
                <thead><tr><th>{dim}</th><th className="n">Claims</th><th className="n">TSB</th><th className="n">TRC cost</th><th className="n">TRC</th><th className="n">PAC</th><th className="n">RIM</th><th className="n">Net MWh life</th><th className="n">Net therms life</th></tr></thead>
                <tbody>
                  {d.groups.map((g) => (
                    <tr key={g.label}><td className="max-w-[340px] truncate" title={g.label}>{g.label}</td><td className="n">{g.n.toLocaleString()}</td><td className="n">{usd(g.tsb)}</td><td className="n">{usd(g.trcCost)}</td>
                      <td className={`n ${(g.trc ?? 1) < 1 ? 'text-[var(--hot)]' : ''}`}>{g.trc?.toFixed(2) ?? 'n/a'}</td><td className="n">{g.pac?.toFixed(2) ?? 'n/a'}</td><td className="n">{g.rim?.toFixed(2) ?? 'n/a'}</td>
                      <td className="n">{fmtNum(g.lcKwh / 1000)}</td><td className="n">{fmtNum(g.lcThm)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : met.ratio ? (
            <RatioBars rows={d.groups.map((g) => ({ label: g.label, v: met.get(g), title: `${g.label}: ${g.n} claims, TSB ${usd(g.tsb)}` }))} />
          ) : (
            <DivRows rows={d.groups.map((g) => ({ label: g.label, v: { [met.label]: met.get(g) ?? 0 } }))} keys={[met.label]} fmt={met.fmt} />
          )}
        </div>
      </section>

      <div className="grid gap-5 xl:grid-cols-2">
        <section className="cet-card" aria-labelledby="r-ben">
          <h4 id="r-ben" className="font-bold">Where the benefits come from</h4>
          <p className="cet-note">Lifecycle present value of each avoided-cost component, priced one by one by ReCET (its components setting), grouped as above. Negative = added load.</p>
          <KeyLegend keys={GROUP_KEYS} />
          <DivRows rows={groupRows.map((g) => ({ label: g.label, v: g.groups }))} keys={GROUP_KEYS} />
          <Components p={scope === 'all' && d.all ? d.all : m} />
        </section>
        <section className="cet-card" aria-labelledby="r-cost">
          <h4 id="r-cost" className="font-bold">Where the costs go</h4>
          <p className="cet-note">TRC cost view: program costs as ReCET allocated them to each claim (Wtd* fields, discounted), net participant cost, and the supply cost of any added load (fuel substitution).</p>
          <KeyLegend keys={COST_KEYS} />
          <DivRows rows={groupRows.map((g) => ({ label: g.label, v: g.costs }))} keys={COST_KEYS} />
        </section>
      </div>

      <WhenSavings id={id} years={d.years} />
      <Checks info={info} />
    </div>
  );
}

function Kpi({ v, l, s, hot }: { v: string; l: string; s?: string; hot?: boolean }) {
  return (
    <div className="kpi">
      <div className={`v ${hot ? 'text-[var(--hot)]' : ''}`}>{v}</div>
      <div className="l">{l}</div>
      {s && <div className="s">{s}</div>}
    </div>
  );
}

function Components({ p }: { p: Pack }) {
  const rows = Object.entries(p.components).filter(([, v]) => Math.abs(v) > 0.005).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  const sumComp = rows.reduce((a, [, v]) => a + v, 0);
  return (
    <details className="mt-3 text-sm">
      <summary className="cursor-pointer font-semibold text-link">Analyst view: every component</summary>
      <table className="bptbl mt-2">
        <thead><tr><th>Component</th><th>Fuel</th><th className="n">Lifecycle PV</th></tr></thead>
        <tbody>
          {rows.map(([k, v]) => {
            const [fuel, c] = k.split(':');
            return <tr key={k}><td>{COMPONENT_LABEL[c] ?? c}</td><td>{fuel === 'elec' ? 'Electric' : 'Gas'}</td><td className="n">{usd(v)}</td></tr>;
          })}
        </tbody>
        <tfoot>
          <tr><td>Sum of components</td><td /><td className="n">{usd(sumComp)}</td></tr>
          <tr><td>ReCET electric + gas benefits less supply costs</td><td /><td className="n">{usd(p.elecBen + p.gasBen - (p.costs['Added-load supply cost'] ?? 0))}</td></tr>
        </tfoot>
      </table>
      <p className="cet-note mt-1">ReCET prices the components with TRC avoided costs before the program-level split; their sum should equal the benefits less any added-load supply cost.</p>
    </details>
  );
}

function WhenSavings({ id, years }: { id: string; years: { year: number; mwh: number; therms: number }[] }) {
  const [view, setView] = useState<'8760' | 'week' | 'year'>('8760');
  const [met, setMet] = useState<'kwh' | 'usd'>('kwh');
  const [month, setMonth] = useState<number | null>(null);
  const [split, setSplit] = useState('all');
  const [cat, setCat] = useState<string | null>(null);
  const h = useHourly(id, split, split === 'all' ? null : cat);
  const vals = useMemo(() => (h.data ? (met === 'kwh' ? h.data.kwh : h.data.usd) : []), [h.data, met]);
  const fmt = met === 'kwh' ? (v: number) => `${fmtNum(v)} kWh` : (v: number) => usd(v);
  const stats = useMemo(() => {
    if (!h.data) return null;
    let tot = 0, peak = 0;
    for (let i = 0; i < 8760; i++) {
      const hi = hourInfo(i);
      tot += h.data.usd[i];
      if (hi.hour >= 16 && hi.hour < 21) peak += h.data.usd[i];
    }
    const week = Array.from({ length: 7 }, () => new Array(24).fill(0));
    const cnt = Array.from({ length: 7 }, () => new Array(24).fill(0));
    const mon = new Array(12).fill(0);
    for (let i = 0; i < 8760; i++) {
      const hi = hourInfo(i);
      week[hi.dow][hi.hour] += vals[i];
      cnt[hi.dow][hi.hour]++;
      mon[hi.month] += vals[i];
    }
    return { share: tot ? peak / tot : null, week: week.map((r, d) => r.map((v, j) => v / Math.max(1, cnt[d][j]))), mon };
  }, [h.data, vals]);
  const cats = h.data?.categories.filter((c) => c !== 'all') ?? [];

  return (
    <section className="cet-card" aria-labelledby="r-when">
      <h4 id="r-when" className="font-bold">When the savings happen</h4>
      <div className="cet-ctl mt-2">
        <div className="cet-seg" role="group" aria-label="View">
          <button type="button" aria-pressed={view === '8760'} onClick={() => setView('8760')}>8,760 hours</button>
          <button type="button" aria-pressed={view === 'week'} onClick={() => setView('week')}>Weekly hours</button>
          <button type="button" aria-pressed={view === 'year'} onClick={() => setView('year')}>Year and month</button>
        </div>
        <div className="cet-seg" role="group" aria-label="Measure">
          <button type="button" aria-pressed={met === 'kwh'} onClick={() => setMet('kwh')}>Net savings (kWh)</button>
          <button type="button" aria-pressed={met === 'usd'} onClick={() => setMet('usd')}>Avoided-cost value ($)</button>
        </div>
        <label className="bpfld w-44"><span>Show for</span>
          <select value={split} onChange={(e) => { setSplit(e.target.value); setCat(null); }}>
            {Object.entries(h.data?.splits ?? { all: 'All claims' }).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
        {split !== 'all' && (
          <label className="bpfld w-48"><span>Value</span>
            <select value={cat ?? ''} onChange={(e) => setCat(e.target.value || null)}>
              <option value="">All values</option>
              {cats.map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
        )}
        {view === '8760' && (
          <label className="bpfld w-36"><span>Zoom</span>
            <select value={month ?? ''} onChange={(e) => setMonth(e.target.value === '' ? null : Number(e.target.value))}>
              <option value="">Full year</option>
              {MONTHS.map((mm, i) => <option key={mm} value={i}>{mm}</option>)}
            </select>
          </label>
        )}
      </div>
      <div className="mt-3 min-w-0">
        {h.isLoading ? <p className="cet-note">Loading 8,760 hours…</p> : h.isError ? <p className="text-sm text-destructive">{(h.error as Error).message}</p> : !h.data?.year ? (
          <p className="cet-note">ReCET wrote no hourly rows for this run (claims without an hourly load shape are left out, as ReCET does).</p>
        ) : view === '8760' ? (
          <>
            <Envelope8760 values={vals} fmt={fmt} month={month} label={`Net ${met === 'kwh' ? 'savings' : 'avoided-cost value'} by hour, ${h.data.year}`} fill={met === 'kwh' ? 'var(--chart-1)' : 'var(--chart-3)'}
              extra={(i) => (h.data!.kwh[i] ? `${usd((h.data!.usd[i] / h.data!.kwh[i]) * 1000)}/MWh avoided cost` : null)} />
            <p className="cet-note mt-2">
              Net savings in each hour of {h.data.year} (ReCET’s portfolio 8,760: each claim’s annual net kWh spread by its impact profile), valued with the hour’s TRC total avoided cost, undiscounted.
              {stats?.share !== null && stats?.share !== undefined ? ` ${Math.round(stats.share * 100)}% of the year’s electric value lands between 4 and 9 pm.` : ''} Hover for any hour; pick a month to zoom.
            </p>
          </>
        ) : view === 'week' && stats ? (
          <>
            <Heat rows={stats.week.map((r, i) => ({ label: DAYS[i], values: r }))} cols={Array.from({ length: 24 }, (_, i) => `${i}`)} fmt={fmt} label="Average by hour of the week" />
            <p className="cet-note mt-2">Average of each hour of the week across {h.data.year} (168 cells).</p>
          </>
        ) : stats ? (
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="min-w-0">
              <b className="text-sm">Net savings by year, over measure lives</b>
              <Columns items={years.map((y) => ({ label: String(y.year), v: { MWh: y.mwh } }))} keys={['MWh']} fmt={(v) => fmtNum(v)} label="Net MWh by year" />
              <p className="cet-note">Therms: {years.length ? fmtNum(years[0].therms) : '0'} a year in the first full year. Years run from the year after installation through each measure’s EUL (ReCET’s annual net savings; part years pro rata).</p>
            </div>
            <div className="min-w-0">
              <b className="text-sm">{h.data.year} by month</b>
              <Columns items={stats.mon.map((v, i) => ({ label: MONTHS[i], v: { [met]: v } }))} keys={[met]} fmt={met === 'kwh' ? (v) => fmtNum(v) : usd} label="By month" />
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function Checks({ info }: { info: RunInfo }) {
  const failed = (info.checks ?? []).filter((c) => !c.passed);
  return (
    <section className="cet-card" aria-labelledby="r-chk">
      <h4 id="r-chk" className="font-bold">How this run was made</h4>
      <div className="mt-2 grid gap-4 lg:grid-cols-3">
        <div className="min-w-0 text-sm">
          <b>Self-checks</b>
          <p className="cet-note">{(info.checks ?? []).length - failed.length} of {(info.checks ?? []).length} passed: every ReCET output sum vs its portfolio row, row counts, the engine zip’s SHA-256.</p>
          <ul className="mt-1 grid gap-0.5">
            {(info.checks ?? []).map((c) => (
              <li key={c.name} className="flex min-w-0 items-center gap-2"><span className={`cet-tag ${c.passed ? 'ok' : 'bad'}`}>{c.passed ? 'pass' : 'fail'}</span><span className="truncate font-mono text-xs" title={c.detail ?? ''}>{c.name}</span></li>
            ))}
          </ul>
        </div>
        <div className="min-w-0 text-sm">
          <b>ReCET findings</b>
          <ul className="mt-1 grid gap-1">
            {(info.findings ?? []).map((f, i) => (
              <li key={i} className="min-w-0 break-words"><span className={`cet-tag ${f.severity === 'error' ? 'bad' : f.severity === 'warning' ? 'warn' : ''}`}>{f.severity}</span> {f.message} <span className="cet-note">({f.rows} rows)</span></li>
            ))}
            {!info.findings?.length && <li className="cet-note">None.</li>}
          </ul>
        </div>
        <div className="min-w-0 text-sm">
          <b>Receipt</b>
          <table className="cet-kv mt-1">
            <tbody>
              <tr><th>engine</th><td>ReCET {info.receipt?.engine}</td></tr>
              <tr><th>zip SHA-256</th><td className="break-all font-mono text-xs">{info.receipt?.zip}</td></tr>
              <tr><th>pins match</th><td>{info.receipt?.pinsMatch ? 'yes' : 'no'}</td></tr>
              <tr><th>packages</th><td className="font-mono text-xs">{info.receipt?.packages ? Object.entries(info.receipt.packages).map(([k, v]) => `${k} ${v}`).join(', ') : '—'}</td></tr>
              <tr><th>program</th><td>{info.run.programName} ({info.run.programId}) · {paShort(info.run.pa)}</td></tr>
              <tr><th>run by</th><td>{info.run.createdBy} · {info.run.createdAt?.slice(0, 16).replace('T', ' ')}</td></tr>
            </tbody>
          </table>
        </div>
      </div>
      <p className="cet-note mt-3">Sandbox runs are not filed and never change official results. They are kept as ReCET jobs (EEOPS_BCA_JOB, PURPOSE cedars_sandbox) so any run can be reopened or audited.</p>
    </section>
  );
}
