import { Router } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { pool, withTransaction } from '../db/pool.js';
import { adminOf, canAccessLocation } from '../lib/auth.js';
import { AppError, badRequest, notFound } from '../lib/errors.js';
import { normalizePhone } from '../lib/phone.js';
import { removeRegistrations } from '../services/participants.js';
import { logAllocation } from '../services/rooms.js';
import { loadEvent } from './events.js';

export const importRouter = Router({ mergeParams: true });

const rowInput = z.object({
  rowNumber: z.number().int(),
  name: z.string().nullish(),
  phone: z.union([z.string(), z.number()]).nullish(),
  schoolCollege: z.string().nullish(),
  className: z.union([z.string(), z.number()]).nullish(),
  parentPhone: z.union([z.string(), z.number()]).nullish(),
  parentName: z.string().nullish(),
  location: z.string().nullish(),
  source: z.string().nullish(),
  /** College events: the classroom the student sits in. It becomes one of the event's rooms. */
  classroom: z.union([z.string(), z.number()]).nullish(),
});
const importInput = z.object({ rows: z.array(rowInput).max(20000), fileName: z.string().trim().max(200).optional() });

const clean = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim().replace(/\s+/g, ' '));

importRouter.post('/import', async (req, res) => {
  const eventId = Number((req.params as Record<string, string>).id);
  const event = await loadEvent(eventId);
  if (event.status === 'completed') throw new AppError(409, 'EVENT_LOCKED', 'Cannot import into a completed event.');
  const { rows, fileName } = importInput.parse(req.body);
  // A college event has no check-in: each student's classroom comes from the list, so it is required.
  const college = event.checkinEnabled === false && event.submissionMode !== 'team_name';

  const rejected: { rowNumber: number; name: string; phone: string; reason: string }[] = [];
  const accepted = new Map<string, {
    name: string; phone: string; school: string; className: string | null; parentPhone: string | null; parentName: string | null; location: string | null; source: string | null;
    classroom: string | null;
  }>();

  for (const r of rows) {
    const name = clean(r.name);
    const rawPhone = clean(r.phone);
    const school = clean(r.schoolCollege);
    if (!name && !rawPhone && !school) {
      rejected.push({ rowNumber: r.rowNumber, name, phone: rawPhone, reason: 'Empty row' });
      continue;
    }
    if (!name) {
      rejected.push({ rowNumber: r.rowNumber, name, phone: rawPhone, reason: 'Missing name' });
      continue;
    }
    const phone = normalizePhone(rawPhone);
    if (!phone) {
      rejected.push({ rowNumber: r.rowNumber, name, phone: rawPhone, reason: rawPhone ? 'Invalid phone number' : 'Missing phone number' });
      continue;
    }
    const classroom = clean(r.classroom).slice(0, 60) || null;
    if (college && !classroom) {
      rejected.push({ rowNumber: r.rowNumber, name, phone: rawPhone, reason: 'Missing classroom' });
      continue;
    }
    if (accepted.has(phone)) {
      rejected.push({ rowNumber: r.rowNumber, name, phone: rawPhone, reason: `Duplicate phone in file (same as ${accepted.get(phone)!.name})` });
      continue;
    }
    accepted.set(phone, {
      name,
      phone,
      school,
      className: clean(r.className) || null,
      parentPhone: normalizePhone(r.parentPhone) ?? (clean(r.parentPhone) || null),
      parentName: clean(r.parentName) || null,
      location: clean(r.location) || null,
      source: clean(r.source) || null,
      classroom,
    });
  }

  const list = [...accepted.values()];
  const summary = await withTransaction(async (client) => {
    if (list.length === 0) return { imported: 0, alreadyRegistered: 0, newPeople: 0, returningPeople: 0, classroomsCreated: 0 };
    // Rooms may be created below: take the same event lock as every room change and check-in.
    if (college) await client.query('SELECT id FROM events WHERE id = $1 FOR UPDATE', [eventId]);
    const { rows: [batch] } = await client.query(
      `INSERT INTO import_batches (event_id, kind, label, row_count, created_by) VALUES ($1, 'file', $2, $3, $4) RETURNING id`,
      [eventId, fileName || 'Uploaded file', rows.length, adminOf(req).email],
    );
    const { rows: people } = await client.query(
      `INSERT INTO participants (name, phone, school_college, class, parent_phone, location, parent_name)
       SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[])
       ON CONFLICT (phone) DO UPDATE SET
         name = EXCLUDED.name,
         school_college = COALESCE(NULLIF(EXCLUDED.school_college, ''), participants.school_college),
         class = COALESCE(EXCLUDED.class, participants.class),
         parent_phone = COALESCE(EXCLUDED.parent_phone, participants.parent_phone),
         parent_name = COALESCE(EXCLUDED.parent_name, participants.parent_name),
         location = COALESCE(EXCLUDED.location, participants.location),
         updated_at = now()
       RETURNING id, phone, (xmax = 0) AS inserted`,
      [list.map((p) => p.name), list.map((p) => p.phone), list.map((p) => p.school), list.map((p) => p.className),
        list.map((p) => p.parentPhone), list.map((p) => p.location), list.map((p) => p.parentName)],
    );
    // RETURNING order isn't guaranteed, so match each person's source by phone.
    // A re-import fills in or corrects the source of people already registered for this event.
    const { rows: registrations } = await client.query(
      `INSERT INTO event_participants (event_id, participant_id, registration_type, source, import_batch_id)
       SELECT $1, u.participant_id, 'existing', u.source, $4 FROM unnest($2::int[], $3::text[]) AS u (participant_id, source)
       ON CONFLICT (event_id, participant_id) DO UPDATE SET source = COALESCE(EXCLUDED.source, event_participants.source),
         -- On an admin's own list now, so the automatic list no longer manages (or removes) them.
         from_registrations = false
       RETURNING (xmax = 0) AS inserted`,
      [eventId, people.map((p) => p.id), people.map((p) => accepted.get(p.phone)!.source), batch.id],
    );
    const imported = registrations.filter((r) => r.inserted).length;
    const classroomsCreated = college ? await placeInClassrooms(client, eventId, people, accepted, adminOf(req).email) : 0;
    await client.query('UPDATE import_batches SET added_count = $2 WHERE id = $1', [batch.id, imported]);
    const newPeople = people.filter((p) => p.inserted).length;
    return {
      imported,
      alreadyRegistered: list.length - imported,
      newPeople,
      returningPeople: people.length - newPeople,
      classroomsCreated,
    };
  });

  res.json({ totalRows: rows.length, valid: list.length, ...summary, rejected });
});

