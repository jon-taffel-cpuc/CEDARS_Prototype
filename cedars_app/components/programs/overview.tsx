'use client';

/**
 * Overview of a program year: spark cards (TSB and spending by program, TRC
 * and PAC by year), progress against plan, the budgets table, measure mix
 * and sites served, and, for one program, its claims.
 *
 * Plan basis:
 *   one program with a filed program-year budget (4.1)  -> that year's budget and savings forecast
 *   one program without one (IOUs and most PAs)         -> 2024-2027 budget and TSB, cycle to date
 *   no program picked                                  -> the PAs' filed budgets and IOU TSB goals for the year
 */

import { SERIES } from '@/components/home/bars';
import { Card, Empty, Seg } from '@/components/home/controls';
import { MeasureMix, SitesServed } from '@/components/home/mix-sites';
import { useTrend } from '@/components/programs/api';
import { ClaimsCard } from '@/components/programs/claims-card';
import type { ViewProps } from '@/components/programs/programs-view';
import { orderFor, paShort, ratio, usd } from '@/lib/cedars-meta';
import { cyclePace, yearPace } from '@/lib/programs-calendar';
import type { PaPlan, ProgramRow } from '@/lib/programs-types';
import { download } from '@/components/bp/api';
import { toCsv } from '@/lib/eval';
import { Download } from 'lucide-react';
import { useState } from 'react';

const GRPS = ['Sector', 'Segment', 'PA'] as const;
type Grp = (typeof GRPS)[number];

const fm = (v: number) =>
  Math.abs(v) >= 1e5 ? v.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 }) : Math.round(v).toLocaleString('en-US');
export const progLabel = (p: ProgramRow, pa: string) => (pa === 'All' ? `${paShort(p.pa)} ${p.name}` : p.name);
/** Budget tables spell sectors and segments several ways ("Agricultural Sector", "Codes & Standards"). */
function normLabel(s: string | null): string {
  if (!s) return 'Unassigned';
  const t = s.replace(/\s+Sector$/i, '').replace(/\s*&\s*/g, ' and ').replace(/^Cross[\s-]Cutting$/i, 'Cross-Cutting').trim();
  if (/^(EMV|EM and V|Evaluation,? Measurement,? and Verification)$/i.test(t)) return 'EM&V';
  return t;
}
const groupOf = (p: ProgramRow, g: Grp) => (g === 'PA' ? paShort(p.pa) : normLabel(g === 'Sector' ? p.sector : p.segment));
const MAX_GROUPS = 7;

