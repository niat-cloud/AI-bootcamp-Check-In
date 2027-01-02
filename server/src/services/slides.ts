import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { pool, withTransaction, type Db } from '../db/pool.js';
import { AppError, badRequest, notFound } from '../lib/errors.js';
import { TZ } from './registrationInsights.js';

/**
 * An admin gives a room's WhatsApp group and feedback form links and presses "Generate slides". The room gets its
 * own copy of the master Google Slides deck with its QR codes and name, and at the end its winners. The server can't write to Google, so a small script inside the master deck
 * (integrations/google-slides) asks here what to do, does it, and reports back. What a room's slides should
 * show is worked out fresh each time; a fingerprint of it tells whether the slides are up to date.
 */

const RETRY_MINUTES = 10;
const JOBS_PER_CALL = 3;
const PENDING = 'To be announced';

interface Award { team: string | null; number: number | null; url: string }
interface DeckRow {
  roomId: number; room: string; isActive: boolean; activeChamp: string | null; whatsapp: string | null; feedback: string | null; requested: boolean;
  eventId: number; event: string; date: string; status: string; city: string | null; path: string | null;
  named: boolean; prefix: string; current: boolean;
  copyNo: number; deckId: string | null; version: string | null; triedVersion: string | null; justTried: boolean;
  problem: string | null; updatedAt: string | null;
  winner: Award | null; runnerUp: Award | null;
}
interface Connection { keyHash: string | null; masterId: string | null; masterName: string | null; site: string | null; lastSeenAt: string | null }

const awardSql = (award: string) => `(SELECT json_build_object('team', ps.team_name, 'number', t.team_number, 'url', ps.project_url)
  FROM project_submissions ps LEFT JOIN teams t ON t.id = ps.team_id WHERE ps.room_id = r.id AND ps.award = '${award}' LIMIT 1)`;

const deckRows = async (db: Db, where: string, params: unknown[]) => (await db.query<DeckRow>(
  `SELECT r.id AS "roomId", r.name AS room, r.is_active AS "isActive", r.active_champ AS "activeChamp",
     r.whatsapp_url AS whatsapp, r.feedback_url AS feedback, d.room_id IS NOT NULL AS requested,
     e.id AS "eventId", e.name AS event, e.event_date AS date, e.status, l.name AS city,
     CASE WHEN l.slug IS NOT NULL AND e.slug IS NOT NULL THEN '/' || l.slug || '/' || e.slug END AS path,
     NOT e.checkin_enabled AND e.submission_mode = 'team_name' AS named, e.team_name_prefix AS prefix,
     e.event_date >= (now() AT TIME ZONE '${TZ}')::date AS current,
     COALESCE(d.copy_no, 1) AS "copyNo", d.deck_id AS "deckId", d.version, d.tried_version AS "triedVersion",
     COALESCE(d.tried_at > now() - interval '${RETRY_MINUTES} minutes', false) AS "justTried", d.problem, d.updated_at AS "updatedAt",
     ${awardSql('winner')} AS winner, ${awardSql('runner_up')} AS "runnerUp"
   FROM rooms r JOIN events e ON e.id = r.event_id
   LEFT JOIN locations l ON l.id = e.location_id
   LEFT JOIN room_decks d ON d.room_id = r.id
   WHERE ${where} ORDER BY e.event_date, e.id, r.priority`, params)).rows;

const loadConnection = async (db: Db = pool): Promise<Connection> => (await db.query<Connection>(
  `SELECT key_hash AS "keyHash", master_id AS "masterId", master_name AS "masterName", site,
     last_seen_at AS "lastSeenAt" FROM slides_connection`)).rows[0]
  ?? { keyHash: null, masterId: null, masterName: null, site: null, lastSeenAt: null };

/** What the room's slides should show. `links` become QR codes. Until the winners are saved, their slides say so. */
function contentOf(row: DeckRow, connection: Connection) {
  const award = (a: Award | null) => {
    if (!a) return PENDING;
    if (row.named && a.team) return a.team;
    return [a.number === null ? null : `${row.prefix} ${a.number}`, a.team].filter(Boolean).join('\n') || PENDING;
  };
  const texts: Record<string, string> = {
    'room-name': `AI Bootcamp · ${row.room}`,
    'submission-label': `Submission QR\n${row.room}`,
    'active-champ': row.activeChamp ?? PENDING,
    'runner-up': award(row.runnerUp),
    'winner': award(row.winner),
    'runner-up-link': row.runnerUp?.url ?? 'Project link',
    'winner-link': row.winner?.url ?? 'Project link',
  };
  const links: Record<string, string> = {
    'whatsapp-qr': row.whatsapp!,
    'submission-qr': `${connection.site}${row.path}/project?room=${row.roomId}`,
    'feedback-qr': row.feedback!,
  };
  const version = crypto.createHash('sha256').update(JSON.stringify([texts, links])).digest('hex').slice(0, 16);
  return { texts, links, version };
}

