'use client';

/** One study: details, the deliverables timeline, and the ex post results it published. */

import { Card, Failed, Loading } from '@/components/home/controls';
import { useStudy } from '@/components/eval/api';
import type { EvalNav } from '@/components/eval/eval-view';
import { ProjectForm } from '@/components/eval/project-form';
import { StatusTag } from '@/components/eval/projects';
import { ResultTable } from '@/components/eval/results';
import { sendJson, useRefreshEval } from '@/components/eval/api';
import { usd } from '@/lib/cedars-meta';
import { adminLabel, KINDS, STATE_DOT } from '@/lib/eval';
import type { Deliverable } from '@/lib/eval-types';
import { shortDate } from '@/lib/programs-calendar';
import { ArrowLeft } from 'lucide-react';
import { useState } from 'react';

const Tags = ({ v }: { v: string[] }) =>
  v.length ? (
    <span className="flex flex-wrap gap-1">
      {v.map((x) => (
        <span key={x} className="ptag">
          {x}
        </span>
      ))}
    </span>
  ) : (
    <span className="text-muted-foreground">–</span>
  );

export function deliverableLine(d: Deliverable): string {
  const parts: string[] = [];
  if (d.state === 'Open for comment' && d.commentClose) parts.push(`Comments close ${shortDate(d.commentClose)}`);
  if (d.postedAt) parts.push(`Posted ${shortDate(d.postedAt)}`);
  else if (d.due) parts.push(`Due ${shortDate(d.due)}`);
  else parts.push('Not scheduled');
  if (d.nFiles) parts.push(`${d.nFiles} file${d.nFiles === 1 ? '' : 's'}`);
  if (d.nComments) parts.push(`${d.nComments} comment${d.nComments === 1 ? '' : 's'}`);
  return parts.join(' · ');
}

const STATE_TAG: Record<string, string> = { 'Open for comment': 'open', Final: 'ok', 'Comments closed': 'warn', Pending: '' };
export const StateTag = ({ s }: { s: string }) => <span className={`ptag ${STATE_TAG[s] ?? ''}`}>{s}</span>;

