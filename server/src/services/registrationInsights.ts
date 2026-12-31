import { pool } from '../db/pool.js';
import { cityLabel, cityState, locationCity, type CityBook } from '../lib/cities.js';
import { groupColleges } from '../lib/colleges.js';
import { AppError } from '../lib/errors.js';
import { cameBefore, CODE, loadCityBook, people } from './registrations.js';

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
async function locationCities(): Promise<[ids: number[], cities: string[]]> {
  const { rows } = await pool.query<{ id: number; name: string; city: string }>('SELECT id, name, city FROM locations ORDER BY id');
  return [rows.map((l) => l.id), rows.map((l) => locationCity(l) ?? '')];
}

/** The locations whose events to count, on the same terms. Null = every event. */
function locationsFor(scope: Scope, cities: string[] | null, [ids, cityOf]: [number[], string[]]): number[] | null {
  if (!scope.locationIds && !cities) return null;
  return ids.filter((id, i) => (!scope.locationIds || scope.locationIds.includes(id)) && (!cities || cities.includes(cityOf[i])));
}

const isDate = (v: string | undefined): v is string => /^\d{4}-\d{2}-\d{2}$/.test(v ?? '');
const TZ = /^[A-Za-z_]+(\/[A-Za-z_]+)*$/.test(process.env.EVENT_TIMEZONE ?? '') ? process.env.EVENT_TIMEZONE! : 'Asia/Kolkata';
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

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
 * registered: people. due: their date has passed and there was an event. came: attended, of those.
 * attended: everyone who attended. upcoming: their date is still ahead.
 * expected: how many of `due` would come at each event's average rate, which makes callers comparable
 * whichever cities and events their students were booked for.
 */
interface Count { registered: number; due: number; came: number; attended: number; upcoming: number }
interface Row extends Count {
  g: number; ever: number; again: number; expected: number | null; on_slot: number; early: number;
  city: string | null; source: string | null; code: string | null; college: string | null; day: string | null; lead: number | null; next: string | null;
}

/** GROUPING() sets a bit for every column a row adds up; `only('city')` is the value of the rows per city. */
const COLUMNS = ['city', 'source', 'code', 'college', 'day', 'lead', 'next'] as const;
const only = (...keep: (typeof COLUMNS)[number][]) => COLUMNS.reduce((bits, c, i) => (keep.includes(c) ? bits : bits | (1 << (COLUMNS.length - 1 - i))), 0);

