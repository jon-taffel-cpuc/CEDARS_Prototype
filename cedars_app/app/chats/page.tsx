import { ChatsView } from '@/components/ai/chats-view';
import { Loading } from '@/components/home/controls';
import type { Metadata } from 'next';
import { Suspense } from 'react';

export const metadata: Metadata = { title: 'AI Chats' };

export default function ChatsPage() {
  return (
    <Suspense fallback={<Loading rows={8} />}>
      <ChatsView />
    </Suspense>
  );
}
