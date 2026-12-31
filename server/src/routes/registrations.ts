import crypto from 'node:crypto';
import { Router, type Request, type RequestHandler } from 'express';
import * as XLSX from 'xlsx';
import { z } from 'zod';
import { audit } from '../lib/audit.js';
import { adminOf, isSuper, requireSuperAdmin } from '../lib/auth.js';
import { AppError } from '../lib/errors.js';
import { clientIp, rateLimiter } from '../lib/rateLimit.js';
import { FIELDS, mapHeadings, type RawRegistration } from '../lib/registrationRow.js';
import {
  assignCity, citiesOf, eventListStatus, ingest, listRegistrations, registrationsOverview, setEventList,
} from '../services/registrations.js';

// ---- Receiving: the Google Sheet's script, or the registration platform itself ----

/** Mounted at /api/registrations. The key only lets a caller add registrations; nothing here can read them. */
export const registrationSyncRouter = Router();

const wrongKey = rateLimiter('wrong sync keys', 20, 10 * 60 * 1000);
const digest = (s: string) => crypto.createHash('sha256').update(s).digest();

const requireSyncKey: RequestHandler = (req, _res, next) => {
  const expected = process.env.REGISTRATION_SYNC_KEY?.trim() ?? '';
  if (expected.length < 24) {
    throw new AppError(503, 'SYNC_NOT_CONFIGURED', 'Set REGISTRATION_SYNC_KEY (at least 24 characters) on the server first.');
  }
  const given = req.headers.authorization?.replace(/^Bearer /, '').trim() ?? '';
  if (!crypto.timingSafeEqual(digest(given), digest(expected))) {
    wrongKey(clientIp(req));
    throw new AppError(401, 'WRONG_SYNC_KEY', 'The sync key is not correct.');
  }
  next();
};

const cell = z.union([z.string(), z.number()]).nullish();
const MAX_ROWS = 1000;
/** From the sheet: its heading row and its rows exactly as shown. */
const sheetInput = z.object({
  headers: z.array(z.string()).min(1).max(100),
  rows: z.array(z.array(cell).max(100)).max(MAX_ROWS),
  firstRow: z.number().int().min(2).default(2),
  /** The last batch of a full send: also refresh every open event's list. */
  reconcile: z.boolean().default(false),
});
/** From the registration platform: one or more registrations by field name. */
const platformInput = z.object({
  registrations: z.array(z.object(Object.fromEntries(FIELDS.map((f) => [f, cell])) as Record<string, typeof cell>)).min(1).max(MAX_ROWS),
});

registrationSyncRouter.post('/sync', requireSyncKey, async (req, res) => {
  if (req.body?.registrations) {
    const { registrations } = platformInput.parse(req.body);
    return res.json(await ingest(registrations.map((data, i) => ({ row: i + 1, data: data as RawRegistration })), 'platform'));
  }
  const v = sheetInput.parse(req.body);
  const { columns, missing } = mapHeadings(v.headers);
  if (missing.length) {
    throw new AppError(400, 'SHEET_COLUMNS', `The sheet is missing: ${missing.join(', ')}. Put the headings back in row 1 and try again.`);
  }
  const rows = v.rows
    .map((cells, i) => ({ row: v.firstRow + i, data: Object.fromEntries([...columns].map(([f, c]) => [f, cells[c]])) as RawRegistration }))
    .filter((r) => r.data.name || r.data.phone); // blank lines in the sheet
  res.json(await ingest(rows, 'sheet', v.reconcile));
});

// ---- The Registrations page (/api/platform/registrations): each admin sees their own cities ----

export const registrationsRouter = Router();

const scopeOf = (req: Request) => {
  const user = adminOf(req);
  return citiesOf(isSuper(user) ? null : user.locationIds);
};
const text = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 100) : '') || undefined;
const listQuery = (req: Request) => ({ city: text(req.query.city), slot: text(req.query.slot), status: text(req.query.status), q: text(req.query.q) });

registrationsRouter.get('/', async (req, res) => {
  res.json({ ...await registrationsOverview(await scopeOf(req)), configured: (process.env.REGISTRATION_SYNC_KEY?.trim().length ?? 0) >= 24 });
});

registrationsRouter.get('/people', async (req, res) => {
  res.json(await listRegistrations(await scopeOf(req), listQuery(req), 200));
});

/** Sign-ups are typed by the public: a cell starting with = + - @ would run as a formula in Excel. */
const safeCell = (v: string | null | undefined) => (v && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v ?? '');

registrationsRouter.get('/export', async (req, res) => {
  const query = listQuery(req);
  const { rows } = await listRegistrations(await scopeOf(req), query, null);
  const when = new Intl.DateTimeFormat('en-IN', { timeZone: process.env.EVENT_TIMEZONE || 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
  const header = ['Name', 'Phone', 'City', 'Slot Booked', 'Attended', 'School/College', 'Standard', 'Stream', 'Source', 'Times Registered', 'Registered At'];
  const sheet = XLSX.utils.json_to_sheet(rows.map((r) => ({
    Name: safeCell(r.name), Phone: r.phone, City: r.city, 'Slot Booked': r.slot ?? '', Attended: r.attended ? 'Yes' : 'No',
    'School/College': safeCell(r.college), Standard: safeCell(r.standard), Stream: safeCell(r.stream), Source: safeCell(r.source),
    'Times Registered': r.bookings, 'Registered At': r.registeredAt ? when.format(r.registeredAt) : '',
  })), { header });
  await audit(req, 'registrations.export', { details: { ...query, count: rows.length } });
  const name = ['registrations', query.city, query.slot, query.status].filter(Boolean).join('-').replace(/[^\w-]+/g, '_');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
  res.send('\uFEFF' + XLSX.utils.sheet_to_csv(sheet));
});

registrationsRouter.post('/assign-city', requireSuperAdmin, async (req, res) => {
  const v = z.object({ text: z.string().max(150), city: z.string().trim().min(2).max(80) }).parse(req.body);
  const result = await assignCity(v.text, v.city, adminOf(req).email);
  await audit(req, 'registrations.assign_city', { target: v.text, details: { city: v.city, ...result } });
  res.json(result);
});

// ---- One event's automatic list (/api/events/:id/registrations) ----

export const eventRegistrationsRouter = Router({ mergeParams: true });
const eventIdOf = (req: Request) => Number((req.params as Record<string, string>).id);

eventRegistrationsRouter.get('/registrations', async (req, res) => {
  res.json(await eventListStatus(eventIdOf(req)));
});

eventRegistrationsRouter.post('/registrations', async (req, res) => {
  const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
  const result = await setEventList(eventIdOf(req), enabled);
  await audit(req, 'event.auto_registrations', { eventId: eventIdOf(req), details: { enabled, ...result } });
  res.json({ ...result, ...await eventListStatus(eventIdOf(req)) });
});
