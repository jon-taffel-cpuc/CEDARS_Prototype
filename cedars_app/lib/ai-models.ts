/** Cortex models the assistant can use. Client and server import this file. */

export const AI_MODEL = 'claude-opus-5-5';
export const MODELS = ['claude-opus-5-5', 'claude-sonnet-4-5', 'claude-opus-4-5', 'claude-haiku-4-5'] as const;
export const MODEL_LABEL: Record<(typeof MODELS)[number], string> = {
  'claude-opus-5-5': 'Opus 5.5',
  'claude-sonnet-4-5': 'Sonnet 4.5',
  'claude-opus-4-5': 'Opus 4.5',
  'claude-haiku-4-5': 'Haiku 4.5',
};
export const modelOf = (m: unknown) => ((MODELS as readonly string[]).includes(String(m ?? '')) ? String(m) : AI_MODEL);
