'use client';

/**
 * The assistant from the top of any page: a side drawer with the current
 * chat, New chat, Export (PDF), All chats and close (Escape too). Every chat
 * is kept and listed under AI Chats.
 */

import { useAsk, useChat, useModel, type Attachment } from '@/components/ai/api';
import { Sparkle } from '@/components/ai/sparkle';
import { AskBox, ExportMenu, Thread } from '@/components/ai/thread';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

type Ai = { open: boolean; setOpen: (o: boolean) => void; askNew: (q?: string) => void };
const Ctx = createContext<Ai | null>(null);
export const useAi = () => {
  const c = useContext(Ctx);
  if (!c) throw new Error('useAi outside AiProvider');
  return c;
};

export function AiProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [chatId, setChatId] = useState<string | null>(null);
  const [queued, setQueued] = useState<string | null>(null);
  const askNew = useCallback((q?: string) => {
    setChatId(null);
    setQueued(q?.trim() || null);
    setOpen(true);
  }, []);
  const value = useMemo(() => ({ open, setOpen, askNew }), [open, askNew]);
  return (
    <Ctx.Provider value={value}>
      {children}
      {open && <Drawer chatId={chatId} setChatId={setChatId} queued={queued} clearQueued={() => setQueued(null)} onClose={() => setOpen(false)} />}
    </Ctx.Provider>
  );
}

function Drawer({
  chatId,
  setChatId,
  queued,
  clearQueued,
  onClose,
}: {
  chatId: string | null;
  setChatId: (id: string | null) => void;
  queued: string | null;
  clearQueued: () => void;
  onClose: () => void;
}) {
  const path = usePathname();
  const chat = useChat(chatId);
  const { ask, steer, pending, error } = useAsk();
  const [model, setModel] = useModel();
  const body = useRef<HTMLDivElement>(null);

  const send = useCallback(
    async (q: string, files: Attachment[] = []) => {
      const id = await ask(q, chatId, path, { files, model });
      if (id) setChatId(id);
    },
    [ask, chatId, path, setChatId, model],
  );

  // A question typed in the top bar is sent once, even if the effect runs twice.
  const sent = useRef<string | null>(null);
  useEffect(() => {
    if (!queued) {
      sent.current = null;
      return;
    }
    if (sent.current === queued) return;
    sent.current = queued;
    clearQueued();
    void send(queued);
  }, [queued, clearQueued, send]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [onClose]);

  useEffect(() => {
    body.current?.scrollTo({ top: body.current.scrollHeight, behavior: 'smooth' });
  }, [chat.data, pending]);

  const messages = chat.data?.messages ?? [];
  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/30 sm:hidden" aria-hidden="true" onClick={onClose} />
      <aside
        role="dialog"
        aria-label="AI chat"
        className="fixed inset-y-0 right-0 z-50 flex w-[min(460px,100vw)] flex-col border-l bg-background shadow-2xl animate-in slide-in-from-right duration-200"
      >
        <div className="flex items-center justify-between gap-2 bg-navy px-4 py-3 text-white">
          <b className="flex min-w-0 items-center gap-2">
            <Sparkle className="text-gold" />
            <span className="truncate">{chat.data?.chat.title ?? 'AI chat'}</span>
          </b>
          <span className="flex flex-none items-center gap-1.5">
            <button type="button" className="min-h-8 rounded-full border border-white/40 px-3 text-sm font-semibold hover:bg-white/10" onClick={() => setChatId(null)}>
              New chat
            </button>
            <ExportMenu chatId={chatId} light />
            <Link
              href={chatId ? `/chats?c=${chatId}` : '/chats'}
              onClick={onClose}
              className="inline-flex min-h-8 items-center rounded-full border border-white/40 px-3 text-sm font-semibold text-white no-underline hover:bg-white/10"
            >
              All chats
            </Link>
            <button type="button" aria-label="Close chat" className="grid h-8 w-8 place-items-center rounded-full hover:bg-white/10" onClick={onClose}>
              ✕
            </button>
          </span>
        </div>
        <div ref={body} className="min-h-0 flex-1 overflow-auto px-4 py-4">
          {chat.isLoading && chatId ? (
            <p className="text-muted-foreground">Opening the chat…</p>
          ) : (
            <Thread messages={messages} pending={pending} error={error} onAsk={(q) => void send(q)} onLink={onClose} />
          )}
        </div>
        <div className="border-t px-4 py-3">
          <AskBox
            id="aiDrawerQ"
            onAsk={(q, f) => void send(q, f)}
            onSteer={(q) => void steer(q)}
            busy={!!pending}
            placeholder={messages.length ? 'Ask a follow-up' : 'Ask a question'}
            autoFocus
            scope={chatId ?? 'new'}
            model={model}
            setModel={setModel}
          />
          <p className="mt-1.5 text-[11.5px] text-muted-foreground">Answers come from the loaded CEDARS data through Cortex AI. Check the numbers before you use them.</p>
        </div>
      </aside>
    </>
  );
}
