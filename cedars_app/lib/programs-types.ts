/** Shapes the Programs and Claims routes return. Client and server import this file. */

export type ProgramRow = {
  id: string;
  pa: string;
  name: string;
  sector: string | null;
  segment: string | null;
  claims: number;
  spend: number;
  incentives: number;
  tsb: number;
  tsbNonCs: number;
  benefits: number;
  trcCost: number;
  pacCost: number;
  trc: number | null;
  pac: number | null;
  netKwh: number;
  netTherm: number;
  quarters: string[];
  /** Filed program-year budget (BP appendix 4.1), where a PA filed one. */
  pyBudget: number | null;
  pyIncentiveBudget: number | null;
  pyNetKwh: number | null;
  pyNetTherm: number | null;
  /** 2024-2027 budget and TSB (A1 program table). */
  cycleBudget: number | null;
  cycleTsb: number | null;
  cycleVintage: string | null;
  /** Spending and TSB, 2024 through the selected year. */
  cycleSpend: number;
  cycleTsbClaimed: number;
  budgetSource: string | null;
};

export type PaPlan = { pa: string; budget: number | null; vintage: string | null; goal: number | null };

export type ProgramList = {
  filters: { year: string; pa: string };
  programs: ProgramRow[];
  plan: PaPlan[];
  quartersLoaded: Record<number, number>;
  /** False outside 2024-2027: no program budgets are loaded for the year. */
  budgetsLoaded: boolean;
};

export type TrendPoint = { q: string; trc: number | null; pac: number | null };

export type ClaimRow = {
  id: string;
  quarter: string;
  measure: string | null;
  building: string | null;
  cz: string | null;
  units: number;
  incentive: number;
  tsb: number;
  batch: string | null;
  lastChange: { at: string; action: string } | null;
};

export type ClaimList = {
  claims: ClaimRow[];
  total: number;
  quarters: string[];
  withdrawn: { id: string; quarter: string; measure: string | null; at: string | null }[];
};

export type ClaimEvent = {
  at: string;
  action: string;
  field: string | null;
  from: string | null;
  to: string | null;
  reason: string | null;
  actor: string | null;
};

export type ClaimDetail = {
  id: string;
  status: 'LOADED' | 'HELD' | 'WITHDRAWN';
  fields: Record<string, unknown>;
  events: ClaimEvent[];
};

export type FilingCell = { claims: number; incentives: number; tsb: number; benefits: number; trcCost: number };

export type BatchRow = {
  id: string;
  label: string;
  status: string;
  quarters: string[];
  rows: number;
  pas: number;
  tsb: number;
  sourceFile: string | null;
  at: string | null;
  note: string | null;
  uploaded: boolean;
  /** Claims of the programs in view inside this batch. */
  inView: number;
};

export type Filings = {
  year: number;
  /** "PA|PROGRAM_ID" -> quarter -> totals */
  cells: Record<string, Record<string, FilingCell>>;
  batches: BatchRow[];
};

export type AnnualRow = {
  pa: string;
  id: string;
  name: string;
  tsb: number;
  spend: number;
  trc: number | null;
  pac: number | null;
  netMwh: number;
  netTherm: number;
  claims: number;
};

export type CheckRow = { pa: string; metric: string; build: number | null; filed: number | null; status: string; note: string | null };

export type Annual = { year: number; quarters: string[]; rows: AnnualRow[]; checks: CheckRow[] };

export type UploadPreview = {
  file: string;
  rows: number;
  columns: string[];
  ignored: string[];
  issues: { check: string; level: 'error' | 'warning'; message: string; rows: number[]; count: number }[];
  ok: boolean;
  byProgram: { pa: string; programId: string; claims: number; tsb: number; incentives: number }[];
  quarters: string[];
  pas: string[];
  sample: Record<string, string | null>[];
  batch?: string;
};
