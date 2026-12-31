import { Router, type Request } from 'express';
import * as XLSX from 'xlsx';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { GRADES, LUNCH, STREAMS } from '../lib/answers.js';
import { adminOf } from '../lib/auth.js';
import { notFound } from '../lib/errors.js';
import { audit } from '../lib/audit.js';
import { getDashboard, sourceCondition } from '../services/dashboard.js';
import { cameAgain, cameBefore, invitedOnly, walkIn } from '../services/registrations.js';
import { removeRegistrations } from '../services/participants.js';
import { loadEvent } from './events.js';

/** Admin reporting endpoints mounted under /api/events/:id. */
export const adminRouter = Router({ mergeParams: true });

const TZ = process.env.EVENT_TIMEZONE || 'Asia/Kolkata';

// Every open dashboard polls every 5 s; within 3 s they share one computation, and an unchanged result
// answers 304 through Express's ETag (ARCH-ITEM-2.2). Per server instance, which is what matters on a burst.
const DASHBOARD_TTL_MS = 3000;
const dashboardCache = new Map<number, { at: number; data: Promise<unknown> }>();

adminRouter.get('/dashboard', async (req, res) => {
  const event = await loadEvent(Number((req.params as Record<string, string>).id));
  const now = Date.now();
  let hit = dashboardCache.get(event.id);
  if (!hit || now - hit.at > DASHBOARD_TTL_MS) {
    hit = { at: now, data: getDashboard(event) };
    dashboardCache.set(event.id, hit);
    hit.data.catch(() => dashboardCache.delete(event.id));
  }
  res.json(await hit.data);
});

/** Seat-level view of every team, for the Teams overview. */
adminRouter.get('/teams', async (req, res) => {
  const event = await loadEvent(Number((req.params as Record<string, string>).id));
  const { rows } = await pool.query(
    `SELECT t.id, t.team_number, t.capacity, t.room_id, r.name AS room_name,
       s.label, s.status, p.name AS student
     FROM teams t
     JOIN rooms r ON r.id = t.room_id
     JOIN seats s ON s.team_id = t.id
     LEFT JOIN event_participants ep ON ep.id = s.event_participant_id
     LEFT JOIN participants p ON p.id = ep.participant_id
     WHERE t.event_id = $1
     ORDER BY r.priority, t.team_number, s.position`,
    [event.id],
  );
  const teams = new Map<number, any>();
  for (const r of rows) {
    if (!teams.has(r.id)) {
      teams.set(r.id, { id: r.id, teamNumber: r.team_number, capacity: r.capacity, roomId: r.room_id, room: r.room_name, seats: [] });
    }
    teams.get(r.id).seats.push({ label: r.label, student: r.student });
  }
  res.json([...teams.values()]);
});

const PARTICIPANT_SELECT = `
  SELECT ep.id, p.name, p.phone, p.parent_phone AS "parentPhone", p.parent_name AS "parentName", p.school_college AS "schoolCollege",
    p.class AS "className", p.location, ep.source, ep.registration_type AS "registrationType", ep.status,
    r.id AS "roomId", r.name AS room, t.team_number AS "teamNumber", ep.seat_label AS "seatLabel",
    ep.check_in_time AS "checkInTime", ep.arrived_at AS "arrivedAt",
    ep.grade, ep.stream, ep.study_detail AS "studyDetail", ep.lunch, ep.booked_slot AS "bookedSlot",
    ${cameBefore()} AS "cameBefore"
  FROM event_participants ep
  JOIN participants p ON p.id = ep.participant_id
  LEFT JOIN rooms r ON r.id = ep.room_id
  LEFT JOIN teams t ON t.id = ep.team_id`;

const EVENT_DATE = '(SELECT ev.event_date FROM events ev WHERE ev.id = ep.event_id)';
const SLOT_FILTERS: Record<string, string> = {
  this: `(NOT ep.from_registrations OR ep.booked_slot = ${EVENT_DATE})`,
  earlier: `(ep.from_registrations AND (ep.booked_slot IS NULL OR ep.booked_slot < ${EVENT_DATE}))`,
  later: `(ep.from_registrations AND ep.booked_slot > ${EVENT_DATE})`,
};

