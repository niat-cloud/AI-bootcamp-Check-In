import { pool, withTransaction, type Db } from '../db/pool.js';
import { cityBook, cityKey, cityLabel, cityState, locationCity, type CityBook } from '../lib/cities.js';
import { AppError, notFound } from '../lib/errors.js';
import { readRegistration, type RawRegistration, type Registration } from '../lib/registrationRow.js';

/**
 * Total registrations. Sign-ups arrive from the Google Sheet (or the registration platform), land in one
 * table, and every open check-in event lists the people of its city who haven't attended a bootcamp yet.
 * The city decides who is listed. The slot they booked is only a label, because people who miss their slot
 * are called and come to a later one.
 */

/** Any number that is ours alone: two syncs at once would lock the same people in different orders. */
const INGEST_LOCK = 724_310_017;

/**
 * Listed for a different date than this event's and not here (yet): invited, but not expected today.
 * Pass the event's date (`$2::date`) where the query has it; looking it up per person is slower.
 */
export const invitedOnly = (eventDate = '(SELECT ev.event_date FROM events ev WHERE ev.id = ep.event_id)') =>
  `(ep.from_registrations AND ep.status = 'registered' AND ep.booked_slot IS DISTINCT FROM ${eventDate})`;

/**
 * Came to an earlier event too (ep). Someone who turns up again without registering is a returning student,
 * not a walk-in: walk-ins are people we had never seen.
 */
export const cameBefore = (eventDate = '(SELECT ev.event_date FROM events ev WHERE ev.id = ep.event_id)') =>
  `EXISTS (SELECT 1 FROM event_participants b JOIN events be ON be.id = b.event_id
    WHERE b.participant_id = ep.participant_id AND b.status = 'checked_in' AND be.event_date < ${eventDate})`;
export const walkIn = (eventDate?: string) => `(ep.registration_type = 'walk_in' AND NOT ${cameBefore(eventDate)})`;
/** Back again, without registering for this event. */
export const cameAgain = (eventDate?: string) => `(ep.registration_type = 'walk_in' AND ${cameBefore(eventDate)})`;

/** The invite code of a registration (r). Now and then something was typed after it; the first word is the code. */
export const CODE = `NULLIF(upper(split_part(btrim(r.invite_code), ' ', 1)), '')`;
const codeOf = (raw: string | null) => (raw ?? '').trim().split(' ')[0].toUpperCase();

export async function loadCityBook(db: Db = pool): Promise<CityBook> {
  const [locations, aliases] = [
    await db.query<{ name: string; city: string; state: string }>('SELECT name, city, state FROM locations'),
    await db.query<{ alias: string; city: string }>('SELECT alias, city FROM city_aliases'),
  ];
  return cityBook(locations.rows, aliases.rows);
}

// ---- Receiving registrations ----

export interface IngestResult {
  received: number;
  added: number;
  updated: number;
  /** Rows that say the same as before, or that a newer row in the same batch replaces. */
  unchanged: number;
  needsCity: number;
  rejected: { row: number; reason: string }[];
}

/** Checks a batch without saving anything. `rows[i].row` is the sheet's row number, for the error list. */
export function checkRows(rows: { row: number; data: RawRegistration }[], book: CityBook) {
  const rejected: IngestResult['rejected'] = [];
  // The same person and slot twice in one batch: the newest registration counts.
  const bookings = new Map<string, Registration>();
  for (const { row, data } of rows) {
    const read = readRegistration(data, book);
    if ('error' in read) { rejected.push({ row, reason: read.error }); continue; }
    const key = `${read.ok.phone}|${read.ok.slot_date ?? ''}`;
    const other = bookings.get(key);
    if (!other || (read.ok.registered_at ?? '') >= (other.registered_at ?? '')) bookings.set(key, read.ok);
  }
  return { bookings: [...bookings.values()], rejected };
}

const RECORD = `x (phone text, name text, college text, city_raw text, city text, address text, standard text, stream text,
  slot_date date, source text, medium text, campaign text, invite_code text, url text, bootcamp_id text, registered_at timestamptz,
  class_label text, area text)`;
