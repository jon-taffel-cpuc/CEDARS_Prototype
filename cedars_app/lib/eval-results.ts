/**
 * Ex post results, server side: evaluated vs claimed values from
 * CEDARS_PROTO_EVAL_CLAIM_V (claim groups with the result in effect applied),
 * by any dimension, plus the upload check context. Server only.
 */

import { n, rows, whereFor, type Filters } from '@/lib/cedars';
import { paShort } from '@/lib/cedars-meta';
import type { EvalSummary, ProgramEval, ResultGroup, ResultTotals } from '@/lib/eval-types';
import { currentResults, E, ensureBase, openWindows, resultSets, today } from '@/lib/eval-server';

export const RESULT_BY = ['PA', 'Measure', 'Program', 'Sector'] as const;
export type ResultBy = (typeof RESULT_BY)[number];

const KEY: Record<ResultBy, [string, string]> = {
  PA: ['PA', 'PA'],
  Measure: ['MEASURE_ID', `IFF(MEASURE_ID = '(none)', 'No measure ID (C&S, ESA, program costs)', COALESCE(ANY_VALUE(MEASURE_DESCRIPTION), MEASURE_ID))`],
  Program: [`PA || '|' || PROGRAM_ID`, `COALESCE(ANY_VALUE(PROGRAM_NAME), ANY_VALUE(PROGRAM_ID))`],
  Sector: [`COALESCE(SECTOR, 'Unspecified')`, `COALESCE(SECTOR, 'Unspecified')`],
};

const SUMS = `SUM(EXPENDITURE) AS EXP, SUM(IFF(EVALUATED, EXPENDITURE, 0)) AS EXPEV, SUM(TSB) AS TSB, SUM(IFF(EVALUATED, TSB, 0)) AS TSBEV,
  SUM(EV_TSB) AS EVTSB, SUM(FY_NET_KWH) AS NK, SUM(EV_FY_NET_KWH) AS EVNK, SUM(FY_NET_THERM) AS NT, SUM(EV_FY_NET_THERM) AS EVNT,
  SUM(CE_BENEFITS) AS CEB, SUM(EV_CE_BENEFITS) AS EVCEB, SUM(TRC_COST) AS TRC, BOOLOR_AGG(EVALUATED) AS EVD`;

const totalsOf = (x: Record<string, unknown> | undefined): ResultTotals => ({
  exp: n(x?.EXP),
  expEv: n(x?.EXPEV),
  tsb: n(x?.TSB),
  tsbEv: n(x?.TSBEV),
  evTsb: n(x?.EVTSB),
  nk: n(x?.NK),
  evNk: n(x?.EVNK),
  nt: n(x?.NT),
  evNt: n(x?.EVNT),
  ceb: n(x?.CEB),
  evCeb: n(x?.EVCEB),
  trcCost: n(x?.TRC),
});

export async function resultsSummary(f: Filters, by: ResultBy) {
  const baseBuiltAt = await ensureBase();
  const w = whereFor(f);
  const [k, label] = KEY[by];
  const [tot, grp, years, sets, inEffect, studies] = await Promise.all([
    rows(`SELECT ${SUMS} FROM ${E.claimV} WHERE ${w.sql}`, w.binds),
    rows(`SELECT ${k} AS K, ${label} AS L, ${SUMS} FROM ${E.claimV} WHERE ${w.sql} GROUP BY 1 ORDER BY ABS(TSB) DESC NULLS LAST`, w.binds),
    rows<{ Y: string }>(`SELECT DISTINCT PROGRAM_YEAR AS Y FROM ${E.base} ORDER BY 1`),
    resultSets(),
    currentResults(),
    rows<{ ID: string; NAME: string }>(
      `SELECT s.STUDY_ID AS ID, s.NAME FROM ${E.study} s WHERE s.STUDY_ID IN (SELECT STUDY_ID FROM ${E.current})`,
    ),
  ]);
  const groups: ResultGroup[] = grp.slice(0, 300).map((x) => ({
    k: String(x.K),
    label: by === 'PA' ? paShort(String(x.K)) : by === 'Program' ? `${paShort(String(x.K).split('|')[0])} ${String(x.L)}` : String(x.L ?? x.K),
    exp: n(x.EXP),
    expEv: n(x.EXPEV),
    tsb: n(x.TSB),
    tsbEv: n(x.TSBEV),
    evTsb: n(x.EVTSB),
    nk: n(x.NK),
    evNk: n(x.EVNK),
    nt: n(x.NT),
    evNt: n(x.EVNT),
    evaluated: x.EVD === true || x.EVD === 'true',
  }));
  const y = f.year === 'All' ? null : Number(f.year);
  return {
    year: f.year,
    pa: f.pa,
    by,
    years: years.map((r) => Number(r.Y)),
    sets,
    inEffect: inEffect.filter((r) => (y === null || r.programYear === y) && (f.pa === 'All' || r.pa === 'All' || r.pa === f.pa)),
    totals: totalsOf(tot[0]),
    groups,
    moreGroups: Math.max(0, grp.length - groups.length),
    studies: Object.fromEntries(studies.map((s) => [String(s.ID), String(s.NAME)])),
    baseBuiltAt,
  };
}