/**
 * Status (`filter`) and marketing source (`source`, a key from the dashboard's source funnel) filters,
 * shared by the participants list and the export. Pushes any parameters onto `params`.
 */
function listFilters(query: Request['query'], params: unknown[]): string[] {
  const conds: string[] = [];
  const filter = String(query.filter ?? 'all');
  if (filter === 'checked_in') conds.push('ep.seat_id IS NOT NULL');
  if (filter === 'pending') conds.push(`ep.seat_id IS NULL AND ep.status = 'registered'`);
  if (filter === 'waiting') conds.push(`ep.status = 'waiting'`);
  if (filter === 'walk_in') conds.push(walkIn());
  if (filter === 'returning') conds.push(cameBefore());
  if (filter === 'veg' || filter === 'non_veg') conds.push(`ep.lunch = '${filter}'`);
  // Which date they booked. Imported people are on this event's own list, so they count as this slot.
  const slot = String(query.slot ?? '');
  if (Object.hasOwn(SLOT_FILTERS, slot)) conds.push(SLOT_FILTERS[slot]);
  // Class and stream filters, from the dashboard's class breakdown.
  const grade = String(query.grade ?? '');
  if (grade in GRADES) { params.push(grade); conds.push(`ep.grade = $${params.length}`); }
  const stream = String(query.stream ?? '');
  if (stream in STREAMS) { params.push(stream); conds.push(`ep.stream = $${params.length}`); }
  const source = typeof query.source === 'string' ? query.source.trim().slice(0, 100) : '';
  if (source) {
    const { sql, param } = sourceCondition(source, params.length + 1);
    if (param !== undefined) params.push(param);
    conds.push(sql);
  }
  return conds;
}

/**
 * WHERE conditions for the participants list (and bulk removal): status and source filters, room, team,
 * and the search box. `params` must already hold the event id as $1.
 */
function participantConditions(query: Request['query'], params: unknown[]): string[] {
  const q = String(query.q ?? '').trim();
  const conds = ['ep.event_id = $1', ...listFilters(query, params)];
  const roomId = Number(query.roomId);
  if (Number.isInteger(roomId) && roomId > 0) {
    params.push(roomId);
    conds.push(`ep.room_id = $${params.length}`);
  }
  const teamNumber = Number(query.team);
  if (Number.isInteger(teamNumber) && teamNumber > 0) {
    params.push(teamNumber);
    conds.push(`t.team_number = $${params.length}`);
  }

  if (q) {
    const seat = q.match(/^(?:team\s*)?(\d{1,4})\s*([a-z]{0,2})$/i);
    const digits = q.replace(/[\s-]/g, '');
    if (seat && digits.length <= 5) {
      // "17" → team 17, "17B" / "Team 17 B" → that seat. Also allow partial phone matches.
      params.push(Number(seat[1]));
      const teamParam = params.length;
      if (seat[2]) {
        params.push(seat[2].toUpperCase());
        conds.push(`(t.team_number = $${teamParam} AND upper(ep.seat_label) = $${params.length})`);
      } else {
        params.push(`%${digits}%`);
        conds.push(`(t.team_number = $${teamParam} OR p.phone LIKE $${params.length})`);
      }
    } else if (/^\+?\d{3,}$/.test(digits)) {
      params.push(`%${digits.replace(/^\+?91(?=\d{10}$)/, '')}%`);
      conds.push(`(p.phone LIKE $${params.length} OR p.parent_phone LIKE $${params.length})`);
    } else {
      for (const word of q.toLowerCase().split(/\s+/).slice(0, 5)) {
        // A source only from its start: "asha" must not find everyone who came through "cba-tasha".
        params.push(`${word.replace(/[%_\\]/g, '\\$&')}%`);
        const p = `$${params.length}`;
        conds.push(`(lower(p.name) LIKE '%' || ${p} OR lower(p.school_college) LIKE '%' || ${p}
          OR lower(COALESCE(p.location, '')) LIKE '%' || ${p} OR lower(COALESCE(ep.source, '')) LIKE ${p})`);
      }
    }
  }
  return conds;
}

