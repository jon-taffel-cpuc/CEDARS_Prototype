'use client';

/**
 * One claim: amend (quarter, units, climate zone, building type, incentives),
 * withdraw or restore, with a reason; every field as filed; the history.
 * Each save rebuilds the claims cube, so every figure on the page updates.
 */

import { send, sendJson, useClaim, useRefreshAll } from '@/components/programs/api';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { usd } from '@/lib/cedars-meta';
import type { ClaimDetail, ClaimEvent } from '@/lib/programs-types';
import { useEffect, useState } from 'react';

const FIELDS: [string, string, 'quarter' | 'num' | 'text'][] = [
  ['CLAIM_YEAR_QUARTER', 'Quarter', 'quarter'],
  ['NUMBER_OF_UNITS', 'Number of units', 'num'],
  ['CLIMATE_ZONE', 'Climate zone', 'text'],
  ['BUILDING_TYPE', 'Building type', 'text'],
  ['END_USER_REBATE', 'End-user rebate ($)', 'num'],
  ['INCENTIVE_TO_OTHERS', 'Incentive to others ($)', 'num'],
];
const SHOWN = ['PROGRAM_NAME', 'MEASURE_DESCRIPTION', 'MEASURE_ID', 'DELIVERY_TYPE', 'TOTAL_SYSTEM_BENEFIT', 'TRC', 'PAC', 'FIRST_YEAR_NET_KWH', 'FIRST_YEAR_NET_THERM', 'BATCH_ID'];
const ACTION: Record<string, string> = { AMEND: 'Amended', WITHDRAW: 'Withdrawn', RESTORE: 'Restored', UPLOAD: 'Uploaded' };

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const fmtCell = (k: string, v: unknown) => {
  if (v === null || v === undefined || v === '') return '–';
  const n = Number(v);
  if (/(BENEFIT|COST|REBATE|INCENTIVE|EXPENDITURE)/.test(k) && Number.isFinite(n)) return usd(n);
  if (typeof v === 'string' && /^-?\d+\.\d{4,}$/.test(v)) return n.toLocaleString('en-US', { maximumFractionDigits: 3 });
  return String(v);
};

