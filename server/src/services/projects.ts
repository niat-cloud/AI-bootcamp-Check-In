import { z } from 'zod';
import { pool, withTransaction, type Db } from '../db/pool.js';
import { AppError, badRequest, notFound } from '../lib/errors.js';
import { AiBilledError, AiRateLimitError, aiConfigured, evaluateProject, type EvalUsage } from '../lib/evaluator.js';
import { seatLabelsFor } from '../lib/allocation.js';
import { maskPhone, normalizePhone } from '../lib/phone.js';
import { assertReachable, capturePage, normalizeProjectUrl } from '../lib/projectPage.js';
import { CRITERIA, MAX_TOTAL, PROJECT_THEMES, RUBRIC_VERSION } from '../lib/rubric.js';
import { logAllocation } from './rooms.js';

/**
 * Project submissions: one per team, per event. Students submit from the event's project page,
 * the AI scores each submission, and admins pick each room's winners from the ranking.
 */

export type ProjectsStatus = 'not_open' | 'open' | 'closed';

/** "Sai Kumar Reddy" → "Sai Kumar R." — enough for teammates to recognise themselves on a public page. */
export const shortName = (name: string) => {
  const parts = name.trim().split(/\s+/);
  return parts.length > 1 ? `${parts.slice(0, -1).join(' ')} ${parts.at(-1)![0]!.toUpperCase()}.` : parts[0] ?? '';
};

/** Who is submitting: a member of the team, proven by the phone number they checked in with. */
export const memberInput = z.object({
  memberId: z.coerce.number().int().positive('Choose your name from the team list'),
  phone: z.string().trim().min(1, 'Enter your mobile number').max(20),
});

export const submissionInput = memberInput.extend({
  teamName: z.string().trim().min(2, 'Enter your team’s name').max(60),
  projectName: z.string().trim().min(2, 'Enter your project’s name').max(80),
  theme: z.enum(PROJECT_THEMES, { errorMap: () => ({ message: 'Choose your project’s theme' }) }),
  problemStatement: z.string().trim().min(15, 'Describe the problem in a sentence or two').max(600),
  projectUrl: z.string().trim().min(1, 'Paste your project link').max(500),
});
export type SubmissionInput = z.infer<typeof submissionInput>;

/** Teams that have at least one seated student: the teams expected to submit. */
const ACTIVE_TEAMS = `
  SELECT t.id, t.room_id, t.team_number FROM teams t
  WHERE t.event_id = $1 AND EXISTS (SELECT 1 FROM seats s WHERE s.team_id = t.id AND s.status = 'assigned')`;

// ---- Student side ----

export async function publicRooms(eventId: number, prefix: string, college = false, teamName = false) {
  const { rows } = await pool.query(
    `SELECT r.id AS room_id, r.name AS room, r.projects_status, r.projects_deadline,
       t.id AS team_id, t.team_number, ps.id IS NOT NULL AS submitted,
       (SELECT COUNT(*)::int FROM seats s WHERE s.team_id = t.id AND s.status = 'assigned') AS members
     FROM rooms r
     LEFT JOIN (${ACTIVE_TEAMS}) t ON t.room_id = r.id
     LEFT JOIN project_submissions ps ON ps.team_id = t.id
     WHERE r.event_id = $1 AND r.is_active
     ORDER BY r.priority, t.team_number`,
    [eventId],
  );
  const rooms = new Map<number, any>();
  for (const r of rows) {
    if (!rooms.has(r.room_id)) {
      rooms.set(r.room_id, { id: r.room_id, name: r.room, status: r.projects_status, deadline: r.projects_deadline, teams: [] });
    }
    if (r.team_id) {
      rooms.get(r.room_id).teams.push({
        id: r.team_id, teamNumber: r.team_number, name: `${prefix} ${r.team_number}`, members: r.members, submitted: r.submitted,
      });
    }
  }
  if (college) {
    // A college event's teams only exist once they've submitted: the classrooms with students on the list
    // are the ones that submit, and each shows how many of its students are in a team so far.
    const { rows: counts } = await pool.query(
      `SELECT r.id, COALESCE(r.team_size, e.team_size) AS team_size,
         COUNT(ep.id)::int AS students, COUNT(ep.team_id)::int AS in_teams,
         (SELECT COUNT(*)::int FROM project_submissions ps WHERE ps.room_id = r.id) AS submitted
       FROM rooms r JOIN events e ON e.id = r.event_id
       LEFT JOIN event_participants ep ON ep.room_id = r.id AND ep.event_id = r.event_id
       WHERE r.event_id = $1 AND r.is_active GROUP BY r.id, e.team_size`,
      [eventId],
    );
    if (teamName) {
      // Halls: no list. Every active hall takes submissions; show how many teams are in so far.
      return [...rooms.values()].map((room) => {
        const c = byRoomOf(counts).get(room.id);
        return { ...room, teamSize: c?.team_size ?? 0, students: 0, inTeams: 0, submitted: c?.submitted ?? 0 };
      });
    }
    const byRoom = new Map(counts.map((c) => [c.id, c]));
    return [...rooms.values()]
      .map((room) => {
        const c = byRoom.get(room.id);
        return { ...room, teamSize: c?.team_size ?? 0, students: c?.students ?? 0, inTeams: c?.in_teams ?? 0 };
      })
      .filter((room) => room.students > 0);
  }
  // Rooms without seated teams have nothing to submit.
  return [...rooms.values()].filter((room) => room.teams.length);
}

const byRoomOf = <T extends { id: number }>(rows: T[]) => new Map(rows.map((r) => [r.id, r]));

