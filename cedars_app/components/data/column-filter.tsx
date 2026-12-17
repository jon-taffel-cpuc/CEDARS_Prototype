'use client';

/**
 * A column's filter, in its header popover: a number gets "at least / at
 * most", anything else a searchable checklist of its values (with counts,
 * under the other filters) and All / None / Clear.
 */

import { useValues } from '@/components/data/api';
import type { Col, Filter } from '@/lib/dx';
import { formatNumber } from '@/lib/format';
import { useState } from 'react';

const btn = 'min-h-9 rounded-lg border px-3 text-sm font-semibold hover:bg-zone';
const pri = 'min-h-9 rounded-lg bg-navy px-3 text-sm font-semibold text-white hover:opacity-90 dark:bg-primary';

export function ColumnFilter({
  col,
  table,
  version,
  filters,
  onApply,
}: {
  col: Col;
  table: string;
  version: string | null;
  filters: Filter[];
  onApply: (next: Filter[]) => void;
}) {
  const mine = filters.filter((f) => f.c === col.name);
  const others = filters.filter((f) => f.c !== col.name);
  const { data, isLoading, error } = useValues({ table, version, filters: others, col: col.name }, true);

  if (col.type === 'n') return <NumberFilter col={col} mine={mine} others={others} onApply={onApply} range={data} />;
  if (error) return <p className="text-destructive">{(error as Error).message}</p>;
  return <ListFilter col={col} mine={mine} others={others} onApply={onApply} values={data?.values ?? null} distinct={data?.distinct ?? 0} loading={isLoading} />;
}

function NumberFilter({
  col,
  mine,
  others,
  onApply,
  range,
}: {
  col: Col;
  mine: Filter[];
  others: Filter[];
  onApply: (next: Filter[]) => void;
  range?: { min?: string | null; max?: string | null };
}) {
  const [lo, setLo] = useState(String(mine.find((f) => f.op === 'ge')?.v ?? ''));
  const [hi, setHi] = useState(String(mine.find((f) => f.op === 'le')?.v ?? ''));
  const apply = () => {
    const next = [...others];
    if (lo.trim() !== '' && Number.isFinite(Number(lo))) next.push({ c: col.name, op: 'ge', v: Number(lo) });
    if (hi.trim() !== '' && Number.isFinite(Number(hi))) next.push({ c: col.name, op: 'le', v: Number(hi) });
    onApply(next);
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        apply();
      }}
    >
      <b className="block text-heading">{col.name}</b>
      {range?.min != null && (
        <p className="mt-1 text-xs text-muted-foreground">
          Range {formatNumber(range.min)} to {formatNumber(range.max)}
        </p>
      )}
      <div className="my-2 grid grid-cols-2 gap-2">
        <label className="grid gap-1 text-muted-foreground">
          At least
          <input type="number" step="any" value={lo} onChange={(e) => setLo(e.target.value)} className="min-h-10 rounded-lg border bg-background px-2 text-foreground" />
        </label>
        <label className="grid gap-1 text-muted-foreground">
          At most
          <input type="number" step="any" value={hi} onChange={(e) => setHi(e.target.value)} className="min-h-10 rounded-lg border bg-background px-2 text-foreground" />
        </label>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={pri}>
          Apply
        </button>
        <button type="button" className={btn} onClick={() => onApply(others)}>
          Clear
        </button>
      </div>
    </form>
  );
}

function ListFilter({
  col,
  mine,
  others,
  onApply,
  values,
  distinct,
  loading,
}: {
  col: Col;
  mine: Filter[];
  others: Filter[];
  onApply: (next: Filter[]) => void;
  values: { v: string; n: number }[] | null;
  distinct: number;
  loading: boolean;
}) {
  const current = mine.find((f) => f.op === 'in' || f.op === 'eq');
  const initial = current ? new Set(([] as (string | number)[]).concat(current.v ?? []).map((x) => String(x).toUpperCase())) : null;
  const [sel, setSel] = useState<Set<string> | null>(null);
  const [q, setQ] = useState('');
  const [contains, setContains] = useState(String(mine.find((f) => f.op === 'contains')?.v ?? ''));
  const checked = sel ?? new Set((values ?? []).filter((x) => !initial || initial.has(x.v.toUpperCase())).map((x) => x.v));
  const shown = (values ?? []).filter((x) => !q || x.v.toLowerCase().includes(q.toLowerCase()));
  const complete = distinct <= (values?.length ?? 0);
  const toggle = (v: string) => {
    const next = new Set(checked);
    if (next.has(v)) next.delete(v);
    else next.add(v);
    setSel(next);
  };
  const apply = () => {
    const next = [...others];
    if (contains.trim()) next.push({ c: col.name, op: 'contains', v: contains.trim() });
    // Only a real narrowing becomes a filter: untouched, or every value of a complete list, is none.
    if (values && (sel || initial) && checked.size && !(complete && checked.size === values.length)) next.push({ c: col.name, op: 'in', v: [...checked] });
    onApply(next);
  };
  return (
    <div>
      <b className="block text-heading">{col.name}</b>
      <label className="mt-2 grid gap-1 text-muted-foreground">
        Contains
        <input
          type="text"
          value={contains}
          placeholder="Any text"
          onChange={(e) => setContains(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && apply()}
          className="min-h-10 rounded-lg border bg-background px-2 text-foreground"
        />
      </label>
      <label className="mt-2 grid gap-1 text-muted-foreground">
        Values
        <input type="search" value={q} placeholder="Type to narrow" onChange={(e) => setQ(e.target.value)} className="min-h-10 rounded-lg border bg-background px-2 text-foreground" />
      </label>
      <div className="mt-2 max-h-60 overflow-auto rounded-lg border p-1" role="group" aria-label={`${col.name} values`}>
        {loading && <p className="p-2 text-muted-foreground">Reading values…</p>}
        {shown.map((x) => (
          <label key={x.v} className="flex min-h-8 cursor-pointer items-center justify-between gap-2 rounded px-1.5 hover:bg-zone">
            <span className="flex min-w-0 items-center gap-2">
              <input type="checkbox" checked={checked.has(x.v)} onChange={() => toggle(x.v)} />
              <span className="truncate">{x.v || '(blank)'}</span>
            </span>
            <small className="tabular-nums text-muted-foreground">{formatNumber(x.n, 0)}</small>
          </label>
        ))}
        {!loading && !shown.length && <p className="p-2 text-muted-foreground">No values match.</p>}
      </div>
      {!complete && values && (
        <p className="mt-1 text-xs text-muted-foreground">
          The {values.length} most common of {formatNumber(distinct, 0)} values. Use Contains for the rest.
        </p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={pri} onClick={apply}>
          Apply
        </button>
        <button type="button" className={btn} onClick={() => setSel(new Set((values ?? []).map((x) => x.v)))}>
          All
        </button>
        <button type="button" className={btn} onClick={() => setSel(new Set())}>
          None
        </button>
        <button type="button" className={btn} onClick={() => onApply(others)}>
          Clear
        </button>
      </div>
    </div>
  );
}
