'use client';

/**
 * How measures deliver value (prototype #story): when a measure saves (its
 * ReCET impact profile), what energy is worth then (the ACC's hourly TRC
 * avoided costs), and the two multiplied, on average summer and winter
 * weekdays; then a quick lifetime value, and the same unit priced by ReCET.
 */

import { lookupIds, send, useMeasures, useResults, useRun } from '@/components/cet/api';
import { Heat, KeyLegend, Line24, MONTHS, color, fmtNum } from '@/components/cet/charts';
import { COST_FIELDS, ZTRM, zoneLabel } from '@/lib/cet';
import { paShort, usd } from '@/lib/cedars-meta';
import { getJson } from '@/lib/use-meta';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';

type StoryData = {
  measure: { id: string; desc: string; unit: string; sector: string; shape: string; gasProfile: string; fuelSub: boolean; claims: number; zoneClaims: number | null; kwh: number; therm: number; netKwh: number; netThm: number; eul: number; ntg: number | null; cost: number; netCost: number; rebate: number | null };
  place: { iou: string; zone: string; accZone: string; route: string; year: number; acc: string };
  profile: { id: number; zone: string; match: string; description: string } | null;
  saves: { summer: number[]; winter: number[] };
  price: { summer: number[]; winter: number[] };
  value: { summer: number[]; winter: number[] };
  heat: number[][];
  combo: { perMwh: Record<string, number>; total: number; share49: number | null };
  firstYear: { value: number; peakHour: number; peak: number; lowHour: number; low: number };
  lifetime: { elecPv: number; gasPv: number; total: number; rate: number; rateQ: number; years: { year: number; perKwh: number }[]; netCost: number; ratio: number | null };
  places: Record<string, string[]>;
};

const SUMMER = 'var(--chart-2)';
const WINTER = 'var(--chart-1)';
const hr = (h: number) => (h === 0 ? '12 am' : h === 12 ? 'noon' : h < 12 ? `${h} am` : `${h - 12} pm`);
const COMBO_KEYS = ['Energy & losses', 'Generation capacity', 'T&D capacity', 'Electric GHG'];

