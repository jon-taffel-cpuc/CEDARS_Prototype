'use client';

import { useEvalSummary } from '@/components/eval/api';
import { Card, Failed, Loading } from '@/components/home/controls';
import { NAV } from '@/components/shell/nav-items';
import { CLAIM_CALENDAR, usd } from '@/lib/cedars-meta';
import { formatDate } from '@/lib/format';
import { useMeta, type Meta } from '@/lib/use-meta';
import { ClipboardList, Database, FileSpreadsheet, MessageSquareText, Network, Play, Upload, type LucideIcon } from 'lucide-react';
import Link from 'next/link';

export type Dot = { d: string; label: string; sub: string; state: 'done' | 'held' | 'late' | 'todo' };

export const iso = (d: Date) => d.toISOString().slice(0, 10);

export function lanes(meta: Meta, today: string, t0: string, t1: string) {
  const loaded = new Set(meta.years.flatMap((y) => y.quarters));
  const held = new Set(meta.batches.filter((b) => b.status === 'HELD').flatMap((b) => b.quarters));
  const inWin = (d: string) => d >= t0 && d <= t1;
  const claims: Dot[] = [];
  for (let y = Number(t0.slice(0, 4)) - 1; y <= Number(t1.slice(0, 4)); y++) {
    for (const [q, md, nx, per] of CLAIM_CALENDAR) {
      const d = `${y + nx}-${md}`;
      if (!inWin(d)) continue;
      const key = `${y}${q}`;
      const state = loaded.has(key) ? 'done' : held.has(key) ? 'held' : d <= today ? 'late' : 'todo';
      claims.push({ d, label: `PY${y} ${q} claims`, sub: `${per} ${y}`, state });
    }
    const ad = `${y + 1}-05-01`;
    if (inWin(ad)) {
      const all = CLAIM_CALENDAR.every(([q]) => loaded.has(`${y}${q}`));
      claims.push({ d: ad, label: `PY${y} annual report`, sub: 'Full year, final true-up', state: all ? 'done' : ad <= today ? 'late' : 'todo' });
    }
  }
  const tuals: Dot[] = [];
  for (let y = Number(t0.slice(0, 4)); y <= Number(t1.slice(0, 4)); y++) {
    const d = `${y}-09-01`;
    if (inWin(d)) tuals.push({ d, label: `PY${y + 1} TUAL`, sub: 'True-up advice letter', state: d <= today ? 'done' : 'todo' });
  }
  return [
    { name: 'Claims filings', href: '/programs', dots: claims },
    { name: 'TUAL advice letters', href: '/tual', dots: tuals },
  ];
}

export const STATE_TEXT = { done: 'Loaded', held: 'Waiting to load', late: 'Not in the uploads yet', todo: 'Due' } as const;

const QUARTER_TICK: Record<number, string> = { 4: 'Apr', 7: 'Jul', 10: 'Oct' };

