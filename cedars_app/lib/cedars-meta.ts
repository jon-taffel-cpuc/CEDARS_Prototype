/**
 * CEDARS reference values shared by server routes and client components.
 * No server imports here: client components import this file.
 */

export type PaType = 'IOU' | 'REN' | 'CCA';

/** PA codes as filed in CEDARS, in display order (IOUs, RENs, CCAs). */
export const PAS: { id: string; short: string; name: string; type: PaType }[] = [
  { id: 'PGE', short: 'PG&E', name: 'Pacific Gas & Electric', type: 'IOU' },
  { id: 'SCE', short: 'SCE', name: 'Southern California Edison', type: 'IOU' },
  { id: 'SCG', short: 'SoCalGas', name: 'Southern California Gas', type: 'IOU' },
  { id: 'SDGE', short: 'SDG&E', name: 'San Diego Gas & Electric', type: 'IOU' },
  { id: 'BAY', short: 'BayREN', name: 'Bay Area Regional Energy Network', type: 'REN' },
  { id: 'SCR', short: 'SoCalREN', name: 'Southern California Regional Energy Network', type: 'REN' },
  { id: 'TCR', short: '3C-REN', name: 'Tri-County Regional Energy Network', type: 'REN' },
  { id: 'IREN', short: 'I-REN', name: 'Inland Regional Energy Network', type: 'REN' },
  { id: 'SDRN', short: 'SDREN', name: 'San Diego Regional Energy Network', type: 'REN' },
  { id: 'RRN', short: 'RuralREN', name: 'Rural Regional Energy Network', type: 'REN' },
  { id: 'CCR', short: 'CC-REN', name: 'Central California Rural REN', type: 'REN' },
  { id: 'MCE', short: 'MCE', name: 'MCE', type: 'CCA' },
  { id: 'AVA', short: 'Ava', name: 'Ava Community Energy', type: 'CCA' },
  { id: 'PCE', short: 'PCE', name: 'Peninsula Clean Energy', type: 'CCA' },
  { id: 'SJCE', short: 'SJCE', name: 'San José Clean Energy', type: 'CCA' },
  { id: 'SCP', short: 'Sonoma CP', name: 'Sonoma Clean Power', type: 'CCA' },
  { id: 'CPSF', short: 'CleanPowerSF', name: 'CleanPowerSF', type: 'CCA' },
];

export const PA_IDS = PAS.map((p) => p.id);
export const paShort = (id: string) => PAS.find((p) => p.id === id)?.short ?? id;

export const SECTORS = [
  'Residential',
  'Commercial',
  'Industrial',
  'Agricultural',
  'Public',
  'Cross-Cutting',
  'Portfolio Support',
];
export const SEGMENTS = ['Resource Acquisition', 'Market Support', 'Equity', 'Codes and Standards', 'EM&V'];

/** Bars on "Against plan" and their stacks. */
export const BAR_DIMS = ['PA', 'Sector', 'Segment', 'Year'] as const;
export type BarDim = (typeof BAR_DIMS)[number];
export const SPEND_STACKS = ['Cost type', 'Sector', 'Segment', 'PA', 'Year'] as const;
export type SpendStack = (typeof SPEND_STACKS)[number];

export const OTHER_COSTS = 'Other program costs';

/** CEDARS claim filing calendar: quarter, due month-day, year offset, period covered. */
export const CLAIM_CALENDAR: [string, string, number, string][] = [
  ['Q1', '06-01', 0, 'Jan–Mar'],
  ['Q2', '09-01', 0, 'Apr–Jun'],
  ['Q3', '12-01', 0, 'Jul–Sep'],
  ['Q4', '03-01', 1, 'Oct–Dec'],
];

/** Display order for a dimension's values; unknown values sort after, by name. */
export function orderFor(dim: string): (a: string, b: string) => number {
  const list =
    dim === 'PA' ? PAS.map((p) => p.short) : dim === 'Sector' ? SECTORS : dim === 'Segment' ? SEGMENTS : null;
  return (a, b) => {
    if (dim === 'Year') return a.localeCompare(b);
    const ia = list ? list.indexOf(a) : -1;
    const ib = list ? list.indexOf(b) : -1;
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return a.localeCompare(b);
  };
}

/** $241.6M style, as the prototype prints money. */
export function usd(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  const s = v < 0 ? '-$' : '$';
  if (a >= 1e9) return `${s}${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${s}${(a / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `${s}${(a / 1e3).toFixed(1)}K`;
  return `${s}${a.toFixed(0)}`;
}

export const ratio = (v: number | null | undefined) =>
  v === null || v === undefined || !Number.isFinite(v) ? 'n/a' : v.toFixed(2);

export const pct = (v: number | null | undefined) =>
  v === null || v === undefined || !Number.isFinite(v) ? '—' : `${Math.round(v * 100)}%`;
