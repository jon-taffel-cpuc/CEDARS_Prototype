'use client';

import { useQuery } from '@tanstack/react-query';

export type Batch = {
  id: string;
  label: string;
  status: 'LOADED' | 'HELD' | string;
  quarters: string[];
  rows: number;
  pas: number;
  tsb: number;
  loadedAt: string | null;
  heldAt: string | null;
  sourceFile: string | null;
};

export type Meta = {
  batches: Batch[];
  build: { builtAt: string | null; claims: number; thru: string | null; programs: number; pas: number };
  checks: Record<string, number>;
  budget: { filesUsed: number; files: number; values: number };
  years: { year: number; quarters: string[] }[];
};

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  const body = await r.json();
  if (!r.ok) throw new Error(body.error ?? 'Request failed');
  return body as T;
}

/** Data vintage, shared by the shell chip, filters and Home (one request, cached). */
export function useMeta() {
  return useQuery({ queryKey: ['meta'], queryFn: () => getJson<Meta>('/api/meta'), staleTime: 60_000 });
}

export { getJson };
