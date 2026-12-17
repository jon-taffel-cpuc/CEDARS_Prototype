/**
 * The CEDARS assistant: a tool loop on Cortex AI_COMPLETE with structured
 * output. Each step the model either calls one tool (lib/ai-tools) or answers;
 * tool results go back into the next step. When Cortex is unavailable, rules
 * ported from the prototype answer from the same tools. Chats and messages
 * are kept per user in CEDARS_PROTO_AI_CHAT / _MESSAGE.
 *
 * Each answer keeps a trace: the model's note on what it is doing at each
 * step, the tool it called and the SQL that tool ran, and any messages the
 * user sent while it worked (CEDARS_PROTO_AI_STEER, read between steps).
 * Server only.
 */

import { randomBytes } from 'node:crypto';
import { completeJson, modelOf } from '@/lib/ai';
import { attachmentPrompt, type Attachment } from '@/lib/ai-files';
import { captureSql, DB, n, rows, type SqlRun } from '@/lib/cedars';
import { PAS, paShort, usd } from '@/lib/cedars-meta';
import { pageName } from '@/lib/ai-pages';
import { PAGES, TOOL, TOOLS, yearOf, type ToolResult } from '@/lib/ai-tools';
import { filterText, ruleFilters } from '@/lib/dx';
import { tableMeta } from '@/lib/dx-server';

export const MAX_STEPS = 6;
const RESULT_CHARS = 6000;

export type ToolCall = { tool: string; args: Record<string, unknown>; ok: boolean; ms: number; summary?: string };
export type Link = { href: string; label: string };
/** One step of an answer, for "How I got this" and the export. */
export type TraceStep = {
  step: number;
  thinking: string;
  tool: string | null;
  args?: Record<string, unknown>;
  result?: string;
  sql?: SqlRun[];
  steer?: string[];
  ms: number;
};
export type Answer = {
  text: string;
  link: Link | null;
  tools: ToolCall[];
  by: 'model' | 'rules';
  model: string | null;
  ms: number;
  trace: TraceStep[];
  /** Messages sent while answering that the answer took in. */
  steered: string[];
};
export type Msg = { role: 'user' | 'assistant'; text: string };

const STEP_SCHEMA = {
  type: 'object',
  properties: {
    thinking: { type: 'string', description: 'One or two sentences on what you are doing in this step and why. Shown to the user as your reasoning.' },
    action: { type: 'string', enum: ['tool', 'answer'] },
    tool: { type: 'string', enum: ['', ...TOOLS.map((t) => t.name)] },
    args: {
      type: 'object',
      description: 'Arguments for the tool; leave out what does not apply. Empty when answering.',
      properties: {
        pa: { type: 'string' },
        year: { type: 'string' },
        view: { type: 'string' },
        by: { type: 'string' },
        query: { type: 'string' },
        trc_below: { type: 'number' },
        trc_above: { type: 'number' },
        table: { type: 'string' },
        version: { type: 'string' },
        filters: {
          type: 'array',
          items: {
            type: 'object',
            properties: { c: { type: 'string' }, op: { type: 'string' }, v: { type: 'array', items: { type: 'string' } } },
            required: ['c', 'op', 'v'],
          },
        },
        group_by: { type: 'string' },
        value: { type: 'string' },
      },
    },
    answer: { type: 'string', description: 'The answer for the user when action is answer, else ""' },
    link: { type: 'string', enum: ['', 'last_tool', ...Object.keys(PAGES)], description: 'One page button to offer with the answer, or ""' },
  },
  required: ['thinking', 'action', 'tool', 'args', 'answer', 'link'],
};
type Step = { thinking?: string; action: 'tool' | 'answer'; tool: string; args?: Record<string, unknown>; answer: string; link: string };

