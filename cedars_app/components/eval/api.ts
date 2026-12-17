'use client';

import { getJson } from '@/lib/use-meta';
import type { DeliverableDetail, EvalSummary, ProgramEval, ResultsSummary, ResultsUpload, StudyDetail, StudyList } from '@/lib/eval-types';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';

const qs = (o: Record<string, string | number | undefined>) =>
  Object.entries(o)
    .filter(([, v]) => v !== undefined && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join('&');

export const useStudies = () => useQuery({ queryKey: ['eval', 'studies'], queryFn: () => getJson<StudyList>('/api/eval/studies'), staleTime: 30_000 });

export const useStudy = (id: string | null) =>
  useQuery({ queryKey: ['eval', 'study', id], queryFn: () => getJson<StudyDetail>(`/api/eval/study?${qs({ id: id ?? '' })}`), enabled: !!id });

export const useDeliverable = (id: string | null) =>
  useQuery({ queryKey: ['eval', 'deliverable', id], queryFn: () => getJson<DeliverableDetail>(`/api/eval/deliverable?${qs({ id: id ?? '' })}`), enabled: !!id });

export const useResults = (year: string, pa: string, by: string) =>
  useQuery({
    queryKey: ['eval', 'results', year, pa, by],
    queryFn: () => getJson<ResultsSummary>(`/api/eval/results?${qs({ year, pa, by })}`),
    placeholderData: keepPreviousData,
  });

export const useEvalSummary = () => useQuery({ queryKey: ['eval', 'summary'], queryFn: () => getJson<EvalSummary>('/api/eval/summary'), staleTime: 60_000 });

export const useProgramEval = (year: number, pa: string) =>
  useQuery({
    queryKey: ['eval', 'programs', year, pa],
    queryFn: () => getJson<{ programs: ProgramEval[] }>(`/api/eval/programs?${qs({ year, pa })}`),
    placeholderData: keepPreviousData,
  });

/** Send a write; throws the route's error message on failure. */
export async function send<T = unknown>(url: string, init: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((body as { error?: string }).error ?? 'Request failed');
  return body as T;
}

export const sendJson = <T = unknown>(url: string, method: string, body: unknown) =>
  send<T>(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export const postFile = (deliverable: string, kind: 'draft' | 'final' | 'attachment', file: File) =>
  send<{ fileId: string }>(`/api/eval/file?${qs({ deliverable, kind })}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name) },
    body: file,
  });

export async function uploadResults(file: File, mode: 'preview' | 'save', replace: boolean, note: string): Promise<ResultsUpload> {
  const r = await fetch(`/api/eval/results/upload?${qs({ mode, replace: replace ? 1 : 0, note })}`, {
    method: 'POST',
    headers: { 'content-type': 'text/csv', 'x-file-name': encodeURIComponent(file.name) },
    body: await file.text(),
  });
  const body = (await r.json().catch(() => ({}))) as ResultsUpload;
  if (!r.ok && !body.issues) throw new Error(body.error ?? 'Upload failed');
  return body;
}

export const fileHref = (id: string) => `/api/eval/file?${qs({ id })}`;

/** After a write, refetch every evaluation query (lists, study, results, Home). */
export function useRefreshEval() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ['eval'] });
}
