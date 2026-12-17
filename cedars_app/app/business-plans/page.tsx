// Business plans: build each PA's 2028-2035 application program by program.
// Data loads client-side from app/api/bp/* so the page answers at once.

import { BpView } from '@/components/bp/bp-view';
import type { Metadata } from 'next';
import { Suspense } from 'react';

export const metadata: Metadata = { title: 'Business plans' };
export const dynamic = 'force-dynamic';

export default function BusinessPlansPage() {
  return (
    <Suspense>
      <BpView />
    </Suspense>
  );
}
