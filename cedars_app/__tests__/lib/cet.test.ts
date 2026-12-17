import { describe, expect, it } from 'vitest';
import { measureRow } from '@/lib/cet-server';
import {
  NO_TOGGLES,
  measureCandidates,
  nextQuarter,
  programCost,
  quarterOf,
  readClaims,
  review,
  sameUnit,
  zoneLabel,
  zoneOf,
  type LibEntry,
  type LibValues,
  type Lookup,
  type ProgramCtx,
} from '@/lib/cet';

const lv = (over: Partial<LibValues> = {}): LibValues => ({
  desc: 'Smart thermostat', unit: 'Household', sector: 'Residential', bldg: 'SFm', shape: 'DEER:HVAC_Eff_AC', gasProfile: 'Annual', appType: 'NR', fuelId: null,
  kw: 0.01, kwh: 30, therm: 1.8, cost: 38, rebate: 6.6, refrig: 0, ntgKw: 0.55, ntgKwh: 0.55, ntgTherm: 0.55, ntgCost: 0.55, eul: 9.1, ir: 1, rr: 1, n: 1000, template: 'TPL-1',
  ...over,
});
const entry: LibEntry = { ...lv(), id: 'SWHC039', fuelSub: false, zones: ['12', '13'], pas: ['PGE'], byZone: { '12': lv({ kwh: 9.5, n: 400, template: 'TPL-12' }) } };
const LIB: Lookup = { entries: { SWHC039: entry }, match: { SWHC039: 'SWHC039', SWHC39: 'SWHC039' } };
const CTX: ProgramCtx = { mode: 'existing', prgId: 'PGE_Res_1', name: 'Home', pa: 'PGE', territory: 'PGE', zones: ['1', '2', '3A', '12', '13'], known: ['PGE_Res_1'], defaultQuarter: '2026Q4' };
const HEAD = 'Program ID,Date,Measure ID,Sector,Climate Zone,Number of Units,Normalizing Unit';
const run = (lines: string[], t = NO_TOGGLES, ctx = CTX) => review(readClaims([HEAD, ...lines].join('\n')).rows, LIB, ctx, t);

describe('value readers', () => {
  it('reads quarters from quarters, ISO dates and US dates', () => {
    expect(quarterOf('2026Q4')).toEqual({ q: '2026Q4', us: false });
    expect(quarterOf('2026-11-07')).toEqual({ q: '2026Q4', us: false });
    expect(quarterOf('2/3/2026')).toEqual({ q: '2026Q1', us: true });
    expect(quarterOf('soon').q).toBeNull();
  });
  it('reads zones in filed form and labels them', () => {
    expect(['CZ02', 'cz 12', 'Zone 3a', '3B', '17', '5A'].map(zoneOf)).toEqual(['2', '12', '3A', '3B', null, null]);
    expect(zoneLabel('2')).toBe('CZ02');
    expect(zoneLabel('3A')).toBe('CZ3A');
  });
  it('pads measure numbers and compares units loosely', () => {
    expect(measureCandidates('swhc39')).toEqual(['SWHC39', 'SWHC039']);
    expect(sameUnit('households', 'Household')).toBe(true);
    expect(sameUnit('Cap-Tonss', 'Cap-Tons')).toBe(true);
    expect(sameUnit('Each', 'Household')).toBe(false);
  });
  it('steps quarters across a year', () => {
    expect(nextQuarter('2026Q4')).toBe('2027Q1');
  });
});

