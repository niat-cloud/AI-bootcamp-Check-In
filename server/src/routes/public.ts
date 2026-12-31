import { Router, type Request } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { answersInput } from '../lib/answers.js';
import { signClaim, verifyClaim } from '../lib/auth.js';
import { AppError } from '../lib/errors.js';
import { maskPhone } from '../lib/phone.js';
import { clientIp, rateLimiter } from '../lib/rateLimit.js';
import { invitedOnly } from '../services/registrations.js';
import { detailsInput, eventNotActiveError, noCheckinError, registerAndSeat, requirePhone } from '../services/checkin.js';
import {
  checkTeamName, collegeClassmates, collegeLead, collegeSubmissionInput, submitTeamNameProject, teamNameInput, teamNameSubmissionInput, memberInput, publicRooms, publicTeam, submissionInput,
  submitCollegeProject, submitProject, verifyMember,
} from '../services/projects.js';
import { getAssignment } from '../services/seating.js';

/**
 * Public endpoints: the event page students open from the QR code, and the list of live events.
 * Students identify themselves by their own phone number; there is no name search here.
 */
export const publicRouter = Router();

// Phone lookups reveal a name, so they are rate limited per network address. The limits are generous
// because a whole venue on one Wi-Fi (or one mobile carrier's NAT) can share an address during the rush.
const lookupLimit = rateLimiter('lookups', 120, 60 * 1000);
const checkinLimit = rateLimiter('check-ins', 90, 60 * 1000);
const submitLimit = rateLimiter('project submissions', 60, 60 * 1000);
const nameLimit = rateLimiter('name searches', 60, 60 * 1000);

/** The registered phone number behind a name-search pass (it is never sent to the browser). */
async function phoneFromClaim(ref: string, eventId: number): Promise<string> {
  const epId = verifyClaim(ref, eventId);
  const { rows: [row] } = epId
    ? await pool.query(
      `SELECT p.phone FROM event_participants ep JOIN participants p ON p.id = ep.participant_id WHERE ep.id = $1 AND ep.event_id = $2`,
      [epId, eventId])
    : { rows: [] };
  if (!row) throw new AppError(400, 'INVALID_CLAIM', 'Please search for your name again.');
  return row.phone;
}

/** Escapes LIKE wildcards so typed text matches literally. */
const likeEscape = (s: string) => s.replace(/[%_\\]/g, '\\$&');

/** Active events, for the home page. */
publicRouter.get('/live', async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT e.name, e.event_date AS "date", e.event_time AS "time",
       l.name AS "locationName", l.city, l.state, '/' || l.slug || '/' || e.slug AS "publicPath"
     FROM events e JOIN locations l ON l.id = e.location_id
     WHERE e.status = 'active' AND e.slug IS NOT NULL
     ORDER BY l.name, e.event_date, e.id`,
  );
  res.json(rows);
});

/** Locations an admin can ask to manage when requesting access. */
publicRouter.get('/locations', async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT id, name, city, state FROM locations WHERE is_active ORDER BY name`,
  );
  res.json(rows);
});

async function findEvent(req: Request) {
  const { location, slug } = req.params as Record<string, string>;
  const { rows: [event] } = await pool.query(
    `SELECT e.id, e.name, e.event_date AS "date", e.event_time AS "time", e.status,
       e.team_name_prefix AS "teamNamePrefix", e.checkin_enabled AS "checkinEnabled",
       e.submission_mode AS "submissionMode", l.name AS "locationName", l.city, l.state
     FROM events e JOIN locations l ON l.id = e.location_id
     WHERE l.slug = $1 AND e.slug = $2`,
    [String(location).toLowerCase(), String(slug).toLowerCase()],
  );
  if (!event) throw new AppError(404, 'EVENT_NOT_FOUND', "We couldn't find this event. Check the link or scan the QR code again.");
  return event;
}

async function findActiveEvent(req: Request) {
  const event = await findEvent(req);
  if (event.status !== 'active') throw eventNotActiveError(event.status, event.date);
  return event;
}

publicRouter.get('/events/:location/:slug', async (req, res) => {
  const { id: _id, teamNamePrefix: _prefix, ...event } = await findEvent(req);
  res.json(event);
});

/**
 * Step 1: the student types their phone number. Tells the page which step comes next:
 * seated (show the seat), waiting, registered (confirm details), returning (attended an earlier event) or new.
 */
