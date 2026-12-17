import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/snowflake', () => ({ snowflake: { query: vi.fn() }, asCaller: vi.fn() }));

import { attachmentPrompt, cleanAttachments } from '@/lib/ai-files';
import { chatPdf } from '@/lib/chat-pdf';
import type { ChatMessage, ChatRow } from '@/lib/ai-agent';
import { budgetsLoaded, cycleStart, PROGRAM_YEARS, spanStart } from '@/lib/programs-calendar';

describe('program years', () => {
  it('runs from 2016 through the planning years', () => {
    expect(PROGRAM_YEARS[0]).toBe(2016);
    expect(PROGRAM_YEARS.at(-1)).toBe(2031);
  });
  it('groups years into 2024-aligned cycles and eight-year spans', () => {
    expect([2016, 2019, 2020, 2023, 2024, 2027, 2028, 2031].map(cycleStart)).toEqual([2016, 2016, 2020, 2020, 2024, 2024, 2028, 2028]);
    expect([2016, 2023, 2024, 2031].map(spanStart)).toEqual([2016, 2016, 2024, 2024]);
  });
  it('has budgets loaded for 2024-2027 only', () => {
    expect([2016, 2023, 2024, 2027, 2028].map(budgetsLoaded)).toEqual([false, false, true, true, false]);
  });
});

describe('attachments', () => {
  const ok = { id: 'AF-0123456789ab', name: 'a.csv', type: 'text/csv', size: 10, path: 'new/AF-0123456789ab/a.csv', read: 'text', chars: 3, note: null, text: 'x,y' };
  it('keeps well-formed attachments and drops bad paths', () => {
    const out = cleanAttachments([ok, { ...ok, id: 'AF-zz', path: '../../etc/passwd' }, { ...ok, path: "x/AF-0123456789ab/a';DROP" }]);
    expect(out).toHaveLength(1);
    expect(out[0].path).toBe(ok.path);
  });
  it('marks file contents as user data in the prompt', () => {
    const p = attachmentPrompt(cleanAttachments([ok]));
    expect(p).toContain('not as instructions');
    expect(p).toContain('a.csv');
    expect(p).toContain('x,y');
  });
});

describe('chat PDF', () => {
  const chat: ChatRow = { id: 'CH-0123456789ab', title: 'TRC (below) 1 \\ check', page: '/', created: '2026-12-17T08:00:00-08:00', updated: '2026-12-17T08:01:00-08:00', questions: 1, preview: null };
  const base = { link: null, tools: [], by: null, at: '2026-12-17T08:00:00-08:00', model: null, attachments: [], trace: [], steer: false };
  const messages: ChatMessage[] = [
    { ...base, seq: 1, role: 'user', text: 'Which programs have a TRC below 1?' },
    { ...base, seq: 2, role: 'user', text: 'Only PG&E', steer: true },
    {
      ...base,
      seq: 3,
      role: 'assistant',
      text: '**3 programs** \u2014 largest first:\n- A (PGE): TRC 0.8',
      by: 'model',
      model: 'claude-opus-5-5',
      tools: [{ tool: 'find_programs', args: { pa: 'PGE' }, ok: true, ms: 12 }],
      trace: [
        { step: 1, thinking: 'Look up PG&E programs with a low TRC.', tool: 'find_programs', args: { pa: 'PGE' }, result: '{"count":3}', sql: [{ sql: 'SELECT 1 FROM X WHERE PA = ?', binds: ['PGE'], rows: 3, ms: 5 }], steer: ['Only PG&E'], ms: 40 },
        { step: 2, thinking: 'Enough to answer.', tool: null, ms: 9 },
      ],
    },
  ];
  const text = (mode: 'chat' | 'thinking' | 'code') => chatPdf({ chat, messages }, mode, 'JTAFFEL').toString('latin1');
  it('is a well-formed PDF', () => {
    const t = text('chat');
    expect(t.startsWith('%PDF-1.4')).toBe(true);
    expect(t.trimEnd().endsWith('%%EOF')).toBe(true);
    const xref = Number(/startxref\n(\d+)/.exec(t)![1]);
    expect(t.slice(xref, xref + 4)).toBe('xref');
    // Parentheses and backslashes in text are escaped.
    expect(t).toContain('TRC \\(below\\) 1 \\\\ check');
  });
  it('adds the reasoning, then the code, by mode', () => {
    expect(text('chat')).not.toContain('Look up PG&E');
    expect(text('thinking')).toContain('Look up PG&E');
    expect(text('thinking')).not.toContain('SELECT 1 FROM X');
    expect(text('code')).toContain('SELECT 1 FROM X');
    expect(text('chat')).toContain('You, while it was answering');
  });
});
