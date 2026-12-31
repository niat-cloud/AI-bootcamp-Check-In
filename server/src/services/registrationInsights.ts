import { pool } from '../db/pool.js';
import { areaOf, OUTSIDE, zonesOf } from '../lib/areas.js';
import { cityLabel, cityState, locationCity, type CityBook } from '../lib/cities.js';
import { groupColleges } from '../lib/colleges.js';
import { AppError } from '../lib/errors.js';
import { edge, standsOut, verdict } from '../lib/metrics.js';
import { ATTENDED, cameBefore, CODE, loadCityBook, people } from './registrations.js';

/**
 * The numbers behind the Registrations page: how many registered and how many of them came, by city, source,
 * invite code, college and event. A person counts once per city, credited to their latest booking.
 */

export const NO_SOURCE = '__none';

export interface Filters { state?: string; city?: string; slot?: string; source?: string; code?: string }
/** What the signed-in admin may see: null = everything (super admin). */
export interface Scope { cities: string[] | null; locationIds: number[] | null }

/** The cities to count: the admin's own, narrowed by the chosen state or city. Null = every city. */
export function citiesFor(scope: Scope, f: Filters, book: CityBook): string[] | null {
  if (!f.city && !f.state) return scope.cities;
  const chosen = f.city ? [f.city] : [...book.known].filter((c) => cityState(c, book) === f.state);
  return scope.cities ? chosen.filter((c) => scope.cities!.includes(c)) : chosen;
}

/** Every location with the city its events belong to, as two lists for `unnest`. */
export async function locationCities(): Promise<[ids: number[], cities: string[]]> {
  const { rows } = await pool.query<{ id: number; name: string; city: string }>('SELECT id, name, city FROM locations ORDER BY id');
  return [rows.map((l) => l.id), rows.map((l) => locationCity(l) ?? '')];
}

/** The locations whose events to count, on the same terms. Null = every event. */
function locationsFor(scope: Scope, cities: string[] | null, [ids, cityOf]: [number[], string[]]): number[] | null {
  if (!scope.locationIds && !cities) return null;
  return ids.filter((id, i) => (!scope.locationIds || scope.locationIds.includes(id)) && (!cities || cities.includes(cityOf[i])));
}

const isDate = (v: string | undefined): v is string => /^\d{4}-\d{2}-\d{2}$/.test(v ?? '');
export const TZ = /^[A-Za-z_]+(\/[A-Za-z_]+)*$/.test(process.env.EVENT_TIMEZONE ?? '') ? process.env.EVENT_TIMEZONE! : 'Asia/Kolkata';
export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

/** Adds "source is…" and "invite code is…" to a query, given the SQL for each. */
export function creditConditions(f: Filters, params: unknown[], source: string, code: string): string[] {
  const conds: string[] = [];
  if (f.source === NO_SOURCE) conds.push(`${source} IS NULL`);
  else if (f.source) { params.push(f.source.toLowerCase()); conds.push(`${source} = $${params.length}`); }
  if (f.code) { params.push(f.code.toUpperCase()); conds.push(`${code} = $${params.length}`); }
  return conds;
}

/**
 * Who gets the credit for a person at an event (ep, p, e): their registration, for this date if there is one.
 * Lists imported before the sheet was connected may hold the invite code as the source; it is looked up.
 */
const CREDIT = `LEFT JOIN LATERAL (SELECT r.phone, r.slot_date, r.city, lower(NULLIF(btrim(r.source), '')) AS source, ${CODE} AS code FROM registrations r WHERE r.phone = p.phone
    ORDER BY (r.slot_date = e.event_date) DESC NULLS LAST, r.slot_date DESC NULLS LAST, r.registered_at DESC NULLS LAST LIMIT 1) reg ON true
  LEFT JOIN invite_codes own ON own.code = upper(ep.source)`;
const CREDIT_SOURCE = `COALESCE(reg.source, lower(own.source), lower(ep.source))`;
const CREDIT_CODE = `COALESCE(reg.code, own.code)`;
/**
 * How someone in the room got there, from their registrations rather than from what the desk recorded, because
 * people who had registered online were sometimes added as walk-ins. `loc` is the event's location and city.
 */
