import { DataExplorer } from '@/components/data/explorer';
import { Loading } from '@/components/home/controls';
import type { Metadata } from 'next';
import { Suspense } from 'react';

export const metadata: Metadata = { title: 'Data Explorer' };

export default function DataPage() {
  return (
    <Suspense fallback={<Loading rows={10} />}>
      <DataExplorer />
    </Suspense>
  );
}
