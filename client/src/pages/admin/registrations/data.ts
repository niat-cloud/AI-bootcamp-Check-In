import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../../lib/api';

/** Shared by the Registrations page's views: what the server sends, and the filters in the address bar. */

export interface CodeOption { code: string; name: string | null }

export interface Overview {
  total: number;
  cities: { city: string; label: string; state: string; people: number; attended: number; bookings: number;
    slots: { slot: string | null; people: number; attended: number }[] }[];
  sources: { source: string | null; codes: CodeOption[] }[];
  needsCity: { text: string; count: number }[];
  cityChoices: { city: string; label: string }[];
  sync: { channel: 'sheet' | 'platform' | 'file'; lastSeenAt: string; lastRowsAt: string | null;
    lastResult?: { rejected: { row: number; reason: string }[] } | null }[];
  configured: boolean;
}

/**
 * registered: people. due: their date has passed and had a check-in event. came: on that date, of those.
 * missed: due, and never came. attended: came to any event. upcoming: their date is still ahead.
 */
export interface Count { registered: number; due: number; came: number; missed: number; attended: number; upcoming: number }
/** extra: how many more (or fewer) came than the same people would at each event's average. The server judges it. */
export interface Credited extends Count { expected: number; extra: number; verdict: 'above' | 'below' | 'unclear' | 'too_few' }
/** weeks: registrations per week, for the Mondays the page sends alongside. */
export type City = Count & { city: string; label: string; state: string; weeks: number[] };

export interface Insights {
  today: string;
  totals: Count & { attendedOther: number; again: number; unregistered: number | null };
  weeks: string[];
  cities: City[];
  sources: (Credited & { source: string; codes: (Credited & CodeOption)[]; uncoded: Credited | null })[];
  colleges: { total: number; rows: (Count & { name: string; spellings: number })[] };
  /** People by the day they registered. */
  days: { day: string; registered: number }[];
  /** Show-up by how long before their date people registered: 0 = up to 2 days, 1 = 3 to 7, 2 = more. */
  lead: { bucket: number; due: number; came: number }[];
  /** Where attendees come from, by what they said at check-in. known: how many named a place we recognise. */
  areas: { city: string; label: string; attended: number; known: number; outside: number;
    zones: { zone: string; people: number; areas: { area: string; people: number }[] }[] }[];
  /** held: someone checked in, so there is a show-up rate to speak of. */
  events: { id: number; name: string; date: string; status: string; held: boolean; location: string | null; city: string | null; seats: number;
    booked: number; bookedCame: number; otherCame: number; cameAgain: number; walkIns: number; attended: number }[];
}

/** One city on one date ahead. */
export interface DateAhead {
  city: string; label: string; date: string; daysLeft: number; eventId: number | null; booked: number; seats: number; remind: number;
  forecast: { likely: number; low: number; high: number; toCome: number; ratio: number; events: number } | null;
  noForecast: 'few_events' | 'too_early' | null;
  pace: { recent: number; usual: number } | null;
  ifStopped: number | null;
}
export interface Decision {
  id: string;
  kind: 'fill' | 'overflow' | 'small' | 'no_seats' | 'no_event' | 'remind' | 'unserved' | 'credit_up' | 'credit_down' | 'name_codes';
  urgency: 'now' | 'this_week' | 'later'; who: 'owner' | 'management';
  city: string | null; label: string | null; date: string | null; daysLeft: number | null; eventId: number | null;
  source: string | null; code: string | null; name: string | null;
  numbers: Partial<Record<string, number>>;
}
interface ShowUp { events: number; booked: number; came: number }
export interface Decisions {
  today: string;
  decisions: Decision[];
  dates: DateAhead[];
  summary: { registered: number; attended: number; again: number; week: number; weekBefore: number; showUp: ShowUp; showUpBefore: ShowUp };
  weeks: string[];
  cities: (City & { lastEvent: string | null })[];
}

