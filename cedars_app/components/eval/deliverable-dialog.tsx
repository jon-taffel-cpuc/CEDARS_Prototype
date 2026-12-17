'use client';

/**
 * One deliverable: its files (downloads from Snowflake), the comment window,
 * the stakeholder comments with any responses, posting a comment, and the
 * Manage panel (post a draft or final, attach, status, dates, close comments).
 */

import { Failed, Loading } from '@/components/home/controls';
import { fileHref, postFile, send, sendJson, useDeliverable, useRefreshEval } from '@/components/eval/api';
import type { EvalNav } from '@/components/eval/eval-view';
import { StateTag } from '@/components/eval/study';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { ADMIN_LABEL, adminLabel, COMMENT_DAYS, COMMENT_ROLES, daysBetween, DELIVERABLE_STATUSES, fileSize, PROJECT_ADMINS, STATUS_WORD } from '@/lib/eval';
import type { CommentRow, DeliverableDetail, FileRow } from '@/lib/eval-types';
import { shortDate } from '@/lib/programs-calendar';
import { Download, ExternalLink, Paperclip } from 'lucide-react';
import { useEffect, useState } from 'react';

export function DeliverableDialog({ id, onClose, nav }: { id: string | null; onClose: () => void; nav: EvalNav }) {
  const { data, error, isLoading } = useDeliverable(id);
  return (
    <Dialog open={!!id} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-[min(900px,96vw)] overflow-y-auto">
        {error ? (
          <>
            <DialogTitle>Deliverable</DialogTitle>
            <Failed error={error as Error} />
          </>
        ) : isLoading || !data ? (
          <>
            <DialogTitle>Loading deliverable</DialogTitle>
            <Loading rows={6} />
          </>
        ) : (
          <Body d={data} nav={nav} />
        )}
      </DialogContent>
    </Dialog>
  );
}

const FileLink = ({ f }: { f: FileRow }) =>
  f.available ? (
    <a href={fileHref(f.id)} target="_blank" rel="noopener noreferrer" className="inline-flex min-w-0 items-center gap-1.5 text-link underline">
      <Download size={14} className="flex-none" />
      <span className="truncate">{f.name}</span>
      <small className="flex-none text-muted-foreground no-underline">
        {[f.role !== 'Main document' ? f.role : '', fileSize(f.size)].filter(Boolean).join(' · ')}
      </small>
    </a>
  ) : (
    <span className="inline-flex items-center gap-1.5 text-muted-foreground" title={f.note ?? ''}>
      <span className="line-through">{f.name}</span>
      <small>{f.note?.includes('404') ? 'not on the PDA server' : (f.note ?? 'not available')}</small>
    </span>
  );

