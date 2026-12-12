import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const url = process.env.DATABASE_URL;
const schema = `test_college_${Date.now()}`;
const ssl = process.env.DATABASE_SSL !== 'false' ? { rejectUnauthorized: false } : undefined;

/**
 * College events: no check-in. The college's list is imported with each student's classroom, and a team lead
 * forms the team from their classmates when submitting the project.
 */
describe.skipIf(!url)('College event: no check-in, teams formed at submission (database integration)', () => {
  type Res = { status: number; body: any };
  let call: (token: string | null, method: string, path: string, body?: unknown) => Promise<Res>;
  let admin: (method: string, path: string, body?: unknown) => Promise<Res>;
  let server: import('node:http').Server;
  let poolModule: typeof import('../src/db/pool.js');
  let hydId: number;

  beforeAll(async () => {
    const client = new pg.Client({ connectionString: url, ssl });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.end();
    process.env.DATABASE_SCHEMA = schema;

    poolModule = await import('../src/db/pool.js');
    const { migrate } = await import('../src/db/migrate.js');
    await migrate();
    const { createApp } = await import('../src/app.js');
    const { superAdminSeed } = await import('../src/lib/auth.js');
    server = createApp().listen(0);
    const port = (server.address() as import('node:net').AddressInfo).port;
    call = async (token, method, path, body) => {
      const res = await fetch(`http://localhost:${port}/api${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let parsed: any;
      try { parsed = JSON.parse(text); } catch { parsed = text; }
      return { status: res.status, body: parsed };
    };

    const seed = superAdminSeed();
    const login = await call(null, 'POST', '/admin/auth/login', { email: seed.email, password: seed.password });
    expect(login.status).toBe(200);
    let token = login.body.token;
    if (login.body.user.mustChangePassword) {
      const changed = await call(token, 'POST', '/admin/auth/change-password', { currentPassword: seed.password, newPassword: 'Bootcamp2026!' });
      expect(changed.status).toBe(200);
      token = changed.body.token;
    }
    admin = (m, p, b) => call(token, m, p, b);
    hydId = (await admin('GET', '/platform/locations')).body.find((l: any) => l.slug === 'hyderabad').id;
  }, 60_000);

  afterAll(async () => {
    server?.close();
    await poolModule?.pool.end();
    const client = new pg.Client({ connectionString: url, ssl });
    await client.connect();
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await client.end();
  });

  it('imports classrooms, lets a lead form a team and submit, and frees the team when the submission is removed', async () => {
    const created = await admin('POST', '/events', {
      name: 'College Build Day', date: '2026-12-20', time: '09:00', expectedStudents: 8,
      teamSize: 3, seatLabels: ['A', 'B', 'C'], teamNamePrefix: 'Team', activePoolSize: 2, poolFillThreshold: 0.6,
      locationId: hydId, checkinEnabled: false,
    });
    expect(created.status).toBe(201);
    expect(created.body.checkinEnabled).toBe(false);
    const eventId = created.body.id;
    const page = '/public/events/hyderabad/20-dec-2026';

    // Activating needs the list first: its classrooms are the event's rooms.
    expect((await admin('POST', `/events/${eventId}/activate`)).status).toBe(400);

    // The principal's list: two classrooms, one row without a classroom (rejected), no source column.
    const imported = await admin('POST', `/events/${eventId}/import`, {
      rows: [
        { rowNumber: 2, name: 'Asha Rao', phone: '9100000001', classroom: 'CSE-A' },
        { rowNumber: 3, name: 'Bala Krishna', phone: '9100000002', classroom: 'cse-a ' },
        { rowNumber: 4, name: 'Chitra Devi', phone: '9100000003', classroom: 'CSE-A' },
        { rowNumber: 5, name: 'Dev Kumar', phone: '9100000004', classroom: 'CSE-A' },
        { rowNumber: 6, name: 'Esha Singh', phone: '9100000005', classroom: 'ECE-B' },
        { rowNumber: 7, name: 'Farhan Ali', phone: '9100000006', classroom: '' },
      ],
    });
    expect(imported.status).toBe(200);
    expect(imported.body.imported).toBe(5);
    expect(imported.body.classroomsCreated).toBe(2);
    expect(imported.body.rejected).toEqual([expect.objectContaining({ rowNumber: 7, reason: 'Missing classroom' })]);

    const rooms = (await admin('GET', `/events/${eventId}/rooms`)).body;
    expect(rooms.map((r: any) => [r.name, r.used])).toEqual([['CSE-A', 4], ['ECE-B', 1]]);
    const cse = rooms[0].id;
    const ece = rooms[1].id;

    const activated = await admin('POST', `/events/${eventId}/activate`);
    expect(activated.status).toBe(200);
    expect(activated.body.teamsCreated).toBe(0);

    // No check-in on a college event.
    const lookup = await call(null, 'POST', `${page}/lookup`, { phone: '9100000001' });
    expect(lookup.status).toBe(409);
    expect(lookup.body.code).toBe('NO_CHECKIN');

    // The project page lists the classrooms with their students, and no teams yet.
    const list = await call(null, 'GET', `${page}/projects`);
    expect(list.body.college).toBe(true);
    expect(list.body.rooms.map((r: any) => [r.name, r.students, r.inTeams, r.teams.length])).toEqual([['CSE-A', 4, 0, 0], ['ECE-B', 1, 0, 0]]);

    // The lead: a number not on the list, and the right number in the wrong classroom, are refused.
    expect((await call(null, 'POST', `${page}/projects/rooms/${cse}/lead`, { phone: '9199999999' })).body.code).toBe('NOT_ON_LIST');
    const wrongRoom = await call(null, 'POST', `${page}/projects/rooms/${ece}/lead`, { phone: '9100000001' });
    expect(wrongRoom.body.code).toBe('WRONG_ROOM');
    expect(wrongRoom.body.message).toContain('CSE-A');
    const lead = await call(null, 'POST', `${page}/projects/rooms/${cse}/lead`, { phone: '+91 91000 00001' });
    expect(lead.status).toBe(200);
    expect(lead.body).toMatchObject({ teamId: null, lead: { name: 'Asha Rao' }, teamSize: 3, roomStatus: 'not_open' });

    // Classmates: the rest of CSE-A only, numbers masked; a full number finds one classmate.
    const mates = await call(null, 'POST', `${page}/projects/rooms/${cse}/classmates`, { phone: '9100000001' });
    expect(mates.body.map((m: any) => m.name)).toEqual(['Bala Krishna', 'Chitra Devi', 'Dev Kumar']);
    expect(mates.body[0].phone).toBe('••••••0002');
    const byNumber = await call(null, 'POST', `${page}/projects/rooms/${cse}/classmates`, { phone: '9100000001', q: '9100000004' });
    expect(byNumber.body.map((m: any) => m.name)).toEqual(['Dev Kumar']);
    const [bala, chitra, dev] = mates.body.map((m: any) => m.id);

    const project = {
      phone: '9100000001', teamName: 'Byte Busters', projectName: 'Canteen Queue', theme: 'Student Life Problem Solver',
      problemStatement: 'Students waste their lunch break waiting in the canteen queue.', projectUrl: 'https://example.com',
    };
    // Closed until the admin opens the classroom.
    expect((await call(null, 'POST', `${page}/projects/rooms/${cse}/submit`, { ...project, memberIds: [bala, chitra] })).body.code)
      .toBe('SUBMISSIONS_CLOSED');
    expect((await admin('POST', `/events/${eventId}/projects/rooms/all/status`, { status: 'open', deadlineMinutes: 30 })).status).toBe(200);

    // More teammates than the team size, or a student from another classroom, are refused.
    const esha = (await call(null, 'POST', `${page}/projects/rooms/${ece}/lead`, { phone: '9100000005' })).body.lead.id;
    expect((await call(null, 'POST', `${page}/projects/rooms/${cse}/submit`, { ...project, memberIds: [bala, chitra, dev] })).status).toBe(400);
    const otherRoom = await call(null, 'POST', `${page}/projects/rooms/${cse}/submit`, { ...project, memberIds: [bala, esha] });
    expect(otherRoom.status).toBe(400);
    expect(otherRoom.body.message).toContain('different classroom');

    const submitted = await call(null, 'POST', `${page}/projects/rooms/${cse}/submit`, { ...project, memberIds: [bala, chitra] });
    expect(submitted.status).toBe(200);
    expect(submitted.body.team).toMatchObject({ teamNumber: 1, name: 'Team 1', room: 'CSE-A' });
    expect(submitted.body.members.map((m: any) => [m.name, m.seat])).toEqual([['Asha R.', 'A'], ['Bala K.', 'B'], ['Chitra D.', 'C']]);
    expect(submitted.body.submission).toMatchObject({ teamName: 'Byte Busters', projectName: 'Canteen Queue', submittedBy: 'Asha R.' });

    // The lead (or a teammate) coming back is sent to their team; nobody can pick Bala again.
    expect((await call(null, 'POST', `${page}/projects/rooms/${cse}/lead`, { phone: '9100000002' })).body.teamId).toBe(submitted.body.teamId);
    expect((await call(null, 'POST', `${page}/projects/rooms/${cse}/submit`, project)).body.code).toBe('ALREADY_SUBMITTED');
    const devLead = { ...project, phone: '9100000004', teamName: 'Solo Dev', projectName: 'Notes App' };
    const taken = await call(null, 'POST', `${page}/projects/rooms/${cse}/submit`, { ...devLead, memberIds: [bala] });
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe('TEAMMATE_TAKEN');
    const devMates = await call(null, 'POST', `${page}/projects/rooms/${cse}/classmates`, { phone: '9100000004' });
    expect(devMates.body.filter((m: any) => m.inTeam).map((m: any) => m.name)).toEqual(['Asha Rao', 'Bala Krishna', 'Chitra Devi']);

    // The admin sees the team, and who isn't in a team yet.
    const overview = (await admin('GET', `/events/${eventId}/projects`)).body;
    expect(overview.college).toBe(true);
    const cseRoom = overview.rooms.find((r: any) => r.id === cse);
    expect(cseRoom).toMatchObject({ submittedCount: 1, students: 4, notInTeam: ['Dev Kumar'], teamCount: 2 });
    expect(cseRoom.projects[0].members).toEqual(['Asha Rao', 'Bala Krishna', 'Chitra Devi']);

    // Removing the submission dissolves the team, so its students can form a team again.
    const removed = await admin('DELETE', `/events/${eventId}/projects/${cseRoom.projects[0].id}`);
    expect(removed.status).toBe(200);
    expect((await call(null, 'POST', `${page}/projects/rooms/${cse}/lead`, { phone: '9100000002' })).body.teamId).toBeNull();
    const again = await call(null, 'POST', `${page}/projects/rooms/${cse}/submit`, { ...devLead, memberIds: [bala] });
    expect(again.status).toBe(200);
    expect(again.body.team.teamNumber).toBe(1);
    expect(again.body.members.map((m: any) => m.name)).toEqual(['Dev K.', 'Bala K.']);

    // A classroom that still has students on the list can't be deleted.
    expect((await admin('DELETE', `/events/${eventId}/rooms/${ece}`)).body.code).toBe('ROOM_HAS_STUDENTS');
  }, 60_000);
});