async function loadTeam(eventId: number, teamId: number) {
  const { rows: [team] } = await pool.query(
    `SELECT t.id, t.team_number, t.room_id, r.name AS room, r.projects_status, r.projects_deadline, e.team_name_prefix
     FROM teams t JOIN rooms r ON r.id = t.room_id JOIN events e ON e.id = t.event_id
     WHERE t.id = $1 AND t.event_id = $2`,
    [teamId, eventId],
  );
  if (!team) throw notFound('Team');
  const { rows: members } = await pool.query(
    `SELECT ep.id, p.name, p.phone, s.label FROM seats s
     JOIN event_participants ep ON ep.id = s.event_participant_id
     JOIN participants p ON p.id = ep.participant_id
     WHERE s.team_id = $1 ORDER BY s.position`,
    [teamId],
  );
  return { team, members };
}

export async function publicTeam(eventId: number, teamId: number) {
  const { team, members } = await loadTeam(eventId, teamId);
  const { rows: [sub] } = await pool.query(
    `SELECT ps.team_name, ps.project_name, ps.theme, ps.problem_statement, ps.project_url, ps.submitted_at, ps.updated_at, ps.is_late,
       ps.submitted_by, p.name AS submitted_by_name
     FROM project_submissions ps
     LEFT JOIN event_participants ep ON ep.id = ps.submitted_by
     LEFT JOIN participants p ON p.id = ep.participant_id
     WHERE ps.team_id = $1`,
    [teamId],
  );
  return {
    team: { id: team.id, teamNumber: team.team_number, name: `${team.team_name_prefix} ${team.team_number}`, room: team.room },
    roomStatus: team.projects_status as ProjectsStatus,
    deadline: team.projects_deadline,
    members: members.map((m) => ({ id: m.id, name: shortName(m.name), seat: m.label })),
    submission: sub ? {
      teamName: sub.team_name,
      projectName: sub.project_name,
      theme: sub.theme,
      problemStatement: sub.problem_statement,
      projectUrl: sub.project_url,
      submittedAt: sub.submitted_at,
      updatedAt: sub.updated_at,
      isLate: sub.is_late,
      submittedBy: sub.submitted_by_name ? shortName(sub.submitted_by_name) : null,
    } : null,
    themes: PROJECT_THEMES,
  };
}

const closedError = (status: ProjectsStatus) => new AppError(409, 'SUBMISSIONS_CLOSED',
  status === 'not_open'
    ? 'Project submissions haven’t opened for your room yet. Your instructor will tell you when to submit.'
    : 'Project submissions for your room are closed. Talk to your instructor.');

/**
 * The student who tapped a name must be that person: their number has to match the one they checked in
 * with. This stops someone from another team (or a teammate's friend) submitting a project for a team.
 */
export async function verifyMember(eventId: number, teamId: number, v: z.infer<typeof memberInput>) {
  const { members } = await loadTeam(eventId, teamId);
  const member = members.find((m) => m.id === v.memberId);
  if (!member) throw badRequest('Choose your name from your team’s list.');
  const phone = normalizePhone(v.phone);
  if (!phone) throw new AppError(400, 'INVALID_PHONE', 'Enter a valid 10-digit mobile number.');
  if (phone !== member.phone) {
    throw new AppError(403, 'PHONE_MISMATCH',
      `This isn’t the number ${shortName(member.name)} checked in with. Use your own name and the mobile number you gave at check-in.`);
  }
  return { ok: true, name: shortName(member.name) };
}

const alreadySubmittedError = () => new AppError(409, 'ALREADY_SUBMITTED',
  'Your team has already submitted its project. Each team gets one submission. If something is wrong, talk to your instructor.');

/**
 * Save the team's one and only submission. A team can't change it afterwards; if it was a genuine mistake,
 * an admin removes the submission (deleteSubmission) and the team submits again.
 */
export async function submitProject(eventId: number, teamId: number, v: SubmissionInput) {
  const { team, members } = await loadTeam(eventId, teamId);
  if (team.projects_status !== 'open') throw closedError(team.projects_status);
  const { rowCount: exists } = await pool.query('SELECT 1 FROM project_submissions WHERE team_id = $1', [teamId]);
  if (exists) throw alreadySubmittedError();
  await verifyMember(eventId, teamId, v);

  const url = normalizeProjectUrl(v.projectUrl);
  await assertReachable(url);

  return withTransaction(async (client) => {
    // Lock the room so a "close submissions" can't slip in between the check and the save.
    const { rows: [room] } = await client.query(
      'SELECT projects_status, projects_deadline FROM rooms WHERE id = $1 FOR UPDATE', [team.room_id]);
    if (room.projects_status !== 'open') throw closedError(room.projects_status);
    const late = room.projects_deadline !== null && new Date(room.projects_deadline).getTime() < Date.now();
    // Two teammates pressing submit at the same moment: the first one wins, the second gets "already submitted".
    const { rows: [saved] } = await client.query(
      `INSERT INTO project_submissions (event_id, room_id, team_id, project_name, theme, problem_statement, project_url, submitted_by, is_late, team_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (team_id) DO NOTHING
       RETURNING is_late`,
      [eventId, team.room_id, teamId, v.projectName, v.theme, v.problemStatement, url, v.memberId, late, v.teamName],
    );
    if (!saved) throw alreadySubmittedError();
    return { late: saved.is_late as boolean };
  });
}

// ---- College events: no check-in, the team lead forms the team when submitting ----

const notOnListError = () => new AppError(404, 'NOT_ON_LIST',
  'This number isn’t on your college’s list for this event. Use the number you gave your college, or ask your instructor.');

/** A student on the college's list, found by their own phone number. */
async function rosterStudent(db: Db, eventId: number, rawPhone: string, lock = false) {
  const phone = normalizePhone(rawPhone);
  if (!phone) throw new AppError(400, 'INVALID_PHONE', 'Enter a valid 10-digit mobile number.');
  const { rows: [student] } = await db.query(
    `SELECT ep.id, ep.room_id, ep.team_id, p.name, r.name AS room
     FROM event_participants ep JOIN participants p ON p.id = ep.participant_id
     LEFT JOIN rooms r ON r.id = ep.room_id
     WHERE ep.event_id = $1 AND p.phone = $2${lock ? ' FOR UPDATE OF ep' : ''}`,
    [eventId, phone],
  );
  if (!student) throw notOnListError();
  return student as { id: number; room_id: number | null; team_id: number | null; name: string; room: string | null };
}

