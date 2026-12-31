import { describe, expect, it } from 'vitest';
import { edge, forecast, pace, roomRatio, standsOut, verdict, type PastDate } from '../src/lib/metrics.js';

/** An event's bookings by days ahead: 10 a day over the last ten days, unless given. */
const past = (attended: number, ahead = Array(10).fill(10) as number[]): PastDate => ({ attended, ahead, booked: ahead.reduce((a, b) => a + b, 0) });

describe('comparing sources and callers', () => {
  const r = (due: number, came: number, rate: number) => ({ due, came, expected: due * rate, variance: due * rate * (1 - rate) });

  it('says nothing about fewer than 20 people', () => {
    expect(verdict(r(19, 19, 0.3))).toBe('too_few');
    expect(verdict(r(20, 20, 0.3))).toBe('above');
    expect(verdict({ due: 0, came: 0, expected: 0, variance: 0 })).toBe('too_few');
  });

  it('calls a small difference unclear', () => {
    expect(edge(r(100, 36, 0.3))).toBeCloseTo(6);
    expect(verdict(r(100, 36, 0.3))).toBe('unclear');
    expect(verdict(r(100, 15, 0.3))).toBe('below');
    // Everyone at the event came: no luck involved, and no difference either.
    expect(verdict({ due: 30, came: 30, expected: 30, variance: 0 })).toBe('unclear');
  });

  it('only singles someone out with enough people, a large gap, and the same direction early and late', () => {
    expect(standsOut(r(200, 90, 0.3), r(100, 45, 0.3))).toBe('above');
    expect(standsOut(r(200, 30, 0.3), r(100, 15, 0.3))).toBe('below');
    expect(standsOut(r(99, 60, 0.3), r(50, 30, 0.3))).toBeNull(); // too few
    expect(standsOut(r(200, 75, 0.3), r(100, 38, 0.3))).toBeNull(); // could be luck
    expect(standsOut(r(200, 30, 0.3), r(100, 31, 0.3))).toBeNull(); // was behind, has caught up
  });
});

describe('forecasting an event', () => {
  it('adds what usually still arrives, at the usual turnout', () => {
    // 3 days before, 40 of the usual 100 bookings are still to come, and 40 of 100 booked end up in the room.
    const history = [past(40), past(40), past(40)];
    expect(roomRatio(history)).toBeCloseTo(0.4);
    expect(forecast(60, 3, history)).toMatchObject({ likely: 40, low: 28, high: 56, toCome: 40, events: 3 });
  });

  it('still works for a date that opened late and has no bookings yet', () => {
    expect(forecast(0, 3, [past(40), past(40), past(40)])).toMatchObject({ likely: 16, toCome: 40 });
  });

  it('gives no number with too few events or too far ahead', () => {
    expect(forecast(60, 3, [past(40), past(40)])).toBe('few_events');
    // A trial with 12 people and an event nobody was checked in at don't count.
    expect(forecast(60, 3, [past(40), past(40), past(10, [12]), past(0)])).toBe('few_events');
    expect(forecast(60, 8, [past(40), past(40), past(40)])).toBe('too_early');
  });

  it('looks at the last six events only', () => {
    const recent = Array.from({ length: 6 }, () => past(40));
    expect(roomRatio([...recent, past(100), past(100)])).toBeCloseTo(0.4);
  });

  it('compares the last three full days with the same days before past events', () => {
    const history = [past(40), past(40), past(40)];
    // Two days left: days 3, 4 and 5 before the date are over; today (day 2) isn't.
    expect(pace([0, 0, 99, 4, 3, 2, 50, 0], 2, history)).toEqual({ recent: 9, usual: 30 });
    expect(pace([0, 0, 0, 4], 2, history.slice(1))).toBeNull();
  });
});
