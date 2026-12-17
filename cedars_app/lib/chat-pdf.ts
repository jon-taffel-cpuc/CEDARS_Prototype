/**
 * A chat as a PDF, with no dependencies: the standard Helvetica and Courier
 * fonts (WinAnsi), wrapped lines, page breaks, a running footer. Three
 * levels of detail:
 *   chat      questions and answers
 *   thinking  plus each step's reasoning note, the tool called, and messages
 *             sent while the assistant worked
 *   code      plus each tool's arguments, result excerpt and the SQL it ran
 * Server only.
 */

import type { ChatMessage, ChatRow, TraceStep } from '@/lib/ai-agent';

export type ExportMode = 'chat' | 'thinking' | 'code';

const PAGE_W = 612, PAGE_H = 792, M = 54, BOTTOM = 60;
const WIDTH = PAGE_W - 2 * M;

type Font = 'F1' | 'F2' | 'F3' | 'F4'; // Helvetica, -Bold, -Oblique, Courier
type Rgb = [number, number, number];
type Line = { text: string; font: Font; size: number; color: Rgb; indent: number; gap: number; shade?: Rgb; bar?: Rgb };

const NAVY: Rgb = [0.11, 0.2, 0.36], TEAL: Rgb = [0.05, 0.45, 0.47], INK: Rgb = [0.12, 0.13, 0.15], GREY: Rgb = [0.42, 0.45, 0.5];
const CODE_BG: Rgb = [0.95, 0.96, 0.97], THINK_BAR: Rgb = [0.78, 0.66, 0.36];

// Helvetica advance widths (1/1000 em), ASCII 32..126, from the standard AFM.
const HW = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584,
  584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278,
  278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500,
  500, 334, 260, 334, 584,
];

/** To WinAnsi: common typographic characters mapped, anything else outside Latin-1 as "?". */
function ansi(s: string): string {
  return s
    .replace(/[\u2018\u2019\u2032]/g, "'")
    .replace(/[\u201c\u201d\u2033]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u2192/g, '->')
    .replace(/\u00a0/g, ' ')
    .replace(/\t/g, '    ')
    .replace(/[^\n\u0020-\u007e\u00a1-\u00ff\u2022]/g, '?');
}

function width(s: string, font: Font, size: number): number {
  if (font === 'F4') return s.length * 0.6 * size;
  let w = 0;
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    w += c === 0x2022 ? 350 : c >= 32 && c <= 126 ? HW[c - 32] : 556;
  }
  return (w / 1000) * size * (font === 'F2' ? 1.06 : 1);
}

