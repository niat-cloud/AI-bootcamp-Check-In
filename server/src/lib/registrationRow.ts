import { cityKey, isCityName, resolveCity, type CityBook } from './cities.js';
import { classLabel } from './answers.js';
import { normalizePhone } from './phone.js';

/** Reading one registration, from a row of the Google Sheet or from the registration platform's own call. */

export const FIELDS = ['registeredAt', 'name', 'phone', 'college', 'city', 'address', 'standard', 'stream', 'slot',
  'source', 'medium', 'campaign', 'inviteCode', 'url', 'bootcampId'] as const;
export type Field = (typeof FIELDS)[number];
export type RawRegistration = Partial<Record<Field, string | number | null>>;

/** Sheet headings, most specific first: "School/College Location" is the city, not the college. */
const HEADINGS: [Field, RegExp][] = [
  ['registeredAt', /^(timestamp|registered)/],
  ['phone', /mobile|phone/],
  ['address', /address/],
  ['city', /location|^city/],
  ['college', /college|school/],
  ['name', /^(your |student |full )*name$/],
  ['standard', /^(standard|class)\b/],
  ['stream', /stream/],
  ['slot', /slot/],
  ['source', /source/],
  ['medium', /medium/],
  ['campaign', /campaign/],
  ['inviteCode', /invite/],
  ['url', /url|link/],
  ['bootcampId', /bootcamp ?id/],
];
const REQUIRED: { field: Field; label: string }[] = [
  { field: 'name', label: 'Your Name' }, { field: 'phone', label: 'Your Mobile Number' },
  { field: 'city', label: 'School/College Location' }, { field: 'slot', label: 'Slot' },
];

/** Where each field sits in the sheet, and which needed headings are missing. Columns can move freely. */
export function mapHeadings(headers: string[]) {
  const columns = new Map<Field, number>();
  const used = new Set<number>();
  const text = headers.map((h) => h.toLowerCase().replace(/\s+/g, ' ').trim());
  for (const [field, pattern] of HEADINGS) {
    const i = text.findIndex((h, n) => !used.has(n) && pattern.test(h));
    if (i === -1) continue;
    columns.set(field, i);
    used.add(i);
  }
  return { columns, missing: REQUIRED.filter((r) => !columns.has(r.field)).map((r) => r.label) };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = (n: number) => String(n).padStart(2, '0');
function isoDate(y: number, m: number, d: number): string | null {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
}

/** "Sunday, 3rd January, 2027" or "2027-01-03" → "2027-01-03". Anything else is no slot. */
export function parseSlot(raw: string): string | null {
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return isoDate(+iso[1], +iso[2], +iso[3]);
  const m = raw.match(/(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,}),?\s+(\d{4})/i);
  const month = m ? MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) : -1;
  return m && month >= 0 ? isoDate(+m[3], month + 1, +m[1]) : null;
}

/** People register up to three weeks ahead. Every row of the real sheet with only one possible date fits this. */
export const MAX_DAYS_AHEAD = 21;
const daysBefore = (date: string, slot: string) => (Date.parse(slot) - Date.parse(date)) / 86_400_000;

/**
 * The sheet's "12/31/2026 13:44:31" (Indian time) or an ISO time → an ISO time with its offset.
 * The sheet mixes month-first and day-first dates: "1/12/2026" is 1 December on a third of the rows it could
 * be. The slot settles it, since nobody registers after their slot or months ahead of it.
 */
export function parseTimestamp(raw: string, slot: string | null = null): string | null {
  const m = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (m) {
    const monthFirst = isoDate(+m[3], +m[1], +m[2]);
    const dayFirst = isoDate(+m[3], +m[2], +m[1]);
    const fits = (d: string | null) => d !== null && slot !== null && daysBefore(d, slot) >= 0 && daysBefore(d, slot) <= MAX_DAYS_AHEAD;
    const date = (!fits(monthFirst) && fits(dayFirst) ? dayFirst : monthFirst) ?? dayFirst;
    const [h, min, s] = [+(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)];
    return date && h < 24 && min < 60 && s < 60 ? `${date}T${pad(h)}:${pad(min)}:${pad(s)}+05:30` : null;
  }
  if (!/^\d{4}-\d{2}-\d{2}T/.test(raw)) return null;
  const t = new Date(raw);
  return Number.isNaN(t.getTime()) ? null : t.toISOString();
}

/** The date in India at that moment. */
const indianDate = (iso: string) => new Date(new Date(iso).getTime() + 330 * 60_000).toISOString().slice(0, 10);

/** "Studying Intermediate 2nd year / 12th standard" + "MPC / PCM (Maths Background)" → "Class 12 · PCM / MPC". */
export function classFrom(standard: string, stream: string): string | null {
  const grade = /12th|2nd year/i.test(standard) ? 'class_12' : /11th|1st year/i.test(standard) ? 'class_11' : null;
  const code = /\+ *cs/i.test(stream) ? 'pcm_cs' : /\+ *e\b/i.test(stream) ? 'pcm_e' : /\+ *s\b/i.test(stream) ? 'pcm_s'
    : /pcbm|pcmb/i.test(stream) ? 'pcmb' : /bipc|\bpcb\b/i.test(stream) ? 'biology' : /mpc|pcm/i.test(stream) ? 'maths'
      : /commerce/i.test(stream) ? 'commerce' : /arts/i.test(stream) ? 'arts' : null;
  return classLabel({ grade, stream: code, studyDetail: null });
}

export interface Registration {
  phone: string; name: string; college: string; city_raw: string; city: string | null;
  address: string | null; standard: string | null; stream: string | null; slot_date: string | null;
  source: string | null; medium: string | null; campaign: string | null; invite_code: string | null;
  url: string | null; bootcamp_id: string | null; registered_at: string | null;
  /** For the person's record: "Class 12 · PCM / MPC", and the area when they typed one instead of a city. */
  class_label: string | null; area: string | null;
}

/** A checked registration, or the reason it can't be used. */
export function readRegistration(raw: RawRegistration, book: CityBook): { ok: Registration } | { error: string } {
  const get = (f: Field, max = 200) => String(raw[f] ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  const name = get('name', 100);
  if (!name) return { error: 'Missing name' };
  const rawPhone = get('phone', 30);
  const phone = normalizePhone(rawPhone);
  if (!phone) return { error: rawPhone ? 'Invalid mobile number' : 'Missing mobile number' };
  const slot = parseSlot(get('slot'));
  const registeredAt = parseTimestamp(get('registeredAt'), slot);
  const cityRaw = get('city', 150);
  const city = resolveCity(cityRaw, slot, registeredAt && indianDate(registeredAt), book);
  const key = cityKey(cityRaw);
  return {
    ok: {
      phone, name, college: get('college'), city_raw: cityRaw, city,
      address: get('address') || null, standard: get('standard') || null, stream: get('stream') || null, slot_date: slot,
      source: get('source', 100) || null, medium: get('medium', 100) || null, campaign: get('campaign', 100) || null,
      invite_code: get('inviteCode', 60) || null, url: get('url', 1000) || null, bootcamp_id: get('bootcampId', 60) || null,
      registered_at: registeredAt,
      class_label: classFrom(get('standard'), get('stream')),
      area: key && !isCityName(key, book) ? cityRaw : null,
    },
  };
}