const DETAILS = ['name', 'college', 'city_raw', 'address', 'standard', 'stream', 'source', 'medium', 'campaign', 'invite_code', 'url', 'bootcamp_id'];

/**
 * A time saved earlier with its day and month swapped, so that the next full send of the sheet repairs it: either
 * the same moment the other way round, or one after the slot itself, which nobody can register for.
 */
const DATE_CORRECTED = `COALESCE(registrations.registered_at > EXCLUDED.registered_at
    AND (registrations.registered_at AT TIME ZONE 'Asia/Kolkata')::date > registrations.slot_date, false)
  OR COALESCE(registrations.registered_at <> EXCLUDED.registered_at
  AND to_char(registrations.registered_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-DD-MM HH24:MI:SS') = to_char(EXCLUDED.registered_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS'), false)`;

/** Saves a batch and adds the new people to their city's open events. Sending the same rows again changes nothing. */
export async function ingest(rows: { row: number; data: RawRegistration }[], channel: string, reconcile = false): Promise<IngestResult> {
  const { bookings, rejected } = checkRows(rows, await loadCityBook());
  const saved = !bookings.length ? [] : await withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [INGEST_LOCK]);
    const payload = JSON.stringify(bookings);
    const { rows: changed } = await client.query<{ city: string | null; inserted: boolean }>(
      `INSERT INTO registrations (phone, city, slot_date, registered_at, ${DETAILS.join(', ')})
       SELECT phone, city, slot_date, registered_at, ${DETAILS.join(', ')} FROM jsonb_to_recordset($1::jsonb) AS ${RECORD}
       ON CONFLICT (phone, (COALESCE(slot_date, DATE '1900-01-01'))) DO UPDATE SET
         ${DETAILS.map((c) => `${c} = EXCLUDED.${c}`).join(', ')},
         city = CASE WHEN registrations.city_by_admin THEN registrations.city ELSE EXCLUDED.city END,
         registered_at = COALESCE(EXCLUDED.registered_at, registrations.registered_at),
         updated_at = now()
       WHERE ${DATE_CORRECTED} OR (registrations.registered_at IS NULL OR EXCLUDED.registered_at IS NULL OR EXCLUDED.registered_at >= registrations.registered_at)
         AND ((${DETAILS.map((c) => `registrations.${c}`).join(', ')}) IS DISTINCT FROM (${DETAILS.map((c) => `EXCLUDED.${c}`).join(', ')})
           OR (registrations.city IS DISTINCT FROM EXCLUDED.city AND NOT registrations.city_by_admin))
       RETURNING city, (xmax = 0) AS inserted`,
      [payload],
    );
    // Every invite code is on file, ready for the name of the person it belongs to.
    const codes = new Map(bookings.flatMap((b) => (codeOf(b.invite_code) ? [[codeOf(b.invite_code), b.source?.toLowerCase() ?? null] as const] : [])));
    if (codes.size) {
      await client.query(
        `INSERT INTO invite_codes (code, source) SELECT * FROM unnest($1::text[], $2::text[]) ORDER BY 1
         ON CONFLICT (code) DO UPDATE SET source = EXCLUDED.source WHERE invite_codes.source IS NULL AND EXCLUDED.source IS NOT NULL`,
        [[...codes.keys()], [...codes.values()]]);
    }
    // The person's own record. Someone we already know keeps what they told us at check-in: only blanks are filled.
    await client.query(
      `INSERT INTO participants (phone, name, school_college, class, location)
       SELECT DISTINCT ON (phone) phone, name, college, class_label, area FROM jsonb_to_recordset($1::jsonb) AS ${RECORD}
       ORDER BY phone, registered_at DESC NULLS LAST
       ON CONFLICT (phone) DO UPDATE SET
         school_college = COALESCE(NULLIF(participants.school_college, ''), EXCLUDED.school_college),
         class = COALESCE(participants.class, EXCLUDED.class),
         location = COALESCE(participants.location, EXCLUDED.location),
         updated_at = now()
       WHERE (participants.school_college = '' AND EXCLUDED.school_college <> '')
         OR (participants.class IS NULL AND EXCLUDED.class IS NOT NULL)
         OR (participants.location IS NULL AND EXCLUDED.location IS NOT NULL)`,
      [payload],
    );
    return changed;
  });

  // The registrations are saved whatever happens next; an event that fails here is retried by the next sync.
  if (reconcile) await syncOpenEvents();
  else if (saved.length) await syncOpenEvents(new Set(saved.flatMap((r) => (r.city ? [r.city] : []))));

  const added = saved.filter((r) => r.inserted).length;
  const result: IngestResult = {
    received: rows.length, added, updated: saved.length - added, unchanged: rows.length - rejected.length - saved.length,
    needsCity: bookings.filter((b) => !b.city).length, rejected,
  };
  await recordSync(channel, rows.map((r) => r.row), result, reconcile);
  return result;
}

