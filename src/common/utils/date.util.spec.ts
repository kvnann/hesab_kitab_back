import { describe, expect, it } from 'vitest';
import { todayIso } from './date.util';

describe('todayIso', () => {
  it('uses the business time zone, not UTC', () => {
    const lateUtc = new Date('2026-03-09T21:30:00Z');
    expect(todayIso(lateUtc, 'Asia/Baku')).toBe('2026-03-10');
    expect(todayIso(lateUtc, 'UTC')).toBe('2026-03-09');
  });

  it('defaults to Baku', () => {
    expect(todayIso(new Date('2026-12-31T20:00:00Z'))).toBe('2027-01-01');
  });
});
