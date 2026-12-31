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
});
