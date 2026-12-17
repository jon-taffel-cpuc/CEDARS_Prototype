'use client';

/**
 * The prototype's HTML bar charts as React: bullet rows (stacked value against
 * a target, with a dashed "expected by now" mark), stacked rows, single bars,
 * a legend, and a spark line. Widths are percentages of the largest row.
 */

import { usd } from '@/lib/cedars-meta';

export const SERIES = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-5)',
  'var(--chart-6)',
  'var(--chart-7)',
  'var(--chart-8)',
];
const color = (i: number) => SERIES[i % SERIES.length];
const sum = (r: Record<string, number>, keys: string[]) => keys.reduce((a, k) => a + (r[k] ?? 0), 0);
const P = (x: number, mx: number) => `${Math.max(0, (x / mx) * 100).toFixed(2)}%`;

export type BulletRow = { label: string; v: Record<string, number>; tgt: number | null; pace: number | null };

function stackTitle(label: string, k: string, v: number, t: number) {
  return `${label} · ${k}: ${usd(v)} (${t ? Math.round((v / t) * 100) : 0}%)`;
}

export function BulletRows({ rows, keys, word }: { rows: BulletRow[]; keys: string[]; word: string }) {
  const mx = Math.max(1, ...rows.map((r) => Math.max(sum(r.v, keys), r.tgt ?? 0)));
  return (
    <div className="bars">
      {rows.map((r, i) => {
        const t = sum(r.v, keys);
        const pc = r.tgt ? t / r.tgt : null;
        const showPace = r.tgt !== null && r.pace !== null && r.pace < r.tgt - 1;
        return (
          <div key={r.label} className="br bl">
            <span className="lab" title={r.label}>
              {r.label}
            </span>
            <span className="t">
              {r.tgt ? (
                <span
                  className="trk"
                  style={{ width: P(r.tgt, mx) }}
                  title={`${r.label}: ${usd(t)} of ${usd(r.tgt)} ${word}${showPace ? ` · expected by now ${usd(r.pace)}` : ''}`}
                />
              ) : null}
              <span className="stk animate-grow-x" style={{ width: P(t, mx), animationDelay: `${i * 40}ms` }}>
                {keys.map((k, j) =>
                  (r.v[k] ?? 0) > 0 ? (
                    <i key={k} style={{ flex: r.v[k], background: color(j) }} title={stackTitle(r.label, k, r.v[k], t)} />
                  ) : null,
                )}
              </span>
              {showPace ? <span className="pace" style={{ left: P(r.pace!, mx) }} /> : null}
              {r.tgt ? <span className="tgt" style={{ left: P(r.tgt, mx) }} /> : null}
            </span>
            <span className="val">
              {pc !== null ? <b className="tabular-nums">{Math.round(pc * 100)}%</b> : <b>{usd(t)}</b>}
              <small>{r.tgt ? `${usd(t)} / ${usd(r.tgt)}` : `no ${word}`}</small>
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function BulletLegend({ keys, word, paced }: { keys: string[]; word: string; paced: boolean }) {
  return (
    <div className="leg">
      {keys.map((k, i) => (
        <span key={k}>
          <i style={{ background: color(i) }} />
          {k}
        </span>
      ))}
      <span>
        <i className="lk-t" />
        {word[0].toUpperCase() + word.slice(1)}
      </span>
      {paced && (
        <span>
          <i className="lk-p" />
          Expected by now
        </span>
      )}
    </div>
  );
}

export function StackRows({ rows, keys }: { rows: { label: string; v: Record<string, number> }[]; keys: string[] }) {
  const mx = Math.max(1, ...rows.map((r) => sum(r.v, keys)));
  return (
    <div className="bars">
      {rows.map((r, i) => {
        const t = sum(r.v, keys);
        return (
          <div key={r.label} className="br">
            <span className="lab" title={r.label}>
              {r.label}
            </span>
            <span className="t">
              <span className="stk animate-grow-x" style={{ width: P(t, mx), animationDelay: `${i * 40}ms` }}>
                {keys.map((k, j) =>
                  (r.v[k] ?? 0) > 0 ? (
                    <i key={k} style={{ flex: r.v[k], background: color(j) }} title={stackTitle(r.label, k, r.v[k], t)} />
                  ) : null,
                )}
              </span>
            </span>
            <span className="val">{usd(t)}</span>
          </div>
        );
      })}
    </div>
  );
}

export function BarRows({
  rows,
  fmt,
}: {
  rows: { label: string; v: number; sub?: string }[];
  fmt: (v: number) => string;
}) {
  const mx = Math.max(1, ...rows.map((r) => r.v));
  return (
    <div className="bars">
      {rows.map((r, i) => (
        <div key={r.label} className="br" title={`${r.label}: ${fmt(r.v)}${r.sub ? ` · ${r.sub}` : ''}`}>
          <span className="lab">{r.label}</span>
          <span className="t">
            <span
              className="block h-full rounded-r animate-grow-x"
              style={{ width: P(r.v, mx), background: 'var(--chart-1)', animationDelay: `${i * 40}ms` }}
            />
          </span>
          <span className="val">{fmt(r.v)}</span>
        </div>
      ))}
    </div>
  );
}

export function Legend({ keys }: { keys: string[] }) {
  return (
    <div className="leg">
      {keys.map((k, i) => (
        <span key={k}>
          <i style={{ background: color(i) }} />
          {k}
        </span>
      ))}
    </div>
  );
}

/**
 * Line over time with an optional dashed reference (1.0 for TRC). `mark` rings
 * one point (default: the last); points in `hollow` (partial years) draw open.
 */
export function SparkLine({
  xs, vs, refLine, name, by = 'quarter', mark, hollow = [], area = false, fmt = (v: number) => v.toFixed(2),
}: {
  xs: string[];
  vs: (number | null)[];
  refLine?: number;
  name: string;
  by?: 'quarter' | 'year';
  mark?: number;
  hollow?: number[];
  area?: boolean;
  fmt?: (v: number) => string;
}) {
  const W = 160, H = 40, PAD = 4;
  const ok = vs.filter((v): v is number => v !== null && Number.isFinite(v));
  if (ok.length < 2) return null;
  let mx = Math.max(refLine ?? -Infinity, ...ok);
  let mn = Math.min(refLine ?? Infinity, ...ok);
  if (mx - mn < 0.05) {
    mx += 0.05;
    mn -= 0.05;
  }
  const x = (i: number) => PAD + (xs.length < 2 ? 0 : i / (xs.length - 1)) * (W - 2 * PAD);
  const y = (v: number) => PAD + ((mx - v) / (mx - mn)) * (H - 2 * PAD);
  let d = '';
  let pen = false;
  vs.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) {
      pen = false;
      return;
    }
    d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
    pen = true;
  });
  const valid = vs.map((v, i) => (v !== null && Number.isFinite(v) ? i : -1)).filter((i) => i >= 0);
  const last = valid.at(-1)!;
  const dot = mark !== undefined && valid.includes(mark) ? mark : last;
  // Area under the line, one closed shape per unbroken run.
  const fill = area
    ? d
        .split('M')
        .filter(Boolean)
        .map((seg) => {
          const pts = seg.split('L');
          const x0 = pts[0].split(',')[0];
          const x1 = pts.at(-1)!.split(',')[0];
          return `M${seg}L${x1},${H}L${x0},${H}Z`;
        })
        .join('')
    : '';
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={`${name} by ${by}, ${xs[0]} to ${xs[xs.length - 1]}`}
      className="block h-full w-full overflow-visible"
    >
      <title>{xs.map((q, i) => `${q}: ${vs[i] === null ? 'n/a' : fmt(vs[i]!)}${hollow.includes(i) ? ' (partial year)' : ''}`).join('\n')}</title>
      {fill && <path d={fill} fill="var(--chart-1)" opacity=".12" />}
      {refLine !== undefined && (
        <line x1={PAD} x2={W - PAD} y1={y(refLine)} y2={y(refLine)} stroke="var(--foreground)" strokeDasharray="3 3" opacity=".45" vectorEffect="non-scaling-stroke" />
      )}
      <path d={d} fill="none" stroke="var(--chart-1)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      {/* Dots as zero-length round-capped lines: they stay round however the SVG stretches. */}
      {[...hollow.filter((i) => valid.includes(i) && i !== dot), dot].map((i) => {
        const open = hollow.includes(i);
        const r = i === dot && mark !== undefined ? 8 : 6;
        const at = { x1: x(i), x2: x(i), y1: y(vs[i]!), y2: y(vs[i]!), strokeLinecap: 'round' as const, vectorEffect: 'non-scaling-stroke' };
        return (
          <g key={i}>
            <line {...at} stroke="var(--chart-1)" strokeWidth={r} />
            {open && <line {...at} stroke="var(--background)" strokeWidth={r - 3.5} />}
          </g>
        );
      })}
    </svg>
  );
}