export function Story() {
  const [measure, setMeasure] = useState('SWHC039');
  const [place, setPlace] = useState('PGE|12');
  const [acc, setAcc] = useState<'2026' | '2024'>('2026');
  const ms = useMeasures('', 60);
  const [iou, zone] = place.split('|');
  const q = useQuery({
    queryKey: ['cet', 'story', measure, place, acc],
    queryFn: () => getJson<StoryData>(`/api/cet/story?measure=${encodeURIComponent(measure)}&iou=${iou}&zone=${encodeURIComponent(zone)}&acc=${acc}`),
    placeholderData: keepPreviousData,
    staleTime: 600_000,
  });
  const d = q.data;
  const places = d?.places ?? { PGE: ['12'] };
  const m = d?.measure;
  const name = m ? m.desc.replace(/\s*\(SW[A-Z0-9]+\)\s*$/, '') : measure;
  const peakSeason = d ? (Math.max(...d.saves.summer) >= Math.max(...d.saves.winter) ? 'summer' : 'winter') : 'summer';
  const peakH = d ? d.saves[peakSeason].indexOf(Math.max(...d.saves[peakSeason])) : 0;
  const addsLoad = m ? m.netKwh < 0 : false;

  return (
    <div className="grid gap-5">
      <div>
        <h2 className="text-[clamp(24px,3vw,32px)] font-bold">How {name.length > 90 ? `${name.slice(0, 88)}…` : name} delivers value</h2>
        <p className="mt-2 max-w-[80ch] text-[16px] text-muted-foreground">
          Every measure tells the same three-part story: when it saves energy, what energy is worth at those times, and what you get when you put the two together. Pick a measure and a place.
        </p>
      </div>
      <div className="cet-ctl">
        <label className="bpfld min-w-0 flex-1 basis-80"><span>Measure ({ZTRM}, by claims filed)</span>
          <select value={measure} onChange={(e) => setMeasure(e.target.value)}>
            {!ms.data?.measures.some((x) => x.id === measure) && <option value={measure}>{measure}</option>}
            {(ms.data?.measures ?? []).filter((x) => x.kwh !== 0 && x.shape).map((x) => (
              <option key={x.id} value={x.id}>{x.desc.slice(0, 80)} ({x.id})</option>
            ))}
          </select>
        </label>
        <label className="bpfld w-56"><span>Where</span>
          <select value={place} onChange={(e) => setPlace(e.target.value)}>
            {Object.entries(places).map(([u, zs]) => (
              <optgroup key={u} label={paShort(u)}>
                {zs.map((z) => <option key={z} value={`${u}|${z}`}>{paShort(u)} · {zoneLabel(z)}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <label className="bpfld w-40"><span>Avoided costs</span>
          <select value={acc} onChange={(e) => setAcc(e.target.value as '2026' | '2024')}>
            <option value="2026">2026 ACC</option>
            <option value="2024">2024 ACC</option>
          </select>
        </label>
        {q.isFetching && <span className="cet-note pb-2" role="status">Joining the profile to 8,760 hours…</span>}
      </div>
      {m && (
        <p className="cet-note -mt-2">
          Per {m.unit.toLowerCase()}, {d!.place.acc} ACC first year ({d!.place.year}), {paShort(d!.place.iou)} {d!.place.accZone}
          {d!.place.route !== 'native' ? ` (${d!.place.route})` : ''}. Per-unit values from {ZTRM} (median of {(m.zoneClaims ?? m.claims).toLocaleString()} filed claims{m.zoneClaims ? ` in ${zoneLabel(zone)}` : ''}).
          Load shape {m.shape}{d!.profile ? `, ReCET impact profile ${d!.profile.id} (${d!.profile.match === 'exact' ? 'exact match' : 'sector-loose match'}, zone ${d!.profile.zone})` : ''}.
        </p>
      )}
      {q.isError && <p className="text-sm text-destructive">{(q.error as Error).message}</p>}
      {q.isLoading && <p className="cet-note">Loading…</p>}
      {d && !d.profile && <p className="cet-zone">ReCET has no hourly impact profile for {m?.shape} in {paShort(iou)}, so this measure’s electric savings have no hourly shape here. Pick another measure or place.</p>}

      {d && d.profile && m && (
        <>
          <div className="cet-eq">
            <div className="cet-card">
              <h3 className="font-bold">1. How it {addsLoad ? 'shifts' : 'saves'} energy</h3>
              <Line24 series={[{ name: 'Summer', values: d.saves.summer, color: SUMMER }, { name: 'Winter', values: d.saves.winter, color: WINTER }]} fmt={(v) => `${fmtNum(v * 1000)} Wh`} label="Net energy saved per hour, average weekday" />
              <p className="mt-2 text-sm">
                {addsLoad ? (
                  <>It <b>adds {fmtNum(-m.netKwh)} kWh</b> of electricity a year (shown below zero) while removing <b>{fmtNum(m.netThm)} therms</b> of gas.</>
                ) : (
                  <>Saves <b>{fmtNum(m.netKwh)} net kWh</b> a year{m.netThm ? <> and <b>{fmtNum(m.netThm)} therms</b></> : null}, most on {peakSeason} weekdays around {hr(peakH)}.</>
                )}{' '}
                Net = {fmtNum(m.kwh)} kWh × NTG {m.ntg?.toFixed(2) ?? '1'} × installation and realization rates.
              </p>
            </div>
            <div className="op" aria-hidden="true">×</div>
            <div className="cet-card">
              <h3 className="font-bold">2. What energy is worth here</h3>
              <Line24 series={[{ name: 'Summer', values: d.price.summer, color: SUMMER }, { name: 'Winter', values: d.price.winter, color: WINTER }]} fmt={(v) => `$${fmtNum(v)}`} label="TRC avoided cost, $ per MWh, average weekday" />
              <p className="mt-2 text-sm">
                In {paShort(iou)} {zoneLabel(zone)}, a kWh is worth most on {d.price.summer[d.firstYear.peakHour] >= d.price.winter[d.firstYear.peakHour] ? 'summer' : 'winter'} weekdays around {hr(d.firstYear.peakHour)}: about <b>${fmtNum(d.firstYear.peak)}/MWh</b>, against ${fmtNum(d.firstYear.low)} at the cheapest hour ({hr(d.firstYear.lowHour)}).
              </p>
            </div>
            <div className="op" aria-hidden="true">=</div>
            <div className="cet-card">
              <h3 className="font-bold">3. Value delivered</h3>
              <Line24 series={[{ name: 'Summer', values: d.value.summer, color: SUMMER }, { name: 'Winter', values: d.value.winter, color: WINTER }]} fmt={(v) => `${v < 0 ? '-' : ''}${Math.abs(v) >= 0.01 ? `$${Math.abs(v).toFixed(2)}` : `${(Math.abs(v) * 100).toFixed(2)}¢`}`} label="Avoided cost value per hour, average weekday" />
              <p className="mt-2 text-sm">
                {addsLoad ? (
                  <>The added electricity costs about <b>{usd(-d.firstYear.value)}</b> a year, against <b>{usd(d.lifetime.gasPv / Math.max(1, m.eul))}</b> a year of avoided gas costs on average over its life.</>
                ) : (
                  <><b>{d.combo.share49 !== null ? Math.round(d.combo.share49 * 100) : 0}%</b> of the first-year electric value lands between 4 and 9 pm, worth <b>{d.firstYear.value >= 1 ? usd(d.firstYear.value) : `${(d.firstYear.value * 100).toFixed(1)}¢`}</b> a year per {m.unit.toLowerCase()}.</>
                )}
              </p>
            </div>
          </div>

          <Lifetime d={d} />

          <details className="cet-card" onToggle={() => undefined}>
            <summary className="cursor-pointer font-bold">Analyst view: the avoided-cost combo behind this</summary>
            <p className="cet-note mt-2">
              Combo <code>{iou}|{zone}|{m.sector === 'Residential' ? 'Res' : 'Non_Res'}|{m.shape}</code>: the load shape priced once at this territory and zone (OpenBCA’s avoided_cost_load_shape_combos), so every claim
              on it can reuse it. The combo library (CEDARS_PROTO_CET_COMBO) holds every combo the loaded claims use, and a run adds any it lacks.
            </p>
            <div className="mt-3 grid gap-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
              <div className="min-w-0">
                <b className="text-sm">TRC avoided cost by month and hour ($/MWh), {d.place.year}</b>
                <div className="mt-2"><Heat rows={d.heat.map((r, i) => ({ label: MONTHS[i], values: r }))} cols={Array.from({ length: 24 }, (_, i) => String(i))} fmt={(v) => `$${fmtNum(v)}/MWh`} label="Avoided cost heatmap" /></div>
              </div>
              <div className="min-w-0">
                <b className="text-sm">First-year value per MWh saved with this shape</b>
                <KeyLegend keys={COMBO_KEYS} />
                <div className="flex h-5 overflow-hidden rounded">
                  {COMBO_KEYS.map((k, i) => <i key={k} style={{ flex: Math.max(0, d.combo.perMwh[k]), background: color(i) }} title={`${k}: $${fmtNum(d.combo.perMwh[k])}/MWh`} />)}
                </div>
                <p className="mt-2 text-sm">
                  {COMBO_KEYS.map((k) => `${k} $${fmtNum(d.combo.perMwh[k])}`).join(' · ')} per MWh; ${fmtNum(d.combo.total)}/MWh in all.
                </p>
              </div>
            </div>
          </details>
        </>
      )}
    </div>
  );
}

function Lifetime({ d }: { d: StoryData }) {
  const m = d.measure;
  const [job, setJob] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = useRun(job);
  const res = useResults(run.data?.job?.status === 'SUCCEEDED' ? job : null, 'Measure', 'mine', []);
  const ben = d.lifetime.total;
  const cost = d.lifetime.netCost;
  const mx = Math.max(ben, cost, 1e-9);
  const r = d.lifetime.ratio;

  async function priceIt() {
    setBusy(true);
    setErr(null);
    try {
      const l = await lookupIds([m.id]);
      const e = l.entries[m.id];
      const v = e?.byZone[d.place.zone] ?? e;
      if (!v?.template) throw new Error(`${ZTRM} has no template claim for ${m.id}.`);
      const row = {
        ClaimID: 'SBX-0001-STORY', PrgID: 'SANDBOX-001', ClaimYearQuarter: `${d.place.year}Q1`, MeasureID: m.id, Sector: m.sector || 'Residential',
        E3ClimateZone: d.place.zone, NumUnits: 1, NormUnit: v.unit, BldgType: v.bldg, MeasDescription: v.desc, E3MeaElecEndUseShape: v.shape, E3GasSavProfile: v.gasProfile,
        MeasAppType: v.appType, FuelID: v.fuelId, UnitkW1stBaseline: v.kw, UnitkWh1stBaseline: v.kwh, UnitTherm1stBaseline: v.therm, UnitMeaCost1stBaseline: v.cost,
        UnitEndUserRebate: v.rebate, UnitRefrigBens: v.refrig, NTGRkW: v.ntgKw, NTGRkWh: v.ntgKwh, NTGRTherm: v.ntgTherm, NTGRCost: v.ntgCost, EUL_Yrs: v.eul,
        InstallationRatekWh: v.ir, RealizationRatekWh: v.rr, UnitIncentiveToOthers: 0, UnitDirectInstallLab: 0, UnitDirectInstallMat: 0, Template: v.template,
      };
      const out = await send<{ jobId: string }>('/api/cet/run', 'POST', {
        mode: 'shell', programId: 'SANDBOX-001', programName: 'Measure sandbox (shell program)', pa: d.place.iou, segment: 'Sandbox', territory: d.place.iou,
        acc: d.place.acc, includePrior: false, label: `How measures deliver value: one ${m.unit} of ${m.id}`,
        costs: COST_FIELDS.map((f) => ({ field: f, amount: 0, source: 'd', why: 'Shell program' })), rows: [row],
      });
      setJob(out.jobId);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Could not start ReCET');
    } finally {
      setBusy(false);
    }
  }
  const rm = res.data?.mine;
  const status = run.data?.job?.status;

  return (
    <section className="cet-card" aria-labelledby="story-life">
      <h3 id="story-life" className="text-lg font-bold">
        Over its {fmtNum(m.eul)}-year life, one {m.unit.toLowerCase()} returns {usd(ben)} against {usd(cost)} of net measure cost
      </h3>
      <p className="cet-note">
        Quick estimate: each ACC year’s value of this shape ({d.lifetime.years[0]?.year}–{d.lifetime.years[d.lifetime.years.length - 1]?.year}) × net kWh, discounted mid-year at {paShort(d.place.iou)}’s CET rate ({(d.lifetime.rate * 100).toFixed(2)}%);
        gas from the ACC’s quarterly gas avoided costs ({m.gasProfile || 'Annual'} profile) at the quarterly rate. Net measure cost = unit cost × NTGRCost. Program overhead is not included.
      </p>
      <div className="mt-3 grid gap-2">
        <div className="br">
          <span className="lab">Benefits</span>
          <span className="t"><span className="stk" style={{ width: `${(Math.max(0, ben) / mx) * 100}%` }}>
            {d.lifetime.elecPv > 0 && <i style={{ flex: d.lifetime.elecPv, background: 'var(--chart-1)' }} title={`Electric ${usd(d.lifetime.elecPv)}`} />}
            {d.lifetime.gasPv > 0 && <i style={{ flex: d.lifetime.gasPv, background: 'var(--chart-5)' }} title={`Gas ${usd(d.lifetime.gasPv)}`} />}
          </span></span>
          <span className="val">{usd(ben)}</span>
        </div>
        <div className="br">
          <span className="lab">Net measure cost</span>
          <span className="t"><span className="block h-full rounded-r" style={{ width: `${(cost / mx) * 100}%`, background: 'var(--muted-foreground)' }} /></span>
          <span className="val">{usd(cost)}</span>
        </div>
        <div className="leg"><span><i style={{ background: 'var(--chart-1)' }} />Electric {usd(d.lifetime.elecPv)}</span><span><i style={{ background: 'var(--chart-5)' }} />Gas {usd(d.lifetime.gasPv)}</span></div>
      </div>
      <p className="mt-2 text-[15px]">
        <b>{r === null ? 'n/a' : `$${r.toFixed(2)}`}</b> of benefit for every $1 of measure cost{r !== null && r < 1 ? ', so it needs program design, bundling or non-energy benefits to pencil out' : ''}.
      </p>
      <div className="cet-zone mt-3 grid gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="bpbtn pri" disabled={busy || (!!status && !['SUCCEEDED', 'FAILED', 'FAILED_CHECK', 'REFUSED'].includes(status))} onClick={priceIt}>
            {busy ? 'Starting ReCET…' : job ? 'Price it again in ReCET' : 'Price one unit in ReCET'}
          </button>
          <span className="cet-note">The same unit as a one-claim ReCET job: quarterly discounting, the 5% market effects CEDARS files with, and every component. About a minute.</span>
        </div>
        {job && <p className="text-sm" aria-live="polite">Job <span className="font-mono">{job}</span>: {status ?? 'starting'}{run.data?.job?.label && status !== 'SUCCEEDED' ? ` · ${run.data.job.label}` : ''}</p>}
        {run.data?.job?.error && <p className="text-sm text-destructive">{run.data.job.error}</p>}
        {err && <p className="text-sm text-destructive">{err}</p>}
        {rm && (
          <p className="text-[15px]">
            ReCET: <b>{usd(rm.tsb)}</b> TSB per {m.unit.toLowerCase()} (electric {usd(rm.elecBen)}, gas {usd(rm.gasBen)}), TRC {rm.trc?.toFixed(2) ?? 'n/a'} with no program costs. The quick estimate above is{' '}
            {rm.tsb ? `${Math.round((ben / rm.tsb - 1) * 100)}%` : 'n/a'} {ben >= rm.tsb ? 'above' : 'below'} it.
          </p>
        )}
      </div>
    </section>
  );
}
