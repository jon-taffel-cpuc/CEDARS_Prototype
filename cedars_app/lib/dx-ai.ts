/**
 * Data Explorer AI filter: a sentence in, validated filters out. Cortex
 * AI_COMPLETE reads the request against the table's columns and real sample
 * values; whatever it returns passes through cleanFilters (known columns,
 * fitting operators). Without Cortex, the phrase rules in lib/dx read it.
 * Server only.
 */

import { completeJson } from '@/lib/ai';
import { rows, DB } from '@/lib/cedars';
import { cleanFilters, HOT_ZONES, MILD_ZONES, ruleFilters, type Filter } from '@/lib/dx';
import { columnValues, tableMeta } from '@/lib/dx-server';

const SCHEMA = {
  type: 'object',
  properties: {
    filters: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          c: { type: 'string', description: 'Column name, exactly as listed' },
          op: { type: 'string', enum: ['eq', 'ne', 'in', 'contains', 'gt', 'ge', 'lt', 'le', 'blank', 'notblank'] },
          v: { type: 'array', items: { type: 'string' }, description: 'One value, or several for "in"; numbers as digits' },
        },
        required: ['c', 'op', 'v'],
      },
    },
    explanation: { type: 'string', description: 'One plain sentence saying what the filters keep' },
  },
  required: ['filters', 'explanation'],
};

/** Up to 12 real values per text column: from the profile tables, else read live for a few columns. */
async function sampleValues(key: string, version: string | null, names: string[], textCols: string[]) {
  const profileKeys = key === 'claims' ? ['claims', 'raw_claims'] : [key];
  const r = await rows<{ F: string; V: string }>(
    `SELECT FIELD AS F, LISTAGG(VALUE, '|') WITHIN GROUP (ORDER BY N DESC) AS V FROM (
       SELECT FIELD, VALUE, N FROM (
         SELECT FIELD, VALUE, MAX(N_ROWS) N FROM ${DB}.CEDARS_PROTO_DX_VALUE
          WHERE TABLE_KEY IN (${profileKeys.map(() => '?').join(', ')}) AND FIELD IN (${names.map(() => '?').join(', ')})
          GROUP BY 1, 2)
       QUALIFY ROW_NUMBER() OVER (PARTITION BY FIELD ORDER BY N DESC) <= 12)
      GROUP BY 1`,
    [...profileKeys, ...names],
  );
  const out: Record<string, string[]> = Object.fromEntries(r.map((x) => [x.F, String(x.V).split('|')]));
  if (!r.length) {
    for (const c of textCols.slice(0, 4)) {
      const v = await columnValues({ table: key, version, filters: [], col: c });
      if (v.distinct <= 60) out[c] = v.values.slice(0, 12).map((x) => x.v);
    }
  }
  return out;
}

export async function aiFilter(table: string, version: string | null, q: string): Promise<{ filters: Filter[]; explanation: string; by: 'model' | 'rules' }> {
  const meta = await tableMeta(table, version);
  try {
    const names = meta.cols.map((c) => c.name);
    const text = meta.cols.filter((c) => c.type !== 'n').map((c) => c.name);
    const samples = await sampleValues(meta.key, meta.version, names, [...new Set([...(meta.chart ? [meta.chart] : []), ...meta.show.filter((c) => text.includes(c))])]);
    const cols = meta.cols
      .slice(0, 120)
      .map((c) => `${c.name} (${c.type === 'n' ? 'number' : c.type === 'd' ? 'date YYYY-MM-DD' : c.type === 'b' ? 'Yes/No' : 'text'})${samples[c.name] ? `: ${samples[c.name].join(', ')}` : ''}`)
      .join('\n');
    const r = await completeJson<{ filters: { c: string; op: string; v: string[] }[]; explanation: string }>(
      `Turn a plain-language request into row filters for the CEDARS table "${meta.name}" (${meta.desc}).\n` +
        `Columns, with real example values:\n${cols}\n\n` +
        `Rules: use only the columns listed, spelled exactly. Match text values to the examples when one fits (eq and in ignore case). ` +
        `Use contains for words inside free text such as measure descriptions. Use gt/ge/lt/le for amounts and dates. ` +
        `Hot inland climate zones are ${HOT_ZONES.join(', ')}; mild coastal ones are ${MILD_ZONES.join(', ')}. ` +
        `PA codes: PGE (PG&E), SCE, SCG (SoCalGas), SDGE (SDG&E), BAY (BayREN), SCR (SoCalREN), TCR (3C-REN), IREN (I-REN), MCE. ` +
        `If nothing in the request maps to a column, return no filters and say so.\nRequest: ${q}`,
      SCHEMA,
      { maxTokens: 1200 },
    );
    const raw = (r.filters ?? []).map((f) => ({ c: f.c, op: f.op, v: f.op === 'in' ? f.v : f.v?.[0] }));
    const filters = cleanFilters(raw, meta.cols);
    return { filters, explanation: String(r.explanation ?? '').slice(0, 300), by: 'model' };
  } catch (e) {
    console.error(new Date().toISOString(), 'dx ai filter: AI_COMPLETE unavailable, using rules', e);
    const filters = ruleFilters(q, meta.cols);
    return {
      filters,
      explanation: filters.length ? 'Read with built-in phrase matching.' : 'I could not turn that into a filter. Try naming a climate zone, sector, PA, year or measure.',
      by: 'rules',
    };
  }
}
