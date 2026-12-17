'use client';

/**
 * AI Chats: every chat the signed-in user has had with the assistant, from
 * the top bar or here. Search them, pick one up where it left off, rename or
 * delete it. The chat open is in the URL (?c=); ?q= starts a new one.
 */

import { removeChat, renameChatTitle, useAsk, useChat, useChats, useModel, type Attachment } from '@/components/ai/api';
import { AskBox, ExportMenu, Thread } from '@/components/ai/thread';
import { Card, Failed, Loading } from '@/components/home/controls';
import { pageName as pageLabel } from '@/lib/ai-pages';
import { formatDateTime } from '@/lib/format';
import { useQueryClient } from '@tanstack/react-query';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useDeferredValue, useEffect, useRef, useState } from 'react';

export function ChatsView() {
  const sp = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const qc = useQueryClient();
  const sel = sp.get('c');
  const [search, setSearch] = useState('');
  const q = useDeferredValue(search.trim());
  const list = useChats(q);
  const chat = useChat(sel);
  const { ask, steer, pending, error } = useAsk();
  const [model, setModel] = useModel();
  const [confirm, setConfirm] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);

  const open = (id: string | null) => {
    setConfirm(false);
    setEditing(null);
    setMsg(null);
    router.replace(id ? `${path}?c=${id}` : path, { scroll: false });
  };
  const send = async (text: string, files: Attachment[] = []) => {
    const id = await ask(text, sel, '/chats', { files, model });
    if (id && id !== sel) open(id);
  };

  // /chats?q=… (old links and bookmarks): ask it in a new chat, once.
  const asked = useRef(false);
  const initial = sp.get('q');
  useEffect(() => {
    if (initial && !asked.current) {
      asked.current = true;
      void send(initial);
    }
    // Runs once for the question in the URL; send is recreated every render.
  }, [initial]);

  useEffect(() => {
    body.current?.scrollTo({ top: body.current.scrollHeight });
  }, [chat.data, pending]);

  const del = async () => {
    if (!sel) return;
    if (!confirm) {
      setConfirm(true);
      return;
    }
    try {
      await removeChat(sel);
      await qc.invalidateQueries({ queryKey: ['ai', 'chats'] });
      open(null);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const rename = async () => {
    if (!sel || editing === null) return;
    try {
      await renameChatTitle(sel, editing);
      await Promise.all([qc.invalidateQueries({ queryKey: ['ai', 'chats'] }), qc.invalidateQueries({ queryKey: ['ai', 'chat', sel] })]);
      setEditing(null);
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  const c = chat.data?.chat;
  const chats = list.data?.chats ?? [];
  return (
    <div className="animate-rise">
      <h1 className="page-title text-[clamp(30px,4vw,42px)] font-bold">AI Chats</h1>
      <p className="mt-2 max-w-[75ch] text-[17px] text-muted-foreground">
        Every question you have asked the CEDARS assistant, from the box at the top of any page or here. Answers come from the loaded claims, budgets,
        checks and evaluations, and show the tools they used.
      </p>
      <div className="mt-6 grid gap-5 lg:grid-cols-[340px_minmax(0,1fr)]">
        <Card className="lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)] lg:overflow-auto">
          <div className="flex gap-2">
            <input
              type="search"
              aria-label="Search chats"
              placeholder="Search chats"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="min-h-10 min-w-0 flex-1 rounded-lg border bg-background px-2.5 text-[15px]"
            />
            <button type="button" onClick={() => open(null)} className="min-h-10 rounded-lg bg-navy px-4 text-sm font-semibold text-white dark:bg-primary">
              New
            </button>
          </div>
          <div className="mt-3 grid gap-1">
            {list.error ? (
              <Failed error={list.error as Error} />
            ) : list.isLoading ? (
              <Loading rows={5} />
            ) : chats.length ? (
              chats.map((x) => (
                <button
                  key={x.id}
                  type="button"
                  onClick={() => open(x.id)}
                  aria-current={x.id === sel ? 'true' : undefined}
                  className={`grid gap-0.5 rounded-lg border-l-4 px-3 py-2 text-left hover:bg-zone ${x.id === sel ? 'border-gold bg-zone' : 'border-transparent'}`}
                >
                  <b className="line-clamp-2 text-[15px] text-heading">{x.title}</b>
                  <small className="text-muted-foreground">
                    {formatDateTime(x.updated)} · {x.questions} question{x.questions === 1 ? '' : 's'} · {pageLabel(x.page)}
                  </small>
                </button>
              ))
            ) : (
              <p className="px-1 py-4 text-sm text-muted-foreground">{q ? 'No chats match.' : 'No chats yet. Ask a question in the box at the top, or start one here.'}</p>
            )}
          </div>
        </Card>

        <Card className="flex min-h-[520px] flex-col">
          {sel && c ? (
            <div className="mb-3 flex flex-wrap items-start justify-between gap-2 border-b pb-3">
              <div className="min-w-0">
                {editing !== null ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void rename();
                    }}
                    className="flex gap-2"
                  >
                    <input autoFocus aria-label="Chat name" value={editing} onChange={(e) => setEditing(e.target.value)} maxLength={70} className="min-h-10 w-[min(420px,70vw)] rounded-lg border bg-background px-2.5 text-[15px]" />
                    <button type="submit" className="min-h-10 rounded-lg bg-navy px-3 text-sm font-semibold text-white dark:bg-primary">
                      Save
                    </button>
                    <button type="button" className="min-h-10 rounded-lg border px-3 text-sm font-semibold" onClick={() => setEditing(null)}>
                      Cancel
                    </button>
                  </form>
                ) : (
                  <h2 className="text-xl font-bold text-heading">{c.title}</h2>
                )}
                <p className="text-sm text-muted-foreground">
                  Started {formatDateTime(c.created)} on {pageLabel(c.page)}
                </p>
              </div>
              <div className="flex gap-2">
                <ExportMenu chatId={sel} />
                {editing === null && (
                  <button type="button" className="min-h-9 rounded-full border px-3 text-sm font-semibold hover:bg-zone" onClick={() => setEditing(c.title)}>
                    Rename
                  </button>
                )}
                <button
                  type="button"
                  onClick={del}
                  onBlur={() => setConfirm(false)}
                  className={`min-h-9 rounded-full border px-3 text-sm font-semibold ${confirm ? 'border-destructive bg-destructive text-destructive-foreground' : 'hover:bg-zone'}`}
                >
                  {confirm ? 'Confirm delete' : 'Delete'}
                </button>
              </div>
            </div>
          ) : (
            <h2 className="mb-3 border-b pb-3 text-xl font-bold text-heading">New chat</h2>
          )}
          {msg && <p className="mb-2 text-sm text-destructive">{msg}</p>}
          <div ref={body} className="min-h-0 flex-1 overflow-auto pr-1 lg:max-h-[60vh]">
            {sel && chat.isLoading ? (
              <Loading rows={4} />
            ) : sel && chat.error ? (
              <Failed error={chat.error as Error} />
            ) : (
              <Thread messages={chat.data?.messages ?? []} pending={pending} error={error} onAsk={(q) => void send(q)} />
            )}
          </div>
          <div className="mt-3">
            <AskBox
              id="chatsQ"
              onAsk={(q, f) => void send(q, f)}
              onSteer={(q) => void steer(q)}
              busy={!!pending}
              placeholder={sel ? 'Ask a follow-up' : 'Ask a question'}
              scope={sel ?? 'new'}
              model={model}
              setModel={setModel}
            />
          </div>
        </Card>
      </div>
    </div>
  );
}