/**
 * Notes that a channel was in touch. A sheet arrives in batches, so its list of unusable rows is kept across
 * them: this batch only settles the rows it covered, and the last batch also those past the sheet's end.
 */
async function recordSync(channel: string, sent: number[], result: IngestResult, last: boolean) {
  const { rows: [state] } = await pool.query('SELECT last_result FROM registration_sync_state WHERE channel = $1', [channel]);
  const from = sent[0] ?? 0;
  const to = last ? Infinity : sent[sent.length - 1] ?? -1;
  const before: IngestResult['rejected'] = channel === 'sheet' ? state?.last_result?.rejected ?? [] : [];
  const rejected = [...before.filter((r) => r.row < from || r.row > to), ...result.rejected].sort((a, b) => a.row - b.row).slice(0, 200);
  await pool.query(
    `INSERT INTO registration_sync_state (channel, last_rows_at, last_result) VALUES ($1, CASE WHEN $2 THEN now() END, $3)
     ON CONFLICT (channel) DO UPDATE SET last_seen_at = now(),
       last_rows_at = COALESCE(EXCLUDED.last_rows_at, registration_sync_state.last_rows_at),
       last_result = COALESCE(EXCLUDED.last_result, registration_sync_state.last_result)`,
    [channel, sent.length > 0, sent.length ? JSON.stringify({ ...result, rejected }) : null],
  );
}

// ---- Events ----

/**
 * Everyone in a city who hasn't attended elsewhere and wasn't taken out of this event ($1 event, $2 city, $3 date).
 * Someone who attended and has since registered again, for this date, wants to come back: they are listed too.
 */
const CITY_POOL = `SELECT DISTINCT ON (r.phone) p.id AS participant_id, r.slot_date, r.source, r.registered_at
  FROM registrations r JOIN participants p ON p.phone = r.phone
  WHERE r.city = $2
    AND NOT EXISTS (SELECT 1 FROM event_participants a JOIN events ae ON ae.id = a.event_id
      WHERE a.participant_id = p.id AND a.status = 'checked_in' AND a.event_id <> $1
        AND NOT COALESCE(r.slot_date = $3::date AND r.registered_at > COALESCE(a.check_in_time, a.arrived_at, (ae.event_date + 1)::timestamptz), false))
    AND NOT EXISTS (SELECT 1 FROM event_removals x WHERE x.participant_id = p.id AND x.event_id = $1)
  ORDER BY r.phone, (r.slot_date = $3::date) DESC NULLS LAST, r.slot_date DESC NULLS LAST, r.registered_at DESC NULLS LAST`;

/**
 * Brings one event's automatic list up to date: adds people of its city, drops listed people who have since
 * attended another event (unless they registered again), and refreshes the slot each one booked. Never touches anyone who has arrived, or
 * anyone an admin imported. With the automatic list off, it removes whoever it had added.
 */
