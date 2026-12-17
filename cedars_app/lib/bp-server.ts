/**
 * Server-side loaders for the Business plans routes: the plan versions and
 * history of one PA, its starting draft, uploaded applications, and the
 * reference budgets. Server only.
 */

import { BP_CYCLE, emptyCost, summarize, type PlanDoc, type Summary } from '@/lib/bp-calc';
import { n, nOrNull, rows, T } from '@/lib/cedars';
import { headers } from 'next/headers';

export type Status = 'Draft' | 'Filed' | 'Approved';

export type Version = {
  key: string;
  name: string;
  status: Status;
  filedAt: string | null;
  decidedAt: string | null;
  savedBy: string;
  savedAt: string;
  doc: PlanDoc;
  summary: Summary;
};

export type HistoryItem = {
  action: string;
  key: string;
  name: string;
  status: Status;
  note: string | null;
  savedBy: string;
  savedAt: string;
  budget: number | null;
  tsb: number | null;
  trc: number | null;
};

export type Upload = {
  id: string;
  paAsFiled: string;
  cycle: string;
  file: string;
  rows: number;
  note: string | null;
  uploadedBy: string;
  uploadedAt: string;
};

export type FiledValue = {
  level: 'PA' | 'SEGMENT' | 'PROGRAM';
  segment: string | null;
  programId: string | null;
  programName: string | null;
  year: number | null;
  metric: string;
  value: number;
};

const TS = `'YYYY-MM-DD"T"HH24:MI:SSTZH:TZM'`;

/** Who is acting: the signed-in viewer in a deployed app, else the session user. */
export async function actor(): Promise<string> {
  const h = await headers();
  const u = h.get('sf-context-current-user');
  if (u) return u;
  const r = await rows<{ U: string }>('SELECT CURRENT_USER() AS U');
  return r[0]?.U ?? 'unknown';
}

/** A new draft: the PA's 2024-2027 programs (mid-cycle table), no measures, no costs. */
export async function seedDoc(pa: string): Promise<{ doc: PlanDoc; source: string | null }> {
  const r = await rows(
    `SELECT PROGRAM_ID, PROGRAM_NAME, SECTOR, SEGMENT, BUDGET_2024_2027, SOURCE_FILE
       FROM ${T.bpSeed} WHERE PA = ? ORDER BY SEGMENT, SECTOR, PROGRAM_NAME`,
    [pa],
  );
  const doc: PlanDoc = {
    v: 1,
    pa,
    cycle: BP_CYCLE,
    seq: 0,
    programs: r.map((x) => ({
      key: String(x.PROGRAM_ID),
      id: `${x.PROGRAM_ID}_BP`,
      from: String(x.PROGRAM_ID),
      name: String(x.PROGRAM_NAME ?? x.PROGRAM_ID),
      sector: String(x.SECTOR ?? ''),
      segment: String(x.SEGMENT ?? ''),
      ref: nOrNull(x.BUDGET_2024_2027),
      adj: 1,
      cost: emptyCost(),
      ms: [],
    })),
  };
  return { doc, source: r[0]?.SOURCE_FILE ? String(r[0].SOURCE_FILE) : null };
}

export async function loadVersions(pa: string): Promise<Version[]> {
  const r = await rows(
    `SELECT VERSION_KEY, VERSION_NAME, STATUS, TO_VARCHAR(FILED_AT) AS FILED_AT, TO_VARCHAR(DECIDED_AT) AS DECIDED_AT,
            SAVED_BY, TO_VARCHAR(SAVED_AT, ${TS}) AS SAVED_AT, TO_JSON(DOC) AS DOC, TO_JSON(SUMMARY) AS SUMMARY
       FROM ${T.bpCurrent} WHERE PA = ? AND CYCLE = ?
      ORDER BY IFF(VERSION_KEY = 'main', 0, 1), SAVED_AT`,
    [pa, BP_CYCLE],
  );
  return r.map((x) => {
    const doc = JSON.parse(String(x.DOC)) as PlanDoc;
    return {
      key: String(x.VERSION_KEY),
      name: String(x.VERSION_NAME),
      status: (x.STATUS as Status) ?? 'Draft',
      filedAt: (x.FILED_AT as string) ?? null,
      decidedAt: (x.DECIDED_AT as string) ?? null,
      savedBy: String(x.SAVED_BY ?? ''),
      savedAt: String(x.SAVED_AT),
      doc,
      summary: x.SUMMARY ? (JSON.parse(String(x.SUMMARY)) as Summary) : summarize(doc),
    };
  });
}