publicRouter.post('/events/:location/:slug/lookup', async (req, res) => {
  const { phone: raw, ref } = z.object({ phone: z.string().trim().max(20).optional(), ref: z.string().max(300).optional() }).parse(req.body);
  lookupLimit(clientIp(req));
  const event = await findActiveEvent(req);
  if (!event.checkinEnabled) throw noCheckinError();
  const phone = ref ? await phoneFromClaim(ref, event.id) : requirePhone(raw ?? '');

  const { rows: [row] } = await pool.query(
    `SELECT p.name, p.school_college, p.class, p.location, p.parent_phone IS NOT NULL AS has_parent_phone, p.parent_phone, p.parent_name,
       ep.id AS ep_id, ep.seat_id, ep.status, ep.registration_type,
       ep.grade, ep.stream, ep.study_detail, ep.lunch,
       EXISTS (SELECT 1 FROM event_participants a WHERE a.participant_id = p.id AND a.status = 'checked_in' AND a.event_id <> $2) AS attended
     FROM participants p LEFT JOIN event_participants ep ON ep.participant_id = p.id AND ep.event_id = $2
     WHERE p.phone = $1`,
    [phone, event.id],
  );
  if (!row) return res.json({ state: 'new', phone: maskPhone(phone) });

  if (row.seat_id) return res.json({ state: 'seated', assignment: await getAssignment(pool, row.ep_id, true) });

  const participant = {
    name: row.name,
    schoolCollege: row.school_college,
    className: row.class,
    location: row.location,
    hasParentPhone: row.has_parent_phone,
    // Last 4 digits only: enough for the student to recognise it, not enough to read it off.
    parentPhone: row.parent_phone ? maskPhone(row.parent_phone) : null,
    parentName: row.parent_name ?? null,
    phone: maskPhone(phone),
    // Answers already given for this event (a check-in that was interrupted), so they come pre-selected.
    answers: row.grade ? { grade: row.grade, stream: row.stream, studyDetail: row.study_detail, lunch: row.lunch } : null,
  };
  if (row.status === 'waiting') return res.json({ state: 'waiting', participant });
  // Known but not on this list: "welcome back" only if they really came before, not if they once signed up.
  res.json({ state: !row.ep_id && row.attended ? 'returning' : 'registered', participant });
});

/**
 * "I don't remember the number": a student registered by a parent or sibling finds themselves by name and
 * recognises their entry by college. Each not-yet-checked-in match carries a pass the page uses in place of
 * the phone number; the number itself is never sent.
 */
publicRouter.post('/events/:location/:slug/find-by-name', async (req, res) => {
  const { name } = z.object({ name: z.string().trim().max(60) }).parse(req.body);
  nameLimit(clientIp(req));
  const event = await findActiveEvent(req);
  const words = name.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 4);
  if (name.replace(/\s/g, '').length < 3) return res.json([]);
  const { rows } = await pool.query(
    `SELECT ep.id, p.name, p.school_college, (ep.seat_id IS NOT NULL OR ep.status = 'waiting') AS checked_in
     FROM event_participants ep JOIN participants p ON p.id = ep.participant_id
     WHERE ep.event_id = $1 AND ${words.map((_, i) => `lower(p.name) LIKE $${i + 2}`).join(' AND ')}
       -- The list also holds the city's registrations for other dates: those show only for their full name.
       AND (NOT ${invitedOnly('$' + (words.length + 3) + '::date')} OR lower(p.name) = $${words.length + 4})
     ORDER BY (lower(p.name) LIKE $${words.length + 2}) DESC, p.name
     LIMIT 8`,
    [event.id, ...words.map((w) => `%${likeEscape(w)}%`), `${likeEscape(words[0])}%`, event.date, words.join(' ')],
  );
  // Someone already checked in can't be picked again, so a name can never be used to take a seat twice.
  res.json(rows.map((r) => ({
    name: r.name, schoolCollege: r.school_college, checkedIn: r.checked_in,
    ref: r.checked_in ? null : signClaim(r.id, event.id),
  })));
});

/** Step 2: the student confirms (or fills in) their details and gets a seat. Safe to repeat. */
publicRouter.post('/events/:location/:slug/checkin', async (req, res) => {
  checkinLimit(clientIp(req));
  const event = await findActiveEvent(req);
  // A student who found themselves by name checks in with their pass in place of the number.
  const ref = typeof req.body?.ref === 'string' ? req.body.ref : null;
  const v = detailsInput.parse(ref ? { ...req.body, phone: await phoneFromClaim(ref, event.id) } : req.body);
  // Class, stream and lunch are asked of every student on this page.
  const answers = answersInput.parse(req.body?.answers);
  res.json(await registerAndSeat(event.id, v, { answers }));
});

