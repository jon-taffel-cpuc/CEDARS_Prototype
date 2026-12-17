'use client';

/**
 * Data Explorer, as in the prototype: tables by group on the left; for the
 * one picked, its version, an AI filter, filter pills, a quick chart, a
 * column chooser, per-column filters, the first 200 rows and a CSV of all
 * of them. Table, version, filters, columns, sort and chart live in the URL,
 * so a view can be shared and the AI assistant can link straight to one.
 */

import { Sparkle } from '@/components/ai/sparkle';
import { post, useCatalog, useChart, useRows, useTableMeta, type AiFilterResult, type TableMeta } from '@/components/data/api';
import { ColumnFilter } from '@/components/data/column-filter';
import { Popover } from '@/components/data/popover';
import { BarRows } from '@/components/home/bars';
import { Card, Failed, Loading, Sel } from '@/components/home/controls';
import { usd } from '@/lib/cedars-meta';
import { cleanFilters, csvCap, filterText, PAGE_ROWS, readFiltersParam, type Col, type Filter } from '@/lib/dx';
import { formatCompact, formatNumber } from '@/lib/format';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useMemo, useState } from 'react';

type Sort = { c: string; dir: 'asc' | 'desc' } | null;

/** Dollar columns, shown as $1.2M in the chart. (Filings' VALUE mixes dollars and savings, so it is left out.) */
const MONEY = /TSB|COST|EXPENDITURE|BUDGET|INCENTIVE|BEN(EFIT)?S?$|_BEN$|REBATE|BILL_SAVINGS/;
const chartFmt = (value: string) => (v: number) => (value === 'Rows' ? formatNumber(v, 0) : MONEY.test(value) ? usd(v) : formatCompact(v));

const iconBtn =
  'inline-flex min-h-10 items-center gap-1.5 rounded-lg border bg-background px-3 text-sm font-semibold text-heading hover:bg-zone aria-pressed:border-navy aria-pressed:bg-zone dark:aria-pressed:border-link';

function useDxState() {
  const sp = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const st = {
    t: sp.get('t') || 'claims',
    v: sp.get('v'),
    f: readFiltersParam(sp.get('f')),
    c: sp.get('c') ? String(sp.get('c')).split(',').filter(Boolean) : null,
    ch: sp.get('ch') === '1',
    gb: sp.get('gb'),
    gv: sp.get('gv') || 'Rows',
    s: ((): Sort => {
      const m = (sp.get('s') ?? '').match(/^(.+)\.(asc|desc)$/);
      return m ? { c: m[1], dir: m[2] as 'asc' | 'desc' } : null;
    })(),
  };
  const set = useCallback(
    (p: Partial<{ t: string; v: string | null; f: Filter[]; c: string[] | null; ch: boolean; gb: string | null; gv: string; s: Sort }>) => {
      const next = new URLSearchParams(sp.toString());
      const put = (k: string, v: string | null | undefined) => (v ? next.set(k, v) : next.delete(k));
      if ('t' in p) put('t', p.t);
      if ('v' in p) put('v', p.v);
      if ('f' in p) put('f', p.f && p.f.length ? JSON.stringify(p.f) : null);
      if ('c' in p) put('c', p.c ? p.c.join(',') : null);
      if ('ch' in p) put('ch', p.ch ? '1' : null);
      if ('gb' in p) put('gb', p.gb);
      if ('gv' in p) put('gv', p.gv === 'Rows' ? null : p.gv);
      if ('s' in p) put('s', p.s ? `${p.s.c}.${p.s.dir}` : null);
      router.replace(`${path}?${next.toString()}`, { scroll: false });
    },
    [sp, router, path],
  );
  return { st, set };
}

/** Numbers as the prototype prints them: whole above 100, otherwise up to 3 decimals. */
function cell(v: string | null | undefined, type: Col['type']): string {
  if (v === null || v === undefined || v === '') return '';
  if (type !== 'n') return String(v);
  const x = Number(v);
  if (!Number.isFinite(x)) return String(v);
  return formatNumber(x, Math.abs(x) >= 100 ? 0 : 3);
}