export async function syncEvent(eventId: number): Promise<{ added: number; removed: number }> {
  return withTransaction(async (client) => {
    // The event lock comes first, as in every check-in, so a sync during the rush queues instead of deadlocking.
    const { rows: [event] } = await client.query(
      `SELECT e.status, e.event_date, e.checkin_enabled, e.auto_registrations, l.name, l.city
       FROM events e LEFT JOIN locations l ON l.id = e.location_id WHERE e.id = $1 FOR UPDATE OF e`,
      [eventId],
    );
    if (!event || event.status === 'completed') return { added: 0, removed: 0 };
    const on = event.checkin_enabled && event.auto_registrations && event.name;
    const city = on ? locationCity({ name: event.name, city: event.city ?? '' }) : null;
    if (!city) {
      const { rowCount } = await client.query(
        `DELETE FROM event_participants WHERE event_id = $1 AND from_registrations AND status = 'registered' AND seat_id IS NULL`, [eventId]);
      return { added: 0, removed: rowCount ?? 0 };
    }
    const params = [eventId, city, event.event_date];
    // NOT IN, not NOT EXISTS: Postgres then always looks people up in a hash. Right after a large load, before it
    // has statistics, it would otherwise compare everyone with everyone, seconds long with the event locked.
    const { rowCount: removed } = await client.query(
      `WITH pool AS (${CITY_POOL})
       DELETE FROM event_participants ep
       WHERE ep.event_id = $1 AND ep.from_registrations AND ep.status = 'registered' AND ep.seat_id IS NULL
         AND ep.participant_id NOT IN (SELECT participant_id FROM pool)`,
      params,
    );
    const { rows: listed } = await client.query<{ inserted: boolean }>(
      `WITH pool AS (${CITY_POOL})
       INSERT INTO event_participants (event_id, participant_id, registration_type, source, booked_slot, from_registrations)
       SELECT $1, participant_id, 'existing', source, slot_date, true FROM pool
       ON CONFLICT (event_id, participant_id) DO UPDATE SET
         booked_slot = EXCLUDED.booked_slot, source = COALESCE(event_participants.source, EXCLUDED.source)
       WHERE event_participants.booked_slot IS DISTINCT FROM EXCLUDED.booked_slot
         OR (event_participants.source IS NULL AND EXCLUDED.source IS NOT NULL)
       RETURNING (xmax = 0) AS inserted`,
      params,
    );
    // Registered online minutes before arriving and reached the desk before the sync did: not a walk-in after all.
    await client.query(
      `WITH pool AS (${CITY_POOL})
       UPDATE event_participants ep SET registration_type = 'existing', from_registrations = true
       FROM pool WHERE ep.event_id = $1 AND ep.registration_type = 'walk_in' AND ep.participant_id = pool.participant_id
         AND pool.registered_at <= ep.created_at`,
      params,
    );
    return { added: listed.filter((r) => r.inserted).length, removed: removed ?? 0 };
  });
}

/** Updates every open event with an automatic list, or only those of the given cities. */
export async function syncOpenEvents(cities?: Set<string>, exceptEventId?: number) {
  if (cities && !cities.size) return;
  const { rows } = await pool.query(
    `SELECT e.id, l.name, l.city FROM events e JOIN locations l ON l.id = e.location_id
     WHERE e.status IN ('draft', 'active') AND e.checkin_enabled AND e.auto_registrations ORDER BY e.id`,
  );
  for (const e of rows) {
    const city = locationCity(e);
    if (e.id === exceptEventId || (cities && (!city || !cities.has(city)))) continue;
    try {
      await syncEvent(e.id);
    } catch (err) {
      // One event must not stop the others, or fail the sync that already saved the registrations.
      console.error(JSON.stringify({ level: 'error', msg: 'event registrations sync failed', eventId: e.id, error: (err as Error).message }));
    }
  }
}

/** Like syncEvent, but a failure is logged instead of failing the admin action that triggered it. */
export async function trySyncEvent(eventId: number) {
  await syncEvent(eventId).catch((err) =>
    console.error(JSON.stringify({ level: 'error', msg: 'event registrations sync failed', eventId, error: (err as Error).message })));
}

/**
 * After an event ends: the people who were only invited (booked another date, never came) leave its list, so
 * its record is who booked it and who came. The city's other open events then drop the people who attended.
 */
export async function closeEventList(eventId: number) {
  await pool.query(`DELETE FROM event_participants ep WHERE ep.event_id = $1 AND ep.seat_id IS NULL AND ${invitedOnly()}`, [eventId]);
  await syncOpenEvents(undefined, eventId);
}

