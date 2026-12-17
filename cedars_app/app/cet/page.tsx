import { CetView } from '@/components/cet/cet-view';
import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'CET sandbox' };

export default function CetPage() {
  return <CetView />;
}
