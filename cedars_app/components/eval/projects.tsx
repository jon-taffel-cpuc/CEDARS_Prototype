'use client';

/**
 * Projects: what is open for comment today, then every study (PDA and made
 * here), searchable and filterable, with its deliverables as dots.
 */

import { Card, Empty, Failed, Loading, Sel } from '@/components/home/controls';
import { useStudies } from '@/components/eval/api';
import type { EvalNav } from '@/components/eval/eval-view';
import { adminLabel, daysBetween, STATE_DOT, STUDY_STATUSES } from '@/lib/eval';
import type { StudyListRow } from '@/lib/eval-types';
import { shortDate } from '@/lib/programs-calendar';
import { useDeferredValue, useMemo, useState } from 'react';

export type ProjectFilters = { q: string; adm: string; st: string; rt: string; sec: string; open: boolean };
export const NO_FILTERS: ProjectFilters = { q: '', adm: 'All', st: 'All', rt: 'All', sec: 'All', open: false };

const PAGE = 50;
export const STATUS_TAG: Record<string, string> = { Planning: '', Active: 'run', Completed: 'ok', Inactive: '' };

export function StatusTag({ s, inferred }: { s: string; inferred?: boolean }) {
  return (
    <span className={`ptag ${STATUS_TAG[s] ?? ''}`} title={inferred ? 'Inferred from PDA postings: Completed once a final report is posted, Active if anything was posted in the last 24 months' : undefined}>
      {s}
      {inferred ? <span aria-hidden="true">*</span> : null}
    </span>
  );
}

export function Dots({ s }: { s: StudyListRow }) {
  const shown = s.dots.slice(0, 16);
  return (
    <span className="dots">
      {shown.map((d, i) => (
        <i key={i} className={`dd ${STATE_DOT[d.s] ?? ''}`} title={`${d.k} · ${d.s}${d.d ? ` · ${shortDate(d.d)}` : ''}`} />
      ))}
      {s.dots.length > shown.length && <small className="text-xs text-muted-foreground">+{s.dots.length - shown.length}</small>}
      {!s.dots.length && <small className="text-xs text-muted-foreground">None yet</small>}
    </span>
  );
}

