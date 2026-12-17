'use client';

import type { AttachmentInfo, ChatMessage, ChatRow, Link, ToolCall, TraceStep } from '@/lib/ai-agent';
import type { Attachment } from '@/lib/ai-files';
import { AI_MODEL, modelOf } from '@/lib/ai-models';
import { getJson } from '@/lib/use-meta';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';

export type { Attachment, AttachmentInfo, ChatMessage, ChatRow, Link, ToolCall, TraceStep };
export type ChatDetail = { chat: ChatRow; messages: ChatMessage[] };
type AskReply = {
  chatId: string;
  title: string;
  message: { role: 'assistant'; text: string; link: Link | null; tools: ToolCall[]; by: string; ms: number };
  steered: string[];
  unread: string[];
};
export type Pending = { chatId: string | null; q: string; files: AttachmentInfo[]; steers: string[] };

const runId = () => `R-${Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('')}`;

export const useChats = (q: string) =>
  useQuery({ queryKey: ['ai', 'chats', q], queryFn: () => getJson<{ chats: ChatRow[] }>(`/api/ai/chats${q ? `?q=${encodeURIComponent(q)}` : ''}`), staleTime: 10_000 });

export const useChat = (id: string | null) =>
  useQuery({ queryKey: ['ai', 'chat', id], queryFn: () => getJson<ChatDetail>(`/api/ai/chat?id=${encodeURIComponent(id ?? '')}`), enabled: !!id });

/**
 * Ask in a chat (or start one). While the answer is coming, `pending` holds
 * the question so the thread can show it with a typing indicator; `steer`
 * sends a message the running answer reads between its steps. A message
 * that lands after the answer is done is asked next, as a follow-up.
 */
export function useAsk() {
  const qc = useQueryClient();
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useRef<string | null>(null);
  const ask = useCallback(
    async (q: string, chatId: string | null, page: string, o: { files?: Attachment[]; model?: string } = {}): Promise<string | null> => {
      setError(null);
      const id = runId();
      run.current = id;
      setPending({ chatId, q, files: (o.files ?? []).map(({ text: _t, ...a }) => (void _t, a)), steers: [] });
      let next: { q: string; chatId: string } | null = null;
      try {
        const r = await fetch('/api/ai/ask', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ q, chatId, page, runId: id, model: modelOf(o.model), files: o.files ?? [] }),
        });
        const b = (await r.json().catch(() => ({}))) as AskReply & { error?: string };
        if (!r.ok) throw new Error(b.error ?? 'The assistant could not answer.');
        // Load the saved thread before the pending question goes, so it never flickers empty.
        await qc.fetchQuery({ queryKey: ['ai', 'chat', b.chatId], queryFn: () => getJson<ChatDetail>(`/api/ai/chat?id=${encodeURIComponent(b.chatId)}`), staleTime: 0 });
        void qc.invalidateQueries({ queryKey: ['ai', 'chats'] });
        if (b.unread?.length) next = { q: b.unread.join('\n'), chatId: b.chatId };
        return b.chatId;
      } catch (e) {
        setError((e as Error).message);
        return chatId;
      } finally {
        run.current = null;
        setPending(null);
        if (next) void ask(next.q, next.chatId, page, { model: o.model });
      }
    },
    [qc],
  );
  const steer = useCallback(async (text: string) => {
    const id = run.current;
    if (!id) return false;
    setPending((p) => (p ? { ...p, steers: [...p.steers, text] } : p));
    const r = await fetch('/api/ai/steer', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ runId: id, text }) });
    if (!r.ok) setError(((await r.json().catch(() => ({}))) as { error?: string }).error ?? 'Could not send that message.');
    return r.ok;
  }, []);
  return { ask, steer, pending, error };
}

/** Upload one file for the next question. */
export async function attachFile(file: File, scope: string): Promise<Attachment> {
  const r = await fetch(`/api/ai/attach?scope=${encodeURIComponent(scope)}`, {
    method: 'POST',
    headers: { 'content-type': file.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name) },
    body: file,
  });
  const b = (await r.json().catch(() => ({}))) as { attachment?: Attachment; error?: string };
  if (!r.ok || !b.attachment) throw new Error(b.error ?? `Could not attach ${file.name}.`);
  return b.attachment;
}

/** The model picked for new questions, kept in this browser. Opus 5.5 unless changed. */
export function useModel(): [string, (m: string) => void] {
  const [m, setM] = useState(AI_MODEL);
  useEffect(() => {
    const saved = window.localStorage.getItem('cedars.ai.model');
    if (saved) setM(modelOf(saved));
  }, []);
  const set = useCallback((v: string) => {
    setM(modelOf(v));
    window.localStorage.setItem('cedars.ai.model', modelOf(v));
  }, []);
  return [m, set];
}

export const exportUrl = (id: string, mode: 'chat' | 'thinking' | 'code') => `/api/ai/export?id=${encodeURIComponent(id)}&mode=${mode}`;

export async function removeChat(id: string) {
  const r = await fetch(`/api/ai/chat?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? 'Could not delete the chat.');
}

export async function renameChatTitle(id: string, title: string) {
  const r = await fetch('/api/ai/chat', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, title }) });
  if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? 'Could not rename the chat.');
}
