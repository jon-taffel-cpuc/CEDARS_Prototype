/**
 * Placeholder for a page that is not built yet: its title and purpose from the
 * prototype, and the sections planned for it. Each page replaces this when built.
 */

export type PlannedSection = { title: string; detail: string; data?: string };

export function PageShell({
  title,
  intro,
  sections,
  children,
}: {
  title: string;
  intro: string;
  sections: PlannedSection[];
  children?: React.ReactNode;
}) {
  return (
    <div className="animate-rise">
      <h1 className="page-title text-[clamp(30px,4vw,42px)] font-bold">{title}</h1>
      <p className="mt-3 max-w-[70ch] text-[17px] text-muted-foreground">{intro}</p>
      {children}
      <section aria-labelledby="planned" className="mt-8">
        <div className="mb-3 flex items-baseline justify-between gap-3">
          <h2 id="planned" className="text-xl font-bold">
            Planned for this page
          </h2>
          <span className="rounded-full border px-2.5 py-0.5 text-xs font-semibold text-muted-foreground">Shell</span>
        </div>
        <ol className="grid gap-3 md:grid-cols-2">
          {sections.map((s, i) => (
            <li key={s.title} className="min-w-0 rounded-xl border bg-card p-4">
              <div className="flex items-baseline gap-3">
                <span className="text-sm font-bold tabular-nums text-teal dark:text-link">{String(i + 1).padStart(2, '0')}</span>
                <h3 className="text-base font-semibold">{s.title}</h3>
              </div>
              <p className="mt-1.5 text-sm text-muted-foreground">{s.detail}</p>
              {s.data && (
                <p className="mt-2 break-words font-mono text-[12px] text-muted-foreground">Data: {s.data}</p>
              )}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
