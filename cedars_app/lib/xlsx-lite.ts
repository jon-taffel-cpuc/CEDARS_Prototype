/**
 * Minimal .xlsx reader for server code: unzips the workbook with node:zlib and
 * reads cell values (cached formula results, shared and inline strings) from
 * the sheets you ask for. Enough to read a filed appendix; it does not handle
 * dates, styles, or zip64 archives.
 */

import { inflateRawSync } from 'node:zlib';

export type Cell = string | number | boolean | null;
export type Rows = Cell[][];

/** File name -> bytes, for every entry in a zip archive. */
export function unzip(buf: Buffer): Map<string, Buffer> {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not an .xlsx file (no zip directory found).');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, Buffer>();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Damaged .xlsx file (bad zip directory).');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + csize);
    if (method === 0) out.set(name, data);
    else if (method === 8) out.set(name, inflateRawSync(data));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function xmlText(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) =>
    e[0] === '#'
      ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
      : ENT[e.toLowerCase()],
  );
}

/** Text of every <t> in a fragment (rich text runs joined), skipping phonetic runs. */
function tText(frag: string): string {
  let s = '';
  for (const m of frag.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) s += xmlText(m[1]);
  return s;
}

/** 'AB12' -> [11, 27] (0-based row, column). */
function ref(r: string): [number, number] {
  const m = /^([A-Z]+)(\d+)$/.exec(r);
  if (!m) return [-1, -1];
  let c = 0;
  for (const ch of m[1]) c = c * 26 + (ch.charCodeAt(0) - 64);
  return [Number(m[2]) - 1, c - 1];
}

export class Workbook {
  readonly sheetNames: string[];
  private paths = new Map<string, string>();
  private shared: string[] = [];
  private cache = new Map<string, Rows>();

  constructor(private files: Map<string, Buffer>) {
    const wb = files.get('xl/workbook.xml')?.toString('utf8');
    if (!wb) throw new Error('Not an Excel workbook (xl/workbook.xml is missing).');
    const rels = files.get('xl/_rels/workbook.xml.rels')?.toString('utf8') ?? '';
    const target = new Map<string, string>();
    for (const m of rels.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
      const id = /\bId="([^"]+)"/.exec(m[1])?.[1];
      const t = /\bTarget="([^"]+)"/.exec(m[1])?.[1];
      if (id && t) target.set(id, t.startsWith('/') ? t.slice(1) : `xl/${t}`);
    }
    this.sheetNames = [];
    for (const m of wb.matchAll(/<sheet\b([^>]*)\/?>/g)) {
      const name = xmlText(/\bname="([^"]*)"/.exec(m[1])?.[1] ?? '');
      const rid = /\br:id="([^"]+)"/.exec(m[1])?.[1] ?? /\bid="([^"]+)"/.exec(m[1])?.[1];
      const path = rid ? target.get(rid) : undefined;
      if (path) {
        this.sheetNames.push(name);
        this.paths.set(name, path);
      }
    }
    const ss = files.get('xl/sharedStrings.xml')?.toString('utf8');
    if (ss) for (const m of ss.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) this.shared.push(tText(m[1]));
  }

  static from(buf: Buffer) {
    return new Workbook(unzip(buf));
  }

  /** First sheet whose trimmed name starts with `prefix`. */
  find(prefix: string): string | undefined {
    return this.sheetNames.find((n) => n.trim().startsWith(prefix));
  }

  /** Cell values as rows x columns, 0-based, like openpyxl's values_only. */
  rows(name: string): Rows {
    const hit = this.cache.get(name);
    if (hit) return hit;
    const path = this.paths.get(name);
    const xml = path ? this.files.get(path)?.toString('utf8') : undefined;
    if (!xml) throw new Error(`Sheet "${name}" not found.`);
    const out: Rows = [];
    for (const m of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = m[1];
      const body = m[2] ?? '';
      const r = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
      if (!r) continue;
      const [ri, ci] = ref(r);
      const t = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? 'n';
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let val: Cell = null;
      if (t === 's') val = v === undefined ? null : (this.shared[Number(v)] ?? null);
      else if (t === 'inlineStr') val = tText(body);
      else if (t === 'str' || t === 'e') val = v === undefined ? null : xmlText(v);
      else if (t === 'b') val = v === '1';
      else if (v !== undefined && v !== '') val = Number(v);
      if (val === null || val === '') continue;
      (out[ri] ??= [])[ci] = val;
    }
    for (let i = 0; i < out.length; i++) out[i] ??= [];
    this.cache.set(name, out);
    return out;
  }
}
