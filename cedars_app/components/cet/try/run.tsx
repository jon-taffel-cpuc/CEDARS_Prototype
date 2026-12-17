'use client';

/**
 * Run step: sends the reviewed claims to ReCET as a job (POST /api/cet/run),
 * follows ReCET's own progress stages, then shows the results. Recent sandbox
 * runs can be reopened.
 */

import { send, useRecentRuns, useRun, type ProgramDetail } from '@/components/cet/api';
import { RunResults } from '@/components/cet/try/results';
import { LIB_NUM, LIB_TXT, OPT_NUM, type CostLine, type ProgramCtx, type ReviewRow } from '@/lib/cet';
import { paShort } from '@/lib/cedars-meta';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

/** ReCET's stages in run order (recet/progress.py LABELS), then the EE Ops procedure's load. */
const STAGES: [string, string][] = [
  ['preparing', 'Reading the inputs'],
  ['preflight', 'Checking the inputs (ReCET preflight)'],
  ['loading', 'Loading the measures'],
  ['pricing', 'Pricing: savings × load shape × hourly avoided costs, discounted'],
  ['writing', 'Writing the results'],
  ['finishing', 'Finishing'],
  ['ingest', 'Loading results into EEOPS_BCA_* and running the self-checks'],
];
const FIELDS = ['ClaimID', 'PrgID', 'ClaimYearQuarter', 'MeasureID', 'Sector', 'E3ClimateZone', 'NumUnits', 'NormUnit', 'BldgType', 'Template', ...LIB_NUM.map(([f]) => f), ...LIB_TXT.map(([f]) => f), ...OPT_NUM];

