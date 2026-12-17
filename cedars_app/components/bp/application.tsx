'use client';

import { removeApplication, uploadApplication, type FiledValue, type PlanResp, type Preview } from '@/components/bp/api';
import { show } from '@/components/bp/editor';
import { paShort, ratio, usd } from '@/lib/cedars-meta';
import { formatRelative } from '@/lib/format';
import { useState } from 'react';

const METRICS: [string, string, (v: number) => string][] = [
  ['BUDGET', 'Budget request', usd],
  ['TSB', 'TSB', usd],
  ['TRC', 'TRC', ratio],
  ['PAC', 'PAC', ratio],
];

function YearTable({ byYear, years }: { byYear: Record<string, Record<string, number>>; years: string[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="bptbl">
        <thead>
          <tr>
            <th>Program year</th>
            {METRICS.map(([, l]) => (
              <th key={l} className="n">
                {l}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {years.map((y) => (
            <tr key={y} className={y !== 'total' && Number(y) >= 2028 ? '' : 'text-muted-foreground'}>
              <td>{y === 'total' ? <b>Cycle total as filed</b> : y}</td>
              {METRICS.map(([k, , f]) => (
                <td key={k} className="n">
                  {show(byYear[y]?.[k], f)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function filedByYear(filed: FiledValue[]) {
  const out: Record<string, Record<string, number>> = {};
  for (const v of filed.filter((x) => x.level === 'PA')) (out[v.year === null ? 'total' : String(v.year)] ??= {})[v.metric] = v.value;
  return out;
}
const yearKeys = (o: Record<string, unknown>) => Object.keys(o).sort((a, b) => (a === 'total' ? 1 : b === 'total' ? -1 : a.localeCompare(b)));

/**
 * Filed application: upload the PA's application appendix (.xlsx). The file is
 * read on the server, previewed, and saved only on confirm. Until then every
 * filed value on the page stays blank.
 */
export function ApplicationCard({ plan, onChanged }: { plan: PlanResp; onChanged: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [pv, setPv] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const latest = plan.uploads[0];
  const by = filedByYear(plan.filed);

  const pick = async (f?: File | null) => {
    if (!f) return;
    setErr('');
    setPv(null);
    setFile(f);
    setBusy(true);
    try {
      setPv(await uploadApplication(plan.pa, f, 'preview'));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (!file) return;
    setBusy(true);
    try {
      await uploadApplication(plan.pa, file, 'save');
      setPv(null);
      setFile(null);
      onChanged();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (id: string) => {
    if (!window.confirm('Withdraw this uploaded application? Its values stay on record but no longer show here.')) return;
    setBusy(true);
    try {
      await removeApplication(plan.pa, id);
      onChanged();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section id="filed-application" className="bpc mt-4 min-w-0 rounded-xl border bg-card p-4 sm:p-[18px]">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-xl font-bold">Filed application</h3>
          <p className="text-sm text-muted-foreground">
            Upload {paShort(plan.pa)}&rsquo;s application appendix (the CPUC budget filing appendix workbook, .xlsx) to compare the
            draft against what was filed.
          </p>
        </div>
      </div>

      {latest ? (
        <div className="mt-3">
          <p className="mb-2 text-sm">
            <b>{latest.file}</b> · {latest.paAsFiled} · reference years {latest.cycle} · uploaded {formatRelative(latest.uploadedAt)} by{' '}
            {latest.uploadedBy}
          </p>
          <YearTable byYear={by} years={yearKeys(by)} />
          {latest.note && <p className="mt-2 text-[13px] text-muted-foreground">{latest.note}</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className="bpbtn" disabled={busy} onClick={() => remove(latest.id)}>
              Withdraw this upload
            </button>
            {plan.uploads.length > 1 && <span className="self-center text-[13px] text-muted-foreground">{plan.uploads.length - 1} earlier upload(s) on record</span>}
          </div>
        </div>
      ) : (
        <p className="bpbanner mt-3 !mb-0">
          <b>No application filed for 2028–2035 yet.</b> Filed budget, TSB, TRC and PAC stay blank on this page until the
          application appendix is uploaded.
        </p>
      )}

      <div className="bpdrop mt-3">
        <label className="text-sm">
          {latest ? 'Upload a newer appendix: ' : 'Choose the application appendix: '}
          <input
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            aria-label="Choose application appendix (.xlsx)"
            className="max-w-full text-sm"
            disabled={busy}
            onChange={(e) => pick(e.target.files?.[0])}
          />
        </label>
        <p className="mt-1 text-xs text-muted-foreground">Reads README, 0 Validations, the 4.x program budget tabs and 7.1. Nothing is saved until you confirm.</p>
      </div>
      {busy && (
        <p className="mt-2 text-sm" role="status">
          Reading the workbook…
        </p>
      )}
      {err && <p className="mt-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm text-destructive">{err}</p>}
      {pv && (
        <div className="mt-3 rounded-lg border p-3" id="application-preview">
          <h4 className="font-bold">Preview · {pv.file}</h4>
          <p className="text-sm">
            {pv.paName} ({pv.pa ? paShort(pv.pa) : 'PA not recognized'}) · reference years {pv.cycle} · {pv.programs} programs · {pv.values}{' '}
            values
          </p>
          {pv.warnings.map((w) => (
            <p key={w} className="mt-1 text-[13px] text-[var(--warning)]">
              {w}
            </p>
          ))}
          <div className="mt-2">
            <YearTable byYear={pv.byYear} years={yearKeys(pv.byYear)} />
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className="bpbtn pri" disabled={busy || !pv.pa} onClick={save}>
              Save as {pv.pa ? paShort(pv.pa) : ''}&rsquo;s filed application
            </button>
            <button
              type="button"
              className="bpbtn"
              onClick={() => {
                setPv(null);
                setFile(null);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
