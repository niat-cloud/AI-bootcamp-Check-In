import { type Forecast, type NoForecast } from './metrics.js';

/**
 * What the registrations need someone to decide. Pure: the facts go in, the decisions come out, most urgent
 * first. A decision carries numbers, not sentences; the page words them.
 */

/** Dates further away than this can wait. */
export const HORIZON_DAYS = 14;
/** A hall expected to be emptier than this needs more bookings. */
export const FULL_ENOUGH = 0.75;
/** Bookings are slow below this share of the usual pace, once the usual pace is worth measuring. */
const SLOW = 0.6;
const MIN_PACE = 10;
/** Fewer people than this don't fill the smallest hall used so far. A judgement by the team, not a measurement. */
export const SMALL_EVENT = 25;
/** Fewer people than this are not a decision; they are still in the lists. */
export const MIN_GROUP = 5;

/** One city on one date: what is booked and what is prepared for it. Two events on a date share its bookings. */
export interface DateFacts {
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
/** People whose date passed without any event on record, and who have neither come nor booked again since. */
export interface Unserved { city: string; label: string; date: string; people: number }
/** A caller (code) or a source without callers, whose students come clearly more or less often than usual. */
export interface CreditFacts { source: string; code: string | null; name: string | null; side: 'above' | 'below'; due: number; came: number; extra: number }

export interface Facts { dates: DateFacts[]; unserved: Unserved[]; credits: CreditFacts[]; unnamedCodes: number }

export type DecisionKind = 'fill' | 'overflow' | 'small' | 'no_seats' | 'no_event' | 'remind' | 'unserved' | 'credit_up' | 'credit_down' | 'name_codes';
export type Urgency = 'now' | 'this_week' | 'later';
export interface Decision {
  id: string; kind: DecisionKind; urgency: Urgency;
  /** owner: whoever runs registrations day to day. management: money, dates and people. */
  who: 'owner' | 'management';
  city: string | null; label: string | null; date: string | null; daysLeft: number | null; eventId: number | null;
  source: string | null; code: string | null; name: string | null;
  numbers: Record<string, number>;
}

const NOTHING = { city: null, label: null, date: null, daysLeft: null, eventId: null, source: null, code: null, name: null };
const RANK: Record<Urgency, number> = { now: 0, this_week: 1, later: 2 };
/** Within one urgency and day, what has to be settled before the rest makes sense. */
const ORDER: DecisionKind[] = ['no_event', 'small', 'no_seats', 'overflow', 'fill', 'remind', 'unserved', 'name_codes', 'credit_up', 'credit_down'];

export const isSlow = (p: DateFacts['pace']) => p !== null && p.usual >= MIN_PACE && p.recent < SLOW * p.usual;

function forDate(d: DateFacts): Decision[] {
  if (d.daysLeft > HORIZON_DAYS) return [];
  const about = (kind: DecisionKind, who: Decision['who'], numbers: Record<string, number>): Decision => ({
    ...NOTHING, id: `${kind}:${d.city}:${d.date}`, kind, who, urgency: d.daysLeft <= 7 ? 'now' : 'this_week',
    city: d.city, label: d.label, date: d.date, daysLeft: d.daysLeft, eventId: d.eventId, numbers,
  });
  if (d.eventId === null) {
    return d.booked ? [about('no_event', 'management', { booked: d.booked, ...(d.ifStopped !== null && { usual: d.ifStopped }) })] : [];
  }
  const out: Decision[] = [];
  const f = d.forecast;
  if (!d.seats) out.push(about('no_seats', 'owner', { booked: d.booked }));
  // On the day itself the event's own dashboard takes over.
  if (f && d.daysLeft > 0) {
    if (f.likely < SMALL_EVENT) out.push(about('small', 'management', { likely: f.likely, booked: d.booked }));
    else if (d.seats && f.likely > d.seats) out.push(about('overflow', 'owner', { likely: f.likely, high: f.high, seats: d.seats, short: f.likely - d.seats }));
    else if (d.seats && (f.likely < FULL_ENOUGH * d.seats || (isSlow(d.pace) && f.low < FULL_ENOUGH * d.seats))) {
      out.push(about('fill', 'owner', {
        likely: f.likely, low: f.low, high: f.high, seats: d.seats, open: d.seats - f.likely, more: Math.ceil((d.seats - f.likely) / f.ratio), toCome: f.toCome,
        ...(isSlow(d.pace) && { recent: d.pace!.recent, usual: d.pace!.usual }),
      }));
    }
  }
  if (d.remind >= MIN_GROUP && d.daysLeft > 0 && d.daysLeft <= 7) out.push({ ...about('remind', 'owner', { people: d.remind }), urgency: d.daysLeft <= 3 ? 'now' : 'this_week' });
  return out;
}

export function decide(facts: Facts): Decision[] {
  const nextIn = (city: string) => facts.dates.filter((d) => d.city === city && d.eventId !== null && d.daysLeft > 0).sort((a, b) => a.daysLeft - b.daysLeft)[0];
  const decisions = [
    ...facts.dates.flatMap(forDate),
    ...facts.unserved.filter((u) => u.people >= MIN_GROUP).map((u): Decision => {
      const next = nextIn(u.city);
      return { ...NOTHING, id: `unserved:${u.city}:${u.date}`, kind: 'unserved', who: 'owner', urgency: next && next.daysLeft <= 7 ? 'now' : 'this_week',
        city: u.city, label: u.label, date: u.date, daysLeft: next?.daysLeft ?? null, eventId: next?.eventId ?? null, numbers: { people: u.people } };
    }),
    ...facts.credits.map((c): Decision => ({
      ...NOTHING, id: `credit:${c.source}:${c.code ?? ''}`, kind: c.side === 'above' ? 'credit_up' : 'credit_down', who: 'management', urgency: 'later',
      source: c.source, code: c.code, name: c.name, numbers: { due: c.due, came: c.came, extra: c.extra },
    })),
    ...(facts.unnamedCodes ? [{ ...NOTHING, id: 'name_codes', kind: 'name_codes', who: 'management', urgency: 'later', numbers: { codes: facts.unnamedCodes } } satisfies Decision] : []),
  ];
  return decisions.sort((a, b) => RANK[a.urgency] - RANK[b.urgency] || (a.daysLeft ?? 99) - (b.daysLeft ?? 99)
    || ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || Math.abs(b.numbers.extra ?? b.numbers.people ?? 0) - Math.abs(a.numbers.extra ?? a.numbers.people ?? 0));
}