adminRouter.get('/participants', async (req, res) => {
  const event = await loadEvent(Number((req.params as Record<string, string>).id));
  const params: unknown[] = [event.id];
  const conds = participantConditions(req.query, params);

  const { rows } = await pool.query(
    `${PARTICIPANT_SELECT} WHERE ${conds.join(' AND ')}
     ORDER BY ep.check_in_time DESC NULLS LAST, ep.arrived_at DESC NULLS LAST, ${invitedOnly()}, p.name LIMIT 500`,
    params,
  );
  const { rows: [{ total }] } = await pool.query(
    `SELECT COUNT(*)::int AS total FROM event_participants ep
     JOIN participants p ON p.id = ep.participant_id LEFT JOIN teams t ON t.id = ep.team_id
     WHERE ${conds.join(' AND ')}`,
    params,
  );
  res.json({ total, rows });
});

/** A volunteer corrects a student's lunch choice (they changed their mind, or tapped the wrong one). */
adminRouter.patch('/participants/:epId/lunch', async (req, res) => {
  const event = await loadEvent(Number((req.params as Record<string, string>).id));
  const { lunch } = z.object({ lunch: z.enum(['veg', 'non_veg']).nullable() }).parse(req.body);
  const { rowCount } = await pool.query(
    'UPDATE event_participants SET lunch = $3 WHERE id = $1 AND event_id = $2',
    [Number(req.params.epId), event.id, lunch],
  );
  if (!rowCount) throw notFound('Participant');
  await audit(req, 'participant.lunch', { eventId: event.id, target: req.params.epId, details: { lunch } });
  res.json({ lunch });
});

const removeInput = z.union([
  z.object({ ids: z.array(z.number().int().positive()).min(1).max(5000), includeArrived: z.boolean().optional() }),
  z.object({ matching: z.object({ q: z.string().max(100).optional(), filter: z.string().max(20).optional(), source: z.string().max(100).optional(),
    // Anything the list can be narrowed by must be here too, or removing "everyone matching" would remove more than is shown.
    slot: z.enum(['this', 'earlier', 'later']).optional() }) }),
]);

/**
 * Removes registrations from this event: the ticked rows (`ids`) or everyone matching the list's search and
 * filters (`matching`). By default only people who haven't arrived are removed. For ticked rows,
 * includeArrived also removes seated or waiting people (a test check-in, say) and frees their seats.
 * Removing by search never touches anyone who has arrived.
 */
adminRouter.post('/participants/remove', async (req, res) => {
  const event = await loadEvent(Number((req.params as Record<string, string>).id));
  const v = removeInput.parse(req.body);
  const params: unknown[] = [event.id];
  let where: string;
  let includeArrived = false;
  if ('ids' in v) {
    params.push(v.ids);
    where = `ep.event_id = $1 AND ep.id = ANY($${params.length}::int[])`;
    includeArrived = Boolean(v.includeArrived);
  } else {
    where = participantConditions(v.matching, params).join(' AND ');
  }
  res.json(await removeRegistrations(event.id, where, params, {
    includeArrived, actor: adminOf(req).email, reason: 'ids' in v ? 'selected' : 'search', keepOut: true,
  }));
});