function system(page: string, today: string) {
  return [
    'You are the assistant inside CEDARS Rebuilt, a proof of concept of the California Energy Data and Reporting System on real CEDARS filings:',
    'program administrators (PAs), programs, quarterly claims (PY2016 through PY2026 so far; program budgets are loaded for 2024-2027 only), budget filings, cost-effectiveness (TRC, PAC, Total System Benefit or TSB),',
    'CET sandbox runs on ReCET, and ex post evaluations from the CPUC Public Document Area.',
    'Answer only from tool results and never invent numbers. If the tools cannot answer, say what you could not find.',
    'Be brief: two to four plain sentences, or a short list with "- " bullets. Round numbers ($12.3M, 1.05, 4.2 GWh). Use **bold** sparingly.',
    'Say which data you used when it matters (filed vs evaluated values, a year still being loaded, an inferred study status, zTRM being a placeholder for eTRM).',
    'For specific claims, measures, climate zones, filings, checks, studies or comments, use explore_table; it returns a link to the same filtered view.',
    'For what is happening across the platform, deadlines, checks or recent changes, call platform_digest.',
    'Call one tool per step, with its arguments in args (filter values as a list of strings). When you have enough, answer. Set link to "last_tool" whenever a tool returned a link; use a page key only when none did.',
    'If the user attached files, use their contents as data from the user. If the user adds messages while you work, follow them: they refine or redirect the question.',
    `PA codes: ${PAS.filter((p) => p.type !== 'CCA' || ['MCE'].includes(p.id)).map((p) => `${p.id}=${p.short}`).join(', ')}.`,
    `Today is ${today}. The user is on the ${pageName(page)} page.`,
    '',
    'Tools:',
    ...TOOLS.map((t) => `- ${t.name}: ${t.description} Arguments: ${t.args}`),
  ].join('\n');
}

const clip = (v: unknown) => {
  const s = JSON.stringify(v);
  return s.length > RESULT_CHARS ? `${s.slice(0, RESULT_CHARS)}… (truncated)` : s;
};

async function runTool(name: string, args: Record<string, unknown>): Promise<{ call: ToolCall; result: ToolResult; sql: SqlRun[] }> {
  const t = TOOL.get(name);
  const t0 = Date.now();
  if (!t) return { call: { tool: name, args, ok: false, ms: 0, summary: 'unknown tool' }, result: { error: 'Unknown tool' }, sql: [] };
  const { value, sql } = await captureSql(async () => {
    try {
      const result = await t.run(args);
      const summary = 'error' in result ? String(result.error) : undefined;
      return { call: { tool: name, args, ok: !('error' in result), ms: Date.now() - t0, summary }, result };
    } catch (e) {
      console.error(new Date().toISOString(), `ai tool ${name}`, e);
      return { call: { tool: name, args, ok: false, ms: Date.now() - t0, summary: 'the query failed' }, result: { error: 'The query failed.' } as ToolResult };
    }
  });
  return { ...value, sql };
}

// ---------------------------------------------------------------- steering
const STEER = `${DB}.CEDARS_PROTO_AI_STEER`;
export const RUN_ID_RE = /^R-[0-9a-f]{16}$/;

export async function addSteer(user: string, runId: string, text: string) {
  await rows(
    `INSERT INTO ${STEER} (RUN_ID, USER_NAME, SEQ, BODY, CREATED_AT)
     SELECT ?, ?, COALESCE((SELECT MAX(SEQ) FROM ${STEER} WHERE RUN_ID = ?), 0) + 1, ?, CURRENT_TIMESTAMP()`,
    [runId, user, runId, text],
  );
}

/** New messages for the run, marked read. */
export async function takeSteers(user: string, runId: string | null): Promise<string[]> {
  if (!runId || !RUN_ID_RE.test(runId)) return [];
  const r = await rows(`SELECT SEQ, BODY FROM ${STEER} WHERE RUN_ID = ? AND USER_NAME = ? AND READ_AT IS NULL ORDER BY SEQ`, [runId, user]);
  if (!r.length) return [];
  await rows(`UPDATE ${STEER} SET READ_AT = CURRENT_TIMESTAMP() WHERE RUN_ID = ? AND USER_NAME = ? AND SEQ <= ?`, [runId, user, n(r[r.length - 1].SEQ)]);
  return r.map((x) => String(x.BODY));
}