/** What the event's automatic list holds, for the Import page. */
export async function eventListStatus(eventId: number) {
  const { rows: [e] } = await pool.query(
    `SELECT e.status, e.event_date, e.checkin_enabled, e.auto_registrations, l.name, l.city
     FROM events e LEFT JOIN locations l ON l.id = e.location_id WHERE e.id = $1`, [eventId]);
  if (!e) throw notFound('Event');
  const city = e.name ? locationCity({ name: e.name, city: e.city ?? '' }) : null;
  const { rows: [n] } = await pool.query(
    `SELECT COUNT(*)::int AS listed,
       COUNT(*) FILTER (WHERE booked_slot = $2::date)::int AS "thisSlot",
       COUNT(*) FILTER (WHERE booked_slot > $2::date)::int AS "laterSlot"
     FROM event_participants WHERE event_id = $1 AND from_registrations`,
    [eventId, e.event_date],
  );
  const { rows: [state] } = await pool.query('SELECT max(last_seen_at) AS at FROM registration_sync_state');
  return {
    available: Boolean(e.checkin_enabled && e.status !== 'completed' && city),
    enabled: e.auto_registrations as boolean,
    city: city && cityLabel(city),
    listed: n.listed, thisSlot: n.thisSlot, laterSlot: n.laterSlot, earlierSlot: n.listed - n.thisSlot - n.laterSlot,
    lastSyncAt: state.at as Date | null,
  };
}

export async function setEventList(eventId: number, enabled: boolean) {
  const { rowCount } = await pool.query(
    `UPDATE events SET auto_registrations = $2 WHERE id = $1 AND checkin_enabled AND status <> 'completed'`, [eventId, enabled]);
  if (!rowCount) throw new AppError(409, 'NOT_AVAILABLE', 'Only an upcoming or live check-in event can fill itself from registrations.');
  return syncEvent(eventId);
}

// ---- The Registrations page ----

/** Which cities the admin may see: null for all of them (super admin), including rows that need a city. */
export async function citiesOf(locationIds: number[] | null): Promise<string[] | null> {
  if (!locationIds) return null;
  const { rows } = await pool.query<{ name: string; city: string }>('SELECT name, city FROM locations WHERE id = ANY($1::int[])', [locationIds]);
  return [...new Set(rows.flatMap((l) => locationCity(l) ?? []))];
}

export const ATTENDED = `EXISTS (SELECT 1 FROM participants p JOIN event_participants ep ON ep.participant_id = p.id
  WHERE p.phone = r.phone AND ep.status = 'checked_in')`;
/** One row per person and city: their latest booking ($1: the cities to include, or NULL for all). */
export const people = (slot = '') => `SELECT DISTINCT ON (r.phone, r.city) r.*, ${ATTENDED} AS attended, COUNT(*) OVER (PARTITION BY r.phone, r.city)::int AS bookings,
    lower(NULLIF(btrim(r.source), '')) AS "sourceKey", ${CODE} AS code
  FROM registrations r WHERE ($1::text[] IS NULL OR r.city = ANY($1::text[])) ${slot}
  ORDER BY r.phone, r.city, r.slot_date DESC NULLS LAST, r.registered_at DESC NULLS LAST`;

