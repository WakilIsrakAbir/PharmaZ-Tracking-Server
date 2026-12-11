import { randomInt } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';

import { env } from './config.js';

// ---------------------------------------------------------------------------
// Names used across the API. Keep in sync with client/src/lib/constants.js.
// ---------------------------------------------------------------------------
export const ROLES = ['admin', 'marketing', 'support'];
export const STATUSES = ['account_creation', 'demo', 'ongoing', 'setup', 'implementation', 'support'];   // the onboarding steps, in order
export const STATUS_MESSAGE = 'Status must be Account Creation, Demo, Ongoing, Setup, Implementation or Support.';
export const PHARMACY_TYPES = ['single', 'chain'];

// The support team's call log (routes/supportCalls.js)
export const CALLER_TYPES = ['doctor', 'pharmacy'];   // who called
export const CALL_STATUSES = ['open', 'resolved'];
export const CALL_STATUS_MESSAGE = 'Status must be Open or Resolved.';
export const CALL_SOURCES = ['call', 'visit'];        // logged in the call log, or by a Support update after a visit

// ---------------------------------------------------------------------------
// Days in Dhaka time (visits are planned by the calendar day in Bangladesh)
// ---------------------------------------------------------------------------
const dhakaDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka', year: 'numeric', month: '2-digit', day: '2-digit' });

// The calendar day of a moment, in Dhaka: dhakaDay(new Date()) → "2026-10-27"
export const dhakaDay = (date = new Date()) => dhakaDate.format(date);

// The moment a Dhaka day starts: startOfDhakaDay('2026-10-27') → 2026-10-26T18:00:00.000Z
export const startOfDhakaDay = (day) => new Date(`${day}T00:00:00+06:00`);
export const DAYS = ['sat', 'sun', 'mon', 'tue', 'wed', 'thu', 'fri'];

// A visit can say when it ends (optional): later than its start, on the same day in Dhaka.
// What is wrong with an end time, or null when it is fine (or not given).
export function visitEndProblem(start, end) {
  if (!end) return null;
  if (end <= start || dhakaDay(end) !== dhakaDay(start)) return 'The end time must be later than the start time, on the same day.';
  return null;
}

// ---------------------------------------------------------------------------
// Passwords
// ---------------------------------------------------------------------------
const ROUNDS = 12;
export const hashPassword = (plain) => bcrypt.hash(plain, ROUNDS);

// When there is no account, still spend the time of a real check,
// so a wrong email can't be told apart from a wrong password.
let fallbackHash;
export async function verifyPassword(plain, hash) {
  if (!hash) {
    fallbackHash ??= await bcrypt.hash('no-account-placeholder-1', ROUNDS);
    await bcrypt.compare(plain, fallbackHash);
    return false;
  }
  return bcrypt.compare(plain, hash);
}

const WORDS = [
  'Amber', 'Basil', 'Breeze', 'Cedar', 'Cloud', 'Cocoa', 'Coral', 'Dawn', 'Delta', 'Ember', 'Falcon', 'Fern',
  'Garden', 'Glow', 'Harbor', 'Hazel', 'Island', 'Ivory', 'Jasmine', 'Juniper', 'Kite', 'Lemon', 'Lily', 'Lotus',
  'Mango', 'Maple', 'Meadow', 'Moss', 'Nectar', 'Nova', 'Olive', 'Orchid', 'Pebble', 'Pine', 'Quartz', 'Rain',
  'River', 'Robin', 'Saffron', 'Sky', 'Sunny', 'Teal', 'Tiger', 'Tulip', 'Velvet', 'Wave', 'Willow', 'Zest',
];

// A temporary password that is easy to read out or send on WhatsApp, e.g. "Mango-4821-River".
export function generateTemporaryPassword() {
  const word = () => WORDS[randomInt(WORDS.length)];
  return `${word()}-${String(randomInt(10_000)).padStart(4, '0')}-${word()}`;
}

// ---------------------------------------------------------------------------
// Sign-in sessions: a signed token in an httpOnly cookie
// ---------------------------------------------------------------------------
export const SESSION_COOKIE = 'pz_session';

// Bumping user.sessionVersion makes every older token stop working.
export function createSessionToken(user) {
  return jwt.sign({ sub: user.id, v: user.sessionVersion }, env.JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: `${env.SESSION_DAYS}d`,
  });
}

export function readSessionToken(token) {
  try {
    return jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] });
  } catch {
    return null;
  }
}

// Host-only, httpOnly cookie: the browser sends it, page scripts can't read it.
export const sessionCookieOptions = {
  httpOnly: true,
  sameSite: 'lax',
  secure: env.isProduction,
  path: '/',
  maxAge: env.SESSION_DAYS * 24 * 60 * 60 * 1000,
};

// ---------------------------------------------------------------------------
// Phone numbers: Bangladesh mobiles (+8801XXXXXXXXX) or international numbers
// ---------------------------------------------------------------------------
const BD_MOBILE = /^\+8801[3-9]\d{8}$/;
const INTL_PHONE = /^\+[1-9]\d{6,14}$/;

