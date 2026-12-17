'use client';

/**
 * Home, File zone: what is due next, a compressed claims/TUAL timeline that
 * pops out into the full Status Check, and the filing pages as icon buttons.
 */

import { Failed } from '@/components/home/controls';
import { Popout } from '@/components/home/popout';
import { iso, lanes, STATE_TEXT, StatusCheck, type Dot } from '@/components/home/status';
import { NAV } from '@/components/shell/nav-items';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDate } from '@/lib/format';
import { useMeta, type Meta } from '@/lib/use-meta';
import { CalendarClock, CalendarRange } from 'lucide-react';
import Link from 'next/link';

const navIcon = (href: string) => NAV.find((n) => n.href === href)?.icon;

const DOT: Record<Dot['state'], string> = {
  done: 'bg-heading border-heading',
  held: 'bg-gold border-gold',
  late: 'bg-[var(--hot)] border-[var(--hot)]',
  todo: 'bg-background border-heading',
};

const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** Two thin lanes of dots with a today line; year labels only. */
function Strip({ data }: { data: Meta }) {
  const now = new Date();
  const today = iso(now);
  const y0 = now.getFullYear();
  const t0 = `${y0}-01-01`;
  const t1 = `${y0 + 1}-12-31`;
  const x = (d: string) => Math.max(0, Math.min(100, ((Date.parse(d) - Date.parse(t0)) / (Date.parse(t1) - Date.parse(t0))) * 100));
  const ls = lanes(data, today, t0, t1);
  const short = ['Claims', 'TUAL'];
  return (
    <div className="grid gap-1.5">
      {ls.map((lane, li) => (
        <div key={lane.name} className="grid grid-cols-[44px_minmax(0,1fr)] items-center gap-2">
          <span className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground" title={lane.name}>
            {short[li]}
          </span>
          <span className="relative h-4">
            <i className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-border" />
            <i className="absolute left-1/2 top-0 h-full w-px bg-border" />
            {lane.dots.map((d) => (
              <span
                key={d.label}
                role="img"
                aria-label={`${d.label}, due ${formatDate(d.d)}: ${STATE_TEXT[d.state]}`}
                title={`${d.label}\nDue ${formatDate(d.d)} · ${STATE_TEXT[d.state]}`}
                className={`absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 ${DOT[d.state]}`}
                style={{ left: `${x(d.d)}%` }}
              />
            ))}
            <i className="absolute -inset-y-0.5 w-0.5 bg-gold" style={{ left: `${x(today)}%` }} />
          </span>
        </div>
      ))}
      <div className="grid grid-cols-[44px_minmax(0,1fr)] gap-2 text-[11px] text-muted-foreground">
        <span />
        <span className="flex justify-between">
          <span>’{String(y0).slice(2)}</span>
          <span>’{String(y0 + 1).slice(2)}</span>
          <span />
        </span>
      </div>
    </div>
  );
}

export function FileZone() {
  const { data, isPending, error } = useMeta();
  const now = new Date();
  const today = iso(now);
  const all = data ? lanes(data, today, `${now.getFullYear()}-01-01`, `${now.getFullYear() + 1}-12-31`).flatMap((l) => l.dots) : [];
  const next = all.filter((d) => d.state === 'todo').sort((a, b) => a.d.localeCompare(b.d))[0];
  const late = all.filter((d) => d.state === 'late').length;
  const held = all.filter((d) => d.state === 'held').length;
  const days = next ? Math.round((Date.parse(next.d) - Date.parse(today)) / 864e5) : null;

  return (
    <div className="grid content-start gap-3">
      {/* Next due */}
      <section className="rounded-xl border bg-card p-3" aria-label="Next filing due">
        {error ? (
          <Failed error={error} />
        ) : isPending ? (
          <Skeleton className="h-14" />
        ) : (
          <div className="flex items-center gap-3">
            <span className="flex h-12 w-12 flex-none items-center justify-center rounded-xl bg-zone text-heading">
              <CalendarClock className="h-6 w-6" aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              {next ? (
                <>
                  <div className="flex items-baseline gap-2">
                    <b className="text-[26px] leading-none text-heading tabular-nums">{day(next.d)}</b>
                    {days !== null && <span className="text-[13px] font-semibold text-muted-foreground">{days}d</span>}
                  </div>
                  <div className="truncate text-[13px] text-muted-foreground" title={next.sub}>
                    {next.label}
                  </div>
                </>
              ) : (
                <span className="text-sm text-muted-foreground">Nothing due</span>
              )}
            </div>
            <div className="grid gap-1 text-[12px] font-semibold tabular-nums">
              {late > 0 && (
                <span className="inline-flex items-center gap-1" title={`${late} ${STATE_TEXT.late.toLowerCase()}`}>
                  <i className="h-2.5 w-2.5 rounded-full bg-[var(--hot)]" />
                  {late}
                </span>
              )}
              {held > 0 && (
                <span className="inline-flex items-center gap-1" title={`${held} ${STATE_TEXT.held.toLowerCase()}`}>
                  <i className="h-2.5 w-2.5 rounded-full bg-gold" />
                  {held}
                </span>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Compressed timeline */}
      <Popout
        title="Timeline"
        icon={<CalendarRange className="h-4 w-4" aria-hidden="true" />}
        href="/programs?tab=claims"
        hrefLabel="Open Programs and Claims"
        full={<StatusCheck />}
      >
        {error ? <Failed error={error} /> : isPending ? <Skeleton className="h-12" /> : <Strip data={data} />}
      </Popout>

      {/* Filing pages */}
      <nav aria-label="Filing" className="grid grid-cols-3 gap-2">
        {[
          ['/programs', 'Claims'],
          ['/tual', 'TUAL'],
          ['/business-plans', 'Business plans'],
        ].map(([href, label]) => (
          <Link
            key={href}
            href={href}
            className="flex flex-col items-center gap-1.5 rounded-xl border bg-background px-2 py-3 text-center text-[13px] font-semibold leading-tight text-heading no-underline hover:border-heading hover:bg-zone"
          >
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-zone [&_svg]:h-[22px] [&_svg]:w-[22px]">{navIcon(href)}</span>
            {label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
