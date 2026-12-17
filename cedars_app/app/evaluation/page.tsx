import { EvalView } from '@/components/eval/eval-view';
import type { Metadata } from 'next';
import { Suspense } from 'react';

// Evaluation: ex post results and the PDA studies. Data loads client-side from app/api/eval/*.
export const metadata: Metadata = { title: 'Evaluation' };
export const dynamic = 'force-dynamic';

export default function EvaluationPage() {
  return (
    <Suspense>
      <EvalView />
    </Suspense>
  );
}