export function RunStep({ ctx, rev, costs, programName, segment, detail }: {
  ctx: ProgramCtx | null;
  rev: { rows: ReviewRow[]; notes: unknown[] } | null;
  costs: CostLine[];
  programName: string;
  segment: string;
  detail: ProgramDetail | null;
}) {
  const [acc, setAcc] = useState<'2026' | '2024'>('2026');
  const [prior, setPrior] = useState(true);
  const [jobId, setJobId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const qc = useQueryClient();
  const run = useRun(jobId);
  const recent = useRecentRuns();
  const rows = rev?.rows ?? [];
  const attention = rows.filter((r) => r.attention).length;
  const ready = !!ctx && rows.length > 0 && attention === 0;

  async function start() {
    if (!ctx || !rev) return;
    setBusy(true);
    setErr(null);
    try {
      const body = {
        mode: ctx.mode,
        programId: ctx.prgId,
        programName,
        pa: ctx.pa,
        segment: segment || 'Unassigned',
        territory: ctx.territory,
        acc,
        includePrior: ctx.mode === 'existing' && prior,
        costs,
        rows: rev.rows.map((r) => Object.fromEntries(FIELDS.map((f) => [f, r.v[f] ?? null]))),
        review: { notes: (rev.notes as { text: string; rows: number[] }[]).map((n) => ({ text: n.text, rows: n.rows.length })) },
      };
      const out = await send<{ jobId: string }>('/api/cet/run', 'POST', body);
      setJobId(out.jobId);
      qc.invalidateQueries({ queryKey: ['cet', 'runs'] });
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'The run could not start');
    } finally {
      setBusy(false);
    }
  }

  const job = run.data?.job;
  const done = job?.status === 'SUCCEEDED';
  const failed = job && ['FAILED', 'FAILED_CHECK', 'REFUSED', 'CANCELLED'].includes(job.status);
  const stageIdx = job ? (done ? STAGES.length : Math.max(0, STAGES.findIndex(([k]) => k === (job.status === 'INGESTING' ? 'ingest' : job.stage)))) : -1;

  return (
    <div className="mt-2 grid gap-4">
      {!ready && !jobId && (
        <p className="cet-note">{rows.length ? 'Resolve or leave out the rows that need attention, then run.' : 'Available once claims are loaded and reviewed.'}</p>
      )}
      {ready && ctx && (
        <div className="grid gap-3">
          <div className="cet-ctl">
            <label className="bpfld w-56">
              <span>Avoided costs</span>
              <select value={acc} onChange={(e) => setAcc(e.target.value as '2026' | '2024')}>
                <option value="2026">2026 ACC (hourly, 2026–2055)</option>
                <option value="2024">2024 ACC (hourly)</option>
              </select>
            </label>
            {ctx.mode === 'existing' && (
              <label className="flex items-center gap-2 pb-2 text-sm">
                <input type="checkbox" checked={prior} onChange={(e) => setPrior(e.target.checked)} />
                Price them with the program’s filed claims{detail ? ` (PY${detail.year}, ${detail.claims.toLocaleString()} claims)` : ''}
              </label>
            )}
          </div>
          <p className="text-[15px]">
            <b>{rows.length}</b> claim{rows.length > 1 ? 's' : ''} under <b>{programName}</b>, priced on {paShort(ctx.territory)}’s {acc} ACC.{' '}
            {ctx.mode === 'existing' && prior
              ? 'The program’s filed claims run with them, so its costs on record are shared over old and new claims as ReCET shares them.'
              : 'Program costs are shared over these claims as ReCET shares them.'}{' '}
            A ReCET job takes about a minute; a 90,000-claim job took 35 seconds of pricing.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className="bpbtn pri" disabled={busy || (!!job && !done && !failed)} onClick={start}>
              {busy ? 'Starting ReCET…' : jobId ? 'Run again' : 'Run cost-effectiveness'}
            </button>
            {err && <span className="text-sm text-destructive" role="alert">{err}</span>}
          </div>
        </div>
      )}

      {jobId && (
        <div className="cet-zone grid gap-3" aria-live="polite">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="font-bold">ReCET job <span className="font-mono text-sm">{jobId}</span></h3>
            <span className={`cet-tag ${done ? 'ok' : failed ? 'bad' : 'run'}`}>{job?.status ?? 'Starting'}</span>
          </div>
          <div className="cet-prog" aria-hidden="true"><i style={{ width: `${Math.round((job?.fraction ?? 0) * 100)}%` }} /></div>
          <ol className="cet-stages">
            {STAGES.map(([k, l], i) => (
              <li key={k} className={i < stageIdx ? 'done' : i === stageIdx && !failed ? 'now' : ''}>
                <span className="st" aria-hidden="true" />
                <span>{l}</span>
                <span className="cet-note">{i === stageIdx && !failed && job?.label ? job.label : ''}</span>
              </li>
            ))}
          </ol>
          <p className="cet-note">
            {job?.seconds !== null && job?.seconds !== undefined ? `${job.seconds}s so far` : 'Queued'}
            {job?.measures ? ` · ${job.measures.toLocaleString()} measure rows` : ''} · engine ReCET {job?.engine ?? ''} · {job?.acc ?? acc} ACC
          </p>
          {failed && <p className="text-sm text-destructive" role="alert">{job?.error ?? 'The run failed.'}</p>}
          {run.isError && <p className="text-sm text-destructive">{(run.error as Error).message}</p>}
        </div>
      )}

      {jobId && done && run.data && <RunResults info={run.data} />}

      {(recent.data?.runs.length ?? 0) > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer font-semibold text-link">Recent sandbox runs</summary>
          <ul className="mt-2 grid gap-1">
            {recent.data!.runs.map((r) => (
              <li key={r.id} className="flex min-w-0 flex-wrap items-center gap-2">
                <button type="button" className="font-mono text-link underline" onClick={() => setJobId(r.id)}>{r.id}</button>
                <span className="min-w-0 truncate">{r.program}</span>
                <span className="cet-note">{r.claims} claims{r.prior ? ` + ${r.prior.toLocaleString()} filed` : ''} · {r.acc} ACC · {r.by} · {r.at.slice(0, 16).replace('T', ' ')}</span>
                <span className={`cet-tag ${r.status === 'SUCCEEDED' ? 'ok' : r.status.startsWith('FAIL') ? 'bad' : 'run'}`}>{r.status}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