function wrap(text: string, font: Font, size: number, max: number): string[] {
  const out: string[] = [];
  for (const para of ansi(text).split('\n')) {
    if (font === 'F4') {
      // Code: hard-wrap at the column limit, keep leading spaces.
      const cols = Math.max(20, Math.floor(max / (0.6 * size)));
      if (!para.length) out.push('');
      for (let i = 0; i < para.length; i += cols) out.push(para.slice(i, i + cols));
      continue;
    }
    const words = para.split(/(\s+)/);
    let line = '';
    for (const w of words) {
      const next = line + w;
      if (width(next, font, size) <= max || !line.trim()) {
        line = next;
        // A single word longer than the line: break it.
        while (width(line, font, size) > max && line.length > 1) {
          let k = line.length - 1;
          while (k > 1 && width(line.slice(0, k), font, size) > max) k--;
          out.push(line.slice(0, k));
          line = line.slice(k);
        }
      } else {
        out.push(line.trimEnd());
        line = w.trimStart();
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}

/** Answer markdown as the app shows it: **bold** dropped to plain, "- " bullets as "•". */
const plain = (s: string) =>
  s
    .split('\n')
    .map((l) => l.replace(/^\s*[-•*]\s+/, '\u2022 ').replace(/^#+\s*/, '').replace(/\*\*([^*]+)\*\*/g, '$1'))
    .join('\n');

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Los_Angeles' });
};

const TOOL_LABEL: Record<string, string> = {
  portfolio_summary: 'Portfolio summary',
  find_programs: 'Find programs',
  evaluation_overview: 'Evaluation overview',
  platform_digest: 'Platform digest',
  explore_table: 'Data Explorer table',
};

export function chatPdf(c: { chat: ChatRow; messages: ChatMessage[] }, mode: ExportMode, user: string): Buffer {
  const L: Line[] = [];
  const add = (text: string, o: Partial<Omit<Line, 'text'>> = {}) => {
    const font = o.font ?? 'F1', size = o.size ?? 10.5, indent = o.indent ?? 0;
    const parts = wrap(text, font, size, WIDTH - indent - (o.shade || o.bar ? 12 : 0));
    parts.forEach((t, i) => L.push({ text: t, font, size, color: o.color ?? INK, indent, gap: i === 0 ? (o.gap ?? 0) : 0, shade: o.shade, bar: o.bar }));
  };
  const space = (h: number) => L.push({ text: '', font: 'F1', size: h, color: INK, indent: 0, gap: 0 });

  add(c.chat.title, { font: 'F2', size: 17, color: NAVY });
  add(
    `CEDARS Rebuilt AI chat · ${user} · started ${when(c.chat.created)} · exported ${when(new Date().toISOString())}`,
    { size: 9, color: GREY, gap: 4 },
  );
  add(
    mode === 'chat' ? 'Contents: the conversation only.' : mode === 'thinking' ? 'Contents: the conversation and the assistant\'s reasoning at each step.' : 'Contents: the conversation, the assistant\'s reasoning, its tool calls and the SQL they ran.',
    { size: 9, color: GREY },
  );
  space(14);

  const trace = (t: TraceStep[]) => {
    if (!t.length) return;
    add('Under the hood', { font: 'F2', size: 9.5, color: THINK_BAR, gap: 6, indent: 14 });
    for (const s of t) {
      const head = `Step ${s.step}${s.tool ? ` · ${TOOL_LABEL[s.tool] ?? s.tool}` : ' · answer'} · ${(s.ms / 1000).toFixed(1)} s`;
      add(head, { font: 'F2', size: 9, color: GREY, gap: 3, indent: 14, bar: THINK_BAR });
      if (s.steer?.length) add(`Read new messages: ${s.steer.map((x) => `"${x}"`).join(', ')}`, { font: 'F3', size: 9, color: GREY, indent: 14, bar: THINK_BAR });
      if (s.thinking) add(s.thinking, { font: 'F3', size: 9.5, color: INK, indent: 14, bar: THINK_BAR });
      if (mode === 'code' && s.tool) {
        add(`${s.tool}(${JSON.stringify(s.args ?? {})})`, { font: 'F4', size: 8, indent: 14, shade: CODE_BG, gap: 3 });
        for (const q of s.sql ?? []) {
          add(`-- SQL · ${q.rows.toLocaleString('en-US')} row${q.rows === 1 ? '' : 's'} · ${q.ms} ms${q.binds.length ? ` · binds ${JSON.stringify(q.binds)}` : ''}`, { font: 'F4', size: 7.5, color: GREY, indent: 14, shade: CODE_BG, gap: 3 });
          add(q.sql, { font: 'F4', size: 7.5, indent: 14, shade: CODE_BG });
        }
        if (s.result) add(`-> ${s.result.slice(0, 1200)}${s.result.length > 1200 ? ' ...' : ''}`, { font: 'F4', size: 7.5, color: GREY, indent: 14, shade: CODE_BG, gap: 3 });
      }
    }
  };

  for (const m of c.messages) {
    if (m.role === 'user') {
      add(`${m.steer ? 'You, while it was answering' : 'You'} · ${when(m.at)}`, { font: 'F2', size: 9.5, color: NAVY, gap: 8 });
      add(m.text, { size: 10.5, gap: 2 });
      for (const a of m.attachments) add(`Attached: ${a.name} (${a.type || 'file'}, ${Math.max(1, Math.round(a.size / 1024)).toLocaleString('en-US')} KB, read as ${a.read})`, { font: 'F3', size: 9, color: GREY, gap: 2 });
    } else {
      add(`CEDARS AI${m.model ? ` (${m.model})` : m.by === 'rules' ? ' (built-in rules)' : ''} · ${when(m.at)}`, { font: 'F2', size: 9.5, color: TEAL, gap: 8 });
      if (mode !== 'chat') trace(m.trace.length ? m.trace : m.tools.map((t, i) => ({ step: i + 1, thinking: '', tool: t.tool, args: t.args, ms: t.ms })));
      add(plain(m.text), { size: 10.5, gap: mode === 'chat' ? 2 : 6 });
      if (m.link) add(`Link in the app: ${m.link.label} (${m.link.href})`, { size: 9, color: GREY, gap: 2 });
    }
  }

  // ------------------------------------------------------------ layout
  const pages: string[] = [];
  let ops: string[] = [];
  let y = PAGE_H - M;
  const lead = (l: Line) => l.size * (l.font === 'F4' ? 1.25 : 1.35);
  const flush = () => {
    pages.push(ops.join('\n'));
    ops = [];
    y = PAGE_H - M;
  };
  for (const l of L) {
    const h = lead(l) + l.gap;
    if (y - h < BOTTOM) flush();
    y -= h;
    const x = M + l.indent + (l.shade || l.bar ? 10 : 0);
    if (l.shade) ops.push(`${l.shade.join(' ')} rg ${M + l.indent} ${(y - l.size * 0.3).toFixed(2)} ${WIDTH - l.indent} ${lead(l).toFixed(2)} re f`);
    if (l.bar) ops.push(`${l.bar.join(' ')} rg ${M + l.indent} ${(y - l.size * 0.3).toFixed(2)} 2 ${lead(l).toFixed(2)} re f`);
    if (l.text) ops.push(`BT /${l.font} ${l.size} Tf ${l.color.join(' ')} rg ${x.toFixed(2)} ${y.toFixed(2)} Td (${esc(l.text)}) Tj ET`);
  }
  flush();

  // ------------------------------------------------------------ objects
  const objs: string[] = [];
  const obj = (s: string) => (objs.push(s), objs.length);
  const catalog = obj('');
  const pagesObj = obj('');
  const fonts = [
    obj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'),
    obj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'),
    obj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>'),
    obj('<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>'),
  ];
  const res = `<< /Font << /F1 ${fonts[0]} 0 R /F2 ${fonts[1]} 0 R /F3 ${fonts[2]} 0 R /F4 ${fonts[3]} 0 R >> >>`;
  const kids: number[] = [];
  pages.forEach((body, i) => {
    const foot = `BT /F1 8 Tf ${GREY.join(' ')} rg ${M} 30 Td (${esc(ansi(`${c.chat.title.slice(0, 80)} · page ${i + 1} of ${pages.length}`))}) Tj ET`;
    const stream = `${body}\n${foot}`;
    const content = obj(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
    kids.push(obj(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources ${res} /Contents ${content} 0 R >>`));
  });
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  const info = obj(`<< /Title (${esc(ansi(c.chat.title))}) /Producer (CEDARS Rebuilt) >>`);

  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  // The bullet is U+2022 in the source text; WinAnsi has it at 0x95.
  return Buffer.from(out.replace(/\u2022/g, '\x95'), 'latin1');
}
