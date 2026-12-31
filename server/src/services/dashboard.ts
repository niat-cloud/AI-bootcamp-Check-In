import { pool } from '../db/pool.js';
import { arrivalTimeline } from '../lib/timeline.js';
import { groupColleges } from '../lib/colleges.js';
import { cameAgain, cameBefore, CODE, invitedOnly, walkIn } from './registrations.js';

/** Everyone who reached the venue, including those still waiting for a seat. */
const ARRIVED = `ep.status IN ('waiting', 'checked_in')`;
/** When someone reached the venue. Seats given before arrival times were recorded only have a check-in time. */
const ARRIVED_AT = `COALESCE(ep.arrived_at, ep.check_in_time)`;
/** On this event's books: booked or imported for it, or here. People only invited from other dates are not. */
const LISTED = `NOT ${invitedOnly('$2::date')}`;
/** Booked another date than this event's ($2). */
const OTHER_SLOT = `(ep.from_registrations AND ep.booked_slot IS DISTINCT FROM $2::date)`;

/** Source filter keys for registrations without a source (see `sourceCondition`). */
export const NO_SOURCE = '__none';
export const WALK_IN = '__walk_in';
export const CAME_AGAIN = '__came_again';

/** The marketing source. Some imported lists hold the invite code there instead: that code's source is meant. */
const SOURCE = `COALESCE((SELECT c.source FROM invite_codes c WHERE c.code = upper(ep.source)), ep.source)`;

/** SQL condition (and its parameter, if any) selecting one source group from the dashboard. */
export function sourceCondition(key: string, paramIndex: number): { sql: string; param?: string } {
  if (key === NO_SOURCE) return { sql: `ep.source IS NULL AND ep.registration_type = 'existing'` };
  if (key === WALK_IN) return { sql: `ep.source IS NULL AND ${walkIn()}` };
  if (key === CAME_AGAIN) return { sql: `ep.source IS NULL AND ${cameAgain()}` };
  return { sql: `lower(${SOURCE}) = $${paramIndex}`, param: key.toLowerCase() };
}

interface DashboardEvent {
  id: number;
  date: string;
  status: string;
  expectedStudents: number;
}

