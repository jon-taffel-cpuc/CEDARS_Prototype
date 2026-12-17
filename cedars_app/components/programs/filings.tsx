'use client';

/**
 * File claims for a program year: the quarter's filings by program, the claim
 * batches behind them (load a waiting batch, roll one back, discard an upload),
 * and the upload itself (check a CSV, save it as a waiting batch).
 */

import { Card, Empty, Failed, Loading, Seg } from '@/components/home/controls';
import { send, uploadCsv, useFilings, useRefreshAll } from '@/components/programs/api';
import { progLabel } from '@/components/programs/overview';
import type { ViewProps } from '@/components/programs/programs-view';
import { paShort, ratio, usd } from '@/lib/cedars-meta';
import { dueDate, shortDate } from '@/lib/programs-calendar';
import type { BatchRow, FilingCell, ProgramRow, UploadPreview } from '@/lib/programs-types';
import { useMemo, useRef, useState } from 'react';

const QS = ['Q1', 'Q2', 'Q3', 'Q4'];

export function FilingsTab({ v, set, programs, program, cal, today }: ViewProps) {
  const { data, isPending, error } = useFilings(v.year, program ? program.pa : v.pa);
  const Q = v.quarter;
  const held = new Set(cal.held);
  const late = (q: string) => dueDate(v.year, q) < today;
  const [all, setAll] = useState(false);

  const rows = useMemo(() => {
    const ps = program ? [program] : programs;
    const cells = data?.cells ?? {};
    const r = ps
      .map((p) => ({ p, c: cells[`${p.pa}|${p.id}`] ?? {} }))
      .filter(({ p, c }) => program || Object.keys(c).length || p.claims);
    return r.sort((a, b) => (b.c[Q]?.claims ?? 0) - (a.c[Q]?.claims ?? 0) || b.p.spend - a.p.spend);
  }, [data, programs, program, Q]);
  const filedIn = (q: string) => rows.filter((r) => r.c[q]?.claims).length;
  const quarterTot = rows.reduce(
    (a, r) => {
      const c = r.c[Q];
      if (c) for (const k of Object.keys(a) as (keyof FilingCell)[]) a[k] += c[k];
      return a;
    },
    { claims: 0, incentives: 0, tsb: 0, benefits: 0, trcCost: 0 } as FilingCell,
  );
  const shown = all ? rows : rows.slice(0, 25);
  const qHeld = held.has(`${v.year}${Q}`);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <Seg label="Quarter" value={Q} options={QS.map((q) => [q, q] as [string, string])} onChange={(q) => set({ quarter: q })} />
        <div>
          <b>
            {Q} {v.year} claims
          </b>{' '}
          <span className="text-[13px] text-muted-foreground">
            due {shortDate(dueDate(v.year, Q))} · {filedIn(Q)} of {rows.length} programs filed
            {qHeld ? ' · a batch for this quarter is waiting to load' : ''}
          </span>
        </div>
      </div>
      <Card>
        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-[22px] font-bold">{Q} filings by program</h2>
          <span className="text-[13px] text-muted-foreground">● filed · ◐ waiting to load · ● red past due · ○ not due</span>
        </div>
        {error ? (
          <Failed error={error} />
        ) : isPending ? (
          <Loading rows={8} />
        ) : !rows.length ? (
          <Empty>No programs have claims in PY{v.year} yet.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="ptab qtab">
              <thead>
                <tr>
                  <th>Program</th>
                  {QS.map((q) => (
                    <th key={q} className={`n ${q === Q ? 'qcol' : ''}`}>
                      {q}
                    </th>
                  ))}
                  <th className="n">Claims</th>
                  <th className="n">Incentives</th>
                  <th className="n">TSB</th>
                  <th className="n">TRC</th>
                </tr>
              </thead>
              <tbody>
                {shown.map(({ p, c }) => {
                  const x = c[Q];
                  const trc = x && x.trcCost ? x.benefits / x.trcCost : null;
                  return (
                    <tr key={`${p.pa}|${p.id}`} data-click="" tabIndex={0} onClick={() => set({ prg: p.id, pa: v.pa === 'All' ? 'All' : p.pa })}>
                      <td className="pname">
                        <div className="font-semibold">{progLabel(p, v.pa)}</div>
                        <div className="font-mono text-[12px] text-muted-foreground">{p.id}</div>
                      </td>
                      {QS.map((q) => (
                        <td key={q} className={`n ${q === Q ? 'qcol' : ''}`}>
                          {c[q]?.claims ? (
                            <span className="qd ok" title={`${c[q].claims.toLocaleString('en-US')} claims`}>●</span>
                          ) : held.has(`${v.year}${q}`) ? (
                            <span className="qd held" title="A batch for this quarter is waiting to load">◐</span>
                          ) : late(q) ? (
                            <span className="qd bad" title="Past due, nothing filed">●</span>
                          ) : (
                            <span className="qd" title="Not due">○</span>
                          )}
                        </td>
                      ))}
                      <td className="n">{x ? x.claims.toLocaleString('en-US') : <span className="text-muted-foreground">–</span>}</td>
                      <td className="n">{x ? usd(x.incentives) : '–'}</td>
                      <td className="n">{x ? usd(x.tsb) : '–'}</td>
                      <td className={`n ${trc !== null && trc < 1 ? 'hot' : ''}`}>{x ? ratio(trc) : '–'}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <td>Programs filed</td>
                  {QS.map((q) => (
                    <td key={q} className={`n ${q === Q ? 'qcol' : ''}`}>
                      {filedIn(q)}
                    </td>
                  ))}
                  <td className="n">{quarterTot.claims.toLocaleString('en-US')}</td>
                  <td className="n">{usd(quarterTot.incentives)}</td>
                  <td className="n">{usd(quarterTot.tsb)}</td>
                  <td className="n">{ratio(quarterTot.trcCost ? quarterTot.benefits / quarterTot.trcCost : null)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        {rows.length > shown.length && (
          <button type="button" className="mt-2 text-sm font-semibold text-link underline" onClick={() => setAll(true)}>
            Show all {rows.length.toLocaleString('en-US')} programs
          </button>
        )}
      </Card>
      <Card className="mt-4">
        <Batches batches={data?.batches ?? []} loading={isPending} pa={program ? program.pa : v.pa} />
      </Card>
      <Card className="mt-4">
        <Upload year={v.year} quarter={Q} program={program} />
      </Card>
    </div>
  );
}

/* ---------------------------------------------------------------- batches */

const STATUS = { LOADED: ['ok', 'Loaded'], HELD: ['warn', 'Waiting to load'] } as Record<string, [string, string]>;

function Batches({ batches, loading, pa }: { batches: BatchRow[]; loading: boolean; pa: string }) {
  const refresh = useRefreshAll();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const act = async (b: BatchRow, action: 'load' | 'rollback' | 'discard') => {
    const ask = {
      load: `Load ${b.label} (${b.rows.toLocaleString('en-US')} claims)? Every page updates after a rebuild of about 20 seconds.`,
      rollback: `Roll back ${b.label}? Its ${b.rows.toLocaleString('en-US')} claims go back to waiting, and every total drops them.`,
      discard: `Discard ${b.label}? The uploaded rows are deleted. This cannot be undone.`,
    }[action];
    if (!window.confirm(ask)) return;
    setBusy(`${b.id}|${action}`);
    setMsg(null);
    try {
      await send(`/api/programs/batch?id=${encodeURIComponent(b.id)}&action=${action}`, { method: 'POST' });
      setMsg({ ok: true, text: `${b.label}: ${action === 'load' ? 'loaded' : action === 'rollback' ? 'rolled back' : 'discarded'}.` });
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[22px] font-bold">Claim batches</h2>
        <span className="text-[13px] text-muted-foreground">Each filing arrives as a batch. Loading one runs the CEDARS checks and rebuilds every figure.</span>
      </div>
      {loading ? (
        <Loading rows={3} />
      ) : !batches.length ? (
        <Empty>No batches for this program year.</Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className="ptab">
            <thead>
              <tr>
                <th>Batch</th>
                <th>Status</th>
                <th>Quarters</th>
                <th className="n">Claims</th>
                {pa !== 'All' && <th className="n">{paShort(pa)}</th>}
                <th className="n">TSB</th>
                <th>File</th>
                <th>Since</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {batches.map((b) => {
                const [cls, word] = STATUS[b.status] ?? ['', b.status];
                return (
                  <tr key={b.id}>
                    <td className="min-w-[200px] font-semibold">
                      {b.label}
                      {b.note && <div className="text-[12px] font-normal text-muted-foreground">{b.note}</div>}
                    </td>
                    <td>
                      <span className={`ptag ${cls}`}>{word}</span>
                    </td>
                    <td>{b.quarters.join(', ')}</td>
                    <td className="n">{b.rows.toLocaleString('en-US')}</td>
                    {pa !== 'All' && <td className="n">{b.inView.toLocaleString('en-US')}</td>}
                    <td className="n">{usd(b.tsb)}</td>
                    <td className="max-w-[220px] truncate font-mono text-[12px]" title={b.sourceFile ?? ''}>
                      {b.sourceFile ?? '–'}
                    </td>
                    <td className="whitespace-nowrap text-[13px] text-muted-foreground">{b.at?.slice(0, 10) ?? '–'}</td>
                    <td className="whitespace-nowrap">
                      {b.status === 'HELD' && (
                        <button
                          type="button"
                          disabled={!!busy}
                          onClick={() => act(b, 'load')}
                          className="min-h-9 rounded-lg bg-primary px-3 text-sm font-semibold text-primary-foreground disabled:opacity-50"
                        >
                          {busy === `${b.id}|load` ? 'Loading…' : 'Load batch'}
                        </button>
                      )}
                      {b.status === 'LOADED' && (
                        <button type="button" disabled={!!busy} onClick={() => act(b, 'rollback')} className="min-h-9 rounded-lg border px-3 text-sm font-semibold disabled:opacity-50">
                          {busy === `${b.id}|rollback` ? 'Rolling back…' : 'Roll back'}
                        </button>
                      )}
                      {b.status === 'HELD' && b.uploaded && (
                        <button type="button" disabled={!!busy} onClick={() => act(b, 'discard')} className="ml-1.5 min-h-9 rounded-lg border px-3 text-sm font-semibold text-[var(--hot)] disabled:opacity-50">
                          {busy === `${b.id}|discard` ? 'Discarding…' : 'Discard'}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {msg && (
        <p role="status" className={`mt-2 text-sm ${msg.ok ? 'text-success' : 'text-destructive'}`}>
          {msg.text}
        </p>
      )}
    </>
  );
}

/* ----------------------------------------------------------------- upload */

function Upload({ year, quarter, program }: { year: number; quarter: string; program: ProgramRow | null }) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState<'preview' | 'save' | null>(null);
  const [res, setRes] = useState<UploadPreview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const refresh = useRefreshAll();
  const check = async (f: File) => {
    setFile(f);
    setRes(null);
    setErr(null);
    setBusy('preview');
    try {
      setRes(await uploadCsv(f, 'preview', year));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const save = async () => {
    if (!file) return;
    setBusy('save');
    setErr(null);
    try {
      const r = await uploadCsv(file, 'save', year);
      setRes(r);
      if (r.batch) await refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const errors = res?.issues.filter((i) => i.level === 'error') ?? [];
  const warnings = res?.issues.filter((i) => i.level === 'warning') ?? [];
  const sample = program ? `/api/programs/sample?pa=${encodeURIComponent(program.pa)}&prg=${encodeURIComponent(program.id)}` : null;
  return (
    <>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[22px] font-bold">
          Upload {quarter} {year} claims
        </h2>
        <span className="text-[13px] text-muted-foreground">
          {sample ? (
            <a className="font-semibold text-link underline" href={sample}>
              Download a test file for {program!.name}
            </a>
          ) : (
            'Pick a program to download a test file.'
          )}
        </span>
      </div>
      <p className="mb-3 text-sm text-muted-foreground">
        CSV in the CEDARS claims-records layout (one row per claim, column names as in the claims download, any case). Required: CLAIM_ID, PA, PROGRAM_ID,
        CLAIM_YEAR_QUARTER, NUMBER_OF_UNITS. Checked files are saved as a batch waiting to load; nothing changes until you load it.
      </p>
      <div
        className={`pdrop ${over ? 'over' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          const f = e.dataTransfer.files[0];
          if (f) check(f);
        }}
      >
        <p className="text-sm">
          Drop a CSV here or{' '}
          <button type="button" className="font-semibold text-link underline" onClick={() => input.current?.click()}>
            choose a file
          </button>
        </p>
        {file && <p className="mt-1 font-mono text-[13px]">{file.name}</p>}
        <input
          ref={input}
          type="file"
          accept=".csv,text/csv"
          className="sr-only"
          aria-label="Claims CSV"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) check(f);
            e.target.value = '';
          }}
        />
      </div>
      {busy === 'preview' && <Loading rows={3} />}
      {err && <p className="mt-2 text-sm text-destructive">{err}</p>}
      {res && (
        <div className="mt-3 grid gap-3">
          <p className="text-sm">
            <b>{res.rows.toLocaleString('en-US')} claims</b> · {res.columns.length} CEDARS columns · quarters {res.quarters.join(', ') || '–'} · PAs{' '}
            {res.pas.map(paShort).join(', ') || '–'}
          </p>
          <ul className="grid gap-1.5 text-sm">
            {!errors.length && <li className="text-success">✓ No errors. The file can be saved.</li>}
            {[...errors, ...warnings].map((i) => (
              <li key={`${i.level}${i.check}${i.message}`} className={i.level === 'error' ? 'text-destructive' : 'text-warning'}>
                <b>{i.level === 'error' ? 'Error' : 'Warning'} · {i.check}:</b> {i.message}
                {i.count > 1 || i.rows.length ? ` (${i.count.toLocaleString('en-US')} row${i.count > 1 ? 's' : ''}${i.rows.length ? `, e.g. line ${i.rows.slice(0, 5).join(', ')}` : ''})` : ''}
              </li>
            ))}
          </ul>
          {res.byProgram.length > 0 && (
            <div className="overflow-x-auto">
              <table className="ptab">
                <thead>
                  <tr>
                    <th>PA</th>
                    <th>Program</th>
                    <th className="n">Claims</th>
                    <th className="n">TSB</th>
                    <th className="n">Incentives</th>
                  </tr>
                </thead>
                <tbody>
                  {res.byProgram.slice(0, 10).map((p) => (
                    <tr key={`${p.pa}|${p.programId}`}>
                      <td>{paShort(p.pa)}</td>
                      <td className="font-mono text-[13px]">{p.programId}</td>
                      <td className="n">{p.claims.toLocaleString('en-US')}</td>
                      <td className="n">{usd(p.tsb)}</td>
                      <td className="n">{usd(p.incentives)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {res.batch ? (
            <p role="status" className="text-sm text-success">
              Saved as batch <b className="font-mono">{res.batch}</b>, waiting to load. Load it from Claim batches above.
            </p>
          ) : (
            <div>
              <button
                type="button"
                disabled={!res.ok || !!busy}
                onClick={save}
                className="min-h-10 rounded-lg bg-primary px-4 font-semibold text-primary-foreground disabled:opacity-50"
              >
                {busy === 'save' ? 'Saving…' : res.ok ? `Save ${res.rows.toLocaleString('en-US')} claims as a batch` : 'Fix the errors to save'}
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}
