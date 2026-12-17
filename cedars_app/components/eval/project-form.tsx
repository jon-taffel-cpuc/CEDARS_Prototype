'use client';

/** New evaluation project, or edit a study (PDA or made here). */

import { sendJson, useRefreshEval } from '@/components/eval/api';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { SECTORS, SEGMENTS } from '@/lib/cedars-meta';
import { ADMIN_LABEL, PLAN_KINDS, PROJECT_ADMINS, STUDY_STATUSES } from '@/lib/eval';
import type { StudyDetail } from '@/lib/eval-types';
import { useState } from 'react';

export type ProjectPrefill = { name?: string; pys?: number[]; sectors?: string[]; details?: string; admin?: string };

const YEARS = [2024, 2025, 2026, 2027, 2028];

function Checks<T extends string | number>({ all, cur, onChange, fmt }: { all: T[]; cur: T[]; onChange: (v: T[]) => void; fmt?: (v: T) => string }) {
  return (
    <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
      {all.map((v) => (
        <label key={String(v)} className="flex min-h-8 items-center gap-1.5 text-sm">
          <input type="checkbox" checked={cur.includes(v)} onChange={(e) => onChange(e.target.checked ? [...cur, v] : cur.filter((x) => x !== v))} />
          {fmt ? fmt(v) : String(v)}
        </label>
      ))}
    </div>
  );
}

export function ProjectForm({
  study,
  pre,
  onClose,
  onSaved,
}: {
  study: StudyDetail | null;
  pre?: ProjectPrefill;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const refresh = useRefreshEval();
  const isNew = !study;
  const [f, setF] = useState({
    name: study?.name ?? pre?.name ?? '',
    admin: study?.admin && study.admin in ADMIN_LABEL ? study.admin : (pre?.admin ?? 'CPUC'),
    lead: study?.lead ?? '',
    firm: study?.firm ?? '',
    contract: study?.contract ?? '',
    budget: study?.budget !== null && study?.budget !== undefined ? String(study.budget) : '',
    start: study?.start ?? '',
    end: study?.end ?? '',
    status: study ? (study.statusInferred ? 'Inferred' : study.status) : 'Planning',
    segments: study?.segments ?? ['Resource Acquisition'],
    sectors: study?.sectors ?? pre?.sectors ?? [],
    pys: study?.pys ?? pre?.pys ?? [],
    measures: (study?.measures ?? []).join(', '),
    details: study?.details ?? pre?.details ?? '',
    kinds: ['Workplan', 'Draft report', 'Final report'],
  });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inp = 'min-h-10 w-full rounded-lg border bg-background px-2 text-[15px] text-foreground';
  const lab = 'grid gap-1 text-sm text-muted-foreground';
  // PDA sector tags (Low Income, Cross Cutting, ...) stay selectable on edit.
  const sectorOptions = [...new Set([...SECTORS, ...(study?.sectors ?? [])])];
  const admins = [...new Set([...PROJECT_ADMINS, ...(study?.admin && study.admin in ADMIN_LABEL ? [study.admin] : [])])];

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const body = { ...f, measures: f.measures.split(/[,\s]+/).filter(Boolean), budget: f.budget === '' ? null : f.budget };
      const r = isNew
        ? await sendJson<{ id: string }>('/api/eval/studies', 'POST', body)
        : await sendJson<{ id: string }>(`/api/eval/study?id=${encodeURIComponent(study.id)}`, 'PATCH', body);
      await refresh();
      onSaved(r.id);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-[min(760px,96vw)] overflow-y-auto">
        <DialogTitle>{isNew ? 'New evaluation project' : `Edit ${study.id}`}</DialogTitle>
        <DialogDescription>
          {isNew
            ? 'Projects made here get an EE-YYYY-NNN ID and start in Planning with the deliverables you pick.'
            : study.source === 'PDA'
              ? 'Changes are saved here, not on PDA. A PDA reload keeps them.'
              : 'Changes are logged with your name.'}
        </DialogDescription>
        <div className="grid gap-2.5 sm:grid-cols-2">
          <label className={`${lab} sm:col-span-2`}>
            Name
            <input className={inp} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </label>
          <label className={lab}>
            Administrator
            <select className={inp} value={f.admin} onChange={(e) => setF({ ...f, admin: e.target.value })}>
              {admins.map((a) => (
                <option key={a} value={a}>
                  {ADMIN_LABEL[a]}
                </option>
              ))}
            </select>
          </label>
          <label className={lab}>
            Status
            <select className={inp} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
              {!isNew && <option value="Inferred">Inferred from postings{study.statusInferred ? ` (${study.status})` : ''}</option>}
              {STUDY_STATUSES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          <label className={lab}>
            Lead
            <input className={inp} value={f.lead} onChange={(e) => setF({ ...f, lead: e.target.value })} />
          </label>
          <label className={lab}>
            Firm
            <input className={inp} value={f.firm} onChange={(e) => setF({ ...f, firm: e.target.value })} />
          </label>
          <label className={lab}>
            Contract / work order
            <input className={inp} value={f.contract} onChange={(e) => setF({ ...f, contract: e.target.value })} />
          </label>
          <label className={lab}>
            Budget ($)
            <input className={inp} inputMode="decimal" value={f.budget} onChange={(e) => setF({ ...f, budget: e.target.value.replace(/[^\d.]/g, '') })} />
          </label>
          <label className={lab}>
            Start
            <input type="date" className={inp} value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} />
          </label>
          <label className={lab}>
            End
            <input type="date" className={inp} value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} />
          </label>
        </div>
        <div>
          <b className="text-sm">Segment</b>
          <Checks all={[...SEGMENTS]} cur={f.segments} onChange={(segments) => setF({ ...f, segments })} />
        </div>
        <div>
          <b className="text-sm">Sector</b>
          <Checks all={sectorOptions} cur={f.sectors} onChange={(sectors) => setF({ ...f, sectors })} />
        </div>
        <div>
          <b className="text-sm">Program years</b>
          <Checks all={[...new Set([...YEARS, ...f.pys])].sort()} cur={f.pys} onChange={(pys) => setF({ ...f, pys })} fmt={(y) => `PY${y}`} />
        </div>
        <label className={lab}>
          Measure IDs (optional, comma separated)
          <input className={inp} value={f.measures} onChange={(e) => setF({ ...f, measures: e.target.value })} />
        </label>
        {isNew && (
          <div>
            <b className="text-sm">Planned deliverables</b>
            <Checks all={PLAN_KINDS} cur={f.kinds} onChange={(kinds) => setF({ ...f, kinds })} />
          </div>
        )}
        <label className={lab}>
          Description
          <textarea rows={4} className="w-full rounded-lg border bg-background p-2 text-[15px] text-foreground" value={f.details} onChange={(e) => setF({ ...f, details: e.target.value })} />
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" disabled={busy} onClick={save} className="min-h-11 rounded-lg bg-navy px-5 font-semibold text-white disabled:opacity-60 dark:bg-primary">
            {isNew ? 'Create project' : 'Save'}
          </button>
          <button type="button" onClick={onClose} className="min-h-11 rounded-lg border px-4">
            Cancel
          </button>
          {err && <span className="text-sm text-destructive">{err}</span>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
