/**
 * Evaluated claims as CSV: claim groups (year x quarter x PA x program x sector
 * x segment x measure) with claimed and evaluated values and the result applied.
 *
 * GET /api/eval/results/download?year=All|YYYY&pa=All|<PA>
 */

import { errorResponse, readFilters } from '@/lib/cedars';
import { toCsv } from '@/lib/eval';
import { evaluatedClaims } from '@/lib/eval-results';

export const dynamic = 'force-dynamic';

const COLS = [
  'PrgYear', 'Quarter', 'PA', 'PrgID', 'ProgramName', 'Sector', 'Segment', 'MeasureID', 'Measure', 'Claims',
  'ClaimedExpenditure', 'ClaimedTSB', 'EvaluatedTSB', 'ClaimedNetkWh', 'EvaluatedNetkWh', 'ClaimedNetTherm', 'EvaluatedNetTherm',
  'ResultID', 'StudyID',
];
const round = (v: unknown) => (v === null || v === undefined || v === '' ? '' : Math.round(Number(v)));

export async function GET(req: Request) {
  try {
    const f = readFilters(req);
    const r = await evaluatedClaims({ year: f.year, pa: f.pa });
    const csv = toCsv(
      COLS,
      r.map((x) => [
        x.PROGRAM_YEAR as string, x.QUARTER as string, x.PA as string, x.PROGRAM_ID as string, x.PROGRAM_NAME as string, x.SECTOR as string,
        x.SEGMENT as string, x.MEASURE_ID as string, x.MEASURE_DESCRIPTION as string, x.N_CLAIMS as string, round(x.EXPENDITURE), round(x.TSB),
        round(x.EV_TSB), round(x.FY_NET_KWH), round(x.EV_FY_NET_KWH), round(x.FY_NET_THERM), round(x.EV_FY_NET_THERM),
        (x.RESULT_ID as string) ?? '', (x.STUDY_ID as string) ?? '',
      ]),
    );
    const name = `evaluated_claims_${f.year === 'All' ? 'all_years' : `PY${f.year}`}${f.pa === 'All' ? '' : `_${f.pa}`}.csv`;
    return new Response(csv, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}"` } });
  } catch (e) {
    return errorResponse('eval results download', e);
  }
}