/** "Room 101", " room  101 " and "ROOM 101" are the same classroom. */
const roomKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * College events: puts each imported student in the classroom the list gives, creating the rooms that don't
 * exist yet (at the end of the priority order). A student already in a team keeps their room; anyone else
 * moves if the new list says so. Each room's capacity grows to fit its students. Returns the rooms created.
 */
async function placeInClassrooms(
  client: PoolClient,
  eventId: number,
  people: { id: number; phone: string }[],
  accepted: Map<string, { classroom: string | null }>,
  actor: string,
) {
  const { rows: existing } = await client.query<{ id: number; name: string }>('SELECT id, name FROM rooms WHERE event_id = $1', [eventId]);
  const roomIds = new Map(existing.map((r) => [roomKey(r.name), r.id]));
  const { rows: [{ max }] } = await client.query('SELECT COALESCE(MAX(priority), 0)::int AS max FROM rooms WHERE event_id = $1', [eventId]);
  let priority: number = max;
  let created = 0;
  for (const p of people) {
    const name = accepted.get(p.phone)?.classroom?.trim().replace(/\s+/g, ' ');
    if (!name || roomIds.has(roomKey(name))) continue;
    const { rows: [room] } = await client.query(
      'INSERT INTO rooms (event_id, name, capacity, priority) VALUES ($1, $2, 1, $3) RETURNING id', [eventId, name, ++priority]);
    roomIds.set(roomKey(name), room.id);
    created++;
  }
  const placed = people.map((p) => ({ participantId: p.id, roomId: roomIds.get(roomKey(accepted.get(p.phone)?.classroom ?? '')) }))
    .filter((p): p is { participantId: number; roomId: number } => p.roomId !== undefined);
  await client.query(
    `UPDATE event_participants ep SET room_id = u.room_id
     FROM unnest($2::int[], $3::int[]) AS u (participant_id, room_id)
     WHERE ep.event_id = $1 AND ep.participant_id = u.participant_id AND ep.team_id IS NULL`,
    [eventId, placed.map((p) => p.participantId), placed.map((p) => p.roomId)],
  );
  await client.query(
    `UPDATE rooms r SET capacity = GREATEST(r.capacity, sub.n), updated_at = now()
     FROM (SELECT room_id, COUNT(*)::int AS n FROM event_participants WHERE event_id = $1 AND room_id IS NOT NULL GROUP BY room_id) sub
     WHERE r.id = sub.room_id AND r.capacity < sub.n`,
    [eventId],
  );
  if (created) await logAllocation(client, eventId, 'classrooms.imported', { created }, actor);
  return created;
}

