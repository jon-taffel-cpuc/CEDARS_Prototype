'use client';

/**
 * Programs and Claims: one program year at a time. The header picks the year
 * (with its status), the PA and optionally one program; tabs are Overview,
 * Quarterly claims (Q1-Q4) and Annual report.
 * State lives in the URL: ?year=&pa=&prg=&tab=&q=
 */

import { Sel } from '@/components/home/controls';
import { usePrograms } from '@/components/programs/api';
import { AnnualTab } from '@/components/programs/annual';
import { EvaluationTab } from '@/components/programs/evaluation';
import { FilingsTab } from '@/components/programs/filings';
import { OverviewTab } from '@/components/programs/overview';
import { PAS, paShort } from '@/lib/cedars-meta';
import {
  ALL_TABS,
  CYCLE,
  cycleStart,
  defaultQuarter,
  FIRST_YEAR,
  isoToday,
  jobs,
  LAST_YEAR,
  PROGRAM_YEARS,
  range,
  spanStart,
  STATUS_COLOR,
  tabOpen,
  TABS,
  yearsLabel,
  yearStatus,
  type CalendarData,
  type TabKey,
} from '@/lib/programs-calendar';
import type { ProgramRow } from '@/lib/programs-types';
import { useMeta } from '@/lib/use-meta';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';

export type ViewState = {
  year: number;
  pa: string;
  prg: string | null;
  tab: TabKey;
  quarter: string;
};

export type ViewProps = {
  v: ViewState;
  set: (p: Partial<ViewState>) => void;
  programs: ProgramRow[];
  program: ProgramRow | null;
  cal: CalendarData;
  today: string;
};

export function ProgramsView() {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const today = isoToday();
  const thisYear = Number(today.slice(0, 4));
  const yParam = Number(params.get('year'));
  const year = PROGRAM_YEARS.includes(yParam)
    ? yParam
    : PROGRAM_YEARS.includes(thisYear)
      ? thisYear
      : 2026;
  const pa = PAS.some((p) => p.id === params.get('pa')) ? params.get('pa')! : 'All';
  const prg = params.get('prg') || null;
  const tParam = params.get('tab') as TabKey | null;
  const tab: TabKey = tParam && ALL_TABS.includes(tParam) && tabOpen(tParam, year, today) ? tParam : 'overview';

  const { data: meta } = useMeta();
  const { data: list, error } = usePrograms(year, pa);

  const programs = useMemo(() => list?.programs ?? [], [list]);
  const program = (prg && programs.find((p) => p.id === prg)) || null;

  const cal: CalendarData = useMemo(() => {
    const filed: Record<string, number> = {};
    for (const q of ['Q1', 'Q2', 'Q3', 'Q4']) filed[q] = programs.filter((p) => p.quarters.includes(q)).length;
    return {
      loaded: meta?.years.flatMap((y) => y.quarters) ?? [],
      held: meta?.batches.filter((b) => b.status === 'HELD').flatMap((b) => b.quarters) ?? [],
      filed,
      programs: programs.filter((p) => p.claims > 0 || p.pyBudget || p.cycleBudget).length,
    };
  }, [meta, programs]);
  const qParam = params.get('q');
  const quarter = qParam && /^Q[1-4]$/.test(qParam) ? qParam : defaultQuarter(year, today, cal);

  const set = (p: Partial<ViewState>) => {
    const next = new URLSearchParams(params.toString());
    const put = (k: string, val: string | number | null | undefined) =>
      val === null || val === undefined || val === '' ? next.delete(k) : next.set(k, String(val));
    if ('year' in p) put('year', p.year);
    if ('pa' in p) {
      put('pa', p.pa === 'All' ? null : p.pa);
      if (!('prg' in p)) next.delete('prg');
    }
    if ('prg' in p) put('prg', p.prg);
    if ('tab' in p) put('tab', p.tab === 'overview' ? null : p.tab);
    if ('quarter' in p) put('q', p.quarter);
    router.replace(`${path}?${next.toString()}`, { scroll: false });
  };
  const v: ViewState = { year, pa, prg, tab, quarter };
  const props: ViewProps = { v, set, programs, program, cal, today };

  return (
    <div className="animate-rise">
      <div className="pohd">
        <div className="pohl">
          <h1 className="page-title text-[clamp(30px,4vw,42px)] font-bold">Programs and Claims</h1>
          <YearPicker year={year} today={today} meta={meta} onPick={(y) => set({ year: y })} />
        </div>
        <div className="flex flex-wrap items-end gap-2.5">
          <Sel
            id="poPa"
            label="Program administrator"
            value={pa}
            options={[['All', 'All PAs'], ...PAS.map((p) => [p.id, p.short] as [string, string])]}
            onChange={(val) => set({ pa: val })}
          />
          <ProgramSearch programs={programs} program={program} pa={pa} onPick={(p) => set(p ? { prg: p.id, pa: p.pa } : { prg: null })} />
        </div>
      </div>
      <ViewTabs year={year} today={today} tab={tab} onTab={(t) => set({ tab: t })} />
      {error ? (
        <p className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">{error.message}</p>
      ) : tab === 'overview' ? (
        <OverviewTab {...props} plan={list?.plan ?? []} quartersLoaded={list?.quartersLoaded ?? {}} loading={!list} budgets={list?.budgetsLoaded ?? true} />
      ) : tab === 'claims' ? (
        <FilingsTab {...props} />
      ) : tab === 'annual' ? (
        <AnnualTab {...props} plan={list?.plan ?? []} />
      ) : (
        <EvaluationTab {...props} />
      )}
    </div>
  );
}