export function StudyPage({ id, nav }: { id: string; nav: EvalNav }) {
  const { data: s, error, isLoading } = useStudy(id);
  const [edit, setEdit] = useState(false);
  const [adding, setAdding] = useState(false);
  const back = (
    <button type="button" className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-3 text-sm font-semibold hover:bg-zone" onClick={() => nav.openStudy(null)}>
      <ArrowLeft size={15} /> All projects
    </button>
  );
  if (error) return <div className="grid gap-3">{back}<Failed error={error as Error} /></div>;
  if (isLoading || !s) return <div className="grid gap-3">{back}<Card><Loading rows={8} /></Card></div>;
  const months = s.first && s.last ? Math.max(1, Math.round((Date.parse(s.last) - Date.parse(s.first)) / 2.63e9)) : null;

  return (
    <div className="grid gap-4">
      <div>{back}</div>
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
              <span className="font-mono text-[13px]">{s.id}</span>
              <span className="ptag">{adminLabel(s.admin)}</span>
              <StatusTag s={s.status} inferred={s.statusInferred} />
              {s.nOpen > 0 && <span className="ptag open">Open for comment</span>}
              {s.source === 'APP' && <span className="ptag">Created here</span>}
            </div>
            <h2 className="text-[24px] font-bold leading-tight">{s.name}</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {[
                s.lead,
                s.firm,
                s.first && s.last
                  ? s.first === s.last
                    ? `Posted ${shortDate(s.first)}`
                    : `Posted ${shortDate(s.first)} to ${shortDate(s.last)}`
                  : s.start
                    ? `Starts ${shortDate(s.start)}`
                    : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
          <button type="button" className="min-h-10 rounded-lg border px-4 font-semibold hover:bg-zone" onClick={() => setEdit(true)}>
            Edit
          </button>
        </div>
      </Card>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Card>
          <h3 className="mb-3 text-lg font-bold">Details</h3>
          <dl className="dlg">
            <dt>Administrator</dt>
            <dd>
              {adminLabel(s.admin)}
              {s.admins.length > 1 && <span className="text-muted-foreground"> (also {s.admins.filter((a) => a !== s.admin).map(adminLabel).join(', ')})</span>}
            </dd>
            <dt>Firm</dt>
            <dd>{s.firm ?? '–'}</dd>
            {s.contract && (
              <>
                <dt>Contract / work order</dt>
                <dd>{s.contract}</dd>
              </>
            )}
            {s.budget !== null && (
              <>
                <dt>Budget</dt>
                <dd>{usd(s.budget)}</dd>
              </>
            )}
            {(s.source === 'APP' || s.end) && (s.start || s.end) && (
              <>
                <dt>Planned</dt>
                <dd>
                  {s.start ? shortDate(s.start) : '?'} to {s.end ? shortDate(s.end) : '?'}
                </dd>
              </>
            )}
            {months && (
              <>
                <dt>Posting span</dt>
                <dd>
                  {months} month{months === 1 ? '' : 's'} · {s.nDeliverables} posting{s.nDeliverables === 1 ? '' : 's'} · {s.nComments} comment
                  {s.nComments === 1 ? '' : 's'}
                </dd>
              </>
            )}
            <dt>Program years</dt>
            <dd>{s.pys.length ? s.pys.map((y) => `PY${y}`).join(', ') : '–'}</dd>
            <dt>Research type</dt>
            <dd>
              <Tags v={s.rtypes} />
            </dd>
            <dt>Sector</dt>
            <dd>
              <Tags v={s.sectors} />
            </dd>
            <dt>Technology</dt>
            <dd>
              <Tags v={s.tech} />
            </dd>
            {s.segments.length > 0 && (
              <>
                <dt>Segment</dt>
                <dd>
                  <Tags v={s.segments} />
                </dd>
              </>
            )}
            {s.measures.length > 0 && (
              <>
                <dt>Measures</dt>
                <dd>{s.measures.join(', ')}</dd>
              </>
            )}
            {s.cycles && (
              <>
                <dt>Portfolio cycle</dt>
                <dd>{s.cycles}</dd>
              </>
            )}
            {s.calmac && (
              <>
                <dt>CALMAC ID</dt>
                <dd>{s.calmac}</dd>
              </>
            )}
            {s.grouping && (
              <>
                <dt>Grouping</dt>
                <dd className="text-muted-foreground">{s.grouping}</dd>
              </>
            )}
          </dl>
          {s.details && <p className="mt-3 whitespace-pre-line text-[14.5px]">{s.details}</p>}
          {s.updatedBy && s.source === 'APP' && <p className="mt-3 text-xs text-muted-foreground">Last changed by {s.updatedBy}</p>}
        </Card>

        <Card>
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-lg font-bold">Deliverables</h3>
            <button type="button" className="min-h-9 rounded-lg border px-3 text-sm font-semibold hover:bg-zone" onClick={() => setAdding((a) => !a)}>
              Add deliverable
            </button>
          </div>
          {adding && <AddDeliverable study={s.id} onDone={() => setAdding(false)} />}
          {s.deliverables.length ? (
            <ol className="dlist">
              {s.deliverables.map((d) => (
                <li key={d.id}>
                  <i className={`dd ${STATE_DOT[d.state] ?? ''}`} aria-hidden="true" />
                  <button type="button" onClick={() => nav.openDeliverable(d.id)}>
                    <span className="min-w-0">
                      <strong>{d.kind}</strong>
                      {d.title && d.title !== d.kind && <span className="block truncate text-[13.5px]">{d.title}</span>}
                    </span>
                    <StateTag s={d.state} />
                    <small>{deliverableLine(d)}</small>
                  </button>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-sm text-muted-foreground">No deliverables yet.</p>
          )}
        </Card>
      </div>

      {s.results.length > 0 && (
        <Card>
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-lg font-bold">Ex post results</h3>
            <button type="button" className="text-sm font-semibold text-link underline" onClick={() => nav.goResults(String(s.results[0].programYear))}>
              See evaluated results
            </button>
          </div>
          <ResultTable rows={s.results} />
        </Card>
      )}

      {edit && <ProjectForm study={s} onClose={() => setEdit(false)} onSaved={() => setEdit(false)} />}
    </div>
  );
}

function AddDeliverable({ study, onDone }: { study: string; onDone: () => void }) {
  const refresh = useRefreshEval();
  const [kind, setKind] = useState<string>('Workplan');
  const [due, setDue] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="mb-3 flex flex-wrap items-end gap-2 rounded-lg bg-zone2 p-3">
      <label className="grid gap-1 text-sm text-muted-foreground">
        Kind
        <select value={kind} onChange={(e) => setKind(e.target.value)} className="min-h-10 rounded-lg border bg-background px-2 text-foreground">
          {KINDS.map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
      </label>
      <label className="grid gap-1 text-sm text-muted-foreground">
        Due date
        <input type="date" value={due} onChange={(e) => setDue(e.target.value)} className="min-h-10 rounded-lg border bg-background px-2 text-foreground" />
      </label>
      <button
        type="button"
        disabled={busy}
        className="min-h-10 rounded-lg bg-navy px-4 font-semibold text-white disabled:opacity-60 dark:bg-primary"
        onClick={async () => {
          setBusy(true);
          setErr(null);
          try {
            await sendJson('/api/eval/deliverable', 'POST', { study, kind, due: due || null });
            await refresh();
            onDone();
          } catch (e) {
            setErr((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        Add
      </button>
      {err && <span className="text-sm text-destructive">{err}</span>}
    </div>
  );
}
