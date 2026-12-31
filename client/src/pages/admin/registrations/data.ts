import { useSearchParams } from 'react-router-dom';

/** Shared by the Registrations page's three views: what the server sends, and the filters in the address bar. */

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
 * registered: people. due: their date has passed and had a check-in event. came: attended, of those.
 * attended: everyone who attended. upcoming: their date is still ahead.
 */
export interface Count { registered: number; due: number; came: number; attended: number; upcoming: number }
/** expected: how many of `due` would have come at each event's average rate. */
export interface Credited extends Count { expected: number }

export interface Insights {
  totals: Count & { attendedOther: number; again: number; unregistered: number | null };
  cities: (Count & { city: string; label: string; state: string })[];
  sources: (Credited & { source: string; codes: (Credited & CodeOption)[] })[];
  colleges: { total: number; rows: (Count & { name: string; spellings: number })[] };
  /** People by the day they registered. */
  days: { day: string; registered: number }[];
  /** Show-up by how long before their date people registered: 0 = up to 2 days, 1 = 3 to 7, 2 = more. */
  lead: { bucket: number; due: number; came: number }[];
  upcoming: { city: string; label: string; date: string; booked: number; early: number; event: number | null;
    estimate: { events: number; likely: number; low: number; high: number } | null }[];
  /** held: someone checked in, so there is a show-up rate to speak of. */
  events: { id: number; name: string; date: string; status: string; held: boolean; location: string | null;
    booked: number; bookedCame: number; otherCame: number; cameAgain: number; walkIns: number; attended: number }[];
}

export type View = 'dashboard' | 'people' | 'attendees';
export type Status = '' | 'attended' | 'not_attended' | 'missed';
export type AttendeeKind = '' | 'returning' | 'walk_in';

/** What the server calls registrations without a source. */
export const NO_SOURCE = '__none';
export const sourceLabel = (source: string | null) => (!source || source === NO_SOURCE ? 'Not specified' : source);

export const n = (v: number) => v.toLocaleString('en-IN');

/** Show-up counts only people whose date had an event; for anyone else nobody recorded whether they came. */
export const showUp = (c: { due: number; came: number }) => (c.due ? `${Math.round((c.came / c.due) * 100)}%` : '–');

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
  return {
    ...filters, set,
    view: (['people', 'attendees'].includes(get('view')) ? get('view') : 'dashboard') as View,
    status: get('status') as Status | AttendeeKind,
    q: get('q'),
    active: KEYS.some((k) => get(k)),
    /** For the server: only what is set. */
    query: new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString(),
  };
}
export type Filters = ReturnType<typeof useFilters>;
