'use client';

/**
 * Evaluation (prototype #eval): Evaluated results and Projects tabs. Projects
 * lists every study from the CPUC Public Document Area (PDA) plus projects made
 * here; a study opens its details, deliverables and comments.
 * State lives in the URL: ?tab=res|proj&study=<id>&d=<deliverable id>
 */

import { DeliverableDialog } from '@/components/eval/deliverable-dialog';
import { ProjectForm, type ProjectPrefill } from '@/components/eval/project-form';
import { NO_FILTERS, ProjectsList, type ProjectFilters } from '@/components/eval/projects';
import { ResultsTab } from '@/components/eval/results';
import { StudyPage } from '@/components/eval/study';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useState } from 'react';

export type EvalNav = {
  openStudy: (id: string | null) => void;
  openDeliverable: (id: string | null, study?: string) => void;
  newProject: (pre?: ProjectPrefill) => void;
  goResults: (year?: string) => void;
};

export function EvalView() {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const tab = params.get('tab') === 'res' ? 'res' : 'proj';
  const study = params.get('study');
  const d = params.get('d');
  const [form, setForm] = useState<{ pre?: ProjectPrefill } | null>(null);
  // Kept here so the list keeps its filters when a study is opened and closed.
  const [filters, setFilters] = useState<ProjectFilters>(NO_FILTERS);

  const setQ = useCallback(
    (p: Record<string, string | null>) => {
      const q = new URLSearchParams(params.toString());
      for (const [k, v] of Object.entries(p)) (v === null ? q.delete(k) : q.set(k, v));
      router.replace(`${path}?${q.toString()}`, { scroll: false });
    },
    [params, path, router],
  );
  const nav: EvalNav = {
    openStudy: (id) => {
      setQ({ tab: 'proj', study: id, d: null });
      window.scrollTo(0, 0);
    },
    openDeliverable: (id, s) => setQ(s ? { tab: 'proj', study: s, d: id } : { d: id }),
    newProject: (pre) => setForm({ pre }),
    goResults: (year) => {
      setQ({ tab: 'res', study: null, d: null, ...(year ? { y: year } : {}) });
      window.scrollTo(0, 0);
    },
  };

  return (
    <div className="animate-rise">
      <h1 className="page-title text-[clamp(30px,4vw,42px)] font-bold">Evaluation</h1>
      <p className="mt-2 max-w-[78ch] text-[16px] text-muted-foreground">
        EM&amp;V studies from the CPUC Public Document Area, with their deliverables, files and stakeholder comments, and the
        ex post results that adjust filed claims.
      </p>
      <nav className="cet-tabs mt-3" aria-label="Evaluation views">
        {(
          [
            ['res', 'Evaluated results'],
            ['proj', 'Projects'],
          ] as const
        ).map(([k, l]) => (
          <a
            key={k}
            href={`?tab=${k}`}
            aria-current={tab === k ? 'page' : undefined}
            onClick={(e) => {
              e.preventDefault();
              setQ({ tab: k, study: null, d: null });
            }}
          >
            {l}
          </a>
        ))}
      </nav>
      <div className="mt-5">
        {tab === 'res' ? (
          <ResultsTab nav={nav} year={params.get('y') ?? '2025'} onYear={(y) => setQ({ y })} />
        ) : study ? (
          <StudyPage id={study} nav={nav} />
        ) : (
          <ProjectsList nav={nav} f={filters} setF={setFilters} />
        )}
      </div>
      <DeliverableDialog id={d} onClose={() => setQ({ d: null })} nav={nav} />
      {form && (
        <ProjectForm
          study={null}
          pre={form.pre}
          onClose={() => setForm(null)}
          onSaved={(id) => {
            setForm(null);
            nav.openStudy(id);
          }}
        />
      )}
    </div>
  );
}
