import { readFileSync, readdirSync } from 'fs';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/snowflake', () => ({ snowflake: { query: vi.fn() }, asCaller: vi.fn() }));

import { API_GROUPS, CET_REQUEST, EXAMPLES, ROLES, ROUTINES, TOC, VIEWS } from '@/lib/api-docs';
import { COST_FIELDS } from '@/lib/cet';
import { ACCS, IOUS, MAX_PRIOR, MAX_ROWS } from '@/lib/cet-server';
import { CATALOG, ENTRY } from '@/lib/dx-catalog';

const root = path.resolve(__dirname, '../..');
const sql = readdirSync(path.join(root, 'sql'))
  .filter((f) => f.endsWith('.sql'))
  .map((f) => readFileSync(path.join(root, 'sql', f), 'utf8'))
  .join('\n');
const cetServer = readFileSync(path.join(root, 'lib/cet-server.ts'), 'utf8');

/** Objects this repo creates, plus the ReCET (EEOPS_*) objects the app reads. */
const known = (name: string) =>
  new RegExp(`CREATE (OR REPLACE )?(SECURE )?(TABLE|VIEW|PROCEDURE|STAGE)( IF NOT EXISTS)? CPUC_ED_DB\\.ENERGY_EFFICIENCY\\.${name}\\b`, 'i').test(sql) ||
  (name.startsWith('EEOPS_') && cetServer.includes(name));

describe('API docs: data model', () => {
  it('names every view once, with a _V1 suffix and a known group', () => {
    const names = VIEWS.map((v) => v.name);
    expect(new Set(names).size).toBe(names.length);
    for (const v of VIEWS) {
      expect(v.name).toMatch(/^[A-Z][A-Z0-9_]*_V1$/);
      expect(API_GROUPS).toContain(v.group);
      expect(v.keys.length).toBeGreaterThan(0);
      expect(v.sources.length).toBeGreaterThan(0);
    }
  });

  it('builds every view on an object that exists today', () => {
    const missing = VIEWS.flatMap((v) => v.sources.filter((s) => !known(s)).map((s) => `${v.name} ← ${s}`));
    expect(missing).toEqual([]);
  });

  it('points live columns at real Data Explorer entries in the same group', () => {
    for (const v of VIEWS.filter((x) => x.catalogKey)) {
      const e = ENTRY.get(v.catalogKey as string);
      expect(e, v.name).toBeDefined();
      expect(e?.group).toBe(v.group);
    }
  });

  it('covers every Data Explorer entry except the sample-day avoided costs', () => {
    const covered = new Set(VIEWS.map((v) => v.catalogKey));
    expect(CATALOG.filter((e) => !covered.has(e.key)).map((e) => e.key)).toEqual(['acc_day']);
  });

  it('only joins to views it documents', () => {
    const names = new Set(VIEWS.map((v) => v.name));
    for (const v of VIEWS) for (const j of v.joins) expect(names.has(j.split('→')[1].trim().split(' ')[0]), `${v.name}: ${j}`).toBe(true);
  });

  it('labels zTRM as a placeholder', () => {
    const z = VIEWS.find((v) => v.name === 'ZTRM_MEASURES_V1');
    expect(z?.placeholder).toBe(true);
    expect(z?.note).toMatch(/placeholder/i);
  });
});

describe('API docs: routines and roles', () => {
  it('gives every routine a documented role', () => {
    const roles = new Set(ROLES.map((r) => r.name));
    for (const r of ROUTINES) expect(roles.has(r.role), r.name).toBe(true);
  });

  it('matches the CET sandbox limits and choices', () => {
    const rule = (f: string) => CET_REQUEST.find((x) => x.field === f)?.rule ?? '';
    const type = (f: string) => CET_REQUEST.find((x) => x.field === f)?.type ?? '';
    expect(rule('claims')).toContain(`1–${MAX_ROWS}`);
    expect(rule('include_prior')).toContain(MAX_PRIOR.toLocaleString('en-US'));
    for (const a of ACCS) expect(type('acc')).toContain(`'${a}'`);
    for (const t of IOUS) expect(type('territory')).toContain(`'${t}'`);
    expect(rule('costs')).toContain(`${COST_FIELDS.length} ReCET ProgramCost fields`);
  });
});

describe('API docs: examples', () => {
  it('has labelled, non-empty snippets with unique tabs', () => {
    for (const e of EXAMPLES) {
      expect(e.snippets.length).toBeGreaterThan(0);
      expect(new Set(e.snippets.map((s) => s.tab)).size).toBe(e.snippets.length);
      for (const s of e.snippets) expect(s.code.trim().length, `${e.id}/${s.tab}`).toBeGreaterThan(0);
    }
  });

  it('only uses views and routines the page documents', () => {
    const names = new Set([...VIEWS.map((v) => v.name), ...ROUTINES.map((r) => r.name), 'CET_WORKER']);
    for (const e of EXAMPLES)
      for (const s of e.snippets) {
        for (const m of s.code.matchAll(/\b[A-Z][A-Z0-9_]*_V1\b/g)) expect(names.has(m[0]), `${e.id}/${s.tab}: ${m[0]}`).toBe(true);
        for (const m of s.code.matchAll(/\bCALL ([A-Z_]+)\(/g)) expect(names.has(m[1]), `${e.id}/${s.tab}: ${m[1]}`).toBe(true);
      }
  });

  it('runs the CET example on a valid request', () => {
    const run = EXAMPLES.find((e) => e.id === 'run');
    const sqlTab = run?.snippets.find((s) => s.lang === 'sql')?.code ?? '';
    const body = sqlTab.slice(sqlTab.indexOf('$$') + 2, sqlTab.lastIndexOf('$$'));
    const req = JSON.parse(body);
    expect(ACCS).toContain(req.acc);
    expect(IOUS).toContain(req.territory);
    for (const k of Object.keys(req.costs)) expect(COST_FIELDS as readonly string[]).toContain(k);
    for (const c of req.claims) {
      expect(c.ClaimYearQuarter).toMatch(/^\d{4}Q[1-4]$/);
      expect(c.NumUnits).toBeGreaterThan(0);
      expect(c.E3ClimateZone).toMatch(/^CZ\d{2}$/);
    }
  });

  it('has a section for every table of contents entry', () => {
    const view = readFileSync(path.join(root, 'components/api-docs/api-docs-view.tsx'), 'utf8');
    for (const t of TOC) expect(view).toContain(`id="${t.id}"`);
  });
});
