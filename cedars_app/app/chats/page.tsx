import { PageShell } from '@/components/page-shell';
import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'AI Chats' };

export default async function ChatsPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q } = await searchParams;
  return (
    <PageShell
      title="AI Chats"
      intro="Ask about programs, claims, budgets or evaluations in plain language, and keep the threads."
      sections={[
        {
          title: 'Ask CEDARS AI',
          detail: 'Answers grounded in the loaded claims, budgets and checks, with the numbers and the query behind them.',
          data: 'CEDARS_PROTO_CUBE, CEDARS_PROTO_BUDGET_PY, CEDARS_PROTO_CHECK',
        },
        { title: 'Threads', detail: 'Saved conversations: rename, delete, or pick up where you left off.' },
      ]}
    >
      {q && (
        <p className="mt-5 rounded-xl border bg-zone px-4 py-3 text-sm">
          You asked: <b className="break-words">{q}</b>. Chat is not connected yet; this page is a shell.
        </p>
      )}
    </PageShell>
  );
}
