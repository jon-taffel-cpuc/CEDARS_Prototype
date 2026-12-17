import { describe, expect, it } from 'vitest';
import { cyclePace, defaultQuarter, dueDate, jobs, tabOpen, yearPace, yearStatus } from '@/lib/programs-calendar';

// The data as loaded: 2024 and 2025 complete, 2026 Q1 loaded, Q2 held.
const cal = {
  loaded: ['2024Q1', '2024Q2', '2024Q3', '2024Q4', '2025Q1', '2025Q2', '2025Q3', '2025Q4', '2026Q1'],
  held: ['2026Q2'],
};
const today = '2026-12-17';

describe('jobs', () => {
  it('follows the data for claims and the calendar for the rest', () => {
    const J = Object.fromEntries(jobs(2026, today, cal).map((j) => [j.key, j.state]));
    expect(J).toMatchObject({ plan: 'done', tual: 'done', start: 'done', q1: 'done', q2: 'held', q3: 'late', q4: 'todo', ar: 'todo', ep: 'todo' });
  });
  it('makes the annual report late when quarters are missing past its date', () => {
    const J = Object.fromEntries(jobs(2025, '2026-06-01', { loaded: cal.loaded.filter((q) => q !== '2025Q4'), held: [] }).map((j) => [j.key, j.state]));
    expect(J.ar).toBe('late');
    expect(J.q4).toBe('late');
  });
  it('dates Q4 claims in March of the next year', () => {
    expect(dueDate(2026, 'Q4')).toBe('2027-03-01');
    expect(dueDate(2026, 'Q1')).toBe('2026-06-01');
  });
});

describe('yearStatus and tabs', () => {
  it('labels each year of the cycle', () => {
    expect(yearStatus(2024, today, cal)).toBe('Closed');
    expect(yearStatus(2025, today, cal)).toBe('Closed');
    expect(yearStatus(2026, today, cal)).toBe('Active');
    expect(yearStatus(2027, today, cal)).toBe('Approved');
    expect(yearStatus(2027, '2026-03-01', cal)).toBe('Planned');
  });
  it('opens only the Overview before a year starts', () => {
    expect(tabOpen('overview', 2027, today)).toBe(true);
    expect(tabOpen('claims', 2027, today)).toBe(false);
    expect(tabOpen('claims', 2026, today)).toBe(true);
  });
  it('starts File claims on the latest loaded quarter', () => {
    expect(defaultQuarter(2026, today, cal)).toBe('Q1');
    expect(defaultQuarter(2027, today, cal)).toBe('Q1');
    expect(defaultQuarter(2025, today, cal)).toBe('Q4');
  });
});

describe('pace', () => {
  it('scales the year by quarters loaded', () => {
    expect(yearPace(2026, 1, today)).toBe(0.25);
    expect(yearPace(2027, 0, today)).toBe(0);
  });
  it('scales the 2024-2027 cycle by quarters loaded so far', () => {
    expect(cyclePace(2026, { 2024: 4, 2025: 4, 2026: 1 })).toBeCloseTo(9 / 16);
    expect(cyclePace(2024, { 2024: 4, 2025: 4 })).toBe(0.25);
  });
});