function Body({ d, nav }: { d: DeliverableDetail; nav: EvalNav }) {
  const x = d.deliverable;
  const open = x.state === 'Open for comment';
  const left = x.commentClose ? daysBetween(d.today, x.commentClose) : null;
  const docs = d.files.filter((f) => !f.commentId);
  const [more, setMore] = useState(false);
  return (
    <>
      <div>
        <button type="button" className="text-left text-sm text-muted-foreground hover:underline" onClick={() => nav.openStudy(d.study.id)}>
          {d.study.id} · {d.study.name}
        </button>
        <DialogTitle className="mt-1 text-[22px] leading-tight">{x.kind}</DialogTitle>
        {x.title && x.title !== x.kind && <p className="mt-0.5 font-semibold">{x.title}</p>}
        <DialogDescription asChild>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
            <StateTag s={x.state} />
            {x.commentClose && x.postedAt ? (
              <span className="text-muted-foreground">
                Comment period {shortDate(x.postedAt)} to {shortDate(x.commentClose)}
                {open && left !== null ? ` · ${left === 0 ? 'closes today' : `${left} day${left === 1 ? '' : 's'} left`}` : ''}
                {x.closeSource === 'DEFAULT' ? ` (no deadline in the posting; ${COMMENT_DAYS} days assumed)` : ''}
              </span>
            ) : x.postedAt ? (
              <span className="text-muted-foreground">Posted {shortDate(x.postedAt)}</span>
            ) : x.due ? (
              <span className="text-muted-foreground">Due {shortDate(x.due)}</span>
            ) : null}
            {x.postingParty && <span className="text-muted-foreground">Posted by {x.postingParty}</span>}
            {x.pdaLink && (
              <a href={x.pdaLink} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-link underline">
                PDA {x.pdaId} <ExternalLink size={13} />
              </a>
            )}
          </div>
        </DialogDescription>
      </div>

      {x.summary && (
        <div className="text-[14.5px]">
          <p className={`whitespace-pre-line ${more ? '' : 'line-clamp-4'}`}>{x.summary}</p>
          {x.summary.length > 320 && (
            <button type="button" className="text-sm font-semibold text-link underline" onClick={() => setMore((m) => !m)}>
              {more ? 'Less' : 'More'}
            </button>
          )}
          {x.closeText && <p className="mt-1 text-xs text-muted-foreground">Deadline read from the posting: “{x.closeText}”</p>}
        </div>
      )}

      <section>
        <h3 className="mb-1.5 font-bold">Files ({docs.length})</h3>
        {docs.length ? (
          <ul className="grid gap-1.5">
            {docs.map((f) => (
              <li key={f.id} className="min-w-0">
                <FileLink f={f} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No files posted yet.</p>
        )}
      </section>

      <Manage d={d} />

      <section>
        <h3 className="mb-2 font-bold">Comments ({d.comments.length})</h3>
        {d.comments.length ? (
          <div>
            {d.comments.map((c) => (
              <Comment key={c.id} c={c} files={d.files} />
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">No comments yet.</p>
        )}
        {x.state === 'Pending' ? null : <CommentForm d={d} />}
      </section>
    </>
  );
}

function Comment({ c, files }: { c: CommentRow; files: FileRow[] }) {
  const refresh = useRefreshEval();
  const [edit, setEdit] = useState(false);
  const [text, setText] = useState(c.body ?? '');
  const [confirm, setConfirm] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const att = c.attachmentFileId ? files.find((f) => f.id === c.attachmentFileId) : null;
  return (
    <div className="cmt">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="flex flex-wrap items-baseline gap-1.5">
          <b>{c.author}</b>
          {c.authorInferred && <small className="text-muted-foreground" title="PDA did not record the commenter; this was read from the comment">(inferred)</small>}
          {c.org && <span className="text-sm text-muted-foreground">{c.org}</span>}
          {c.role && <span className="ptag">{c.role}</span>}
          {c.type === 'Question' && <span className="ptag run">Question</span>}
          {c.onBehalf && <span className="text-sm text-muted-foreground">for {adminLabel(c.onBehalf)}</span>}
        </span>
        <span className="text-sm text-muted-foreground">
          {c.submittedAt ? shortDate(c.submittedAt.slice(0, 10)) : ''}
          {c.editedAt ? ' · edited' : ''}
        </span>
      </div>
      {(c.subject || c.section) && <div className="text-sm text-muted-foreground">{[c.subject, c.section].filter(Boolean).join(' · ')}</div>}
      {edit ? (
        <div className="mt-1.5 grid gap-1.5">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} className="w-full rounded-lg border bg-background p-2" />
          <div className="flex gap-2">
            <button
              type="button"
              className="min-h-9 rounded-lg bg-navy px-3 text-sm font-semibold text-white dark:bg-primary"
              onClick={async () => {
                try {
                  await sendJson(`/api/eval/comment?id=${encodeURIComponent(c.id)}`, 'PATCH', { body: text });
                  setEdit(false);
                  await refresh();
                } catch (e) {
                  setErr((e as Error).message);
                }
              }}
            >
              Save
            </button>
            <button type="button" className="min-h-9 rounded-lg border px-3 text-sm" onClick={() => setEdit(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        c.body && <p className="body mt-1.5 text-[14.5px]">{c.body}</p>
      )}
      {c.attachmentName && (
        <div className="mt-1.5 flex items-center gap-1.5 text-sm">
          <Paperclip size={14} />
          {att ? <FileLink f={att} /> : <span className="text-muted-foreground">{c.attachmentName} (not available)</span>}
        </div>
      )}
      {c.response && (
        <div className="rsp text-[14px]">
          <div className="text-xs font-semibold text-muted-foreground">
            Response{c.responseBy ? ` from ${c.responseBy}` : ''}
            {c.responseDate ? `, ${shortDate(c.responseDate)}` : ''}
          </div>
          <p className="body">{c.response}</p>
        </div>
      )}
      {c.mine && !edit && (
        <div className="mt-1.5 flex gap-2">
          <button type="button" className="text-sm font-semibold text-link underline" onClick={() => setEdit(true)}>
            Edit
          </button>
          <button
            type="button"
            className={`text-sm font-semibold underline ${confirm ? 'text-destructive' : 'text-link'}`}
            onClick={async () => {
              if (!confirm) return setConfirm(true);
              try {
                await send(`/api/eval/comment?id=${encodeURIComponent(c.id)}`, { method: 'DELETE' });
                await refresh();
              } catch (e) {
                setErr((e as Error).message);
              }
            }}
          >
            {confirm ? 'Confirm delete' : 'Delete'}
          </button>
        </div>
      )}
      {err && <p className="mt-1 text-sm text-destructive">{err}</p>}
    </div>
  );
}

function CommentForm({ d }: { d: DeliverableDetail }) {
  const refresh = useRefreshEval();
  const open = d.deliverable.state === 'Open for comment';
  const [f, setF] = useState({ author: '', org: '', role: 'Public', onBehalf: '', section: '', body: '' });
  const [outside, setOutside] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState(open);
  useEffect(() => setShown(open), [open, d.deliverable.id]);
  const inp = 'min-h-10 w-full rounded-lg border bg-background px-2 text-[15px] text-foreground';
  if (!shown)
    return (
      <p className="mt-3 text-sm text-muted-foreground">
        The comment period is closed.{' '}
        <button type="button" className="font-semibold text-link underline" onClick={() => (setShown(true), setOutside(true))}>
          Post outside the window (staff)
        </button>
      </p>
    );
  return (
    <form
      className="mt-3 rounded-xl bg-zone2 p-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setErr(null);
        try {
          await sendJson('/api/eval/comment', 'POST', { deliverable: d.deliverable.id, ...f, onBehalf: f.onBehalf || null, outside: !open && outside });
          setF({ ...f, section: '', body: '' });
          await refresh();
        } catch (x) {
          setErr((x as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <b>Add a comment</b>
      {!open && <p className="text-sm text-muted-foreground">Posting outside the public comment window, as staff.</p>}
      <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        <label className="grid gap-1 text-sm text-muted-foreground">
          Name
          <input required value={f.author} onChange={(e) => setF({ ...f, author: e.target.value })} className={inp} />
        </label>
        <label className="grid gap-1 text-sm text-muted-foreground">
          Organization
          <input value={f.org} onChange={(e) => setF({ ...f, org: e.target.value })} className={inp} />
        </label>
        <label className="grid gap-1 text-sm text-muted-foreground">
          Commenting as
          <select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })} className={inp}>
            {COMMENT_ROLES.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-sm text-muted-foreground">
          On behalf of
          <select value={f.onBehalf} onChange={(e) => setF({ ...f, onBehalf: e.target.value })} className={inp}>
            <option value="">None</option>
            {PROJECT_ADMINS.map((a) => (
              <option key={a} value={a}>
                {ADMIN_LABEL[a]}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-sm text-muted-foreground">
          Section
          <input value={f.section} placeholder="e.g. Sec 3.2" onChange={(e) => setF({ ...f, section: e.target.value })} className={inp} />
        </label>
      </div>
      <label className="mt-2 grid gap-1 text-sm text-muted-foreground">
        Comment
        <textarea required rows={4} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} className="w-full rounded-lg border bg-background p-2 text-[15px] text-foreground" />
      </label>
      <div className="mt-2 flex items-center gap-3">
        <button type="submit" disabled={busy} className="min-h-10 rounded-lg bg-navy px-4 font-semibold text-white disabled:opacity-60 dark:bg-primary">
          Post comment
        </button>
        {err && <span className="text-sm text-destructive">{err}</span>}
      </div>
    </form>
  );
}

function Manage({ d }: { d: DeliverableDetail }) {
  const refresh = useRefreshEval();
  const x = d.deliverable;
  const [due, setDue] = useState(x.due ?? '');
  const [close, setClose] = useState(x.commentClose ?? '');
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setDue(x.due ?? '');
    setClose(x.commentClose ?? '');
  }, [x.id, x.due, x.commentClose]);
  const run = async (f: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await f();
      await refresh();
      setMsg({ ok: true, t: ok });
    } catch (e) {
      setMsg({ ok: false, t: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const patch = (b: Record<string, unknown>) => sendJson(`/api/eval/deliverable?id=${encodeURIComponent(x.id)}`, 'PATCH', b);
  const upload = (kind: 'draft' | 'final' | 'attachment') => (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) void run(() => postFile(x.id, kind, file), `${file.name} posted${kind === 'draft' ? `; comments are open for ${COMMENT_DAYS} days` : ''}.`);
  };
  const ctl = 'min-h-10 rounded-lg border bg-background px-2 text-[15px] text-foreground';
  const fileBtn = 'inline-flex min-h-10 cursor-pointer items-center rounded-lg border bg-background px-3 text-sm font-semibold hover:bg-zone';
  return (
    <details className="rounded-xl bg-zone2 px-3 py-2" open={x.state === 'Pending'}>
      <summary className="cursor-pointer font-bold">Manage</summary>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className={fileBtn}>
          Post draft
          <input type="file" className="sr-only" disabled={busy} onChange={upload('draft')} />
        </label>
        <label className={fileBtn}>
          Post final
          <input type="file" className="sr-only" disabled={busy} onChange={upload('final')} />
        </label>
        <label className={fileBtn}>
          Add file
          <input type="file" className="sr-only" disabled={busy} onChange={upload('attachment')} />
        </label>
        {x.state === 'Open for comment' && (
          <button type="button" disabled={busy} className="min-h-10 rounded-lg border px-3 text-sm font-semibold hover:bg-zone" onClick={() => run(() => patch({ closeComments: true }), 'Comments closed.')}>
            Close comments
          </button>
        )}
        <label className="grid gap-1 text-sm text-muted-foreground">
          Status
          <select className={ctl} value={x.status} disabled={busy} onChange={(e) => run(() => patch({ status: e.target.value }), 'Status saved.')}>
            {DELIVERABLE_STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_WORD[s]}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-sm text-muted-foreground">
          Due
          <input type="date" className={ctl} value={due} onChange={(e) => setDue(e.target.value)} />
        </label>
        <label className="grid gap-1 text-sm text-muted-foreground">
          Comments close
          <input type="date" className={ctl} value={close} onChange={(e) => setClose(e.target.value)} />
        </label>
        <button
          type="button"
          disabled={busy}
          className="min-h-10 rounded-lg border px-3 text-sm font-semibold hover:bg-zone"
          onClick={() => run(() => patch({ due: due || null, commentClose: close || null }), 'Dates saved.')}
        >
          Save dates
        </button>
      </div>
      <p className="mt-2 text-[13px] text-muted-foreground">
        Posting a draft opens a {COMMENT_DAYS}-day comment period. Posting a final marks the deliverable final. Files go to Snowflake
        (@CEDARS_PROTO_EVAL_FILES) and every change is logged.
      </p>
      {msg && <p className={`mt-1 text-sm ${msg.ok ? 'text-success' : 'text-destructive'}`}>{msg.t}</p>}
    </details>
  );
}
