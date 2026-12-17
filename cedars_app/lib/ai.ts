/**
 * Cortex AI_COMPLETE with structured output, for the Data Explorer AI filter
 * and the CEDARS assistant. The prompt and schema are binds; the model is one
 * of a fixed list. Callers fall back to rules when this throws. Server only.
 */

import { rows } from '@/lib/cedars';
import { modelOf } from '@/lib/ai-models';

export { AI_MODEL, MODELS, modelOf } from '@/lib/ai-models';

export type Json = Record<string, unknown>;

/**
 * The structured result from a show_details response:
 * {"structured_output": [{"raw_message": {...}, "type": "json"}], "usage": {...}}.
 * Without show_details, AI_COMPLETE has returned NULL for some valid
 * responses, so the app always asks for the details and reads them here.
 */
export function structuredOf(detail: string | null | undefined): unknown {
  if (!detail) return null;
  const d = JSON.parse(detail) as { structured_output?: unknown };
  const so = d.structured_output;
  const first = Array.isArray(so) ? so[0] : so;
  const msg = first && typeof first === 'object' && 'raw_message' in first ? (first as { raw_message: unknown }).raw_message : first;
  // Some models wrap the JSON once more as a string.
  return typeof msg === 'string' ? JSON.parse(msg) : (msg ?? null);
}

export async function completeJson<T = Json>(prompt: string, schema: Json, opts: { model?: string; maxTokens?: number } = {}): Promise<T> {
  const model = modelOf(opts.model);
  // The model name comes from the fixed list above, so it is safe to inline; the rest are binds.
  const call = async () =>
    (
      await rows<{ R: string }>(
        `SELECT AI_COMPLETE(model => '${model}', prompt => ?, model_parameters => PARSE_JSON(?), response_format => PARSE_JSON(?), show_details => TRUE)::VARCHAR AS R`,
        [prompt, JSON.stringify({ temperature: 0, max_tokens: opts.maxTokens ?? 2048 }), JSON.stringify({ type: 'json', schema })],
      )
    )[0]?.R;
  let detail = await call();
  let out = structuredOf(detail);
  if (!out) {
    detail = await call();
    out = structuredOf(detail);
  }
  if (!out || typeof out !== 'object') {
    console.error(new Date().toISOString(), 'AI_COMPLETE gave no structured output; details:', String(detail ?? 'NULL').slice(0, 1500));
    throw new Error('AI_COMPLETE returned nothing');
  }
  return out as T;
}
