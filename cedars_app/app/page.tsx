// Home: Portfolio Pulse on the loaded CEDARS claims and compiled budget filings.
// The data loads client-side from app/api/home/* so `/` answers at once (the
// serverless readiness check gives up after about 100 ms).

import { HomeView } from '@/components/home/home-view';
import { Suspense } from 'react';

export const dynamic = 'force-dynamic';

export default function Home() {
  return (
    <Suspense>
      <HomeView />
    </Suspense>
  );
}