/** Slides are made when an admin asks for them, and kept up to date until the end of the event's day. */
const wanted = (r: DeckRow) => r.requested && r.isActive && r.current && Boolean(r.whatsapp && r.feedback && r.path) && (r.status !== 'completed' || r.deckId !== null);

/** Black on white with the full quiet margin, because the slides behind it are dark. */
export const qrPng = (link: string) => QRCode.toBuffer(link, { type: 'png', width: 720, margin: 4, errorCorrectionLevel: 'M' });

// ---- The script inside the master deck ----

const hash = (key: string) => crypto.createHash('sha256').update(key).digest('hex');

export async function isSlidesKey(given: string): Promise<boolean> {
  const { keyHash } = await loadConnection();
  return Boolean(keyHash) && crypto.timingSafeEqual(Buffer.from(hash(given)), Buffer.from(keyHash!));
}

/** done: the slides show `version` now. A problem can come with it, when one part was not found in the deck. */
export interface DeckResult { roomId: number; copyNo: number; deckId?: string; version: string; done: boolean; problem?: string }
interface SyncInput { master: { id: string; name: string }; connect: boolean; now: boolean; results: DeckResult[] }

/** Saves what the script finished and answers with the next rooms to do. */
export async function syncSlides(v: SyncInput, site: string) {
  await withTransaction(async (client) => {
    const { rows: [known] } = await client.query('SELECT master_id FROM slides_connection WHERE id = 1 FOR UPDATE');
    const { rowCount: isCopy } = await client.query('SELECT 1 FROM room_decks WHERE deck_id = $1', [v.master.id]);
    if (isCopy) throw new AppError(409, 'ROOM_DECK', 'These are one room’s slides, not the master deck. Open the master deck and use its menu.');
    if (!v.connect && known?.master_id !== v.master.id) {
      throw new AppError(409, 'OTHER_MASTER', 'Another deck is connected now. Run Set up here if this one should be the master.');
    }
    await client.query(
      'UPDATE slides_connection SET master_id = $1, master_name = $2, site = $3, last_seen_at = now() WHERE id = 1',
      [v.master.id, v.master.name, site]);
    for (const r of v.results) await saveResult(client, r);
  });

  const connection = await loadConnection();
  const due = (await deckRows(pool, `e.event_date >= (now() AT TIME ZONE '${TZ}')::date AND r.is_active`, []))
    .filter(wanted).map((row) => ({ row, ...contentOf(row, connection) }))
    .filter(({ row, version }) => row.version !== version
      // After a failure wait a little, unless what should be shown has changed or someone pressed "Update now".
      && (v.now || row.triedVersion !== version || !row.justTried));
  const jobs = await Promise.all(due.slice(0, JOBS_PER_CALL).map(async ({ row, texts, links, version }) => ({
    roomId: row.roomId, copyNo: row.copyNo, deckId: row.deckId, version, texts,
    name: `${row.event} · ${row.date} · ${row.room}`,
    folder: [row.city, row.event, row.date].filter(Boolean).join(' · '),
    images: Object.fromEntries(await Promise.all(Object.entries(links).map(async ([k, link]) => [k, (await qrPng(link)).toString('base64')]))),
  })));
  return { jobs, left: due.length - jobs.length, nextCheckSeconds: secondsToNextCheck() };
}

async function saveResult(db: Db, r: DeckResult) {
  // An answer about a copy that was replaced meanwhile, or a room deleted meanwhile, changes nothing.
  const { rows: [room] } = await db.query<{ copyNo: number }>(
    'SELECT COALESCE(d.copy_no, 1) AS "copyNo" FROM rooms r LEFT JOIN room_decks d ON d.room_id = r.id WHERE r.id = $1', [r.roomId]);
  if (room?.copyNo !== r.copyNo) return;
  // A copy that exists but could not be filled is kept too, so the next try doesn't make a second one.
  await db.query(
    `INSERT INTO room_decks AS d (room_id, copy_no, deck_id, version, tried_version, tried_at, problem, updated_at)
     VALUES ($1, $2, $3, CASE WHEN $6 THEN $4 END, $4, now(), $5, CASE WHEN $6 THEN now() END)
     ON CONFLICT (room_id) DO UPDATE SET deck_id = COALESCE(EXCLUDED.deck_id, d.deck_id), version = COALESCE(EXCLUDED.version, d.version),
       tried_version = EXCLUDED.tried_version, tried_at = now(), problem = EXCLUDED.problem, updated_at = COALESCE(EXCLUDED.updated_at, d.updated_at)`,
    [r.roomId, r.copyNo, r.deckId ?? null, r.version, r.problem || null, r.done]);
}

