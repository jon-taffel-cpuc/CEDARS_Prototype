import { BatchList } from '@/components/data/batch-list';
import { PageShell } from '@/components/page-shell';
import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Data Explorer' };

export default function DataPage() {
  return (
    <PageShell
      title="Data Explorer"
      intro="The claims and program filings behind every page: browse them, check them against the filed summaries, and load the next batch."
      sections={[
        {
          title: 'Load the next batch',
          detail:
            'Load a waiting batch (2026Q2 is held back from the real 2026 upload) or roll one back; every page rebuilds from the result.',
          data: 'CEDARS_PROTO_LOAD_BATCH / CEDARS_PROTO_ROLLBACK_BATCH',
        },
        {
          title: 'Explore claims data',
          detail: 'Filter and download loaded claims, in the raw CEDARS shape or standardized.',
          data: 'CEDARS_PROTO_RAW_CLAIM, CEDARS_PROTO_CLAIM',
        },
        {
          title: 'Explore program filing data',
          detail: 'Budgets and targets by PA, segment, sector and program, by vintage, with the file and sheet each came from.',
          data: 'CEDARS_PROTO_BUDGET_FILING, CEDARS_PROTO_BUDGET_SOURCE',
        },
        {
          title: 'Checks',
          detail: 'Claims vs the filed quarterly summaries, and budget filings vs each other.',
          data: 'CEDARS_PROTO_CHECK, CEDARS_PROTO_BUDGET_CHECK',
        },
        {
          title: 'Field dictionaries and value lists',
          detail: 'Every field, its meaning and its allowed values.',
          data: 'DATA_CLEAN_CLAIMS_DATA_DICTIONARY',
        },
      ]}
    >
      <section aria-labelledby="batches" className="mt-8">
        <h2 id="batches" className="mb-3 text-xl font-bold">
          Claim batches
        </h2>
        <BatchList />
      </section>
    </PageShell>
  );
}