/** Everything the event dashboard shows, computed from the event's own rows. */
export async function getDashboard<E extends DashboardEvent>(event: E) {
  const id = event.id;
  const [counts, rooms, teams, seats, recentActivity, firstCheckIns, waiting, arrivals, sources, areas, schools, answers] =
    await Promise.all([
      pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE ep.registration_type = 'existing' AND ${LISTED})::int AS registered,
           COUNT(*) FILTER (WHERE ${walkIn('$2::date')})::int AS "walkIns",
           COUNT(*) FILTER (WHERE ${cameAgain('$2::date')})::int AS "cameAgain",
           COUNT(*) FILTER (WHERE ${ARRIVED} AND ${cameBefore('$2::date')})::int AS returning,
           COUNT(*) FILTER (WHERE ${ARRIVED})::int AS arrived,
           COUNT(*) FILTER (WHERE ep.seat_id IS NOT NULL)::int AS seated,
           COUNT(*) FILTER (WHERE ep.status = 'waiting')::int AS waiting,
           COUNT(*) FILTER (WHERE ${ARRIVED} AND ${ARRIVED_AT} >= now() - interval '15 minutes')::int AS "arrivedLast15Min",
           COUNT(*) FILTER (WHERE ep.registration_type = 'existing' AND ep.source IS NULL AND NOT ${OTHER_SLOT})::int AS "withoutSource",
           COUNT(*) FILTER (WHERE ep.registration_type = 'existing' AND NOT ${OTHER_SLOT})::int AS "slotRegistered",
           COUNT(*) FILTER (WHERE ep.registration_type = 'existing' AND NOT ${OTHER_SLOT} AND ${ARRIVED})::int AS "slotArrived",
           COUNT(*) FILTER (WHERE ${OTHER_SLOT})::int AS "otherSlots",
           COUNT(*) FILTER (WHERE ${OTHER_SLOT} AND ${ARRIVED})::int AS "otherSlotsArrived",
           max(${ARRIVED_AT}) FILTER (WHERE ${ARRIVED}) AS "lastArrivalAt"
         FROM event_participants ep WHERE ep.event_id = $1`,
        [id, event.date],
      ),
      pool.query(
        `SELECT r.id, r.name, r.capacity, r.priority, r.is_active AS "isActive",
           (SELECT COUNT(*)::int FROM event_participants ep WHERE ep.room_id = r.id) AS used
         FROM rooms r WHERE r.event_id = $1 ORDER BY r.priority`,
        [id],
      ),
      pool.query(
        `SELECT t.id, t.team_number AS "teamNumber", t.capacity, t.room_id AS "roomId",
           COUNT(s.id) FILTER (WHERE s.status = 'assigned')::int AS assigned
         FROM teams t LEFT JOIN seats s ON s.team_id = t.id
         WHERE t.event_id = $1 GROUP BY t.id ORDER BY t.room_id, t.team_number`,
        [id],
      ),
      pool.query(
        `SELECT s.team_id AS "teamId", s.label, p.name AS student
         FROM seats s
         LEFT JOIN event_participants ep ON ep.id = s.event_participant_id
         LEFT JOIN participants p ON p.id = ep.participant_id
         WHERE s.event_id = $1 ORDER BY s.team_id, s.position`,
        [id],
      ),
      seatedList(id, 'DESC', 15),
      seatedList(id, 'ASC', 5),
      pool.query(
        `SELECT ep.id, p.name, p.school_college AS "schoolCollege", ep.registration_type AS "registrationType",
           ep.arrived_at AS "arrivedAt"
         FROM event_participants ep JOIN participants p ON p.id = ep.participant_id
         WHERE ep.event_id = $1 AND ep.status = 'waiting'
         ORDER BY ep.arrived_at NULLS LAST, ep.id LIMIT 10`,
        [id],
      ),
      pool.query(
        `SELECT floor(extract(epoch FROM ${ARRIVED_AT}) / 300)::bigint * 300 AS bucket, COUNT(*)::int AS n
         FROM event_participants ep
         WHERE ep.event_id = $1 AND ${ARRIVED} AND ${ARRIVED_AT} IS NOT NULL
         GROUP BY 1 ORDER BY 1`,
        [id],
      ),
      sourceFunnel(id, event.date),
      breakdown(id, event.date, 'p.location'),
      breakdown(id, event.date, 'p.school_college'),
      answerCounts(id),
    ]);

  const c = counts.rows[0];
  const activeRooms = rooms.rows.filter((r) => r.isActive);
  const seatsByTeam = new Map<number, { label: string; student: string | null }[]>();
  for (const s of seats.rows) {
    if (!seatsByTeam.has(s.teamId)) seatsByTeam.set(s.teamId, []);
    seatsByTeam.get(s.teamId)!.push({ label: s.label, student: s.student });
  }

  return {
    event,
    generatedAt: new Date().toISOString(),
    stats: {
      expected: event.expectedStudents,
      registered: c.registered,
      walkIns: c.walkIns,
      // Back without registering again; and everyone here who has been to an earlier event, registered or not.
      cameAgain: c.cameAgain,
      returning: c.returning,
      total: c.registered + c.walkIns + c.cameAgain,
      arrived: c.arrived,
      seated: c.seated,
      waiting: c.waiting,
      notArrived: c.registered + c.walkIns + c.cameAgain - c.arrived,
      arrivedLast15Min: c.arrivedLast15Min,
      lastArrivalAt: c.lastArrivalAt as Date | null,
      withoutSource: c.withoutSource,
      // The show-up rate: only people who booked this date (or were imported for it), of whom how many came.
      slotRegistered: c.slotRegistered,
      slotArrived: c.slotArrived,
      // Invited from other dates, and how many of them came.
      otherSlots: c.otherSlots,
      otherSlotsArrived: c.otherSlotsArrived,
      capacity: activeRooms.reduce((n, r) => n + r.capacity, 0),
      seatsLeft: activeRooms.reduce((n, r) => n + Math.max(0, r.capacity - r.used), 0),
    },
    rooms: rooms.rows,
    teams: teams.rows.map((t) => ({ ...t, seats: seatsByTeam.get(t.id) ?? [] })),
    recentActivity,
    firstCheckIns,
    waiting: waiting.rows,
    arrivals: arrivalTimeline(arrivals.rows, event.status === 'active'),
    sources,
    areas,
    schools,
    answers,
  };
}

/**
 * The check-in answers of everyone who has arrived: lunch counts for the kitchen, and class and stream
 * counts. "notAnswered" is anyone seated without answering (seated at the gate, or before these questions).
 */
async function answerCounts(eventId: number) {
  const { rows } = await pool.query(
    `SELECT 'lunch' AS q, lunch AS v, COUNT(*)::int AS n FROM event_participants ep
       WHERE event_id = $1 AND ${ARRIVED} GROUP BY lunch
     UNION ALL
     SELECT 'grade', grade, COUNT(*)::int FROM event_participants ep
       WHERE event_id = $1 AND ${ARRIVED} GROUP BY grade
     UNION ALL
     SELECT 'stream', stream, COUNT(*)::int FROM event_participants ep
       WHERE event_id = $1 AND ${ARRIVED} AND grade IN ('class_11', 'class_12', 'passed_12') GROUP BY stream`,
    [eventId],
  );
  const pick = (q: string) => {
    const counts: Record<string, number> = {};
    let notAnswered = 0;
    for (const r of rows.filter((r) => r.q === q)) {
      if (r.v) counts[r.v] = r.n; else notAnswered += r.n;
    }
    return { counts, notAnswered };
  };
  return { lunch: pick('lunch'), grade: pick('grade'), stream: pick('stream') };
}

/** Seated students, newest or earliest first. */
async function seatedList(eventId: number, order: 'ASC' | 'DESC', limit: number) {
  const { rows } = await pool.query(
    `SELECT ep.id, p.name, p.school_college AS "schoolCollege", t.team_number AS "teamNumber",
       ep.seat_label AS "seatLabel", r.name AS "roomName", ep.check_in_time AS "checkInTime"
     FROM event_participants ep
     JOIN participants p ON p.id = ep.participant_id
     LEFT JOIN teams t ON t.id = ep.team_id
     LEFT JOIN rooms r ON r.id = ep.room_id
     WHERE ep.event_id = $1 AND ep.seat_id IS NOT NULL AND ep.check_in_time IS NOT NULL
     ORDER BY ep.check_in_time ${order}, ep.id ${order}
     LIMIT ${limit}`,
    [eventId],
  );
  return rows;
}

/**
 * Registered → arrived for each marketing source. Sources are grouped case-insensitively and shown in
 * their most common spelling. Walk-ins, returning students and rows without a source get their own groups.
 * `key` is what the participants list and export take as their `source` filter. `codes` splits a source by
 * invite code: each one is a person who calls students and invites them.
 */
async function sourceFunnel(eventId: number, date: string) {
  const { rows } = await pool.query(
    `WITH list AS MATERIALIZED (
       SELECT ${SOURCE} AS source, CASE WHEN ep.source IS NOT NULL THEN 'source' WHEN ${walkIn('$2::date')} THEN 'walk_in'
           WHEN ${cameAgain('$2::date')} THEN 'came_again' ELSE 'none' END AS kind, ${ARRIVED} AS arrived, p.phone,
         (SELECT c.code FROM invite_codes c WHERE c.code = upper(ep.source)) AS code
       FROM event_participants ep JOIN participants p ON p.id = ep.participant_id
       -- A no-show from another date who came today would count as 100% show-up, so only this date's bookings are compared.
       WHERE ep.event_id = $1 AND NOT ${OTHER_SLOT}
     ), credited AS (
       SELECT list.source, kind, arrived, COALESCE(list.code, reg.code) AS code
       FROM list LEFT JOIN LATERAL (SELECT ${CODE} AS code FROM registrations r
         WHERE r.phone = list.phone AND lower(r.source) = lower(list.source)
         ORDER BY (r.slot_date = $2::date) DESC NULLS LAST, r.slot_date DESC NULLS LAST, r.registered_at DESC NULLS LAST LIMIT 1) reg ON true
     )
     SELECT GROUPING(x.code) = 1 AS total, mode() WITHIN GROUP (ORDER BY x.source COLLATE "C") AS label, lower(x.source) AS source, x.kind,
       x.code, (SELECT c.person_name FROM invite_codes c WHERE c.code = x.code) AS name,
       COUNT(*)::int AS registered, COUNT(*) FILTER (WHERE arrived)::int AS arrived
     FROM credited x
     GROUP BY GROUPING SETS ((lower(x.source), x.kind), (lower(x.source), x.kind, x.code))
     ORDER BY registered DESC, arrived DESC`,
    [eventId, date],
  );
  const codes = rows.filter((r) => !r.total && r.code);
  return rows.filter((r) => r.total).map((r) => {
    const kind = r.kind as 'source' | 'walk_in' | 'came_again' | 'none';
    return {
      key: kind === 'source' ? r.label as string : kind === 'walk_in' ? WALK_IN : kind === 'came_again' ? CAME_AGAIN : NO_SOURCE,
      source: r.label ?? { walk_in: 'Walk-in', came_again: 'Came again', none: 'Not specified', source: '' }[kind],
      kind,
      registered: r.registered as number,
      arrived: r.arrived as number,
      codes: codes.filter((c) => c.source === r.source && c.kind === r.kind)
        .map((c) => ({ code: c.code as string, name: c.name as string | null, registered: c.registered as number, arrived: c.arrived as number })),
    };
  });
}

/**
 * Registered → arrived grouped by a free-text participant column (area, school), case- and
 * space-insensitively. The top groups by arrivals, then the long tail and missing values as totals.
 */
async function breakdown(eventId: number, date: string, column: 'p.location' | 'p.school_college', top = 8) {
  const { rows } = await pool.query(
    `SELECT mode() WITHIN GROUP (ORDER BY g.label COLLATE "C") AS label,
       COUNT(*)::int AS registered,
       COUNT(*) FILTER (WHERE g.arrived)::int AS arrived
     FROM (
       SELECT NULLIF(btrim(regexp_replace(${column}, '\\s+', ' ', 'g')), '') AS label, ${ARRIVED} AS arrived
       FROM event_participants ep JOIN participants p ON p.id = ep.participant_id
       WHERE ep.event_id = $1 AND ${LISTED}
     ) g
     GROUP BY lower(g.label)
     ORDER BY arrived DESC, registered DESC, label`,
    [eventId, date],
  );
  // Colleges are typed in dozens of spellings; counted together, as on the Registrations page.
  const named = column === 'p.location' ? rows.filter((r) => r.label)
    : groupColleges(rows.filter((r) => r.label).map((r) => ({ college: r.label, count: { registered: r.registered, attended: r.arrived } })))
      .map((g) => ({ label: g.name, registered: g.registered, arrived: g.attended })).sort((a, b) => b.arrived - a.arrived || b.registered - a.registered);
  const sum = (list: { registered: number; arrived: number }[]) => ({
    registered: list.reduce((n, r) => n + r.registered, 0),
    arrived: list.reduce((n, r) => n + r.arrived, 0),
  });
  return {
    rows: named.slice(0, top) as { label: string; registered: number; arrived: number }[],
    others: { count: Math.max(0, named.length - top), ...sum(named.slice(top)) },
    missing: sum(rows.filter((r) => !r.label) as { registered: number; arrived: number }[]),
  };
}