/** Every minute in the daytime, otherwise every five: Google limits how long scripts may run per day. */
function secondsToNextCheck(): number {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hour12: false }).format());
  return hour >= 7 && hour < 22 ? 60 : 300;
}

// ---- The admin pages ----

const deckUrl = (id: string) => `https://docs.google.com/presentation/d/${id}/edit`;
/** Nothing heard for this long means the script stopped: it calls at least every five minutes. */
const isLive = (c: Connection) => c.lastSeenAt !== null && Date.now() - new Date(c.lastSeenAt).getTime() < 30 * 60_000;

export async function eventSlides(eventId: number) {
  const [connection, rows] = [await loadConnection(), await deckRows(pool, 'e.id = $1', [eventId])];
  const connected = Boolean(connection.keyHash && connection.masterId);
  return {
    connected,
    live: connected && isLive(connection),
    rooms: rows.filter((r) => r.isActive).map((r) => {
      const fresh = connected && wanted(r) && contentOf(r, connection).version === r.version;
      const failed = r.problem !== null && !fresh;
      return {
        id: r.roomId, name: r.room, whatsappUrl: r.whatsapp, feedbackUrl: r.feedback,
        deckUrl: r.deckId && deckUrl(r.deckId), updatedAt: r.updatedAt, problem: r.problem,
        state: !r.current || (r.status === 'completed' && !r.deckId) ? 'ended'
          : !r.path ? 'needs_location' : !r.requested ? 'not_generated' : !connected ? 'not_connected'
            : fresh ? 'ready' : failed ? 'problem' : r.deckId ? 'updating' : 'making',
      };
    }),
  };
}

/** Saves the room's two links and asks for its slides. Pressed again with other links, it updates the same slides. */
export async function generateSlides(eventId: number, roomId: number, v: { whatsappUrl: string; feedbackUrl: string }) {
  await withTransaction(async (client) => {
    const [row] = await deckRows(client, 'r.id = $1 AND e.id = $2', [roomId, eventId]);
    if (!row) throw notFound('Room');
    if (!row.current || (row.status === 'completed' && !row.deckId)) throw new AppError(409, 'EVENT_OVER', 'This event is over, so its slides can no longer be made or changed.');
    if (!row.path) throw badRequest('Choose the event’s location first. The submission QR code needs it.');
    await client.query('UPDATE rooms SET whatsapp_url = $2, feedback_url = $3, updated_at = now() WHERE id = $1', [roomId, v.whatsappUrl, v.feedbackUrl]);
    await client.query('INSERT INTO room_decks (room_id) VALUES ($1) ON CONFLICT (room_id) DO UPDATE SET tried_at = NULL', [roomId]);
  });
}

/** Forgets the room's slides, so the script makes a new copy of the master. The old file stays in Drive. */
export async function newCopy(eventId: number, roomId: number) {
  const { rowCount } = await pool.query(
    `UPDATE room_decks d SET copy_no = copy_no + 1, deck_id = NULL, version = NULL, tried_version = NULL, problem = NULL, updated_at = NULL
     FROM rooms r WHERE r.id = d.room_id AND r.id = $1 AND r.event_id = $2`, [roomId, eventId]);
  if (!rowCount) throw badRequest('This room has no slides yet.');
}

export async function slidesSettings() {
  const c = await loadConnection();
  const { rows: [{ decks }] } = await pool.query<{ decks: number }>('SELECT COUNT(*)::int AS decks FROM room_decks WHERE deck_id IS NOT NULL');
  return {
    hasKey: c.keyHash !== null, masterName: c.masterName, masterUrl: c.masterId && deckUrl(c.masterId),
    lastSeenAt: c.lastSeenAt, live: Boolean(c.keyHash) && isLive(c), decks,
  };
}

/** A new key for the master deck's script. Shown once; an older key stops working. */
export async function makeSlidesKey(): Promise<string> {
  const key = crypto.randomBytes(24).toString('base64url');
  await pool.query(
    'INSERT INTO slides_connection (id, key_hash) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET key_hash = EXCLUDED.key_hash', [hash(key)]);
  return key;
}