/* ------------------------------------------------------------ year picker */

function calFor(meta: ReturnType<typeof useMeta>['data']): CalendarData {
  return {
    loaded: meta?.years.flatMap((y) => y.quarters) ?? [],
    held: meta?.batches.filter((b) => b.status === 'HELD').flatMap((b) => b.quarters) ?? [],
  };
}

function YearPill({
  year, today, meta, big, on, onClick, refProp, ...rest
}: {
  year: number;
  today: string;
  meta: ReturnType<typeof useMeta>['data'];
  big?: boolean;
  on: boolean;
  onClick: () => void;
  refProp?: React.Ref<HTMLButtonElement>;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const c = calFor(meta);
  const s = yearStatus(year, today, c);
  const J = jobs(year, today, c);
  const done = J.filter((j) => j.state === 'done').length;
  const late = J.filter((j) => j.state === 'late').length;
  return (
    <button
      ref={refProp}
      type="button"
      onClick={onClick}
      className={`pyi ${on ? 'on' : ''} ${big ? 'big' : ''}`}
      style={{ '--c': STATUS_COLOR[s] } as React.CSSProperties}
      title={`PY${year} · ${s} · ${done} of ${J.length} jobs complete${late ? ` · ${late} past due` : ''}`}
      {...rest}
    >
      {year === Number(today.slice(0, 4)) && <em className="now">Today</em>}
      <b>
        PY{year}
        {big && <ChevronDown size={16} strokeWidth={2.6} aria-hidden="true" />}
      </b>
      <small>
        <i />
        {s}
        {late ? <span className="lt">{late}!</span> : null}
      </small>
      <span className="pyp" aria-hidden="true">
        <i style={{ width: `${Math.round((done / J.length) * 100)}%` }} />
      </span>
    </button>
  );
}

type Zoom = 'year' | 'cycle' | 'span';

/**
 * Calendar-style picker: years of one 2024-aligned four-year cycle; zoom out
 * to the cycles of an eight-year span, then to the spans; pick to dial back in.
 */
function YearPicker({ year, today, meta, onPick }: { year: number; today: string; meta: ReturnType<typeof useMeta>['data']; onPick: (y: number) => void }) {
  const [open, setOpen] = useState(false);
  const [zoom, setZoom] = useState<Zoom>('year');
  const [from, setFrom] = useState(cycleStart(year));
  const wrap = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    setZoom('year');
    setFrom(cycleStart(year));
    const close = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const step = (d: number) => {
    const y = Math.max(FIRST_YEAR, Math.min(LAST_YEAR, year + d));
    if (y !== year) onPick(y);
  };
  const size = zoom === 'year' ? 4 : zoom === 'cycle' ? 8 : 16;
  const lo = zoom === 'span' ? FIRST_YEAR : from;
  const hi = zoom === 'span' ? LAST_YEAR : Math.min(LAST_YEAR, from + size - 1);
  const canPrev = zoom !== 'span' && from - size >= FIRST_YEAR;
  const canNext = zoom !== 'span' && from + size <= LAST_YEAR;
  const move = (d: number) => setFrom((f) => f + d * size);
  const pick = (y: number) => {
    setOpen(false);
    onPick(y);
    btn.current?.focus();
  };
  const loadedQ = (y: number) => (meta?.years.find((x) => Number(x.year) === y)?.quarters.length ?? 0);
  const blockNote = (f: number, n: number) => {
    const ys = range(f, n).filter((y) => y <= LAST_YEAR);
    const q = ys.reduce((a, y) => a + loadedQ(y), 0);
    const plan = ys.every((y) => y > CYCLE.to);
    return plan ? 'Planning years' : `${q} of ${ys.length * 4} quarters loaded`;
  };
  return (
    <div ref={wrap} className="relative pt-2.5">
      <YearPill
        year={year}
        today={today}
        meta={meta}
        big
        on
        refProp={btn}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Program year PY${year}. Choose another year`}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') (e.preventDefault(), step(-1));
          if (e.key === 'ArrowRight') (e.preventDefault(), step(1));
        }}
      />
      {open && (
        <div
          className="pypop"
          role="dialog"
          aria-label="Choose program year"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setOpen(false);
              btn.current?.focus();
            }
          }}
        >
          <div className="pycal">
            <button type="button" className="pynav" aria-label="Previous" disabled={!canPrev} onClick={() => move(-1)}>
              <ChevronLeft size={16} />
            </button>
            <button
              type="button"
              className="pyzoom"
              disabled={zoom === 'span'}
              title={zoom === 'span' ? 'All years' : `Zoom out to ${zoom === 'year' ? 'the eight-year view' : 'all years'}`}
              onClick={() => {
                if (zoom === 'year') {
                  setZoom('cycle');
                  setFrom(spanStart(from));
                } else setZoom('span');
              }}
            >
              {zoom === 'year' ? `${yearsLabel(lo, hi - lo + 1)} cycle` : zoom === 'cycle' ? `${yearsLabel(lo, hi - lo + 1)}` : `${FIRST_YEAR}–${LAST_YEAR}`}
              {zoom !== 'span' && <ChevronUp size={14} aria-hidden="true" />}
            </button>
            <button type="button" className="pynav" aria-label="Next" disabled={!canNext} onClick={() => move(1)}>
              <ChevronRight size={16} />
            </button>
          </div>
          {zoom === 'year' ? (
            <div className="pyg" role="listbox" aria-label="Program year">
              {range(from, 4)
                .filter((y) => y <= LAST_YEAR)
                .map((y) => (
                  <YearPill key={y} year={y} today={today} meta={meta} on={y === year} role="option" aria-selected={y === year} onClick={() => pick(y)} />
                ))}
            </div>
          ) : (
            <div className="pyblk" role="listbox" aria-label={zoom === 'cycle' ? 'Four-year cycle' : 'Eight-year span'}>
              {(zoom === 'cycle' ? [from, from + 4] : range(0, Math.ceil((LAST_YEAR - FIRST_YEAR + 1) / 8)).map((i) => FIRST_YEAR + i * 8))
                .filter((f) => f <= LAST_YEAR)
                .map((f) => {
                  const n = zoom === 'cycle' ? 4 : 8;
                  const on = year >= f && year < f + n;
                  return (
                    <button
                      key={f}
                      type="button"
                      role="option"
                      aria-selected={on}
                      className={`pyb ${on ? 'on' : ''}`}
                      onClick={() => {
                        setFrom(f);
                        setZoom(zoom === 'cycle' ? 'year' : 'cycle');
                      }}
                    >
                      <b>{yearsLabel(f, Math.min(n, LAST_YEAR - f + 1))}</b>
                      <small>{f === CYCLE.from && n === 4 ? 'Current cycle · budgets loaded' : blockNote(f, n)}</small>
                      <span className="pybq" aria-hidden="true">
                        {range(f, n)
                          .filter((y) => y <= LAST_YEAR)
                          .map((y) => (
                            <i key={y} className={y === year ? 'cur' : ''} style={{ opacity: y > CYCLE.to ? 0.25 : 0.35 + (loadedQ(y) / 4) * 0.65 }} />
                          ))}
                      </span>
                    </button>
                  );
                })}
            </div>
          )}
          <p className="mt-2.5 text-[13px] text-muted-foreground">
            Claims from PY{FIRST_YEAR}. Program budgets are loaded for {CYCLE.from}–{CYCLE.to} only; other years show none loaded. Planning
            for {CYCLE.to + 1} onward is on <Link className="text-link underline" href="/business-plans">Business plans</Link>.
          </p>
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------- program search */

function ProgramSearch({
  programs, program, pa, onPick,
}: {
  programs: ProgramRow[];
  program: ProgramRow | null;
  pa: string;
  onPick: (p: ProgramRow | null) => void;
}) {
  const label = (p: ProgramRow) => `${pa === 'All' ? `${paShort(p.pa)} ` : ''}${p.name} (${p.id})`;
  const [text, setText] = useState('');
  useEffect(() => setText(program ? label(program) : ''), [program?.id, pa]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (val: string) => {
    const q = val.trim().toLowerCase();
    if (!q) return onPick(null);
    const p = programs.find((x) => label(x) === val) ?? programs.find((x) => label(x).toLowerCase().includes(q));
    if (p) onPick(p);
  };
  return (
    <div className="flex items-end gap-1.5">
      <label htmlFor="poS" className="grid gap-1 text-sm text-muted-foreground">
        Program
        <input
          id="poS"
          type="search"
          list="poL"
          placeholder={`Search ${programs.length.toLocaleString('en-US')} programs`}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            if (programs.some((x) => label(x) === e.target.value)) pick(e.target.value);
          }}
          onKeyDown={(e) => e.key === 'Enter' && pick(text)}
          className="min-h-11 w-[min(320px,80vw)] rounded-lg border bg-background px-2.5 text-[15px] text-foreground"
        />
      </label>
      <datalist id="poL">
        {programs.slice(0, 800).map((p) => (
          <option key={`${p.pa}|${p.id}`} value={label(p)} />
        ))}
      </datalist>
      {program && (
        <button
          type="button"
          className="mb-1 grid size-9 place-items-center rounded-lg border bg-background hover:bg-zone"
          aria-label="Show all programs"
          title="Show all programs"
          onClick={() => onPick(null)}
        >
          <X size={16} />
        </button>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------- tabs */

function ViewTabs({ year, today, tab, onTab }: { year: number; today: string; tab: TabKey; onTab: (t: TabKey) => void }) {
  return (
    <div className="pvt" role="tablist" aria-label={`PY${year} views`}>
      {TABS.map(([k, label]) => {
        const open = tabOpen(k, year, today);
        return (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            aria-disabled={!open || undefined}
            title={open ? undefined : `Opens when PY${year} starts`}
            className={tab === k ? 'on' : ''}
            onClick={() => open && onTab(k)}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}