importRouter.post('/copy-from/:sourceId', async (req, res) => {
  const eventId = Number((req.params as Record<string, string>).id);
  const sourceId = Number(req.params.sourceId);
  const event = await loadEvent(eventId);
  if (event.status === 'completed') throw new AppError(409, 'EVENT_LOCKED', 'Cannot import into a completed event.');
  if (sourceId === eventId) throw badRequest('Choose a different event to copy from.');
  const source = await loadEvent(sourceId);
  // The source must also belong to one of this admin's locations.
  if (!canAccessLocation(adminOf(req), source.locationId)) throw new AppError(404, 'NOT_FOUND', 'Event not found');
  const imported = await withTransaction(async (client) => {
    const { rows: [batch] } = await client.query(
      `INSERT INTO import_batches (event_id, kind, label, created_by) VALUES ($1, 'copy', $2, $3) RETURNING id`,
      [eventId, `Copied from ${source.name} (${source.date})`, adminOf(req).email],
    );
    const { rowCount } = await client.query(
      `INSERT INTO event_participants (event_id, participant_id, registration_type, source, import_batch_id, from_registrations, booked_slot)
       SELECT $1, participant_id, 'existing', source, $3, from_registrations, booked_slot FROM event_participants WHERE event_id = $2
       ON CONFLICT (event_id, participant_id) DO NOTHING`,
      [eventId, sourceId, batch.id],
    );
    await client.query('UPDATE import_batches SET added_count = $2, row_count = $2 WHERE id = $1', [batch.id, rowCount ?? 0]);
    return rowCount ?? 0;
  });
  res.json({ imported });
});

/**
 * Past imports of this event, newest first, with how many of their people are still registered and how
 * many of those have arrived. Registrations imported before imports were recorded appear as one
 * "earlier imports" entry (id null).
 */
importRouter.get('/imports', async (req, res) => {
  const eventId = Number((req.params as Record<string, string>).id);
  const { rows: batches } = await pool.query(
    `SELECT b.id, b.kind, b.label, b.row_count AS "rowCount", b.added_count AS "addedCount", b.created_by AS "createdBy",
       b.created_at AS "createdAt", b.removed_at AS "removedAt", b.removed_by AS "removedBy",
       COUNT(ep.id)::int AS remaining,
       COUNT(ep.id) FILTER (WHERE ep.seat_id IS NOT NULL OR ep.status <> 'registered')::int AS arrived
     FROM import_batches b LEFT JOIN event_participants ep ON ep.import_batch_id = b.id
     WHERE b.event_id = $1 GROUP BY b.id ORDER BY b.created_at DESC`,
    [eventId],
  );
  const { rows: [earlier] } = await pool.query(
    `SELECT COUNT(*)::int AS remaining,
       COUNT(*) FILTER (WHERE seat_id IS NOT NULL OR status <> 'registered')::int AS arrived
     FROM event_participants WHERE event_id = $1 AND registration_type = 'existing' AND import_batch_id IS NULL AND NOT from_registrations`,
    [eventId],
  );
  res.json({ batches, earlier });
});

/**
 * Removes everyone an import added who hasn't arrived yet ("earlier" for registrations imported before
 * imports were recorded). People from the import who already arrived are kept and counted in `kept`;
 * remove them one by one on the Participants page if they shouldn't be there either.
 */
importRouter.post('/imports/:batchId/remove', async (req, res) => {
  const eventId = Number((req.params as Record<string, string>).id);
  const raw = String(req.params.batchId);
  const actor = adminOf(req).email;
  if (raw === 'earlier') {
    return res.json(await removeRegistrations(eventId,
      `ep.event_id = $1 AND ep.registration_type = 'existing' AND ep.import_batch_id IS NULL AND NOT ep.from_registrations`, [eventId],
      { includeArrived: false, actor, reason: 'earlier imports' }));
  }
  const batchId = Number(raw);
  const { rows: [batch] } = await pool.query('SELECT id, label FROM import_batches WHERE id = $1 AND event_id = $2', [batchId, eventId]);
  if (!batch) throw notFound('Import');
  const result = await removeRegistrations(eventId, 'ep.event_id = $1 AND ep.import_batch_id = $2', [eventId, batchId],
    { includeArrived: false, actor, reason: 'import', details: { importId: batchId, importLabel: batch.label } });
  await pool.query('UPDATE import_batches SET removed_at = now(), removed_by = $2 WHERE id = $1', [batchId, actor]);
  res.json(result);
});
