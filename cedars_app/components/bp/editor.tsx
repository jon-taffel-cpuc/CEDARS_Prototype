'use client';

import { BarRows, Legend, StackRows } from '@/components/home/bars';
import {
  BP_SECTORS,
  BP_SEGMENTS,
  BUDGET_KEYS,
  BUILDING_TYPES,
  CLIMATE_ZONES,
  COSTS,
  UNIT_FIELDS,
  emptyMeasure,
  type Measure,
  type Period,
  type Program,
  type ProgramResult,
  type UnitKey,
} from '@/lib/bp-calc';
import { ratio, usd } from '@/lib/cedars-meta';
import { useId, useState } from 'react';

export const show = (v: number | null | undefined, f: (x: number) => string) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : f(v));
const parseNum = (s: string) => (s.trim() === '' ? null : Number.isFinite(Number(s)) ? Number(s) : null);

export function NumField({
  label,
  hint,
  value,
  onChange,
  disabled,
  min,
  step = 'any',
}: {
  label: string;
  hint?: string;
  value: number | null;
  onChange: (v: number | null) => void;
  disabled?: boolean;
  min?: number;
  step?: string;
}) {
  const id = useId();
  return (
    <label htmlFor={id} className="bpfld">
      <span>
        {label} {hint && <small>· {hint}</small>}
      </span>
      <input id={id} type="number" inputMode="decimal" step={step} min={min} value={value ?? ''} disabled={disabled} onChange={(e) => onChange(parseNum(e.target.value))} />
    </label>
  );
}