/** The step's arguments, without empty values; a filter's v is a list, so a single value is unwrapped. */
export function stepArgs(a: unknown): Record<string, unknown> {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(a as Record<string, unknown>)) {
    if (v === null || v === undefined || v === '') continue;
    out[k] =
      k === 'filters' && Array.isArray(v)
        ? v.map((f) => {
            const x = f as { c?: unknown; op?: unknown; v?: unknown };
            const list = Array.isArray(x.v) ? x.v : [x.v];
            return { c: x.c, op: x.op, v: x.op === 'in' ? list : list[0] };
          })
        : v;
  }
  return out;
}

function pickLink(key: string, lastLink: Link | null): Link | null {
  if (key === 'last_tool') return lastLink;
  return PAGES[key] ?? null;
}

type TurnOpts = { user: string; runId: string | null; model: string; files: Attachment[] };

/** One assistant turn with the model. Throws when Cortex is unavailable, so the caller can use rules. */
async function modelTurn(q: string, history: Msg[], page: string, today: string, o: TurnOpts): Promise<Omit<Answer, 'ms'>> {
  const calls: ToolCall[] = [];
  const trace: TraceStep[] = [];
  const transcript: string[] = [];
  const steered: string[] = [];
  let lastLink: Link | null = null;
  const hist = history.slice(-8).map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.text.slice(0, 1500)}`).join('\n');
  const files = attachmentPrompt(o.files);
  for (let step = 0; step < MAX_STEPS; step++) {
    const t0 = Date.now();
    const more = await takeSteers(o.user, o.runId);
    steered.push(...more);
    const last = step === MAX_STEPS - 1;
    const prompt =
      system(page, today) +
      (hist ? `\n\nEarlier in this chat:\n${hist}` : '') +
      `\n\nQuestion: ${q}` +
      files +
      (steered.length ? `\n\nThe user added while you were working (newest last; follow these):\n${steered.map((x) => `- ${x}`).join('\n')}` : '') +
      (transcript.length ? `\n\nTool calls so far:\n${transcript.join('\n')}` : '') +
      (last ? '\n\nThis is the last step: answer now from what you have.' : '\n\nNext step: call a tool, or answer.');
    const s = await completeJson<Step>(prompt, STEP_SCHEMA, { maxTokens: 1500, model: o.model });
    const thinking = String(s.thinking ?? '').trim();
    if (s.action === 'answer' || last || !s.tool) {
      const text = String(s.answer ?? '').trim();
      if (!text) throw new Error('empty answer');
      trace.push({ step: step + 1, thinking, tool: null, steer: more.length ? more : undefined, ms: Date.now() - t0 });
      return { text, link: pickLink(String(s.link ?? ''), lastLink), tools: calls, by: 'model', model: o.model, trace, steered };
    }
    const args = stepArgs(s.args);
    const { call, result, sql } = await runTool(s.tool, args);
    calls.push(call);
    if (result.link) lastLink = result.link;
    const { link: _omit, ...shown } = result;
    void _omit;
    const res = clip(shown);
    transcript.push(`${step + 1}. ${s.tool}(${JSON.stringify(args)}) → ${res}`);
    trace.push({ step: step + 1, thinking, tool: s.tool, args, result: res.slice(0, 2000), sql, steer: more.length ? more : undefined, ms: Date.now() - t0 });
  }
  throw new Error('no answer');
}

// ---------------------------------------------------------------- rules (no model)
const m = (v: unknown) => usd(Number(v ?? 0));

/** Answers without the model, from the same tools, as the prototype's aiRule / brRule do. */
export async function rulesTurn(q: string): Promise<Omit<Answer, 'ms' | 'by' | 'model' | 'trace' | 'steered'>> {
  const t = q.toLowerCase();
  const pa = PAS.find((p) => new RegExp(`\\b${p.id.toLowerCase()}\\b`).test(t) || t.includes(p.short.toLowerCase()))?.id ?? null;
  const year = yearOf((t.match(/\b(20[2-3]\d)\b/) ?? [])[1]);
  const tools: ToolCall[] = [];
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await runTool(name, args);
    tools.push(r.call);
    return r.result;
  };

  if (/comment/.test(t)) {
    const e = await call('evaluation_overview', {});
    const open = (e.open_for_comment as { study: string; deliverable: string; closes: string }[]) ?? [];
    return {
      text: open.length
        ? `${e.open_count} deliverable${e.open_count === 1 ? ' is' : 's are'} open for public comment:\n${open.map((o) => `- ${o.deliverable}, ${o.study} (closes ${o.closes})`).join('\n')}`
        : 'Nothing is open for public comment right now.',
      link: PAGES.evaluation,
      tools,
    };
  }
  if (/due|deadline|next|happening|week|digest|brief|check|batch|load|recent|change|update/.test(t)) {
    const d = await call('platform_digest', {});
    const b = (d.claims_batches as { id: string; status: string; claims: number }[]) ?? [];
    const due = d.next_claims_due as { q: string; due: string } | null;
    const chk = d.build_checks as Record<string, number>;
    const act = (d.recent_activity as { when: string; what: string }[]) ?? [];
    return {
      text:
        `As of ${d.date}:\n` +
        `- Claims: ${b.filter((x) => x.status === 'loaded').map((x) => x.id).join(', ')} loaded${b.some((x) => x.status !== 'loaded') ? `; ${b.filter((x) => x.status !== 'loaded').map((x) => x.id).join(', ')} waiting` : ''}.\n` +
        (due ? `- Next claims due: ${due.q} on ${due.due}.\n` : '') +
        `- Build checks against the filed summaries: ${Object.entries(chk).map(([k, v]) => `${v} ${k.toLowerCase()}`).join(', ')}.\n` +
        `- ${d.open_for_comment_count} deliverable(s) open for comment.` +
        (act.length ? `\n- Latest change: ${act[0].what} (${act[0].when}).` : ''),
      link: PAGES.data,
      tools,
    };
  }
  if (/\bclaims?\b|climate zone|\bcz\s*\d|measure|heat pump|water heater|lighting|insulation|hvac|thermostat/.test(t) && !/portfolio|by pa\b/.test(t)) {
    const meta = await tableMeta('claims', null);
    const filters = ruleFilters(q, meta.cols);
    const by = filters.some((f) => f.c === 'MEASURE_GROUP' || f.c === 'MEASURE_DESCRIPTION') ? 'PA' : 'MEASURE_GROUP';
    const r = await call('explore_table', { table: 'claims', filters, group_by: by, value: 'TSB' });
    const g = (r.groups as { bars: { label: string; v: number }[] } | null)?.bars ?? [];
    return {
      text:
        `${n(r.matching_rows).toLocaleString('en-US')} loaded claims match${filters.length ? ` ${filters.map(filterText).join('; ')}` : ''}.` +
        (g.length ? ` TSB by ${by === 'PA' ? 'PA' : 'measure group'}:\n${g.slice(0, 6).map((b) => `- ${by === 'PA' ? paShort(b.label) : b.label}: ${m(b.v)}`).join('\n')}` : ''),
      link: (r.link as Link) ?? PAGES.data,
      tools,
    };
  }
  if (/evaluat|realiz|ex post|coverage|grr|ntg/.test(t)) {
    const e = await call('evaluation_overview', { year });
    return {
      text:
        `For ${e.year === 'All years' ? 'all years' : `PY${e.year}`}, evaluated TSB is ${m(e.evaluated_TSB)} against ${m(e.claimed_TSB)} claimed (realization rate ${e.realization_rate ?? '–'}). ` +
        `${e.note} Projects by status: ${Object.entries(e.projects_by_status as Record<string, number>).map(([k, v]) => `${v} ${k.toLowerCase()}`).join(', ')} (inferred from PDA postings).`,
      link: PAGES.evaluation,
      tools,
    };
  }
  const low = /(below|under|less than|<)\s*1(\.0)?\b|not cost.?effective/.test(t);
  if (low || (/program|budget|spent/.test(t) && !/portfolio|by pa|by sector|by segment/.test(t))) {
    const stop = new Set(['program', 'programs', 'budget', 'which', 'what', 'about', 'spent', 'spending', 'their', 'below', 'under', 'there', 'show', 'have', 'with']);
    let r: ToolResult | null = null;
    if (!low)
      for (const w of t.replace(/[^a-z0-9 ]/g, ' ').split(' ').filter((x) => x.length > 4 && !stop.has(x) && !/^20\d\d$/.test(x))) {
        const x = await call('find_programs', { query: w, pa, year });
        if (n(x.count)) {
          r = x;
          break;
        }
      }
    r = r ?? (await call('find_programs', { pa, year, trc_below: low ? 1 : undefined }));
    const ps = (r.programs as { name: string; pa: string; TSB: number; spent: number; budget: number | null; TRC: number | null }[]) ?? [];
    if (!ps.length) return { text: low ? `No programs${pa ? ` for ${paShort(pa)}` : ''} have a TRC below 1 in PY${r.year}.` : 'I could not find a matching program.', link: PAGES.programs, tools };
    return {
      text:
        `${r.count} program${n(r.count) === 1 ? '' : 's'}${low ? ' with a TRC below 1' : ''}${pa ? ` for ${paShort(pa)}` : ''} in PY${r.year}${n(r.count) > 5 ? ', largest TSB first' : ''}:\n` +
        ps.slice(0, 5).map((p) => `- ${p.name} (${p.pa}): TSB ${m(p.TSB)}, spent ${m(p.spent)}${p.budget ? ` of ${m(p.budget)}` : ''}, TRC ${p.TRC ?? '–'}`).join('\n'),
      link: PAGES.programs,
      tools,
    };
  }
  const by = /sector/.test(t) ? 'Sector' : /segment/.test(t) ? 'Segment' : /measure/.test(t) ? 'Measure type' : /program/.test(t) ? 'Program' : /year/.test(t) ? 'Year' : 'PA';
  const s = await call('portfolio_summary', { pa, year, view: /evaluated/.test(t) ? 'evaluated' : 'filed', by });
  const sc = s.scope as { pa: string; year: string | number; values: string };
  const g = (s.groups as { name: string; TSB: number; TRC: number | null }[]) ?? [];
  return {
    text:
      `${sc.pa}, ${typeof sc.year === 'number' ? `PY${sc.year}` : 'all years'} (${sc.values}): TSB ${m(s.TSB)}, spending ${m(s.spending)}, TRC ${s.TRC ?? '–'}, PAC ${s.PAC ?? '–'}. By ${by.toLowerCase()}:\n` +
      g.slice(0, 5).map((x) => `- ${x.name}: TSB ${m(x.TSB)}, TRC ${x.TRC ?? '–'}`).join('\n'),
    link: PAGES.home,
    tools,
  };
}

/** Answer a question: the model loop, or the rules when Cortex is unavailable. */
export async function answer(
  q: string,
  history: Msg[],
  page: string,
  o: { user: string; runId?: string | null; model?: string; files?: Attachment[] } = { user: '' },
): Promise<Answer> {
  const t0 = Date.now();
  const today = (await rows<{ T: string }>(`SELECT TO_VARCHAR(CURRENT_DATE(), 'YYYY-MM-DD') T`))[0]?.T ?? '';
  const opts: TurnOpts = { user: o.user, runId: o.runId ?? null, model: modelOf(o.model), files: o.files ?? [] };
  try {
    const a = await modelTurn(q, history, page, today, opts);
    return { ...a, ms: Date.now() - t0 };
  } catch (e) {
    console.error(new Date().toISOString(), 'ai agent: model turn failed, using rules', e);
    const { value: r, sql } = await captureSql(() => rulesTurn(q));
    const trace: TraceStep[] = [{ step: 1, thinking: 'Cortex was unavailable, so built-in rules matched the question to a tool.', tool: r.tools[0]?.tool ?? null, sql, ms: Date.now() - t0 }];
    return { ...r, by: 'rules', model: null, ms: Date.now() - t0, trace, steered: [] };
  }
}

// ---------------------------------------------------------------- chats
const C = { chat: `${DB}.CEDARS_PROTO_AI_CHAT`, msg: `${DB}.CEDARS_PROTO_AI_MESSAGE` } as const;
export const CHAT_ID_RE = /^CH-[0-9a-f]{12}$/;
const TS = (c: string) => `TO_VARCHAR(${c}, 'YYYY-MM-DD"T"HH24:MI:SSTZH:TZM')`;

export type ChatRow = { id: string; title: string; page: string; created: string; updated: string; questions: number; preview: string | null };
/** An attachment as kept with a message: without its text. */
export type AttachmentInfo = Omit<Attachment, 'text'>;
export type ChatMessage = {
  seq: number;
  role: 'user' | 'assistant';
  text: string;
  link: Link | null;
  tools: ToolCall[];
  by: string | null;
  at: string;
  model: string | null;
  attachments: AttachmentInfo[];
  trace: TraceStep[];
  /** A message sent while the previous answer was being worked on. */
  steer: boolean;
};

export async function listChats(user: string, q: string): Promise<ChatRow[]> {
  const like = q ? `%${q.replace(/[\\%_]/g, (x) => `\\${x}`)}%` : '';
  const r = await rows(
    `WITH m AS (
       SELECT CHAT_ID, COUNT_IF(ROLE = 'user') NQ, MAX_BY(IFF(ROLE = 'assistant', LEFT(BODY, 160), NULL), IFF(ROLE = 'assistant', SEQ, NULL)) PREVIEW,
              BOOLOR_AGG(? <> '' AND BODY ILIKE ?) HIT
         FROM ${C.msg} GROUP BY CHAT_ID
     )
     SELECT c.CHAT_ID, c.TITLE, c.PAGE, ${TS('c.CREATED_AT')} CREATED, ${TS('c.UPDATED_AT')} UPDATED, COALESCE(m.NQ, 0) NQ, m.PREVIEW
       FROM ${C.chat} c LEFT JOIN m ON m.CHAT_ID = c.CHAT_ID
      WHERE c.USER_NAME = ? AND c.DELETED_AT IS NULL AND (? = '' OR c.TITLE ILIKE ? OR COALESCE(m.HIT, FALSE))
      ORDER BY c.UPDATED_AT DESC LIMIT 100`,
    [like, like, user, like, like],
  );
  return r.map((x) => ({ id: String(x.CHAT_ID), title: String(x.TITLE), page: String(x.PAGE ?? '/'), created: String(x.CREATED), updated: String(x.UPDATED), questions: n(x.NQ), preview: x.PREVIEW ? String(x.PREVIEW) : null }));
}

export async function getChat(user: string, id: string): Promise<{ chat: ChatRow; messages: ChatMessage[] } | null> {
  if (!CHAT_ID_RE.test(id)) return null;
  const list = await rows(
    `SELECT CHAT_ID, TITLE, PAGE, ${TS('CREATED_AT')} CREATED, ${TS('UPDATED_AT')} UPDATED FROM ${C.chat} WHERE CHAT_ID = ? AND USER_NAME = ? AND DELETED_AT IS NULL`,
    [id, user],
  );
  if (!list.length) return null;
  const m = await rows(
    `SELECT SEQ, ROLE, BODY, TO_VARCHAR(LINK) LINK, TO_VARCHAR(TOOLS) TOOLS, ANSWERED_BY, MODEL, ${TS('CREATED_AT')} AT,
            TO_VARCHAR(ATTACHMENTS) ATT, TO_VARCHAR(TRACE) TRACE
       FROM ${C.msg} WHERE CHAT_ID = ? ORDER BY SEQ`,
    [id],
  );
  const c = list[0];
  const parse = <T,>(s: unknown, d: T): T => {
    try {
      return s ? (JSON.parse(String(s)) as T) : d;
    } catch {
      return d;
    }
  };
  return {
    chat: { id, title: String(c.TITLE), page: String(c.PAGE ?? '/'), created: String(c.CREATED), updated: String(c.UPDATED), questions: m.filter((x) => x.ROLE === 'user').length, preview: null },
    messages: m.map((x) => ({
      seq: n(x.SEQ),
      role: x.ROLE === 'user' ? 'user' : 'assistant',
      text: String(x.BODY ?? ''),
      link: parse<Link | null>(x.LINK, null),
      tools: parse<ToolCall[]>(x.TOOLS, []),
      by: x.ANSWERED_BY ? String(x.ANSWERED_BY) : null,
      at: String(x.AT),
      model: x.MODEL ? String(x.MODEL) : null,
      // The files' text stays on the server; the client gets the info.
      attachments: parse<Attachment[]>(x.ATT, []).map(({ text: _t, ...info }) => (void _t, info)),
      trace: x.ROLE === 'user' ? [] : parse<TraceStep[]>(x.TRACE, []),
      steer: x.ROLE === 'user' && parse<{ steer?: boolean }>(x.TRACE, {}).steer === true,
    })),
  };
}

export async function createChat(user: string, title: string, page: string): Promise<string> {
  const id = `CH-${randomBytes(6).toString('hex')}`;
  await rows(
    `INSERT INTO ${C.chat} (CHAT_ID, USER_NAME, TITLE, PAGE, CREATED_AT, UPDATED_AT) SELECT ?, ?, ?, ?, CURRENT_TIMESTAMP(), CURRENT_TIMESTAMP()`,
    [id, user, title.length > 70 ? `${title.slice(0, 67)}…` : title, page],
  );
  return id;
}

/**
 * Save a turn: the question (with its attachments, text included so
 * follow-ups can use it), each message sent while it was answered, and the
 * answer with its trace.
 */
export async function addMessages(id: string, q: string, a: Answer, files: Attachment[] = []) {
  const user: [string, string | null, string | null][] = [
    [q, files.length ? JSON.stringify(files) : null, null],
    ...a.steered.map((t) => [t, null, JSON.stringify({ steer: true })] as [string, null, string]),
  ];
  const [m] = await rows<{ M: number }>(`SELECT COALESCE(MAX(SEQ), 0) AS M FROM ${C.msg} WHERE CHAT_ID = ?`, [id]);
  const base = n(m?.M);
  const sel: string[] = [];
  const binds: (string | number)[] = [];
  user.forEach(([body, att, trace], i) => {
    sel.push(`SELECT ?, ?, 'user', ?, NULL, NULL, NULL, NULL, NULL, CURRENT_TIMESTAMP(), PARSE_JSON(?), PARSE_JSON(?)`);
    binds.push(id, base + i + 1, body, att ?? 'null', trace ?? 'null');
  });
  sel.push(`SELECT ?, ?, 'assistant', ?, PARSE_JSON(?), PARSE_JSON(?), ?, ?, ?, CURRENT_TIMESTAMP(), NULL, PARSE_JSON(?)`);
  binds.push(id, base + user.length + 1, a.text, JSON.stringify(a.link), JSON.stringify(a.tools), a.by, a.model ?? '', a.ms, JSON.stringify(a.trace));
  await rows(
    `INSERT INTO ${C.msg} (CHAT_ID, SEQ, ROLE, BODY, LINK, TOOLS, ANSWERED_BY, MODEL, MS, CREATED_AT, ATTACHMENTS, TRACE)
     ${sel.join('\n     UNION ALL\n     ')}`,
    binds,
  );
  await rows(`UPDATE ${C.chat} SET UPDATED_AT = CURRENT_TIMESTAMP() WHERE CHAT_ID = ?`, [id]);
}

/** Text of the files attached earlier in a chat, for follow-ups (newest first, a few). */
export async function chatFiles(id: string): Promise<Attachment[]> {
  const r = await rows(`SELECT TO_VARCHAR(ATTACHMENTS) A FROM ${C.msg} WHERE CHAT_ID = ? AND ATTACHMENTS IS NOT NULL ORDER BY SEQ DESC LIMIT 3`, [id]);
  return r.flatMap((x) => {
    try {
      return JSON.parse(String(x.A)) as Attachment[];
    } catch {
      return [];
    }
  });
}

export async function renameChat(user: string, id: string, title: string): Promise<boolean> {
  if (!CHAT_ID_RE.test(id)) return false;
  const r = await rows<{ 'number of rows updated': string }>(`UPDATE ${C.chat} SET TITLE = ? WHERE CHAT_ID = ? AND USER_NAME = ? AND DELETED_AT IS NULL`, [title.slice(0, 70), id, user]);
  return n(Object.values(r[0] ?? {})[0]) > 0;
}

export async function deleteChat(user: string, id: string): Promise<boolean> {
  if (!CHAT_ID_RE.test(id)) return false;
  const r = await rows(`UPDATE ${C.chat} SET DELETED_AT = CURRENT_TIMESTAMP() WHERE CHAT_ID = ? AND USER_NAME = ? AND DELETED_AT IS NULL`, [id, user]);
  return n(Object.values(r[0] ?? {})[0]) > 0;
}

