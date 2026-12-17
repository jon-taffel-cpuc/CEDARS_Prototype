'use client';

import { Skeleton } from '@/components/ui/skeleton';

/** Labelled select, prototype style (label above, 44px control). */
export function Sel<T extends string>({
  id,
  label,
  value,
  options,
  onChange,
  inline = false,
}: {
  id: string;
  label: string;
  value: T;
  options: readonly (T | readonly [T, string])[];
  onChange: (v: T) => void;
  inline?: boolean;
}) {
  return (
    <label htmlFor={id} className={`text-sm text-muted-foreground ${inline ? 'flex items-center gap-1.5' : 'grid gap-1'}`}>
      {label}
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        className={`rounded-lg border bg-background px-2.5 text-[15px] text-foreground ${inline ? 'min-h-9' : 'min-h-11'}`}
      >
        {options.map((o) => {
          const [v, l] = typeof o === 'string' ? [o, o] : o;
          return (
            <option key={v} value={v}>
              {l}
            </option>
          );
        })}
      </select>
    </label>
  );
}

/** Segmented buttons (Count / Dollars / Bill savings). */
export function Seg<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex overflow-hidden rounded-lg border">
      {options.map(([v, l]) => (
        <button
          key={v}
          type="button"
          aria-pressed={value === v}
          onClick={() => onChange(v)}
          className={`min-h-9 px-3 text-sm font-semibold ${value === v ? 'bg-navy text-white dark:bg-primary' : 'bg-transparent'}`}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

export function Card({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <section className={`min-w-0 rounded-xl border bg-card p-4 sm:p-[18px] ${className}`}>{children}</section>;
}

export function Loading({ rows = 6 }: { rows?: number }) {
  return (
    <div role="status" aria-busy="true" aria-label="Loading" className="grid gap-2 py-1">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-5" style={{ width: `${92 - i * 9}%` }} />
      ))}
    </div>
  );
}

export function Failed({ error }: { error: Error }) {
  return <p className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">{error.message}</p>;
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="py-6 text-center text-sm text-muted-foreground">{children}</p>;
}