const HOW = `CASE WHEN reg.slot_date = e.event_date AND reg.city = loc.city THEN 'booked'
  WHEN ${cameBefore('e.event_date')} THEN 'again'
  WHEN reg.phone IS NOT NULL OR ep.registration_type = 'existing' THEN 'other' ELSE 'walk_in' END`;

/** Check-in events that took place ($n, $m: the locations' ids and cities). Other dates have no record of who came. */
const heldSql = (ids: string, cityList: string) => `SELECT DISTINCT loc.city, e.event_date FROM events e
  JOIN unnest(${ids}::int[], ${cityList}::text[]) AS loc (id, city) ON loc.id = e.location_id
  WHERE e.checkin_enabled AND EXISTS (SELECT 1 FROM event_participants h WHERE h.event_id = e.id AND h.status = 'checked_in')`;

/**
 * registered: people, by their latest booking. due: their date has passed and there was an event. came: on that
 * date, of those; the show-up rate is came ÷ due, everywhere. missed: due, and never came. attended: came to any
 * event (with a date chosen, to that one). upcoming: their date is still ahead.
 */
interface Count { registered: number; due: number; came: number; missed: number; attended: number; upcoming: number }
/**
 * expected: how many of `due` would come at each event's average rate, which makes callers comparable whichever
 * cities and events their students were booked for. late*: the same for the later half of the events.
 */
interface Row extends Count {
  g: number; ever: number; again: number; expected: number | null; variance: number | null;
  late_due: number; late_came: number; late_expected: number | null; late_variance: number | null;
  city: string | null; source: string | null; code: string | null; college: string | null; day: string | null; lead: number | null;
}

/** GROUPING() sets a bit for every column a row adds up; `only('city')` is the value of the rows per city. */
const COLUMNS = ['city', 'source', 'code', 'college', 'day', 'lead'] as const;
const only = (...keep: (typeof COLUMNS)[number][]) => COLUMNS.reduce((bits, c, i) => (keep.includes(c) ? bits : bits | (1 << (COLUMNS.length - 1 - i))), 0);

