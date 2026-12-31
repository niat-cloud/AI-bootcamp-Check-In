import { cityLabel } from '../lib/cities.js';
import { forecast, pace, roomRatio, type Forecast, type NoForecast, type PastDate } from '../lib/metrics.js';
import { MAX_DAYS_AHEAD as LONGEST_LEAD } from '../lib/registrationRow.js';
import { bookingFacts, registrationInsights, type Filters, type Scope } from './registrationInsights.js';

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);

/** How far back a date without an event is still worth a call, and how few people are not worth a line. */
const UNSERVED_DAYS = 14;
const MIN_UNSERVED = 5;

/** One city on one date ahead: what is booked and what is prepared for it. Two events on a date share its bookings. */
export interface DateAhead {
  city: string; label: string; date: string; daysLeft: number;
  /** The check-in event to open for it. Null: people booked a date nobody has created an event for. */
  eventId: number | null;
  booked: number;
  /** Seats in the rooms that are switched on. */
  seats: number;
  /** Booked more than a week ahead: the least likely to come, so the first to remind. */
  remind: number;
  forecast: Forecast | null;
  noForecast: NoForecast | null;
  /** Bookings in the last three full days, and how many those days usually bring. */
  pace: { recent: number; usual: number } | null;
  /** What today's bookings alone would usually bring. Null with too few past events. */
  ifStopped: number | null;
}

type Insights = Awaited<ReturnType<typeof registrationInsights>>;

/** Everything on the Registrations dashboard: the shared numbers, the dates ahead, and how this week compares. */
export async function registrationsDashboard(scope: Scope, f: Filters) {
  const insights = await registrationInsights(scope, f);
  const { today, events } = insights;
  // The dates ahead are about everyone booked for them: with one date, source or caller chosen they would mislead.
  const ahead = f.slot || f.source || f.code ? null : await datesAhead(insights, f.city || f.state || scope.cities ? insights.cities.map((c) => c.city) : null);

  const held = events.filter((e) => e.held && e.booked && e.date < today);
  const showUp = (list: typeof held) => ({ events: list.length, booked: sum(list.map((e) => e.booked)), came: sum(list.map((e) => e.bookedCame)) });
  const registeredFrom = (from: number, to: number) => sum(insights.days.filter((d) => { const ago = daysBetween(d.day, today); return ago >= to && ago <= from; }).map((d) => d.registered));
  const intoWeek = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;

  return {
    ...insights,
    cities: insights.cities.map((c) => ({ ...c, lastEvent: events.find((e) => e.city === c.city && e.attended && e.date < today)?.date ?? null })),
    dates: ahead?.dates ?? null,
    /** Dates that passed without an event on record, and how many of their people have neither come nor booked again. */
    unserved: ahead?.unserved ?? [],
    /** Since Monday, and the same days of the week before. */
    week: registeredFrom(intoWeek, 0), weekBefore: registeredFrom(intoWeek + 7, 7),
    showUp: showUp(held.slice(0, 4)), showUpBefore: showUp(held.slice(4, 8)),
  };
}

async function datesAhead({ today, events }: Insights, cities: string[] | null) {
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - UNSERVED_DAYS * 86_400_000).toISOString().slice(0, 10);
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

  return {
    dates: all.filter((d) => d.date >= today).reverse().map((d): DateAhead => {
      const history = past.get(d.city) ?? [];
      const daysLeft = daysBetween(today, d.date);
      const ratio = roomRatio(history);
      const result = d.eventId === null ? null : forecast(d.booked - (d.ahead[daysLeft] ?? 0), daysLeft, history);
      return {
        city: d.city, label: cityLabel(d.city), date: d.date, daysLeft, eventId: d.eventId, booked: d.booked, seats: d.seats, remind: d.remind,
        forecast: typeof result === 'string' ? null : result, noForecast: typeof result === 'string' ? result : null,
        pace: d.eventId === null ? null : pace(d.ahead, daysLeft, history), ifStopped: ratio === null ? null : Math.round(d.booked * ratio),
      };
    }),
    unserved: unserved.filter((u) => u.people >= MIN_UNSERVED).map((u) => ({ ...u, label: cityLabel(u.city) })).sort((a, b) => b.people - a.people),
  };
}
