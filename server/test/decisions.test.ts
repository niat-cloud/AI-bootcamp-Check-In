import { describe, expect, it } from 'vitest';
import { decide, type DateFacts, type Facts } from '../src/lib/decisions.js';

const forecast = (likely: number, ratio = 0.4) => ({ likely, low: Math.round(likely * 0.7), high: Math.round(likely * 1.4), toCome: 50, ratio, events: 6 });
const date = (o: Partial<DateFacts> = {}): DateFacts => ({
  city: 'hyderabad', label: 'Hyderabad', date: '2027-01-03', daysLeft: 3, eventId: 1, booked: 200, seats: 150, remind: 0,
  forecast: forecast(140), noForecast: null, pace: { recent: 60, usual: 60 }, ifStopped: 80, ...o,
});
const run = (o: Partial<Facts>) => decide({ dates: [], unserved: [], credits: [], unnamedCodes: 0, ...o });
const kinds = (o: Partial<Facts>) => run(o).map((d) => d.kind);

describe('decide', () => {
  it('has nothing to say when an event is on track', () => {
    expect(run({ dates: [date()] })).toEqual([]);
  });

  it('asks for more bookings when the hall will be emptier than three quarters', () => {
    const [d] = run({ dates: [date({ forecast: forecast(100) })] });
    expect(d).toMatchObject({ kind: 'fill', who: 'owner', urgency: 'now', eventId: 1, numbers: { likely: 100, seats: 150, open: 50, more: 125, toCome: 50 } });
    expect(d.numbers).not.toHaveProperty('recent');
  });

  it('asks sooner when bookings have slowed, because the forecast expects the usual pace', () => {
    const slow = { recent: 20, usual: 60 };
    expect(run({ dates: [date({ forecast: forecast(130), pace: slow })] })).toMatchObject([{ kind: 'fill', numbers: { recent: 20, usual: 60 } }]);
    expect(kinds({ dates: [date({ forecast: forecast(130) })] })).toEqual([]);
    // Too few usual bookings to call it slow.
    expect(kinds({ dates: [date({ forecast: forecast(130), pace: { recent: 1, usual: 8 } })] })).toEqual([]);
  });

  it('asks for seats when more will come than fit, or when there are no rooms', () => {
    expect(run({ dates: [date({ forecast: forecast(180) })] })).toMatchObject([{ kind: 'overflow', numbers: { short: 30, seats: 150 } }]);
    expect(kinds({ dates: [date({ seats: 0 })] })).toEqual(['no_seats']);
  });

  it('questions an event too small to run instead of asking to fill it', () => {
    expect(run({ dates: [date({ forecast: forecast(12) })] })).toMatchObject([{ kind: 'small', who: 'management' }]);
  });

  it('reports a date with bookings and no event, and leaves an empty one alone', () => {
    const none = { eventId: null, seats: 0, forecast: null, pace: null };
    expect(run({ dates: [date({ ...none, booked: 11, ifStopped: 3 })] })).toMatchObject([{ kind: 'no_event', who: 'management', urgency: 'now', numbers: { booked: 11, usual: 3 } }]);
    expect(run({ dates: [date({ ...none, booked: 11, ifStopped: null, daysLeft: 10 })] })[0]).toMatchObject({ urgency: 'this_week', numbers: { booked: 11 } });
    expect(kinds({ dates: [date({ ...none, booked: 0 })] })).toEqual([]);
    expect(kinds({ dates: [date({ ...none, daysLeft: 15 })] })).toEqual([]);
  });

  it('reminds early bookers in the last week, urgently in the last three days', () => {
    expect(run({ dates: [date({ remind: 30 })] })).toMatchObject([{ kind: 'remind', urgency: 'now', numbers: { people: 30 } }]);
    expect(run({ dates: [date({ remind: 30, daysLeft: 6 })] })).toMatchObject([{ kind: 'remind', urgency: 'this_week' }]);
    expect(kinds({ dates: [date({ remind: 30, daysLeft: 9 })] })).toEqual([]);
    expect(kinds({ dates: [date({ remind: 4 })] })).toEqual([]);
  });

  it('leaves the event day to the event’s own dashboard', () => {
    expect(kinds({ dates: [date({ daysLeft: 0, forecast: forecast(50), remind: 30 })] })).toEqual([]);
  });

  it('invites people whose date had no event, urgently when their city has one soon', () => {
    const unserved = [{ city: 'hyderabad', label: 'Hyderabad', date: '2026-12-27', people: 50 }];
    expect(run({ unserved })).toMatchObject([{ kind: 'unserved', urgency: 'this_week', eventId: null }]);
    expect(run({ unserved, dates: [date()] })).toMatchObject([{ kind: 'unserved', urgency: 'now', eventId: 1 }]);
    expect(run({ unserved, dates: [date({ city: 'bengaluru' })] })).toMatchObject([{ kind: 'unserved', urgency: 'this_week' }]);
  });

  it('puts the most urgent first and people last', () => {
    expect(kinds({
      dates: [date({ daysLeft: 10, eventId: null }), date({ forecast: forecast(80), remind: 5 })], unnamedCodes: 3,
      credits: [{ source: 's', code: 'A', name: null, side: 'below', due: 200, came: 30, extra: -30 }, { source: 's', code: 'B', name: null, side: 'above', due: 200, came: 90, extra: 30 }],
    })).toEqual(['fill', 'remind', 'no_event', 'name_codes', 'credit_up', 'credit_down']);
  });
});
