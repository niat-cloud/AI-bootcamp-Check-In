import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { audit } from '../lib/audit.js';
import { requireSuperAdmin } from '../lib/auth.js';
import { AppError } from '../lib/errors.js';
import { feedbackLink, whatsappLink } from '../lib/links.js';
import { clientIp, rateLimiter } from '../lib/rateLimit.js';
import { eventSlides, generateSlides, isSlidesKey, makeSlidesKey, newCopy, slidesSettings, syncSlides } from '../services/slides.js';

// ---- The script inside the master deck, by key ----

/** Mounted at /api/slides. The key gives what goes on the slides (room names, links, winners) and nothing else. */
export const slidesSyncRouter = Router();

const wrongKey = rateLimiter('wrong slides keys', 20, 10 * 60 * 1000);
const requireSlidesKey: RequestHandler = async (req, _res, next) => {
  if (!await isSlidesKey(req.headers.authorization?.replace(/^Bearer /, '').trim() ?? '')) {
    wrongKey(clientIp(req));
    throw new AppError(401, 'WRONG_SLIDES_KEY', 'The slides key is not correct. Make a new one on the Classroom slides page and run Set up again.');
  }
  next();
};

const driveId = z.string().regex(/^[\w-]{10,200}$/);
const syncInput = z.object({
  master: z.object({ id: driveId, name: z.string().max(300) }),
  connect: z.boolean().default(false),
  now: z.boolean().default(false),
  results: z.array(z.object({
    roomId: z.number().int(), copyNo: z.number().int(), deckId: driveId.optional(), version: z.string().max(40),
    done: z.boolean(), problem: z.string().max(600).optional(),
  }).refine((r) => !r.done || r.deckId, 'Finished slides need their deckId')).max(20).default([]),
});

slidesSyncRouter.post('/sync', requireSlidesKey, async (req, res) => {
  const host = req.headers.host ?? '';
  const site = `${/^(localhost|127\.0\.0\.1)(:|$)/.test(host) ? 'http' : 'https'}://${host}`;
  res.json(await syncSlides(syncInput.parse(req.body), site));
});

// ---- One event's rooms and their slides (/api/events/:id) ----

export const eventSlidesRouter = Router({ mergeParams: true });
const eventIdOf = (req: Request) => Number((req.params as Record<string, string>).id);

eventSlidesRouter.get('/slides', async (req, res) => {
  res.json(await eventSlides(eventIdOf(req)));
});

const generateInput = z.object({
  whatsappUrl: whatsappLink.transform((link, ctx) => {
    if (link) return link;
    ctx.addIssue({ code: 'custom', message: 'Add the WhatsApp group link.' });
    return z.NEVER;
  }),
  feedbackUrl: feedbackLink,
});

eventSlidesRouter.post('/rooms/:roomId/slides', async (req, res) => {
  const v = generateInput.parse(req.body);
  await generateSlides(eventIdOf(req), Number(req.params.roomId), v);
  await audit(req, 'room.slides', { eventId: eventIdOf(req), target: `room:${req.params.roomId}`, details: v });
  res.json({ ok: true });
});

eventSlidesRouter.post('/rooms/:roomId/slides/new-copy', async (req, res) => {
  await newCopy(eventIdOf(req), Number(req.params.roomId));
  await audit(req, 'room.slides.new_copy', { eventId: eventIdOf(req), target: `room:${req.params.roomId}` });
  res.json({ ok: true });
});

// ---- The connection to Google Slides (/api/platform/slides), for super admins ----

export const slidesSettingsRouter = Router();
slidesSettingsRouter.use(requireSuperAdmin);

slidesSettingsRouter.get('/', async (_req, res) => {
  res.json(await slidesSettings());
});

slidesSettingsRouter.post('/key', async (req, res) => {
  const key = await makeSlidesKey();
  await audit(req, 'slides.key');
  res.status(201).json({ key });
});
