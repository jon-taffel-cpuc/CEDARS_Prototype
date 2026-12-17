// Programs and Claims: each program year's programs, claims, annual report and
// evaluation results. Data loads client-side from app/api/programs/*.

import { ProgramsView } from '@/components/programs/programs-view';
import type { Metadata } from 'next';
import { Suspense } from 'react';

export const metadata: Metadata = { title: 'Programs and Claims' };
export const dynamic = 'force-dynamic';

export default function ProgramsPage() {
  return (
    <Suspense>
      <ProgramsView />
    </Suspense>
  );
}
