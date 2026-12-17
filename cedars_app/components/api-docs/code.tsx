'use client';

/** Code blocks for the API page: one block with a copy button, or tabs of them. */

import type { Lang, Snippet } from '@/lib/api-docs';
import { copyText } from '@/lib/clipboard';
import { useId, useState } from 'react';

const COMMENT: Record<Lang, RegExp | null> = { sql: /^\s*--/, python: /^\s*#/, bash: /^\s*#/, text: null };

function CopyButton({ text }: { text: string }) {
  const [state, setState] = useState<'idle' | 'ok' | 'fail'>('idle');
  return (
    <button
      type="button"
      className="bpbtn ib text-[13px]"
      onClick={async () => {
        setState((await copyText(text)) ? 'ok' : 'fail');
        setTimeout(() => setState('idle'), 1800);
      }}
    >
      {state === 'ok' ? 'Copied' : state === 'fail' ? 'Select and copy' : 'Copy'}
    </button>
  );
}

export function CodeBlock({ code, lang, label }: { code: string; lang: Lang; label?: string }) {
  const comment = COMMENT[lang];
  return (
    <div className="min-w-0 overflow-hidden rounded-xl border bg-zone">
      <div className="flex items-center justify-between gap-3 border-b px-3 py-1.5">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label ?? lang}</span>
        <CopyButton text={code} />
      </div>
      <pre className="overflow-x-auto px-4 py-3 font-mono text-[12.5px] leading-[1.6]">
        <code>
          {code.split('\n').map((line, i) => (
            <span key={i} className={`block ${comment?.test(line) ? 'text-muted-foreground' : ''}`}>
              {line || ' '}
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
}

export function CodeTabs({ snippets }: { snippets: Snippet[] }) {
  const [i, setI] = useState(0);
  const id = useId();
  const s = snippets[i];
  return (
    <div className="min-w-0">
      <div role="tablist" aria-label="Language" className="mb-2 flex flex-wrap gap-1.5">
        {snippets.map((x, k) => (
          <button
            key={x.tab}
            type="button"
            role="tab"
            id={`${id}-t${k}`}
            aria-selected={k === i}
            aria-controls={`${id}-p`}
            onClick={() => setI(k)}
            className={`rounded-full border px-3 py-1 text-[13.5px] font-semibold transition-colors ${
              k === i ? 'border-navy bg-navy text-white dark:border-primary dark:bg-primary' : 'text-heading hover:bg-zone'
            }`}
          >
            {x.tab}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-p`} aria-labelledby={`${id}-t${i}`}>
        <CodeBlock code={s.code} lang={s.lang} label={s.tab} />
      </div>
    </div>
  );
}