adminRouter.get('/export', async (req, res) => {
  const event = await loadEvent(Number((req.params as Record<string, string>).id));
  const format = req.query.format === 'xlsx' ? 'xlsx' : 'csv';
  const params: unknown[] = [event.id];
  const conds = ['ep.event_id = $1', ...listFilters(req.query, params)];
  // The event's roster: who booked it and who came. People only invited from other dates are asked for by slot.
  if (!req.query.slot) conds.push(`NOT ${invitedOnly()}`);
  const { rows } = await pool.query(
    `${PARTICIPANT_SELECT} WHERE ${conds.join(' AND ')}
     ORDER BY r.priority NULLS LAST, t.team_number NULLS LAST, ep.seat_label, p.name`,
    params,
  );
  const timeFmt = new Intl.DateTimeFormat('en-IN', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true });
  const data = rows.map((r) => ({
    Name: r.name,
    Phone: r.phone,
    'Parent Name': r.parentName ?? '',
    'Parent Phone': r.parentPhone ?? '',
    'School/College': r.schoolCollege,
    Class: r.grade ? GRADES[r.grade as keyof typeof GRADES] : (r.className ?? ''),
    Stream: r.stream === 'other' ? (r.studyDetail ?? 'Other') : r.stream ? STREAMS[r.stream as keyof typeof STREAMS] : (r.grade === 'college' || r.grade === 'other' ? r.studyDetail ?? '' : ''),
    Lunch: r.lunch ? LUNCH[r.lunch as keyof typeof LUNCH] : '',
    'Coming From': r.location ?? '',
    Source: r.source ?? (r.registrationType === 'walk_in' ? (r.cameBefore ? 'Came again' : 'Walk-in') : ''),
    'Registration Type': r.registrationType === 'walk_in' ? (r.cameBefore ? 'Came again' : 'Walk-in') : 'Existing',
    'Slot Booked': r.bookedSlot ?? '',
    Status: r.checkInTime ? 'Checked In' : r.status === 'waiting' ? 'Waiting for Seat' : 'Not Arrived',
    Room: r.room ?? '',
    Team: r.teamNumber ? `${event.teamNamePrefix} ${r.teamNumber}` : '',
    Seat: r.teamNumber ? `${r.teamNumber}${r.seatLabel}` : '',
    'Check-in Time': (r.checkInTime ?? r.arrivedAt) ? timeFmt.format(r.checkInTime ?? r.arrivedAt).toUpperCase() : '',
  }));

  const sheet = XLSX.utils.json_to_sheet(data, {
    header: ['Name', 'Phone', 'Parent Name', 'Parent Phone', 'School/College', 'Class', 'Stream', 'Lunch', 'Coming From', 'Source', 'Registration Type', 'Slot Booked', 'Status', 'Room', 'Team', 'Seat', 'Check-in Time'],
  });
  const part = req.query.filter === 'pending' ? '-not-arrived' : '';
  const safeName = `${event.name}-${event.date}${part}`.replace(/[^\w-]+/g, '_');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
  if (format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}.csv"`);
    res.send('﻿' + XLSX.utils.sheet_to_csv(sheet));
  } else {
    sheet['!cols'] = [24, 13, 20, 13, 28, 16, 18, 9, 20, 14, 16, 12, 12, 12, 10, 7, 13].map((wch) => ({ wch }));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'Participants');
    const buffer = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}.xlsx"`);
    res.send(buffer);
  }
});

