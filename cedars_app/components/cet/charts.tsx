'use client';

/**
 * CET charts, hand-built SVG drawn at the measured width (README: Charts):
 * a 24-hour line pair with the 4-9 pm band, the 8,760-hour envelope with a
 * crosshair, an hour-by-month heatmap, stacked columns and diverging stacked
 * rows (fuel substitution makes components negative), and ratio bars with
 * the 1.0 line. Hours follow the ACC calendar (2018: Jan 1 is a Monday).
 */

import { SERIES } from '@/components/home/bars';
import { usd } from '@/lib/cedars-meta';
import { useCallback, useMemo, useRef, useState } from 'react';

export const color = (i: number) => SERIES[i % SERIES.length];
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MDAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const MSTART = MDAYS.reduce<number[]>((a, d, i) => [...a, (a[i] ?? 0) + d], [0]).slice(0, 12);

/** Hour of year (0-based) on the ACC calendar -> month (0-11), day of month, weekday (0 = Mon), hour. */
export function hourInfo(h: number) {
  const doy = Math.floor(h / 24);
  let m = 11;
  while (MSTART[m] > doy) m--;
  return { month: m, day: doy - MSTART[m] + 1, dow: doy % 7, hour: h % 24, doy };
}
export const hourLabel = (h: number) => {
  const i = hourInfo(h);
  return `${DAYS[i.dow]} ${MONTHS[i.month]} ${i.day}, ${String(i.hour).padStart(2, '0')}:00`;
};
export const monthHours = (m: number) => [MSTART[m] * 24, (MSTART[m] + MDAYS[m]) * 24] as const;

/** Width of an element, kept current with a ResizeObserver (callback ref). */
export function useWidth(initial = 640): [(el: HTMLElement | null) => void, number] {
  const [w, setW] = useState(initial);
  const obs = useRef<ResizeObserver | null>(null);
  const ref = useCallback((el: HTMLElement | null) => {
    obs.current?.disconnect();
    if (!el) return;
    setW(el.clientWidth || initial);
    obs.current = new ResizeObserver((e) => setW(Math.max(240, Math.floor(e[0].contentRect.width))));
    obs.current.observe(el);
  }, [initial]);
  return [ref, w];
}

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const f = v / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}
export const fmtNum = (v: number, d = 1) =>
  Math.abs(v) >= 1e6 ? `${(v / 1e6).toFixed(d)}M` : Math.abs(v) >= 1e3 ? `${(v / 1e3).toFixed(d)}K` : Math.abs(v) >= 10 ? v.toFixed(0) : v.toFixed(2);

// ---------------------------------------------------------------- 24-hour lines
export type Series24 = { name: string; values: number[]; color: string };