export async function registrationInsights(scope: Scope, f: Filters) {
  const [book, locations] = await Promise.all([loadCityBook(), locationCities()]);
  const cities = citiesFor(scope, f, book);
  const locationIds = locationsFor(scope, cities, locations);
  const date = isDate(f.slot) ? f.slot : null;
  const params: unknown[] = [cities, date, today(), ...locations];
  const credit = creditConditions(f, params, 'source', 'code');

  const [groups, names, events, unregistered] = await Promise.all([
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
         SELECT city, slot_date, avg(attended::int) AS rate FROM everyone WHERE due GROUP BY city, slot_date
       ), x AS (
         SELECT everyone.*, rates.rate,
           CASE WHEN NOT due OR everyone.slot_date < day THEN NULL WHEN everyone.slot_date - day <= 2 THEN 0 WHEN everyone.slot_date - day <= 7 THEN 1 WHEN day IS NOT NULL THEN 2 END AS lead,
           CASE WHEN upcoming THEN everyone.slot_date END AS next
         FROM everyone LEFT JOIN rates ON due AND rates.city = everyone.city AND rates.slot_date = everyone.slot_date
         ${credit.length ? `WHERE ${credit.join(' AND ')}` : ''}
       )
       SELECT GROUPING(${COLUMNS.join(', ')})::int AS g, ${COLUMNS.join(', ')}, COUNT(*)::int AS registered,
         COUNT(*) FILTER (WHERE due)::int AS due, COUNT(*) FILTER (WHERE due AND attended)::int AS came,
         COUNT(*) FILTER (WHERE attended)::int AS attended, COUNT(*) FILTER (WHERE upcoming AND NOT attended)::int AS upcoming,
         COUNT(*) FILTER (WHERE due AND ever)::int AS ever, COUNT(*) FILTER (WHERE again)::int AS again,
         COUNT(*) FILTER (WHERE on_slot)::int AS on_slot, COUNT(*) FILTER (WHERE slot_date - day > 7)::int AS early,
         round(SUM(rate) FILTER (WHERE due), 1)::float AS expected
       FROM x GROUP BY GROUPING SETS ((), (city), (source), (source, code), (college), (day), (lead), (city, next))`, params),
    pool.query<{ code: string; name: string | null }>('SELECT code, person_name AS name FROM invite_codes'),
    eventResults(locationIds, locations, cities, date, f),
    // Attended, but no registration under that number.
    f.source || f.code || f.slot === 'none' ? null : pool.query<{ n: number }>(
      `SELECT COUNT(DISTINCT p.phone)::int AS n
       FROM event_participants ep JOIN participants p ON p.id = ep.participant_id JOIN events e ON e.id = ep.event_id
       WHERE ep.status = 'checked_in' AND ($1::int[] IS NULL OR e.location_id = ANY($1::int[])) AND ($2::date IS NULL OR e.event_date = $2::date)
         AND NOT EXISTS (SELECT 1 FROM registrations r WHERE r.phone = p.phone)`, [locationIds, date]),
  ]);

  const per = (...columns: (typeof COLUMNS)[number][]) => groups.rows.filter((r) => r.g === only(...columns))
    .sort((a, b) => b.registered - a.registered || b.attended - a.attended);
  const count = ({ registered, due, came, attended, upcoming }: Count): Count => ({ registered, due, came, attended, upcoming });
  const [total] = per();
  const nameOf = new Map(names.rows.map((n) => [n.code, n.name]));
  const codes = per('source', 'code');
  const colleges = groupColleges(per('college').map((r) => ({ college: r.college ?? '', count: count(r) })));

  return {
    totals: {
      ...(total ? count(total) : { registered: 0, due: 0, came: 0, attended: 0, upcoming: 0 }),
      // Of those who were due on the chosen date: came, but to another one.
      attendedOther: total ? total.ever - total.came : 0,
      again: total?.again ?? 0,
      unregistered: unregistered?.rows[0].n ?? null,
    },
    cities: per('city').map((r) => ({ city: r.city!, label: cityLabel(r.city!), state: cityState(r.city!, book), ...count(r) })),
    sources: per('source').map((s) => ({
      source: s.source ?? NO_SOURCE, ...count(s), expected: s.expected ?? 0,
      codes: codes.filter((c) => c.source === s.source && c.code).map((c) => ({ code: c.code!, name: nameOf.get(c.code!) ?? null, ...count(c), expected: c.expected ?? 0 })),
    })),
    colleges: { total: colleges.length, rows: colleges.slice(0, 50) },
    /** People by the day they registered, oldest first. A few old rows have no time and are left out. */
    days: per('day').filter((r) => r.day).map((r) => ({ day: r.day!, registered: r.registered })).sort((a, b) => a.day.localeCompare(b.day)),
    /** Show-up on the date itself by how long before it they registered: 0 = up to 2 days, 1 = 3 to 7, 2 = more. */
    lead: per('lead').filter((r) => r.lead !== null).map((r) => ({ bucket: r.lead!, due: r.due, came: r.on_slot })).sort((a, b) => a.bucket - b.bucket),
    upcoming: f.source || f.code || f.slot ? [] : per('city', 'next').filter((r) => r.next)
      .map((r) => comingUp(r.city!, r.next!, r.registered, r.early, events)).sort((a, b) => a.date.localeCompare(b.date) || b.booked - a.booked),
    events: events.map(({ cityKey: _c, ...e }) => e),
  };
}

/** What a coming date may bring: today's bookings at the turnout of the city's last events, best and worst. */
function comingUp(city: string, date: string, booked: number, early: number, events: EventResult[]) {
  const past = events.filter((e) => e.cityKey === city && e.date < today() && e.booked >= 20 && e.attended).slice(0, 6);
  const turnout = past.map((e) => e.attended / e.booked);
  const sum = (pick: (e: EventResult) => number) => past.reduce((n, e) => n + pick(e), 0);
  return {
    city, label: cityLabel(city), date, booked, early, event: events.find((e) => e.cityKey === city && e.date === date)?.id ?? null,
    // Fewer than three events say too little.
    estimate: past.length < 3 ? null : {
      events: past.length, likely: Math.round(booked * (sum((e) => e.attended) / sum((e) => e.booked))),
      low: Math.round(booked * Math.min(...turnout)), high: Math.round(booked * Math.max(...turnout)),
    },
  };
}

interface EventResult {
  id: number; name: string; date: string; status: string; held: boolean; location: string | null; cityKey: string | null;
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
         EXISTS (SELECT 1 FROM event_participants h WHERE h.event_id = e.id AND h.status = 'checked_in') AS held, loc.city AS "cityKey",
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
  return events.rows.map((e) => ({ ...e, booked: booked.get(`${e.cityKey}|${e.date}`) ?? 0 }))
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
