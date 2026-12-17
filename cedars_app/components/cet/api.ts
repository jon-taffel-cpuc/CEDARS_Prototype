'use client';

/** Client fetchers and query hooks for the CET sandbox and Under the hood routes. */

import type { CostField, CostLine, Lookup } from '@/lib/cet';
import { getJson } from '@/lib/use-meta';
import { keepPreviousData, useQuery } from '@tanstack/react-query';

export const qs = (o: Record<string, string | number | undefined | null>) =>
  Object.entries(o)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join('&');

export async function send<T>(url: string, method: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error ?? 'Request failed');
  return j as T;
}

export type Program = { id: string; name: string; pa: string; segment: string | null; sector: string | null; year: number; claims: number; incentives: number; lastQuarter: string };
export type ProgramDetail = Program & {
  territory: string;
  onRecord: Record<CostField, number>;
  filed: { tsb: number; trcCost: number; pacCost: number };
  measures: { id: string; desc: string; claims: number; zones: string[]; sector: string | null; unit: string | null; units: number }[];
};
export type Measure = {
  id: string; desc: string; unit: string | null; sector: string | null; shape: string | null; gasProfile: string | null; targetSector: string | null;
  kwh: number | null; therm: number | null; cost: number | null; rebate: number | null; ntg: number | null; eul: number | null; claims: number;
  fuelSub: boolean; territories: string[]; zones: string[];
};

export const usePrograms = (pa: string) =>
  useQuery({
    queryKey: ['cet', 'programs', pa],
    queryFn: () => getJson<{ programs: Program[]; zones: Record<string, string[]> }>(`/api/cet/programs?${qs({ pa })}`),
    staleTime: 300_000,
  });
export const useProgram = (id: string | null) =>
  useQuery({ queryKey: ['cet', 'program', id], queryFn: () => getJson<ProgramDetail>(`/api/cet/program?${qs({ id })}`), enabled: !!id, staleTime: 300_000 });
export const useShares = (pa: string, segment: string, on: boolean) =>
  useQuery({
    queryKey: ['cet', 'shares', pa, segment],
    queryFn: () => getJson<{ shares: Record<CostField, number>; basis: string; programYears: number }>(`/api/cet/shares?${qs({ pa, segment })}`),
    enabled: on,
    staleTime: 300_000,
  });
export const useMeasures = (q: string, limit = 40) =>
  useQuery({
    queryKey: ['cet', 'measures', q, limit],
    queryFn: () => getJson<{ measures: Measure[] }>(`/api/cet/measures?${qs({ q, limit })}`),
    placeholderData: keepPreviousData,
    staleTime: 300_000,
  });
export const lookupIds = (ids: string[]) => send<Lookup>('/api/cet/lookup', 'POST', { ids });

export type JobState = {
  jobId: string; status: string; stage: string | null; label: string | null; fraction: number; seconds: number | null; secondsLeft: number | null;
  error: string | null; measures: number; checks: number; failedChecks: number; inputErrors: number; engine: string | null; acc: string | null; createdAt: string | null;
};
export type RunInfo = {
  run: { id: string; mode: string; programId: string; programName: string; pa: string; segment: string | null; acc: string; newClaims: number; priorClaims: number; priorScope: string | null; costs: CostLine[]; createdBy: string | null; createdAt: string | null };
  job: JobState | null;
  checks?: { name: string; passed: boolean; expected: number | null; actual: number | null; detail: string | null }[];
  findings?: { source: string; severity: string | null; rule: string | null; rows: number; message: string | null }[];
  receipt?: { engine: string | null; zip: string | null; pinsMatch: boolean; seconds: number | null; packages: Record<string, string> | null; settings: Record<string, unknown> | null } | null;
};
const TERMINAL = ['SUCCEEDED', 'FAILED', 'FAILED_CHECK', 'REFUSED', 'CANCELLED'];
export const useRun = (id: string | null) =>
  useQuery({
    queryKey: ['cet', 'run', id],
    queryFn: () => getJson<RunInfo>(`/api/cet/run?${qs({ id })}`),
    enabled: !!id,
    refetchInterval: (q) => (q.state.data?.job && TERMINAL.includes(q.state.data.job.status) ? false : 3000),
  });
export const useRecentRuns = () =>
  useQuery({
    queryKey: ['cet', 'runs'],
    queryFn: () => getJson<{ runs: { id: string; mode: string; program: string; pa: string; claims: number; prior: number; acc: string; by: string; at: string; status: string }[] }>('/api/cet/run'),
  });

export type AggT = {
  n: number; tsb: number; trcBen: number; trcCost: number; pacBen: number; pacCost: number; rimBen: number; rimCost: number; elecBen: number; gasBen: number;
  otherBen: number; lcKwh: number; lcThm: number; fyKwh: number; fyThm: number; co2: number; trc: number | null; pac: number | null; rim: number | null;
};
export type Pack = AggT & { components: Record<string, number>; groups: Record<string, number>; costs: Record<string, number> };
export type Results = {
  id: string; dim: string; scope: 'mine' | 'all'; dims: string[]; mine: Pack | null; all: Pack | null; priorClaims: number;
  groups: (Pack & { label: string })[]; values: { value: string; n: number }[]; byMeasure: (AggT & { id: string; desc: string })[];
  years: { year: number; mwh: number; therms: number }[];
};
export const useResults = (id: string | null, dim: string, scope: 'mine' | 'all', ex: string[]) =>
  useQuery({
    queryKey: ['cet', 'results', id, dim, scope, ex],
    queryFn: () => getJson<Results>(`/api/cet/results?${qs({ id, dim, scope, ex: JSON.stringify(ex) })}`),
    enabled: !!id,
    placeholderData: keepPreviousData,
  });
export type Hourly = { split: string; splits: Record<string, string>; year: number | null; categories: string[]; kwh: number[]; usd: number[] };
export const useHourly = (id: string | null, split: string, cat: string | null) =>
  useQuery({
    queryKey: ['cet', 'hourly', id, split, cat],
    queryFn: () => getJson<Hourly>(`/api/cet/hourly?${qs({ id, split, cat })}`),
    enabled: !!id,
    placeholderData: keepPreviousData,
  });