/** Everything the Rooms & Teams page needs, in one round-trip. */
adminRouter.get('/rooms-overview', async (req, res) => {
  const event = await loadEvent(Number((req.params as Record<string, string>).id));
  const [counts, rooms, seats, waiting, log] = await Promise.all([
    pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE registration_type = 'existing' AND NOT ${invitedOnly()})::int AS registered,
         COUNT(*) FILTER (WHERE ${walkIn()})::int AS "walkIns",
         COUNT(*) FILTER (WHERE ${cameAgain()})::int AS "cameAgain",
         COUNT(*) FILTER (WHERE status IN ('waiting', 'checked_in'))::int AS arrivals,
         COUNT(*) FILTER (WHERE seat_id IS NOT NULL)::int AS assigned,
         COUNT(*) FILTER (WHERE status = 'waiting')::int AS waiting
       FROM event_participants ep WHERE event_id = $1`,
      [event.id],
    ),
    pool.query(
      `SELECT r.id, r.name, r.capacity, r.priority, r.is_active AS "isActive",
         r.team_size AS "teamSizeOverride", COALESCE(r.team_size, $2) AS "teamSize",
         (SELECT COUNT(*)::int FROM event_participants ep WHERE ep.room_id = r.id) AS used,
         (SELECT COUNT(*)::int FROM teams t WHERE t.room_id = r.id) AS "teamCount",
         (SELECT COUNT(*)::int FROM seats s JOIN teams t ON t.id = s.team_id WHERE t.room_id = r.id) AS "seatCount"
       FROM rooms r WHERE r.event_id = $1 ORDER BY r.priority`,
      [event.id, event.teamSize],
    ),
    pool.query(
      `SELECT t.id AS "teamId", t.room_id AS "roomId", t.team_number AS "teamNumber", t.capacity,
         s.label, ep.id AS "eventParticipantId", p.name AS student, ep.check_in_time AS "checkInTime"
       FROM teams t
       JOIN seats s ON s.team_id = t.id
       LEFT JOIN event_participants ep ON ep.id = s.event_participant_id
       LEFT JOIN participants p ON p.id = ep.participant_id
       WHERE t.event_id = $1
       ORDER BY t.room_id, t.team_number, s.position`,
      [event.id],
    ),
    pool.query(
      `SELECT ep.id, p.name, p.school_college AS "schoolCollege", ep.registration_type AS "registrationType",
         ep.arrived_at AS "arrivedAt"
       FROM event_participants ep JOIN participants p ON p.id = ep.participant_id
       WHERE ep.event_id = $1 AND ep.status = 'waiting'
       ORDER BY ep.arrived_at NULLS LAST, ep.id LIMIT 500`,
      [event.id],
    ),
    pool.query(
      `SELECT id, action, details, created_by AS "createdBy", created_at AS "createdAt"
       FROM allocation_log WHERE event_id = $1 ORDER BY created_at DESC LIMIT 12`,
      [event.id],
    ),
  ]);

  const teams = new Map<number, any>();
  for (const s of seats.rows) {
    if (!teams.has(s.teamId)) {
      teams.set(s.teamId, { id: s.teamId, roomId: s.roomId, teamNumber: s.teamNumber, capacity: s.capacity, seats: [] });
    }
    teams.get(s.teamId).seats.push({
      label: s.label, student: s.student, eventParticipantId: s.eventParticipantId, checkInTime: s.checkInTime,
    });
  }

  const tablesBuilt = rooms.rows.some((r) => r.seatCount > 0);
  const roomList = rooms.rows.map((r) => {
    // Before activation there are no seat rows yet: approved capacity is the plan.
    const seatTotal = tablesBuilt ? r.seatCount : r.capacity;
    return {
      ...r,
      available: Math.max(0, seatTotal - r.used),
      completeTeams: Math.floor(r.capacity / r.teamSize),
      partialSeats: r.capacity % r.teamSize,
    };
  });
  const c = counts.rows[0];
  const activeRooms = roomList.filter((r) => r.isActive);
  const approvedCapacity = activeRooms.reduce((n, r) => n + r.capacity, 0);
  const availableSeats = activeRooms.reduce((n, r) => n + r.available, 0);
  res.json({
    event,
    stats: {
      expected: event.expectedStudents,
      registered: c.registered,
      walkIns: c.walkIns,
      cameAgain: c.cameAgain,
      participants: c.registered + c.walkIns + c.cameAgain,
      arrivals: c.arrivals,
      assigned: c.assigned,
      waiting: c.waiting,
      notArrived: c.registered + c.walkIns + c.cameAgain - c.arrivals,
      approvedCapacity,
      disabledCapacity: roomList.filter((r) => !r.isActive).reduce((n, r) => n + r.capacity, 0),
      availableSeats,
      shortage: Math.max(0, c.waiting - availableSeats),
      aboveExpected: Math.max(0, c.arrivals - event.expectedStudents),
    },
    rooms: roomList,
    teams: [...teams.values()],
    waiting: waiting.rows,
    log: log.rows,
  });
});
