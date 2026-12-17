'use client';

import { getJson } from '@/lib/use-meta';
import type { CheckRow, ClaimDetail, ClaimList, Filings, ProgramList, TrendPoint, UploadPreview } from '@/lib/programs-types';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';

const qs = (o: Record<string, string | number | undefined>) =>
  Object.entries(o)
    .filter(([, v]) => v !== undefined && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join('&');

export function usePrograms(year: number, pa: string) {
  return useQuery({
    queryKey: ['programs', 'list', year, pa],
    queryFn: () => getJson<ProgramList>(`/api/programs/list?${qs({ year, pa })}`),
    placeholderData: keepPreviousData,
  });
}

export function useTrend(pa: string, prg?: string) {
  return useQuery({
    queryKey: ['programs', 'trend', pa, prg ?? ''],
    queryFn: () => getJson<{ points: TrendPoint[] }>(`/api/programs/trend?${qs({ pa, prg })}`),
    placeholderData: keepPreviousData,
  });
}

export function useFilings(year: number, pa: string) {
  return useQuery({
    queryKey: ['programs', 'filings', year, pa],
    queryFn: () => getJson<Filings>(`/api/programs/filings?${qs({ year, pa })}`),
    placeholderData: keepPreviousData,
  });
}

export function useChecks(year: number, pa: string) {
  return useQuery({
    queryKey: ['programs', 'checks', year, pa],
    queryFn: () => getJson<{ year: number; checks: CheckRow[] }>(`/api/programs/checks?${qs({ year, pa })}`),
  });
}

export function useClaims(p: { pa: string; prg: string; year: number; quarter: string; q: string; limit: number }) {
  return useQuery({
    queryKey: ['programs', 'claims', p],
    queryFn: () => getJson<ClaimList>(`/api/programs/claims?${qs(p)}`),
    placeholderData: keepPreviousData,
  });
}

export function useClaim(id: string | null) {
  return useQuery({
    queryKey: ['programs', 'claim', id],
    queryFn: () => getJson<ClaimDetail>(`/api/programs/claim?${qs({ id: id ?? '' })}`),
    enabled: !!id,
  });
}

/** Send a write; throws the route's error message on failure. */
export async function send<T = unknown>(url: string, init: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((body as { error?: string }).error ?? 'Request failed');
  return body as T;
}

export const sendJson = <T = unknown>(url: string, method: string, body: unknown) =>
  send<T>(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export async function uploadCsv(file: File, mode: 'preview' | 'save', year: number): Promise<UploadPreview> {
  const r = await fetch(`/api/programs/upload?${qs({ mode, year })}`, {
    method: 'POST',
    headers: { 'content-type': 'text/csv', 'x-file-name': encodeURIComponent(file.name) },
    body: await file.text(),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok && !(body as UploadPreview).issues) throw new Error((body as { error?: string }).error ?? 'Upload failed');
  return body as UploadPreview;
}

/** After any claim or batch change every figure can move: refetch it all. */
export function useRefreshAll() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries();
}