describe('review', () => {
  it('fills a bare row from zTRM, per zone where it has the zone', () => {
    const { rows } = run(['PGE_Res_1,2026-11-07,SWHC039,Residential,CZ12,40,Household']);
    const r = rows[0];
    expect(r.attention).toBe(false);
    expect(r.v.UnitkWh1stBaseline).toBe(9.5);
    expect(r.src.UnitkWh1stBaseline.s).toBe('z');
    expect(r.v.Template).toBe('TPL-12');
    expect(r.v.ClaimYearQuarter).toBe('2026Q4');
    expect(r.v.E3ClimateZone).toBe('12');
    expect(r.v.ClaimID).toBe('SBX-0001-PGE');
  });
  it('corrects what it can and says so', () => {
    const { rows, notes } = run(['PGE_Res_1,11/7/2026,swhc39,res,Zone 13,"1,250",households']);
    const r = rows[0];
    expect(r.attention).toBe(false);
    expect(r.v.MeasureID).toBe('SWHC039');
    expect(r.src.MeasureID.s).toBe('c');
    expect(r.v.Sector).toBe('Residential');
    expect(r.v.NumUnits).toBe(1250);
    expect(r.src.NumUnits.s).toBe('c');
    expect(r.v.NormUnit).toBe('Household');
    expect(r.src.ClaimYearQuarter.s).toBe('c');
    expect(notes.map((n) => n.kind)).toContain('c');
  });
  it('flags what it cannot fix', () => {
    const { rows } = run(['PGE_Res_1,2026-11-07,XYZ-999,Residential,CZ12,4,Each', 'PGE_Res_1,2026-11-07,SWHC039,Residential,CZ15,4,Household', 'Other,2026-11-07,SWHC039,Residential,CZ12,0,Household']);
    expect(rows.map((r) => r.attention)).toEqual([true, true, true]);
    expect(rows[0].src.MeasureID.s).toBe('a');
    expect(rows[1].src.E3ClimateZone.why).toMatch(/outside PGE/);
    expect(rows[2].src.PrgID.s).toBe('a');
    expect(rows[2].src.NumUnits.s).toBe('a');
  });
  it('undoes a correction and switches a far value back to zTRM', () => {
    const lines = ['PGE_Res_1,2026-11-07,swhc39,Residential,CZ13,4,Household'];
    const undone = run(lines, { ...NO_TOGGLES, undo: { 'meas:swhc39': true } });
    expect(undone.rows[0].attention).toBe(true);
    const far = review(readClaims(`${HEAD},UnitkWh1stBaseline\nPGE_Res_1,2026-11-07,SWHC039,Residential,CZ13,4,Household,90`).rows, LIB, CTX);
    expect(far.rows[0].v.UnitkWh1stBaseline).toBe(90);
    const k = far.notes.find((n) => n.kind === 'w')!.key;
    const swapped = review(readClaims(`${HEAD},UnitkWh1stBaseline\nPGE_Res_1,2026-11-07,SWHC039,Residential,CZ13,4,Household,90`).rows, LIB, CTX, { ...NO_TOGGLES, useLib: { [k]: true } });
    expect(swapped.rows[0].v.UnitkWh1stBaseline).toBe(30);
  });
  it('puts every row of a shell run on the shell program', () => {
    const { rows } = run(['Anything,2026-11-07,SWHC039,Residential,CZ12,4,Household'], NO_TOGGLES, { ...CTX, mode: 'shell', prgId: 'SANDBOX-001', known: [] });
    expect(rows[0].v.PrgID).toBe('SANDBOX-001');
    expect(rows[0].src.PrgID.s).toBe('d');
  });
});

describe('programCost', () => {
  it('keeps the record, estimates from shares and scales to a budget, and lets typed lines win', () => {
    const rec = programCost('existing', { onRecord: { EMV: 5 }, year: 2025, incentives: 100, typed: { AdminCostsOther: 7 } });
    expect(rec.find((l) => l.field === 'EMV')).toMatchObject({ amount: 5, source: 'r' });
    expect(rec.find((l) => l.field === 'AdminCostsOther')).toMatchObject({ amount: 7, source: 'u' });
    const est = programCost('new', { shares: { EMV: 0.04, MarketingOutreach: 0.06 }, incentives: 1000 });
    expect(est.find((l) => l.field === 'EMV')?.amount).toBeCloseTo(40);
    const scaled = programCost('new', { shares: { EMV: 0.1 }, incentives: 1000, budget: 2200 });
    expect(scaled.find((l) => l.field === 'EMV')?.amount).toBeCloseTo(200);
    expect(programCost('shell', { incentives: 1000 }).every((l) => l.amount === 0)).toBe(true);
  });
});

describe('measureRow', () => {
  it('writes the row over the template and keeps the 2nd baseline’s ratio', () => {
    const tpl = { CEInputID: 'T', PrgID: 'X', UnitkWh1stBaseline: 10, UnitkWh2ndBaseline: 5, MeasCode: 'M1', IOU_AC_Territory: 'SCE' };
    const out = measureRow(tpl, { ClaimID: 'SBX-1', UnitkWh1stBaseline: 20, NumUnits: 3, E3ClimateZone: '12' }, 'P1', 'PGE');
    expect(out).toMatchObject({ CEInputID: 'SBX-1', PrgID: 'P1', UnitkWh1stBaseline: 20, UnitkWh2ndBaseline: 10, NumUnits: 3, AC_Climate_Zone: '12', IOU_AC_Territory: 'PGE', MeasCode: 'M1' });
  });
});
