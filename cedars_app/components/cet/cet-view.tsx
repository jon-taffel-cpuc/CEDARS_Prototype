'use client';

/**
 * CET sandbox page (prototype #cet): three views behind tabs that follow the
 * URL hash, #cet (Try measures), #story (How measures deliver value) and
 * #hood (Under the hood), so the Home tiles can link straight to one.
 */

import { Hood } from '@/components/cet/hood/hood';
import { Story } from '@/components/cet/story';
import { TryMeasures } from '@/components/cet/try/try-measures';
import { useEffect, useState } from 'react';

const TABS = [
  ['cet', 'Try measures'],
  ['story', 'How measures deliver value'],
  ['hood', 'Under the hood'],
] as const;
type Tab = (typeof TABS)[number][0];
const fromHash = (h: string): Tab => (h.startsWith('#story') ? 'story' : h.startsWith('#hood') ? 'hood' : 'cet');

export function CetView() {
  const [tab, setTab] = useState<Tab>('cet');
  useEffect(() => {
    const on = () => setTab(fromHash(window.location.hash));
    on();
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return (
    <div className="animate-rise">
      <h1 className="page-title text-[clamp(30px,4vw,42px)] font-bold">CET sandbox</h1>
      <nav className="cet-tabs mt-3" aria-label="CET sandbox views">
        {TABS.map(([k, l]) => (
          <a key={k} href={`#${k}`} aria-current={tab === k ? 'page' : undefined} onClick={() => setTab(k)}>{l}</a>
        ))}
      </nav>
      <div className="mt-5">
        {tab === 'cet' && <TryMeasures />}
        {tab === 'story' && <Story />}
        {tab === 'hood' && <Hood />}
      </div>
    </div>
  );
}
