/**
 * Invented registrations for the local demo, so the Registrations page has something to decide: about 2,000
 * made-up people in four cities, past events with attendance, and next Sunday still to fill. Same people every
 * time, on dates around today. No real name, number, source or caller is used here.
 */
import { pool } from '../server/src/db/pool.js';
import { ingest } from '../server/src/services/registrations.js';
import type { RawRegistration } from '../server/src/lib/registrationRow.js';

let state = 20_270_103;
/** A small seeded random generator (mulberry32). */
const random = () => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)];

const FIRST = ['Aarav', 'Bhavya', 'Charan', 'Divya', 'Eshan', 'Gauri', 'Harini', 'Ishan', 'Jahnavi', 'Karthik', 'Lahari', 'Manoj', 'Nithya', 'Pranav', 'Rohan', 'Sneha', 'Tejas', 'Varsha'];
const LAST = ['Demo', 'Sample', 'Example', 'Test'];
const COLLEGES = ['Lakeside Junior College', 'Hilltop College', 'Riverbank Junior College', 'Green Park PU College', 'City Model College', 'Sunrise Junior College'];
const AREAS: Record<string, string[]> = {
  Hyderabad: ['Kukatpally', 'Kukatpally', 'kukatapally', 'Miyapur', 'Madhapur', 'Manikonda', 'Tarnaka', 'ECIL', 'Dilsukhnagar', 'SR Nagar', 'Mehdipatnam', 'Alwal', 'Hyderabad', 'Hyderabad'],
  Bengaluru: ['Malleshwaram', 'Rajajinagar', 'Yelahanka', 'Jalahalli', 'Bengaluru', 'Bengaluru', 'Bengaluru'],
  Visakhapatnam: ['Visakhapatnam'],
};
/** How they were invited, how often, and how much likelier than usual their students are to come. */
const CREDIT = [
  { source: 'calls', inviteCode: 'TEAM01', weight: 22, pull: 1.5 }, { source: 'calls', inviteCode: 'TEAM02', weight: 20, pull: 1 },
  { source: 'calls', inviteCode: 'TEAM03', weight: 18, pull: 0.95 }, { source: 'calls', inviteCode: 'TEAM04', weight: 12, pull: 0.9 },
  { source: 'school visit', inviteCode: '', weight: 12, pull: 1 }, { source: 'website', inviteCode: '', weight: 6, pull: 1 },
  { source: 'instagram', inviteCode: '', weight: 10, pull: 0.3 },
];
const credit = () => {
  let at = random() * CREDIT.reduce((n, c) => n + c.weight, 0);
  return CREDIT.find((c) => (at -= c.weight) < 0) ?? CREDIT[0];
};

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

