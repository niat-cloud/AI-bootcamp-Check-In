/**
 * What the numbers on the Registrations page mean, and when they are enough to act on. Every threshold lives
 * here, so the page, the decisions and the tests can't disagree. Pure: numbers in, numbers out.
 *
 * Turnout  = booked a date and came that day ÷ booked it. The page calls it "show-up"; it has no other meaning.
 * Ratio    = everyone in the room ÷ booked. Used only to forecast, and never shown as a show-up rate.
 */

/** Fewer people than this make a show-up rate too noisy to compare. */
export const MIN_TO_COMPARE = 20;
/** A forecast needs this many past events in the city, and looks at no more than this many. */
export const MIN_EVENTS = 3;
export const RECENT_EVENTS = 6;
/** An event with fewer bookings (a trial, a private group) says nothing about the usual ones. */
export const MIN_BOOKED = 20;
/**
 * No forecast further ahead than this. Replaying the past events of the two large cities, the forecast was off by
 * 11 to 13% (median) two to four days ahead, 20% at five days, and about a third from a week on.
 */
export const MAX_DAYS_AHEAD = 7;
/** The range shown with a forecast, as a share of it. It held every one of those events up to five days ahead. */
export const RANGE = { low: 0.7, high: 1.4 };
/** The booking pace compares this many full days with the same days before past events. */
export const PACE_DAYS = 3;

// ---- Comparing sources and callers ----

/** expected: how many of `due` would have come at each event's own turnout. variance: how far luck alone moves that. */
export interface Result { due: number; came: number; expected: number; variance: number }
export type Verdict = 'above' | 'below' | 'unclear' | 'too_few';

/** How many more (or fewer) came than the same people would have at each event's turnout. */
export const edge = (r: Result) => r.came - r.expected;
/** The same difference, in standard deviations. */
export const edgeZ = (r: Result) => (r.variance > 0 ? edge(r) / Math.sqrt(r.variance) : 0);

/** Whether the difference is larger than chance alone would often give. */
export function verdict(r: Result): Verdict {
  if (r.due < MIN_TO_COMPARE) return 'too_few';
  const z = edgeZ(r);
  return z > 2 ? 'above' : z < -2 ? 'below' : 'unclear';
}

/**
 * Strong enough to change who gets students to call. With some thirty sources and callers side by side, one or two
 * pass the test above by luck, so this asks for more people, a larger gap, and the same direction early and late.
 */
export function standsOut(all: Result, late: Result): 'above' | 'below' | null {
  if (all.due < 100 || Math.abs(edgeZ(all)) < 3) return null;
  const early = edge(all) - edge(late);
  const side = Math.sign(edge(all));
  return Math.sign(early) === side && Math.sign(edge(late)) === side ? (side > 0 ? 'above' : 'below') : null;
}

// ---- Forecasting an event ----

export interface PastDate {
  booked: number;
  attended: number;
  /** Bookings by how many days before the date they were made; index 0 = on the day itself. */
  ahead: number[];
}

export interface Forecast {
  /** How many will probably be in the room, and the range to plan for. */
  likely: number; low: number; high: number;
  /** Bookings that usually still arrive from today on. */
  toCome: number;
  /** People in the room for each booking, over the same past events. */
  ratio: number;
  events: number;
}
export type NoForecast = 'few_events' | 'too_early';

const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
const median = (list: number[]) => {
  const s = [...list].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
/** The events a forecast learns from. `past` is one city's, newest first. */
const usable = (past: PastDate[]) => past.filter((p) => p.booked >= MIN_BOOKED && p.attended > 0).slice(0, RECENT_EVENTS);

/** People in the room for each booking at the city's recent events, or null with too few of them. */
export function roomRatio(past: PastDate[]): number | null {
  const recent = usable(past);
  return recent.length < MIN_EVENTS ? null : sum(recent.map((p) => p.attended)) / sum(recent.map((p) => p.booked));
}

/**
 * Who will come: the bookings up to yesterday, plus what usually still arrives in the days left, at the city's
 * usual turnout. Added rather than scaled up, because a date that opens late has next to nothing to scale.
 * Today's bookings are left out: the day isn't over.
 */
export function forecast(bookedBeforeToday: number, daysLeft: number, past: PastDate[]): Forecast | NoForecast {
  const ratio = roomRatio(past);
  if (ratio === null) return 'few_events';
  if (daysLeft > MAX_DAYS_AHEAD) return 'too_early';
  const recent = usable(past);
  const toCome = median(recent.map((p) => sum(p.ahead.slice(0, daysLeft + 1))));
  const likely = (bookedBeforeToday + toCome) * ratio;
  return {
    likely: Math.round(likely), low: Math.round(likely * RANGE.low), high: Math.round(likely * RANGE.high),
    toCome: Math.round(toCome), ratio, events: recent.length,
  };
}

/** Bookings over the last full days, and how many the same days usually bring. Null when there is nothing to compare. */
export function pace(ahead: number[], daysLeft: number, past: PastDate[]): { recent: number; usual: number } | null {
  const recent = usable(past);
  if (recent.length < MIN_EVENTS || daysLeft > MAX_DAYS_AHEAD) return null;
  const window = (list: number[]) => sum(list.slice(daysLeft + 1, daysLeft + 1 + PACE_DAYS));
  return { recent: window(ahead), usual: Math.round(median(recent.map((p) => window(p.ahead)))) };
}
