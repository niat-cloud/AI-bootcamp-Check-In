import { cityLabel } from '../lib/cities.js';
import { decide, HORIZON_DAYS, type CreditFacts, type DateFacts } from '../lib/decisions.js';
import { forecast, pace, roomRatio, type PastDate } from '../lib/metrics.js';
import { MAX_DAYS_AHEAD as LONGEST_LEAD } from '../lib/registrationRow.js';
import { bookingFacts, registrationInsights, type Filters, type Scope } from './registrationInsights.js';

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);

/** How far back a date without an event is still worth a call. */
const UNSERVED_DAYS = 14;

/** Everything on the "Decide now" view: the dates ahead, what they need, and each city at a glance. */
export async function decisionsPage(scope: Scope, f: Pick<Filters, 'state' | 'city'>, canName: boolean) {
  const insights = await registrationInsights(scope, f);
  const { today, events, totals } = insights;
  // One after the other: check-in shares the same few database connections.
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - UNSERVED_DAYS * 86_400_000).toISOString().slice(0, 10);
  const cities = f.city || f.state || scope.cities ? insights.cities.map((c) => c.city) : null;
  const { curve, unserved } = await bookingFacts(cities, since);

  /** Per city and date: its bookings by days ahead. Times later than the date itself are typing errors. */
  const dates = new Map<string, { city: string; date: string; ahead: number[]; booked: number; remind: number; eventId: number | null; seats: number; attended: number }>();
  const at = (city: string, date: string) => {
    const key = `${city}|${date}`;
    if (!dates.has(key)) dates.set(key, { city, date, ahead: Array(LONGEST_LEAD + 1).fill(0), booked: 0, remind: 0, eventId: null, seats: 0, attended: 0 });
    return dates.get(key)!;
  };
  for (const c of curve) {
    const d = at(c.city, c.date);
    d.booked += c.n;
    d.remind += c.remind;
    if (c.ahead !== null && c.ahead >= 0 && c.ahead <= LONGEST_LEAD) d.ahead[c.ahead] += c.n;
  }
  for (const e of events) {
    if (!e.city) continue;
    const d = at(e.city, e.date);
    d.eventId ??= e.id;
    d.seats += e.seats;
    d.attended += e.attended;
  }
  const all = [...dates.values()].sort((a, b) => b.date.localeCompare(a.date));
  const past = new Map<string, PastDate[]>();
  for (const d of all) if (d.date < today && d.eventId !== null) past.set(d.city, [...(past.get(d.city) ?? []), d]);

  const ahead = all.filter((d) => d.date >= today).reverse().map((d): DateFacts => {
    const history = past.get(d.city) ?? [];
    const daysLeft = daysBetween(today, d.date);
    const ratio = roomRatio(history);
    const result = d.eventId === null ? null : forecast(d.booked - (d.ahead[daysLeft] ?? 0), daysLeft, history);
    return {
      city: d.city, label: cityLabel(d.city), date: d.date, daysLeft, eventId: d.eventId, booked: d.booked, seats: d.seats, remind: d.remind,
      forecast: typeof result === 'string' ? null : result, noForecast: typeof result === 'string' ? result : null,
      pace: d.eventId === null ? null : pace(d.ahead, daysLeft, history), ifStopped: ratio === null ? null : Math.round(d.booked * ratio),
    };
  });

  // A source with callers is judged by them; one without, as a whole.
  const credits = insights.sources
    .flatMap((s) => (s.codes.length ? s.codes.map((c) => ({ ...c, code: c.code as string | null, source: s.source })) : [{ ...s, code: null, name: null }]))
    .flatMap(({ source, code, name, standsOut: side, due, came, extra }): CreditFacts[] => (side ? [{ source, code, name, side, due, came, extra }] : []));
  const held = events.filter((e) => e.held && e.booked && e.date < today);
  const showUp = (list: typeof held) => ({ events: list.length, booked: sum(list.map((e) => e.booked)), came: sum(list.map((e) => e.bookedCame)) });
  const registeredFrom = (from: number, to: number) => sum(insights.days.filter((d) => { const ago = daysBetween(d.day, today); return ago >= to && ago <= from; }).map((d) => d.registered));
  const intoWeek = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;

  return {
    today,
    decisions: decide({
      dates: ahead, credits, unserved: unserved.map((u) => ({ ...u, label: cityLabel(u.city) })),
      unnamedCodes: canName ? insights.sources.flatMap((s) => s.codes).filter((c) => !c.name).length : 0,
    }),
    dates: ahead.filter((d) => d.daysLeft <= HORIZON_DAYS || d.booked || d.eventId !== null),
    summary: {
      registered: totals.registered, attended: totals.attended, again: totals.again,
      /** Since Monday, and the same days of the week before. */
      week: registeredFrom(intoWeek, 0), weekBefore: registeredFrom(intoWeek + 7, 7),
      showUp: showUp(held.slice(0, 4)), showUpBefore: showUp(held.slice(4, 8)),
    },
    weeks: insights.weeks,
    cities: insights.cities.map((c) => ({ ...c, lastEvent: all.find((d) => d.city === c.city && d.eventId !== null && d.attended && d.date < today)?.date ?? null })),
  };
}