export function Line24({ series, fmt, label, height = 210 }: { series: Series24[]; fmt: (v: number) => string; label: string; height?: number }) {
  const [ref, w] = useWidth(320);
  const [hover, setHover] = useState<number | null>(null);
  const L = 44, R = 64, T = 14, B = 26;
  const all = series.flatMap((s) => s.values);
  const mx = Math.max(...all, 0);
  const mn = Math.min(...all, 0);
  const top = mx > 0 ? niceMax(mx) : 0;
  const bot = mn < 0 ? -niceMax(-mn) : 0;
  const x = (h: number) => L + (h / 23) * (w - L - R);
  const y = (v: number) => T + ((top - v) / (top - bot || 1)) * (height - T - B);
  // end labels at their line's last value, pushed apart so they never overlap
  const order = series.map((s, i) => ({ i, y: y(s.values[23]) + 4 })).sort((a, b) => a.y - b.y);
  for (let k = 1; k < order.length; k++) if (order[k].y - order[k - 1].y < 14) order[k].y = order[k - 1].y + 14;
  const labelY = order.sort((a, b) => a.i - b.i).map((o) => o.y);
  return (
    <div ref={ref} className="relative min-w-0" onMouseLeave={() => setHover(null)}>
      <svg width={w} height={height} role="img" aria-label={label} className="block overflow-visible"
        onMouseMove={(e) => {
          const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          const h = Math.round(((e.clientX - r.left - L) / (w - L - R)) * 23);
          setHover(h >= 0 && h <= 23 ? h : null);
        }}>
        <rect x={x(16)} y={T} width={x(21) - x(16)} height={height - T - B} fill="var(--zone)" />
        <text x={(x(16) + x(21)) / 2} y={T + 12} textAnchor="middle" fontSize="11" fill="var(--muted-foreground)">4–9 pm</text>
        {[top, (top + bot) / 2, bot].filter((v, i, a) => a.indexOf(v) === i).map((v) => (
          <g key={v}>
            <line x1={L} x2={w - R} y1={y(v)} y2={y(v)} stroke="var(--chart-grid)" />
            <text x={L - 6} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--chart-axis)">{fmt(v)}</text>
          </g>
        ))}
        {bot < 0 && <line x1={L} x2={w - R} y1={y(0)} y2={y(0)} stroke="var(--foreground)" opacity=".5" />}
        {[0, 6, 12, 18, 23].map((h) => (
          <text key={h} x={x(h)} y={height - 8} textAnchor="middle" fontSize="11" fill="var(--chart-axis)">
            {h === 0 ? '12a' : h === 12 ? '12p' : h < 12 ? `${h}a` : h === 23 ? '11p' : `${h - 12}p`}
          </text>
        ))}
        {series.map((s, i) => (
          <g key={s.name}>
            <path d={s.values.map((v, h) => `${h ? 'L' : 'M'}${x(h).toFixed(1)},${y(v).toFixed(1)}`).join('')} fill="none" stroke={s.color} strokeWidth="2.4" />
            <text x={w - R + 6} y={labelY[i]} fontSize="12" fontWeight="700" fill={s.color}>{s.name}</text>
          </g>
        ))}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={T} y2={height - B} stroke="var(--foreground)" opacity=".35" />}
      </svg>
      {hover !== null && (
        <div className="pointer-events-none absolute top-1 rounded-md border bg-popover px-2 py-1 text-xs shadow" style={{ left: Math.min(w - 150, Math.max(0, x(hover) + 8)) }}>
          <b>{hover}:00</b>
          {series.map((s) => (
            <div key={s.name}><span style={{ color: s.color }}>●</span> {s.name}: {fmt(s.values[hover])}</div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- 8,760 envelope
export function Envelope8760({ values, fmt, month, label, fill = 'var(--chart-1)', height = 260, extra }: {
  values: number[];
  fmt: (v: number) => string;
  month: number | null;
  label: string;
  fill?: string;
  height?: number;
  extra?: (h: number) => string | null;
}) {
  const [ref, w] = useWidth(700);
  const [hover, setHover] = useState<number | null>(null);
  const [h0, h1] = month === null ? [0, 8760] : monthHours(month);
  const L = 52, R = 12, T = 10, B = 24;
  const pw = Math.max(1, w - L - R);
  const cols = useMemo(() => {
    const out: { lo: number; hi: number }[] = [];
    const span = (h1 - h0) / pw;
    for (let i = 0; i < pw; i++) {
      const a = Math.floor(h0 + i * span);
      const b = Math.max(a + 1, Math.floor(h0 + (i + 1) * span));
      let lo = Infinity, hi = -Infinity;
      for (let h = a; h < b && h < 8760; h++) {
        lo = Math.min(lo, values[h] ?? 0);
        hi = Math.max(hi, values[h] ?? 0);
      }
      out.push({ lo: Number.isFinite(lo) ? lo : 0, hi: Number.isFinite(hi) ? hi : 0 });
    }
    return out;
  }, [values, h0, h1, pw]);
  const mx = Math.max(0, ...cols.map((c) => c.hi));
  const mn = Math.min(0, ...cols.map((c) => c.lo));
  const top = mx > 0 ? niceMax(mx) : 0;
  const bot = mn < 0 ? -niceMax(-mn) : 0;
  const y = (v: number) => T + ((top - v) / (top - bot || 1)) * (height - T - B);
  const d = cols.map((c, i) => `M${L + i + 0.5},${y(c.hi).toFixed(1)}V${y(c.lo).toFixed(1)}`).join('');
  const ticks = month === null ? MONTHS.map((m, i) => ({ h: MSTART[i] * 24, t: m })) : [1, 8, 15, 22, 29].filter((dd) => dd <= MDAYS[month]).map((dd) => ({ h: h0 + (dd - 1) * 24, t: String(dd) }));
  const hx = (h: number) => L + ((h - h0) / (h1 - h0)) * pw;
  return (
    <div ref={ref} className="relative min-w-0" onMouseLeave={() => setHover(null)}>
      <svg width={w} height={height} role="img" aria-label={label} className="block"
        onMouseMove={(e) => {
          const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          const i = Math.floor(e.clientX - r.left - L);
          setHover(i >= 0 && i < pw ? Math.min(8759, Math.floor(h0 + (i / pw) * (h1 - h0))) : null);
        }}>
        {[top, bot !== 0 ? bot : top / 2, 0].filter((v, i, a) => a.indexOf(v) === i).map((v) => (
          <g key={v}>
            <line x1={L} x2={w - R} y1={y(v)} y2={y(v)} stroke={v === 0 ? 'var(--foreground)' : 'var(--chart-grid)'} opacity={v === 0 ? 0.4 : 1} />
            <text x={L - 6} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--chart-axis)">{fmt(v)}</text>
          </g>
        ))}
        <path d={d} stroke={fill} strokeWidth="1" />
        {ticks.map((t) => (
          <text key={t.h} x={hx(t.h) + 2} y={height - 7} fontSize="11" fill="var(--chart-axis)">{t.t}</text>
        ))}
        {hover !== null && <line x1={hx(hover)} x2={hx(hover)} y1={T} y2={height - B} stroke="var(--foreground)" opacity=".4" />}
      </svg>
      {hover !== null && (
        <div className="pointer-events-none absolute top-1 rounded-md border bg-popover px-2 py-1 text-xs shadow" style={{ left: Math.min(w - 200, Math.max(0, hx(hover) + 8)) }}>
          <div>{hourLabel(hover)}</div>
          <b>{fmt(values[hover] ?? 0)}</b>
          {extra?.(hover) && <div className="text-muted-foreground">{extra(hover)}</div>}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- heatmap
export function Heat({ rows, cols, fmt, label }: { rows: { label: string; values: number[] }[]; cols: string[]; fmt: (v: number) => string; label: string }) {
  const all = rows.flatMap((r) => r.values);
  const mx = Math.max(...all);
  const mn = Math.min(...all);
  const t = (v: number) => (mx === mn ? 0.5 : (v - mn) / (mx - mn));
  return (
    <div role="img" aria-label={label} className="min-w-0 overflow-x-auto">
      <div className="cet-heat" style={{ gridTemplateColumns: `38px repeat(${cols.length}, minmax(10px, 1fr))` }}>
        <span />
        {cols.map((c, i) => <span key={i} className="text-center">{i % 3 === 0 ? c : ''}</span>)}
        {rows.map((r) => (
          <div key={r.label} className="contents">
            <span>{r.label}</span>
            {r.values.map((v, i) => (
              <i key={i} title={`${r.label} ${cols[i]}: ${fmt(v)}`}
                style={{ background: `color-mix(in oklab, ${v < 0 ? 'var(--hot)' : 'var(--chart-1)'} ${Math.round(12 + 88 * t(v))}%, var(--zone))` }} />
            ))}
          </div>
        ))}
      </div>
      <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
        Lower <span className="inline-block h-2.5 w-28 rounded" style={{ background: 'linear-gradient(90deg, color-mix(in oklab, var(--chart-1) 12%, var(--zone)), var(--chart-1))' }} /> Higher
        <span className="ml-2">({fmt(mn)} to {fmt(mx)})</span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- stacked columns
export function Columns({ items, keys, fmt, label, height = 220 }: { items: { label: string; v: Record<string, number> }[]; keys: string[]; fmt: (v: number) => string; label: string; height?: number }) {
  const [ref, w] = useWidth(600);
  const L = 52, R = 8, T = 10, B = 26;
  const pos = items.map((it) => keys.reduce((a, k) => a + Math.max(0, it.v[k] ?? 0), 0));
  const neg = items.map((it) => keys.reduce((a, k) => a + Math.min(0, it.v[k] ?? 0), 0));
  const top = niceMax(Math.max(0, ...pos));
  const bot = Math.min(...neg) < 0 ? -niceMax(-Math.min(...neg)) : 0;
  const y = (v: number) => T + ((top - v) / (top - bot || 1)) * (height - T - B);
  const bw = Math.max(3, (w - L - R) / Math.max(1, items.length) - 3);
  return (
    <div ref={ref} className="min-w-0">
      <svg width={w} height={height} role="img" aria-label={label} className="block">
        {[top, bot !== 0 ? bot : top / 2, 0].filter((v, i, a) => a.indexOf(v) === i).map((v) => (
          <g key={v}>
            <line x1={L} x2={w - R} y1={y(v)} y2={y(v)} stroke={v === 0 ? 'var(--foreground)' : 'var(--chart-grid)'} opacity={v === 0 ? 0.4 : 1} />
            <text x={L - 6} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--chart-axis)">{fmt(v)}</text>
          </g>
        ))}
        {items.map((it, i) => {
          const x0 = L + i * ((w - L - R) / items.length) + 1.5;
          let up = 0, dn = 0;
          const every = Math.ceil(items.length / Math.max(1, Math.floor((w - L) / 46)));
          return (
            <g key={it.label}>
              <title>{`${it.label}\n${keys.filter((k) => it.v[k]).map((k) => `${k}: ${fmt(it.v[k])}`).join('\n')}`}</title>
              {keys.map((k, j) => {
                const v = it.v[k] ?? 0;
                if (!v) return null;
                const a = v > 0 ? up : dn;
                const b = a + v;
                if (v > 0) up = b;
                else dn = b;
                return <rect key={k} x={x0} width={bw} y={Math.min(y(a), y(b))} height={Math.max(0.5, Math.abs(y(a) - y(b)))} fill={color(j)} />;
              })}
              {i % every === 0 && <text x={x0 + bw / 2} y={height - 8} textAnchor="middle" fontSize="11" fill="var(--chart-axis)">{it.label}</text>}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// ---------------------------------------------------------------- diverging stacked rows
export function DivRows({ rows, keys, fmt = usd }: { rows: { label: string; v: Record<string, number> }[]; keys: string[]; fmt?: (v: number) => string }) {
  const pos = rows.map((r) => keys.reduce((a, k) => a + Math.max(0, r.v[k] ?? 0), 0));
  const neg = rows.map((r) => keys.reduce((a, k) => a - Math.min(0, r.v[k] ?? 0), 0));
  const mp = Math.max(1e-9, ...pos);
  const mn = Math.max(0, ...neg);
  const z = mn > 0 ? (mn / (mp + mn)) * 100 : 0;
  return (
    <div className="bars">
      {rows.map((r) => {
        const tot = keys.reduce((a, k) => a + (r.v[k] ?? 0), 0);
        let up = 0, dn = 0;
        return (
          <div key={r.label} className="br">
            <span className="lab" title={r.label}>{r.label}</span>
            <span className="t">
              {mn > 0 && <span className="absolute inset-y-0 w-px bg-foreground/40" style={{ left: `${z}%` }} />}
              {keys.map((k, j) => {
                const v = r.v[k] ?? 0;
                if (!v) return null;
                const wPct = (Math.abs(v) / (mp + mn)) * 100;
                const left = v > 0 ? z + (up / (mp + mn)) * 100 : z - ((dn + Math.abs(v)) / (mp + mn)) * 100;
                if (v > 0) up += v;
                else dn += Math.abs(v);
                return (
                  <i key={k} className="absolute inset-y-0 block animate-grow-x" title={`${r.label} · ${k}: ${fmt(v)}`}
                    style={{ left: `${left}%`, width: `${wPct}%`, background: color(j), opacity: v < 0 ? 0.75 : 1 }} />
                );
              })}
            </span>
            <span className="val">{fmt(tot)}</span>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- ratio bars
export function RatioBars({ rows, sub }: { rows: { label: string; v: number | null; title?: string }[]; sub?: (i: number) => string }) {
  const mx = Math.max(1.5, ...rows.map((r) => r.v ?? 0)) * 1.05;
  return (
    <div className="bars">
      {rows.map((r, i) => (
        <div key={r.label + i} className="br" title={r.title ?? r.label}>
          <span className="lab">{r.label}</span>
          <span className="t">
            <span className="absolute inset-y-[-3px] border-l-2 border-dashed border-foreground/50" style={{ left: `${(1 / mx) * 100}%` }} />
            <span className="block h-full rounded-r animate-grow-x" style={{ width: `${Math.max(0, ((r.v ?? 0) / mx) * 100)}%`, background: (r.v ?? 0) < 1 ? 'var(--hot)' : 'var(--chart-1)' }} />
          </span>
          <span className="val tabular-nums">
            {r.v === null ? 'n/a' : r.v.toFixed(2)}
            {(r.v ?? 0) < 1 && r.v !== null ? ' ▾' : ''}
            {sub && <small className="block">{sub(i)}</small>}
          </span>
        </div>
      ))}
    </div>
  );
}

export function KeyLegend({ keys }: { keys: string[] }) {
  return (
    <div className="leg">
      {keys.map((k, i) => (
        <span key={k}><i style={{ background: color(i) }} />{k}</span>
      ))}
    </div>
  );
}