const facet = (rows: StudyListRow[], f: (s: StudyListRow) => string[]) => {
  const m = new Map<string, number>();
  for (const s of rows) for (const v of f(s)) m.set(v, (m.get(v) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
};

export function ProjectsList({ nav, f, setF }: { nav: EvalNav; f: ProjectFilters; setF: (f: ProjectFilters) => void }) {
  const { data, error, isLoading } = useStudies();
  const [n, setN] = useState(PAGE);
  const q = useDeferredValue(f.q.trim().toLowerCase());
  const all = useMemo(() => data?.studies ?? [], [data]);
  const admins = useMemo(() => facet(all, (s) => (s.admin ? [s.admin] : ['(none)'])), [all]);
  const rtypes = useMemo(() => facet(all, (s) => s.rtypes), [all]);
  const sectors = useMemo(() => facet(all, (s) => s.sectors), [all]);
  const L = useMemo(
    () =>
      all.filter(
        (s) =>
          (f.adm === 'All' || (f.adm === '(none)' ? !s.admin : s.admin === f.adm || s.admins.includes(f.adm))) &&
          (f.st === 'All' || s.status === f.st) &&
          (f.rt === 'All' || s.rtypes.includes(f.rt)) &&
          (f.sec === 'All' || s.sectors.includes(f.sec)) &&
          (!f.open || s.nOpen > 0) &&
          (!q ||
            `${s.id} ${s.name} ${s.firm ?? ''} ${s.contract ?? ''} ${adminLabel(s.admin)} ${s.tech.join(' ')} ${s.sectors.join(' ')} ${s.pys.map((y) => `PY${y}`).join(' ')}`
              .toLowerCase()
              .includes(q)),
      ),
    [all, f, q],
  );
  const set = (p: Partial<ProjectFilters>) => {
    setN(PAGE);
    setF({ ...f, ...p });
  };
  if (error) return <Failed error={error as Error} />;
  if (isLoading || !data) return <Card><Loading rows={10} /></Card>;
  const today = data.today;

  return (
    <div className="grid gap-4">
      {data.open.length > 0 && (
        <section aria-labelledby="evOpenH">
          <h2 id="evOpenH" className="mb-2 text-lg font-bold">
            Open for comment <span className="text-base font-normal text-muted-foreground">· {data.open.length}</span>
          </h2>
          <div className="evwin">
            {data.open.map((w) => {
              const left = daysBetween(today, w.close);
              return (
                <button key={w.deliverableId} type="button" className="evw" onClick={() => nav.openDeliverable(w.deliverableId, w.studyId)}>
                  <span className="ptag open w-fit">Open for comment</span>
                  <b>{w.kind}</b>
                  <span title={w.title}>{w.studyName}</span>
                  <small>
                    Closes {shortDate(w.close)} · {left === 0 ? 'today' : `${left} day${left === 1 ? '' : 's'} left`} · {w.nComments} comment
                    {w.nComments === 1 ? '' : 's'}
                    {w.closeSource === 'DEFAULT' ? ' · window assumed (14 days)' : ''}
                  </small>
                </button>
              );
            })}
          </div>
        </section>
      )}

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <label htmlFor="evQ" className="grid gap-1 text-sm text-muted-foreground">
            Search
            <input
              id="evQ"
              type="search"
              value={f.q}
              placeholder="Study, firm, contract or tag"
              onChange={(e) => set({ q: e.target.value })}
              className="min-h-11 w-[min(300px,80vw)] rounded-lg border bg-background px-2.5 text-[15px] text-foreground"
            />
          </label>
          <Sel
            id="evAdm"
            label="Administrator"
            value={f.adm}
            onChange={(v) => set({ adm: v })}
            options={[['All', 'All'], ...admins.map(([a, c]) => [a, `${a === '(none)' ? 'Not stated' : adminLabel(a)} (${c})`] as const)]}
          />
          <Sel id="evSt" label="Status" value={f.st} onChange={(v) => set({ st: v })} options={['All', ...STUDY_STATUSES]} />
          <Sel id="evRt" label="Research type" value={f.rt} onChange={(v) => set({ rt: v })} options={[['All', 'All'], ...rtypes.map(([r, c]) => [r, `${r} (${c})`] as const)]} />
          <Sel id="evSec" label="Sector" value={f.sec} onChange={(v) => set({ sec: v })} options={[['All', 'All'], ...sectors.map(([r, c]) => [r, `${r} (${c})`] as const)]} />
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={f.open} onChange={(e) => set({ open: e.target.checked })} />
            Open for comment
          </label>
          {(f.q || f.adm !== 'All' || f.st !== 'All' || f.rt !== 'All' || f.sec !== 'All' || f.open) && (
            <button type="button" className="mb-2 text-sm font-semibold text-link underline" onClick={() => set(NO_FILTERS)}>
              Clear
            </button>
          )}
        </div>
        <button type="button" className="min-h-11 rounded-lg bg-navy px-4 font-semibold text-white dark:bg-primary" onClick={() => nav.newProject()}>
          New project
        </button>
      </div>

      <Card>
        {!L.length ? (
          <Empty>No studies match.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="ptab">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Project</th>
                  <th>Administrator</th>
                  <th>Firm</th>
                  <th>Status</th>
                  <th>Deliverables</th>
                  <th className="n">Last posted</th>
                </tr>
              </thead>
              <tbody>
                {L.slice(0, n).map((s) => (
                  <tr
                    key={s.id}
                    data-click=""
                    tabIndex={0}
                    onClick={() => nav.openStudy(s.id)}
                    onKeyDown={(e) => e.key === 'Enter' && nav.openStudy(s.id)}
                  >
                    <td className="whitespace-nowrap font-mono text-[12.5px]">{s.id}</td>
                    <td className="pname !min-w-[220px] !max-w-[360px]">
                      <div className="font-semibold" title={s.name}>
                        {s.name}
                      </div>
                      <div className="text-[12.5px] text-muted-foreground">
                        {[s.rtypes.filter((r) => r !== 'Other').join(', '), s.sectors.slice(0, 3).join(', '), s.pys.length ? s.pys.map((y) => `PY${y}`).join(', ') : '']
                          .filter(Boolean)
                          .join(' · ') || (s.source === 'APP' ? 'Created here' : '')}
                      </div>
                    </td>
                    <td className="max-w-[140px] truncate" title={adminLabel(s.admin)}>{adminLabel(s.admin)}</td>
                    <td className="max-w-[150px] truncate" title={s.firm ?? ''}>
                      {s.firm ?? <span className="text-muted-foreground">–</span>}
                    </td>
                    <td className="whitespace-nowrap">
                      <StatusTag s={s.status} inferred={s.statusInferred} />
                      {s.nOpen > 0 && <span className="ptag open ml-1">Open</span>}
                    </td>
                    <td>
                      <Dots s={s} />
                    </td>
                    <td className="n">{s.last ? shortDate(s.last) : '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
          <span className="dleg">
            {Math.min(n, L.length).toLocaleString('en-US')} of {L.length.toLocaleString('en-US')} studies
            {L.length !== all.length ? ` (${all.length.toLocaleString('en-US')} in all)` : ''}
            <span>
              <i className="dd done" />
              Final
            </span>
            <span>
              <i className="dd open" />
              Open for comment
            </span>
            <span>
              <i className="dd half" />
              Draft, comments closed
            </span>
            <span>
              <i className="dd" />
              Pending
            </span>
          </span>
          {L.length > n && (
            <button type="button" className="font-semibold text-link underline" onClick={() => setN(n + PAGE * 4)}>
              Show {Math.min(PAGE * 4, L.length - n)} more
            </button>
          )}
        </div>
        <p className="mt-2 text-[13px] text-muted-foreground">
          Studies, postings and comments come from the PDA index (pda.energydataweb.com, pulled Dec 17 2026). PDA has no study ID: postings
          were grouped into studies by title similarity, and <span aria-hidden="true">*</span>statuses and administrators are inferred from the
          postings. {data.files.listed.toLocaleString('en-US')} study files are stored in Snowflake.
        </p>
      </Card>
    </div>
  );
}
