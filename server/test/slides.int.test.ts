import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const url = process.env.DATABASE_URL;
const schema = `test_slides_${Date.now()}`;
const ssl = process.env.DATABASE_SSL !== 'false' ? { rejectUnauthorized: false } : undefined;
const GROUP = 'https://chat.whatsapp.com/GroupGroupGroupGroup01';
const FORM = 'https://forms.gle/ExampleForm1';
const MASTER = { id: 'master-deck-0001', name: 'Master' };
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

describe.skipIf(!url)('classroom slides (database)', () => {
  type Res = { status: number; body: any };
  let call: (token: string | null, method: string, path: string, body?: unknown) => Promise<Res>;
  let request: (method: string, path: string, body?: unknown) => Promise<Res>;
  let sync: (body?: object) => Promise<Res>;
  let server: import('node:http').Server;
  let pool: pg.Pool;
  let key = '';
  let hydId = 0;
  let eventId = 0;
  let rooms: number[] = [];
  const generate = (room: number, body: object) => request('POST', `/events/${eventId}/rooms/${rooms[room]}/slides`, body);
  const slides = async () => (await request('GET', `/events/${eventId}/slides`)).body;
  const done = (job: any, deckId: string) => ({ roomId: job.roomId, copyNo: job.copyNo, version: job.version, done: true, deckId });

  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: url, ssl });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.end();
    process.env.DATABASE_SCHEMA = schema;
    ({ pool } = await import('../src/db/pool.js'));
    await (await import('../src/db/migrate.js')).migrate();
    server = (await import('../src/app.js')).createApp().listen(0);
    const port = (server.address() as import('node:net').AddressInfo).port;
    call = async (token, method, path, body) => {
      const res = await fetch(`http://localhost:${port}/api${path}`, {
        method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, body: await res.json() };
    };
    const seed = (await import('../src/lib/auth.js')).superAdminSeed();
    const login = await call(null, 'POST', '/admin/auth/login', { email: seed.email, password: seed.password });
    let token = login.body.token;
    if (login.body.user.mustChangePassword) {
      token = (await call(token, 'POST', '/admin/auth/change-password', { currentPassword: seed.password, newPassword: 'Bootcamp2026!' })).body.token;
    }
    request = (m, p, b) => call(token, m, p, b);
    sync = (body = {}) => call(key, 'POST', '/slides/sync', { master: MASTER, ...body });
    hydId = (await request('GET', '/platform/locations')).body.find((l: any) => l.slug === 'hyderabad').id;
    const event = await request('POST', '/events', {
      name: 'College Bootcamp', date: day(3), expectedStudents: 0, teamSize: 4, seatLabels: ['A', 'B', 'C', 'D'], activePoolSize: 1, poolFillThreshold: 1,
      locationId: hydId, checkinEnabled: false, submissionMode: 'team_name',
    });
    eventId = event.body.id;
    for (const name of ['Hall 1', 'Hall 2']) rooms.push((await request('POST', `/events/${eventId}/rooms`, { name, capacity: 10 })).body.id);
  }, 60_000);

  afterAll(async () => {
    server?.close();
    await pool?.end();
    const admin = new pg.Client({ connectionString: url, ssl });
    await admin.connect();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });

  it('answers only to the current key', async () => {
    expect((await sync()).status).toBe(401);
    const old = (await request('POST', '/platform/slides/key')).body.key;
    key = (await request('POST', '/platform/slides/key')).body.key;
    expect((await call(old, 'POST', '/slides/sync', { master: MASTER, connect: true })).status).toBe(401);
    expect((await sync()).body.code).toBe('OTHER_MASTER'); // not set up yet
    expect((await sync({ connect: true })).status).toBe(200);
    expect(JSON.stringify((await request('GET', '/platform/slides')).body)).not.toContain(key);
    expect((await call(null, 'GET', '/platform/slides')).status).toBe(401);
  });

  it('makes slides only when asked, and only with both links', async () => {
    expect((await sync()).body).toMatchObject({ jobs: [], left: 0 });
    expect((await slides()).rooms.map((r: any) => r.state)).toEqual(['not_generated', 'not_generated']);
    const noForm = await generate(0, { whatsappUrl: GROUP, feedbackUrl: '' });
    expect([noForm.status, noForm.body.message]).toEqual([400, 'Add the feedback form link.']);
    expect((await generate(0, { whatsappUrl: '', feedbackUrl: FORM })).body.message).toBe('Add the WhatsApp group link.');
    expect((await sync()).body.jobs).toEqual([]);

    expect((await generate(0, { whatsappUrl: `Join: ${GROUP}`, feedbackUrl: FORM })).status).toBe(200);
    expect((await sync()).body.jobs.map((j: any) => j.roomId)).toEqual([rooms[0]]);
    await generate(1, { whatsappUrl: 'https://chat.whatsapp.com/GroupGroupGroupGroup02', feedbackUrl: `${FORM}2` });
    const { jobs } = (await sync()).body;
    expect(jobs.map((j: any) => j.roomId)).toEqual(rooms);
    expect(jobs[0]).toMatchObject({ deckId: null, copyNo: 1, name: `College Bootcamp · ${day(3)} · Hall 1`,
      texts: { 'room-name': 'AI Bootcamp · Hall 1', 'winner': 'To be announced', 'active-champ': 'To be announced', 'winner-link': 'Project link' } });
    expect(Object.keys(jobs[0].images)).toEqual(['whatsapp-qr', 'submission-qr', 'feedback-qr']);
    for (const k of Object.keys(jobs[0].images)) expect(jobs[0].images[k], k).not.toBe(jobs[1].images[k]);

    await sync({ results: [done(jobs[0], 'deck-hall-0001'), { ...done(jobs[1], 'deck-hall-0002'), done: false, problem: 'Service error' }] });
    expect(await slides()).toMatchObject({ connected: true, live: true, rooms: [
      { state: 'ready', whatsappUrl: GROUP, feedbackUrl: FORM, deckUrl: 'https://docs.google.com/presentation/d/deck-hall-0001/edit' },
      { state: 'problem', problem: 'Service error' }] });
  });

  it('waits after a failure, keeps the copy, and tries again at once on “Update now”', async () => {
    expect((await sync()).body.jobs).toEqual([]);
    const { jobs } = (await sync({ now: true })).body;
    expect(jobs).toMatchObject([{ roomId: rooms[1], deckId: 'deck-hall-0002' }]);
    await sync({ results: [done(jobs[0], 'deck-hall-0002')] });
    expect((await slides()).rooms[1]).toMatchObject({ state: 'ready', problem: null });
  });

  it('puts winners and the Active Champ on that room’s slides only', async () => {
    const { rows: [team] } = await pool.query('INSERT INTO teams (event_id, room_id, team_number, capacity) VALUES ($1, $2, 1, 1) RETURNING id', [eventId, rooms[0]]);
    const { rows: [project] } = await pool.query(
      `INSERT INTO project_submissions (event_id, room_id, team_id, team_name, project_name, theme, problem_statement, project_url)
       VALUES ($1, $2, $3, 'Code Crusaders', 'App', 'Health', 'A problem', 'https://team.example/app') RETURNING id`, [eventId, rooms[0], team.id]);
    const awards = (body: object) => request('POST', `/events/${eventId}/projects/rooms/${rooms[0]}/awards`, { winner: project.id, runner_up: null, second_runner_up: null, ...body });
    expect((await awards({ activeChamp: ' Ravi K ' })).status).toBe(200);
    expect((await slides()).rooms.map((r: any) => r.state)).toEqual(['updating', 'ready']);
    await awards({}); // the other page doesn't send the champ: it stays
    const { jobs } = (await sync()).body;
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ deckId: 'deck-hall-0001', texts: {
      'winner': 'Code Crusaders', 'winner-link': 'https://team.example/app', 'active-champ': 'Ravi K', 'runner-up': 'To be announced' } });
    await sync({ results: [done(jobs[0], 'deck-hall-0001')] });
  });

  it('updates the same slides when a link changes', async () => {
    await generate(0, { whatsappUrl: GROUP, feedbackUrl: `${FORM}9` });
    expect((await slides()).rooms.map((r: any) => r.state)).toEqual(['updating', 'ready']);
    const { jobs } = (await sync()).body;
    expect(jobs).toMatchObject([{ roomId: rooms[0], deckId: 'deck-hall-0001', texts: { winner: 'Code Crusaders' } }]);
    await sync({ results: [done(jobs[0], 'deck-hall-0001')] });
  });

  it('makes a new copy on request and ignores answers about the old one', async () => {
    await generate(0, { whatsappUrl: GROUP, feedbackUrl: FORM });
    const before = (await sync()).body.jobs[0];
    expect((await request('POST', `/events/${eventId}/rooms/${rooms[0]}/slides/new-copy`)).status).toBe(200);
    await sync({ results: [done(before, 'deck-hall-0001')] });
    expect((await slides()).rooms[0]).toMatchObject({ state: 'making', deckUrl: null });
    expect((await sync()).body.jobs[0]).toMatchObject({ roomId: rooms[0], deckId: null, copyNo: 2 });
  });

  it('refuses a room’s slides as the master, and a second master without Set up', async () => {
    expect((await sync({ master: { id: 'deck-hall-0002', name: 'Hall 2' }, connect: true })).body.code).toBe('ROOM_DECK');
    expect((await sync({ master: { id: 'another-deck-01', name: 'Other' } })).body.code).toBe('OTHER_MASTER');
  });

  it('leaves past events alone', async () => {
    await pool.query(`UPDATE events SET event_date = event_date - 10 WHERE id = $1`, [eventId]);
    expect((await sync({ now: true })).body).toMatchObject({ jobs: [] });
    expect((await generate(1, { whatsappUrl: GROUP, feedbackUrl: FORM })).body.code).toBe('EVENT_OVER');
    expect((await slides()).rooms[1]).toMatchObject({ state: 'ended', deckUrl: expect.stringContaining('deck-hall-0002') });
  });

  it('draws QR codes that hold the right links', async () => {
    const jsQR = ((await import('jsqr')) as any).default.default ?? (await import('jsqr')).default;
    const { PNG } = (await import('pngjs')) as any;
    const { qrPng } = await import('../src/services/slides.js');
    const png = PNG.sync.read(await qrPng(GROUP));
    expect((jsQR as any)(new Uint8ClampedArray(png.data), png.width, png.height).data).toBe(GROUP);
  });
});