export async function loadHistory(pa: string): Promise<HistoryItem[]> {
  const r = await rows(
    `SELECT ACTION, VERSION_KEY, VERSION_NAME, STATUS, NOTE, SAVED_BY, TO_VARCHAR(SAVED_AT, ${TS}) AS SAVED_AT,
            SUMMARY:all:budget::FLOAT AS B, SUMMARY:all:tsb::FLOAT AS TSB, SUMMARY:all:trc::FLOAT AS TRC
       FROM ${T.bpVersion} WHERE PA = ? AND CYCLE = ? ORDER BY SAVED_AT DESC LIMIT 60`,
    [pa, BP_CYCLE],
  );
  return r.map((x) => ({
    action: String(x.ACTION),
    key: String(x.VERSION_KEY),
    name: String(x.VERSION_NAME),
    status: (x.STATUS as Status) ?? 'Draft',
    note: (x.NOTE as string) ?? null,
    savedBy: String(x.SAVED_BY ?? ''),
    savedAt: String(x.SAVED_AT),
    budget: nOrNull(x.B),
    tsb: nOrNull(x.TSB),
    trc: nOrNull(x.TRC),
  }));
}

export async function loadUploads(pa: string): Promise<Upload[]> {
  const r = await rows(
    `SELECT UPLOAD_ID, PA_AS_FILED, CYCLE, SOURCE_FILE, N_ROWS, NOTE, UPLOADED_BY, TO_VARCHAR(UPLOADED_AT, ${TS}) AS AT
       FROM ${T.bpUpload} WHERE PA = ? AND REMOVED_AT IS NULL ORDER BY UPLOADED_AT DESC`,
    [pa],
  );
  return r.map((x) => ({
    id: String(x.UPLOAD_ID),
    paAsFiled: String(x.PA_AS_FILED ?? ''),
    cycle: String(x.CYCLE ?? ''),
    file: String(x.SOURCE_FILE ?? ''),
    rows: n(x.N_ROWS),
    note: (x.NOTE as string) ?? null,
    uploadedBy: String(x.UPLOADED_BY ?? ''),
    uploadedAt: String(x.AT),
  }));
}

export async function loadFiled(uploadId: string): Promise<FiledValue[]> {
  const r = await rows(
    `SELECT LEVEL, SEGMENT, PROGRAM_ID, PROGRAM_NAME, PROGRAM_YEAR, METRIC, VALUE
       FROM ${T.bpFiled} WHERE UPLOAD_ID = ? ORDER BY LEVEL, PROGRAM_YEAR, SEGMENT, PROGRAM_NAME`,
    [uploadId],
  );
  return r.map((x) => ({
    level: x.LEVEL as FiledValue['level'],
    segment: (x.SEGMENT as string) ?? null,
    programId: (x.PROGRAM_ID as string) ?? null,
    programName: (x.PROGRAM_NAME as string) ?? null,
    year: nOrNull(x.PROGRAM_YEAR),
    metric: String(x.METRIC),
    value: n(x.VALUE),
  }));
}

/**
 * Reference budgets by year: what is authorized for 2024-2027 (the budget of
 * record per year, ANNUAL_FILING > MCAL > TUAL > BP_APP), and the 2028-2031
 * forecast in the PA's 2024-2031 application (BP_APP, non-zero years only).
 */
export async function loadReference(pa: string | null) {
  const w = pa ? 'AND PA = ?' : '';
  const b = pa ? [pa] : [];
  const [cur, prior] = await Promise.all([
    rows(`SELECT PA, PROGRAM_YEAR AS Y, BUDGET AS V, BUDGET_VINTAGE AS VT FROM ${T.budgetPy} WHERE PROGRAM_YEAR BETWEEN 2024 AND 2027 ${w}`, b),
    rows(
      `SELECT PA, PROGRAM_YEAR AS Y, VALUE AS V, SOURCE_FILE AS F FROM ${T.budgetFiling}
        WHERE VINTAGE = 'BP_APP' AND LEVEL = 'PA' AND METRIC = 'BUDGET' AND PROGRAM_YEAR >= 2028 AND VALUE > 0 ${w}`,
      b,
    ),
  ]);
  const group = (rs: Record<string, unknown>[]) => {
    const out: Record<string, Record<number, number>> = {};
    for (const r of rs) (out[String(r.PA)] ??= {})[Number(r.Y)] = n(r.V);
    return out;
  };
  return { authorized: group(cur), priorApp: group(prior), priorFile: Object.fromEntries(prior.map((r) => [String(r.PA), String(r.F)])) };
}
