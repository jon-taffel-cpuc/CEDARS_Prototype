'use client';

/**
 * Data model section of the API page: the proposed _V1 views by group. A card
 * opens its live columns from the Data Explorer entry it mirrors.
 */

import { useTableMeta } from '@/components/data/api';
import { Badge } from '@/components/ui/badge';
import { API_GROUPS, VIEWS, type ApiGroup, type ApiView } from '@/lib/api-docs';
import { dataHref, type ColType } from '@/lib/dx';
import Link from 'next/link';
import { useState } from 'react';

const TYPE: Record<ColType, string> = { n: 'number', t: 'text', d: 'date', b: 'yes/no' };

function Columns({ view }: { view: ApiView }) {
  const q = useTableMeta(view.catalogKey as string, null);
  if (q.isPending) return <p className="mt-3 text-sm text-muted-foreground">Loading columns…</p>;
  if (q.isError) return <p className="mt-3 text-sm text-destructive">Could not load columns: {q.error.message}</p>;
  const cols = q.data.cols;
  return (
    <div className="mt-3">
      <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-semibold">{cols.length} columns today</span>
        <Link href={dataHref(view.catalogKey as string)} className="text-sm font-semibold text-link">
          Open {q.data.name} in Data Explorer
        </Link>
      </div>
      <ul className="grid max-h-64 grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-x-4 gap-y-0.5 overflow-y-auto rounded-lg bg-zone p-2.5">
        {cols.map((c) => (
          <li key={c.name} className="flex min-w-0 items-baseline justify-between gap-2 font-mono text-[12px]">
            <span className="truncate" title={c.name}>
              {c.name}
            </span>
            <span className="flex-none text-[11px] text-muted-foreground">{TYPE[c.type]}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Mono({ children }: { children: React.ReactNode }) {
  return <code className="rounded bg-zone px-1.5 py-0.5 font-mono text-[12px]">{children}</code>;
}

function ViewCard({ view }: { view: ApiView }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="cet-card">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="font-mono text-[15px] font-bold text-heading">{view.name}</h4>
        <div className="flex gap-1.5">
          {view.placeholder && <Badge variant="warning">Placeholder</Badge>}
          {view.scope && <Badge variant="secondary">Row scoped</Badge>}
        </div>
      </div>
      <p className="mt-1 text-[14.5px]">{view.desc}</p>
      <dl className="mt-3 grid grid-cols-[88px_1fr] gap-x-3 gap-y-1.5 text-[13.5px]">
        <dt className="text-muted-foreground">One row per</dt>
        <dd>{view.grain}</dd>
        <dt className="text-muted-foreground">Key</dt>
        <dd className="flex flex-wrap gap-1">
          {view.keys.map((k) => (
            <Mono key={k}>{k}</Mono>
          ))}
        </dd>
        {view.joins.length > 0 && (
          <>
            <dt className="text-muted-foreground">Joins</dt>
            <dd>
              <ul className="space-y-0.5">
                {view.joins.map((j) => (
                  <li key={j} className="font-mono text-[12px]">
                    {j}
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
        {view.scope && (
          <>
            <dt className="text-muted-foreground">Rows</dt>
            <dd>{view.scope}</dd>
          </>
        )}
        <dt className="text-muted-foreground">Built on</dt>
        <dd className="flex flex-wrap gap-1">
          {view.sources.map((s) => (
            <Mono key={s}>{s}</Mono>
          ))}
        </dd>
      </dl>
      {view.note && <p className="mt-2 text-[13px] text-muted-foreground">{view.note}</p>}
      {view.catalogKey ? (
        <>
          <button type="button" className="bpbtn ib mt-3 text-[13px]" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? 'Hide columns' : 'Show columns'}
          </button>
          {open && <Columns view={view} />}
        </>
      ) : (
        <p className="mt-3 text-[13px] text-muted-foreground">Columns as in the source table.</p>
      )}
    </li>
  );
}

/** program → claim → CET result / evaluated claim, and the reference tables beside them. */
function JoinMap() {
  const box = 'rounded-lg border bg-card px-3 py-2 text-center font-mono text-[12.5px] font-semibold';
  const arrow = <span aria-hidden="true" className="self-center text-muted-foreground">→</span>;
  return (
    <figure className="cet-zone">
      <figcaption className="mb-3 text-sm font-semibold">How the main views join</figcaption>
      <div className="flex flex-wrap items-center gap-2">
        <div className={box}>PROGRAMS_V1</div>
        {arrow}
        <div className={box}>CLAIMS_V1</div>
        {arrow}
        <div className="flex flex-col gap-2">
          <div className={box}>CET_RESULTS_CLAIM_V1</div>
          <div className={box}>EVAL_CLAIMS_V1</div>
        </div>
      </div>
      <p className="mt-3 text-[13px] text-muted-foreground">
        Programs and claims join on <Mono>PROGRAM_ID</Mono> and <Mono>PROGRAM_YEAR</Mono>. A CET run is <Mono>CET_JOBS_V1</Mono>; its results
        carry <Mono>JOB_ID</Mono> and <Mono>CLAIM_ID</Mono>. <Mono>FIELD_DICTIONARY_V1</Mono> and <Mono>VALUE_LISTS_V1</Mono> describe the
        columns of every view.
      </p>
    </figure>
  );
}

export function DataModel() {
  const [group, setGroup] = useState<ApiGroup | 'All'>('All');
  const shown = VIEWS.filter((v) => group === 'All' || v.group === group);
  return (
    <div className="space-y-4">
      <JoinMap />
      <div role="group" aria-label="View group" className="flex flex-wrap gap-1.5">
        {(['All', ...API_GROUPS] as const).map((g) => (
          <button
            key={g}
            type="button"
            aria-pressed={group === g}
            onClick={() => setGroup(g)}
            className={`rounded-full border px-3 py-1 text-[13.5px] font-semibold transition-colors ${
              group === g ? 'border-navy bg-navy text-white dark:border-primary dark:bg-primary' : 'text-heading hover:bg-zone'
            }`}
          >
            {g}
            <span className="ml-1.5 tabular-nums opacity-70">{g === 'All' ? VIEWS.length : VIEWS.filter((v) => v.group === g).length}</span>
          </button>
        ))}
      </div>
      <ul className="grid gap-3 xl:grid-cols-2">
        {shown.map((v) => (
          <ViewCard key={v.name} view={v} />
        ))}
      </ul>
    </div>
  );
}
