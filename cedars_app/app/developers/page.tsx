import { ApiDocsView } from '@/components/api-docs/api-docs-view';
import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'API' };

export default function DevelopersPage() {
  return <ApiDocsView />;
}