export type View = 'decide' | 'regions' | 'callers' | 'events' | 'people' | 'attendees';
const VIEWS: View[] = ['regions', 'callers', 'events', 'people', 'attendees'];
export type Status = '' | 'attended' | 'not_attended' | 'missed' | 'remind' | 'unserved';
export type AttendeeKind = '' | 'returning' | 'walk_in';

/** What the server calls registrations without a source. */
export const NO_SOURCE = '__none';
export const sourceLabel = (source: string | null) => (!source || source === NO_SOURCE ? 'Not specified' : source);

export const n = (v: number) => v.toLocaleString('en-IN');
export const people = (v: number) => `${n(v)} ${v === 1 ? 'person' : 'people'}`;
export const pct = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : '–');
/** An estimate, without digits it can't promise: 129 → 130, 43 → 45. */
export const about = (v: number) => (v >= 100 ? Math.round(v / 10) * 10 : v >= 20 ? Math.round(v / 5) * 5 : Math.round(v));

/** Fewer people than this make a percentage say more than is known. */
const MIN_FOR_RATE = 20;
/** Show-up counts only people whose date had an event; for anyone else nobody recorded whether they came. */
export const showUp = (c: { due: number; came: number }) => (!c.due ? '–' : c.due < MIN_FOR_RATE ? `${c.came} of ${c.due}` : pct(c.came, c.due));

const utc = (iso: string, options: Intl.DateTimeFormatOptions) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { ...options, timeZone: 'UTC' });
export const weekday = (iso: string) => utc(iso, { weekday: 'long' });
export const shortDate = (iso: string) => utc(iso, { day: 'numeric', month: 'short' });
export const dayAndDate = (iso: string) => utc(iso, { weekday: 'short', day: 'numeric', month: 'short' });

const KEYS = ['state', 'city', 'slot', 'source', 'code'] as const;
type Key = (typeof KEYS)[number] | 'view' | 'status' | 'q';

/** The filters live in the address, so Back, refresh and a shared link show the same thing. */
export function useFilters() {
  const [params, setParams] = useSearchParams();
  const get = (key: Key) => params.get(key) ?? '';
  const set = (changes: Partial<Record<Key, string>>, replace = true) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    for (const [key, value] of Object.entries(changes)) if (value) next.set(key, value); else next.delete(key);
    return next;
  }, { replace });
  const filters = Object.fromEntries(KEYS.map((k) => [k, get(k)])) as Record<(typeof KEYS)[number], string>;
  const queryOf = (keys: readonly (typeof KEYS)[number][]) => new URLSearchParams(keys.flatMap((k) => (filters[k] ? [[k, filters[k]]] : []))).toString();
  return {
    ...filters, set,
    view: VIEWS.find((v) => v === get('view')) ?? 'decide' as View,
    status: get('status') as Status | AttendeeKind,
    q: get('q'),
    active: KEYS.some((k) => get(k)),
    /** For the server: only what is set. */
    query: queryOf(KEYS),
    /** Decisions are about places and dates ahead: only the state or city narrows them. */
    placeQuery: queryOf(['state', 'city']),
  };
}
export type Filters = ReturnType<typeof useFilters>;

/** Loads one set of numbers and refreshes it each minute, keeping the previous ones on screen until the new ones arrive. */
export function useNumbers<T>(path: string, query: string, version = 0) {
  const url = `/platform/registrations/${path}?${query}`;
  const [state, setState] = useState<{ url: string; data: T } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const load = () => api<T>(url, { signal: controller.signal })
      .then((data) => { setState({ url, data }); setError(null); })
      .catch((err) => { if ((err as Error).name !== 'AbortError') setError((err as Error).message); });
    load();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 60_000);
    return () => { clearInterval(timer); controller.abort(); };
  }, [url, version]);
  return { data: state?.data ?? null, loading: state?.url !== url, error };
}
