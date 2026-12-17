'use client';

/**
 * One chat thread: the questions and answers, a typing indicator while an
 * answer is coming, starter questions for an empty chat, the page button an
 * answer offers, and "How I got this": the assistant's reasoning at each
 * step and the tools it called. Answers render as plain paragraphs, "- "
 * bullets and **bold**; nothing in them is treated as HTML.
 *
 * The ask box takes attachments (any type) and, while an answer is running,
 * sends what you type to that answer to steer it.
 */

import { attachFile, exportUrl, type Attachment, type AttachmentInfo, type ChatMessage, type Pending, type ToolCall, type TraceStep } from '@/components/ai/api';
import { Sparkle } from '@/components/ai/sparkle';
import { MODEL_LABEL, MODELS } from '@/lib/ai-models';
import { Download, FileText, Loader2, Paperclip, X } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useEffect, useRef, useState } from 'react';

export const STARTERS = [
  'Which programs have a TRC below 1?',
  'How much of PY2025 has been evaluated?',
  'What is open for public comment?',
  'Compare TSB by sector for 2025',
  'What is happening this week?',
  'Commercial heat pump water heater claims in hot climate zones',
];

function inline(s: string) {
  return s.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.startsWith('**') && p.endsWith('**') && p.length > 4 ? <b key={i}>{p.slice(2, -2)}</b> : <Fragment key={i}>{p}</Fragment>));
}

export function AnswerText({ text }: { text: string }) {
  const blocks: React.ReactNode[] = [];
  let list: string[] = [];
  const flush = () => {
    if (list.length) blocks.push(<ul key={`u${blocks.length}`} className="my-1 list-disc pl-5">{list.map((l, i) => <li key={i}>{inline(l)}</li>)}</ul>);
    list = [];
  };
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*[-•*]\s+(.*)$/);
    if (m) {
      list.push(m[1]);
      continue;
    }
    flush();
    if (line.trim()) blocks.push(<p key={`p${blocks.length}`} className="my-1">{inline(line.replace(/^#+\s*/, ''))}</p>);
  }
  flush();
  return <>{blocks}</>;
}

const TOOL_LABEL: Record<string, string> = {
  portfolio_summary: 'Portfolio summary',
  find_programs: 'Find programs',
  evaluation_overview: 'Evaluation overview',
  platform_digest: 'Platform digest',
  explore_table: 'Data Explorer table',
};

function argText(a: Record<string, unknown>) {
  const parts = Object.entries(a)
    .filter(([, v]) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length))
    .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`);
  return parts.length ? parts.join(' · ') : 'no arguments';
}

function HowIGotThis({ tools, trace, by }: { tools: ToolCall[]; trace: TraceStep[]; by: string | null }) {
  if (!tools.length && !trace.length && by !== 'rules') return null;
  const call = (tool: string | null, i: number) => tools.filter((t) => t.tool === tool)[i] ?? null;
  return (
    <details className="mt-2 text-xs text-muted-foreground">
      <summary className="cursor-pointer select-none font-semibold">
        How I got this{by === 'rules' ? ' · answered with built-in rules (Cortex unavailable)' : ''}
      </summary>
      {trace.length ? (
        <ol className="mt-1 grid gap-1.5 pl-4">
          {trace.map((s) => {
            const t = s.tool ? call(s.tool, trace.filter((x) => x.tool === s.tool && x.step < s.step).length) : null;
            return (
              <li key={s.step} className="list-decimal">
                {s.steer?.length ? <div className="text-[11px] text-gold">Read your message: {s.steer.map((x) => `“${x}”`).join(', ')}</div> : null}
                {s.thinking && <div className="italic text-foreground/80">{s.thinking}</div>}
                {s.tool ? (
                  <div>
                    <b className="text-foreground">{TOOL_LABEL[s.tool] ?? s.tool}</b> <span className="break-words">({argText(s.args ?? {})})</span>
                    {t && !t.ok && <span className="text-destructive"> · {t.summary ?? 'failed'}</span>}
                    <span> · {s.sql?.length ?? 0} quer{s.sql?.length === 1 ? 'y' : 'ies'} · {s.ms} ms</span>
                  </div>
                ) : (
                  <div>Answered · {s.ms} ms</div>
                )}
              </li>
            );
          })}
        </ol>
      ) : (
        <ol className="mt-1 grid gap-1 pl-4">
          {tools.map((t, i) => (
            <li key={i} className="list-decimal">
              <b className="text-foreground">{TOOL_LABEL[t.tool] ?? t.tool}</b> <span className="break-words">({argText(t.args)})</span>
              {!t.ok && <span className="text-destructive"> · {t.summary ?? 'failed'}</span>}
              <span> · {t.ms} ms</span>
            </li>
          ))}
          {!tools.length && <li className="list-none">No tools were needed.</li>}
        </ol>
      )}
    </details>
  );
}

const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function FileChips({ files, onRemove, light = false }: { files: AttachmentInfo[]; onRemove?: (id: string) => void; light?: boolean }) {
  if (!files.length) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5">
      {files.map((f) => (
        <span
          key={f.id}
          title={`${f.name} · ${f.type || 'file'} · ${kb(f.size)} · read as ${f.read}${f.note ? `\n${f.note}` : ''}`}
          className={`inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 text-xs ${light ? 'border-white/40 bg-white/10 text-white' : 'bg-background'}`}
        >
          <FileText size={12} aria-hidden="true" className="flex-none" />
          <span className="truncate">{f.name}</span>
          <span className="flex-none opacity-70">{kb(f.size)}</span>
          {f.read === 'none' && <span className="flex-none opacity-70">· not readable</span>}
          {onRemove && (
            <button type="button" aria-label={`Remove ${f.name}`} className="ml-0.5 flex-none opacity-70 hover:opacity-100" onClick={() => onRemove(f.id)}>
              <X size={12} />
            </button>
          )}
        </span>
      ))}
    </div>
  );
}

const Bubble = ({ children, steer = false }: { children: React.ReactNode; steer?: boolean }) => (
  <div className="flex flex-col items-end">
    {steer && <span className="mb-0.5 text-[11px] font-semibold text-muted-foreground">Added while answering</span>}
    <div className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-sm px-3.5 py-2 text-white ${steer ? 'bg-navy/80 dark:bg-primary/80' : 'bg-navy dark:bg-primary'}`}>{children}</div>
  </div>
);

