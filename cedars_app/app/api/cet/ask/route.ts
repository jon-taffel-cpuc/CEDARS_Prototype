/**
 * "Show me an example of …": Cortex AI_COMPLETE turns the question into the
 * claim search's filters (structured output, whitelisted values), then the
 * search runs. If Cortex is unavailable, simple rules read the question.
 *
 * POST /api/cet/ask  { q }
 */

import { searchClaims } from '@/lib/cet-hood';
import { errorResponse, rows } from '@/lib/cedars';
import { PA_IDS, PAS } from '@/lib/cedars-meta';

export const dynamic = 'force-dynamic';

type F = { text: string; pa: string; fuelSub: boolean; gasOnly: boolean; zone: string; year: number };
const SCHEMA = {
  type: 'object',
  properties: {
    text: { type: 'string', description: 'Measure keywords only (e.g. "heat pump water heater"), or empty' },
    pa: { type: 'string', enum: ['', ...PA_IDS] },
    fuelSub: { type: 'boolean' },
    gasOnly: { type: 'boolean' },
    zone: { type: 'string', description: 'Climate zone as 1-16, 3A or 3B, or empty' },
    year: { type: 'integer', description: '2024, 2025, 2026 or 0' },
  },
  required: ['text', 'pa', 'fuelSub', 'gasOnly', 'zone', 'year'],
};

function rules(q: string): F {
  const s = q.toLowerCase();
  const pa = PAS.find((p) => s.includes(p.short.toLowerCase()) || new RegExp(`\\b${p.id.toLowerCase()}\\b`).test(s))?.id ?? '';
  const z = s.match(/\b(?:cz|climate zone|zone)\s*0?(\d{1,2}[ab]?)\b/);
  const y = s.match(/\b(2024|2025|2026)\b/);
  const fuelSub = /fuel.?sub|gas to electric|electrif/.test(s);
  const gasOnly = /gas.?only|therm/.test(s) && !fuelSub;
  const text = s.replace(/show me|an example of|example|a claim|claims?|from|in|climate zone \S+|cz\s*\S+|fuel.?substitution|\b(2024|2025|2026)\b/g, ' ')
    .replace(new RegExp(PAS.flatMap((p) => [p.short, p.id]).map((x) => x.replace(/[&]/g, '\\$&')).join('|'), 'gi'), ' ').replace(/\s+/g, ' ').trim();
  return { text: text.length > 2 ? text : '', pa, fuelSub, gasOnly, zone: z ? z[1].toUpperCase() : '', year: y ? Number(y[1]) : 0 };
}

export async function POST(req: Request) {
  let q = '';
  try {
    q = String(((await req.json()) as { q?: string }).q ?? '').slice(0, 300);
  } catch {
    q = '';
  }
  if (!q.trim()) return Response.json({ error: 'Ask for a kind of claim.' }, { status: 400 });
  let f: F;
  let by = 'Cortex AI_COMPLETE';
  try {
    const r = await rows<{ R: string }>(
      `SELECT AI_COMPLETE(model => 'claude-sonnet-4-5', prompt => ?, response_format => PARSE_JSON(?))::VARCHAR AS R`,
      [
        `You map a request for an example CEDARS energy-efficiency claim to search filters. PA codes: ${PAS.map((p) => `${p.id}=${p.short}`).join(', ')}. ` +
          `Put only measure keywords in text (not the PA, zone, year or words like "example"). Request: ${q}`,
        JSON.stringify({ type: 'json', schema: SCHEMA }),
      ],
    );
    const o = JSON.parse(r[0].R) as F;
    f = {
      text: String(o.text ?? '').slice(0, 80),
      pa: PA_IDS.includes(o.pa) ? o.pa : '',
      fuelSub: !!o.fuelSub,
      gasOnly: !!o.gasOnly,
      zone: /^\d{1,2}[AB]?$/.test(String(o.zone ?? '')) ? String(o.zone) : '',
      year: [2024, 2025, 2026].includes(Number(o.year)) ? Number(o.year) : 0,
    };
  } catch (e) {
    console.error('cet ask: AI_COMPLETE unavailable, using rules', e);
    f = rules(q);
    by = 'rules (Cortex unavailable)';
  }
  try {
    let claims = await searchClaims({ ...f, year: f.year || undefined });
    let relaxed = false;
    if (!claims.length && f.text) {
      claims = await searchClaims({ ...f, text: '', year: f.year || undefined });
      relaxed = true;
    }
    return Response.json({ filters: f, by, relaxed, claims });
  } catch (e) {
    return errorResponse('cet ask', e);
  }
}