// ---- Project submission: the page instructors show on the classroom screen at build time ----

/** Rooms and their teams, with which teams have already submitted. */
publicRouter.get('/events/:location/:slug/projects', async (req, res) => {
  const event = await findActiveEvent(req);
  const college = !event.checkinEnabled;
  const teamName = college && event.submissionMode === 'team_name';
  res.json({ college, teamNameMode: teamName, rooms: await publicRooms(event.id, event.teamNamePrefix, college, teamName) });
});

/** One team: its members (so students can check it's theirs) and its submission so far. */
publicRouter.get('/events/:location/:slug/projects/teams/:teamId', async (req, res) => {
  const event = await findActiveEvent(req);
  res.json(await publicTeam(event.id, Number(req.params.teamId)));
});

/** "It's me": the student confirms their name with the phone number they checked in with. */
publicRouter.post('/events/:location/:slug/projects/teams/:teamId/verify', async (req, res) => {
  const v = memberInput.parse(req.body);
  lookupLimit(clientIp(req));
  const event = await findActiveEvent(req);
  res.json(await verifyMember(event.id, Number(req.params.teamId), v));
});

/** Submit the team's one project. The member's phone and the link are checked before it is saved. */
publicRouter.post('/events/:location/:slug/projects/teams/:teamId', async (req, res) => {
  const v = submissionInput.parse(req.body);
  submitLimit(clientIp(req));
  const event = await findActiveEvent(req);
  const teamId = Number(req.params.teamId);
  const result = await submitProject(event.id, teamId, v);
  res.json({ ...result, ...(await publicTeam(event.id, teamId)) });
});

// ---- College events (no check-in): the team lead forms the team from their classmates when submitting ----

async function findCollegeEvent(req: Request, mode: 'roster' | 'team_name' = 'roster') {
  const event = await findActiveEvent(req);
  if (event.checkinEnabled || event.submissionMode !== mode) throw new AppError(404, 'NOT_FOUND', 'Not found');
  return event;
}

const leadInput = z.object({ phone: z.string().trim().min(1, 'Enter your mobile number').max(20) });

/** The lead enters their own number: on the list and in this classroom? Already in a team? */
publicRouter.post('/events/:location/:slug/projects/rooms/:roomId/lead', async (req, res) => {
  const { phone } = leadInput.parse(req.body);
  lookupLimit(clientIp(req));
  const event = await findCollegeEvent(req);
  res.json(await collegeLead(event.id, Number(req.params.roomId), phone));
});

/** The lead's classmates to add as teammates (q: a full mobile number finds just that classmate). */
publicRouter.post('/events/:location/:slug/projects/rooms/:roomId/classmates', async (req, res) => {
  const { phone, q } = leadInput.extend({ q: z.string().trim().max(20).optional() }).parse(req.body);
  lookupLimit(clientIp(req));
  const event = await findCollegeEvent(req);
  res.json(await collegeClassmates(event.id, Number(req.params.roomId), phone, q));
});

/** Creates the team (lead + teammates) and saves its one project. */
publicRouter.post('/events/:location/:slug/projects/rooms/:roomId/submit', async (req, res) => {
  const v = collegeSubmissionInput.parse(req.body);
  submitLimit(clientIp(req));
  const event = await findCollegeEvent(req);
  const result = await submitCollegeProject(event.id, Number(req.params.roomId), v);
  res.json({ ...result, ...(await publicTeam(event.id, result.teamId)) });
});

// ---- College events by team name (no list, no phone numbers): each hall's QR opens the form ----

/** Is this team name free in the event? Also returns the hall's status and the project themes. */
publicRouter.post('/events/:location/:slug/projects/rooms/:roomId/team-name', async (req, res) => {
  const { teamName } = teamNameInput.parse(req.body);
  lookupLimit(clientIp(req));
  const event = await findCollegeEvent(req, 'team_name');
  res.json(await checkTeamName(event.id, Number(req.params.roomId), teamName));
});

/** Creates the team under its name in this hall and saves its one project. */
publicRouter.post('/events/:location/:slug/projects/rooms/:roomId/team-submit', async (req, res) => {
  const v = teamNameSubmissionInput.parse(req.body);
  submitLimit(clientIp(req));
  const event = await findCollegeEvent(req, 'team_name');
  res.json(await submitTeamNameProject(event.id, Number(req.params.roomId), v));
});