export function StatusCheck() {
  const { data, isPending, error } = useMeta();
  const now = new Date();
  const today = iso(now);
  const t0 = `${now.getFullYear()}-01-01`;
  const t1 = `${now.getFullYear() + 1}-12-31`;
  const x = (d: string) =>
    Math.max(0, Math.min(100, ((Date.parse(d) - Date.parse(t0)) / (Date.parse(t1) - Date.parse(t0))) * 100));
  const ticks: { d: string; l: string }[] = [];
  for (let y = Number(t0.slice(0, 4)); y <= Number(t1.slice(0, 4)); y++)
    for (const m of [1, 4, 7, 10])
      ticks.push({ d: `${y}-${String(m).padStart(2, '0')}-01`, l: m === 1 ? `Jan ’${String(y).slice(2)}` : QUARTER_TICK[m] });

  return (
    <section aria-labelledby="hSC" className="mt-6">
      <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-3">
        <h2 id="hSC" className="text-[22px] font-bold">
          Status Check
        </h2>
        <div className="leg m-0">
          <span>
            <i className="tlk done" />
            Loaded or filed
          </span>
          <span>
            <i className="tlk" style={{ background: 'var(--gold)', borderColor: 'var(--gold)' }} />
            Waiting to load
          </span>
          <span>
            <i className="tlk late" />
            Not in the uploads yet
          </span>
          <span>
            <i className="tlk" />
            Upcoming
          </span>
        </div>
      </div>
      <Card className="relative">
        {error ? (
          <Failed error={error} />
        ) : isPending ? (
          <Loading rows={3} />
        ) : (
          <div className="relative">
            <div className="tlax">
              <span />
              <div>
                {ticks.map((k) => (
                  <span key={k.d} style={{ left: `${x(k.d)}%` }}>
                    {k.l}
                  </span>
                ))}
              </div>
            </div>
            {lanes(data, today, t0, t1).map((lane) => {
              const next = lane.dots.filter((d) => d.state === 'todo').sort((a, b) => a.d.localeCompare(b.d))[0];
              return (
                <div key={lane.name} className="tll">
                  <Link href={lane.href} className="text-sm font-bold text-heading hover:underline">
                    {lane.name}
                  </Link>
                  <div className="tlr">
                    {ticks.map((k) => (
                      <i key={k.d} className="tlg" style={{ left: `${x(k.d)}%` }} />
                    ))}
                    <i className="tlb" />
                    {lane.dots.map((d) => (
                      <span
                        key={d.label}
                        role="img"
                        tabIndex={0}
                        aria-label={`${d.label}, due ${formatDate(d.d)}: ${STATE_TEXT[d.state]}`}
                        title={`${d.label}\n${d.sub}\nDue ${formatDate(d.d)} · ${STATE_TEXT[d.state]}`}
                        className={`tld ${d.state === 'done' ? 'done' : d.state === 'late' ? 'late' : ''}`}
                        style={{
                          left: `${x(d.d)}%`,
                          ...(d.state === 'held' ? { background: 'var(--gold)', borderColor: 'var(--gold)' } : {}),
                        }}
                      />
                    ))}
                    {next && (
                      <span className="tlnx" style={{ left: `${Math.min(88, Math.max(8, x(next.d)))}%` }}>
                        {next.label} · {formatDate(next.d)}
                      </span>
                    )}
                    <i className="tltd" style={{ left: `${x(today)}%` }} />
                  </div>
                </div>
              );
            })}
            <div className="tlax">
              <span />
              <div>
                <span className="font-bold text-[#8a6100] dark:text-gold" style={{ left: `${x(today)}%` }}>
                  Today
                </span>
              </div>
            </div>
            <p className="mt-1 text-[13px] text-muted-foreground">
              Claim dots show whether that quarter is in the loaded CEDARS uploads; TUAL dots follow the September 1 filing calendar.
            </p>
          </div>
        )}
      </Card>
    </section>
  );
}

const Arrow = () => (
  <svg viewBox="0 0 24 24" className="h-5 w-5 flex-none" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 12h14M13 6l6 6-6 6" />
  </svg>
);

function HomeButton({ href, title, sub, icon: Icon }: { href: string; title: string; sub: string; icon: LucideIcon }) {
  return (
    <Link
      href={href}
      className="grid grid-cols-[auto_1fr_auto] items-center gap-3 rounded-xl border bg-background p-3.5 text-heading no-underline hover:border-heading hover:bg-zone"
    >
      <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-zone">
        <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
      </span>
      <span className="min-w-0">
        <b className="block text-base">{title}</b>
        <small className="mt-0.5 block break-words text-[13px] text-muted-foreground">{sub}</small>
      </span>
      <Arrow />
    </Link>
  );
}