/** Claim groups with claimed and evaluated values, for the CSV download. */
export async function evaluatedClaims(f: Filters) {
  await ensureBase();
  const w = whereFor(f);
  return rows(
    `SELECT PROGRAM_YEAR, QUARTER, PA, PROGRAM_ID, PROGRAM_NAME, SECTOR, SEGMENT, MEASURE_ID, MEASURE_DESCRIPTION, N_CLAIMS,
            EXPENDITURE, TSB, EV_TSB, FY_NET_KWH, EV_FY_NET_KWH, FY_NET_THERM, EV_FY_NET_THERM, RESULT_ID, STUDY_ID
       FROM ${E.claimV} WHERE ${w.sql} ORDER BY PROGRAM_YEAR, QUARTER, PA, PROGRAM_ID, SECTOR, MEASURE_ID`,
    w.binds,
  );
}

/** Evaluated TSB and TRC benefits per program, for the Programs and Claims Evaluation tab. */
export async function programsEval(f: Filters): Promise<ProgramEval[]> {
  await ensureBase();
  const w = whereFor(f);
  const r = await rows(
    `SELECT PA, PROGRAM_ID, SUM(TSB) AS TSB, SUM(EV_TSB) AS EVTSB, SUM(CE_BENEFITS) AS CEB, SUM(EV_CE_BENEFITS) AS EVCEB,
            SUM(TRC_COST) AS TRC, BOOLOR_AGG(EVALUATED) AS EVD
       FROM ${E.claimV} WHERE ${w.sql} GROUP BY 1, 2`,
    w.binds,
  );
  return r.map((x) => ({
    pa: String(x.PA),
    id: String(x.PROGRAM_ID),
    tsb: n(x.TSB),
    evTsb: n(x.EVTSB),
    ceb: n(x.CEB),
    evCeb: n(x.EVCEB),
    trcCost: n(x.TRC),
    evaluated: x.EVD === true || x.EVD === 'true',
  }));
}

/** What the upload check needs: known studies, loaded claim years and measure IDs. */
export async function uploadContext() {
  await ensureBase();
  const [s, y, m] = await Promise.all([
    rows<{ ID: string }>(`SELECT STUDY_ID AS ID FROM ${E.study}`),
    rows<{ Y: string }>(`SELECT DISTINCT PROGRAM_YEAR AS Y FROM ${E.base}`),
    rows<{ M: string }>(`SELECT DISTINCT MEASURE_ID AS M FROM ${E.base}`),
  ]);
  return { studies: new Set(s.map((x) => String(x.ID))), claimYears: y.map((x) => Number(x.Y)), measures: new Set(m.map((x) => String(x.M))) };
}

/** Home tile: study counts, open comment windows and the latest realization rate. */
export async function evalSummary(): Promise<EvalSummary> {
  const [t, counts, open, sets, cur] = await Promise.all([
    today(),
    rows(`SELECT COUNT(*) AS N, COUNT_IF(STATUS_NOW = 'Active') AS A FROM ${E.studyV}`),
    openWindows(),
    resultSets(),
    rows(`SELECT r.PROGRAM_YEAR, r.STUDY_ID, r.PA, r.SECTOR, r.MEASURE_ID, COALESCE(r.GRR_KWH, r.GRR_THERM) AS V,
                 (SELECT ANY_VALUE(MEASURE_DESCRIPTION) FROM ${E.base} b WHERE b.MEASURE_ID = r.MEASURE_ID) AS MD
            FROM ${E.current} r WHERE COALESCE(r.GRR_KWH, r.GRR_THERM) IS NOT NULL`),
  ]);
  let rr: EvalSummary['rr'] = null;
  if (cur.length) {
    const y = Math.max(...cur.map((x) => n(x.PROGRAM_YEAR)));
    await ensureBase();
    const [x] = await rows(`SELECT SUM(TSB) AS C, SUM(EV_TSB) AS E FROM ${E.claimV} WHERE PROGRAM_YEAR = ?`, [y]);
    rr = { year: y, claimed: n(x?.C), evaluated: n(x?.E) };
  }
  return {
    today: t,
    studies: n(counts[0]?.N),
    active: n(counts[0]?.A),
    open,
    results: cur.length,
    latestSet: sets[0] ?? null,
    rr,
    points: cur.map((x) => ({
      year: n(x.PROGRAM_YEAR),
      label: [x.MEASURE_ID !== 'All' ? String(x.MD ?? x.MEASURE_ID) : '', x.SECTOR !== 'All' ? String(x.SECTOR) : '', x.PA !== 'All' ? paShort(String(x.PA)) : '']
        .filter(Boolean)
        .join(' · ') || 'All claims',
      v: n(x.V),
      study: String(x.STUDY_ID),
    })),
  };
}

