'use client';

/**
 * Programs and Claims: one program year at a time. The header picks the year
 * (with its status), the PA and optionally one program; the job timeline is
 * the tab bar (Overview, File claims, Annual report, Evaluation results).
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
  defaultQuarter,
  isoToday,
  jobs,
  PROGRAM_YEARS,
  shortDate,
  STATUS_COLOR,
  tabOpen,
  TABS,
  yearStatus,
  type CalendarData,
  type Job,
  type TabKey,
} from '@/lib/programs-calendar';
import type { ProgramRow } from '@/lib/programs-types';
import { useMeta } from '@/lib/use-meta';
import { ChevronDown, X } from 'lucide-react';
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
  const year = (PROGRAM_YEARS as readonly number[]).includes(yParam)
    ? yParam
    : (PROGRAM_YEARS as readonly number[]).includes(thisYear)
      ? thisYear
      : 2026;
  const pa = PAS.some((p) => p.id === params.get('pa')) ? params.get('pa')! : 'All';
  const prg = params.get('prg') || null;
  const tParam = params.get('tab') as TabKey | null;
  const tab: TabKey = tParam && TABS.some(([k]) => k === tParam) && tabOpen(tParam, year, today) ? tParam : 'overview';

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
      <JobTabs year={year} today={today} cal={cal} tab={tab} quarter={quarter} onTab={(t, q) => set(q ? { tab: t, quarter: q } : { tab: t })} />
      {error ? (
        <p className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">{error.message}</p>
      ) : tab === 'overview' ? (
        <OverviewTab {...props} plan={list?.plan ?? []} quartersLoaded={list?.quartersLoaded ?? {}} loading={!list} />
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

function YearPicker({ year, today, meta, onPick }: { year: number; today: string; meta: ReturnType<typeof useMeta>['data']; onPick: (y: number) => void }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const step = (d: number) => {
    const i = PROGRAM_YEARS.indexOf(year as (typeof PROGRAM_YEARS)[number]);
    const y = PROGRAM_YEARS[Math.max(0, Math.min(PROGRAM_YEARS.length - 1, i + d))];
    if (y !== year) onPick(y);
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
        aria-haspopup="listbox"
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
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setOpen(false);
              btn.current?.focus();
            }
          }}
        >
          <div className="pyh">Program year · 2024–2027 cycle</div>
          <div className="pyg" role="listbox" aria-label="Program year">
            {PROGRAM_YEARS.map((y) => (
              <YearPill
                key={y}
                year={y}
                today={today}
                meta={meta}
                on={y === year}
                role="option"
                aria-selected={y === year}
                onClick={() => {
                  setOpen(false);
                  onPick(y);
                  btn.current?.focus();
                }}
              />
            ))}
          </div>
          <p className="mt-2.5 text-[13px] text-muted-foreground">
            2028 onward lives on <Link className="text-link underline" href="/business-plans">Business plans</Link>.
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

/* ------------------------------------------------------- job timeline tabs */

const GROUPS: { key: TabKey | 'plan'; name: string; jobs: string[] }[] = [
  { key: 'plan', name: 'Plan', jobs: ['plan', 'tual'] },
  { key: 'overview', name: 'Overview', jobs: ['start'] },
  { key: 'claims', name: 'File claims', jobs: ['q1', 'q2', 'q3', 'q4'] },
  { key: 'annual', name: 'Report', jobs: ['ar'] },
  { key: 'evres', name: 'Evaluation', jobs: ['ep'] },
];

const STATE_WORD = { done: 'Complete', held: 'Waiting to load', late: 'Past due', todo: 'To do' } as const;

function JobTabs({
  year, today, cal, tab, quarter, onTab,
}: {
  year: number;
  today: string;
  cal: CalendarData;
  tab: TabKey;
  quarter: string;
  onTab: (t: TabKey, q?: string) => void;
}) {
  const J = jobs(year, today, cal);
  const next = J.findIndex((j) => j.date > today);
  const cell = (j: Job, i: number) => {
    const qon = tab === 'claims' && j.quarter === quarter;
    return (
      <span
        key={j.key}
        className={`pj ${j.state} ${i === 0 ? 'first' : ''} ${i === next && i > 0 ? 'tdy' : ''} ${qon ? 'qon' : ''}`}
        title={`${j.detail}\n${shortDate(j.date)} · ${STATE_WORD[j.state]}`}
        onClick={
          j.quarter && tabOpen('claims', year, today)
            ? (e) => {
                e.stopPropagation();
                onTab('claims', j.quarter!);
              }
            : undefined
        }
      >
        <b />
        <span>{j.label}</span>
        <small>{shortDate(j.date)}</small>
      </span>
    );
  };
  return (
    <div className="ptw">
      <div className="ptl" role="tablist" aria-label={`PY${year} jobs`} style={{ minWidth: J.length * 100 }}>
        {GROUPS.map((g) => {
          const js = J.filter((j) => g.jobs.includes(j.key));
          const say = js.map((j) => `${j.label} ${STATE_WORD[j.state].toLowerCase()}`).join(', ');
          if (g.key === 'plan') {
            return (
              <div key={g.key} className="pt lnk" style={{ flex: `${js.length} 1 0` }}>
                <span className="pn">{g.name}</span>
                <span className="ptj">
                  {js.map((j) => (
                    <Link key={j.key} href={j.href!} className="contents" aria-label={`${j.label}: opens the ${j.label === 'TUAL' ? 'TUAL' : 'Business plans'} page`}>
                      {cell(j, J.indexOf(j))}
                    </Link>
                  ))}
                </span>
              </div>
            );
          }
          const open = tabOpen(g.key, year, today);
          return (
            <button
              key={g.key}
              type="button"
              role="tab"
              aria-selected={tab === g.key}
              aria-disabled={!open || undefined}
              aria-label={`${g.name}: ${say}${open ? '' : `, opens when PY${year} starts`}`}
              className={`pt ${tab === g.key ? 'on' : ''}`}
              style={{ flex: `${js.length} 1 0` }}
              onClick={() => open && onTab(g.key as TabKey)}
            >
              <span className="pn">{g.name}</span>
              <span className="ptj">{js.map((j) => cell(j, J.indexOf(j)))}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