export async function seedRegistrations() {
  const today = Date.parse(`${new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())}T00:00:00Z`);
  // The coming Sunday, but at least two days away so that there is time to act.
  let sunday = today + ((7 - new Date(today).getUTCDay()) % 7) * DAY;
  if (sunday - today < 2 * DAY) sunday += 7 * DAY;
  const daysLeft = (sunday - today) / DAY;

  const cityId = async (name: string, stateName: string, slug: string) => (await pool.query(
    `INSERT INTO locations (name, city, state, slug) VALUES ($1, $1, $2, $3) ON CONFLICT (slug) DO UPDATE SET name = locations.name RETURNING id`, [name, stateName, slug])).rows[0].id as number;
  const ids: Record<string, number> = {
    Hyderabad: await cityId('Hyderabad', 'Telangana', 'hyderabad'), Bengaluru: await cityId('Bengaluru', 'Karnataka', 'bengaluru'),
    Visakhapatnam: await cityId('Visakhapatnam', 'Andhra Pradesh', 'visakhapatnam'),
  };

  /** weeks: from the coming Sunday. turnout null = no event was recorded, so nobody is known to have come. */
  const plan: { city: string; weeks: number; booked: number; seats: number | null; turnout: number | null }[] = [
    ...[[-12, 230, 100, 0.36], [-10, 260, 120, 0.4], [-8, 240, 120, 0.42], [-6, 280, 130, 0.38], [-4, 260, 130, 0.41], [-2, 220, 120, 0.39]]
      .map(([weeks, booked, seats, turnout]) => ({ city: 'Hyderabad', weeks, booked, seats, turnout })),
    ...[[-9, 110, 60, 0.27], [-6, 130, 60, 0.24], [-3, 120, 60, 0.28]].map(([weeks, booked, seats, turnout]) => ({ city: 'Bengaluru', weeks, booked, seats, turnout })),
    { city: 'Visakhapatnam', weeks: -5, booked: 80, seats: 60, turnout: 0.5 },
    { city: 'Hyderabad', weeks: -1, booked: 46, seats: null, turnout: null },
    { city: 'Hyderabad', weeks: 0, booked: 130, seats: 150, turnout: null },
    { city: 'Bengaluru', weeks: 0, booked: 9, seats: null, turnout: null },
    { city: 'Delhi', weeks: -4, booked: 26, seats: null, turnout: null },
  ];

  const rows: RawRegistration[] = [];
  const cameTo: { date: string; city: string; phones: string[] }[] = [];
  for (const p of plan) {
    const date = sunday + p.weeks * 7 * DAY;
    const phones: string[] = [];
    for (let i = 0; i < p.booked; i++) {
      // Most book in the last ten days; nobody can have booked a coming date after today.
      const ahead = Math.max(Math.floor(random() ** 1.6 * 14) + (random() < 0.9 ? 0 : 4), p.weeks === 0 ? daysLeft : 0);
      const phone = `6${String(100_000_000 + rows.length * 37).padStart(9, '0')}`;
      const by = credit();
      rows.push({
        name: `${pick(FIRST)} ${pick(LAST)}`, phone, college: pick(COLLEGES), city: p.city, slot: iso(date),
        standard: 'Studying Intermediate 2nd year / 12th standard', stream: 'MPC / PCM (Maths Background)',
        source: by.source, inviteCode: by.inviteCode, registeredAt: `${iso(date - ahead * DAY)}T${String(9 + Math.floor(random() * 10)).padStart(2, '0')}:15:00+05:30`,
      });
      if (p.turnout && random() < p.turnout * by.pull * (ahead <= 2 ? 1.25 : ahead > 7 ? 0.8 : 1)) phones.push(phone);
    }
    if (p.turnout) cameTo.push({ date: iso(date), city: p.city, phones });
  }
  for (let from = 0; from < rows.length; from += 1000) await ingest(rows.slice(from, from + 1000).map((data, i) => ({ row: from + i + 2, data })), 'sheet');
  await pool.query(`UPDATE invite_codes SET person_name = CASE code WHEN 'TEAM01' THEN 'Caller One' WHEN 'TEAM02' THEN 'Caller Two' END WHERE code IN ('TEAM01', 'TEAM02')`);

  for (const p of plan) {
    if (p.seats === null) continue;
    const date = iso(sunday + p.weeks * 7 * DAY);
    const { rows: [event] } = await pool.query(
      `INSERT INTO events (name, event_date, event_time, expected_students, location_id, slug, status, auto_registrations)
       VALUES ($1, $2, '10:00', $3, $4, $5, $6, $7) RETURNING id`,
      [`${p.city} bootcamp`, date, p.seats, ids[p.city], `bootcamp-${date}`, p.turnout ? 'completed' : 'draft', !p.turnout]);
    await pool.query(`INSERT INTO rooms (event_id, name, capacity, priority) VALUES ($1, 'Main hall', $2, 1)`, [event.id, p.seats]);
    const came = cameTo.find((c) => c.city === p.city && c.date === date);
    if (!came) continue;
    // Their area is what they typed at check-in. A few people walk in who never registered.
    const walkIns = Array.from({ length: Math.round(came.phones.length * 0.06) }, (_, i) => `7${String(event.id).padStart(4, '0')}${String(i).padStart(5, '0')}`);
    await pool.query(
      `INSERT INTO participants (name, phone, school_college) SELECT 'Walk-in Demo', phone, 'Hilltop College' FROM unnest($1::text[]) AS phone ON CONFLICT (phone) DO NOTHING`, [walkIns]);
    const everyone = [...came.phones, ...walkIns];
    await pool.query(`UPDATE participants p SET location = x.area FROM unnest($1::text[], $2::text[]) AS x (phone, area) WHERE p.phone = x.phone`, [everyone, everyone.map(() => pick(AREAS[p.city]))]);
    await pool.query(
      `INSERT INTO event_participants (event_id, participant_id, registration_type, status, check_in_time)
       SELECT $1, id, CASE WHEN phone = ANY($3) THEN 'walk_in' ELSE 'existing' END, 'checked_in', ($4 || 'T10:20:00+05:30')::timestamptz FROM participants WHERE phone = ANY($2)`,
      [event.id, everyone, walkIns, date]);
  }
  console.log(`Demo registrations ready: ${rows.length} invented people in 4 cities, and an event on ${iso(sunday)} to fill.`);
}
