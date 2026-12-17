'use client';

import { formatRelative } from '@/lib/format';
import { useMeta } from '@/lib/use-meta';
import Link from 'next/link';

/** "Claims through 2026Q1 · 3 batches loaded · 1 held" in the topbar. */
export function VintageChip() {
  const { data, isPending, error } = useMeta();
  if (isPending) return <span className="opacity-80">Loading data vintage…</span>;
  if (error || !data) return <span className="opacity-80">Data vintage unavailable</span>;
  const loaded = data.batches.filter((b) => b.status === 'LOADED').length;
  const held = data.batches.filter((b) => b.status === 'HELD').length;
  return (
    <Link
      href="/data"
      className="text-white underline-offset-2 hover:underline"
      title={data.build.builtAt ? `Built ${formatRelative(data.build.builtAt)}` : undefined}
    >
      Claims through <b>{data.build.thru ?? '—'}</b> · {loaded} batch{loaded === 1 ? '' : 'es'} loaded
      {held ? ` · ${held} waiting` : ''}
    </Link>
  );
}