export function TextField({
  label,
  value,
  onChange,
  disabled,
  list,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  list?: string;
  placeholder?: string;
}) {
  const id = useId();
  return (
    <label htmlFor={id} className="bpfld">
      <span>{label}</span>
      <input id={id} type="text" value={value} list={list} placeholder={placeholder} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

export function SelectField({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  options: (string | [string, string])[];
  onChange: (v: string) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const opts = options.map((o) => (typeof o === 'string' ? [o, o] : o));
  if (value && !opts.some(([v]) => v === value)) opts.unshift([value, value]);
  return (
    <label htmlFor={id} className="bpfld">
      <span>{label}</span>
      <select id={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        {opts.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}

/** The eTRM import switch: shown, but off until the eTRM API is connected. */
export function EtrmToggle() {
  return (
    <span className="etrm-toggle" title="Available once the eTRM API is connected">
      <span role="switch" aria-checked="false" aria-disabled="true" aria-label="Import via eTRM" className="sw" />
      <span>
        <b className="text-foreground">Import via eTRM</b> · available once the eTRM API is connected
      </span>
    </span>
  );
}

const TRC = ({ v }: { v: number | null }) => <b className={v !== null && v < 1 ? 'hot' : ''}>TRC {show(v, ratio)}</b>;

function MeasureCard({
  m,
  i,
  t,
  locked,
  onChange,
  onRemove,
}: {
  m: Measure;
  i: number;
  t: ProgramResult['byMeasure'][number]['t'];
  locked: boolean;
  onChange: (m: Measure) => void;
  onRemove: () => void;
}) {
  const set = <K extends keyof Measure>(k: K, v: Measure[K]) => onChange({ ...m, [k]: v, src: m.src === 'etrm' ? 'manual' : m.src });
  const missing = m.qty === null ? 'quantity' : m.ben === null ? 'benefits per unit' : null;
  return (
    <div className="bpmr" id={`measure-${i + 1}`}>
      <div className="bpmh">
        <div className="grid min-w-[180px] flex-1 grid-cols-[minmax(110px,0.6fr)_minmax(0,1.4fr)] gap-2">
          <TextField label="Measure ID" value={m.mid} disabled={locked} placeholder="e.g. SWHC045" onChange={(v) => set('mid', v)} />
          <TextField label="Description" value={m.desc} disabled={locked} placeholder="Measure name" onChange={(v) => set('desc', v)} />
        </div>
        <span className="bpr">
          <TRC v={t.trc} />
          <small>
            TSB {show(t.tsb, usd)} · {usd(t.budget)} incentives
          </small>
          {missing && <small>Enter {missing} to see results</small>}
        </span>
        {!locked && (
          <button type="button" className="bpbtn ib" aria-label={`Remove measure ${m.mid || i + 1}`} title="Remove measure" onClick={onRemove}>
            ✕
          </button>
        )}
      </div>
      <div className="bpmf">
        <SelectField label="Climate zone" value={m.cz} disabled={locked} options={[['', '—'], ...CLIMATE_ZONES]} onChange={(v) => set('cz', v)} />
        <TextField label="Building type" value={m.bt} disabled={locked} list="bp-bt" onChange={(v) => set('bt', v)} />
        <TextField label="Unit" value={m.unit} disabled={locked} placeholder="each, ton, sq ft" onChange={(v) => set('unit', v)} />
        <NumField label="Quantity per year" value={m.qty} min={0} disabled={locked} onChange={(v) => set('qty', v)} />
        {UNIT_FIELDS.map(([k, label, hint]) => (
          <NumField key={k} label={label} hint={hint} value={m[k as UnitKey]} disabled={locked} onChange={(v) => set(k as UnitKey, v)} />
        ))}
      </div>
      <p className="mt-1.5 text-xs text-muted-foreground">Source: {m.src === 'csv' ? 'CSV upload' : m.src === 'etrm' ? 'eTRM' : 'entered by hand'}</p>
    </div>
  );
}

const PAGE = 40;

/** One program: identity, non-incentive costs, and its measures with values entered by hand or from a CSV. */
export function ProgramEditor({
  r,
  period,
  locked,
  onChange,
  onBack,
  onRemove,
}: {
  r: ProgramResult;
  period: Period;
  locked: boolean;
  onChange: (p: Program, msg?: string) => void;
  onBack: () => void;
  onRemove: () => void;
}) {
  const p = r.p;
  const [all, setAll] = useState(false);
  const set = <K extends keyof Program>(k: K, v: Program[K], msg?: string) => onChange({ ...p, [k]: v }, msg);
  const shown = all ? r.byMeasure : r.byMeasure.slice(0, PAGE);
  return (
    <div id="program-editor">
      <datalist id="bp-bt">
        {BUILDING_TYPES.map(([c, n]) => (
          <option key={c} value={c}>
            {n}
          </option>
        ))}
      </datalist>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <span className="bpk !text-link">{p.id}</span>
          <h3 className="mt-0.5 text-xl font-bold">{p.name}</h3>
          {p.from && (
            <p className="text-[13px] text-muted-foreground">
              Carries forward {p.from}
              {p.ref !== null ? ` · 2024–2027 filed budget ${usd(p.ref)} (${usd(p.ref / 4)} a year)` : ''}
            </p>
          )}
        </div>
        <div className="flex gap-2">
          <button type="button" className="bpbtn" onClick={onBack}>
            All programs
          </button>
          {!locked && (
            <button type="button" className="bpbtn" onClick={onRemove}>
              Remove
            </button>
          )}
        </div>
      </div>

      <div className="bpf">
        <TextField label="Name" value={p.name} disabled={locked} onChange={(v) => set('name', v)} />
        <SelectField label="Segment" value={p.segment} disabled={locked} options={BP_SEGMENTS} onChange={(v) => set('segment', v)} />
        <SelectField label="Sector" value={p.sector} disabled={locked} options={BP_SECTORS} onChange={(v) => set('sector', v)} />
        <label className="bpfld" htmlFor="bvAdj">
          <span>
            2032–2035 participation <b className="text-foreground">{Math.round(p.adj * 100)}%</b>
          </span>
          <input
            id="bvAdj"
            type="range"
            min={0.5}
            max={1.5}
            step={0.05}
            value={p.adj}
            disabled={locked}
            onChange={(e) => set('adj', Number(e.target.value), 'Mid-cycle participation updated')}
            className="!min-h-0 !border-0 !p-0"
          />
        </label>
      </div>

      <h4 className="mt-4 text-[15px] font-bold">Non-incentive costs per program year</h4>
      <div className="bpf !mt-1">
        {COSTS.map(([k, label]) => (
          <NumField key={k} label={label} hint="$ / yr" value={p.cost[k]} min={0} disabled={locked} onChange={(v) => set('cost', { ...p.cost, [k]: v })} />
        ))}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        {period === 'p1' ? 'Period 1 uses these for 4 years.' : 'Period 2 scales them by the participation setting.'} Left blank, a cost counts as $0.
      </p>

      <div className="mb-2 mt-5 flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-[15px] font-bold">
          Measures <span className="font-normal text-muted-foreground">· {p.ms.length}</span>
        </h4>
        <EtrmToggle />
      </div>
      <div className="bpms">
        {shown.map(({ m, t }, i) => (
          <MeasureCard
            key={i}
            m={m}
            i={i}
            t={t}
            locked={locked}
            onChange={(nm) => set('ms', p.ms.map((x, j) => (j === i ? nm : x)))}
            onRemove={() => set('ms', p.ms.filter((_, j) => j !== i), 'Measure removed')}
          />
        ))}
        {!p.ms.length && <p className="py-3 text-sm text-muted-foreground">No measures yet. Add one and enter its values, or upload a batch.</p>}
        {r.byMeasure.length > PAGE && (
          <button type="button" className="bpbtn justify-self-start" onClick={() => setAll((a) => !a)}>
            {all ? `Show the first ${PAGE}` : `Show all ${r.byMeasure.length} measures`}
          </button>
        )}
      </div>
      {!locked && (
        <div className="mt-3 flex flex-wrap gap-2 border-t border-dashed pt-3">
          <button type="button" className="bpbtn pri" onClick={() => set('ms', [...p.ms, emptyMeasure({ qty: null })], 'Measure added')}>
            + Add measure
          </button>
          <button type="button" className="bpbtn" disabled title="Available once the eTRM API is connected">
            Find in eTRM
          </button>
        </div>
      )}
    </div>
  );
}

/** Unique labels for bar rows (program names can repeat). */
function labelled(results: ProgramResult[]) {
  const seen = new Map<string, number>();
  return results.map((r) => {
    const n = (seen.get(r.p.name) ?? 0) + 1;
    seen.set(r.p.name, n);
    return { r, label: n > 1 ? `${r.p.name} (${r.p.id})` : r.p.name };
  });
}

/** Portfolio as built: TRC and budget by program. */
export function PortfolioCharts({ results }: { results: ProgramResult[] }) {
  const L = labelled(results);
  const trc = L.filter((x) => x.r.t.trc !== null).map((x) => ({ label: x.label, v: x.r.t.trc!, sub: `TSB ${show(x.r.t.tsb, usd)}` }));
  const budget = L.filter((x) => x.r.t.budget > 0)
    .map((x) => ({
      label: x.label,
      v: { Incentives: x.r.t.incentives, ...Object.fromEntries(COSTS.map(([k, l]) => [l, x.r.t.cost[k]])) } as Record<string, number>,
    }))
    .sort((a, b) => Object.values(b.v).reduce((s, x) => s + x, 0) - Object.values(a.v).reduce((s, x) => s + x, 0));
  return (
    <div id="portfolio-as-built">
      <h3 className="text-xl font-bold">Portfolio as built</h3>
      <p className="mb-3 text-sm text-muted-foreground">Pick a program to add measures and costs, or add a new one. Each bar updates as you build.</p>
      <div className="grid gap-5 xl:grid-cols-2">
        <div id="trc-by-program" className="min-w-0">
          <h4 className="mb-2 font-bold">TRC by program</h4>
          {trc.length ? (
            <BarRows rows={trc.sort((a, b) => b.v - a.v).slice(0, 25)} fmt={ratio} />
          ) : (
            <p className="text-sm text-muted-foreground">Blank until a program has quantities and benefits per unit entered.</p>
          )}
        </div>
        <div id="budget-by-program" className="min-w-0">
          <h4 className="mb-2 font-bold">Budget by program</h4>
          {budget.length ? (
            <>
              <StackRows rows={budget.slice(0, 25)} keys={BUDGET_KEYS} />
              <Legend keys={BUDGET_KEYS} />
            </>
          ) : (
            <p className="text-sm text-muted-foreground">Blank until incentives or non-incentive costs are entered.</p>
          )}
          {budget.length > 25 && <p className="text-[13px] text-muted-foreground">Top 25 of {budget.length}.</p>}
        </div>
      </div>
    </div>
  );
}
