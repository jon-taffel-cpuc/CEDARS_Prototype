'use client';

import type { Col, Filter, Version } from '@/lib/dx';
import { getJson } from '@/lib/use-meta';
import { keepPreviousData, useQuery } from '@tanstack/react-query';

export type CatalogGroup = { group: string; tables: { key: string; name: string }[] };
export type TableMeta = {
  key: string;
  group: string;
  name: string;
  desc: string;
  note: string | null;
  cols: Col[];
  show: string[];
  chart: string | null;
  versions: Version[];
  version: string | null;
};
export type RowsResult = { version: string | null; filters: Filter[]; rows: Record<string, string | null>[]; matching: number; total: number };
export type ChartResult = { by: string; value: string; bars: { label: string; v: number }[]; groups: number; total: number };
export type ValuesResult = { col: string; type: string; values: { v: string; n: number }[]; distinct: number; min?: string | null; max?: string | null };
export type AiFilterResult = { filters: Filter[]; explanation: string; by: 'model' | 'rules' };

export async function post<T>(url: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((b as { error?: string }).error ?? 'Request failed');
  return b as T;
}

export const useCatalog = () =>
  useQuery({ queryKey: ['dx', 'catalog'], queryFn: () => getJson<{ groups: CatalogGroup[] }>('/api/dx/catalog'), staleTime: Infinity });

export const useTableMeta = (t: string, v: string | null) =>
  useQuery({
    queryKey: ['dx', 'table', t, v],
    queryFn: () => getJson<TableMeta>(`/api/dx/table?t=${encodeURIComponent(t)}${v ? `&v=${encodeURIComponent(v)}` : ''}`),
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });

type Q = { table: string; version: string | null; filters: Filter[] };

export const useRows = (q: Q & { cols: string[]; sort: { c: string; dir: 'asc' | 'desc' } | null }, enabled: boolean) =>
  useQuery({
    queryKey: ['dx', 'rows', q],
    queryFn: ({ signal }) => post<RowsResult>('/api/dx/rows', q, signal),
    enabled,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });

export const useChart = (q: Q & { by: string | null; value: string }, enabled: boolean) =>
  useQuery({
    queryKey: ['dx', 'chart', q],
    queryFn: ({ signal }) => post<ChartResult>('/api/dx/chart', q, signal),
    enabled: enabled && !!q.by,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });

export const useValues = (q: Q & { col: string }, enabled: boolean) =>
  useQuery({
    queryKey: ['dx', 'values', q],
    queryFn: ({ signal }) => post<ValuesResult>('/api/dx/values', q, signal),
    enabled,
    staleTime: 30_000,
  });
