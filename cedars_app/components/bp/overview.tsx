'use client';

import { useOverview } from '@/components/bp/api';
import { fmtD } from '@/components/bp/hero';
import { Failed, Loading } from '@/components/home/controls';
import { ratio, usd } from '@/lib/cedars-meta';
import { formatRelative } from '@/lib/format';

const blank = (v: number | null | undefined, f: (x: number) => string) => (v === null || v === undefined ? '—' : f(v));

/** All PAs: one row per application for 2028-2035. Filed values stay blank until an appendix is uploaded. */
export function Overview({ onOpen }: { onOpen: (pa: string) => void }) {
  const { data, isPending, error } = useOverview(true);
  return (
    <div className="bpws">
      <section id="applications-2028-2035" className="bpc min-w-0 rounded-xl border bg-card p-4 sm:p-[18px]">
        <h3 className="mb-1 text-xl font-bold">Applications for 2028–2035</h3>
        <p className="mb-3 text-sm text-muted-foreground">
          Draft figures are as last saved. <b>Filed application</b> stays blank until the PA&rsquo;s application appendix is
          uploaded on its plan. Reference columns come from the budget filings already compiled.
        </p>
        {isPending ? (
          <Loading rows={8} />
        ) : error ? (
          <Failed error={error} />
        ) : (
          <div className="overflow-x-auto">
            <table className="bptbl">
              <thead>
                <tr>
                  <th>Program administrator</th>
                  <th>Status</th>
                  <th className="n">Programs</th>
                  <th className="n">Draft budget, 8 years</th>
                  <th className="n">Draft TRC</th>
                  <th className="n">Filed application, 8 years</th>
                  <th className="n" title="Budget of record per year, 2024–2027 (annual filing, mid-cycle update or TUAL)">
                    Budget of record 2024–2027
                  </th>
                  <th className="n" title="2028–2031 forecast in the PA's 2024–2031 application (non-zero years only)">
                    Earlier forecast 2028–2031
                  </th>
                  <th>Last saved</th>
                </tr>
              </thead>
              <tbody>
                {data!.rows.map((r) => (
                  <tr key={r.pa}>
                    <td>
                      <button
                        type="button"
                        title={r.name}
                        className="whitespace-nowrap text-left font-semibold text-link underline-offset-2 hover:underline"
                        onClick={() => onOpen(r.pa)}
                      >
                        {r.short}
                      </button>
                    </td>
                    <td>
                      <span className={`bptag ${r.status === 'Not started' ? '' : r.status}`}>
                        {r.status === 'Filed' && r.filedAt ? `Filed ${fmtD(r.filedAt)}` : r.status}
                      </span>
                      {r.branches > 0 && <div className="mt-0.5 text-xs text-muted-foreground">{r.branches} branch{r.branches === 1 ? '' : 'es'}</div>}
                    </td>
                    <td className="n">{r.programs ?? (r.seedPrograms ? <span className="text-muted-foreground">{r.seedPrograms} to start</span> : '—')}</td>
                    <td className="n">{blank(r.budget, usd)}</td>
                    <td className={`n ${r.trc !== null && r.trc < 1 ? 'text-[var(--hot)]' : ''}`}>{blank(r.trc, ratio)}</td>
                    <td className="n">
                      {r.filed ? (
                        <span title={`${r.filed.file} · ${r.filed.cycle} · uploaded ${formatRelative(r.filed.uploadedAt)}`}>
                          {blank(r.filed.budget, usd)}
                          {r.filed.years.length > 0 && r.filed.years.length < 8 && (
                            <small className="block text-xs text-muted-foreground">
                              {r.filed.years[0]}–{r.filed.years.at(-1)} only
                            </small>
                          )}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">Not filed</span>
                      )}
                    </td>
                    <td className="n">{blank(r.authorized, usd)}</td>
                    <td className="n">{blank(r.priorApp, usd)}</td>
                    <td className="text-sm text-muted-foreground">{r.savedAt ? `${formatRelative(r.savedAt)}${r.savedBy ? ` · ${r.savedBy}` : ''}` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-3 text-[13px] text-muted-foreground">
          Pick a program administrator to open its plan. A new draft starts from the PA&rsquo;s 2024–2027 mid-cycle program
          table (programs only, no measures or costs); PAs without one start blank.
        </p>
      </section>
    </div>
  );
}