function TileHead({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className="mb-2.5 flex items-center justify-between text-heading no-underline hover:underline">
      <h2 className="flex items-center gap-2 text-[22px] font-bold">
        {NAV.find((n) => n.href === href.split(/[?#]/)[0])?.icon}
        {children}
      </h2>
      <Arrow />
    </Link>
  );
}

/** Evaluation Updates: the latest realization rate (once results exist), what is open for comment, and the studies. */
function EvalTile() {
  const { data } = useEvalSummary();
  const lo = 0.4;
  const hi = 1.2;
  const X = (v: number) => (((Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo)) * 100).toFixed(1);
  const years = data ? [...new Set(data.points.map((p) => p.year))].sort() : [];
  const first = data?.open[0];
  return (
    <Card>
      <TileHead href="/evaluation?tab=res">Evaluation Updates</TileHead>
      {data?.rr ? (
        <>
          <div className="mb-2 flex items-baseline gap-2">
            <b className="text-[30px] leading-none text-heading">{Math.round((data.rr.evaluated / (data.rr.claimed || 1)) * 100)}%</b>
            <span className="text-sm text-muted-foreground">PY{data.rr.year} realization rate (TSB)</span>
          </div>
          <div className="mb-3 grid gap-1" role="img" aria-label={`Gross realization rates for ${data.points.length} results`}>
            {years.map((y) => (
              <div key={y} className="grid grid-cols-[54px_1fr] items-center gap-2 text-xs text-muted-foreground">
                <span>PY{y}</span>
                <span className="relative h-4 rounded bg-zone">
                  <i className="absolute inset-y-0 border-l-2 border-foreground" style={{ left: `${X(1)}%` }} />
                  {data.points
                    .filter((p) => p.year === y)
                    .map((p, i) => (
                      <i key={i} className={`dd absolute top-[3px] ${p.v < 0.9 ? 'open' : 'done'}`} style={{ left: `calc(${X(p.v)}% - 5px)` }} title={`${p.label} · ${p.study}\nGross realization ${p.v.toFixed(2)}`} />
                    ))}
                </span>
              </div>
            ))}
          </div>
        </>
      ) : (
        <p className="mb-3 text-sm text-muted-foreground">
          No ex post results are published yet, so every page shows filed values. Upload them on the Evaluation page.
        </p>
      )}
      <div className="grid gap-2.5">
        <HomeButton
          href="/evaluation?tab=proj"
          icon={ClipboardList}
          title="Review evaluation studies"
          sub={data ? `${data.studies.toLocaleString('en-US')} studies · ${data.active} active` : 'Loading…'}
        />
        {data && (
          <HomeButton
            href={first ? `/evaluation?tab=proj&study=${first.studyId}&d=${first.deliverableId}` : '/evaluation?tab=proj'}
            icon={MessageSquareText}
            title={data.open.length ? `${data.open.length} open for comment` : 'Nothing open for comment'}
            sub={first ? `${first.kind}: ${first.studyName}, closes ${formatDate(first.close)}` : 'Deliverables appear here while their comment period runs'}
          />
        )}
      </div>
    </Card>
  );
}

export function HomeTiles() {
  const { data } = useMeta();
  const held = data?.batches.filter((b) => b.status === 'HELD') ?? [];
  return (
    <div className="mt-6 grid items-start gap-4 lg:grid-cols-3">
      <EvalTile />
      <Card>
        <TileHead href="/cet">CET</TileHead>
        <div className="grid gap-2.5">
          <HomeButton href="/cet" icon={Play} title="Run the CET" sub="On your own data or a sample, in the sandbox" />
          <HomeButton href="/cet#hood" icon={Network} title="Explore the data model and logic" sub="Tables, keys and the ETL from filing to results" />
        </div>
      </Card>
      <Card>
        <TileHead href="/data">Data Explorer</TileHead>
        <div className="grid gap-2.5">
          <HomeButton
            href="/data"
            icon={Database}
            title="Explore claims data"
            sub={data ? `${data.build.claims.toLocaleString('en-US')} claims · through ${data.build.thru}` : 'Loading…'}
          />
          <HomeButton
            href="/data"
            icon={FileSpreadsheet}
            title="Explore program filing data"
            sub={data ? `${data.budget.values.toLocaleString('en-US')} budget values from ${data.budget.filesUsed} filings` : 'Loading…'}
          />
          <HomeButton
            href="/data"
            icon={Upload}
            title="Load the next batch"
            sub={
              held.length
                ? held.map((b) => `${b.label} waiting (${b.rows.toLocaleString('en-US')} claims, ${usd(b.tsb)} TSB)`).join('; ')
                : 'No batches waiting'
            }
          />
        </div>
      </Card>
    </div>
  );
}
