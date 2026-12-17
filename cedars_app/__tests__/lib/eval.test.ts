import { describe, expect, it } from 'vitest';
import {
  addDays,
  checkResults,
  daysBetween,
  deliverableState,
  matchResult,
  mergeResults,
  parseCsvText,
  safeFileName,
  specificity,
  toCsv,
  type ResultRow,
} from '@/lib/eval';
import { readComment, readDeliverableChange, readStudy } from '@/lib/eval-input';

const r = (o: Partial<ResultRow>): ResultRow => ({
  studyId: 'S1508', programYear: 2025, pa: 'All', sector: 'All', measureId: 'All',
  grrKwh: null, grrTherm: null, ntgKwh: null, ntgTherm: null, note: null, ...o,
});

describe('dates', () => {
  it('adds calendar days across month ends', () => {
    expect(addDays('2026-12-04', 14)).toBe('2026-12-18');
    expect(addDays('2026-12-25', 10)).toBe('2027-01-04');
    expect(daysBetween('2026-12-17', '2026-12-18')).toBe(1);
  });
});

describe('deliverableState', () => {
  const today = '2026-12-17';
  it('is open while the window runs, including the closing day', () => {
    expect(deliverableState({ status: 'Final', postedAt: '2026-12-04', commentClose: '2026-12-18' }, today)).toBe('Open for comment');
    expect(deliverableState({ status: 'Draft', postedAt: '2026-12-04', commentClose: '2026-12-17' }, today)).toBe('Open for comment');
  });
  it('falls back to the stored status after the window', () => {
    expect(deliverableState({ status: 'Draft', postedAt: '2026-11-01', commentClose: '2026-11-15' }, today)).toBe('Comments closed');
    expect(deliverableState({ status: 'Final', postedAt: '2026-11-01', commentClose: '2026-11-15' }, today)).toBe('Final');
    expect(deliverableState({ status: 'Pending', postedAt: null, commentClose: null }, today)).toBe('Pending');
  });
  it('stays closed once staff close comments', () => {
    expect(deliverableState({ status: 'Draft Comment Closed', postedAt: '2026-12-10', commentClose: '2026-12-24' }, today)).toBe('Comments closed');
  });
});

describe('parseCsvText', () => {
  it('handles quotes, doubled quotes, CRLF and a BOM', () => {
    expect(parseCsvText('\uFEFFa,b\r\n"x, y","say ""hi"""\r\n\r\n')).toEqual([['a', 'b'], ['x, y', 'say "hi"']]);
  });
  it('round-trips toCsv', () => {
    const csv = toCsv(['A', 'B'], [['1,2', 'q"t'], [null, 3]]);
    expect(parseCsvText(csv)).toEqual([['A', 'B'], ['1,2', 'q"t'], ['', '3']]);
  });
});

describe('checkResults', () => {
  const ctx = { studies: new Set(['S1508', 'EE-2026-001']), claimYears: [2024, 2025, 2026], measures: new Set(['SWLG009']) };
  const head = 'StudyID,PrgYear,PA,Sector,MeasureID,GRR_kWh,GRR_Therm,NTG_kWh,NTG_Therm,Note';
  it('accepts a clean file and fills All', () => {
    const c = checkResults(parseCsvText(`${head}\nS1508,2025,,Industrial,,1.12,1.05,,,SEM\nS1508,PY2025,PGE,,SWLG009,0.82,,0.52,,`), ctx);
    expect(c.ok).toBe(true);
    expect(c.rows[0]).toMatchObject({ pa: 'All', sector: 'Industrial', measureId: 'All', grrKwh: 1.12, grrTherm: 1.05, ntgKwh: null });
    expect(c.rows[1]).toMatchObject({ programYear: 2025, pa: 'PGE', measureId: 'SWLG009', ntgKwh: 0.52 });
  });
  it('rejects unknown studies, PAs, sectors, out-of-range factors and duplicates', () => {
    const c = checkResults(
      parseCsvText(`${head}\nS9999,2025,,,,1,,,,\nS1508,2025,XYZ,,,1,,,,\nS1508,2025,,Spaceships,,1,,,,\nS1508,2025,,,,4,,,,\nS1508,2026,,,,1,,,,\nS1508,2026,,,,0.9,,,,\nS1508,2025,,Residential,,,,,,`),
      ctx,
    );
    expect(c.ok).toBe(false);
    const msgs = c.issues.filter((i) => i.level === 'error').map((i) => `${i.row}:${i.message}`);
    expect(msgs.some((m) => m.startsWith('2:') && m.includes('not on record'))).toBe(true);
    expect(msgs.some((m) => m.startsWith('3:') && m.includes('PA'))).toBe(true);
    expect(msgs.some((m) => m.startsWith('4:') && m.includes('Sector'))).toBe(true);
    expect(msgs.some((m) => m.startsWith('5:') && m.includes('outside'))).toBe(true);
    expect(msgs.some((m) => m.startsWith('7:') && m.includes('row 6'))).toBe(true);
    expect(msgs.some((m) => m.startsWith('8:') && m.includes('no factor'))).toBe(true);
  });
  it('warns, without blocking, for years and measures with no claims', () => {
    const c = checkResults(parseCsvText(`${head}\nS1508,2023,,,,1,,,,\nS1508,2025,,,NOPE1,1,,,,`), ctx);
    expect(c.ok).toBe(true);
    expect(c.issues.map((i) => i.level)).toEqual(['warning', 'warning']);
  });
  it('needs the key columns and a factor column', () => {
    expect(checkResults(parseCsvText('PrgYear,GRR_kWh\n2025,1'), ctx).ok).toBe(false);
    expect(checkResults(parseCsvText('StudyID,PrgYear,Note\nS1508,2025,x'), ctx).ok).toBe(false);
  });
});