// Accepts 01711234567, 8801711234567, +880 1711-234567, or international (+1..., +63...)
function normalizePhone(input) {
  let value = String(input ?? '').replace(/[\s\-().]/g, '');
  if (!value) return null;
  if (value.startsWith('00')) value = `+${value.slice(2)}`;
  if (value.startsWith('01')) value = `+88${value}`;
  else if (value.startsWith('880')) value = `+${value}`;
  if (BD_MOBILE.test(value)) return value;
  if (value.startsWith('+') && INTL_PHONE.test(value)) return value;
  if (/^\d{7,15}$/.test(value)) {
    const withPlus = `+${value}`;
    if (INTL_PHONE.test(withPlus)) return withPlus;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Validation rules shared by the routes (zod). Messages are shown to people as they are.
// ---------------------------------------------------------------------------
export const emailField = z
  .string({ error: 'Please enter an email address.' })
  .trim()
  .toLowerCase()
  .pipe(z.email('Please enter a valid email address.'));

// Any password is fine; it just can't be empty. (bcrypt only reads the first 72 characters.)
export const passwordField = z
  .string({ error: 'Please enter a password.' })
  .min(1, 'Please enter a password.')
  .max(72, 'Use 72 characters or fewer.');

export const personName = z
  .string({ error: 'Please enter a name.' })
  .trim()
  .min(2, 'Name should be at least 2 characters.')
  .max(80, 'Name should be 80 characters or fewer.');

export const phoneField = z
  .string({ error: 'Please enter a phone number.' })
  .trim()
  .min(1, 'Please enter a phone number.')
  .transform((value, ctx) => {
    const normalized = normalizePhone(value);
    if (!normalized) {
      ctx.addIssue({ code: 'custom', message: 'Phone number should look like 01711-234567.' });
      return z.NEVER;
    }
    return normalized;
  });

export const optionalPhone = z
  .preprocess((value) => (value === '' || value === undefined ? null : value), z.string().trim().nullable())
  .transform((value, ctx) => {
    if (!value) return null;
    const normalized = normalizePhone(value);
    if (!normalized) {
      ctx.addIssue({ code: 'custom', message: 'Please enter a valid phone number, e.g. 01711-234567 or +1234567890.' });
      return z.NEVER;
    }
    return normalized;
  });

export const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'That ID is not valid.');

// A required line of text, e.g. requiredText('Please enter the pharmacy name.')
export const requiredText = (message, max = 120) =>
  z.string({ error: message }).trim().min(2, message).max(max, `Use ${max} characters or fewer.`);

// An optional line of text: missing or null becomes "".
export const optionalText = (max = 120) =>
  z.preprocess((value) => value ?? '', z.string({ error: 'Please enter text.' }).trim().max(max, `Use ${max} characters or fewer.`));

export const optionalEmail = optionalText(120)
  .pipe(z.string().toLowerCase())
  .refine((value) => value === '' || z.email().safeParse(value).success, 'Please enter a valid email address.');

// "17:00" (24-hour) or "" when not given.
export const optionalTime = optionalText(5).refine(
  (value) => value === '' || /^([01]\d|2[0-3]):[0-5]\d$/.test(value),
  'Use a time like 17:00.',
);

// An amount in taka: a whole number, or null when not given.
export const optionalTaka = z.preprocess(
  (value) => (value === '' || value === undefined ? null : value),
  z.coerce.number({ error: 'Please enter an amount in taka.' }).int('Use a whole number of taka.').min(0).max(1_000_000).nullable(),
);

// A day as "2026-10-27" (a Dhaka day, see dhakaDay above).
export const dayField = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a day like 2026-10-27.');

// ---------------------------------------------------------------------------
// Lists: search and pages (the doctor, pharmacy and team lists)
// ---------------------------------------------------------------------------
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A MongoDB filter that finds `search` in the text fields word by word: every word must be in one of
// the fields, in any order ("ahmed tanvir" and "md mashiur" find "Dr. Tanvir Ahmed" and "Dr. Md. Mashiur
// Rahman"). A phone number is found by its digits ("01711" finds +8801711…). Case doesn't matter.
// An empty search matches everything.
export function searchFilter(search, fields) {
  const words = (search ?? '').split(/\s+/).filter(Boolean).slice(0, 8);
  if (words.length === 0) return {};
  const eachWord = words.map((word) => {
    const pattern = new RegExp(escapeRegex(word), 'i');
    return { $or: fields.map((field) => ({ [field]: pattern })) };
  });
  const byText = eachWord.length === 1 ? eachWord[0] : { $and: eachWord };
  const digits = search.replace(/\D/g, '').replace(/^0/, '');
  if (digits.length < 3) return byText;
  return { $or: [byText, { phone: new RegExp(digits) }] };
}

// A MongoDB filter for a date field between two Dhaka days, both included (either may be left out):
// dayRange('visitDate', '2026-10-01', '2026-10-31'). Dhaka has no daylight saving, so a day is always 24 hours.
export function dayRange(field, from, to) {
  if (!from && !to) return {};
  const range = {};
  if (from) range.$gte = startOfDhakaDay(from);
  if (to) range.$lt = new Date(startOfDhakaDay(to).getTime() + 24 * 60 * 60 * 1000);
  return { [field]: range };
}

// Every list comes in pages: ?page=2&limit=20. Twenty per page unless asked, at most a hundred.
export const pageQuery = {
  page: z.coerce.number({ error: 'Page must be a number.' }).int('Page must be a whole number.').min(1, 'Page must be 1 or more.').default(1),
  limit: z.coerce
    .number({ error: 'Limit must be a number.' })
    .int('Limit must be a whole number.')
    .min(1, 'Limit must be 1 or more.')
    .max(100, 'Ask for 100 per page or fewer.')
    .default(20),
};

// What a list says about its pages, next to the data: { page, limit, total, pages }.
export const pageMeta = ({ page, limit }, total) => ({ page, limit, total, pages: Math.ceil(total / limit) });