export async function registrationsOverview(scope: string[] | null) {
  const [groups, needsCity, total, state, book, credits] = await Promise.all([
    pool.query<{ city: string; slot: string | null; people: number; attended: number; bookings: number }>(
      `SELECT city, slot_date AS slot, COUNT(*)::int AS people, COUNT(*) FILTER (WHERE attended)::int AS attended, SUM(bookings)::int AS bookings
       FROM (${people()}) x WHERE city IS NOT NULL GROUP BY city, slot_date ORDER BY slot_date DESC NULLS LAST`, [scope]),
    scope ? null : pool.query<{ text: string; count: number }>(
      `SELECT city_raw AS text, COUNT(*)::int AS count FROM registrations WHERE city IS NULL GROUP BY city_raw ORDER BY count DESC, text LIMIT 100`),
    pool.query<{ n: number }>('SELECT COUNT(*)::int AS n FROM registrations r WHERE ($1::text[] IS NULL OR r.city = ANY($1::text[]))', [scope]),
    pool.query(`SELECT channel, last_seen_at AS "lastSeenAt", last_rows_at AS "lastRowsAt", last_result AS "lastResult"
      FROM registration_sync_state ORDER BY last_seen_at DESC`),
    loadCityBook(),
    // Every source with its invite codes, for the filters. `person` is null until someone names the code.
    pool.query<{ source: string | null; code: string | null; person: string | null }>(
      `SELECT DISTINCT lower(NULLIF(btrim(r.source), '')) AS source, ${CODE} AS code, ic.person_name AS person
       FROM registrations r LEFT JOIN invite_codes ic ON ic.code = ${CODE}
       WHERE r.city IS NOT NULL AND ($1::text[] IS NULL OR r.city = ANY($1::text[])) ORDER BY 1 NULLS LAST, 2 NULLS LAST`, [scope]),
  ]);
  const sources = new Map<string | null, { code: string; name: string | null }[]>();
  for (const c of credits.rows) {
    if (!sources.has(c.source)) sources.set(c.source, []);
    if (c.code) sources.get(c.source)!.push({ code: c.code, name: c.person });
  }
  const cities = new Map<string, { city: string; label: string; state: string; people: number; attended: number; bookings: number; slots: { slot: string | null; people: number; attended: number }[] }>();
  for (const g of groups.rows) {
    const c = cities.get(g.city) ?? { city: g.city, label: cityLabel(g.city), state: cityState(g.city, book), people: 0, attended: 0, bookings: 0, slots: [] };
    c.people += g.people; c.attended += g.attended; c.bookings += g.bookings;
    c.slots.push({ slot: g.slot, people: g.people, attended: g.attended });
    cities.set(g.city, c);
  }
  return {
    total: total.rows[0].n,
    cities: [...cities.values()].sort((a, b) => b.people - a.people),
    sources: [...sources].map(([source, codes]) => ({ source, codes })),
    needsCity: needsCity?.rows ?? [],
    cityChoices: scope ? [] : [...book.known].sort().map((c) => ({ city: c, label: cityLabel(c) })),
    // Row-level errors carry nothing personal (row number and reason), but only the super admin can act on them.
    sync: scope ? state.rows.map(({ lastResult: _r, ...s }) => s) : state.rows,
  };
}

/** Super admin: "these belong to Hyderabad". Remembers the spelling, so later sign-ups that use it need no help. */
export async function assignCity(text: string, city: string, actor: string) {
  const book = await loadCityBook();
  if (!book.known.has(city)) throw new AppError(400, 'UNKNOWN_CITY', 'Add this city under Locations first.');
  const alias = cityKey(text);
  const { rows } = await pool.query<{ city_raw: string }>('SELECT DISTINCT city_raw FROM registrations WHERE city IS NULL');
  const same = rows.map((r) => r.city_raw).filter((raw) => cityKey(raw) === alias);
  if (alias) {
    await pool.query(
      `INSERT INTO city_aliases (alias, city, created_by) VALUES ($1, $2, $3)
       ON CONFLICT (alias) DO UPDATE SET city = EXCLUDED.city, created_by = EXCLUDED.created_by`, [alias, city, actor]);
  }
  const { rowCount } = await pool.query(
    'UPDATE registrations SET city = $2, city_by_admin = true, updated_at = now() WHERE city IS NULL AND city_raw = ANY($1::text[])', [same, city]);
  await syncOpenEvents(new Set([city]));
  return { updated: rowCount ?? 0 };
}

/** A new or renamed location may be the city some registrations were waiting for. */
export async function resolvePendingCities() {
  const book = await loadCityBook();
  const { rows } = await pool.query<{ city_raw: string }>(`SELECT DISTINCT city_raw FROM registrations WHERE city IS NULL AND city_raw <> ''`);
  for (const { city_raw: raw } of rows) {
    const key = cityKey(raw);
    if (book.known.has(key)) await pool.query('UPDATE registrations SET city = $2 WHERE city IS NULL AND city_raw = $1', [raw, key]);
  }
  await syncOpenEvents();
}