/** The last weeks up to today, as the Monday each starts on. */
const WEEKS = 12;
const addDays = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const monday = (iso: string) => addDays(iso, -((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7));

export async function registrationInsights(scope: Scope, f: Filters) {
  const [book, locations] = await Promise.all([loadCityBook(), locationCities()]);
  const cities = citiesFor(scope, f, book);
  const locationIds = locationsFor(scope, cities, locations);
  const date = isDate(f.slot) ? f.slot : null;
  const params: unknown[] = [cities, date, today(), ...locations];
  const credit = creditConditions(f, params, 'source', 'code');

  const [groups, names, events, unregistered, places] = await Promise.all([
    pool.query<Row>(
      `WITH came AS MATERIALIZED (
         SELECT p.phone, array_agg(e.event_date) AS dates
         FROM event_participants ep JOIN participants p ON p.id = ep.participant_id JOIN events e ON e.id = ep.event_id
         WHERE ep.status = 'checked_in' GROUP BY p.phone
       ), held AS MATERIALIZED (${heldSql('$4', '$5')}
       ), people AS MATERIALIZED (
         SELECT DISTINCT ON (r.phone, r.city) r.phone, r.city, r.slot_date, r.college, lower(NULLIF(btrim(r.source), '')) AS source, ${CODE} AS code,
           (r.registered_at AT TIME ZONE '${TZ}')::date AS day
         FROM registrations r
         WHERE r.city IS NOT NULL AND ($1::text[] IS NULL OR r.city = ANY($1::text[]))
           AND ${f.slot === 'none' ? 'r.slot_date IS NULL' : '($2::date IS NULL OR r.slot_date = $2::date)'}
         ORDER BY r.phone, r.city, r.slot_date DESC NULLS LAST, r.registered_at DESC NULLS LAST
       ), everyone AS MATERIALIZED (
         SELECT people.*, came.phone IS NOT NULL AS ever, COALESCE(cardinality(came.dates) > 1, false) AS again,
           -- With a date chosen, attending means attending on that date.
           came.phone IS NOT NULL AND ($2::date IS NULL OR $2::date = ANY(came.dates)) AS attended,
           COALESCE(people.slot_date = ANY(came.dates), false) AS on_slot,
           held.city IS NOT NULL AND people.slot_date < $3::date AS due,
           COALESCE(people.slot_date >= $3::date, false) AS upcoming
         FROM people LEFT JOIN came ON came.phone = people.phone
         LEFT JOIN held ON held.city = people.city AND held.event_date = people.slot_date
       ), rates AS (
         SELECT city, slot_date, avg(on_slot::int) AS rate FROM everyone WHERE due GROUP BY city, slot_date
       ), halves AS (
         SELECT percentile_disc(0.5) WITHIN GROUP (ORDER BY slot_date) AS middle FROM everyone WHERE due
       ), x AS (
         SELECT everyone.*, rates.rate, COALESCE(due AND everyone.slot_date > halves.middle, false) AS late,
           CASE WHEN NOT due OR everyone.slot_date < day THEN NULL WHEN everyone.slot_date - day <= 2 THEN 0 WHEN everyone.slot_date - day <= 7 THEN 1 WHEN day IS NOT NULL THEN 2 END AS lead
         FROM everyone CROSS JOIN halves LEFT JOIN rates ON due AND rates.city = everyone.city AND rates.slot_date = everyone.slot_date
         ${credit.length ? `WHERE ${credit.join(' AND ')}` : ''}
       )
       SELECT GROUPING(${COLUMNS.join(', ')})::int AS g, ${COLUMNS.join(', ')}, COUNT(*)::int AS registered,
         COUNT(*) FILTER (WHERE due)::int AS due, COUNT(*) FILTER (WHERE due AND on_slot)::int AS came, COUNT(*) FILTER (WHERE due AND NOT attended)::int AS missed,
         COUNT(*) FILTER (WHERE attended)::int AS attended, COUNT(*) FILTER (WHERE upcoming AND NOT attended)::int AS upcoming,
         COUNT(*) FILTER (WHERE due AND ever)::int AS ever, COUNT(*) FILTER (WHERE again)::int AS again,
         round(SUM(rate) FILTER (WHERE due), 1)::float AS expected, (SUM(rate * (1 - rate)) FILTER (WHERE due))::float AS variance,
         COUNT(*) FILTER (WHERE late)::int AS late_due, COUNT(*) FILTER (WHERE late AND on_slot)::int AS late_came,
         (SUM(rate) FILTER (WHERE late))::float AS late_expected, (SUM(rate * (1 - rate)) FILTER (WHERE late))::float AS late_variance
       FROM x GROUP BY GROUPING SETS ((), (city), (source), (source, code), (college), (city, day), (lead))`, params),
    pool.query<{ code: string; name: string | null }>('SELECT code, person_name AS name FROM invite_codes'),
    eventResults(locationIds, locations, cities, date, f),
    // Attended, but no registration under that number.
    f.source || f.code || f.slot === 'none' ? null : pool.query<{ n: number }>(
      `SELECT COUNT(DISTINCT p.phone)::int AS n
       FROM event_participants ep JOIN participants p ON p.id = ep.participant_id JOIN events e ON e.id = ep.event_id
       WHERE ep.status = 'checked_in' AND ($1::int[] IS NULL OR e.location_id = ANY($1::int[])) AND ($2::date IS NULL OR e.event_date = $2::date)
         AND NOT EXISTS (SELECT 1 FROM registrations r WHERE r.phone = p.phone)`, [locationIds, date]),
    f.slot === 'none' ? [] : attendeeAreas(locationIds, locations, date, f),
  ]);

  const per = (...columns: (typeof COLUMNS)[number][]) => groups.rows.filter((r) => r.g === only(...columns))
    .sort((a, b) => b.registered - a.registered || b.attended - a.attended);
  const count = ({ registered, due, came, missed, attended, upcoming }: Count): Count => ({ registered, due, came, missed, attended, upcoming });
  /** With how it compares: extra = came more (or less) than the same people would at each event's average. */
  const credited = (r: Row) => {
    const all = { due: r.due, came: r.came, expected: r.expected ?? 0, variance: r.variance ?? 0 };
    const late = { due: r.late_due, came: r.late_came, expected: r.late_expected ?? 0, variance: r.late_variance ?? 0 };
    return { ...count(r), expected: all.expected, extra: Math.round(edge(all)), verdict: verdict(all), standsOut: standsOut(all, late) };
  };
  const [total] = per();
  const nameOf = new Map(names.rows.map((n) => [n.code, n.name]));
  const codes = per('source', 'code');
  const colleges = groupColleges(per('college').map((r) => ({ college: r.college ?? '', count: count(r) })));
  const byDay = per('city', 'day').filter((r) => r.day);
  const weeks = Array.from({ length: WEEKS }, (_, i) => addDays(monday(today()), 7 * (i + 1 - WEEKS)));
  const days = new Map<string, number>();
  for (const r of byDay) days.set(r.day!, (days.get(r.day!) ?? 0) + r.registered);

  return {
    today: today(),
    totals: {
      ...(total ? count(total) : { registered: 0, due: 0, came: 0, missed: 0, attended: 0, upcoming: 0 }),
      // Of those who were due (on the chosen date): came, but to another one.
      attendedOther: total ? total.ever - total.came : 0,
      again: total?.again ?? 0,
      unregistered: unregistered?.rows[0].n ?? null,
    },
    /** The Mondays that `cities[].weeks` count registrations from. The last week isn't over. */
    weeks,
    cities: per('city').map((r) => ({
      city: r.city!, label: cityLabel(r.city!), state: cityState(r.city!, book), ...count(r),
      weeks: weeks.map((w) => byDay.filter((d) => d.city === r.city && monday(d.day!) === w).reduce((n, d) => n + d.registered, 0)),
    })),
    sources: per('source').map((s) => ({
      source: s.source ?? NO_SOURCE, ...credited(s),
      codes: codes.filter((c) => c.source === s.source && c.code).map((c) => ({ code: c.code!, name: nameOf.get(c.code!) ?? null, ...credited(c) })),
      /** The source's registrations without an invite code. */
      uncoded: codes.filter((c) => c.source === s.source && !c.code).map(credited)[0] ?? null,
    })),
    colleges: { total: colleges.length, rows: colleges.slice(0, 50) },
    /** People by the day they registered, oldest first. A few old rows have no time and are left out. */
    days: [...days].map(([day, registered]) => ({ day, registered })).sort((a, b) => a.day.localeCompare(b.day)),
    /** Show-up by how long before the date they registered: 0 = up to 2 days, 1 = 3 to 7, 2 = more. */
    lead: per('lead').filter((r) => r.lead !== null).map((r) => ({ bucket: r.lead!, due: r.due, came: r.came })).sort((a, b) => a.bucket - b.bucket),
    areas: places,
    events,
  };
}

/** Fewer attendees than this from one place are not listed: it says little, and could point to a person. */
const MIN_FROM_AREA = 10;

/**
 * Which part of the city attendees come from, by what they said at check-in. Only attendees: the registration
 * form stopped asking for an area after October 2026, and a show-up rate mixing the two answers would be wrong,
 * because nearly everyone who came has an area and hardly anyone who didn't.
 */
async function attendeeAreas(locationIds: number[] | null, locations: [number[], string[]], date: string | null, f: Filters) {
  const params: unknown[] = [locationIds, date, ...locations];
  const credit = creditConditions(f, params, CREDIT_SOURCE, CREDIT_CODE);
  const { rows } = await pool.query<{ city: string; text: string | null; n: number }>(
    `SELECT loc.city, lower(btrim(p.location)) AS text, COUNT(DISTINCT p.id)::int AS n
     FROM event_participants ep JOIN participants p ON p.id = ep.participant_id JOIN events e ON e.id = ep.event_id
     JOIN unnest($3::int[], $4::text[]) AS loc (id, city) ON loc.id = e.location_id ${credit.length ? CREDIT : ''}
     WHERE ep.status = 'checked_in' AND ($1::int[] IS NULL OR e.location_id = ANY($1::int[])) AND ($2::date IS NULL OR e.event_date = $2::date)
       ${credit.map((c) => `AND ${c}`).join(' ')}
     GROUP BY 1, 2`, params);
  return [...new Set(rows.map((r) => r.city))].filter((city) => zonesOf(city).length).map((city) => {
    const zones = new Map<string, { people: number; areas: Map<string, number> }>();
    let [attended, known] = [0, 0];
    for (const r of rows.filter((x) => x.city === city)) {
      attended += r.n;
      const at = areaOf(r.text, city);
      if (!at) continue;
      known += r.n;
      const zone = zones.get(at.zone) ?? { people: 0, areas: new Map<string, number>() };
      zone.people += r.n;
      zone.areas.set(at.area, (zone.areas.get(at.area) ?? 0) + r.n);
      zones.set(at.zone, zone);
    }
    const largest = <T extends { people: number }>(list: T[]) => list.filter((x) => x.people >= MIN_FROM_AREA).sort((a, b) => b.people - a.people);
    return {
      city, label: cityLabel(city), attended, known, outside: zones.get(OUTSIDE)?.people ?? 0,
      zones: largest([...zones].filter(([zone]) => zone !== OUTSIDE).map(([zone, z]) => ({ zone, people: z.people, areas: largest([...z.areas].map(([area, people]) => ({ area, people }))) }))),
    };
  }).filter((c) => c.attended).sort((a, b) => b.attended - a.attended);
}

interface EventResult {
  id: number; name: string; date: string; status: string; held: boolean; location: string | null; city: string | null;
  /** Seats in the rooms that are switched on. */
  seats: number;
  booked: number; bookedCame: number; otherCame: number; cameAgain: number; walkIns: number; attended: number;
}

/** Each check-in event, newest first: who registered for its date, who came, and how everyone in the room got there. */
async function eventResults(locationIds: number[] | null, locations: [number[], string[]], cities: string[] | null, date: string | null, f: Filters): Promise<EventResult[]> {
  if (f.slot === 'none') return [];
  const params: unknown[] = [locationIds, date, ...locations];
  const credit = creditConditions(f, params, CREDIT_SOURCE, CREDIT_CODE);
  const bookingParams: unknown[] = [cities, date];
  const bookingCredit = creditConditions(f, bookingParams, `lower(NULLIF(btrim(r.source), ''))`, CODE);
  const [events, bookings] = await Promise.all([
    pool.query<Omit<EventResult, 'booked'>>(
      `SELECT e.id, e.name, e.event_date AS date, e.status, l.name AS location,
         EXISTS (SELECT 1 FROM event_participants h WHERE h.event_id = e.id AND h.status = 'checked_in') AS held, loc.city,
         (SELECT COALESCE(SUM(rm.capacity), 0)::int FROM rooms rm WHERE rm.event_id = e.id AND rm.is_active) AS seats,
         COUNT(*) FILTER (WHERE how = 'booked')::int AS "bookedCame", COUNT(*) FILTER (WHERE how = 'other')::int AS "otherCame",
         COUNT(*) FILTER (WHERE how = 'again')::int AS "cameAgain", COUNT(*) FILTER (WHERE how = 'walk_in')::int AS "walkIns", COUNT(how)::int AS attended
       FROM events e LEFT JOIN locations l ON l.id = e.location_id
       LEFT JOIN unnest($3::int[], $4::text[]) AS loc (id, city) ON loc.id = e.location_id
       LEFT JOIN LATERAL (
         SELECT ${HOW} AS how FROM event_participants ep JOIN participants p ON p.id = ep.participant_id ${CREDIT}
         WHERE ep.event_id = e.id AND ep.status = 'checked_in' ${credit.map((c) => `AND ${c}`).join(' ')}
       ) a ON true
       WHERE e.checkin_enabled AND ($1::int[] IS NULL OR e.location_id = ANY($1::int[])) AND ($2::date IS NULL OR e.event_date = $2::date)
       GROUP BY e.id, l.name, loc.city ORDER BY e.event_date DESC, e.id DESC`, params),
    pool.query<{ city: string; date: string; n: number }>(
      `SELECT r.city, r.slot_date AS date, COUNT(*)::int AS n FROM registrations r
       WHERE r.city IS NOT NULL AND r.slot_date IS NOT NULL AND ($1::text[] IS NULL OR r.city = ANY($1::text[])) AND ($2::date IS NULL OR r.slot_date = $2::date)
         ${bookingCredit.map((c) => `AND ${c}`).join(' ')}
       GROUP BY r.city, r.slot_date`, bookingParams),
  ]);
  const booked = new Map(bookings.rows.map((b) => [`${b.city}|${b.date}`, b.n]));
  return events.rows.map((e) => ({ ...e, booked: booked.get(`${e.city}|${e.date}`) ?? 0 }))
    .filter((e) => e.booked || e.attended || !(f.source || f.code));
}

/** Everyone who checked in, one line per person and event, newest first. */
export async function listAttendees(scope: Scope, f: ListQuery, limit: number | null) {
  const [book, locations] = await Promise.all([loadCityBook(), locationCities()]);
  const params: unknown[] = [locationsFor(scope, citiesFor(scope, f, book), locations), isDate(f.slot) ? f.slot : null, ...locations];
  const conds = [`ep.status = 'checked_in'`, '($1::int[] IS NULL OR e.location_id = ANY($1::int[]))', '($2::date IS NULL OR e.event_date = $2::date)',
    ...creditConditions(f, params, CREDIT_SOURCE, CREDIT_CODE)];
  if (f.status === 'returning') conds.push(cameBefore('e.event_date'));
  if (f.status === 'walk_in') conds.push(`${HOW} = 'walk_in'`);
  for (const word of (f.q ?? '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 5)) {
    params.push(`${word.replace(/[%_\\]/g, '\\$&')}%`);
    const p = `$${params.length}`;
    conds.push(`(lower(p.name) LIKE '%' || ${p} OR p.phone LIKE '%' || ${p} OR lower(p.school_college) LIKE '%' || ${p} OR lower(e.name) LIKE '%' || ${p})`);
  }
  const { rows } = await pool.query(
    `SELECT ep.id, p.name, p.phone, p.school_college AS college, e.id AS "eventId", e.name AS event, e.event_date AS date,
       loc.city AS "cityKey", COALESCE(ep.check_in_time, ep.arrived_at) AS "checkedInAt", ${HOW} = 'walk_in' AS "walkIn",
       1 + (SELECT COUNT(*)::int FROM event_participants b JOIN events be ON be.id = b.event_id
         WHERE b.participant_id = p.id AND b.status = 'checked_in' AND be.event_date < e.event_date) AS visit,
       ${CREDIT_SOURCE} AS source, ${CREDIT_CODE} AS code, ic.person_name AS "codeName", COUNT(*) OVER ()::int AS total
     FROM event_participants ep JOIN participants p ON p.id = ep.participant_id JOIN events e ON e.id = ep.event_id
     LEFT JOIN unnest($3::int[], $4::text[]) AS loc (id, city) ON loc.id = e.location_id
     ${CREDIT} LEFT JOIN invite_codes ic ON ic.code = ${CREDIT_CODE}
     WHERE ${conds.join(' AND ')}
     ORDER BY e.event_date DESC, "checkedInAt" DESC NULLS LAST, ep.id DESC ${limit ? `LIMIT ${Number(limit)}` : ''}`, params);
  return {
    total: (rows[0]?.total as number) ?? 0,
    rows: rows.map(({ total: _t, cityKey: key, ...r }) => ({ ...r, city: key ? cityLabel(key) : '', state: key ? cityState(key, book) : '' })),
  };
}

/** Booked a coming date more than a week ahead (r): the least likely to come, so the first to remind. */
export const toRemind = (r: string, todayParam: string) =>
  `(${r}.slot_date >= ${todayParam}::date AND ${r}.slot_date - (${r}.registered_at AT TIME ZONE '${TZ}')::date > 7)`;
/** Their date (r) passed without an event on record, and they have booked no other date since. */
export const unserved = (r: string, todayParam: string, held: string) =>
  `(${r}.slot_date < ${todayParam}::date AND (${r}.city, ${r}.slot_date) NOT IN (${held})
    AND NOT EXISTS (SELECT 1 FROM registrations later WHERE later.phone = ${r}.phone AND later.slot_date > ${r}.slot_date))`;

/** What the next decisions rest on: when each date's bookings were made, whom to remind, and whose date had no event. */
export async function bookingFacts(cities: string[] | null, unservedSince: string) {
  const params = [cities, today(), ...await locationCities()];
  const inScope = 'r.city IS NOT NULL AND r.slot_date IS NOT NULL AND ($1::text[] IS NULL OR r.city = ANY($1::text[]))';
  const { rows: curve } = await pool.query<{ city: string; date: string; ahead: number | null; n: number; remind: number }>(
    `SELECT r.city, r.slot_date AS date, r.slot_date - (r.registered_at AT TIME ZONE '${TZ}')::date AS ahead, COUNT(*)::int AS n,
       COUNT(*) FILTER (WHERE ${toRemind('r', '$2')})::int AS remind
     FROM registrations r WHERE ${inScope} GROUP BY 1, 2, 3`, params.slice(0, 2));
  const { rows: without } = await pool.query<{ city: string; date: string; people: number }>(
    `SELECT r.city, r.slot_date AS date, COUNT(*)::int AS people FROM registrations r
     WHERE ${inScope} AND r.slot_date >= $5::date AND NOT ${ATTENDED} AND ${unserved('r', '$2', heldSql('$3', '$4'))} GROUP BY 1, 2`, [...params, unservedSince]);
  return { curve, unserved: without };
}

/** Everyone who registered, one line per person and city. */
export interface ListQuery extends Filters { status?: string; q?: string }

export async function listRegistrations(scope: Scope, v: ListQuery, limit: number | null) {
  const book = await loadCityBook();
  const params: unknown[] = [citiesFor(scope, v, book)];
  const conds = ['city IS NOT NULL'];
  const add = (sql: (p: string) => string, value: unknown) => { params.push(value); conds.push(sql(`$${params.length}`)); };
  // The date narrows the bookings before one is picked per person, so everyone who booked it is found.
  let slot = '';
  if (v.slot === 'none') slot = 'AND r.slot_date IS NULL';
  else if (v.slot && /^\d{4}-\d{2}-\d{2}$/.test(v.slot)) { params.push(v.slot); slot = `AND r.slot_date = $${params.length}::date`; }
  conds.push(...creditConditions(v, params, '"sourceKey"', 'x.code'));
  if (v.status === 'attended') conds.push('attended');
  if (v.status === 'not_attended') conds.push('NOT attended');
  if (v.status === 'missed') {
    // Their date had an event and they never came to any: the people to call.
    params.push(today(), ...await locationCities());
    const k = params.length;
    conds.push(`NOT attended AND slot_date < $${k - 2}::date AND (city, slot_date) IN (${heldSql(`$${k - 1}`, `$${k}`)})`);
  }
  if (v.status === 'remind') { params.push(today()); conds.push(toRemind('x', `$${params.length}`)); }
  if (v.status === 'unserved') {
    params.push(today(), ...await locationCities());
    const k = params.length;
    conds.push(`NOT attended AND ${unserved('x', `$${k - 2}`, heldSql(`$${k - 1}`, `$${k}`))}`);
  }
  for (const word of (v.q ?? '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 5)) {
    // A source only from its start: "asha" must not find everyone who came through "cba-tasha".
    add((p) => `(lower(name) LIKE '%' || ${p} OR phone LIKE '%' || ${p} OR lower(college) LIKE '%' || ${p}
      OR lower(city_raw) LIKE '%' || ${p} OR lower(COALESCE(x.source, '')) LIKE ${p})`, `${word.replace(/[%_\\]/g, '\\$&')}%`);
  }
  const { rows } = await pool.query(
    `SELECT id, name, phone, college, city, city_raw AS "cityRaw", standard, stream, slot_date AS slot, x.source,
       x.code, ic.person_name AS "codeName", registered_at AS "registeredAt", attended, bookings, COUNT(*) OVER ()::int AS total
     FROM (${people(slot)}) x LEFT JOIN invite_codes ic ON ic.code = x.code WHERE ${conds.join(' AND ')}
     ORDER BY registered_at DESC NULLS LAST, x.id DESC ${limit ? `LIMIT ${Number(limit)}` : ''}`,
    params,
  );
  return { total: (rows[0]?.total as number) ?? 0, rows: rows.map(({ total: _t, ...r }) => ({ ...r, city: cityLabel(r.city), state: cityState(r.city, book) })) };
}

/** Super admin: whose invite code this is. An empty name clears it. */
export async function nameInviteCode(code: string, name: string, actor: string) {
  const { rowCount } = await pool.query(
    'UPDATE invite_codes SET person_name = NULLIF($2, \'\'), updated_by = $3, updated_at = now() WHERE code = $1', [code.toUpperCase(), name, actor]);
  if (!rowCount) throw new AppError(404, 'UNKNOWN_CODE', 'No registration has used this invite code yet.');
  return { code: code.toUpperCase(), name: name || null };
}
