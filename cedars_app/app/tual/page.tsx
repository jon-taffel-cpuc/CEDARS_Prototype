import { PageShell } from '@/components/page-shell';
import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'TUAL' };

export default function TualPage() {
  return (
    <PageShell
      title="TUAL"
      intro="Set next year's budgets against what was authorized and what is being spent. Add programs with a _TUAL suffix."
      sections={[
        {
          title: 'Authorization and proposal',
          detail:
            'Authorized budget for the next program year, proposed budget, the difference, projected unspent this year at the current run rate, and forecast TRC.',
          data: 'CEDARS_PROTO_BUDGET_FILING (TUAL and MCAL vintages, budget cap)',
        },
        {
          title: 'Budget against authorization',
          detail: 'Proposed vs authorized budget per program, with quick adjustments.',
        },
        {
          title: 'Spending this program year',
          detail: 'Spent to date from loaded claims, projected rest of year, and budget, per program.',
          data: 'CEDARS_PROTO_CUBE, CEDARS_PROTO_BUDGET_PY',
        },
        {
          title: 'Programs table',
          detail: 'Authorized, current-year budget, projected, unspent, proposed, change and TRC for every program.',
        },
        {
          title: 'TUAL vs mid-cycle update',
          detail: 'The PY2026–27 budgets as filed in the TUAL beside the MCAL update, by PA and segment.',
          data: 'CEDARS_PROTO_BUDGET_CHECK',
        },
      ]}
    />
  );
}