const wrongRoomError = (room: string | null) => new AppError(409, 'WRONG_ROOM', room
  ? `Your college’s list has you in ${room}. Go back and choose ${room}.`
  : 'Your college’s list doesn’t give you a classroom. Ask your instructor.');

async function collegeRoom(db: Db, eventId: number, roomId: number, lock = false) {
  const { rows: [room] } = await db.query(
    `SELECT r.id, r.name, r.projects_status, r.projects_deadline, COALESCE(r.team_size, e.team_size) AS team_size, e.seat_labels
     FROM rooms r JOIN events e ON e.id = r.event_id
     WHERE r.id = $1 AND r.event_id = $2 AND r.is_active${lock ? ' FOR UPDATE OF r' : ''}`,
    [roomId, eventId],
  );
  if (!room) throw notFound('Classroom');
  return room as { id: number; name: string; projects_status: ProjectsStatus; projects_deadline: string | null; team_size: number; seat_labels: string[] };
}

/**
 * Step 1 for the team lead: their own number. If they are already in a team, the page shows that team's
 * submission; otherwise they go on to add their teammates.
 */
export async function collegeLead(eventId: number, roomId: number, phone: string) {
  const room = await collegeRoom(pool, eventId, roomId);
  const student = await rosterStudent(pool, eventId, phone);
  if (student.team_id) return { teamId: student.team_id, lead: null };
  if (student.room_id !== roomId) throw wrongRoomError(student.room);
  return {
    teamId: null,
    lead: { id: student.id, name: student.name },
    teamSize: room.team_size,
    roomStatus: room.projects_status,
    deadline: room.projects_deadline,
    themes: PROJECT_THEMES,
  };
}

/**
 * The lead's classmates, to add as teammates: everyone on the list in the same classroom, with the last four
 * digits of their number so two students with the same name can be told apart. Only a student of that
 * classroom (proven by their own number) can see the list. With q set to a full mobile number, returns just
 * that classmate.
 */
export async function collegeClassmates(eventId: number, roomId: number, phone: string, q?: string) {
  const lead = await collegeLead(eventId, roomId, phone);
  if (!lead.lead) throw alreadySubmittedError();
  const exact = q ? normalizePhone(q) : null;
  const { rows } = await pool.query(
    `SELECT ep.id, p.name, p.phone, ep.team_id IS NOT NULL AS in_team
     FROM event_participants ep JOIN participants p ON p.id = ep.participant_id
     WHERE ep.event_id = $1 AND ep.room_id = $2 AND ep.id <> $3${exact ? ' AND p.phone = $4' : ''}
     ORDER BY lower(p.name)`,
    exact ? [eventId, roomId, lead.lead.id, exact] : [eventId, roomId, lead.lead.id],
  );
  return rows.map((r) => ({ id: r.id as number, name: r.name as string, phone: maskPhone(r.phone), inTeam: r.in_team as boolean }));
}

export const collegeSubmissionInput = submissionInput.omit({ memberId: true }).extend({
  memberIds: z.array(z.coerce.number().int().positive()).max(7, 'Too many teammates').default([]),
});
export type CollegeSubmissionInput = z.infer<typeof collegeSubmissionInput>;

/**
 * The team lead submits for the team they form here: the lead plus the classmates they picked become a new
 * team in their classroom (numbered after the room's last team, with a seat each so every admin page shows
 * them), and the project is saved, all in one transaction. The classroom row is locked, so two leads picking
 * the same classmate at the same moment can't both get them: the second is told to pick again.
 */