describe('merge and match', () => {
  const portfolio = r({ grrKwh: 0.9 });
  const sector = r({ sector: 'Commercial', grrKwh: 0.93 });
  const measure = r({ measureId: 'SWLG009', grrKwh: 0.82 });
  const pa = r({ pa: 'PGE', grrKwh: 0.95 });
  it('ranks measure over sector over PA', () => {
    expect([specificity(measure), specificity(sector), specificity(pa), specificity(portfolio)]).toEqual([4, 2, 1, 0]);
    const all = [portfolio, sector, measure, pa];
    expect(matchResult({ programYear: 2025, pa: 'PGE', sector: 'Commercial', measureId: 'SWLG009' }, all)).toBe(measure);
    expect(matchResult({ programYear: 2025, pa: 'PGE', sector: 'Commercial', measureId: 'X' }, all)).toBe(sector);
    expect(matchResult({ programYear: 2025, pa: 'PGE', sector: 'Residential', measureId: 'X' }, all)).toBe(pa);
    expect(matchResult({ programYear: 2025, pa: 'SCE', sector: 'Residential', measureId: 'X' }, all)).toBe(portfolio);
    expect(matchResult({ programYear: 2024, pa: 'SCE', sector: 'Residential', measureId: 'X' }, all)).toBeNull();
  });
  it('replaces rows with the same key and keeps the rest', () => {
    const next = mergeResults([portfolio, sector], [r({ sector: 'Commercial', grrKwh: 0.7 })], false);
    expect(next).toHaveLength(2);
    expect(next.find((x) => x.sector === 'Commercial')?.grrKwh).toBe(0.7);
    expect(mergeResults([portfolio, sector], [measure], true)).toEqual([measure]);
  });
});

describe('safeFileName', () => {
  it('keeps a readable stem and the extension', () => {
    expect(safeFileName('SDG&E SEM PY2025 Workplan Comments.xlsx')).toBe('SDG_E_SEM_PY2025_Workplan_Comments.xlsx');
    expect(safeFileName('../../etc/passwd')).toBe('etc_passwd');
    expect(safeFileName('')).toBe('file');
  });
});

describe('form input', () => {
  it('reads a study and drops unknown values', () => {
    const s = readStudy({ name: '  Heat pump study ', admin: 'PGE', budget: '250000', start: '2027-01-01', end: '2026-01-01' });
    expect(s.ok).toBe(false);
    const ok = readStudy({ name: 'Heat pump study', admin: 'PGE', budget: '250000', sectors: ['Residential', 'Moon'], pys: [2025, 'x', 1900], status: 'Inferred', measures: ['SWWH042', 'bad id;'] });
    expect(ok.ok && ok.value).toMatchObject({ budget: 250000, sectors: ['Residential'], pys: [2025], status: null, measures: ['SWWH042'] });
    expect(readStudy({ name: 'x', admin: 'NOPE' }).ok).toBe(false);
  });
  it('keeps PDA sector tags on edit', () => {
    const s = readStudy({ name: 'x', admin: 'CPUC', sectors: ['Low Income'] }, ['Low Income']);
    expect(s.ok && s.value.sectors).toEqual(['Low Income']);
  });
  it('reads a comment', () => {
    expect(readComment({ author: '', body: 'x' }).ok).toBe(false);
    const c = readComment({ author: 'A. Ruiz', body: 'Please weight by claimed savings.', role: 'Hacker', onBehalf: 'SCE' });
    expect(c.ok && c.value).toMatchObject({ role: 'Public', onBehalf: 'SCE' });
  });
  it('reads a deliverable change', () => {
    expect(readDeliverableChange({}).ok).toBe(false);
    expect(readDeliverableChange({ status: 'Bogus' }).ok).toBe(false);
    expect(readDeliverableChange({ due: '2027-13-45' }).ok).toBe(false);
    const d = readDeliverableChange({ status: 'Final', due: '', closeComments: true });
    expect(d.ok && d.value).toEqual({ status: 'Final', due: null, closeComments: true });
  });
});
