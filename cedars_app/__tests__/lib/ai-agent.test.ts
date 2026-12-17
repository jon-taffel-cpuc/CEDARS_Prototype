import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('../../lib/snowflake', () => ({ snowflake: { query: mocks.query }, asCaller: vi.fn() }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));

import { paOf, TOOLS, yearOf } from '@/lib/ai-tools';
import { answer, CHAT_ID_RE, stepArgs } from '@/lib/ai-agent';
import { aiFilter } from '@/lib/dx-ai';
import { pageName } from '@/lib/ai-pages';
import { structuredOf } from '@/lib/ai';

describe('tool arguments', () => {
  it('reads PAs by code or name', () => {
    expect(paOf('PG&E')).toBe('PGE');
    expect(paOf('pge')).toBe('PGE');
    expect(paOf('SoCalGas')).toBe('SCG');
    expect(paOf('3C-REN')).toBe('TCR');
    expect(paOf('All')).toBeNull();
    expect(paOf('Acme')).toBeNull();
  });

  it('reads program years', () => {
    expect(yearOf('2025')).toBe(2025);
    expect(yearOf('PY2024')).toBe(2024);
    expect(yearOf('All')).toBeNull();
    expect(yearOf(1999)).toBeNull();
  });

  it('describes every tool with arguments', () => {
    expect(TOOLS.map((t) => t.name)).toEqual(['portfolio_summary', 'find_programs', 'evaluation_overview', 'platform_digest', 'explore_table']);
    for (const t of TOOLS) expect(t.args.startsWith('{')).toBe(true);
  });

  it('reads structured output from AI_COMPLETE details', () => {
    expect(structuredOf(JSON.stringify({ structured_output: [{ raw_message: { a: 1 }, type: 'json' }] }))).toEqual({ a: 1 });
    expect(structuredOf(JSON.stringify({ structured_output: [{ raw_message: '{"a":2}' }] }))).toEqual({ a: 2 });
    expect(structuredOf(JSON.stringify({ structured_output: [] }))).toBeNull();
    expect(structuredOf(null)).toBeNull();
  });

  it('cleans model step arguments', () => {
    expect(stepArgs({ pa: 'PGE', year: '', filters: [{ c: 'PA', op: 'eq', v: ['SCE'] }, { c: 'CLIMATE_ZONE', op: 'in', v: ['10', '11'] }] })).toEqual({
      pa: 'PGE',
      filters: [{ c: 'PA', op: 'eq', v: 'SCE' }, { c: 'CLIMATE_ZONE', op: 'in', v: ['10', '11'] }],
    });
    expect(stepArgs('nope')).toEqual({});
  });

  it('names pages and checks chat ids', () => {
    expect(pageName('/data')).toBe('Data Explorer');
    expect(pageName('/evaluation/x')).toBe('Evaluation');
    expect(pageName('/nope')).toBe('Home');
    expect(CHAT_ID_RE.test('CH-0123456789ab')).toBe(true);
    expect(CHAT_ID_RE.test("CH-1' OR 1=1")).toBe(false);
  });
});

describe('without Cortex', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('the AI filter falls back to phrase rules on the table columns', async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('AI_COMPLETE')) throw new Error('Unknown function AI_COMPLETE');
      if (sql.includes('INFORMATION_SCHEMA.COLUMNS')) return { rows: [] };
      if (sql.includes('CEDARS_PROTO_BATCH WHERE STATUS')) return { rows: [{ BATCH_ID: '2025', LABEL: 'PY2025', N_ROWS: '1', AT: '2026-12-16' }] };
      return { rows: [] };
    });
    const r = await aiFilter('claims', null, 'Commercial customers in climate zone 4');
    expect(r.by).toBe('rules');
    expect(r.filters).toEqual([
      { c: 'CLIMATE_ZONE', op: 'eq', v: '4' },
      { c: 'SECTOR', op: 'eq', v: 'Commercial' },
    ]);
  });

  it('the assistant answers with rules from the same tools', async () => {
    mocks.query.mockImplementation(async (sql: string) => {
      if (sql.includes('AI_COMPLETE')) throw new Error('Unknown function AI_COMPLETE');
      if (sql.includes('CURRENT_DATE()')) return { rows: [{ T: '2026-12-17' }] };
      if (sql.includes('COUNT(DISTINCT QUARTER)')) return { rows: [{ Y: '2026', NQ: '1' }] };
      if (sql.includes('WITH p AS')) return { rows: [{ PA: 'SCG', PROGRAM_ID: 'SCG1', NAME: 'Marketplace', TSB: '4100000', SPEND: '7000000', TRC: '0.53', CLAIMS: '10', BUDGET: '8000000', N: '3' }] };
      return { rows: [] };
    });
    const a = await answer('Which programs have a TRC below 1?', [], '/');
    expect(a.by).toBe('rules');
    expect(a.tools.map((t) => t.tool)).toEqual(['find_programs']);
    expect(a.text).toContain('3 programs with a TRC below 1 in PY2026');
    expect(a.text).toContain('Marketplace (SoCalGas): TSB $4.1M, spent $7.0M of $8.0M, TRC 0.53');
    expect(a.link?.href).toBe('/programs');
  });

  it('a model step that names a tool runs it and feeds the result back', async () => {
    const steps = [
      { action: 'tool', tool: 'find_programs', args: { trc_below: 1, pa: '' }, answer: '', link: '' },
      { action: 'answer', tool: '', args: {}, answer: 'Three programs are below 1.', link: 'last_tool' },
    ];
    const prompts: string[] = [];
    mocks.query.mockImplementation(async (sql: string, o?: { binds?: unknown[] }) => {
      if (sql.includes('AI_COMPLETE')) {
        prompts.push(String(o?.binds?.[0]));
        return { rows: [{ R: JSON.stringify({ structured_output: [{ raw_message: steps.shift(), type: 'json' }], usage: {} }) }] };
      }
      if (sql.includes('CURRENT_DATE()')) return { rows: [{ T: '2026-12-17' }] };
      if (sql.includes('COUNT(DISTINCT QUARTER)')) return { rows: [{ Y: '2026', NQ: '1' }] };
      if (sql.includes('WITH p AS')) return { rows: [{ PA: 'SCG', PROGRAM_ID: 'SCG1', NAME: 'Marketplace', TSB: '1', N: '3' }] };
      return { rows: [] };
    });
    const a = await answer('Which programs have a TRC below 1?', [{ role: 'user', text: 'hi' }], '/data');
    expect(a).toMatchObject({ by: 'model', text: 'Three programs are below 1.', link: { href: '/programs' } });
    expect(a.tools).toHaveLength(1);
    expect(prompts[0]).toContain('The user is on the Data Explorer page.');
    expect(prompts[0]).toContain('Earlier in this chat:\nUser: hi');
    expect(prompts[1]).toContain('1. find_programs({"trc_below":1}) →');
    expect(prompts[1]).toContain('Marketplace');
  });
});