export function DataExplorer() {
  const { st, set } = useDxState();
  const cat = useCatalog();
  const meta = useTableMeta(st.t, st.v);
  const m = meta.data && meta.data.key === st.t ? meta.data : null;

  const pickTable = (t: string) => set({ t, v: null, f: [], c: null, gb: null, gv: 'Rows', s: null });

  return (
    <div className="animate-rise">
      <h1 className="page-title text-[clamp(30px,4vw,42px)] font-bold">Data Explorer</h1>
      <p className="mt-2 max-w-[75ch] text-[17px] text-muted-foreground">
        Every CEDARS, CET and evaluation table behind the app, with its versions. Filter by column or in plain language, chart it, and download
        it as CSV.
      </p>
      <div className="mt-6 grid gap-6 lg:grid-cols-[220px_minmax(0,1fr)]">
        <nav aria-label="Tables" className="min-w-0">
          {cat.data ? (
            <>
              <div className="lg:hidden">
                <Sel
                  id="dxTbl"
                  label="Table"
                  value={st.t}
                  onChange={pickTable}
                  options={cat.data.groups.flatMap((g) => g.tables.map((t) => [t.key, `${g.group} · ${t.name}`] as const))}
                />
              </div>
              <div className="hidden gap-4 lg:grid lg:sticky lg:top-4">
                {cat.data.groups.map((g) => (
                  <div key={g.group}>
                    <span className="mb-1 block px-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">{g.group}</span>
                    <div className="grid gap-0.5">
                      {g.tables.map((t) => (
                        <button
                          key={t.key}
                          type="button"
                          aria-current={t.key === st.t ? 'page' : undefined}
                          onClick={() => pickTable(t.key)}
                          className={`min-h-9 rounded-lg border-l-4 px-2 text-left text-[15px] font-semibold hover:bg-zone ${
                            t.key === st.t ? 'border-gold bg-zone text-heading' : 'border-transparent'
                          }`}
                        >
                          {t.name}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <Loading rows={8} />
          )}
        </nav>
        <div className="min-w-0">
          {meta.error ? <Failed error={meta.error as Error} /> : m ? <TableView key={m.key} m={m} st={st} set={set} /> : <Card><Loading rows={10} /></Card>}
        </div>
      </div>
    </div>
  );
}

type St = ReturnType<typeof useDxState>['st'];
type SetSt = ReturnType<typeof useDxState>['set'];

function TableView({ m, st, set }: { m: TableMeta; st: St; set: SetSt }) {
  const filters = useMemo(() => cleanFilters(st.f, m.cols), [st.f, m.cols]);
  const names = m.cols.map((c) => c.name);
  const shown = (st.c ?? m.show).filter((c) => names.includes(c));
  const cols = shown.length ? m.cols.filter((c) => shown.includes(c.name)).sort((a, b) => shown.indexOf(a.name) - shown.indexOf(b.name)) : m.cols.slice(0, 9);
  const version = m.version;
  const q = { table: m.key, version, filters };
  const data = useRows({ ...q, cols: cols.map((c) => c.name), sort: st.s }, true);
  const textCols = m.cols.filter((c) => c.type !== 'n');
  const gb = st.gb && names.includes(st.gb) ? st.gb : (m.chart ?? textCols[0]?.name ?? null);
  const nums = m.cols.filter((c) => c.type === 'n');
  const gv = st.gv !== 'Rows' && nums.some((c) => c.name === st.gv) ? st.gv : 'Rows';
  const chart = useChart({ ...q, by: gb, value: gv }, st.ch);

  const [aiQ, setAiQ] = useState('');
  const [note, setNote] = useState<{ text: string; by?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [pop, setPop] = useState<{ kind: 'col' | 'cols'; col?: Col; el: HTMLElement } | null>(null);

  const setFilters = (f: Filter[]) => set({ f });
  const runAi = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = aiQ.trim();
    if (!text) return;
    setBusy(true);
    setNote({ text: 'Working…' });
    try {
      const r = await post<AiFilterResult>('/api/dx/ai-filter', { table: m.key, version, q: text });
      setFilters(r.filters);
      setNote({ text: r.explanation || (r.filters.length ? '' : 'No filters found in that request.'), by: r.by });
    } catch (err) {
      setNote({ text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const cap = csvCap(m.cols.length);
  const csvHref = `/api/dx/csv?t=${encodeURIComponent(m.key)}${version ? `&v=${encodeURIComponent(version)}` : ''}${filters.length ? `&f=${encodeURIComponent(JSON.stringify(filters))}` : ''}`;
  const matching = data.data?.matching ?? 0;
  const placeholder =
    m.key === 'eval_deliverables' ? 'Open for comment, posted by the CPUC' : m.key.startsWith('eval') ? 'Completed studies by SCE' : m.group === 'Reference' ? 'Claims fields with a value list' : 'Commercial customers in climate zone 4';

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">{m.group}</span>
          <h2 className="text-2xl font-bold text-heading">{m.name}</h2>
          <p className="max-w-[80ch] text-muted-foreground">{m.desc}</p>
          {m.note && <p className="mt-1 max-w-[80ch] text-sm italic text-muted-foreground">{m.note}</p>}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          {m.versions.length > 0 && version && (
            <label htmlFor="dxVer" className="grid gap-1 text-sm text-muted-foreground">
              Version
              <select
                id="dxVer"
                value={version}
                onChange={(e) => set({ v: e.target.value })}
                className="min-h-10 max-w-[280px] rounded-lg border bg-background px-2.5 text-[15px] text-foreground"
              >
                {m.versions.map((x) => (
                  <option key={x.id} value={x.id} title={x.note}>
                    {x.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button type="button" className={iconBtn} aria-pressed={st.ch} onClick={() => set({ ch: !st.ch })}>
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
              <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
            Chart
          </button>
          <a href={csvHref} download className={`${iconBtn} no-underline`}>
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
              <path d="M12 4v11M7 10l5 5 5-5M5 20h14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            CSV
          </a>
        </div>
      </div>
      {m.versions.length > 0 && version && (
        <p className="mt-1 text-xs text-muted-foreground">{m.versions.find((x) => x.id === version)?.note}</p>
      )}

      <form
        role="search"
        onSubmit={runAi}
        className="mt-4 flex items-center gap-2 rounded-full border-2 border-teal/50 bg-background py-1 pl-4 pr-1 focus-within:border-teal dark:border-link/50 dark:focus-within:border-link"
      >
        <Sparkle className="text-teal dark:text-link" />
        <input
          aria-label="AI filter: describe the rows you want"
          placeholder={placeholder}
          value={aiQ}
          onChange={(e) => setAiQ(e.target.value)}
          className="min-h-10 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-muted-foreground"
        />
        <button type="submit" disabled={busy || !aiQ.trim()} className="min-h-9 rounded-full bg-navy px-4 text-sm font-semibold text-white disabled:opacity-50 dark:bg-primary">
          {busy ? 'Reading…' : 'Filter'}
        </button>
      </form>
      {note?.text && (
        <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground" role="status">
          {note.text}
          {note.by === 'rules' && <span className="rounded-full border px-2 text-xs">Built-in rules (Cortex unavailable)</span>}
          {note.by === 'model' && <span className="rounded-full border px-2 text-xs">Read by Cortex AI. Check the filters.</span>}
        </p>
      )}

      {filters.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {filters.map((f, i) => (
            <span key={`${f.c}-${i}`} className="inline-flex items-center gap-1 rounded-full border bg-zone py-0.5 pl-3 pr-1 text-sm">
              {filterText(f)}
              <button
                type="button"
                aria-label={`Remove filter: ${filterText(f)}`}
                onClick={() => setFilters(filters.filter((_, j) => j !== i))}
                className="grid h-7 w-7 place-items-center rounded-full hover:bg-background"
              >
                ×
              </button>
            </span>
          ))}
          <button
            type="button"
            className="text-sm font-semibold text-link underline"
            onClick={() => {
              setFilters([]);
              setNote(null);
            }}
          >
            Clear filters
          </button>
        </div>
      )}

      {st.ch && (
        <Card className="mt-4">
          <div className="mb-3 flex flex-wrap items-end gap-3">
            <Sel id="dxGb" label="Group by" value={gb ?? ''} onChange={(v) => set({ gb: v })} options={m.cols.map((c) => c.name)} />
            <Sel id="dxGv" label="Value" value={gv} onChange={(v) => set({ gv: v })} options={[['Rows', 'Rows (count)'] as const, ...nums.map((c) => [c.name, `Sum of ${c.name}`] as const)]} />
          </div>
          {chart.error ? (
            <Failed error={chart.error as Error} />
          ) : chart.data ? (
            <div aria-label={`${chart.data.value === 'Rows' ? 'Rows' : `Sum of ${chart.data.value}`} by ${chart.data.by}`} role="img">
              <BarRows rows={chart.data.bars} fmt={chartFmt(chart.data.value)} />
              <p className="mt-2 text-xs text-muted-foreground">
                {formatNumber(chart.data.groups, 0)} group{chart.data.groups === 1 ? '' : 's'} · total {chartFmt(chart.data.value)(chart.data.total)}
                {filters.length ? ' · filtered' : ''}
              </p>
            </div>
          ) : (
            <Loading rows={6} />
          )}
        </Card>
      )}

      <div className="relative mt-4 rounded-xl border bg-card">
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
          <span className="text-sm text-muted-foreground" aria-live="polite">
            {data.data ? (
              <>
                <b className="text-foreground tabular-nums">{formatNumber(matching, 0)}</b> of {formatNumber(data.data.total, 0)} rows
                {matching > PAGE_ROWS ? `, first ${PAGE_ROWS} shown` : ''}
                {data.isFetching ? ' · updating…' : ''}
              </>
            ) : (
              'Reading rows…'
            )}
          </span>
          <button
            type="button"
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-heading hover:bg-zone"
            aria-haspopup="dialog"
            aria-expanded={pop?.kind === 'cols'}
            onClick={(e) => setPop(pop?.kind === 'cols' ? null : { kind: 'cols', el: e.currentTarget })}
          >
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
              <path d="M4 4h4v16H4zM10 4h4v16h-4zM16 4h4v16h-4z" fill="currentColor" />
            </svg>
            Columns · {cols.length} of {m.cols.length}
          </button>
        </div>
        {data.error ? (
          <div className="p-3">
            <Failed error={data.error as Error} />
          </div>
        ) : !data.data ? (
          <div className="p-3">
            <Loading rows={10} />
          </div>
        ) : data.data.rows.length === 0 ? (
          <p className="px-4 py-10 text-center text-muted-foreground">
            {data.data.total === 0 ? 'This table has no rows yet.' : 'No rows match these filters.'}
            {m.note && data.data.total === 0 ? ` ${m.note}` : ''}
          </p>
        ) : (
          <div className="max-h-[600px] overflow-auto">
            <table className="w-full border-collapse text-sm">
              <thead className="sticky top-0 z-10 bg-zone2">
                <tr>
                  {cols.map((c) => {
                    const on = filters.some((f) => f.c === c.name);
                    const sorted = st.s?.c === c.name ? st.s.dir : null;
                    return (
                      <th key={c.name} scope="col" aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined} className={`whitespace-nowrap border-b px-2 py-1.5 font-semibold text-heading ${c.type === 'n' ? 'text-right' : 'text-left'}`}>
                        <span className={`inline-flex items-center gap-0.5 ${c.type === 'n' ? 'flex-row-reverse' : ''}`}>
                          <button
                            type="button"
                            className="rounded px-1 hover:bg-zone"
                            title="Sort"
                            onClick={() => set({ s: sorted === 'asc' ? { c: c.name, dir: 'desc' } : sorted === 'desc' ? null : { c: c.name, dir: 'asc' } })}
                          >
                            {c.name}
                            {sorted ? (sorted === 'asc' ? ' ▲' : ' ▼') : ''}
                          </button>
                          <button
                            type="button"
                            aria-label={`Filter ${c.name}`}
                            aria-haspopup="dialog"
                            className={`grid h-7 w-7 place-items-center rounded hover:bg-zone ${on ? 'text-teal dark:text-link' : 'text-muted-foreground'}`}
                            onClick={(e) => setPop(pop?.col?.name === c.name ? null : { kind: 'col', col: c, el: e.currentTarget })}
                          >
                            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
                              <path d="M3 5h18l-7 8v6l-4 2v-8z" fill={on ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
                            </svg>
                          </button>
                        </span>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className={data.isFetching ? 'opacity-60' : ''}>
                {data.data.rows.map((r, i) => (
                  <tr key={i} className="border-b last:border-0 hover:bg-zone2">
                    {cols.map((c) => {
                      const v = cell(r[c.name], c.type);
                      return (
                        <td key={c.name} title={v.length > 32 ? v : undefined} className={`whitespace-nowrap px-2 py-1.5 ${c.type === 'n' ? 'text-right tabular-nums' : ''}`}>
                          <span className="block max-w-[280px] truncate">{v}</span>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {data.data && matching > 0 && (
        <p className="mt-2 text-xs text-muted-foreground">
          The CSV has every column{matching > cap ? ` and the first ${formatNumber(cap, 0)} of these ${formatNumber(matching, 0)} rows (the export limit for a table this wide)` : ` and all ${formatNumber(matching, 0)} rows`}.
        </p>
      )}

      {pop?.kind === 'col' && pop.col && (
        <Popover anchor={pop.el} label={`Filter ${pop.col.name}`} onClose={() => setPop(null)}>
          <ColumnFilter
            col={pop.col}
            table={m.key}
            version={version}
            filters={filters}
            onApply={(f) => {
              setFilters(f);
              setPop(null);
            }}
          />
        </Popover>
      )}
      {pop?.kind === 'cols' && (
        <Popover anchor={pop.el} label="Show or hide columns" onClose={() => setPop(null)} width={320}>
          <ColumnChooser
            all={m.cols}
            shown={cols.map((c) => c.name)}
            defaults={m.show}
            onDone={(c) => {
              set({ c });
              setPop(null);
            }}
          />
        </Popover>
      )}
    </div>
  );
}

function ColumnChooser({ all, shown, defaults, onDone }: { all: Col[]; shown: string[]; defaults: string[]; onDone: (c: string[] | null) => void }) {
  const [on, setOn] = useState(new Set(shown));
  const [q, setQ] = useState('');
  const list = all.filter((c) => !q || c.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <div>
      <b className="block text-heading">Columns</b>
      <input type="search" value={q} placeholder="Find a column" onChange={(e) => setQ(e.target.value)} aria-label="Find a column" className="mt-2 min-h-10 w-full rounded-lg border bg-background px-2" />
      <div className="mt-2 max-h-64 overflow-auto rounded-lg border p-1">
        {list.map((c) => (
          <label key={c.name} className="flex min-h-8 cursor-pointer items-center gap-2 rounded px-1.5 hover:bg-zone">
            <input
              type="checkbox"
              checked={on.has(c.name)}
              onChange={() => {
                const next = new Set(on);
                if (next.has(c.name)) next.delete(c.name);
                else next.add(c.name);
                setOn(next);
              }}
            />
            <span className="truncate">{c.name}</span>
          </label>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" disabled={!on.size} className="min-h-9 rounded-lg bg-navy px-3 text-sm font-semibold text-white disabled:opacity-50 dark:bg-primary" onClick={() => onDone(all.map((c) => c.name).filter((c) => on.has(c)))}>
          Done
        </button>
        <button type="button" className="min-h-9 rounded-lg border px-3 text-sm font-semibold hover:bg-zone" onClick={() => setOn(new Set(all.map((c) => c.name)))}>
          All
        </button>
        <button type="button" className="min-h-9 rounded-lg border px-3 text-sm font-semibold hover:bg-zone" onClick={() => onDone(null)}>
          Default
        </button>
      </div>
    </div>
  );
}
