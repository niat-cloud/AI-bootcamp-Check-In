/**
 * Total registrations against a real Postgres, in a throwaway schema: the sheet sync, and check-in events
 * that fill themselves from it by city. Skipped when DATABASE_URL is not set.
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const url = process.env.DATABASE_URL;
const schema = `test_reg_${Date.now()}`;
const ssl = process.env.DATABASE_SSL !== 'false' ? { rejectUnauthorized: false } : undefined;
const KEY = 'test-sync-key-0123456789abcdef';
const HEADERS = ['Timestamp', 'Your Name', 'Your Mobile Number', 'College Name', 'School/College Location', 'Standard', 'Educational Stream', 'Slot', 'Source'];
const SLOT = { oct4: 'Sunday, 4th October, 2026', jan3: 'Sunday, 3rd January, 2027', jan10: 'Sunday, 10th January, 2027', jan17: 'Sunday, 17th January, 2027' };

describe.skipIf(!url)('total registrations (database)', () => {
  type Res = { status: number; body: any; text: string };
  let call: (token: string | null, method: string, path: string, body?: unknown) => Promise<Res>;
  let server: import('node:http').Server;
  let poolModule: typeof import('../src/db/pool.js');
  let db: (sql: string, params?: unknown[]) => Promise<any[]>;
  let token: string;
  let hydId: number;
  let blrId: number;
  let gunturId: number;
  let gunturAdmin: string;

  const row = (name: string, phone: string, city: string, slot: string, o: { at?: string; source?: string; college?: string } = {}) =>
    [o.at ?? '12/20/2026 10:00:00', name, phone, o.college ?? 'PES College', city, 'Studying Intermediate 2nd year / 12th standard', 'MPC / PCM (Maths Background)', slot, o.source ?? 'cba-tasha'];
  const sync = (rows: unknown[][], extra: object = {}, key = KEY) => call(key, 'POST', '/registrations/sync', { headers: HEADERS, rows, ...extra });
  const createEvent = async (name: string, date: string, locationId: number, extra: object = {}) => {
    const res = await call(token, 'POST', '/events', { name, date, time: '10:00', expectedStudents: 20, teamSize: 4, seatLabels: ['A', 'B', 'C', 'D'],
      teamNamePrefix: 'Team', activePoolSize: 2, poolFillThreshold: 0.6, locationId, slug: name.toLowerCase().replace(/\W+/g, '-'), ...extra });
    expect(res.status).toBe(201);
    return res.body as { id: number; slug: string; autoRegistrations: boolean };
  };
  const open = async (id: number, capacity = 20) => {
    await call(token, 'POST', `/events/${id}/rooms`, { name: 'Hall', capacity });
    expect((await call(token, 'POST', `/events/${id}/activate`)).status).toBe(200);
  };
  const names = async (id: number, query = '') =>
    ((await call(token, 'GET', `/events/${id}/participants?q=${query}`)).body.rows as { name: string }[]).map((r) => r.name).sort();
  const checkIn = (location: string, slug: string, name: string, phone: string) => call(null, 'POST', `/public/events/${location}/${slug}/checkin`, {
    name, phone, parentPhone: '9811111111', parentName: 'Parent', schoolCollege: 'PES College', location: 'Madhapur',
    answers: { grade: 'class_12', stream: 'maths', lunch: 'veg' } });

  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: url, ssl });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.end();
    Object.assign(process.env, { DATABASE_SCHEMA: schema, LOG_REQUESTS: 'false', REGISTRATION_SYNC_KEY: KEY });
    poolModule = await import('../src/db/pool.js');
    db = async (sql, params) => (await poolModule.pool.query(sql, params)).rows;
    await (await import('../src/db/migrate.js')).migrate();
    server = (await import('../src/app.js')).createApp().listen(0);
    const port = (server.address() as import('node:net').AddressInfo).port;
    call = async (tok, method, path, body) => {
      const res = await fetch(`http://localhost:${port}/api${path}`, {
        method, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
      const text = await res.text();
      let json: any = null;
      try { json = JSON.parse(text); } catch { /* a file */ }
      return { status: res.status, body: json, text };
    };
    const { hashPassword } = await import('../src/lib/auth.js');
    await db(`INSERT INTO admin_users (email, name, password_hash, role, status) VALUES ('super@test.local', 'Super', $1, 'super_admin', 'approved')`, [await hashPassword('Registrations2026')]);
    token = (await call(null, 'POST', '/admin/auth/login', { email: 'super@test.local', password: 'Registrations2026' })).body.token;
    hydId = (await db(`SELECT id FROM locations WHERE slug = 'hyderabad'`))[0].id;
    blrId = (await call(token, 'POST', '/platform/locations', { name: 'Bangalore', city: 'Bengaluru', state: 'Karnataka' })).body.id;
    gunturId = (await call(token, 'POST', '/platform/locations', { name: 'Guntur', city: 'Guntur', state: 'Andhra Pradesh' })).body.id;
    const [{ id: adminId }] = await db(`INSERT INTO admin_users (email, name, password_hash, role, status) VALUES ('guntur@test.local', 'Guntur', $1, 'location_admin', 'approved') RETURNING id`, [await hashPassword('Registrations2026')]);
    await db('INSERT INTO admin_locations (admin_id, location_id) VALUES ($1, $2)', [adminId, gunturId]);
    gunturAdmin = (await call(null, 'POST', '/admin/auth/login', { email: 'guntur@test.local', password: 'Registrations2026' })).body.token;
  }, 60_000);

  afterAll(async () => {
    server?.close();
    await poolModule?.pool.end();
    const admin = new pg.Client({ connectionString: url, ssl });
    await admin.connect();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });

  it('only accepts the right key, and the key opens nothing else', async () => {
    expect((await sync([], {}, 'wrong')).body.code).toBe('WRONG_SYNC_KEY');
    expect((await call(null, 'POST', '/registrations/sync', { headers: HEADERS, rows: [] })).status).toBe(401);
    expect((await call(KEY, 'GET', '/platform/registrations')).status).toBe(401);
    expect((await sync([], { headers: ['Your Name'] })).body).toMatchObject({ code: 'SHEET_COLUMNS' });
  });

  it('saves the sheet, reports bad rows by row number, and changes nothing when sent again', async () => {
    const rows = [
      row('Asha', '9000000001', 'Hyderabad', SLOT.jan3),
      row('Bala', '9000000002', 'Kukatpally', SLOT.oct4),
      row('Chitra', '9000000003', 'hyderabad', SLOT.jan10),
      row('Deepa', '9000000004', 'Bengaluru', SLOT.jan3),
      row('Esha', '9000000005', 'Nowhere Town', SLOT.jan3),
      row('Bad Phone', '12345', 'Hyderabad', SLOT.jan3),
    ];
    const first = (await sync(rows, { firstRow: 10 })).body;
    expect(first).toMatchObject({ received: 6, added: 5, updated: 0, needsCity: 1, rejected: [{ row: 15, reason: 'Invalid mobile number' }] });
    expect((await sync(rows, { reconcile: true })).body).toMatchObject({ added: 0, updated: 0, unchanged: 5 });
    const [bala] = await db(`SELECT city, slot_date FROM registrations WHERE phone = '9000000002'`);
    expect(bala).toEqual({ city: 'hyderabad', slot_date: '2026-10-04' });
  });

  it('keeps the list of unusable rows across batches, until each is corrected', async () => {
    const bad = async () => (await call(token, 'GET', '/platform/registrations')).body.sync.find((x: any) => x.channel === 'sheet').lastResult.rejected.map((r: any) => r.row);
    // Sent above from row 10, then as a whole sheet that ends at row 7: only the second one's bad row still exists.
    expect(await bad()).toEqual([7]);
    await sync([row('No Phone', '', 'Hyderabad', SLOT.jan3)], { firstRow: 900 });
    expect(await bad()).toEqual([7, 900]);
    await sync([row('Asha', '9000000001', 'Hyderabad', SLOT.jan3)], { firstRow: 7 });
    expect(await bad()).toEqual([900]);
  });

  it('fills a new event with its city, whatever slot they booked, and counts only this slot as expected', async () => {
    const event = await createEvent('Hyd Jan 3', '2027-01-03', hydId);
    expect(event.autoRegistrations).toBe(true);
    expect(await names(event.id)).toEqual(['Asha', 'Bala', 'Chitra']);
    expect((await call(token, 'GET', `/events/${event.id}/participants?slot=earlier`)).body.rows.map((r: any) => r.name)).toEqual(['Bala']);
    expect((await call(token, 'GET', `/events/${event.id}/participants?slot=later`)).body.rows.map((r: any) => r.name)).toEqual(['Chitra']);
    const { stats } = (await call(token, 'GET', `/events/${event.id}/dashboard`)).body;
    expect(stats).toMatchObject({ registered: 1, slotRegistered: 1, otherSlots: 2, notArrived: 1 });
    const listed = (await call(token, 'GET', '/events')).body.find((e: any) => e.id === event.id);
    expect(listed.participantCount).toBe(1);
    const roster = (await call(token, 'GET', `/events/${event.id}/export?format=csv`)).text;
    expect(roster).toContain('Asha');
    expect(roster).not.toContain('Bala');
  });

  it('adds someone who registers while the event is live, and recognises them at check-in', async () => {
    const [{ id, slug }] = await db(`SELECT id, slug FROM events WHERE name = 'Hyd Jan 3'`);
    await open(id);
    await sync([row('Farah', '9000000006', 'Hyderabad', SLOT.jan3, { at: '1/3/2027 9:00:00', source: 'dm' })]);
    const lookup = (await call(null, 'POST', `/public/events/hyderabad/${slug}/lookup`, { phone: '9000000006' })).body;
    expect(lookup).toMatchObject({ state: 'registered', participant: { name: 'Farah', className: 'Class 12 · PCM / MPC' } });
    // By name: part of the name finds who booked today, but people from other dates only by their full name.
    const byName = async (name: string) =>
      (await call(null, 'POST', `/public/events/hyderabad/${slug}/find-by-name`, { name })).body.map((r: { name: string }) => r.name);
    expect(await byName('far')).toEqual(['Farah']);
    expect(await byName('bal')).toEqual([]);
    expect(await byName(' BALA ')).toEqual(['Bala']);
    // An earlier no-show who was called and came today.
    expect((await checkIn('hyderabad', slug, 'Bala', '9000000002')).status).toBe(200);
    expect((await checkIn('hyderabad', slug, 'Farah', '9000000006')).status).toBe(200);
    // Straight from the service: the route shares one result for 3 seconds.
    const { getDashboard } = await import('../src/services/dashboard.js');
    const { stats, sources } = await getDashboard({ id, date: '2027-01-03', status: 'active', expectedStudents: 20 });
    // Bala booked another date, which must not flatter the source's show-up rate.
    expect(sources).toMatchObject([{ source: 'dm', registered: 1, arrived: 1 }, { source: 'cba-tasha', registered: 1, arrived: 0 }]);
    expect(stats).toMatchObject({ arrived: 2, slotRegistered: 2, slotArrived: 1, otherSlotsArrived: 1, walkIns: 0 });
  });

  it('turns a walk-in into a registration when the sync arrives after they did', async () => {
    const [{ id, slug }] = await db(`SELECT id, slug FROM events WHERE name = 'Hyd Jan 3'`);
    expect((await checkIn('hyderabad', slug, 'Gita', '9000000007')).status).toBe(200);
    await sync([row('Gita', '9000000007', 'Hyderabad', SLOT.jan3, { at: '1/1/2026 9:00:00', source: 'direct', college: 'Typed In Sheet' })]);
    const [ep] = await db(`SELECT ep.registration_type, ep.source, ep.status, p.school_college FROM event_participants ep
      JOIN participants p ON p.id = ep.participant_id WHERE ep.event_id = $1 AND p.phone = '9000000007'`, [id]);
    // What she said at check-in stays; the sheet only adds where she came from.
    expect(ep).toEqual({ registration_type: 'existing', source: 'direct', status: 'checked_in', school_college: 'PES College' });
  });

  it('keeps a removed person out, and keeps an imported one in', async () => {
    const event = await createEvent('Hyd Jan 10', '2027-01-10', hydId);
    // Bala, Farah and Gita have attended, so they are not invited again.
    expect(await names(event.id)).toEqual(['Asha', 'Chitra']);
    const asha = (await call(token, 'GET', `/events/${event.id}/participants?q=asha`)).body.rows[0];
    expect((await call(token, 'POST', `/events/${event.id}/participants/remove`, { ids: [asha.id] })).body.removed).toBe(1);
    await call(token, 'POST', `/events/${event.id}/import`, { rows: [{ rowNumber: 2, name: 'Bala', phone: '9000000002', schoolCollege: 'PES', source: 'Pass' }] });
    await sync([row('Hari', '9000000008', 'Hyderabad', SLOT.jan10)], { reconcile: true });
    expect(await names(event.id)).toEqual(['Bala', 'Chitra', 'Hari']);
  });

  it('removing everyone in one slot leaves the other slots alone', async () => {
    const event = await createEvent('Hyd Jan 17', '2027-01-17', hydId);
    expect(await names(event.id)).toEqual(['Asha', 'Chitra', 'Hari']);
    await sync([row('Indu', '9000000009', 'Hyderabad', SLOT.jan17)]);
    const res = await call(token, 'POST', `/events/${event.id}/participants/remove`, { matching: { slot: 'earlier' } });
    expect(res.body.removed).toBe(3);
    expect(await names(event.id)).toEqual(['Indu']);
    await call(token, 'DELETE', `/events/${event.id}`);
  });

  it('when an event ends, drops who was only invited and stops inviting who attended', async () => {
    const [{ id }] = await db(`SELECT id FROM events WHERE name = 'Hyd Jan 3'`);
    const [{ id: next }] = await db(`SELECT id FROM events WHERE name = 'Hyd Jan 10'`);
    await open(next);
    const [{ id: draft }] = [await createEvent('Hyd Jan 24', '2027-01-24', hydId)];
    expect(await names(draft)).toContain('Chitra');
    expect((await checkIn('hyderabad', 'hyd-jan-10', 'Chitra', '9000000003')).status).toBe(200);
    expect((await call(token, 'POST', `/events/${next}/complete`)).status).toBe(200);
    expect(await names(draft)).not.toContain('Chitra');
    expect(await names(draft)).toContain('Asha');
    expect((await call(token, 'POST', `/events/${id}/complete`)).status).toBe(200);
    // Asha booked 3 Jan and missed it: she stays on that event's record. Chitra and Hari were only invited.
    expect(await names(id)).toEqual(['Asha', 'Bala', 'Farah', 'Gita']);
  });

  it('can be switched off and on for one event, and follows a change of city', async () => {
    const event = await createEvent('Switch', '2027-02-07', hydId);
    const before = await names(event.id);
    expect(before.length).toBeGreaterThan(0);
    expect((await call(token, 'POST', `/events/${event.id}/registrations`, { enabled: false })).body).toMatchObject({ enabled: false, listed: 0 });
    await sync([], { reconcile: true });
    expect(await names(event.id)).toEqual([]);
    await call(token, 'POST', `/events/${event.id}/registrations`, { enabled: true });
    expect(await names(event.id)).toEqual(before);
    expect((await call(token, 'PATCH', `/events/${event.id}`, { locationId: blrId })).status).toBe(200);
    expect(await names(event.id)).toEqual(['Deepa']);
  });

  it('leaves college events and events from before this feature alone', async () => {
    const college = await createEvent('College', '2027-02-14', hydId, { checkinEnabled: false });
    expect(college.autoRegistrations).toBe(false);
    expect(await names(college.id)).toEqual([]);
    expect((await call(token, 'POST', `/events/${college.id}/registrations`, { enabled: true })).status).toBe(409);
    const old = await createEvent('Old', '2027-02-21', hydId);
    await db('UPDATE events SET auto_registrations = false WHERE id = $1', [old.id]);
    await db('DELETE FROM event_participants WHERE event_id = $1', [old.id]);
    await sync([row('Jaya', '9000000010', 'Hyderabad', SLOT.jan17)], { reconcile: true });
    expect(await names(old.id)).toEqual([]);
  });

  it('lets the super admin match an unknown city once, for good', async () => {
    const page = (await call(token, 'GET', '/platform/registrations')).body;
    expect(page.needsCity).toEqual([{ text: 'Nowhere Town', count: 1 }]);
    expect((await call(token, 'POST', '/platform/registrations/assign-city', { text: 'Nowhere Town', city: 'atlantis' })).body.code).toBe('UNKNOWN_CITY');
    expect((await call(token, 'POST', '/platform/registrations/assign-city', { text: 'Nowhere Town', city: 'hyderabad' })).body.updated).toBe(1);
    expect((await sync([row('Kiran', '9000000011', 'nowhere town', SLOT.jan17)])).body.needsCity).toBe(0);
    // A new location claims the registrations that were waiting for it.
    await sync([row('Lata', '9000000012', 'Warangal', SLOT.jan17)]);
    const loc = await call(token, 'POST', '/platform/locations', { name: 'Warangal', city: 'Warangal' });
    expect(loc.status).toBe(201);
    expect((await db(`SELECT city FROM registrations WHERE phone = '9000000012'`))[0].city).toBe('warangal');
  });

  it('shows one line per person with their latest slot, and location admins only their own city', async () => {
    await sync([row('Asha', '9000000001', 'Hyderabad', SLOT.jan17, { at: '1/5/2027 9:00:00' })]);
    const asha = (await call(token, 'GET', '/platform/registrations/people?q=asha')).body;
    expect(asha).toMatchObject({ total: 1, rows: [{ slot: '2027-01-17', bookings: 2, attended: false }] });
    expect((await call(token, 'GET', '/platform/registrations/people?status=attended&city=hyderabad')).body.rows.map((r: any) => r.name).sort())
      .toEqual(['Bala', 'Chitra', 'Farah', 'Gita']);

    const { hashPassword } = await import('../src/lib/auth.js');
    const [blr] = await db(`INSERT INTO admin_users (email, name, password_hash, role, status) VALUES ('blr@test.local', 'Blr', $1, 'location_admin', 'approved') RETURNING id`, [await hashPassword('Registrations2026')]);
    await db('INSERT INTO admin_locations (admin_id, location_id) VALUES ($1, $2)', [blr.id, blrId]);
    const theirs = (await call(null, 'POST', '/admin/auth/login', { email: 'blr@test.local', password: 'Registrations2026' })).body.token;
    const page = (await call(theirs, 'GET', '/platform/registrations')).body;
    expect(page.cities.map((c: any) => c.city)).toEqual(['bengaluru']);
    expect(page).toMatchObject({ total: 1, needsCity: [], cityChoices: [] });
    expect((await call(theirs, 'GET', '/platform/registrations/people?city=hyderabad')).body.total).toBe(0);
    expect((await call(theirs, 'POST', '/platform/registrations/assign-city', { text: 'x', city: 'bengaluru' })).status).toBe(403);
    const hydEvent = (await db(`SELECT id FROM events WHERE name = 'Hyd Jan 24'`))[0].id;
    expect((await call(theirs, 'GET', `/events/${hydEvent}/registrations`)).status).toBe(404);
  });

  it('keeps formulas typed into the form from running in the exported file', async () => {
    await sync([row('=HYPERLINK("http://x")', '9000000013', 'Hyderabad', SLOT.jan17)]);
    expect((await call(token, 'GET', '/platform/registrations/export?city=hyderabad')).text).toContain("'=HYPERLINK");
  });

  it('takes registrations straight from the platform too', async () => {
    const res = await call(KEY, 'POST', '/registrations/sync', { registrations: [{ name: 'Mani', phone: '+91 90000 00014', city: 'Bangalore', slot: '2027-01-17', source: 'direct' }] });
    expect(res.body).toMatchObject({ received: 1, added: 1, rejected: [] });
    expect((await db(`SELECT city FROM registrations WHERE phone = '9000000014'`))[0].city).toBe('bengaluru');
  });

  it('syncs during a check-in rush without deadlocks', async () => {
    const event = await createEvent('Rush', '2027-01-31', hydId);
    await open(event.id, 40);
    const people = Array.from({ length: 24 }, (_, i) => row(`Rush ${i}`, String(9100000000 + i), 'Hyderabad', 'Sunday, 31st January, 2027'));
    const results = await Promise.all([
      ...people.slice(0, 16).map((p) => checkIn('hyderabad', 'rush', p[1], p[2])),
      sync(people), sync([...people].reverse(), { reconcile: true }), sync(people.slice(5), { reconcile: true }),
    ]);
    expect(results.map((r) => r.status)).toEqual(Array(19).fill(200));
    const [n] = await db(`SELECT COUNT(*)::int AS listed, COUNT(DISTINCT seat_id)::int AS seats FROM event_participants ep
      JOIN participants p ON p.id = ep.participant_id WHERE ep.event_id = $1 AND p.phone LIKE '91000000%'`, [event.id]);
    expect(n).toEqual({ listed: 24, seats: 16 });
  });

  it('seats a student whose saved details are longer than the check-in form allows', async () => {
    const event = await createEvent('Long Text', '2027-01-31', hydId);
    await open(event.id);
    const college = 'Sri Example Educational Society’s '.repeat(8).trim();
    const area = 'Near the old bus stand, '.repeat(6).trim();
    await sync([row('Nila', '9000000020', area, 'Sunday, 31st January, 2027', { college })]);
    await call(token, 'POST', `/events/${event.id}/import`, { rows: [
      { rowNumber: 2, name: 'Omkar '.repeat(25), phone: '9000000021', schoolCollege: college, location: area, parentName: 'Parent '.repeat(20), parentPhone: '9811111111',
        className: 'Studying Intermediate 2nd year / 12th standard - MPC / PCM (Maths Background)' }] });
    for (const phone of ['9000000020', '9000000021']) {
      const { participant: p } = (await call(null, 'POST', '/public/events/hyderabad/long-text/lookup', { phone })).body;
      // What the page sends back when the student changes nothing.
      const res = await call(null, 'POST', '/public/events/hyderabad/long-text/checkin', {
        name: p.name, phone, schoolCollege: p.schoolCollege, location: p.location, parentName: p.parentName ?? 'Parent', parentPhone: '9811111111',
        answers: { grade: 'class_12', stream: 'maths', lunch: 'veg' } });
      expect(res.body).not.toHaveProperty('message');
      expect(res.status).toBe(200);
    }
  });

  describe('the dashboard, invite codes and returning students', () => {
    const CODED = [...HEADERS, 'Invite Code'];
    const feb7 = 'Sunday, 7th February, 2027';
    const feb14 = 'Sunday, 14th February, 2027';
    const coded = (name: string, phone: string, city: string, slot: string, code: string, o: Parameters<typeof row>[4] = {}) => [...row(name, phone, city, slot, o), code];
    const send = (rows: unknown[][], extra: object = {}) => call(KEY, 'POST', '/registrations/sync', { headers: CODED, rows, ...extra });
    const get = async (path: string, tok = token) => (await call(tok, 'GET', `/platform/registrations${path}`)).body;
    /** Straight from the service: the endpoint shares one result for 3 seconds. */
    const dashboard = async (e: { id: number }) => (await import('../src/services/dashboard.js')).getDashboard((await db('SELECT id, event_date AS date, status, 20 AS "expectedStudents" FROM events WHERE id = $1', [e.id]))[0]);
    let first: { id: number; slug: string };
    let second: { id: number; slug: string };

    beforeAll(async () => {
      first = await createEvent('Guntur Feb 7', '2027-02-07', gunturId);
      await open(first.id);
      await send([
        coded('Gita', '9200000001', 'Guntur', feb7, 'abc123', { college: 'Narayana Jr College' }),
        coded('Hari', '9200000002', 'Guntur', feb7, 'ABC123 thanks', { college: 'narayan junior college' }),
        coded('Indu', '9200000003', 'Guntur', feb7, 'XYZ789', { college: 'Sri Chaitanya' }),
        coded('Jaya', '9200000004', 'Guntur', feb14, '', { source: 'dm', college: 'Narayana' }),
      ]);
      for (const [name, phone] of [['Gita', '9200000001'], ['Indu', '9200000003'], ['Kiran', '9200000005']]) {
        expect((await checkIn('guntur', first.slug, name, phone)).status).toBe(200);
      }
      await call(token, 'POST', `/events/${first.id}/complete`);
      second = await createEvent('Guntur Feb 14', '2027-02-14', gunturId);
      await open(second.id);
    });

    it('counts registered and attended by city, source, invite code and college', async () => {
      const d = await get('/insights?city=guntur');
      expect(d.totals).toMatchObject({ registered: 4, attended: 2, unregistered: 1, again: 0 });
      expect(d.cities).toEqual([expect.objectContaining({ city: 'guntur', state: 'Andhra Pradesh', registered: 4, attended: 2 })]);
      const cba = d.sources.find((x: any) => x.source === 'cba-tasha');
      expect(cba).toMatchObject({ registered: 3, attended: 2 });
      expect(cba.codes.map((c: any) => [c.code, c.registered, c.attended])).toEqual([['ABC123', 2, 1], ['XYZ789', 1, 1]]);
      expect(d.colleges.rows.map((c: any) => [c.registered, c.attended])).toEqual([[3, 1], [1, 1]]);
      expect(d.events.find((e: any) => e.id === first.id)).toMatchObject({ booked: 3, bookedCame: 2, otherCame: 0, walkIns: 1, cameAgain: 0, attended: 3 });
      // Every total is the same through the state, and the filters narrow the lists the same way.
      expect((await get('/insights?state=Andhra%20Pradesh')).totals.registered).toBe(4);
      expect((await get('/insights?city=guntur&code=ABC123')).totals).toMatchObject({ registered: 2, attended: 1 });
      expect((await get('/people?city=guntur&code=abc123')).total).toBe(2);
      expect((await get('/people?city=guntur&source=dm')).rows.map((r: any) => r.name)).toEqual(['Jaya']);
      expect((await get('/insights?city=guntur&slot=2027-02-07')).totals).toMatchObject({ registered: 3, attended: 2, attendedOther: 0 });
    });

    it('puts a name to an invite code, for the super admin only', async () => {
      expect((await call(token, 'POST', '/platform/registrations/invite-codes', { code: 'ABC123', name: 'Caller One' })).status).toBe(200);
      expect((await call(token, 'POST', '/platform/registrations/invite-codes', { code: 'NOPE', name: 'X' })).status).toBe(404);
      expect((await call(gunturAdmin, 'POST', '/platform/registrations/invite-codes', { code: 'ABC123', name: 'X' })).status).toBe(403);
      expect((await get('/attendees?code=ABC123')).rows).toMatchObject([{ name: 'Gita', codeName: 'Caller One', source: 'cba-tasha', city: 'Guntur', visit: 1, walkIn: false }]);
      expect((await call(token, 'GET', '/platform/registrations/export?code=ABC123')).text).toContain('Caller One');
      // A later sync keeps the name.
      await send([coded('Lata', '9200000006', 'Guntur', feb14, 'ABC123')]);
      expect((await get('')).sources.find((x: any) => x.source === 'cba-tasha').codes).toContainEqual({ code: 'ABC123', name: 'Caller One' });
      const { sources } = await dashboard(first);
      expect(sources.find((x: any) => x.source === 'cba-tasha').codes).toContainEqual({ code: 'ABC123', name: 'Caller One', registered: 2, arrived: 1 });
    });

    it('understands an imported list that has the invite code as its source', async () => {
      await db(`UPDATE event_participants SET source = 'XYZ789' WHERE event_id = $1 AND participant_id = (SELECT id FROM participants WHERE phone = '9200000003')`, [first.id]);
      const { sources } = await dashboard(first);
      expect(sources.map((x: any) => [x.key, x.registered])).toEqual([['cba-tasha', 3], ['__walk_in', 1]]);
      expect((await call(token, 'GET', `/events/${first.id}/participants?source=cba-tasha`)).body.total).toBe(3);
    });

    it('counts someone who came before as returning, never as a walk-in', async () => {
      // Gita attended on 7 February, so the next list leaves her out. She turns up anyway; so does someone new.
      expect(await names(second.id)).toEqual(['Hari', 'Jaya', 'Lata']);
      const lookup = async (phone: string) => (await call(null, 'POST', `/public/events/guntur/${second.slug}/lookup`, { phone })).body.state;
      expect(await lookup('9200000001')).toBe('returning');
      expect(await lookup('9000000004')).toBe('registered'); // registered for another city, never came: not "welcome back"
      expect((await checkIn('guntur', second.slug, 'Gita', '9200000001')).status).toBe(200);
      expect((await checkIn('guntur', second.slug, 'Naveen', '9200000007')).status).toBe(200);
      // The next sync doesn't turn her old registration into a booking for today.
      await send([], { reconcile: true });
      const dash = await dashboard(second);
      expect(dash.stats).toMatchObject({ walkIns: 1, cameAgain: 1, returning: 1, slotRegistered: 2, slotArrived: 0, arrived: 2 });
      expect(dash.sources.filter((x: any) => x.arrived).map((x: any) => x.source).sort()).toEqual(['Came again', 'Walk-in']);
      expect((await call(token, 'GET', `/events/${second.id}/participants?filter=walk_in`)).body.rows.map((r: any) => r.name)).toEqual(['Naveen']);
      expect((await call(token, 'GET', `/events/${second.id}/participants?filter=returning`)).body.rows.map((r: any) => r.name)).toEqual(['Gita']);
      const d = await get('/insights?city=guntur');
      expect(d.totals.again).toBe(1);
      expect(d.events.find((e: any) => e.id === second.id)).toMatchObject({ booked: 2, bookedCame: 0, cameAgain: 1, walkIns: 1, attended: 2 });
      // Credited to the caller who first brought her, on her second visit.
      expect((await get(`/attendees?status=returning&city=guntur`)).rows).toMatchObject([{ name: 'Gita', visit: 2, walkIn: false, code: 'ABC123', codeName: 'Caller One' }]);
    });

    it('lists someone who attended and registered again for the new date', async () => {
      await db(`UPDATE event_participants SET check_in_time = '2026-12-01T10:00:00+05:30' WHERE event_id = $1`, [first.id]);
      await send([coded('Indu', '9200000003', 'Guntur', feb14, 'XYZ789', { at: '12/25/2026 10:00:00' })]);
      expect(await names(second.id, 'indu')).toEqual(['Indu']);
      expect((await checkIn('guntur', second.slug, 'Indu', '9200000003')).status).toBe(200);
      const { stats } = await dashboard(second);
      expect(stats).toMatchObject({ slotRegistered: 3, slotArrived: 1, returning: 2, cameAgain: 1, walkIns: 1 });
    });

    it('shows a location admin only their own city, in every view', async () => {
      const all = await get('/insights', gunturAdmin);
      expect(all.cities.map((c: any) => c.city)).toEqual(['guntur']);
      expect(all.events.every((e: any) => e.location === 'Guntur')).toBe(true);
      expect((await get('/insights?city=hyderabad', gunturAdmin))).toMatchObject({ totals: { registered: 0, unregistered: 0 }, events: [], sources: [] });
      expect((await get('/attendees?city=hyderabad', gunturAdmin)).total).toBe(0);
      expect((await get('/people?city=hyderabad', gunturAdmin)).total).toBe(0);
      expect((await get('/attendees', gunturAdmin)).rows.every((r: any) => r.city === 'Guntur')).toBe(true);
    });

    it('repairs a date saved with its day and month swapped, once', async () => {
      const at = async () => (await db(`SELECT to_char(registered_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS d FROM registrations WHERE phone = '9200000008'`))[0].d;
      const store = (d: string) => db(`UPDATE registrations SET registered_at = $1::timestamptz WHERE phone = '9200000008'`, [`${d}T10:00:00+05:30`]);
      const rows = [coded('Omar', '9200000008', 'Guntur', 'Sunday, 13th December, 2026', 'ABC123', { at: '1/12/2026 10:00:00' })];
      await send(rows);
      expect(await at()).toBe('2026-12-01');
      for (const wrong of ['2026-01-12', '2026-12-20']) { // swapped, and after the slot itself
        await store(wrong);
        expect((await send(rows)).body.updated).toBe(1);
        expect(await at()).toBe('2026-12-01');
      }
      expect((await send(rows)).body).toMatchObject({ added: 0, updated: 0 });
      // An older row still never replaces a newer registration.
      await store('2026-12-05');
      await send(rows);
      expect(await at()).toBe('2026-12-05');
    });

    it('rates people only on events that took place, compares callers fairly and estimates the next date', async () => {
      const DAY = 86_400_000;
      const day = (offset: number) => new Date(Date.now() + 5.5 * 3_600_000 + offset * DAY).toISOString().slice(0, 10);
      const slot = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
        .replace(/^(\w+),? (\d+) (\w+) (\d+)$/, '$1, $2th $3, $4');
      const { id } = (await call(token, 'POST', '/platform/locations', { name: 'Vijayawada', city: 'Vijayawada', state: 'Andhra Pradesh' })).body;
      // Three past events of 20 people, 10 for each caller. 10, 5 and 15 of them came, the first caller's students first.
      const past = [[-28, 10, 1], [-21, 5, 5], [-14, 15, 12]];
      const phone = (e: number, i: number) => `93000${String(e * 100 + i).padStart(5, '0')}`;
      const booked = (e: number, count: number, offset: number, lead: number) => Array.from({ length: count }, (_, i) =>
        coded(`V${e} ${i}`, phone(e, i), 'Vijayawada', slot(day(offset)), i % 20 < 10 ? 'GOOD01' : 'POOR01', { at: `${day(offset - lead)}T10:00:00+05:30` }));
      await send([...past.flatMap(([offset, , lead], e) => booked(e, 20, offset, lead)), ...booked(7, 40, 7, 9), ...booked(8, 3, -35, 1)]);
      for (const [e, [offset, came]] of past.entries()) {
        const [ev] = await db(`INSERT INTO events (name, event_date, status, expected_students, location_id, slug) VALUES ($1, $2, 'completed', 20, $3, $1) RETURNING id`, [`vij-${e}`, day(offset), id]);
        // The desk recorded them all as walk-ins, though every one had registered.
        await db(`INSERT INTO event_participants (event_id, participant_id, registration_type, status) SELECT $1, id, 'walk_in', 'checked_in' FROM participants WHERE phone = ANY($2)`,
          [ev.id, Array.from({ length: came }, (_, i) => phone(e, i))]);
      }
      const d = await get('/insights?city=vijayawada');
      // The three people booked for a date without an event are registered, but neither came nor missed anything.
      expect(d.totals).toMatchObject({ registered: 103, due: 60, came: 30, missed: 30, attended: 30, upcoming: 40, attendedOther: 0 });
      expect(d.sources[0].codes.map((c: any) => [c.extra, c.verdict])).toEqual([[10, 'above'], [-10, 'below']]);
      expect(d.cities[0].weeks).toHaveLength(12);
      expect(d.sources[0].codes.map((c: any) => [c.code, c.due, c.came, c.expected])).toEqual([['GOOD01', 30, 25, 15], ['POOR01', 30, 5, 15]]);
      expect(d.lead).toEqual([{ bucket: 0, due: 20, came: 10 }, { bucket: 1, due: 20, came: 5 }, { bucket: 2, due: 20, came: 15 }]);
      expect(d.events.map((e: any) => [e.booked, e.bookedCame, e.walkIns])).toEqual([[20, 15, 0], [20, 5, 0], [20, 10, 0]]);
      // The list behind "missed" holds exactly the people the dashboard counts.
      expect((await get('/people?city=vijayawada&status=missed')).total).toBe(30);
      // One caller's own numbers are still measured against everyone at the same events.
      expect((await get('/insights?city=vijayawada&code=GOOD01')).sources[0]).toMatchObject({ due: 30, came: 25, expected: 15 });

      // ---- The dashboard: the dates ahead ----
      const dashboard = async (tok = token, query = '?city=vijayawada') => get(`/dashboard${query}`, tok);
      let page = await dashboard();
      expect(page.dates).toEqual([expect.objectContaining({ date: day(7), daysLeft: 7, eventId: null, booked: 40, seats: 0, forecast: null, ifStopped: 20 })]);
      expect(page.showUp).toEqual({ events: 3, booked: 60, came: 30 });

      // An event for that date, and one nobody has booked yet. A room that is switched off has no seats to offer.
      const events = [await createEvent('Vij soon', day(7), id), await createEvent('Vij empty', day(6), id)];
      for (const [name, capacity] of [['Hall', 100], ['Closed', 50]]) await call(token, 'POST', `/events/${events[0].id}/rooms`, { name, capacity });
      await db(`UPDATE rooms SET is_active = false WHERE name = 'Closed' AND event_id = $1`, [events[0].id]);
      page = await dashboard();
      expect(page.dates.map((x: any) => [x.date, x.eventId, x.booked, x.seats])).toEqual([[day(6), events[1].id, 0, 0], [day(7), events[0].id, 40, 100]]);
      expect(page.dates[1].forecast).toMatchObject({ events: 3, ratio: 0.5 });

      // Everyone counted here is in the list it opens.
      expect(page.dates[1].remind).toBe(40);
      expect((await get(`/people?city=vijayawada&status=remind&slot=${day(7)}`)).total).toBe(40);

      // Seven people booked a date that had no event; one has booked again since and is no longer waiting.
      await send([...booked(6, 7, -3, 2), coded('V6 0', phone(6, 0), 'Vijayawada', slot(day(7)), 'GOOD01', { at: `${day(-1)}T10:00:00+05:30` })]);
      expect((await dashboard()).unserved).toEqual([{ city: 'vijayawada', label: 'Vijayawada', date: day(-3), people: 6 }]);
      expect((await get(`/people?city=vijayawada&status=unserved&slot=${day(-3)}`)).total).toBe(6);

      // With a source, caller or date chosen only some of the bookings are counted, so nothing is said about the dates ahead.
      const one = await dashboard(token, '?city=vijayawada&code=GOOD01');
      expect([one.dates, one.unserved, one.cities.length]).toEqual([null, [], 1]);

      // Another city's admin sees none of it.
      const theirs = await dashboard(gunturAdmin, '');
      expect(theirs.cities.every((c: any) => c.city === 'guntur')).toBe(true);
      expect([...theirs.dates, ...theirs.unserved, ...theirs.events].every((x: any) => x.city === 'guntur')).toBe(true);
    });

    it('says where attendees come from, only from places it recognises and never for a handful of people', async () => {
      const [ev] = await db(`INSERT INTO events (name, event_date, status, expected_students, location_id, slug) VALUES ('Hyd areas', '2026-09-13', 'completed', 50, $1, 'hyd-areas') RETURNING id`, [hydId]);
      const places = [...Array(12).fill('kukatapally'), ...Array(9).fill('Tarnaka'), ...Array(3).fill('Hyderabad'), '12-3 behind the temple'];
      await db(`WITH p AS (INSERT INTO participants (name, phone, school_college, location) SELECT 'Area ' || i, '94000' || lpad(i::text, 5, '0'), 'X', place FROM unnest($2::text[]) WITH ORDINALITY AS u (place, i) RETURNING id)
        INSERT INTO event_participants (event_id, participant_id, registration_type, status) SELECT $1, id, 'walk_in', 'checked_in' FROM p`, [ev.id, places]);
      const { areas } = await get('/insights?city=hyderabad&slot=2026-09-13');
      expect(areas).toEqual([{ city: 'hyderabad', label: 'Hyderabad', attended: 25, known: 21, outside: 0,
        zones: [{ zone: 'Kukatpally & Miyapur', people: 12, areas: [{ area: 'Kukatpally', people: 12 }] }] }]);
    });
  });
});
