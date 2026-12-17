'use client';

/** Client types and requests for the Business plans page (app/api/bp/*). */

import type { PlanDoc, Summary } from '@/lib/bp-calc';
import { getJson } from '@/lib/use-meta';
import { useQuery } from '@tanstack/react-query';

export type Status = 'Draft' | 'Filed' | 'Approved';

export type OverviewRow = {
  pa: string;
  short: string;
  name: string;
  type: string;
  status: Status | 'Not started';
  filedAt: string | null;
  savedBy: string | null;
  savedAt: string | null;
  programs: number | null;
  measures: number | null;
  budget: number | null;
  budgetP1: number | null;
  tsb: number | null;
  trc: number | null;
  branches: number;
  seedPrograms: number;
  filed: { file: string; cycle: string; uploadedAt: string; budget: number | null; budgetP1: number | null; tsb: number | null; years: number[] } | null;
  authorized: number | null;
  priorApp: number | null;
};

export type Version = {
  key: string;
  name: string;
  status: Status;
  filedAt: string | null;
  decidedAt: string | null;
  savedBy: string;
  savedAt: string;
  doc: PlanDoc;
  summary: Summary;
};

export type HistoryItem = {
  action: string;
  key: string;
  name: string;
  status: Status;
  note: string | null;
  savedBy: string;
  savedAt: string;
  budget: number | null;
  tsb: number | null;
  trc: number | null;
};

export type Upload = { id: string; paAsFiled: string; cycle: string; file: string; rows: number; note: string | null; uploadedBy: string; uploadedAt: string };
export type FiledValue = { level: 'PA' | 'SEGMENT' | 'PROGRAM'; segment: string | null; programId: string | null; programName: string | null; year: number | null; metric: string; value: number };

export type PlanResp = {
  pa: string;
  cycle: string;
  status: Status;
  versions: Version[];
  history: HistoryItem[];
  seed: PlanDoc | null;
  seedSource: string | null;
  uploads: Upload[];
  filed: FiledValue[];
  reference: { authorized: Record<string, number>; priorApp: Record<string, number>; priorFile: string | null };
  selected?: string;
};

export type Preview = {
  file: string;
  paName: string;
  pa: string | null;
  cycle: string;
  years: number[];
  byYear: Record<string, Record<string, number>>;
  segments: Record<string, Record<string, number>>;
  programs: number;
  values: number;
  warnings: string[];
  saved?: boolean;
};

export function useOverview(enabled: boolean) {
  return useQuery({ queryKey: ['bp', 'overview'], queryFn: () => getJson<{ cycle: string; rows: OverviewRow[] }>('/api/bp/overview'), enabled });
}

export function usePlan(pa: string | null) {
  return useQuery({ queryKey: ['bp', 'plan', pa], queryFn: () => getJson<PlanResp>(`/api/bp/plan?pa=${pa}`), enabled: !!pa, staleTime: 30_000 });
}

async function send<T>(url: string, init: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((body as { error?: string }).error ?? 'Request failed');
  return body as T;
}

export const planAction = (body: { pa: string; action: string; key: string; doc?: PlanDoc; name?: string; note?: string }) =>
  send<PlanResp>('/api/bp/plan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export const uploadApplication = (pa: string, file: File, mode: 'preview' | 'save') =>
  send<Preview>(`/api/bp/application?pa=${pa}&mode=${mode}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name) },
    body: file,
  });

export const removeApplication = (pa: string, id: string) =>
  send<{ removed: string }>(`/api/bp/application?pa=${pa}&upload=${id}`, { method: 'DELETE' });

/** Save text as a file download. */
export function download(name: string, text: string, type = 'text/csv') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