export function OverviewTab(
  props: ViewProps & { plan: PaPlan[]; quartersLoaded: Record<number, number>; loading: boolean; budgets: boolean },
) {
  const { v, programs, program, loading } = props;
  const inView = program ? [program] : programs;
  return (
    <div>
      {loading ? (
        <div className="sp3" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="spc h-[92px]" />
          ))}
        </div>
      ) : (
        <SparkRow {...props} />
      )}
      <Card>
        <Meters {...props} />
      </Card>
      <Card className="mt-4">
        <BudgetsTable {...props} budgets={props.budgets} />
      </Card>
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <MeasureMix year={String(v.year)} pa={program ? program.pa : v.pa} prg={program?.id} />
        <SitesServed year={String(v.year)} pa={program ? program.pa : v.pa} prg={program?.id} />
      </div>
      {program ? (
        <ClaimsCard key={`${program.pa}|${program.id}|${v.year}`} program={program} year={v.year} />
      ) : (
        <p className="mt-4 text-[13px] text-muted-foreground">
          Pick a program (search above, a bar segment, or a row) to see its claims. {inView.length.toLocaleString('en-US')} programs in view.
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------ spark cards */

function SparkRow({ v, set, programs, program }: ViewProps) {
  const [grp, setGrp] = useState<Grp>('Sector');
  const claimed = programs.some((p) => p.claims > 0);
  const order = orderFor(grp);
  // The largest groups keep their own color; the rest share "Other".
  const weight = new Map<string, number>();
  for (const p of programs) weight.set(groupOf(p, grp), (weight.get(groupOf(p, grp)) ?? 0) + p.spend + (p.cycleBudget ?? 0));
  const top = new Set([...weight.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_GROUPS).map(([g]) => g));
  const gOf = (p: ProgramRow) => (top.has(groupOf(p, grp)) ? groupOf(p, grp) : 'Other');
  const groups = [...new Set(programs.map(gOf))].sort((a, b) => (a === 'Other' ? 1 : b === 'Other' ? -1 : order(a, b)));
  const color = (g: string) => (g === 'Other' ? 'var(--muted-foreground)' : SERIES[groups.indexOf(g) % SERIES.length]);
  const strip = (val: (p: ProgramRow) => number, word: string) => {
    const items = programs
      .map((p) => ({ p, v: Math.max(0, val(p)), g: gOf(p) }))
      .filter((x) => x.v > 0)
      .sort((a, b) => order(a.g, b.g) || b.v - a.v);
    const total = items.reduce((a, x) => a + x.v, 0);
    return {
      total,
      el: items.length ? (
        <div className="spark">
          {items.map(({ p, v: x, g }, i) => {
            const on = program?.id === p.id && program.pa === p.pa;
            const gb = i > 0 && items[i - 1].g !== g;
            return (
              <button
                key={`${p.pa}|${p.id}`}
                type="button"
                className={`sg ${gb ? 'gb' : ''} ${on ? 'on' : program ? 'dim' : ''}`}
                style={{ flexGrow: x, '--c': color(g) } as React.CSSProperties}
                title={`${progLabel(p, 'All')}\n${g}\n${word}: ${usd(x)}`}
                aria-label={`${progLabel(p, 'All')}, ${usd(x)}`}
                onClick={() => set(on ? { prg: null } : { prg: p.id, pa: v.pa === 'All' ? 'All' : p.pa })}
              />
            );
          })}
        </div>
      ) : (
        <span className="text-[13px] text-muted-foreground">Nothing yet</span>
      ),
    };
  };
  const tsb = strip((p) => (claimed ? p.tsb : (p.cycleTsb ?? 0)), claimed ? 'TSB' : '2024–27 TSB forecast');
  const spend = strip((p) => (claimed ? p.spend : (p.pyBudget ?? p.cycleBudget ?? 0)), claimed ? 'Spent' : 'Budget');
  return (
    <div className="sp3">
      <div className="spc">
        <div className="sph">
          <span>{claimed ? `TSB, PY${v.year}` : 'TSB forecast, 2024–27'}</span>
        </div>
        <div className="sprw">
          {tsb.el}
          <b className="spt">{usd(tsb.total)}</b>
        </div>
      </div>
      <div className="spc">
        <div className="sph">
          <span>{claimed ? `Spent, PY${v.year}` : 'Budget'}</span>
        </div>
        <div className="sprw">
          {spend.el}
          <b className="spt">{usd(spend.total)}</b>
        </div>
      </div>
      <TrendCard pa={program ? program.pa : v.pa} prg={program?.id} year={v.year} />
      <div className="spft">
        <div className="spkl">
          {groups.map((g) => (
            <span key={g}>
              <i style={{ background: color(g) }} />
              {g}
            </span>
          ))}
        </div>
        <Seg label="Color by" value={grp} options={GRPS.map((g) => [g, g] as [Grp, string])} onChange={setGrp} />
      </div>
    </div>
  );
}

function TrendCard({ pa, prg, year }: { pa: string; prg?: string; year: number }) {
  const { data } = useTrend(pa, prg);
  // One point per program year.
  const P = (data?.points ?? []).filter((p) => p.trc !== null || p.pac !== null);
  const cur = P.find((p) => p.q === String(year)) ?? null;
  const W = 320, H = 56, pd = 6;
  const vs = P.flatMap((p) => [p.trc, p.pac]).filter((x): x is number => x !== null && Number.isFinite(x));
  const lo = Math.min(0.5, ...vs), hi = Math.max(1.5, ...vs);
  const x = (i: number) => pd + (P.length < 2 ? (W - 2 * pd) / 2 : (i * (W - 2 * pd)) / (P.length - 1));
  const y = (val: number) => H - pd - ((val - lo) / (hi - lo)) * (H - 2 * pd);
  const ci = P.findIndex((p) => p.q === String(year));
  const line = (k: 'trc' | 'pac', c: string) => {
    const pts = P.map((p, i) => (p[k] === null ? null : `${x(i)},${y(p[k]!)}`)).filter(Boolean).join(' ');
    return (
      <g>
        <polyline points={pts} fill="none" stroke={c} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        {P.map((p, i) => (p[k] === null ? null : <circle key={i} cx={x(i)} cy={y(p[k]!)} r={i === ci ? 4 : 2.6} fill={c} stroke="var(--background)" strokeWidth="1.5" />))}
      </g>
    );
  };
  return (
    <div className="spc">
      <div className="sph">
        <span className="whitespace-nowrap">
          <i className="lk-trc" />
          TRC <i className="lk-pac" />
          PAC
        </span>
        {cur && (
          <span className="whitespace-nowrap" title={`PY${year}: TRC ${ratio(cur.trc)}, PAC ${ratio(cur.pac)}`}>
            PY{year} <b className={(cur.trc ?? 1) < 1 ? 'text-[var(--hot)]' : ''}>{ratio(cur.trc)}</b> · <b>{ratio(cur.pac)}</b>
          </span>
        )}
      </div>
      {P.length ? (
        <div className="spln">
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="TRC and PAC by program year">
            <title>{P.map((p) => `PY${p.q}: TRC ${ratio(p.trc)}, PAC ${ratio(p.pac)}`).join('\n')}</title>
            {ci >= 0 && <rect x={x(ci) - 5} y="0" width="10" height={H} rx="4" fill="var(--gold)" opacity=".2" />}
            <line x1="0" x2={W} y1={y(1)} y2={y(1)} stroke="var(--muted-foreground)" strokeWidth="1" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
            {line('pac', 'var(--teal)')}
            {line('trc', 'var(--pnav)')}
          </svg>
          <div className="spax">
            <span>{P[0].q}</span>
            <span>1.0 = break even</span>
            <span>{P[P.length - 1].q}</span>
          </div>
        </div>
      ) : (
        <span className="text-[13px] text-muted-foreground">No claims yet</span>
      )}
    </div>
  );
}

/* --------------------------------------------------------- progress meters */

type MeterSpec = { label: string; act: number; tgt: number | null; fmt: (v: number) => string; pace: number; note?: string };

function Meter({ m }: { m: MeterSpec }) {
  const mx = Math.max(m.act, m.tgt ?? 0, 1e-9);
  const pc = m.tgt ? m.act / m.tgt : null;
  const showPace = !!m.tgt && m.pace > 0 && m.pace < 1;
  return (
    <div className="pm" title={`${m.label}: ${m.fmt(m.act)} of ${m.tgt ? m.fmt(m.tgt) : 'no target'}${showPace ? `\nExpected by now: ${m.fmt(m.tgt! * m.pace)}` : ''}`}>
      <div className="pmh">
        <span>{m.label}</span>
        <b>{pc === null ? m.fmt(m.act) : `${Math.round(pc * 100)}%`}</b>
      </div>
      {m.tgt ? (
        <div className="pmb">
          <i style={{ width: `${((Math.max(0, m.act) / mx) * 100).toFixed(1)}%` }} />
          {showPace && <s className="pace" style={{ left: `${(((m.tgt * m.pace) / mx) * 100).toFixed(1)}%` }} />}
          <s className="tgt" style={{ left: `${((m.tgt / mx) * 100).toFixed(1)}%` }} />
        </div>
      ) : (
        <div className="h-3 border-b border-dashed" aria-hidden="true" />
      )}
      <small>
        {m.tgt ? `${m.fmt(m.act)} of ${m.fmt(m.tgt)}` : 'No target on file'}
        {m.note ? ` · ${m.note}` : ''}
      </small>
    </div>
  );
}

function Meters({ v, programs, program, plan, quartersLoaded, today }: ViewProps & { plan: PaPlan[]; quartersLoaded: Record<number, number> }) {
  const sum = (f: (p: ProgramRow) => number, ps = programs) => ps.reduce((a, p) => a + f(p), 0);
  const yp = yearPace(v.year, quartersLoaded[v.year] ?? 0, today);
  let basis: string;
  let M: MeterSpec[];
  if (program && program.pyBudget !== null) {
    basis = `PY${v.year} program budget as filed (business plan appendix, tab 4.1)`;
    M = [
      { label: 'Spending', act: program.spend, tgt: program.pyBudget || null, fmt: usd, pace: yp },
      { label: 'Incentives', act: program.incentives, tgt: program.pyIncentiveBudget || null, fmt: usd, pace: yp },
      { label: 'Net kWh', act: program.netKwh, tgt: program.pyNetKwh || null, fmt: fm, pace: yp },
      { label: 'Net therms', act: program.netTherm, tgt: program.pyNetTherm || null, fmt: fm, pace: yp },
      { label: 'TSB, 2024–27', act: program.cycleTsbClaimed, tgt: program.cycleTsb || null, fmt: usd, pace: cyclePace(v.year, quartersLoaded), note: 'cycle to date' },
    ];
  } else if (program) {
    const cp = cyclePace(v.year, quartersLoaded);
    basis = `2024–2027 program budget and TSB (${program.cycleVintage === 'MCAL' ? 'mid-cycle update' : program.cycleVintage === 'TUAL' ? 'TUAL' : 'filed'}), cycle to date through PY${v.year}. No program-year budget is filed for ${paShort(program.pa)}.`;
    M = [
      { label: 'Spending, 2024–27', act: program.cycleSpend, tgt: program.cycleBudget || null, fmt: usd, pace: cp, note: 'cycle to date' },
      { label: 'TSB, 2024–27', act: program.cycleTsbClaimed, tgt: program.cycleTsb || null, fmt: usd, pace: cp, note: 'cycle to date' },
      { label: `Spending, PY${v.year}`, act: program.spend, tgt: null, fmt: usd, pace: 0 },
      { label: 'Net kWh', act: program.netKwh, tgt: null, fmt: fm, pace: 0 },
      { label: 'Net therms', act: program.netTherm, tgt: null, fmt: fm, pace: 0 },
    ];
  } else {
    const budgeted = new Set(plan.filter((p) => p.budget).map((p) => p.pa));
    const goaled = new Set(plan.filter((p) => p.goal).map((p) => p.pa));
    const bud = plan.reduce((a, p) => a + (p.budget ?? 0), 0);
    const goal = plan.reduce((a, p) => a + (p.goal ?? 0), 0);
    basis = `PA budgets filed for PY${v.year}${goal ? ' and the CPUC TSB goals (IOUs, Codes & Standards excluded)' : ''}. Pick a program for its own budget.`;
    M = [
      { label: 'TSB', act: sum((p) => p.tsbNonCs, programs.filter((p) => goaled.has(p.pa))), tgt: goal || null, fmt: usd, pace: yp, note: goal ? 'IOUs vs goal' : undefined },
      { label: 'Spending', act: sum((p) => p.spend, programs.filter((p) => budgeted.has(p.pa))), tgt: bud || null, fmt: usd, pace: yp },
      { label: 'Incentives', act: sum((p) => p.incentives), tgt: null, fmt: usd, pace: 0 },
      { label: 'Net kWh', act: sum((p) => p.netKwh), tgt: null, fmt: fm, pace: 0 },
      { label: 'Net therms', act: sum((p) => p.netTherm), tgt: null, fmt: fm, pace: 0 },
    ];
  }
  const paced = M.some((m) => m.tgt && m.pace > 0 && m.pace < 1);
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[22px] font-bold">Progress against plan</h2>
        <div className="leg !m-0">
          <span>
            <i className="lk-t" />
            Target or budget
          </span>
          {paced && (
            <span>
              <i className="lk-p" />
              Expected by now
            </span>
          )}
        </div>
      </div>
      <div className="pms">
        {M.map((m) => (
          <Meter key={m.label} m={m} />
        ))}
      </div>
      <p className="mt-3 text-[13px] text-muted-foreground">{basis}</p>
    </>
  );
}

/* ----------------------------------------------------------- budgets table */

const MBar = ({ v, t }: { v: number; t: number | null }) =>
  t ? (
    <span className="mbw">
      <span className="mbar">
        <i className={v > t ? 'over' : ''} style={{ width: `${Math.min(100, (v / t) * 100).toFixed(0)}%` }} />
      </span>
      <span className="w-[3ch] text-right">{Math.round((v / t) * 100)}%</span>
    </span>
  ) : (
    <span className="text-muted-foreground">–</span>
  );

type SortKey = 'program' | 'py' | 'cycle' | 'spent' | 'cycleSpent' | 'tsb' | 'trc' | 'claims';
const SORTS: Record<SortKey, (p: ProgramRow) => number | string> = {
  program: (p) => `${paShort(p.pa)} ${p.name}`.toLowerCase(),
  py: (p) => p.pyBudget ?? -Infinity,
  cycle: (p) => p.cycleBudget ?? -Infinity,
  spent: (p) => p.spend,
  cycleSpent: (p) => (p.cycleBudget ? p.cycleSpend / p.cycleBudget : -Infinity),
  tsb: (p) => p.tsb,
  trc: (p) => (p.claims && p.trc !== null ? p.trc : -Infinity),
  claims: (p) => p.claims,
};

function BudgetsTable({ v, set, programs, program, budgets }: ViewProps & { budgets: boolean }) {
  const [all, setAll] = useState(false);
  const [sort, setSort] = useState<{ k: SortKey; desc: boolean } | null>(null);
  const base = program ? [program] : programs;
  const rows = sort
    ? [...base].sort((a, b) => {
        const x = SORTS[sort.k](a), y = SORTS[sort.k](b);
        const c = typeof x === 'string' ? x.localeCompare(y as string) : (x as number) - (y as number);
        return sort.desc ? -c : c;
      })
    : base;
  const shown = all ? rows : rows.slice(0, 25);
  const anyPy = rows.some((p) => p.pyBudget !== null);
  const tot = (f: (p: ProgramRow) => number) => rows.reduce((a, p) => a + f(p), 0);
  const none = <span className="text-muted-foreground">{budgets ? '–' : 'none loaded'}</span>;
  const cyc = `Spent 2024–${String(Math.min(v.year, 2027)).slice(2)} of cycle`;
  if (!rows.length) return <Empty>No programs for this selection.</Empty>;
  const Th = ({ k, children, n = true }: { k: SortKey; children: React.ReactNode; n?: boolean }) => {
    const on = sort?.k === k;
    return (
      <th className={n ? 'n' : ''} aria-sort={on ? (sort!.desc ? 'descending' : 'ascending') : 'none'}>
        <button
          type="button"
          className={`thsort ${on ? 'on' : ''}`}
          onClick={() => setSort(on ? (sort!.desc ? { k, desc: false } : null) : { k, desc: k !== 'program' })}
          title="Sort"
        >
          {children}
          <span aria-hidden="true">{on ? (sort!.desc ? '▼' : '▲') : '↕'}</span>
        </button>
      </th>
    );
  };
  const csv = () =>
    download(
      `budgets_and_spending_PY${v.year}${v.pa === 'All' ? '' : `_${v.pa}`}.csv`,
      toCsv(
        ['PA', 'Program ID', 'Program', 'Sector', 'Segment', `PY${v.year} budget`, '2024-27 budget', `Spent PY${v.year}`, cyc, 'Share of cycle budget spent', 'TSB', 'TRC', 'Claims'],
        rows.map((p) => [
          p.pa, p.id, p.name, p.sector, p.segment,
          p.pyBudget?.toFixed(2) ?? (budgets ? '' : 'none loaded'),
          p.cycleBudget?.toFixed(2) ?? (budgets ? '' : 'none loaded'),
          p.spend.toFixed(2), p.cycleSpend.toFixed(2),
          p.cycleBudget ? (p.cycleSpend / p.cycleBudget).toFixed(4) : '',
          p.tsb.toFixed(2), p.trc?.toFixed(3) ?? '', p.claims,
        ]),
      ),
    );
  return (
    <>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[22px] font-bold">Budgets and spending</h2>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-[13px] text-muted-foreground">
            {!budgets
              ? `No program budgets are loaded for PY${v.year} (budgets are loaded for 2024–2027 only).`
              : `${anyPy ? 'PY budgets are filed for six PAs (tab 4.1); ' : ''}the IOUs and other PAs file program budgets per 2024–2027 cycle.`}
          </span>
          <button type="button" className="dlbtn" onClick={csv}>
            <Download size={15} aria-hidden="true" />
            Download
          </button>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="ptab">
          <thead>
            <tr>
              <Th k="program" n={false}>Program</Th>
              <Th k="py">PY{v.year} budget</Th>
              <Th k="cycle">2024–27 budget</Th>
              <Th k="spent">Spent PY{v.year}</Th>
              <Th k="cycleSpent">{cyc}</Th>
              <Th k="tsb">TSB</Th>
              <Th k="trc">TRC</Th>
              <Th k="claims">Claims</Th>
            </tr>
          </thead>
          <tbody>
            {shown.map((p) => {
              const sel = program?.id === p.id && program.pa === p.pa;
              return (
                <tr
                  key={`${p.pa}|${p.id}`}
                  data-click=""
                  tabIndex={0}
                  aria-selected={sel}
                  onClick={() => set(sel ? { prg: null } : { prg: p.id, pa: v.pa === 'All' ? 'All' : p.pa })}
                  onKeyDown={(e) => e.key === 'Enter' && set(sel ? { prg: null } : { prg: p.id })}
                >
                  <td className="pname" title={`${p.id} · ${p.segment ?? '–'} · ${p.sector ?? '–'}`}>
                    <div className="font-semibold">{progLabel(p, v.pa)}</div>
                    <div className="font-mono text-[12px] text-muted-foreground">{p.id}</div>
                  </td>
                  <td className="n">{p.pyBudget !== null ? usd(p.pyBudget) : none}</td>
                  <td className="n">{p.cycleBudget !== null ? usd(p.cycleBudget) : none}</td>
                  <td className="n">{p.claims ? usd(p.spend) : '–'}</td>
                  <td className="n">{budgets ? <MBar v={p.cycleSpend} t={p.cycleBudget} /> : none}</td>
                  <td className="n">{p.claims ? usd(p.tsb) : '–'}</td>
                  <td className={`n ${p.claims && p.trc !== null && p.trc < 1 ? 'hot' : ''}`}>{p.claims ? ratio(p.trc) : '–'}</td>
                  <td className="n">{p.claims.toLocaleString('en-US')}</td>
                </tr>
              );
            })}
          </tbody>
          {rows.length > 1 && (
            <tfoot>
              <tr>
                <td>All {rows.length.toLocaleString('en-US')} programs</td>
                <td className="n">{anyPy ? usd(tot((p) => p.pyBudget ?? 0)) : none}</td>
                <td className="n">{budgets ? usd(tot((p) => p.cycleBudget ?? 0)) : none}</td>
                <td className="n">{usd(tot((p) => p.spend))}</td>
                <td className="n">
                  {budgets ? <MBar v={tot((p) => (p.cycleBudget ? p.cycleSpend : 0))} t={tot((p) => p.cycleBudget ?? 0) || null} /> : none}
                </td>
                <td className="n">{usd(tot((p) => p.tsb))}</td>
                <td className="n">{ratio(tot((p) => p.trcCost) ? tot((p) => p.benefits) / tot((p) => p.trcCost) : null)}</td>
                <td className="n">{tot((p) => p.claims).toLocaleString('en-US')}</td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {rows.length > shown.length && (
        <button type="button" className="mt-2 text-sm font-semibold text-link underline" onClick={() => setAll(true)}>
          Show all {rows.length.toLocaleString('en-US')} programs
        </button>
      )}
    </>
  );
}