function History({ events }: { events: ClaimEvent[] }) {
  if (!events.length) return <p className="text-sm text-muted-foreground">No changes since it was filed.</p>;
  const groups = new Map<string, ClaimEvent[]>();
  for (const e of events) groups.set(`${e.at}|${e.action}`, [...(groups.get(`${e.at}|${e.action}`) ?? []), e]);
  return (
    <ol className="ptl-hist">
      {[...groups.values()].map((g) => (
        <li key={`${g[0].at}${g[0].action}`}>
          <b>{ACTION[g[0].action] ?? g[0].action}</b> · {g[0].at.replace('T', ' ').slice(0, 16)} · {g[0].actor ?? 'unknown'}
          {g[0].reason && <div className="text-muted-foreground">{g[0].reason}</div>}
          {g.some((e) => e.field) && (
            <ul className="mt-1 grid gap-0.5">
              {g.filter((e) => e.field).map((e) => (
                <li key={e.field!}>
                  <code className="text-[12px]">{e.field}</code> <s>{fmtCell(e.field!, e.from)}</s> → <b>{fmtCell(e.field!, e.to)}</b>
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ol>
  );
}

function Body({ d, onDone }: { d: ClaimDetail; onDone: () => void }) {
  const f = d.fields;
  const year = str(f.YEAR) || str(f.CLAIM_YEAR_QUARTER).slice(0, 4);
  const [vals, setVals] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const refresh = useRefreshAll();
  useEffect(() => setVals(Object.fromEntries(FIELDS.map(([k]) => [k, str(f[k])]))), [d]); // eslint-disable-line react-hooks/exhaustive-deps
  const changed = FIELDS.filter(([k]) => (vals[k] ?? '') !== str(f[k]));
  const editable = d.status === 'LOADED';
  const url = `/api/programs/claim?id=${encodeURIComponent(d.id)}`;
  const run = async (what: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(what);
    setMsg(null);
    try {
      await fn();
      setMsg({ ok: true, text: done });
      await refresh();
      if (what !== 'amend') onDone();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="grid gap-5 md:grid-cols-2">
      <div className="min-w-0">
        <h3 className="mb-2 text-base font-bold">{editable ? 'Amend' : 'Record'}</h3>
        <div className="grid grid-cols-2 gap-2">
          {FIELDS.map(([k, label, kind]) => (
            <label key={k} htmlFor={`ce-${k}`} className="grid gap-1 text-[13px] text-muted-foreground">
              {label}
              {kind === 'quarter' ? (
                <select
                  id={`ce-${k}`}
                  disabled={!editable || !!busy}
                  value={vals[k] ?? ''}
                  onChange={(e) => setVals({ ...vals, [k]: e.target.value })}
                  className="min-h-10 rounded-lg border bg-background px-2 text-[15px] text-foreground"
                >
                  {['Q1', 'Q2', 'Q3', 'Q4'].map((q) => (
                    <option key={q} value={`${year}${q}`}>
                      {year}
                      {q}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id={`ce-${k}`}
                  type={kind === 'num' ? 'number' : 'text'}
                  step="any"
                  min={k === 'NUMBER_OF_UNITS' ? 0 : undefined}
                  disabled={!editable || !!busy}
                  value={vals[k] ?? ''}
                  onChange={(e) => setVals({ ...vals, [k]: e.target.value })}
                  className="min-h-10 rounded-lg border bg-background px-2 text-[15px] text-foreground disabled:opacity-70"
                />
              )}
            </label>
          ))}
        </div>
        {editable && (
          <>
            <label htmlFor="ceWhy" className="mt-3 grid gap-1 text-[13px] text-muted-foreground">
              Reason
              <input
                id="ceWhy"
                type="text"
                value={reason}
                maxLength={500}
                placeholder="e.g. Count corrected after inspection"
                onChange={(e) => setReason(e.target.value)}
                className="min-h-10 rounded-lg border bg-background px-2 text-[15px] text-foreground"
              />
            </label>
            <p className="mt-2 text-[12.5px] text-muted-foreground">
              Changing units scales this claim&apos;s savings, benefits, incentives and measure costs in proportion (approximate, pending a CET run). An incentive you enter is used as is. Each save rebuilds the claims, about 20 seconds.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={!changed.length || !!busy}
                className="min-h-10 rounded-lg bg-primary px-4 font-semibold text-primary-foreground disabled:opacity-50"
                onClick={() =>
                  run('amend', () => sendJson(url, 'PATCH', { changes: Object.fromEntries(changed.map(([k]) => [k, vals[k]])), reason }), `Saved ${changed.length} change(s). Figures are rebuilt.`)
                }
              >
                {busy === 'amend' ? 'Saving and rebuilding…' : changed.length ? `Save ${changed.length} change(s)` : 'Save amendment'}
              </button>
              <button
                type="button"
                disabled={!!busy}
                className="min-h-10 rounded-lg border px-4 font-semibold text-[var(--hot)] disabled:opacity-50"
                onClick={() => {
                  if (window.confirm(`Withdraw claim ${d.id}? It leaves every total until restored.`))
                    run('withdraw', () => send(url, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason }) }), 'Claim withdrawn.');
                }}
              >
                {busy === 'withdraw' ? 'Withdrawing…' : 'Withdraw claim'}
              </button>
            </div>
          </>
        )}
        {d.status === 'WITHDRAWN' && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="ptag bad">Withdrawn</span>
            <button
              type="button"
              disabled={!!busy}
              className="min-h-10 rounded-lg bg-primary px-4 font-semibold text-primary-foreground disabled:opacity-50"
              onClick={() => run('restore', () => sendJson(url, 'POST', { action: 'restore', reason }), 'Claim restored.')}
            >
              {busy === 'restore' ? 'Restoring…' : 'Restore claim'}
            </button>
          </div>
        )}
        {d.status === 'HELD' && <p className="mt-3 text-sm"><span className="ptag warn">Waiting to load</span> Load its batch on File claims to amend it.</p>}
        {msg && (
          <p role="status" className={`mt-2 text-sm ${msg.ok ? 'text-success' : 'text-destructive'}`}>
            {msg.text}
          </p>
        )}
        <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px]">
          {SHOWN.map((k) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="min-w-0 break-words">{fmtCell(k, f[k])}</dd>
            </div>
          ))}
        </dl>
        <details className="mt-3">
          <summary className="cursor-pointer text-sm font-semibold">All {Object.keys(f).length} fields</summary>
          <div className="mt-2 max-h-[300px] overflow-auto rounded-lg border">
            <table className="ptab">
              <tbody>
                {Object.entries(f).map(([k, val]) => (
                  <tr key={k}>
                    <td className="font-mono text-[12px] text-muted-foreground">{k}</td>
                    <td className="text-[13px]">{fmtCell(k, val)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </div>
      <div className="min-w-0">
        <h3 className="mb-2 text-base font-bold">History</h3>
        <History events={d.events} />
      </div>
    </div>
  );
}

export function ClaimDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { data, isPending, error } = useClaim(id);
  return (
    <Dialog open={!!id} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-[min(960px,96vw)] overflow-y-auto">
        <DialogTitle>Claim {id}</DialogTitle>
        <DialogDescription>
          {data ? `${str(data.fields.PA)} · ${str(data.fields.PROGRAM_ID)} · ${str(data.fields.MEASURE_DESCRIPTION) || 'no measure description'}` : 'Loading the claim record'}
        </DialogDescription>
        {error ? (
          <p className="text-sm text-destructive">{error.message}</p>
        ) : isPending || !data ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : (
          <Body d={data} onDone={onClose} />
        )}
      </DialogContent>
    </Dialog>
  );
}