export function Thread({
  messages,
  pending,
  error,
  onAsk,
  onLink,
}: {
  messages: ChatMessage[];
  pending: Pending | null;
  error: string | null;
  onAsk: (q: string) => void;
  onLink?: () => void;
}) {
  if (!messages.length && !pending)
    return (
      <div className="grid place-items-center gap-3 py-8 text-center">
        <Sparkle size={28} className="text-teal dark:text-link" />
        <p className="max-w-[40ch] text-muted-foreground">Ask about programs, claims, budgets, cost-effectiveness or evaluations. Answers come from the loaded CEDARS data.</p>
        <div className="flex flex-wrap justify-center gap-2">
          {STARTERS.map((s) => (
            <button key={s} type="button" onClick={() => onAsk(s)} className="min-h-9 rounded-full border bg-background px-3 text-sm hover:bg-zone">
              {s}
            </button>
          ))}
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
      </div>
    );
  return (
    <div className="grid gap-3">
      {messages.map((m) =>
        m.role === 'user' ? (
          <Bubble key={m.seq} steer={m.steer}>
            {m.text}
            <FileChips files={m.attachments} light />
          </Bubble>
        ) : (
          <div key={m.seq} className="flex gap-2">
            <Sparkle className="mt-2 text-teal dark:text-link" />
            <div className="min-w-0 max-w-[92%] break-words rounded-2xl rounded-tl-sm border bg-zone2 px-3.5 py-2">
              <AnswerText text={m.text} />
              {m.link && (
                <Link href={m.link.href} onClick={onLink} className="mt-1.5 inline-flex min-h-8 items-center rounded-full border border-teal/50 bg-background px-3 text-sm font-semibold text-teal no-underline hover:bg-zone dark:border-link/50 dark:text-link">
                  {m.link.label} →
                </Link>
              )}
              <HowIGotThis tools={m.tools} trace={m.trace} by={m.by} />
            </div>
          </div>
        ),
      )}
      {pending && (
        <>
          <Bubble>
            {pending.q}
            <FileChips files={pending.files} light />
          </Bubble>
          {pending.steers.map((t, i) => (
            <Bubble key={i} steer>
              {t}
            </Bubble>
          ))}
          <div className="flex gap-2">
            <Sparkle className="mt-2 text-teal dark:text-link" />
            <div className="rounded-2xl rounded-tl-sm border bg-zone2 px-3.5 py-3" role="status" aria-label="Thinking">
              <span className="flex gap-1">
                {[0, 1, 2].map((i) => (
                  <i key={i} className="h-2 w-2 animate-bounce rounded-full bg-muted-foreground/60" style={{ animationDelay: `${i * 150}ms` }} />
                ))}
              </span>
              <span className="mt-1.5 block text-[11.5px] text-muted-foreground">Type below to steer this answer while it works.</span>
            </div>
          </div>
        </>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

/**
 * The ask box under a thread. Paperclip attaches files of any type (uploaded
 * and read right away); while `busy`, what you send goes to `onSteer` and
 * the running answer takes it in.
 */
export function AskBox({
  onAsk,
  onSteer,
  busy,
  placeholder,
  autoFocus = false,
  id,
  scope,
  model,
  setModel,
}: {
  onAsk: (q: string, files: Attachment[]) => void;
  onSteer?: (q: string) => void;
  busy: boolean;
  placeholder: string;
  autoFocus?: boolean;
  id: string;
  scope: string;
  model?: string;
  setModel?: (m: string) => void;
}) {
  const [files, setFiles] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [text, setText] = useState('');
  const pick = useRef<HTMLInputElement>(null);
  const add = async (list: FileList | File[]) => {
    setErr(null);
    for (const f of Array.from(list)) {
      setUploading((n) => n + 1);
      try {
        const a = await attachFile(f, scope);
        setFiles((x) => [...x, a]);
      } catch (e) {
        setErr((e as Error).message);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };
  const steering = busy && !!onSteer;
  const submit = () => {
    const q = text.trim();
    if (uploading) return;
    if (steering) {
      if (!q) return;
      setText('');
      onSteer!(q);
      return;
    }
    if (busy || (!q && !files.length)) return;
    setText('');
    const f = files;
    setFiles([]);
    onAsk(q, f);
  };
  return (
    <div
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        void add(e.dataTransfer.files);
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="flex items-center gap-1.5 rounded-full border-2 border-teal/50 bg-background py-1 pl-3 pr-1 focus-within:border-teal dark:border-link/50 dark:focus-within:border-link"
      >
        <button
          type="button"
          aria-label="Attach files"
          title="Attach files (any type, 25 MB each). You can also drop files here."
          className="grid h-8 w-8 flex-none place-items-center rounded-full text-muted-foreground hover:bg-zone hover:text-foreground"
          onClick={() => pick.current?.click()}
        >
          {uploading ? <Loader2 size={17} className="animate-spin" /> : <Paperclip size={17} />}
        </button>
        <input
          ref={pick}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files?.length) void add(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          id={id}
          name="q"
          autoFocus={autoFocus}
          aria-label={placeholder}
          placeholder={steering ? 'Add to the answer in progress' : placeholder}
          autoComplete="off"
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="min-h-10 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-muted-foreground"
        />
        <button
          type="submit"
          disabled={!!uploading || (busy && !onSteer)}
          aria-label={steering ? 'Send to the answer in progress' : 'Ask'}
          title={steering ? 'The answer reads this before its next step' : 'Ask'}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-full bg-navy px-3.5 text-sm font-semibold text-white disabled:opacity-50 dark:bg-primary"
        >
          <Sparkle size={16} className="text-gold" />
          {steering ? 'Steer' : busy ? 'Thinking…' : 'Ask'}
        </button>
      </form>
      <FileChips files={files} onRemove={(fid) => setFiles((x) => x.filter((f) => f.id !== fid))} />
      {err && <p className="mt-1 text-xs text-destructive">{err}</p>}
      {setModel && (
        <label className="mt-1.5 inline-flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
          Model
          <select value={model} onChange={(e) => setModel(e.target.value)} className="rounded border bg-background px-1 py-0.5 text-[11.5px] text-foreground">
            {MODELS.map((m) => (
              <option key={m} value={m}>
                {MODEL_LABEL[m]}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}

/** Export the chat as a PDF: just the chat, with the assistant's thinking, or thinking and code. */
export function ExportMenu({ chatId, light = false }: { chatId: string | null; light?: boolean }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => wrap.current && !wrap.current.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), setOpen(false));
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc, true);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc, true);
    };
  }, [open]);
  const go = (mode: 'chat' | 'thinking' | 'code') => {
    if (!chatId) return;
    const a = document.createElement('a');
    a.href = exportUrl(chatId, mode);
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setOpen(false);
  };
  const OPTS: ['chat' | 'thinking' | 'code', string, string][] = [
    ['chat', 'Just chat', 'Questions and answers'],
    ['thinking', 'Include internal thinking', "The assistant's reasoning at each step and the tools it called"],
    ['code', 'Include internal thinking and code', 'Plus each tool call, its result and the SQL it ran'],
  ];
  return (
    <div ref={wrap} className="relative">
      <button
        type="button"
        disabled={!chatId}
        aria-haspopup="menu"
        aria-expanded={open}
        title={chatId ? 'Download this chat as a PDF' : 'Ask something first'}
        onClick={() => setOpen((o) => !o)}
        className={`inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-sm font-semibold disabled:opacity-50 ${light ? 'border-white/40 text-white hover:bg-white/10' : 'hover:bg-zone'}`}
      >
        <Download size={14} aria-hidden="true" />
        Export
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-[calc(100%+6px)] z-50 w-[290px] rounded-lg border bg-popover p-1 text-foreground shadow-xl">
          <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Download as PDF</div>
          {OPTS.map(([k, label, sub]) => (
            <button key={k} type="button" role="menuitem" onClick={() => go(k)} className="grid w-full gap-0.5 rounded-md px-2.5 py-2 text-left hover:bg-zone">
              <b className="text-sm">{label}</b>
              <span className="text-xs text-muted-foreground">{sub}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