export async function submitCollegeProject(eventId: number, roomId: number, v: CollegeSubmissionInput) {
  const url = normalizeProjectUrl(v.projectUrl);
  // Cheap checks first, so a wrong number or a closed room is reported before the link is fetched.
  const room = await collegeRoom(pool, eventId, roomId);
  if (room.projects_status !== 'open') throw closedError(room.projects_status);
  await collegeLead(eventId, roomId, v.phone);
  await assertReachable(url);

  return withTransaction(async (client) => {
    const room = await collegeRoom(client, eventId, roomId, true);
    if (room.projects_status !== 'open') throw closedError(room.projects_status);
    const lead = await rosterStudent(client, eventId, v.phone, true);
    if (lead.team_id) throw alreadySubmittedError();
    if (lead.room_id !== roomId) throw wrongRoomError(lead.room);

    const teammateIds = [...new Set(v.memberIds)].filter((id) => id !== lead.id);
    if (teammateIds.length + 1 > room.team_size) {
      throw badRequest(`A team has at most ${room.team_size} students, including you. Remove ${teammateIds.length + 1 - room.team_size}.`);
    }
    const { rows: mates } = teammateIds.length
      ? await client.query(
        `SELECT ep.id, ep.room_id, ep.team_id, p.name FROM event_participants ep JOIN participants p ON p.id = ep.participant_id
         WHERE ep.event_id = $1 AND ep.id = ANY($2::int[]) ORDER BY ep.id FOR UPDATE OF ep`,
        [eventId, teammateIds])
      : { rows: [] };
    if (mates.length !== teammateIds.length) throw badRequest('One of your teammates isn’t on the list any more. Add your teammates again.');
    const elsewhere = mates.find((m) => m.room_id !== roomId);
    if (elsewhere) throw badRequest(`${shortName(elsewhere.name)} is in a different classroom, so they can’t be in your team.`);
    const taken = mates.filter((m) => m.team_id);
    if (taken.length) {
      throw new AppError(409, 'TEAMMATE_TAKEN',
        `${taken.map((m) => shortName(m.name)).join(', ')} ${taken.length > 1 ? 'are' : 'is'} already in another team that has submitted. Remove them and try again.`);
    }

    const late = room.projects_deadline !== null && new Date(room.projects_deadline).getTime() < Date.now();
    const { rows: [{ next }] } = await client.query(
      'SELECT COALESCE(MAX(team_number), 0)::int + 1 AS next FROM teams WHERE room_id = $1', [roomId]);
    const members = [lead.id, ...teammateIds];
    const { rows: [team] } = await client.query(
      'INSERT INTO teams (event_id, room_id, team_number, capacity) VALUES ($1, $2, $3, $4) RETURNING id',
      [eventId, roomId, next, members.length],
    );
    // The lead takes the first seat; teammates follow in the order they were added.
    const labels = seatLabelsFor(room.team_size, room.seat_labels).slice(0, members.length);
    await client.query(
      `INSERT INTO seats (event_id, team_id, label, position, status, event_participant_id)
       SELECT $1, $2, u.label, u.ord, 'assigned', u.ep_id
       FROM unnest($3::text[], $4::int[]) WITH ORDINALITY AS u (label, ep_id, ord)`,
      [eventId, team.id, labels, members],
    );
    await client.query(
      `UPDATE event_participants ep SET seat_id = s.id, seat_label = s.label, team_id = s.team_id,
         status = 'checked_in', check_in_time = COALESCE(ep.check_in_time, now()), assigned_at = now()
       FROM seats s WHERE s.team_id = $1 AND s.event_participant_id = ep.id`,
      [team.id],
    );
    await client.query(
      `INSERT INTO project_submissions (event_id, room_id, team_id, project_name, theme, problem_statement, project_url, submitted_by, is_late, team_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [eventId, roomId, team.id, v.projectName, v.theme, v.problemStatement, url, lead.id, late, v.teamName],
    );
    await logAllocation(client, eventId, 'college_team.submitted', { roomId, teamId: team.id, teamNumber: next, members });
    return { teamId: team.id as number, late };
  });
}

// ---- College events by team name: no list, no phone numbers. Each hall has a QR code; a team enters its name ----

export const teamNameInput = z.object({
  teamName: z.string().trim().min(2, 'Enter your team’s name').max(60),
});
export const teamNameSubmissionInput = submissionInput.omit({ memberId: true, phone: true });
export type TeamNameSubmissionInput = z.infer<typeof teamNameSubmissionInput>;

/** "Team  Alpha " and "team alpha" are the same name: spaces squeezed, case ignored. */
const nameKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
const NAME_KEY_SQL = `lower(regexp_replace(btrim(team_name), '\\s+', ' ', 'g'))`;

async function teamNameTaken(db: Db, eventId: number, teamName: string) {
  const { rows: [hit] } = await db.query<{ room: string }>(
    `SELECT r.name AS room FROM project_submissions ps JOIN rooms r ON r.id = ps.room_id
     WHERE ps.event_id = $1 AND ${NAME_KEY_SQL.replace('team_name', 'ps.team_name')} = $2 LIMIT 1`,
    [eventId, nameKey(teamName)],
  );
  return hit ?? null;
}

const teamNameTakenError = (name: string) => new AppError(409, 'TEAM_NAME_TAKEN',
  `A team called “${name.trim()}” has already submitted. If that’s your team, you’re done. Otherwise pick a different name.`);

/** Step 1: the team's name. Free in this event? Also returns what the form needs for this hall. */
export async function checkTeamName(eventId: number, roomId: number, teamName: string) {
  const room = await collegeRoom(pool, eventId, roomId);
  const taken = await teamNameTaken(pool, eventId, teamName);
  return {
    available: !taken,
    teamName: teamName.trim().replace(/\s+/g, ' '),
    roomStatus: room.projects_status,
    deadline: room.projects_deadline,
    themes: PROJECT_THEMES,
  };
}

/**
 * Saves a project under the team's name, creating the team in that hall (numbered after the hall's last team,
 * with no members). The event row is locked so two teams typing the same name in different halls at the
 * same moment can't both get it: the second is told to pick another.
 */
export async function submitTeamNameProject(eventId: number, roomId: number, v: TeamNameSubmissionInput) {
  const url = normalizeProjectUrl(v.projectUrl);
  const teamName = v.teamName.trim().replace(/\s+/g, ' ');
  const room = await collegeRoom(pool, eventId, roomId);
  if (room.projects_status !== 'open') throw closedError(room.projects_status);
  if (await teamNameTaken(pool, eventId, teamName)) throw teamNameTakenError(teamName);
  await assertReachable(url);

  return withTransaction(async (client) => {
    await client.query('SELECT id FROM events WHERE id = $1 FOR UPDATE', [eventId]);
    const room = await collegeRoom(client, eventId, roomId, true);
    if (room.projects_status !== 'open') throw closedError(room.projects_status);
    if (await teamNameTaken(client, eventId, teamName)) throw teamNameTakenError(teamName);

    const late = room.projects_deadline !== null && new Date(room.projects_deadline).getTime() < Date.now();
    const { rows: [{ next }] } = await client.query(
      'SELECT COALESCE(MAX(team_number), 0)::int + 1 AS next FROM teams WHERE room_id = $1', [roomId]);
    const { rows: [team] } = await client.query(
      'INSERT INTO teams (event_id, room_id, team_number, capacity) VALUES ($1, $2, $3, $4) RETURNING id',
      [eventId, roomId, next, room.team_size],
    );
    await client.query(
      `INSERT INTO project_submissions (event_id, room_id, team_id, project_name, theme, problem_statement, project_url, submitted_by, is_late, team_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, $8, $9)`,
      [eventId, roomId, team.id, v.projectName, v.theme, v.problemStatement, url, late, teamName],
    );
    await logAllocation(client, eventId, 'team_name.submitted', { roomId, teamId: team.id, teamNumber: next, teamName });
    return { teamId: team.id as number, teamName, roomName: room.name, late };
  });
}

// ---- AI evaluation queue ----

const MAX_ATTEMPTS = 3;

/**
 * Spending limit for AI scoring, in US dollars, across every event (PROJECT_EVAL_BUDGET_USD, default 10).
 * Once the recorded cost reaches it, no new project is sent to the AI until an admin raises the limit.
 */
export const aiBudgetUsd = () => {
  const v = Number(process.env.PROJECT_EVAL_BUDGET_USD);
  return Number.isFinite(v) && v > 0 ? v : 10;
};

/** What AI scoring has cost: across every event (for the limit), and for one event. */
export async function aiSpend(eventId?: number) {
  const { rows: [all] } = await pool.query<{ cost: string }>('SELECT COALESCE(SUM(cost_usd), 0) AS cost FROM project_evaluations');
  const event = eventId === undefined ? null : (await pool.query<{ cost: string; n: number; input: string | null; output: string | null }>(
    `SELECT COALESCE(SUM(ev.cost_usd), 0) AS cost, COUNT(ev.cost_usd)::int AS n,
       AVG(ev.input_tokens + COALESCE(ev.cache_read_tokens, 0) + COALESCE(ev.cache_write_tokens, 0)) AS input,
       AVG(ev.output_tokens) AS output
     FROM project_evaluations ev JOIN project_submissions ps ON ps.id = ev.submission_id
     WHERE ps.event_id = $1 AND ev.cost_usd IS NOT NULL`,
    [eventId])).rows[0];
  return {
    totalUsd: Number(all.cost),
    budgetUsd: aiBudgetUsd(),
    eventUsd: event ? Number(event.cost) : 0,
    eventCalls: event?.n ?? 0,
    avgInputTokens: event?.input ? Math.round(Number(event.input)) : null,
    avgOutputTokens: event?.output ? Math.round(Number(event.output)) : null,
  };
}

const budgetReachedError = (spent: number, budget: number) => new AppError(409, 'AI_BUDGET_REACHED',
  `AI scoring has used $${spent.toFixed(2)} of its $${budget.toFixed(2)} limit, so it has stopped. Raise PROJECT_EVAL_BUDGET_USD on the server to score more.`);

const usageColumns = (u: EvalUsage | undefined) =>
  [u?.inputTokens ?? null, u?.outputTokens ?? null, u?.cacheReadTokens ?? null, u?.cacheWriteTokens ?? null, u?.costUsd ?? null];
/** How long a project waits after every AI key reported its usage limit (free tiers reset per minute). */
const RATE_LIMIT_RETRY_SECONDS = 60;

/**
 * Evaluates the oldest waiting submission of the event, if any. Several admin pages may run this at the
 * same time: each claims a different submission (SKIP LOCKED), and a claim older than 3 minutes is
 * treated as abandoned (the request that held it timed out). For a pending project, eval_started_at is the
 * earliest time to try it again (set after a usage-limit reply), or NULL for "now".
 */
export async function evaluateNext(eventId: number): Promise<{ processed: number | null; error?: string; retryAfter?: number }> {
  if (!aiConfigured()) throw new AppError(409, 'AI_NOT_CONFIGURED', 'Set ANTHROPIC_API_KEY (or OPENAI_API_KEY / GEMINI_API_KEY) on the server to turn on AI scoring.');
  const { totalUsd, budgetUsd } = await aiSpend();
  if (totalUsd >= budgetUsd) throw budgetReachedError(totalUsd, budgetUsd);
  const { rows: [job] } = await pool.query(
    `UPDATE project_submissions SET eval_status = 'evaluating', eval_started_at = now(), eval_attempts = eval_attempts + 1
     WHERE id = (
       SELECT id FROM project_submissions
       WHERE event_id = $1 AND ((eval_status = 'pending' AND (eval_started_at IS NULL OR eval_started_at <= now()))
         OR (eval_status = 'evaluating' AND eval_started_at < now() - interval '3 minutes'))
       ORDER BY submitted_at FOR UPDATE SKIP LOCKED LIMIT 1)
     RETURNING id, project_name, theme, problem_statement, project_url, edit_count, eval_attempts`,
    [eventId],
  );
  if (!job) return { processed: null };

  let outcome: { status: 'evaluated' | 'failed' | 'pending'; error?: string; retryAfter?: number };
  try {
    const page = await capturePage(job.project_url);
    const result = await evaluateProject(
      { projectName: job.project_name, theme: job.theme, problemStatement: job.problem_statement, url: job.project_url }, page);
    await pool.query(
      `INSERT INTO project_evaluations (submission_id, project_url, rubric_version, model, criteria, total, max_total, verdict,
         summary, strengths, improvements, page_title, page_chars, screenshot,
         input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`,
      [job.id, job.project_url, RUBRIC_VERSION, result.model, JSON.stringify(result.criteria), result.total, MAX_TOTAL,
        result.verdict, result.summary, result.strengths, result.improvements, page.title, page.text.length, page.screenshot,
        ...usageColumns(result.usage)],
    );
    outcome = { status: 'evaluated' };
  } catch (err) {
    const message = (err as Error).message?.slice(0, 500) || 'Evaluation failed';
    if (err instanceof AiRateLimitError) {
      // Not the project's fault: wait for the limit to reset, without using up one of its attempts.
      await pool.query(
        `UPDATE project_submissions SET eval_status = 'pending', eval_attempts = eval_attempts - 1,
           eval_started_at = now() + make_interval(secs => $3)
         WHERE id = $1 AND edit_count = $2 AND eval_status = 'evaluating'`,
        [job.id, job.edit_count, RATE_LIMIT_RETRY_SECONDS],
      );
      return { processed: job.id, error: message, retryAfter: RATE_LIMIT_RETRY_SECONDS };
    }
    // Keep trying on the next runs, then give up and let an admin re-run it.
    outcome = { status: job.eval_attempts >= MAX_ATTEMPTS ? 'failed' : 'pending', error: message };
    await pool.query(
      `INSERT INTO project_evaluations (submission_id, project_url, rubric_version, max_total, verdict, error,
         input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd)
       VALUES ($1, $2, $3, $4, 'error', $5, $6, $7, $8, $9, $10)`,
      // A failed Claude call may still have been billed: record it, so the spending limit counts it.
      [job.id, job.project_url, RUBRIC_VERSION, MAX_TOTAL, message, ...usageColumns(err instanceof AiBilledError ? err.usage : undefined)],
    );
  }
  // A resubmission while this ran has already put the project back in the queue: leave it there.
  await pool.query(
    `UPDATE project_submissions SET eval_status = $3, eval_started_at = NULL
     WHERE id = $1 AND edit_count = $2 AND eval_status = 'evaluating'`,
    [job.id, job.edit_count, outcome.status],
  );
  return { processed: job.id, error: outcome.error };
}

// ---- Admin overview ----

interface ProjectRow {
  id: number;
  roomId: number;
  teamId: number;
  teamNumber: number;
  /** The name the team gave itself, if any. */
  teamName: string | null;
  projectName: string;
  theme: string;
  problemStatement: string;
  projectUrl: string;
  submittedAt: string;
  updatedAt: string;
  editCount: number;
  isLate: boolean;
  evalStatus: string;
  /** Set while the project waits for the AI usage limit to reset: when it will be tried again. */
  retryAt: string | null;
  disqualified: boolean;
  adminScore: number | null;
  adminNote: string | null;
  award: string | null;
  reviewedBy: string | null;
  members: string[];
  submittedBy: string | null;
  evaluation: {
    verdict: string;
    total: number | null;
    maxTotal: number;
    criteria: { key: string; label: string; score: number; max: number; reason: string }[];
    summary: string | null;
    strengths: string | null;
    improvements: string | null;
    error: string | null;
    hasScreenshot: boolean;
    model: string | null;
    createdAt: string;
  } | null;
  lastError: string | null;
  finalScore: number | null;
  rank: number | null;
  tied: boolean;
  duplicateOf: string | null;
}

/** Final score: the admin's override when set, else the AI's total. Not evaluable counts as 0. */
const finalScore = (p: Pick<ProjectRow, 'adminScore' | 'evaluation'>) =>
  p.adminScore ?? (p.evaluation && p.evaluation.verdict !== 'error' ? p.evaluation.total : null);

/** Highest score first; ties go to the better Working App score, then to the earlier submission. */
function rankRoom(projects: ProjectRow[]) {
  const appScore = (p: ProjectRow) => p.evaluation?.criteria.find((c) => c.key === 'experience')?.score ?? 0;
  const ranked = projects
    .filter((p) => !p.disqualified && p.finalScore !== null)
    .sort((a, b) => b.finalScore! - a.finalScore! || appScore(b) - appScore(a)
      || new Date(a.submittedAt).getTime() - new Date(b.submittedAt).getTime());
  ranked.forEach((p, i) => {
    p.rank = i + 1;
    p.tied = ranked.some((q) => q !== p && q.finalScore === p.finalScore);
  });
  const order = new Map(ranked.map((p, i) => [p.id, i]));
  return projects.sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9)
    || new Date(a.submittedAt).getTime() - new Date(b.submittedAt).getTime());
}

export async function projectsOverview(eventId: number, prefix: string, college = false, teamName = false) {
  const [{ rows: rooms }, { rows: teams }, { rows: subs }, { rows: roster }] = await Promise.all([
    pool.query<{ id: number; name: string; status: ProjectsStatus; deadline: string | null; resultsLockedAt: string | null; activeChamp: string | null }>(
      `SELECT id, name, projects_status AS status, projects_deadline AS deadline, results_locked_at AS "resultsLockedAt",
         active_champ AS "activeChamp" FROM rooms WHERE event_id = $1 AND is_active ORDER BY priority`,
      [eventId],
    ),
    pool.query(
      `SELECT t.id, t.room_id, t.team_number, array_agg(p.name ORDER BY s.position) AS members
       FROM (${ACTIVE_TEAMS}) t
       JOIN seats s ON s.team_id = t.id AND s.status = 'assigned'
       JOIN event_participants ep ON ep.id = s.event_participant_id
       JOIN participants p ON p.id = ep.participant_id
       GROUP BY t.id, t.room_id, t.team_number ORDER BY t.team_number`,
      [eventId],
    ),
    pool.query(
      `SELECT ps.*, sp.name AS submitted_by_name, (SELECT t.team_number FROM teams t WHERE t.id = ps.team_id) AS team_number,
         ev.verdict, ev.total, ev.max_total, ev.criteria, ev.summary, ev.strengths, ev.improvements, ev.error AS ev_error,
         ev.screenshot IS NOT NULL AS has_screenshot, ev.model, ev.created_at AS ev_created_at,
         (SELECT e2.error FROM project_evaluations e2 WHERE e2.submission_id = ps.id AND e2.verdict = 'error'
            AND e2.project_url = ps.project_url ORDER BY e2.created_at DESC LIMIT 1) AS last_error
       FROM project_submissions ps
       LEFT JOIN event_participants sep ON sep.id = ps.submitted_by
       LEFT JOIN participants sp ON sp.id = sep.participant_id
       LEFT JOIN LATERAL (
         SELECT * FROM project_evaluations e WHERE e.submission_id = ps.id AND e.project_url = ps.project_url
           AND e.verdict <> 'error' ORDER BY e.created_at DESC LIMIT 1) ev ON true
       WHERE ps.event_id = $1`,
      [eventId],
    ),
    // College events: everyone on the list, by classroom, to show who isn't in a submitted team yet.
    college && !teamName
      ? pool.query<{ room_id: number; name: string; in_team: boolean; team_size: number }>(
        `SELECT ep.room_id, p.name, ep.team_id IS NOT NULL AS in_team, COALESCE(r.team_size, e.team_size) AS team_size
         FROM event_participants ep JOIN participants p ON p.id = ep.participant_id
         JOIN rooms r ON r.id = ep.room_id JOIN events e ON e.id = ep.event_id
         WHERE ep.event_id = $1 ORDER BY lower(p.name)`,
        [eventId])
      : Promise.resolve({ rows: [] as { room_id: number; name: string; in_team: boolean; team_size: number }[] }),
  ]);

  const teamById = new Map(teams.map((t) => [t.id, t]));
  // The same link submitted by two teams is worth a look (copied, or a teammate in the wrong team).
  const byUrl = new Map<string, any[]>();
  for (const s of subs) {
    const key = s.project_url.toLowerCase().replace(/\/+$/, '');
    byUrl.set(key, [...(byUrl.get(key) ?? []), s]);
  }
  const roomName = new Map(rooms.map((r) => [r.id, r.name]));

  const projects: ProjectRow[] = subs.map((s) => {
    const team = teamById.get(s.team_id);
    const evaluation = s.verdict ? {
      verdict: s.verdict,
      total: s.total,
      maxTotal: s.max_total,
      criteria: s.criteria,
      summary: s.summary,
      strengths: s.strengths,
      improvements: s.improvements,
      error: s.ev_error,
      hasScreenshot: s.has_screenshot,
      model: s.model,
      createdAt: s.ev_created_at,
    } : null;
    const others = (byUrl.get(s.project_url.toLowerCase().replace(/\/+$/, '')) ?? []).filter((o) => o.id !== s.id);
    const row: ProjectRow = {
      id: s.id,
      roomId: s.room_id,
      teamId: s.team_id,
      // A team named at submission (halls by team name) has no seated members, so isn’t in `teams` above.
      teamNumber: team?.team_number ?? s.team_number ?? 0,
      teamName: s.team_name,
      projectName: s.project_name,
      theme: s.theme,
      problemStatement: s.problem_statement,
      projectUrl: s.project_url,
      submittedAt: s.submitted_at,
      updatedAt: s.updated_at,
      editCount: s.edit_count,
      isLate: s.is_late,
      evalStatus: s.eval_status,
      retryAt: s.eval_status === 'pending' && s.eval_started_at && new Date(s.eval_started_at).getTime() > Date.now()
        ? s.eval_started_at : null,
      disqualified: s.disqualified,
      adminScore: s.admin_score,
      adminNote: s.admin_note,
      award: s.award,
      reviewedBy: s.reviewed_by,
      members: team?.members ?? [],
      submittedBy: s.submitted_by_name,
      evaluation,
      lastError: s.last_error,
      finalScore: null,
      rank: null,
      tied: false,
      duplicateOf: others.length
        ? others.map((o) => `${roomName.get(o.room_id) ?? 'Room'} · ${teamName && o.team_name ? o.team_name : `${prefix} ${o.team_number ?? '?'}`}`).join(', ')
        : null,
    };
    row.finalScore = finalScore(row);
    return row;
  });

  const submittedTeams = new Set(subs.map((s) => s.team_id));
  const now = Date.now();
  return {
    aiConfigured: aiConfigured(),
    aiSpend: await aiSpend(eventId),
    rubric: { version: RUBRIC_VERSION, maxTotal: MAX_TOTAL, criteria: CRITERIA.map(({ key, label, max }) => ({ key, label, max })) },
    teamNamePrefix: prefix,
    queue: {
      pending: subs.filter((s) => s.eval_status === 'pending').length,
      evaluating: subs.filter((s) => s.eval_status === 'evaluating').length,
      failed: subs.filter((s) => s.eval_status === 'failed').length,
    },
    college,
    teamNameMode: teamName,
    rooms: rooms.map((room) => {
      const roomTeams = teams.filter((t) => t.room_id === room.id);
      const roomProjects = rankRoom(projects.filter((p) => p.roomId === room.id));
      const students = roster.filter((s) => s.room_id === room.id);
      const notInTeam = students.filter((s) => !s.in_team).map((s) => s.name);
      // College teams only exist once submitted, so the teams expected are the ones already in plus the
      // students still without a team, grouped at the room's team size.
      const expectedTeams = roomTeams.length + Math.ceil(notInTeam.length / Math.max(1, students[0]?.team_size ?? 1));
      return {
        ...room,
        deadlinePassed: room.deadline ? new Date(room.deadline).getTime() < now : false,
        // Halls by team name have no list: the teams are simply the ones that have submitted.
        teamCount: teamName ? roomProjects.length : college ? expectedTeams : roomTeams.length,
        students: students.length,
        notInTeam,
        submittedCount: roomProjects.length,
        lateCount: roomProjects.filter((p) => p.isLate).length,
        evaluatedCount: roomProjects.filter((p) => p.evalStatus === 'evaluated').length,
        missing: roomTeams.filter((t) => !submittedTeams.has(t.id))
          .map((t) => ({ teamId: t.id, teamNumber: t.team_number, members: t.members })),
        projects: roomProjects,
      };
    }),
  };
}

// ---- Admin actions ----

export async function setRoomsStatus(eventId: number, roomId: number | 'all', status: ProjectsStatus, deadlineMinutes: number | null | undefined) {
  const params: unknown[] = [eventId, status];
  let deadlineSql = 'projects_deadline';
  if (deadlineMinutes === null) deadlineSql = 'NULL';
  else if (deadlineMinutes !== undefined) {
    params.push(deadlineMinutes);
    deadlineSql = `now() + make_interval(mins => $${params.length})`;
  }
  let where = 'event_id = $1 AND is_active';
  if (roomId !== 'all') {
    params.push(roomId);
    where += ` AND id = $${params.length}`;
  }
  const { rowCount } = await pool.query(
    `UPDATE rooms SET projects_status = $2, projects_deadline = ${deadlineSql}, updated_at = now()
     WHERE ${where} AND results_locked_at IS NULL`,
    params,
  );
  if (!rowCount) throw new AppError(409, 'ROOM_LOCKED', 'No room changed. Rooms whose results are locked can’t reopen submissions.');
  return { updated: rowCount };
}

async function loadSubmission(eventId: number, id: number) {
  const { rows: [s] } = await pool.query(
    `SELECT ps.id, ps.room_id, r.results_locked_at FROM project_submissions ps JOIN rooms r ON r.id = ps.room_id
     WHERE ps.id = $1 AND ps.event_id = $2`,
    [id, eventId],
  );
  if (!s) throw notFound('Project');
  return s;
}

const lockedError = () => new AppError(409, 'RESULTS_LOCKED', 'This room’s results are locked. Unlock them to make changes.');

export const reviewInput = z.object({
  adminScore: z.number().min(0).max(MAX_TOTAL).nullable().optional(),
  adminNote: z.string().trim().max(500).nullable().optional(),
  disqualified: z.boolean().optional(),
});

export async function reviewSubmission(eventId: number, id: number, v: z.infer<typeof reviewInput>, actor: string) {
  const s = await loadSubmission(eventId, id);
  if (s.results_locked_at) throw lockedError();
  const sets: string[] = [];
  const params: unknown[] = [id];
  const add = (column: string, value: unknown) => { params.push(value); sets.push(`${column} = $${params.length}`); };
  if (v.adminScore !== undefined) add('admin_score', v.adminScore === null ? null : Math.round(v.adminScore * 10) / 10);
  if (v.adminNote !== undefined) add('admin_note', v.adminNote || null);
  if (v.disqualified !== undefined) {
    add('disqualified', v.disqualified);
    if (v.disqualified) sets.push('award = NULL');
  }
  if (!sets.length) return { ok: true };
  add('reviewed_by', actor);
  sets.push('reviewed_at = now()');
  await pool.query(`UPDATE project_submissions SET ${sets.join(', ')} WHERE id = $1`, params);
  return { ok: true };
}

/** Removes a team's submission (and its scores) so the team can submit again, e.g. after a wrong link. */
export async function deleteSubmission(eventId: number, id: number, actor: string) {
  const s = await loadSubmission(eventId, id);
  if (s.results_locked_at) throw lockedError();
  return withTransaction(async (client) => {
    const { rows: [gone] } = await client.query(
      'DELETE FROM project_submissions WHERE id = $1 RETURNING event_id, room_id, team_id, project_name, project_url', [id]);
    // A college team was formed by its submission: undo it, so its students can form a team and submit again.
    const { rows: [event] } = await client.query('SELECT checkin_enabled FROM events WHERE id = $1', [eventId]);
    if (gone && event && !event.checkin_enabled) {
      await client.query(
        `UPDATE event_participants SET seat_id = NULL, seat_label = NULL, team_id = NULL, status = 'registered',
           check_in_time = NULL, assigned_at = NULL
         WHERE team_id = $1`,
        [gone.team_id],
      );
      await client.query('DELETE FROM teams WHERE id = $1', [gone.team_id]);
    }
    await logAllocation(client, eventId, 'project_submission_removed', { ...(gone ?? { id }), teamDissolved: Boolean(event && !event.checkin_enabled) }, actor);
    return { ok: true };
  });
}

export async function requeueSubmission(eventId: number, id: number) {
  await loadSubmission(eventId, id);
  await pool.query(
    `UPDATE project_submissions SET eval_status = 'pending', eval_started_at = NULL, eval_attempts = 0 WHERE id = $1`, [id]);
  return { ok: true };
}

export const awardsInput = z.object({
  winner: z.number().int().positive().nullable(),
  runner_up: z.number().int().positive().nullable(),
  second_runner_up: z.number().int().positive().nullable(),
});
/** One student's name. Left out: unchanged. */
export const activeChampInput = z.string().trim().max(80).nullable().optional();

export async function setAwards(eventId: number, roomId: number, v: z.infer<typeof awardsInput>, actor: string, activeChamp?: string | null) {
  const picks = Object.entries(v).filter(([, id]) => id !== null) as [string, number][];
  if (new Set(picks.map(([, id]) => id)).size !== picks.length) throw badRequest('Each team can get only one award.');
  return withTransaction(async (client) => {
    const { rows: [room] } = await client.query(
      'SELECT results_locked_at FROM rooms WHERE id = $1 AND event_id = $2 FOR UPDATE', [roomId, eventId]);
    if (!room) throw notFound('Room');
    if (room.results_locked_at) throw lockedError();
    if (picks.length) {
      const { rows } = await client.query(
        'SELECT id FROM project_submissions WHERE room_id = $1 AND id = ANY($2::int[]) AND NOT disqualified',
        [roomId, picks.map(([, id]) => id)]);
      if (rows.length !== picks.length) throw badRequest('Awards can only go to projects in this room that aren’t disqualified.');
    }
    await client.query('UPDATE project_submissions SET award = NULL WHERE room_id = $1 AND award IS NOT NULL', [roomId]);
    for (const [award, id] of picks) {
      await client.query('UPDATE project_submissions SET award = $2, reviewed_by = $3, reviewed_at = now() WHERE id = $1', [id, award, actor]);
    }
    if (activeChamp !== undefined) await client.query('UPDATE rooms SET active_champ = $2, updated_at = now() WHERE id = $1', [roomId, activeChamp || null]);
    return { ok: true };
  });
}

export async function setResultsLock(eventId: number, roomId: number, locked: boolean) {
  const { rowCount } = await pool.query(
    `UPDATE rooms SET results_locked_at = ${locked ? 'now()' : 'NULL'},
       projects_status = CASE WHEN $3 THEN 'closed' ELSE projects_status END, updated_at = now()
     WHERE id = $1 AND event_id = $2`,
    [roomId, eventId, locked],
  );
  if (!rowCount) throw notFound('Room');
  return { ok: true };
}

export async function screenshotOf(eventId: number, id: number): Promise<Buffer | null> {
  const { rows: [row] } = await pool.query(
    `SELECT e.screenshot FROM project_evaluations e JOIN project_submissions ps ON ps.id = e.submission_id
     WHERE ps.id = $1 AND ps.event_id = $2 AND e.project_url = ps.project_url AND e.screenshot IS NOT NULL
     ORDER BY e.created_at DESC LIMIT 1`,
    [id, eventId],
  );
  return row?.screenshot ?? null;
}
