'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const zlib = require('node:zlib');

// ---------------------------------------------------------------- config
(function loadEnv() {
  const p = path.join(__dirname, '.env');
  if (!fs.existsSync(p)) return;
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
})();
const env = (k, d = '') => (process.env[k] === undefined || process.env[k] === '' ? d : process.env[k]);
const CFG = {
  siteName: env('SITE_NAME', 'BLDGDESK'),
  tagline: env('SITE_TAGLINE', 'Off-market buildings, on one desk'),
  baseUrl: env('BASE_URL', 'http://localhost:3000').replace(/\/$/, ''),
  port: Number(env('PORT', '3000')),
  prod: env('NODE_ENV') === 'production',
  dataDir: path.resolve(__dirname, env('DATA_DIR', './data')),
  trustProxy: env('TRUST_PROXY', '0') === '1',
  contactRequiresPro: env('CONTACT_REQUIRES_PRO', '1') === '1',
  proPriceLabel: env('PRO_PRICE_LABEL', '$29.99 / month'), contactEmail: env('CONTACT_EMAIL'),
  stripeKey: env('STRIPE_SECRET_KEY'), stripePrice: env('STRIPE_PRICE_ID'),
  stripeWebhookSecret: env('STRIPE_WEBHOOK_SECRET'), stripeTrialDays: Number(env('STRIPE_TRIAL_DAYS', '0')),
  autoNews: env('AUTO_NEWS', '1') !== '0', newsLoanMin: Number(env('NEWS_MIN_LOAN', '10000000')) || 10000000, newsMinPrice: Number(env('NEWS_MIN_PRICE', '2000000')) || 2000000,
  dealEmails: env('DEAL_EMAILS', '1') !== '0', mailingAddress: env('MAILING_ADDRESS'),
  resendKey: env('RESEND_API_KEY'), emailFrom: env('EMAIL_FROM', 'BLDGDESK <deals@bldgdesk.com>'),
  earlyHours: Number(env('EARLY_ACCESS_HOURS', '24')), listingDays: Number(env('LISTING_DAYS', '45')),
  freeBoxes: Number(env('FREE_BUY_BOXES', '3')),
  nycData: env('NYC_DATA', '1') === '1', nycFreeReports: Number(env('NYC_FREE_REPORTS', '5')), nycCacheHours: Number(env('NYC_CACHE_HOURS', '24')),
};
// Email confirmation is enforced once an email provider is configured (override with REQUIRE_VERIFIED_EMAIL=0 or 1).
CFG.proxyHops = Math.max(1, Number(env('TRUSTED_PROXY_HOPS', '1')));
CFG.secureCookie = CFG.prod || CFG.baseUrl.startsWith('https:');
CFG.googleId = env('GOOGLE_CLIENT_ID'); CFG.googleSecret = env('GOOGLE_CLIENT_SECRET');
CFG.requireVerified = env('REQUIRE_VERIFIED_EMAIL', CFG.resendKey ? '1' : '0') === '1';
// Whether an address must be confirmed before deal alerts, the weekly email and notices are sent to it. Off: people forget to confirm
// and then hear nothing. Signing a confidentiality agreement and listing a deal still wait for a confirmed email (REQUIRE_VERIFIED_EMAIL).
CFG.confirmForEmail = CFG.requireVerified && env('CONFIRM_BEFORE_EMAILS', '0') === '1';
const LISTING_TERMS_VERSION = '2026-12.2';
const NDA_VERSION = '2026-12.2';
const ASSET_TYPES = ['Multifamily', 'Mixed-use', 'Retail', 'Office', 'Industrial', 'Hospitality', 'Self-storage', 'Land / development', 'Single-family portfolio', 'Other'];
const DEAL_TYPES = { direct: 'Direct to owner', broker: 'Broker represented', fsbo: 'For sale by owner' };
const STATES = 'AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ');
const STATE_NAMES = { alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT', delaware: 'DE', 'district of columbia': 'DC', 'washington dc': 'DC', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY' };
const PHOTO_MIME = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const DOC_MIME = {
  'application/pdf': 'pdf', 'text/csv': 'csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx', 'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};
const MAX_FILE = 25 * 1024 * 1024, MAX_PHOTOS = 12, MAX_DOCS = 15, MAX_OWNER_BYTES = 750 * 1024 * 1024, MAX_OPEN_DEALS = 40;

const db = require('./db').open(CFG.dataDir);
const nyc = require('./nyc');
const qr = require('./qr.js');
const analyst = require('./analyst.js');
const wa = require('./whatsapp.js');
const LOAN_TYPES = ['Acquisition', 'Refinance', 'Bridge', 'Construction', 'Mezzanine or preferred equity'];
const stmts = new Map();
const q = (sql) => stmts.get(sql) || (stmts.set(sql, db.prepare(sql)), stmts.get(sql));

// ---------------------------------------------------------------- helpers
class HttpError extends Error { constructor(status, msg, extra) { super(msg); this.status = status; this.extra = extra; } }
const bad = (msg, status = 400, extra) => { throw new HttpError(status, msg, extra); };
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${crypto.scryptSync(pw, salt, 64).toString('hex')}`;
}
function checkPassword(pw, stored) {
  const [, salt, hash] = String(stored).split('$');
  if (!salt || !hash) return false;
  const a = crypto.scryptSync(pw, Buffer.from(salt, 'hex'), 64), b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const scrypt = require('node:util').promisify(crypto.scrypt);
async function hashPasswordAsync(pw) {
  const salt = crypto.randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${(await scrypt(pw, salt, 64)).toString('hex')}`;
}
const DUMMY_HASH = hashPassword(crypto.randomBytes(8).toString('hex'));
async function checkPasswordAsync(pw, stored) {
  const [, salt, hash] = String(stored || DUMMY_HASH).split('$');
  if (!salt || !hash) return false;
  const a = await scrypt(pw, Buffer.from(salt, 'hex'), 64), b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
// Behind a proxy the right-most forwarded address is the one the proxy saw; anything to its left is supplied by the client.
function clientIp(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((v) => v.trim()).filter(Boolean);
  if (CFG.trustProxy && xff.length) return xff[Math.max(0, xff.length - CFG.proxyHops)];
  return req.socket.remoteAddress || '';
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'That upload is too large.')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req) {
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) bad('Expected JSON.', 415);
  const buf = await readBody(req, 1024 * 1024);
  let v; try { v = buf.length ? JSON.parse(buf.toString('utf8')) : {}; } catch { bad('That request was not valid JSON.'); }
  if (v === null || typeof v !== 'object' || Array.isArray(v)) bad('That request was not valid JSON.');
  return v;
}
const str = (v, max = 200) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);
const line = (v, max = 200) => str(v, max).replace(/\s+/g, ' ');
const int = (v, d, lo, hi) => Math.min(hi, Math.max(lo, Math.trunc(Number(v)) || d));
// Reads figures the way people type them: "$12,500,000", "9.2M", "750k", "5 million", "18 units", "14,200 SF", "5.5%".
function parseFigure(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  let t = String(v ?? '').trim().toLowerCase().replace(/[$,\s]/g, '');
  if (!t) return null;
  t = t.replace(/(units?|keys?|sf|sqft|squarefeet|%|percent|days?|years?|yrs?|x)$/, '');
  const m = t.match(/^(-?\d*\.?\d+)(k|thousand|m|mm|mil|mn|million|b|bn|billion)?$/);
  if (!m) return NaN;
  const mult = { k: 1e3, thousand: 1e3, m: 1e6, mm: 1e6, mil: 1e6, mn: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9 }[m[2]] || 1;
  return Number(m[1]) * mult;
}
function num(v, { min = 0, max = 1e12, int = true, label = 'One of the numbers', field } = {}) {
  const n = parseFigure(v);
  if (n === null) return null;
  if (Number.isNaN(n)) bad(`${label}: we could not read "${line(v, 30)}". Enter a number such as 12,500,000 or 12.5M.`, 400, { field });
  if (n < min || n > max) bad(`${label} is outside the range we accept.`, 400, { field });
  return int ? Math.round(n) : n;
}
const list = (v, allowed) => (Array.isArray(v) ? v : []).map(String).filter((x) => allowed.includes(x));
const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s);

const hits = new Map();
function rateLimit(key, max, windowMs) {
  const now = Date.now(), h = hits.get(key);
  if (!h || h.reset < now) { hits.set(key, { n: 1, reset: now + windowMs }); return; }
  if (++h.n > max) bad('Too many attempts. Wait a few minutes and try again.', 429);
}
setInterval(() => { const now = Date.now(); for (const [k, h] of hits) if (h.reset < now) hits.delete(k); }, 60000).unref();

// Emails go through a small queue: a few at a time, with retries, so a deal that matches many buyers does not flood the provider.
const outbox = []; let sending = 0;
function sendEmail(to, subject, text, headers, html) {
  subject = line(subject, 200);
  if (!CFG.resendKey) { console.log(`[email not sent - no RESEND_API_KEY] to=${line(to)} subject=${subject}\n${text}`); return; }
  if (outbox.length > 20000) { console.error('[email dropped - queue full]', to); return; }
  outbox.push({ to, subject, text, headers, html, tries: 0 }); drainOutbox();
}
async function drainOutbox() {
  if (sending >= 2 || !outbox.length) return;
  sending++; const m = outbox.shift();
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { Authorization: `Bearer ${CFG.resendKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: CFG.emailFrom, to: m.to, subject: m.subject, text: m.text, ...(m.html ? { html: m.html } : {}), ...(m.headers ? { headers: m.headers } : {}) }), signal: AbortSignal.timeout(15000),
    });
    if ((r.status === 429 || r.status >= 500) && ++m.tries < 4) setTimeout(() => { outbox.push(m); drainOutbox(); }, 2000 * 2 ** m.tries).unref();
    else if (!r.ok) console.error('[email failed]', r.status, await r.text());
  } catch (e) { if (++m.tries < 4) setTimeout(() => { outbox.push(m); drainOutbox(); }, 2000 * 2 ** m.tries).unref(); else console.error('[email failed]', e.message); }
  sending--; setTimeout(drainOutbox, 350).unref();
}
const canEmail = (u) => !!u && !u.disabled && !String(u.email || '').endsWith('@whatsapp.invalid') && (!CFG.confirmForEmail || !!u.email_verified);
function notify(userId, listingId, kind, body, email, path, more) {
  body = line(body, 400);
  q('INSERT INTO notifications (user_id, listing_id, kind, body) VALUES (?,?,?,?)').run(userId, listingId, kind, body);
  if (email) {
    const u = q('SELECT email, disabled, email_verified FROM users WHERE id=?').get(userId);
    if (canEmail(u)) sendEmail(u.email, `${CFG.siteName}: ${body}`, `${body}${more ? `\n\n${more}` : ''}\n\n${CFG.baseUrl}${path || (listingId ? `/deals/${listingId}` : kind === 'loan' || kind === 'lender' ? '/dashboard?tab=loans' : '/dashboard')}${kind === 'loan' || kind === 'lender' ? '' : `\n\nManage your alerts: ${CFG.baseUrl}/dashboard?tab=boxes`}`);
  }
}

// ---------------------------------------------------------------- one-time links and two-step codes
function makeToken(userId, kind, hours) {
  const raw = crypto.randomBytes(32).toString('hex');
  q('DELETE FROM tokens WHERE user_id=? AND kind=?').run(userId, kind);
  q("INSERT INTO tokens (token_hash, user_id, kind, expires_at) VALUES (?,?,?,datetime('now', ?))").run(sha(raw), userId, kind, `+${hours} hours`);
  return raw;
}
function useToken(raw, kind) {
  const t = q("SELECT user_id FROM tokens WHERE token_hash=? AND kind=? AND expires_at > datetime('now')").get(sha(String(raw || '')), kind);
  if (!t) return null;
  q('DELETE FROM tokens WHERE token_hash=?').run(sha(String(raw)));
  return t.user_id;
}
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function b32encode(buf) { let bits = '', out = ''; for (const b of buf) bits += b.toString(2).padStart(8, '0'); for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]; return out; }
function b32decode(s) { let bits = ''; for (const ch of String(s).toUpperCase().replace(/[^A-Z2-7]/g, '')) bits += B32.indexOf(ch).toString(2).padStart(5, '0'); const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(out); }
function totp(secret, step) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', b32decode(secret)).update(msg).digest(), o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
// Returns the time step the code belongs to, or 0. Callers record the step so a code cannot be used twice.
function totpStep(secret, code, now = Date.now()) {
  const step = Math.floor(now / 30000), c = String(code || '').replace(/\D/g, '');
  if (c.length !== 6) return 0;
  for (const d of [0, -1, 1]) if (totp(secret, step + d) === c) return step + d;
  return 0;
}
const totpCheck = (secret, code, now) => totpStep(secret, code, now) > 0;
function useTotp(u, code) {
  const step = totpStep(u.totp_secret, code);
  if (!step || step <= (u.totp_last_step || 0)) return false;
  q('UPDATE users SET totp_last_step=? WHERE id=?').run(step, u.id); return true;
}
const dropOtherSessions = (ctx, userId) => q('DELETE FROM sessions WHERE user_id=? AND token_hash != ?').run(userId, sha(cookies(ctx.req).sid || ''));
// A person who has not confirmed their email gets no deal emails. They are reminded once a day, in working hours New York time, for a week;
// then the reminders stop, since an address nobody confirms may belong to someone else.
const NUDGE_MAX = 7;
function nudgeUnverified(now, force) {
  const at = now || new Date(), hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hour12: false }).format(at)) % 24, out = [];
  if (!force && (!CFG.confirmForEmail || hour < 9 || hour >= 18)) return out;
  const iso = (ms) => new Date(at.getTime() - ms).toISOString().slice(0, 19).replace('T', ' ');
  for (const u of q("SELECT * FROM users WHERE email_verified=0 AND disabled=0 AND email NOT LIKE '%@whatsapp.invalid' AND created_at < ? AND (verify_nudged_at IS NULL OR verify_nudged_at < ?) AND verify_nudges < ? ORDER BY id LIMIT 100").all(iso(20 * 3600000), iso(23 * 3600000), NUDGE_MAX)) {
    const n = (u.verify_nudges || 0) + 1, last = n >= NUDGE_MAX;
    sendEmail(u.email, `${CFG.siteName}: confirm your email to get new deals`, `You signed up for ${CFG.siteName}, but this email address has not been confirmed, so new deals are not reaching your inbox.\n\nConfirm it here:\n\n${CFG.baseUrl}/verify?token=${makeToken(u.id, 'verify', 72)}\n\n${last ? 'This is the last reminder.' : `We will remind you once a day for ${NUDGE_MAX - n} more ${NUDGE_MAX - n === 1 ? 'day' : 'days'}.`} If you did not sign up, ignore this email and the reminders will stop on their own.${CFG.mailingAddress ? `\n\n${CFG.siteName}, ${CFG.mailingAddress}` : ''}`);
    q('UPDATE users SET verify_nudged_at=?, verify_nudges=? WHERE id=?').run(iso(0), n, u.id); out.push(u.id);
  }
  return out;
}
function sendVerification(u, why) {
  sendEmail(u.email, `${CFG.siteName}: confirm your email`, `Confirm your email to ${why || 'finish setting up your account'}:\n\n${CFG.baseUrl}/verify?token=${makeToken(u.id, 'verify', 72)}\n\nIf you did not ask for this, ignore this email and nothing more will be sent.`);
}

// ---------------------------------------------------------------- sessions
function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('='); if (i < 1) continue;
    let val = part.slice(i + 1).trim(); try { val = decodeURIComponent(val); } catch { /* keep the raw value */ }
    out[part.slice(0, i).trim()] = val;
  }
  return out;
}
function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  q("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?,?,datetime('now','+30 days'))").run(sha(token), userId);
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${CFG.secureCookie ? '; Secure' : ''}`);
}
function currentUser(req) {
  const token = cookies(req).sid; if (!token) return null;
  const u = q("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at > datetime('now') AND u.disabled=0").get(sha(token));
  return u || null;
}
const publicUser = (u) => u && {
  id: u.id, email: u.email, name: u.name, company: u.company, phone: u.phone, role: u.role, license_no: u.license_no, plan: u.plan,
  email_verified: !!u.email_verified, totp_enabled: !!u.totp_enabled, all_cash: !!u.all_cash, buyer_profile: u.buyer_profile || '',
  pof_verified: !!u.pof_verified, ref_code: u.ref_code, deal_emails: u.deal_emails !== 0, news_emails: !!u.news_emails,
  whatsapp: !!u.wa_phone, whatsapp_deals: !!u.wa_phone && !!u.wa_optin_at, whatsapp_ending: u.wa_phone ? String(u.wa_phone).slice(-4) : '',
};
const needUser = (ctx) => ctx.user || bad('Sign in to continue.', 401);
// In production an admin account only has admin powers once two-step sign-in is on.
const isAdmin = (u) => !!u && u.role === 'admin' && (!CFG.prod || !!u.totp_enabled);
const needAdmin = (ctx) => {
  if (needUser(ctx).role !== 'admin') bad('Admins only.', 403);
  if (!isAdmin(ctx.user)) bad('Turn on two-step sign-in under Dashboard, Account before using the admin page.', 403);
  return ctx.user;
};
const needVerified = (ctx) => {
  const u = needUser(ctx);
  if (CFG.requireVerified && !u.email_verified) bad('Confirm your email first. We sent you a link; you can send it again from Dashboard, Account.', 403);
  return u;
};

// ---------------------------------------------------------------- listings
const dealNo = (id) => `BD-${String(1000 + id)}`;
// The public address of a deal page: its number, then its public title and market. Nothing in it that the page does not already show.
const dealPath = (l) => `/deals/${l.id}-${String(`${l.title} ${l.city}`).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70)}`.replace(/-$/, '');
const DEAL_RE = /^\/deals\/(\d+)(?:-[a-z0-9-]*)?$/;
const boroOf = (l) => (l.state === 'NY' ? BOROUGHS.find((b) => b.cities.some((c) => String(l.city || '').toLowerCase().includes(c))) : null);
const nowSql = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
const isEarly = (l) => !!l.public_at && l.public_at > nowSql();
function canSeeEarly(l, user) {
  if (!isEarly(l)) return true;
  return !!user && (user.plan === 'pro' || isAdmin(user) || !!q('SELECT 1 FROM early_access WHERE listing_id=? AND user_id=?').get(l.id, user.id)
    || !!q('SELECT 1 FROM ndas WHERE listing_id=? AND user_id=?').get(l.id, user.id));
}
function matchedUsers(l) {
  const seen = new Map();
  for (const c of q('SELECT * FROM criteria WHERE alerts=1 AND user_id != ?').all(l.owner_id)) if (!seen.has(c.user_id) && matches(c, l)) seen.set(c.user_id, c);
  return seen;
}
const daysLeft = (l) => Math.max(0, CFG.listingDays - Math.floor((Date.now() - new Date((l.confirmed_at || l.published_at || nowSql()).replace(' ', 'T') + 'Z')) / 86400000));
function access(l, user) {
  const owner = !!user && (user.id === l.owner_id || isAdmin(user));
  const signed = !!user && !!q('SELECT 1 FROM ndas WHERE listing_id=? AND user_id=?').get(l.id, user.id);
  const unlocked = owner || signed;
  const contact = owner || (signed && (!CFG.contactRequiresPro || user.plan === 'pro'
    || !!q("SELECT 1 FROM offers WHERE listing_id=? AND buyer_id=? AND status='accepted'").get(l.id, user.id)));
  return { owner, signed, unlocked, contact };
}
function teaser(l) {
  const cover = q("SELECT id FROM files WHERE listing_id=? AND kind='photo' ORDER BY created_at LIMIT 1").get(l.id);
  return {
    id: l.id, deal_no: dealNo(l.id), status: l.status, deal_type: l.deal_type, deal_type_label: DEAL_TYPES[l.deal_type],
    asset_type: l.asset_type, title: l.title, city: l.city, state: l.state, price: l.price, units: l.units, sqft: l.sqft,
    cap_rate: l.cap_rate, noi: l.noi, year_built: l.year_built, summary: l.summary, is_portfolio: !!l.is_portfolio,
    property_count: l.property_count, featured: !!l.featured, is_sample: !!l.is_sample, published_at: l.published_at,
    created_at: l.created_at, cover: cover ? `/files/${cover.id}` : null, early: l.status === 'live' && isEarly(l), path: dealPath(l),
    is_new: l.status === 'live' && !!l.published_at && l.published_at > new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 19).replace('T', ' '),
  };
}
function fullView(l, user) {
  const a = access(l, user), t = teaser(l);
  const files = q('SELECT id, kind, name, size FROM files WHERE listing_id=? ORDER BY created_at').all(l.id);
  t.photos = files.filter((f) => f.kind === 'photo').map((f) => ({ id: f.id, url: `/files/${f.id}`, name: f.name }));
  // A deal with no photos shows aerial views instead: the surrounding area for everyone, the property itself only in the deal room.
  if (!t.photos.length && l.address && l.state) t.aerials = [...(a.unlocked ? [{ url: `/files/aerial/${l.id}/site.jpg`, name: 'Aerial view of the property' }] : []), { url: `/files/aerial/${l.id}/area.jpg`, name: 'Aerial view of the area' }];
  t.doc_count = files.filter((f) => f.kind === 'doc').length;
  if (isAdmin(user)) t.wa_post = dealBlurb(l);
  if (a.owner || isAdmin(user)) t.sources = files.filter((f) => f.kind === 'source').map((f) => ({ id: f.id, url: `/files/${f.id}`, name: f.name, size: f.size }));
  t.access = a;
  t.watching = !!user && !!q('SELECT 1 FROM watchlist WHERE user_id=? AND listing_id=?').get(user.id, l.id);
  if (a.unlocked) {
    t.address = l.address; t.details = l.details; t.fee_terms = l.fee_terms || '';
    t.docs = files.filter((f) => f.kind === 'doc').map((f) => ({ id: f.id, url: `/files/${f.id}`, name: f.name, size: f.size }));
  }
  if (a.contact) { const o = l.deal_type === 'broker' ? q('SELECT company, license_no FROM users WHERE id=?').get(l.owner_id) : null; t.contact = { name: l.contact_name, phone: l.contact_phone, email: l.contact_email, company: o ? o.company : '', license: o ? o.license_no : '' }; }
  t.coop = l.coop || '';
  if (a.signed && !a.owner) t.my_offer = q('SELECT id, price, deposit, dd_days, closing_days, financing, status, by, created_at FROM offers WHERE listing_id=? AND buyer_id=? ORDER BY id DESC LIMIT 1').get(l.id, user.id) || null;
  t.viewer_is_admin = a.owner && !!user && user.id !== l.owner_id;
  t.pending_signature = !!user && !a.signed && !!q('SELECT 1 FROM pending_ndas WHERE listing_id=? AND user_id=?').get(l.id, user.id);
  const rq = !!user && !a.signed && !a.owner ? q('SELECT status FROM nda_requests WHERE listing_id=? AND user_id=?').get(l.id, user.id) : null;
  t.approval = rq ? rq.status : ''; t.approve_buyers = !!l.approve_buyers;
  if (l.status === 'live' && isEarly(l)) t.public_at = l.public_at;
  if (a.owner) {
    t.review_note = l.review_note; t.views = l.views; t.nda_count = q('SELECT COUNT(*) c FROM ndas WHERE listing_id=?').get(l.id).c; t.request_count = q("SELECT COUNT(*) c FROM nda_requests WHERE listing_id=? AND status='pending'").get(l.id).c;
    t.lister_capacity = l.lister_capacity; t.owner_of_record = l.owner_of_record; t.seller_verified = !!l.seller_verified;
    t.match_count = matchedUsers(l).size; t.days_left = l.status === 'live' ? daysLeft(l) : null;
    t.terms_accepted = l.agreement_version === LISTING_TERMS_VERSION;
  }
  return t;
}
function listingInput(b) {
  const o = {
    deal_type: str(b.deal_type, 20), asset_type: str(b.asset_type, 40), title: line(b.title, 120),
    city: line(b.city, 80), state: str(b.state, 2).toUpperCase(), address: str(b.address, 200),
    price: num(b.price, { label: 'Asking price', field: 'price' }), units: num(b.units, { max: 100000, label: 'Units or keys', field: 'units' }), sqft: num(b.sqft, { max: 1e9, label: 'Building area', field: 'sqft' }),
    cap_rate: num(b.cap_rate, { max: 40, int: false, label: 'Cap rate', field: 'cap_rate' }), noi: num(b.noi, { min: -1e10, label: 'Net operating income', field: 'noi' }),
    year_built: num(b.year_built, { min: 1700, max: 2100, label: 'Year built', field: 'year_built' }), summary: str(b.summary, 1200), details: str(b.details, 8000),
    is_portfolio: b.is_portfolio ? 1 : 0, property_count: num(b.property_count, { max: 10000, label: 'Properties in the portfolio', field: 'property_count' }),
    contact_name: str(b.contact_name, 120), contact_phone: str(b.contact_phone, 40), contact_email: str(b.contact_email, 160),
    approve_buyers: Number(b.approve_buyers) === 1 || b.approve_buyers === true ? 1 : 0,
    fee_terms: str(b.fee_terms, 300), coop: ['open', 'principals'].includes(b.coop) ? b.coop : '',
    lister_capacity: ['owner', 'agent', 'broker'].includes(b.lister_capacity) ? b.lister_capacity : '', owner_of_record: str(b.owner_of_record, 160),
  };
  if (!o.lister_capacity) bad('Say whether you are the owner, the owner\'s authorized representative, or the listing broker.');
  if (!o.owner_of_record) bad('Enter the owner of record. Only our reviewers see it.');
  if (!DEAL_TYPES[o.deal_type]) bad('Choose how the deal is being offered.', 400, { field: 'deal_type' });
  if (!ASSET_TYPES.includes(o.asset_type)) bad('Choose a property type.');
  if (!STATES.includes(o.state)) bad('Choose a state.', 400, { field: 'state' });
  if (o.title.length < 4) bad('Give the deal a short public title (it should not reveal the address).');
  if (!o.city) bad('Enter the city or submarket.');
  if (!o.address) bad('Enter the property address. Buyers see it only after they sign the confidentiality agreement.');
  if (!o.price) bad('Enter the asking price.', 400, { field: 'price' });
  if (o.summary.length < 20) bad('Write a public summary of at least a sentence.');
  if (o.contact_email && !isEmail(o.contact_email)) bad('The contact email does not look right.', 400, { field: 'contact_email' });
  // The cap rate always agrees with the income and price shown beside it.
  if (o.noi != null && o.noi > 0 && o.price) o.cap_rate = Math.round(o.noi / o.price * 10000) / 100;
  if (o.cap_rate != null && o.cap_rate > 40) bad('Net operating income is too high for that asking price. Check both figures.', 400, { field: 'noi' });
  // The public text must not give the address away.
  const am = o.address.match(/^\s*(\d+[\w-]*)\s+(?:(?:n|s|e|w|north|south|east|west)\.?\s+)?([a-z0-9]+)/i);
  if (am) {
    const re = new RegExp(`\\b${am[1].replace(/[^\w-]/g, '')}\\s+(?:(?:n|s|e|w|north|south|east|west)\\.?\\s+)?${am[2].replace(/[^\w]/g, '')}`, 'i');
    if (re.test(o.title)) bad('The public title includes the street address. Describe the deal without it, for example "24-unit walk-up near the train".', 400, { field: 'title' });
    if (re.test(o.summary)) bad('The public summary includes the street address. Remove it; buyers see the address after they sign.', 400, { field: 'summary' });
  }
  // Nor may it name or give a way to reach the people behind the deal.
  for (const f of ['title', 'summary']) {
    const why = identifies(o[f], [o.owner_of_record, o.contact_name, o.contact_phone, o.contact_email]);
    if (why) bad(`The public ${f} includes ${why}. Remove it; buyers see names and contact details only after they sign.`, 400, { field: f });
  }
  return o;
}
// Says what in a piece of public text would identify a property or the people behind it, or '' when it is clean.
// Used when a listing is saved and again on everything the WhatsApp assistant is about to send.
const squash = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
function identifies(text, names = []) {
  const t = String(text || '');
  if (/[\w.+-]+@[\w-]+\.[\w.-]+/.test(t)) return 'an email address';
  if (/(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/.test(t)) return 'a phone number';
  const base = CFG.baseUrl.replace(/^https?:\/\//, '').replace(/^www\./, '');
  for (const m of t.matchAll(/(?:https?:\/\/|www\.)[^\s]+/gi)) if (!m[0].replace(/^https?:\/\//, '').replace(/^www\./, '').startsWith(base)) return 'a web link';
  const flat = ` ${squash(t)} `;
  for (const n of names) { const k = squash(n); if (k.length >= 5 && flat.includes(` ${k} `)) return 'a name or contact detail'; }
  return '';
}
// Everything about live deals that only opens after a confidentiality agreement is signed.
function sealedWords(exceptOwner = 0) {
  const out = [];
  for (const l of q("SELECT l.address, l.owner_of_record, l.contact_name, l.contact_phone, l.contact_email, u.name, u.company, u.email, u.phone FROM listings l JOIN users u ON u.id=l.owner_id WHERE l.deleted_at IS NULL AND l.status IN ('live','under_contract','pending') AND l.owner_id != ?").all(exceptOwner)) {
    out.push(String(l.address || '').split(',')[0], l.owner_of_record, l.contact_name, l.name, l.company);
    const am = String(l.address || '').match(/^\s*(\d+[\w-]*)\s+(?:(?:n|s|e|w|north|south|east|west)\.?\s+)?([a-z0-9]+)/i); if (am) out.push(`${am[1]} ${am[2]}`);
  }
  return out;
}
function listerNotNamed(o, u) {
  for (const f of ['title', 'summary']) if (identifies(o[f], [u.name, u.company])) bad(`The public ${f} includes your name or company. Remove it; buyers see who is behind a deal only after they sign.`, 400, { field: f });
}
function matches(c, l) {
  const arr = (s) => { try { return JSON.parse(s); } catch { return []; } };
  const at = arr(c.asset_types), st = arr(c.states), dt = arr(c.deal_types);
  if (at.length && !at.includes(l.asset_type)) return false;
  if (st.length && !st.includes(l.state)) return false;
  if (dt.length && !dt.includes(l.deal_type)) return false;
  if (c.price_min != null && (l.price ?? 0) < c.price_min) return false;
  if (c.price_max != null && (l.price ?? Infinity) > c.price_max) return false;
  if (c.units_min != null && (l.units ?? 0) < c.units_min) return false;
  if (c.cap_min != null && (l.cap_rate ?? 0) < c.cap_min) return false;
  return true;
}
function publish(l) {
  // Matched buyers and Pro members see the deal first; everyone else after the early-access window.
  // A deal that comes back from a second review keeps its first public date and only alerts buyers who were not alerted before.
  q("UPDATE listings SET status='live', published_at=COALESCE(published_at, datetime('now')), confirmed_at=datetime('now'), expiry_warned=0, warned_at=NULL, review_note='', public_at=COALESCE(public_at, datetime('now', ?)) WHERE id=?").run(`+${CFG.earlyHours} hours`, l.id);
  const matched = matchedUsers(l), early = isEarly(getListing(l.id));
  notify(l.owner_id, l.id, 'approved', `Your deal "${l.title}" is live. ${matched.size} matched ${matched.size === 1 ? 'buyer' : 'buyers'} ${l.published_at ? 'can see it' : (matched.size === 1 ? 'was alerted first' : 'were alerted first')}${early ? `; it opens to every member in ${CFG.earlyHours} hours` : ''}.`, true);
  for (const [uid, c] of matched) {
    if (!q('INSERT OR IGNORE INTO early_access (listing_id, user_id) VALUES (?,?)').run(l.id, uid).changes) continue;
    notify(uid, l.id, 'alert', `New deal matching "${c.name}": ${l.title} in ${l.city}, ${l.state}${early ? `. You see it ${CFG.earlyHours} hours before the open tape.` : ''}`, true);
    try { waDeal(q('SELECT * FROM users WHERE id=?').get(uid), l, `New deal matching "${c.name}"`); } catch (e) { console.error(e); }
  }
  try { broadcastDeals(); } catch (e) { console.error(e); }
}
// Who hears about a new deal:
// - A member with buy boxes hears only about deals that fit one, and hears early (see publish).
// - A member with no buy box hears about every deal, when it opens to everyone, until they set one up.
// Members can turn the emails off, and WhatsApp follows the same rule.
function unsubLink(u) {
  let k = u.unsub_key;
  if (!k) { k = crypto.randomBytes(16).toString('hex'); q('UPDATE users SET unsub_key=? WHERE id=?').run(k, u.id); }
  return `${CFG.baseUrl}/unsubscribe?u=${u.id}&k=${k}`;
}
function broadcastDeals() {
  const out = { deals: 0, emails: [], whatsapp: 0 };
  for (const l of q("SELECT * FROM listings WHERE status='live' AND deleted_at IS NULL AND broadcast_at IS NULL AND (public_at IS NULL OR public_at <= datetime('now'))").all()) {
    q("UPDATE listings SET broadcast_at=datetime('now') WHERE id=?").run(l.id); out.deals++;
    const facts = [`${l.city}, ${l.state}`, l.asset_type, `$${Number(l.price || 0).toLocaleString('en-US')}`, l.units ? `${l.units} units` : '', l.cap_rate ? `${l.cap_rate}% cap` : ''].filter(Boolean).join(' | ');
    const summary = String(l.summary || '').length > 320 ? `${String(l.summary).slice(0, 317)}...` : String(l.summary || '');
    for (const u of q('SELECT * FROM users WHERE disabled=0 AND id != ? AND id NOT IN (SELECT user_id FROM early_access WHERE listing_id=?) AND id NOT IN (SELECT user_id FROM criteria)').all(l.owner_id, l.id)) {
      if (waDeal(u, l, `New on ${CFG.siteName}`)) out.whatsapp++;
      if (!CFG.dealEmails || !u.deal_emails || !canEmail(u)) continue;
      const stop = unsubLink(u);
      sendEmail(u.email, `${CFG.siteName}: new deal, ${l.title}`,
        `New on the desk:\n\n${l.title}\n${facts}\n\n${summary}\n\nSee the deal: ${CFG.baseUrl}/deals/${l.id}\n\nThe address, documents and seller open after you sign the confidentiality agreement.\n\n--\nYou get every new deal because you have not set up a buy box yet.\nHear only about deals that fit you: ${CFG.baseUrl}/dashboard?tab=boxes\nStop these emails: ${stop}${CFG.mailingAddress ? `\n${CFG.siteName}, ${CFG.mailingAddress}` : ''}`,
        { 'List-Unsubscribe': `<${stop.replace('/unsubscribe?', '/api/unsubscribe?')}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });
      out.emails.push(u.email);
    }
  }
  return out;
}
// The weekly email: the week's recorded sales and filed plans, with any new deals first. Sent on Tuesdays to people who asked for it.
// The weekly email as a designed page: the logo, one column, the week's headlines by section, and a sign-up block for deals.
// Email programs ignore style sheets, so every style sits on its own element. {{STOP}} is replaced with each reader's own link.
function weeklyHtml(day, sections, intro, title = 'Plans filed this week', { featured = null, boards = [] } = {}) {
  const ink = '#14211b', brand = '#0f3d2e', muted = '#55635b', rule = '#cfd8d2', tint = '#e6efe9', font = "font-family:Helvetica,Arial,sans-serif;";
  const card = (r) => r.card || newsCard(r);
  // The headline with whoever acted set in green, the way a deal sheet leads with the name.
  const headline = (t) => { const m = String(t).match(/^(.+?) (buys|sells|lends|files|leases) (.+)$/); return m ? `<span style="color:${brand}">${h(m[1])}</span> ${h(m[2])} ${h(m[3])}` : h(t); };
  const pill = (t) => (t ? `<span style="display:inline-block;background:${tint};color:${brand};${font}font-size:11px;font-weight:bold;padding:3px 7px;margin-left:8px;vertical-align:middle">${h(t)}</span>` : '');
  const item = (r, last) => { const c = card(r); return `<tr><td style="padding:16px 0;${last ? '' : `border-bottom:1px solid ${rule};`}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="${font}font-size:22px;line-height:1.1;font-weight:bold;color:${ink}">${h(c.amount || '')}${pill(c.tag)}</td><td align="right" style="${font}font-size:12px;color:${muted}">${h(c.place)}</td></tr></table>
<div style="padding:7px 0 0"><a href="${CFG.baseUrl}/news/${r.id}" style="${font}font-size:15px;line-height:1.4;font-weight:bold;color:${ink};text-decoration:none">${headline(r.title)}</a></div></td></tr>`; };
  const button = (label, href) => `<a href="${href}" style="display:inline-block;border:1px solid ${brand};color:${brand};${font}font-size:14px;font-weight:bold;text-decoration:none;padding:10px 18px">${h(label)}</a>`;
  const section = ([name, rows, more]) => (rows.length ? `<tr><td style="padding:34px 0 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="border-top:2px solid ${ink};padding:12px 0 0;${font}font-size:22px;font-weight:bold;color:${ink}">${h(name)}</td><td align="right" style="border-top:2px solid ${ink};padding:12px 0 0;${font}font-size:13px;color:${muted}">${rows.length}</td></tr>${rows.map((r, i) => `<tr><td colspan="2"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${item(r, i === rows.length - 1)}</table></td></tr>`).join('')}${more ? `<tr><td colspan="2" style="padding:6px 0 0">${button(more[0], more[1])}</td></tr>` : ''}</table></td></tr>` : '');
  const lead = featured ? (() => { const c = card(featured); return `<tr><td style="padding:26px 0 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${tint}"><tr><td style="padding:24px 24px 26px">
<div style="${font}font-size:12px;font-weight:bold;color:${brand}">Largest deal</div>
<div style="padding:8px 0 0;${font}font-size:40px;line-height:1;font-weight:bold;color:${ink}">${h(c.amount)}</div>
<div style="padding:8px 0 0;${font}font-size:13px;color:${muted}">${h([c.tag, c.place].filter(Boolean).join(' | '))}</div>
<div style="padding:12px 0 18px;${font}font-size:17px;line-height:1.35;font-weight:bold;color:${ink}">${headline(featured.title)}</div>
<a href="${CFG.baseUrl}/news/${featured.id}" style="display:inline-block;background:${brand};color:#ffffff;${font}font-size:14px;font-weight:bold;text-decoration:none;padding:11px 18px">View the full deal</a></td></tr></table></td></tr>`; })() : '';
  const board = ([name, rows]) => (rows.length ? `<td valign="top" width="50%" style="padding:0 10px 0 0"><div style="${font}font-size:13px;font-weight:bold;color:${brand};padding:0 0 6px">${h(name)}</div>${rows.map((r, i) => `<div style="${font}font-size:14px;line-height:1.35;color:${ink};padding:7px 0;border-top:1px solid ${rule}"><b>${i + 1}.</b> ${h(titleCase(r.name))}<br><span style="font-size:12px;color:${muted}">${r.count} ${r.count === 1 ? 'deal' : 'deals'}, ${millions(r.volume)}</span></div>`).join('')}</td>` : '');
  const boardsHtml = boards.some(([, rows]) => rows.length) ? `<tr><td style="padding:34px 0 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td colspan="2" style="border-top:2px solid ${ink};padding:12px 0 12px;${font}font-size:22px;font-weight:bold;color:${ink}">Most active, past 12 months</td></tr><tr>${boards.map(board).join('')}</tr><tr><td colspan="2" style="padding:14px 0 0">${button('See the full rankings', `${CFG.baseUrl}/data`)}</td></tr></table></td></tr>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><title>${h(CFG.siteName)} news</title></head>
<body style="margin:0;padding:0;background:#ffffff"><div style="display:none;max-height:0;overflow:hidden;opacity:0">${h(intro)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff"><tr><td align="center" style="padding:0 20px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px">
<tr><td style="padding:22px 0 14px;border-bottom:1px solid ${ink}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td><a href="${CFG.baseUrl}"><img src="${CFG.baseUrl}/logo-email.png" width="196" height="48" alt="${h(CFG.siteName)}" style="display:block;border:0"></a></td><td align="right"><a href="${CFG.baseUrl}/list" style="display:inline-block;background:${brand};color:#ffffff;${font}font-size:13px;font-weight:bold;text-decoration:none;padding:9px 14px">List a deal</a></td></tr></table></td></tr>
<tr><td style="padding:30px 0 0;${font}font-size:30px;line-height:1.1;font-weight:bold;color:${ink}">${h(title)}</td></tr>
<tr><td style="padding:8px 0 0;${font}font-size:14px;color:${muted}">${h(day)}</td></tr>
${lead}${sections.map(section).join('')}${boardsHtml}
<tr><td style="padding:34px 0 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${brand}"><tr><td style="padding:26px 26px 28px">
<div style="${font}font-size:22px;line-height:1.2;font-weight:bold;color:#ffffff">Off-market deals, straight to you.</div>
<div style="padding:8px 0 18px;${font}font-size:15px;line-height:1.5;color:#dfe8e3">We also send buildings for sale that are never advertised, by email or WhatsApp, the day each one is listed. Free.</div>
<a href="${CFG.baseUrl}/alerts" style="display:inline-block;background:#ffffff;color:${brand};${font}font-size:15px;font-weight:bold;text-decoration:none;padding:12px 20px">Get deal alerts</a></td></tr></table></td></tr>
<tr><td style="padding:26px 0 34px;${font}font-size:12px;line-height:1.6;color:${muted}">You get this because you asked for ${h(CFG.siteName)} news by email. <a href="{{STOP}}" style="color:${muted}">Stop it</a>.${CFG.mailingAddress ? `<br>${h(CFG.siteName)}, ${h(CFG.mailingAddress)}` : ''}</td></tr>
</table></td></tr></table></body></html>`;
}
// Two emails go to the same list. Filed plans reach the city daily, so they go out every Tuesday. Deeds and mortgages
// are released by the city in monthly batches, so sales and financing go out once, the day after each release.
const newsFoot = () => [`All news: ${CFG.baseUrl}/news`, `OFF-MARKET DEALS\n\nWe also send off-market buildings for sale, by email or WhatsApp, the day each one is listed. Free.\nSign up: ${CFG.baseUrl}/alerts`];
const newsItems = (rows) => rows.map((r) => `${r.title}\n${CFG.baseUrl}/news/${r.id}`).join('\n\n');
const longDate = (d) => new Date(d).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' });
function weeklyNews() {
  const filings = q(`SELECT * FROM news WHERE kind='filing' AND ${NEWS_LIVE} AND created_at > datetime('now','-7 days') ORDER BY id DESC LIMIT 15`).all();
  if (!filings.length) return null;
  const day = `Week ending ${longDate(Date.now())}`, count = `${filings.length} ${filings.length === 1 ? 'plan' : 'plans'} filed`;
  return { subject: `${CFG.siteName} weekly: ${count} in New York City`, filings: filings.length,
    text: [`${CFG.siteName} weekly: plans filed in New York City\n${day}`, `FILED PLANS\n\n${newsItems(filings)}`, ...newsFoot()].join('\n\n\n'),
    html: weeklyHtml(day, [['Filed plans', filings, ['See all filed plans', `${CFG.baseUrl}/news?kind=plans`]]], `${count} this week.`, 'Plans filed this week') };
}
function recordsNews(days = 4) {
  // Largest first, the way a deal sheet reads.
  const pick = (kind, n) => q(`SELECT * FROM news WHERE kind=? AND ${NEWS_LIVE} AND created_at > datetime('now', ?) ORDER BY id DESC LIMIT 200`).all(kind, `-${Number(days)} days`).map((r) => ({ ...r, card: newsCard(r) })).sort((a, b) => b.card.value - a.card.value).slice(0, n);
  const total = (kind) => q(`SELECT COUNT(*) c FROM news WHERE kind=? AND ${NEWS_LIVE} AND created_at > datetime('now', ?)`).get(kind, `-${Number(days)} days`).c;
  const sales = pick('sale', 10), loansN = pick('loan', 10), reports = pick('report', 5), nSales = total('sale'), nLoans = total('loan');
  if (!sales.length && !loansN.length) return null;
  const fs = q("SELECT json FROM nyc_cache WHERE key='feedstate'").get(), through = fs ? JSON.parse(fs.json).register_through : '';
  const label = through ? `Recorded through ${longDate(`${through}T12:00:00Z`)}` : longDate(Date.now());
  const count = [nSales ? `${nSales} building ${nSales === 1 ? 'sale' : 'sales'}` : '', nLoans ? `${nLoans} ${nLoans === 1 ? 'loan' : 'loans'}` : ''].filter(Boolean).join(' and ');
  const featured = [...sales, ...loansN].sort((a, b) => b.card.value - a.card.value)[0], rest = (rows) => rows.filter((r) => r.id !== featured.id);
  let rk = {}; try { rk = JSON.parse((q("SELECT json FROM nyc_cache WHERE key='rankings'").get() || {}).json || '{}'); } catch { rk = {}; }
  const top = (rows) => (rk.v === 7 ? (rows || []).slice(0, 5) : []);
  return { subject: `${featured.card.amount} ${featured.kind === 'sale' ? 'sale' : 'loan'} tops ${count} in New York City`, sales: nSales, loans: nLoans,
    text: [`${CFG.siteName}: new sales and financing in New York City\n${label}`, sales.length ? `SALES\n\n${newsItems(sales)}` : '', loansN.length ? `FINANCING\n\n${newsItems(loansN)}` : '', reports.length ? `MONTHLY REPORTS\n\n${newsItems(reports)}` : '', ...newsFoot()].filter(Boolean).join('\n\n\n'),
    html: weeklyHtml(label, [['Sales', rest(sales), ['See all sales', `${CFG.baseUrl}/news?kind=sales`]], ['Loans', rest(loansN), ['See all loans', `${CFG.baseUrl}/news?kind=financing`]], ['Monthly reports', reports]], `${count}, newly recorded.`, 'New sales and financing', { featured, boards: [['Buyers', top(rk.buyers)], ['Lenders', top(rk.lenders)]] }) };
}
const sendNewsTo = (readers, w) => { for (const u of readers) { const stop = `${unsubLink(u)}&t=news`;
  sendEmail(u.email, w.subject, `${w.text}\n\n--\nYou get this because you asked for ${CFG.siteName} news by email.\nStop it: ${stop}${CFG.mailingAddress ? `\n${CFG.siteName}, ${CFG.mailingAddress}` : ''}`,
    { 'List-Unsubscribe': `<${stop.replace('/unsubscribe?', '/api/unsubscribe?')}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }, w.html.replace('{{STOP}}', h(stop))); } };
// The sales and financing email: armed when the city releases a batch, sent about a day later once the stories are written.
function sendRecordsNews(force) {
  const row = q("SELECT json FROM nyc_cache WHERE key='recordsdue'").get(), due = row ? JSON.parse(row.json) : null;
  if (!force && (!due || due.sent || Date.now() < Date.parse(due.at))) return { sent: 0, skipped: true };
  const w = recordsNews(force ? 30 : 4); if (!w) return { sent: 0, empty: true };
  const readers = weeklyReaders(); sendNewsTo(readers, w);
  q("INSERT INTO nyc_cache (key, json, fetched_at) VALUES ('recordsdue', ?, datetime('now','+400 days')) ON CONFLICT(key) DO UPDATE SET json=excluded.json, fetched_at=excluded.fetched_at").run(JSON.stringify({ ...(due || {}), sent: new Date().toISOString(), readers: readers.length }));
  return { sent: readers.length, subject: w.subject };
}
const weeklyReaders = () => q("SELECT * FROM users WHERE disabled=0 AND news_emails=1 AND email NOT LIKE ?").all(`%@${WA_ONLY}`).filter(canEmail);
function sendWeeklyNews(force) {
  const now = new Date(), last = q("SELECT json FROM nyc_cache WHERE key='newsweekly'").get(), since = last ? Date.now() - Date.parse(JSON.parse(last.json).sent_at) : Infinity;
  // Tuesday morning in New York (13:00 to 23:00 UTC), at most once in six days.
  if (!force && (now.getUTCDay() !== 2 || now.getUTCHours() < 13 || since < 6 * 86400000)) return { sent: 0, skipped: true };
  const w = weeklyNews(); if (!w) return { sent: 0, empty: true };
  const readers = weeklyReaders();
  sendNewsTo(readers, w);
  q("INSERT INTO nyc_cache (key, json, fetched_at) VALUES ('newsweekly', ?, datetime('now','+20 days')) ON CONFLICT(key) DO UPDATE SET json=excluded.json, fetched_at=excluded.fetched_at").run(JSON.stringify({ sent_at: now.toISOString(), readers: readers.length }));
  return { sent: readers.length, subject: w.subject };
}
function expireListings() {
  for (const l of q("SELECT * FROM listings WHERE status='live' AND expiry_warned=0 AND COALESCE(confirmed_at, published_at) < datetime('now', ?)").all(`-${Math.max(1, CFG.listingDays - 7)} days`)) {
    q("UPDATE listings SET expiry_warned=1, warned_at=datetime('now') WHERE id=?").run(l.id);
    notify(l.owner_id, l.id, 'expiring', `Is "${l.title}" still available? Confirm within 7 days or it comes off the tape.`, true);
  }
  for (const l of q("SELECT * FROM listings WHERE status='live' AND expiry_warned=1 AND warned_at < datetime('now','-7 days') AND COALESCE(confirmed_at, published_at) < datetime('now', ?)").all(`-${CFG.listingDays} days`)) {
    q("UPDATE listings SET status='withdrawn', review_note='This deal came off the tape because it was not confirmed as still available. Send it for review to relist.' WHERE id=?").run(l.id);
    notify(l.owner_id, l.id, 'expired', `"${l.title}" came off the tape because it was not confirmed as still available.`, true);
  }
}
async function sendDigests() {
  let sent = 0;
  for (const u of q("SELECT * FROM users WHERE disabled=0 AND (? = 0 OR email_verified=1) AND (last_digest_at IS NULL OR last_digest_at < datetime('now','-7 days')) AND id IN (SELECT user_id FROM criteria WHERE alerts=1)").all(CFG.confirmForEmail ? 1 : 0)) {
    const boxes = q('SELECT * FROM criteria WHERE user_id=? AND alerts=1').all(u.id);
    const fresh = q("SELECT * FROM listings WHERE status='live' AND published_at > datetime('now','-7 days') AND owner_id != ?").all(u.id)
      .filter((l) => canSeeEarly(l, u) && boxes.some((c) => matches(c, l)));
    q("UPDATE users SET last_digest_at=datetime('now') WHERE id=?").run(u.id);
    if (!fresh.length) continue;
    sent++;
    sendEmail(u.email, `${CFG.siteName}: ${fresh.length} new ${fresh.length === 1 ? 'deal matches' : 'deals match'} your buy boxes`,
      fresh.map((l) => `${l.title}\n${l.city}, ${l.state} | ${l.asset_type} | $${(l.price || 0).toLocaleString('en-US')}${l.cap_rate ? ` | ${l.cap_rate}% cap` : ''}\n${CFG.baseUrl}/deals/${l.id}`).join('\n\n') + `\n\nManage your alerts: ${CFG.baseUrl}/dashboard?tab=boxes`);
  }
  return sent;
}
const getListing = (id) => q('SELECT * FROM listings WHERE id=? AND deleted_at IS NULL').get(Number(id)) || bad('That deal was not found.', 404);
function visibleOrThrow(l, user) {
  const a = access(l, user);
  if (!a.owner && !['live', 'under_contract', 'sold'].includes(l.status)) bad('That deal was not found.', 404);
  if (!a.owner && l.status === 'live' && !canSeeEarly(l, user)) bad('This deal is in early access for matched buyers and Pro members. It opens to everyone within a day.', 403, { early: true });
  return a;
}

// ---------------------------------------------------------------- routes
const routes = [];
const route = (method, pattern, handler) => routes.push({ method, re: new RegExp(`^${pattern}$`), handler });

route('GET', '/api/config', () => ({
  siteName: CFG.siteName, tagline: CFG.tagline, assetTypes: ASSET_TYPES, dealTypes: DEAL_TYPES, states: STATES,
  contactRequiresPro: CFG.contactRequiresPro, proPriceLabel: CFG.proPriceLabel,
  billingEnabled: !!(CFG.stripeKey && CFG.stripePrice), ndaVersion: NDA_VERSION, requireVerified: CFG.requireVerified,
  dealEmails: CFG.dealEmails, whatsapp: wa.enabled(), earlyHours: CFG.earlyHours, listingDays: CFG.listingDays, freeBoxes: CFG.freeBoxes, listingTermsVersion: LISTING_TERMS_VERSION,
  feePct: Number(env('FEE_PERCENT', '1')), analyst: analyst.enabled(), nycData: CFG.nycData, nycFreeReports: CFG.nycFreeReports, loanTypes: LOAN_TYPES, contactEmail: CFG.contactEmail, google: !!(CFG.googleId && CFG.googleSecret), whatsappJoin: WA_JOIN,
}));

// The same link for everyone who wants deals on WhatsApp without typing anything: it opens a chat with JOIN already written.
const WA_JOIN = wa.enabled() ? (() => { const link = `https://wa.me/${wa.NUMBER}?text=JOIN`; let pic = null; try { pic = qr.path(link); } catch { /* the link still works */ } return { link, qr: pic }; })() : null;
// --- auth
// Creates the account, or turns an email-only subscriber into a full account. Used by sign-up, by signing a deal's agreement and by the short listing form.
async function register(ctx, b, opt = {}) {
  const email = line(b.email, 160).toLowerCase(), name = line(b.name, 120), pw = opt.pw || String(b.password || '');
  const role = opt.role || (['buyer', 'seller', 'broker', 'lender'].includes(b.role) ? b.role : 'buyer');
  if (!isEmail(email)) bad('Enter a valid email address.', 400, { field: 'email' });
  if (name.length < 2) bad('Enter your name.', 400, { field: 'name' });
  if (pw.length < 10) bad('Use a password of at least 10 characters.', 400, { field: 'password' });
  if (role === 'broker' && !str(b.license_no, 60)) bad('Brokers need to enter a license number.', 400, { field: 'license_no' });
  if (!b.accept_terms) bad('Accept the terms to create an account.');
  const ex = q('SELECT * FROM users WHERE email=?').get(email);
  if (ex && !ex.lite) bad('An account with that email already exists. Sign in instead.', 409, { login: true });
  const ref = str(b.ref, 16) ? q('SELECT id FROM users WHERE ref_code=?').get(str(b.ref, 16)) : null, hash = await hashPasswordAsync(pw);
  let id;
  if (ex) {
    // The same browser that subscribed keeps its confirmed email and WhatsApp link. Anyone else starts clean, so an address cannot be taken over by signing up with it.
    const same = !!ex.lite_key && ex.lite_key === sha(String(cookies(ctx.req).sub || ''));
    q("UPDATE users SET pass_hash=?, name=?, company=?, phone=?, role=?, license_no=?, lite=0, lite_key='', referred_by=COALESCE(referred_by, ?), email_verified=?, wa_phone=?, wa_optin_at=? WHERE id=?")
      .run(hash, name, line(b.company, 120), line(b.phone, 40), role, str(b.license_no, 60), ref ? ref.id : null, same ? ex.email_verified : (CFG.requireVerified ? 0 : 1), same ? ex.wa_phone : '', same ? ex.wa_optin_at : null, ex.id);
    id = ex.id;
  } else {
    id = Number(q('INSERT INTO users (email, pass_hash, name, company, phone, role, license_no, email_verified, ref_code, referred_by, source) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(email, hash, name, line(b.company, 120), line(b.phone, 40), role, str(b.license_no, 60), CFG.requireVerified ? 0 : 1, crypto.randomBytes(4).toString('hex'), ref ? ref.id : null, line(opt.source || b.source, 40)).lastInsertRowid);
  }
  const u = q('SELECT * FROM users WHERE id=?').get(id);
  if (CFG.requireVerified && !u.email_verified && !opt.quiet) sendVerification(u, opt.why);
  startSession(ctx.res, u.id);
  return u;
}
route('POST', '/api/auth/signup', async (ctx) => {
  rateLimit(`signup:${ctx.ip}`, 10, 600000);
  return { user: publicUser(await register(ctx, await readJson(ctx.req))) };
});
// Sign in with Google. Off until GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set.
const safeNext = (v) => (/^\/[^/\\]/.test(String(v || '')) ? String(v) : '/dashboard');
route('GET', '/api/auth/google', (ctx) => {
  if (!CFG.googleId || !CFG.googleSecret) bad('Not found.', 404);
  const state = crypto.randomBytes(16).toString('hex'), flags = `HttpOnly; SameSite=Lax; Path=/; Max-Age=600${CFG.secureCookie ? '; Secure' : ''}`;
  ctx.res.writeHead(302, { 'Set-Cookie': [`gstate=${state}; ${flags}`, `gnext=${encodeURIComponent(safeNext(ctx.url.searchParams.get('next')))}; ${flags}`],
    Location: `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({ client_id: CFG.googleId, redirect_uri: `${CFG.baseUrl}/api/auth/google/callback`, response_type: 'code', scope: 'openid email profile', state, prompt: 'select_account' })}` });
  ctx.res.end(); return undefined;
});
route('GET', '/api/auth/google/callback', async (ctx) => {
  if (!CFG.googleId || !CFG.googleSecret) bad('Not found.', 404);
  const back = (to) => { ctx.res.statusCode = 302; ctx.res.setHeader('Location', to); ctx.res.end(); return undefined; };
  const p = ctx.url.searchParams, ck = cookies(ctx.req);
  if (!p.get('code') || !ck.gstate || p.get('state') !== ck.gstate) return back('/login?google=failed');
  let info = null;
  try {
    const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({ code: p.get('code'), client_id: CFG.googleId, client_secret: CFG.googleSecret, redirect_uri: `${CFG.baseUrl}/api/auth/google/callback`, grant_type: 'authorization_code' }) });
    const t = await r.json(); info = JSON.parse(Buffer.from(String(t.id_token || '').split('.')[1] || '', 'base64url').toString('utf8')); // read straight from Google over TLS
  } catch { return back('/login?google=failed'); }
  const email = line(info && info.email, 160).toLowerCase();
  if (!info || info.aud !== CFG.googleId || !info.email_verified || !isEmail(email)) return back('/login?google=failed');
  let u = q('SELECT * FROM users WHERE email=?').get(email);
  if (u && u.disabled) return back('/login?google=failed');
  if (u && u.totp_enabled) return back('/login?google=twostep'); // an account with two-step sign-in keeps using its password and code
  if (u && u.lite) q("UPDATE users SET lite=0, lite_key='', name=?, email_verified=1, google_sub=? WHERE id=?").run(line(info.name, 120) || email.split('@')[0], String(info.sub || ''), u.id);
  else if (u) q('UPDATE users SET email_verified=1, google_sub=? WHERE id=?').run(String(info.sub || ''), u.id);
  else u = { id: Number(q("INSERT INTO users (email, pass_hash, name, role, email_verified, ref_code, google_sub, source) VALUES (?,?,?, 'buyer', 1, ?, ?, 'google')").run(email, hashPassword(crypto.randomBytes(24).toString('hex')), line(info.name, 120) || email.split('@')[0], crypto.randomBytes(4).toString('hex'), String(info.sub || '')).lastInsertRowid) };
  applyPending(q('SELECT * FROM users WHERE id=?').get(u.id));
  startSession(ctx.res, u.id);
  return back(safeNext(ck.gnext));
});
route('POST', '/api/auth/login', async (ctx) => {
  rateLimit(`login:${ctx.ip}`, 10, 600000);
  const b = await readJson(ctx.req);
  const email = line(b.email, 160).toLowerCase(); rateLimit(`login-acct:${email}`, 12, 900000);
  const u = q('SELECT * FROM users WHERE email=?').get(email);
  const okPw = await checkPasswordAsync(String(b.password || ''), u && u.pass_hash);
  if (!u || !okPw) bad('That email and password do not match.', 401);
  if (u.disabled) bad(`This account has been disabled.${CFG.contactEmail ? ` Contact ${CFG.contactEmail}.` : ''}`, 403);
  if (u.totp_enabled) {
    if (!str(b.code, 12)) bad('Enter the 6-digit code from your authenticator app.', 401, { need_code: true });
    if (!useTotp(u, b.code)) bad('That code is not right or was already used. Wait for the next code and enter it.', 401, { need_code: true });
  }
  startSession(ctx.res, u.id);
  return { user: publicUser(u) };
});
// A member who has lost their authenticator proves the password, then turns two-step off from a link sent to the account's email.
route('POST', '/api/auth/two-step-lost', async (ctx) => {
  rateLimit(`lost:${ctx.ip}`, 5, 3600000);
  const b = await readJson(ctx.req), email = line(b.email, 160).toLowerCase(); rateLimit(`lost-acct:${email}`, 3, 3600000);
  const u = q('SELECT * FROM users WHERE email=? AND disabled=0').get(email);
  const okPw = await checkPasswordAsync(String(b.password || ''), u && u.pass_hash);
  if (!u || !okPw) bad('Enter your email and password first, then ask for the link.', 401);
  if (u.totp_enabled) sendEmail(u.email, `${CFG.siteName}: turn off two-step sign-in`, `Someone who knows your password asked to turn off two-step sign-in because the authenticator app was lost.\n\nIf that was you, open this link within one hour:\n\n${CFG.baseUrl}/two-step-reset?token=${makeToken(u.id, 'totp', 1)}\n\nYou can then sign in with your password and set two-step up again under Dashboard, Account.\n\nIf it was not you, do not open the link, and change your password now.`);
  return { ok: true };
});
route('POST', '/api/auth/two-step-reset', async (ctx) => {
  rateLimit(`lostuse:${ctx.ip}`, 10, 3600000);
  const uid = useToken((await readJson(ctx.req)).token, 'totp'); if (!uid) bad('That link is not valid or has expired. Ask for a new one from the sign-in page.');
  q("UPDATE users SET totp_enabled=0, totp_secret='', totp_last_step=0 WHERE id=?").run(uid);
  q('DELETE FROM sessions WHERE user_id=?').run(uid);
  return { ok: true };
});
route('POST', '/api/auth/logout', (ctx) => {
  const token = cookies(ctx.req).sid;
  if (token) q('DELETE FROM sessions WHERE token_hash=?').run(sha(token));
  ctx.res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  return { ok: true };
});
route('POST', '/api/auth/verify', async (ctx) => {
  const uid = useToken((await readJson(ctx.req)).token, 'verify');
  if (!uid) bad('That link has expired or was already used. Send a new one from Dashboard, Account.');
  q('UPDATE users SET email_verified=1 WHERE id=?').run(uid);
  const u = q('SELECT * FROM users WHERE id=?').get(uid), opened = applyPending(u);
  // A subscriber who has just proved the address is theirs can connect WhatsApp from the same page.
  return { ok: true, news: !!u.news_emails, subscriber: !!u.lite, opened: opened.map((l) => ({ path: dealPath(l), title: l.title })), whatsapp: u.lite && !u.wa_phone ? waJoin(u) : null };
});
// Records a signed confidentiality agreement. Where the lister chose to approve buyers, the signature waits for the lister's decision and opens nothing.
function signCa(l, u, name, ip) {
  const who = `${u.name}${u.company ? ` (${u.company})` : ''}`;
  if (q('SELECT 1 FROM ndas WHERE listing_id=? AND user_id=?').get(l.id, u.id)) return 'signed';
  if (l.approve_buyers) {
    if (q('INSERT OR IGNORE INTO nda_requests (listing_id, user_id, signed_name, ip, nda_version) VALUES (?,?,?,?,?)').run(l.id, u.id, name, ip, NDA_VERSION).changes)
      notify(l.owner_id, l.id, 'nda', `${who} signed the confidentiality agreement on "${l.title}" and is waiting for your approval.`, true);
    return 'waiting';
  }
  if (q('INSERT OR IGNORE INTO ndas (listing_id, user_id, signed_name, ip, nda_version) VALUES (?,?,?,?,?)').run(l.id, u.id, name, ip, NDA_VERSION).changes)
    notify(l.owner_id, l.id, 'nda', `${who} signed the confidentiality agreement on "${l.title}".`, true);
  return 'signed';
}
// A signature given while creating the account takes effect when the email is confirmed.
function applyPending(u) {
  const out = [];
  for (const p of q('SELECT * FROM pending_ndas WHERE user_id=?').all(u.id)) {
    q('DELETE FROM pending_ndas WHERE listing_id=? AND user_id=?').run(p.listing_id, u.id);
    const l = q('SELECT * FROM listings WHERE id=? AND deleted_at IS NULL').get(p.listing_id);
    if (!l || !['live', 'under_contract'].includes(l.status) || !canSeeEarly(l, u) || l.owner_id === u.id) continue;
    signCa(l, u, p.signed_name, p.ip);
    out.push(l);
  }
  return out;
}
// ---------------------------------------------------------------- email-only deal alerts
// The lightest way in: an email address. It becomes a subscriber with no password, who gets each deal when it opens to everyone and can add WhatsApp.
// A subscriber is a row in users marked lite; creating an account later with the same email turns it into a full account.
const subUser = (ctx) => { const k = String(cookies(ctx.req).sub || ''); return k.length === 48 ? q('SELECT * FROM users WHERE lite=1 AND disabled=0 AND lite_key=?').get(sha(k)) || null : null; };
function waJoin(u) {
  if (!wa.enabled()) return null;
  let code; do { code = String(crypto.randomInt(100000, 1000000)); } while (q("SELECT 1 FROM users WHERE wa_code=? AND wa_code_at > datetime('now','-30 minutes')").get(code));
  q("UPDATE users SET wa_code=?, wa_code_at=datetime('now') WHERE id=?").run(code, u.id);
  const link = `https://wa.me/${wa.NUMBER}?text=${encodeURIComponent(`JOIN ${code}`)}`;
  let pic = null; try { pic = qr.path(link); } catch { /* the button still works without the picture */ }
  return { code, link, qr: pic, minutes: 30 };
}
function subscribe(ctx, email, source, news) {
  const ex = q('SELECT * FROM users WHERE email=?').get(email);
  if (ex && !ex.lite) return { member: true };
  if (ex) {
    const mine = subUser(ctx);
    if (!ex.email_verified && CFG.confirmForEmail) { rateLimit(`sub-acct:${email}`, 3, 3600000); sendVerification(ex, `start getting new ${CFG.siteName} deals`); }
    const own = !!mine && mine.id === ex.id; if (news && own) q('UPDATE users SET news_emails=1 WHERE id=?').run(ex.id);
    return { u: ex, confirm: CFG.confirmForEmail && !ex.email_verified, own };
  }
  const key = crypto.randomBytes(24).toString('hex');
  const id = Number(q("INSERT INTO users (email, pass_hash, name, role, email_verified, ref_code, lite, lite_key, source, news_emails) VALUES (?,?, '', 'buyer', ?, ?, 1, ?, ?, ?)")
    .run(email, hashPassword(crypto.randomBytes(24).toString('hex')), CFG.requireVerified ? 0 : 1, crypto.randomBytes(4).toString('hex'), sha(key), line(source, 40), news ? 1 : 0).lastInsertRowid);
  const u = q('SELECT * FROM users WHERE id=?').get(id);
  if (CFG.confirmForEmail) sendVerification(u, news ? `start getting the weekly ${CFG.siteName} email` : `start getting new ${CFG.siteName} deals`);
  ctx.res.setHeader('Set-Cookie', `sub=${key}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000${CFG.secureCookie ? '; Secure' : ''}`);
  return { u, confirm: CFG.confirmForEmail, own: true };
}
route('POST', '/api/subscribe', async (ctx) => {
  rateLimit(`sub:${ctx.ip}`, 8, 3600000);
  const b = await readJson(ctx.req), email = line(b.email, 160).toLowerCase();
  if (!isEmail(email)) bad('Enter a valid email address.', 400, { field: 'email' });
  const r = subscribe(ctx, email, b.source, !!b.news);
  if (r.member) return { ok: true, member: true };
  return { ok: true, confirm: r.confirm, email, news: !!b.news, whatsapp: r.own && !r.u.wa_phone ? waJoin(r.u) : null };
});
route('GET', '/api/subscribe', (ctx) => { const u = subUser(ctx); return u ? { subscribed: true, email: u.email, news: !!u.news_emails, confirmed: !!u.email_verified || !CFG.confirmForEmail, whatsapp: !!u.wa_phone && !!u.wa_optin_at } : { subscribed: false }; });
route('POST', '/api/subscribe/news', async (ctx) => { const u = subUser(ctx) || bad('Enter your email first.', 401); q('UPDATE users SET news_emails=? WHERE id=?').run((await readJson(ctx.req)).on === false ? 0 : 1, u.id); return { ok: true }; });
route('POST', '/api/subscribe/whatsapp', (ctx) => { const u = subUser(ctx) || bad('Enter your email first.', 401); rateLimit(`wacode:${u.id}`, 10, 3600000); return { whatsapp: waJoin(u) }; });

route('POST', '/api/auth/resend-verification', (ctx) => {
  const u = needUser(ctx); rateLimit(`verify:${u.id}`, 5, 3600000);
  if (!u.email_verified) sendVerification(u);
  return { ok: true };
});
route('POST', '/api/auth/forgot', async (ctx) => {
  rateLimit(`forgot:${ctx.ip}`, 5, 3600000);
  const femail = line((await readJson(ctx.req)).email, 160).toLowerCase(); rateLimit(`forgot-acct:${femail}`, 3, 3600000);
  const u = q('SELECT * FROM users WHERE email=? AND disabled=0').get(femail);
  if (u) sendEmail(u.email, `${CFG.siteName}: reset your password`, `Use this link within one hour to choose a new password:\n\n${CFG.baseUrl}/reset?token=${makeToken(u.id, 'reset', 1)}\n\nIf you did not ask for this, ignore this email.`);
  return { ok: true }; // same answer whether or not the account exists
});
route('GET', '/api/auth/reset-check', (ctx) => ({ valid: !!q("SELECT 1 FROM tokens WHERE token_hash=? AND kind='reset' AND expires_at > datetime('now')").get(sha(String(ctx.url.searchParams.get('token') || ''))) }));
route('POST', '/api/auth/reset', async (ctx) => {
  rateLimit(`reset:${ctx.ip}`, 10, 3600000);
  const b = await readJson(ctx.req), pw = String(b.password || '');
  if (pw.length < 10) bad('Use a password of at least 10 characters.');
  const uid = useToken(b.token, 'reset');
  if (!uid) bad('That link has expired or was already used. Ask for a new one.');
  q('UPDATE users SET pass_hash=?, email_verified=1 WHERE id=?').run(await hashPasswordAsync(pw), uid);
  q('DELETE FROM sessions WHERE user_id=?').run(uid);
  return { ok: true };
});
route('POST', '/api/me/totp/setup', async (ctx) => {
  const u = needUser(ctx), b = await readJson(ctx.req);
  if (u.totp_enabled) bad('Two-step sign-in is already on.');
  rateLimit(`pw:${u.id}`, 10, 900000);
  if (!(await checkPasswordAsync(String(b.password || ''), u.pass_hash))) bad('Enter your password to set up two-step sign-in.');
  const secret = b32encode(crypto.randomBytes(20));
  q('UPDATE users SET totp_secret=? WHERE id=?').run(secret, u.id);
  const qrUri = `otpauth://totp/${encodeURIComponent(CFG.siteName)}:${encodeURIComponent(u.email)}?secret=${secret}&issuer=${encodeURIComponent(CFG.siteName)}`;
  let code = null; try { code = qr.path(qrUri); } catch { /* the setup key still works without the picture */ }
  return { secret, qr: code, uri: `otpauth://totp/${encodeURIComponent(CFG.siteName)}:${encodeURIComponent(u.email)}?secret=${secret}&issuer=${encodeURIComponent(CFG.siteName)}` };
});
route('POST', '/api/me/totp/enable', async (ctx) => {
  const u = needUser(ctx), b = await readJson(ctx.req);
  rateLimit(`pw:${u.id}`, 10, 900000);
  if (!u.totp_secret || !useTotp(u, b.code)) bad('That code is not right. Enter the current 6-digit code from the app.');
  q('UPDATE users SET totp_enabled=1 WHERE id=?').run(u.id); dropOtherSessions(ctx, u.id);
  return { ok: true };
});
route('POST', '/api/me/totp/disable', async (ctx) => {
  const u = needUser(ctx), b = await readJson(ctx.req);
  rateLimit(`pw:${u.id}`, 10, 900000);
  if (!(await checkPasswordAsync(String(b.password || ''), u.pass_hash))) bad('Your password is not right.');
  q("UPDATE users SET totp_enabled=0, totp_secret='', totp_last_step=0 WHERE id=?").run(u.id);
  return { ok: true };
});
// ---------------------------------------------------------------- WhatsApp
// Private chats on one business number. A member connects by sending a one-time code from their own WhatsApp, which proves the number is theirs
// and records their consent. New deals go to connected members; an assistant answers their questions and passes requests to sellers and the team.
const WA_ONLY = 'whatsapp.invalid'; // the placeholder address of someone who joined by WhatsApp and has not given an email
const waName = (u) => u.name || (String(u.email).endsWith(`@${WA_ONLY}`) ? `WhatsApp number ending ${String(u.wa_phone || u.email).replace(/\D/g, '').slice(-4)}` : u.email);
// A ceiling on what WhatsApp can cost in a calendar month. Every outbound message is counted at Meta's published rate for its kind
// (a template at the marketing rate, the dearest), and nothing more is sent once the estimate would pass the ceiling.
const WA_CAP = Number(env('WA_MONTHLY_CAP', '20')), WA_RATE = { template: Number(env('WA_TEMPLATE_RATE', '0.025')), reply: Number(env('WA_REPLY_RATE', '0.0034')) };
function waSpend() {
  const c = (w) => q(`SELECT COUNT(*) c FROM wa_messages WHERE direction='out' AND body ${w} AND created_at >= date('now','start of month')`).get().c;
  const templates = c("LIKE '[template]%'"), replies = c("NOT LIKE '[template]%' AND body NOT LIKE '[refused%' AND body NOT LIKE '[not delivered]%'");
  return { template_set: wa.hasTemplate(), templates, replies, spent: Math.round((templates * WA_RATE.template + replies * WA_RATE.reply) * 100) / 100, cap: WA_CAP };
}
// The admins are told once at 80% of the ceiling and once when it is reached. Members are told nothing.
function waCapNotice(spent) {
  const month = new Date().toISOString().slice(0, 7), level = spent >= WA_CAP - 0.001 ? 100 : spent >= WA_CAP * 0.8 ? 80 : 0; if (!level) return;
  const key = `wacap:${month}`, sent = Number((q('SELECT json FROM nyc_cache WHERE key=?').get(key) || {}).json || 0); if (sent >= level) return;
  q("INSERT INTO nyc_cache (key, json, fetched_at) VALUES (?, ?, datetime('now','+400 days')) ON CONFLICT(key) DO UPDATE SET json=excluded.json, fetched_at=excluded.fetched_at").run(key, String(level));
  const body = level === 100 ? `WhatsApp has reached this month's $${WA_CAP} ceiling (about $${spent.toFixed(2)} so far). Nothing more will be sent on WhatsApp until the 1st. Email alerts are not affected.`
    : `WhatsApp is at about $${spent.toFixed(2)} of this month's $${WA_CAP} ceiling. Sending stops when the ceiling is reached and starts again on the 1st.`;
  for (const a of q("SELECT email FROM users WHERE role='admin' AND disabled=0").all()) sendEmail(a.email, `${CFG.siteName}: WhatsApp spending at ${level}% of the monthly ceiling`, `${body}\n\nThe ceiling is the WA_MONTHLY_CAP setting. The figure is an estimate from Meta's published rates, counted high.\n\n${CFG.baseUrl}/admin`);
}
const waCapOk = (kind) => { const now = waSpend().spent, ok = now + WA_RATE[kind] <= WA_CAP; try { waCapNotice(ok ? now + WA_RATE[kind] : WA_CAP); } catch (e) { console.error('[whatsapp ceiling notice]', e.message); } if (!ok) console.error('[whatsapp held] monthly ceiling reached'); return ok; };
const waOut = (userId, phone, body) => q("INSERT INTO wa_messages (user_id, phone, direction, body) VALUES (?,?, 'out', ?)").run(userId, phone, str(body, 4000));
async function waSay(u, phone, body) { if (!waCapOk('reply')) return false; waOut(u ? u.id : null, phone, body); return wa.sendText(phone, body); }
// Last check before anything about a deal leaves on WhatsApp: no address, name, phone, email or outside link, whatever produced the text.
const waSealed = (text, u) => identifies(text, sealedWords(u ? u.id : 0)); // a lister may be told about their own deal
const waWindowOpen = (u) => !!u.wa_last_in && u.wa_last_in > new Date(Date.now() - 23.5 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
// Free text is only allowed within 24 hours of the member's last message; outside it WhatsApp requires the approved template.
// A deal the way it reads in a WhatsApp feed: where, what, how big, the terms that matter, the price, a short link. Nothing that
// identifies the building or the seller: those open after the confidentiality agreement.
const priceWords = (v) => (v >= 1e6 ? `${(v / 1e6).toFixed(v >= 1e7 ? 1 : 2).replace(/\.?0+$/, '')}M` : v >= 1e3 ? `${Math.round(v / 1e3)}K` : String(v));
function dealBlurb(l) {
  const kind = String(l.asset_type || 'property').toLowerCase(), first = String(l.summary || '').split(/(?<=[.!?])\s+/)[0] || '';
  // The lister's own headline leads when it is short and already says where and what; otherwise place and type do.
  const head = l.title && l.title.length <= 110 ? String(l.title).replace(/[.!?]+$/, '') : '', said = (re) => re.test(head);
  const bits = [head || `${l.city}, ${l.state} ${l.is_portfolio && l.property_count ? `${l.property_count}-property ${kind} portfolio` : kind}`, head && !said(new RegExp(String(l.city).replace(/[^A-Za-z ]/g, ''), 'i')) ? `${l.city}, ${l.state}` : '',
    l.units && !said(/\b(units?|keys?|apartments?|rooms?)\b/i) ? `${Number(l.units).toLocaleString('en-US')} units` : '', l.sqft ? `${Number(l.sqft).toLocaleString('en-US')} SF` : '', l.year_built ? `Built ${l.year_built}` : '',
    l.noi ? `NOI $${priceWords(l.noi)}` : '', l.cap_rate ? `${l.cap_rate}% cap` : '', first && first.length <= 160 ? first.replace(/[.!?]+$/, '') : '',
    l.price ? `Asking $${priceWords(l.price)}` : 'Price on request'].filter(Boolean);
  return `${bits.join('. ')}. ${CFG.baseUrl.replace(/^https?:\/\//, '')}/d/${l.id}`;
}
const openCover = (l) => { try { visibleOrThrow(l, null); const c = q("SELECT id FROM files WHERE listing_id=? AND kind='photo' ORDER BY created_at LIMIT 1").get(l.id); return c ? `${CFG.baseUrl}/files/${c.id}` : fs.existsSync(aerialPath(l.id, 'area')) ? `${CFG.baseUrl}/files/aerial/${l.id}/area.jpg` : ''; } catch { return ''; } };
function waDeal(u, l, lead) {
  if (!wa.enabled() || !u.wa_phone || !u.wa_optin_at || u.disabled) return false;
  const facts = [`${l.city}, ${l.state}`, l.asset_type, `$${Number(l.price || 0).toLocaleString('en-US')}`, l.units ? `${l.units} units` : '', l.cap_rate ? `${l.cap_rate}% cap` : ''].filter(Boolean).join(' | ');
  const link = `${CFG.baseUrl}/deals/${l.id}`;
  // WhatsApp answers after the alert is logged. A refusal is written under it, so the admin page shows an alert that never left.
  const refused = (ok) => { if (!ok) { try { waOut(u.id, u.wa_phone, `[refused by WhatsApp] ${l.title}`); } catch (e) { console.error(e); } } };
  if (waSealed(`${l.title} ${facts}`, null)) { console.error('[whatsapp held] deal', l.id, 'public text identifies the property or seller'); return false; }
  if (waWindowOpen(u)) {
    const blurb = dealBlurb(l), photo = openCover(l);
    if (waSealed(blurb, null)) { waSay(u, u.wa_phone, `${lead}: ${l.title}\n${facts}\n${link}\n\nReply STOP to turn these off.`); return true; }
    if (photo) { if (!waCapOk('reply')) return false; waOut(u.id, u.wa_phone, `[photo] ${blurb}`); wa.sendImage(u.wa_phone, photo, `${blurb}\n\nReply STOP to turn these off.`).then(refused).catch(() => refused(false)); } else waSay(u, u.wa_phone, `${blurb}\n\nReply STOP to turn these off.`);
    return true;
  }
  if (!wa.hasTemplate() || !waCapOk('template')) return false;
  waOut(u.id, u.wa_phone, `[template] ${l.title} | ${facts} | ${link}`); wa.sendTemplate(u.wa_phone, [l.title, facts, link]).then(refused).catch(() => refused(false)); return true;
}
const waFacts = (l) => ({ deal_id: l.id, deal_no: dealNo(l.id), title: l.title, city: l.city, state: l.state, asset_type: l.asset_type, asking_price: l.price, units: l.units, square_feet: l.sqft, cap_rate: l.cap_rate, noi: l.noi, year_built: l.year_built, status: l.status, link: `${CFG.baseUrl}/deals/${l.id}` });
function waTool(u, name, input) {
  const visible = (l) => l && !l.deleted_at && ['live', 'under_contract'].includes(l.status) && canSeeEarly(l, u);
  const signed = (l) => !!q('SELECT 1 FROM ndas WHERE listing_id=? AND user_id=?').get(l.id, u.id);
  if (name === 'list_deals') {
    const st = str(input.state, 2).toUpperCase(), at = str(input.asset_type, 40).toLowerCase();
    const rows = q("SELECT * FROM listings WHERE status='live' AND deleted_at IS NULL ORDER BY COALESCE(public_at, published_at) DESC LIMIT 200").all()
      .filter((l) => visible(l) && (!st || l.state === st) && (!at || String(l.asset_type).toLowerCase().includes(at)));
    return { count: rows.length, deals: rows.slice(0, 8).map(waFacts), all_deals: `${CFG.baseUrl}/deals` };
  }
  if (name === 'deal_details') {
    const l = q('SELECT * FROM listings WHERE id=?').get(Number(input.deal_id) || 0);
    if (!visible(l)) return { error: 'No deal with that number is available to this member.' };
    return { ...waFacts(l), summary: str(l.summary, 600), member_has_signed_agreement: signed(l), note: 'Address, seller and documents are in the deal room at the link after signing.' };
  }
  if (name === 'my_status') {
    return {
      signed_agreements: q('SELECT l.id deal_id, l.title, l.status FROM ndas n JOIN listings l ON l.id=n.listing_id WHERE n.user_id=? AND l.deleted_at IS NULL ORDER BY n.id DESC LIMIT 10').all(u.id),
      offers: q('SELECT l.id deal_id, l.title, o.price, o.status FROM offers o JOIN listings l ON l.id=o.listing_id WHERE o.buyer_id=? ORDER BY o.id DESC LIMIT 10').all(u.id),
      buy_boxes: q('SELECT COUNT(*) c FROM criteria WHERE user_id=?').get(u.id).c, plan: u.plan, dashboard: `${CFG.baseUrl}/dashboard`,
    };
  }
  if (name === 'request_meeting') {
    const l = q('SELECT * FROM listings WHERE id=?').get(Number(input.deal_id) || 0);
    if (!visible(l)) return { error: 'No deal with that number is available to this member.' };
    if (l.owner_id === u.id) return { error: 'This is the member\'s own listing.' };
    if (!signed(l)) return { error: 'The member has not signed the confidentiality agreement for this deal. They must sign on the site first.', link: `${CFG.baseUrl}/deals/${l.id}` };
    if (q("SELECT COUNT(*) c FROM wa_requests WHERE user_id=? AND created_at > datetime('now','-1 day')").get(u.id).c >= 10) return { error: 'Too many requests today. Offer to pass the member to the team.' };
    const kind = input.kind === 'tour' ? 'tour' : 'call', times = line(input.times, 300), note = line(input.note, 300);
    q('INSERT INTO wa_requests (user_id, listing_id, kind, detail) VALUES (?,?,?,?)').run(u.id, l.id, kind, `${times}${note ? ` | ${note}` : ''}`);
    q('INSERT INTO messages (listing_id, buyer_id, sender_id, body) VALUES (?,?,?,?)').run(l.id, u.id, u.id, `Request for a ${kind}, sent through the ${CFG.siteName} WhatsApp assistant.\nSuggested times: ${times}${note ? `\nNote: ${note}` : ''}`);
    notify(l.owner_id, l.id, 'message', `${u.name} asked for a ${kind} on "${l.title}". Suggested times: ${times}. Answer in the deal's messages.`, true);
    return { ok: true, passed_to: 'the seller, through the deal room messages', where_the_answer_arrives: `${CFG.baseUrl}/deals/${l.id}` };
  }
  if (name === 'handoff_to_team') { waHandoff(u, line(input.reason, 300)); return { ok: true, note: 'A person will follow up by WhatsApp or email.' }; }
  return { error: 'Unknown tool.' };
}
function waHandoff(u, reason) {
  q("INSERT INTO wa_requests (user_id, listing_id, kind, detail) VALUES (?, NULL, 'team', ?)").run(u.id, reason);
  for (const a of q("SELECT id FROM users WHERE role='admin' AND disabled=0").all()) notify(a.id, null, 'whatsapp', `${waName(u)} asked for a person on WhatsApp: ${reason || 'no reason given'}. See Admin, WhatsApp.`, true);
}
function waHistory(u) {
  // The newest messages, oldest first, merged so that turns alternate and the first is the member's.
  const rows = q("SELECT direction, body FROM wa_messages WHERE user_id=? AND direction IN ('in','out','team') AND body NOT LIKE '[template]%' ORDER BY id DESC LIMIT 14").all(u.id).reverse(), out = [];
  for (const r of rows) {
    const role = r.direction === 'in' ? 'user' : 'assistant', last = out[out.length - 1];
    if (!out.length && role !== 'user') continue;
    if (last && last.role === role) last.content += `\n${r.body}`; else out.push({ role, content: r.body });
  }
  while (out.length && out[out.length - 1].role !== 'user') out.pop();
  return out;
}
async function waInbound(m) {
  const phone = String(m.from || '').replace(/\D/g, ''); if (!phone || !m.id) return;
  const text = m.type === 'text' ? str(m.text && m.text.body, 2000) : '';
  let u = q("SELECT * FROM users WHERE wa_phone=? AND disabled=0").get(phone);
  if (!q("INSERT OR IGNORE INTO wa_messages (user_id, phone, direction, body, wa_id) VALUES (?,?, 'in', ?, ?)").run(u ? u.id : null, phone, text || `[${line(m.type, 20)}]`, String(m.id)).changes) return; // delivered twice
  const join = text.toUpperCase().match(/^JOIN\s+(\d{6})$/);
  if (join) {
    const who = q("SELECT * FROM users WHERE wa_code=? AND wa_code_at > datetime('now','-30 minutes') AND disabled=0").get(join[1]);
    if (!who) return waSay(u, phone, `That code is not valid or has expired. Get a new one at ${CFG.baseUrl}/alerts`);
    q("UPDATE users SET wa_phone='', wa_optin_at=NULL WHERE wa_phone=? AND id != ?").run(phone, who.id);
    q("UPDATE users SET wa_phone=?, wa_optin_at=datetime('now'), wa_last_in=datetime('now'), wa_code='', wa_code_at=NULL WHERE id=?").run(phone, who.id);
    q('UPDATE wa_messages SET user_id=? WHERE wa_id=?').run(who.id, String(m.id));
    const hi = who.name ? `, ${who.name.split(' ')[0]}` : '';
    return waSay(who, phone, wa.assistantOn() ? `You're connected${hi}. Save this number as ${CFG.siteName} so you know it's us. New ${CFG.siteName} deals will arrive here, and you can ask me about deals, your agreements and offers, or to set up a call or tour with a seller. I'm an automated assistant. Type TEAM for a person, STOP to turn this off.`
      : `You're connected${hi}. Save this number as ${CFG.siteName} so you know it's us. New deals will arrive here. Send a message any time and the ${CFG.siteName} team will reply. Type STOP to turn this off.`);
  }
  // WhatsApp alone is enough: JOIN from a number we do not know makes it a subscriber. Writing to us first is the person's consent.
  if (!u && /^(JOIN|START|SUBSCRIBE|DEALS)\b/.test(text.toUpperCase().trim())) {
    const id = Number(q("INSERT INTO users (email, pass_hash, name, role, email_verified, ref_code, lite, source, deal_emails, wa_phone, wa_optin_at, wa_last_in) VALUES (?,?, '', 'buyer', 0, ?, 1, 'whatsapp', 0, ?, datetime('now'), datetime('now'))")
      .run(`${phone}@${WA_ONLY}`, hashPassword(crypto.randomBytes(24).toString('hex')), crypto.randomBytes(4).toString('hex'), phone).lastInsertRowid);
    q('UPDATE wa_messages SET user_id=? WHERE wa_id=?').run(id, String(m.id));
    return waSay(q('SELECT * FROM users WHERE id=?').get(id), phone, `You're in. New ${CFG.siteName} deals will arrive here the day they are listed. Save this number as ${CFG.siteName} so you know it's us.\n\nWant them by email too? Reply with your email address.\n\nSend a message any time and the team will reply. Type STOP to turn this off.`);
  }
  if (!u) {
    if (q("SELECT COUNT(*) c FROM wa_messages WHERE phone=? AND direction='out' AND created_at > datetime('now','-1 day')").get(phone).c >= 3) return;
    return waSay(null, phone, `This number is not connected to a ${CFG.siteName} account. Reply JOIN to get new deals here, or connect your account at ${CFG.baseUrl}/alerts`);
  }
  q("UPDATE users SET wa_last_in=datetime('now') WHERE id=?").run(u.id); u = q('SELECT * FROM users WHERE id=?').get(u.id);
  const word = text.toUpperCase().replace(/[^A-Z]/g, '');
  // A member who is already connected and writes JOIN or DEALS is asking what there is: alerts are switched on and the live deals are sent.
  if (['JOIN', 'DEALS', 'SUBSCRIBE'].includes(word)) {
    if (!u.wa_optin_at) q("UPDATE users SET wa_optin_at=datetime('now') WHERE id=?").run(u.id);
    const live = q("SELECT * FROM listings WHERE status='live' AND deleted_at IS NULL ORDER BY COALESCE(public_at, published_at) DESC LIMIT 20").all().filter((l) => canSeeEarly(l, u)).map((l) => dealBlurb(l)).filter((t) => !waSealed(t, null)).slice(0, 3);
    return waSay(u, phone, live.length ? `You're connected, and new deals arrive here the day they are listed. On the desk now:\n\n${live.join('\n\n')}\n\nType STOP to turn this off.` : `You're connected. Nothing is on the desk right now; new deals arrive here the day they are listed. Type STOP to turn this off.`);
  }
  if (['STOP', 'UNSUBSCRIBE', 'CANCEL'].includes(word)) { q('UPDATE users SET wa_optin_at=NULL WHERE id=?').run(u.id); return waSay(u, phone, `Done. ${CFG.siteName} will not send you deals on WhatsApp. Type START to turn them back on.`); }
  if (word === 'START') { q("UPDATE users SET wa_optin_at=datetime('now') WHERE id=?").run(u.id); return waSay(u, phone, 'New deals are back on. Type STOP any time.'); }
  if (['TEAM', 'HUMAN', 'AGENT', 'PERSON'].includes(word)) { waHandoff(u, 'Asked for a person'); return waSay(u, phone, `I've passed this to the ${CFG.siteName} team. Someone will follow up here or by email.`); }
  // A WhatsApp-only subscriber who replies with an email address adds email alerts.
  if (u.lite && u.email.endsWith(`@${WA_ONLY}`) && isEmail(text.trim().toLowerCase()) && !/\s/.test(text.trim())) {
    const em = text.trim().toLowerCase();
    if (q('SELECT 1 FROM users WHERE email=?').get(em)) return waSay(u, phone, `That email already gets ${CFG.siteName} deals or has an account. You're all set here on WhatsApp.`);
    q('UPDATE users SET email=?, deal_emails=1, email_verified=? WHERE id=?').run(em, CFG.requireVerified ? 0 : 1, u.id);
    if (CFG.confirmForEmail) sendVerification(q('SELECT * FROM users WHERE id=?').get(u.id), `start getting new ${CFG.siteName} deals by email`);
    return waSay(u, phone, CFG.confirmForEmail ? `Thanks. We sent a link to ${em}. Open it and deals will reach your inbox too.` : `Thanks. New deals will reach ${em} too.`);
  }
  if (!text) return waSay(u, phone, 'I can only read text messages. Type your question, or TEAM for a person.');
  if (q("SELECT COUNT(*) c FROM wa_messages WHERE user_id=? AND direction='out' AND created_at > datetime('now','-1 day')").get(u.id).c >= 60) return;
  if (!wa.assistantOn()) { waHandoff(u, text.slice(0, 200)); // With no assistant the team answers by hand: acknowledge once, not after every message in a conversation.
    const acked = q("SELECT 1 FROM wa_messages WHERE user_id=? AND (direction='team' OR (direction='out' AND body LIKE 'Thanks. Your message is with%')) AND created_at > datetime('now','-2 hours')").get(u.id);
    return acked ? true : waSay(u, phone, `Thanks. Your message is with the ${CFG.siteName} team and someone will reply here. You can also see everything at ${CFG.baseUrl}/dashboard`); }
  let reply = '';
  try { reply = await wa.converse({ site: CFG.siteName, base: CFG.baseUrl, member: u.name, history: waHistory(u), runTool: (n, i) => waTool(u, n, i) }); } catch (e) { console.error('[whatsapp assistant]', e.message); }
  const held = reply && waSealed(reply, u);
  if (held) {
    console.error('[whatsapp held] reply to user', u.id, 'contained', held);
    q("INSERT INTO wa_messages (user_id, phone, direction, body) VALUES (?,?, 'held', ?)").run(u.id, phone, str(reply, 4000));
    waHandoff(u, `An assistant reply was held back because it contained ${held}. Read the chat and answer the member yourself.`);
    return waSay(u, phone, `I can't share that here. Addresses, names and documents open in the deal room on ${CFG.siteName} after you sign the confidentiality agreement. I've asked the team to follow up. ${CFG.baseUrl}/deals`);
  }
  return waSay(u, phone, reply || `Sorry, I could not answer that just now. Type TEAM for a person, or see ${CFG.baseUrl}/dashboard`);
}
route('GET', '/api/whatsapp/webhook', (ctx) => {
  const p = ctx.url.searchParams;
  if (!wa.enabled() || p.get('hub.mode') !== 'subscribe' || p.get('hub.verify_token') !== wa.VERIFY) bad('Not found.', 404);
  ctx.res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); ctx.res.end(String(p.get('hub.challenge') || ''));
});
route('POST', '/api/whatsapp/webhook', async (ctx) => {
  if (!wa.enabled()) bad('Not found.', 404);
  const raw = await readBody(ctx.req, 1024 * 1024);
  if (!wa.verifySignature(raw, ctx.req.headers['x-hub-signature-256'])) bad('Bad signature.', 400);
  let ev; try { ev = JSON.parse(raw.toString('utf8')); } catch { bad('Bad event.'); }
  const msgs = [];
  for (const e of (ev && ev.entry) || []) for (const c of e.changes || []) for (const m of (c.value && c.value.messages) || []) msgs.push(m);
  // WhatsApp reports a message it accepted but could not deliver. That is written to the log, so the admin page shows it.
  try {
    for (const e of (ev && ev.entry) || []) for (const c of e.changes || []) for (const st of (c.value && c.value.statuses) || []) {
      if (st.status !== 'failed') continue;
      const phone = String(st.recipient_id || '').replace(/\D/g, ''), u = phone ? q('SELECT id FROM users WHERE wa_phone=?').get(phone) : null, er = (st.errors || [])[0] || {};
      if (u) waOut(u.id, phone, `[not delivered] WhatsApp could not deliver a message: ${str(er.title || er.message || 'no reason given', 200)}${er.code ? ` (code ${Number(er.code)})` : ''}`);
    }
  } catch (e2) { console.error('[whatsapp status]', e2.message); }
  // Answer Meta at once and do the work afterwards; a slow reply makes Meta send the event again.
  setImmediate(async () => { for (const m of msgs.slice(0, 20)) { try { await waInbound(m); } catch (e) { console.error('[whatsapp inbound]', e); } } });
  return { ok: true };
});
route('POST', '/api/me/whatsapp/code', (ctx) => {
  const u = needVerified(ctx); if (!wa.enabled()) bad('WhatsApp is not set up yet.', 503);
  rateLimit(`wacode:${u.id}`, 10, 3600000);
  return waJoin(u);
});
route('DELETE', '/api/me/whatsapp', (ctx) => {
  const u = needUser(ctx); q("UPDATE users SET wa_phone='', wa_optin_at=NULL, wa_code='', wa_code_at=NULL WHERE id=?").run(u.id);
  return { user: publicUser(q('SELECT * FROM users WHERE id=?').get(u.id)) };
});
route('GET', '/api/admin/whatsapp', (ctx) => {
  needAdmin(ctx);
  return {
    on: wa.enabled(), assistant: wa.assistantOn(), template: wa.hasTemplate(), connected: q("SELECT COUNT(*) c FROM users WHERE wa_phone != '' AND wa_optin_at IS NOT NULL").get().c,
    requests: q("SELECT r.id, r.kind, r.detail, r.status, r.created_at, u.name, u.email, l.title FROM wa_requests r JOIN users u ON u.id=r.user_id LEFT JOIN listings l ON l.id=r.listing_id ORDER BY r.id DESC LIMIT 50").all(),
    messages: q('SELECT m.direction, m.body, m.created_at, u.name FROM wa_messages m LEFT JOIN users u ON u.id=m.user_id ORDER BY m.id DESC LIMIT 100').all(),
    // One chat per connected member who has written in the last 30 days, newest first, for the team to read and answer.
    chats: q("SELECT u.id, u.name, u.email, u.company, u.wa_last_in, u.wa_phone FROM users u WHERE u.wa_phone != '' AND u.wa_last_in > datetime('now','-30 days') ORDER BY u.wa_last_in DESC LIMIT 40").all().map((u) => ({
      user_id: u.id, name: waName(u), email: String(u.email).endsWith(`@${WA_ONLY}`) ? '' : u.email, company: u.company, last_in: u.wa_last_in, window_open: waWindowOpen(u), waiting: (q('SELECT direction FROM wa_messages WHERE user_id=? ORDER BY id DESC LIMIT 1').get(u.id) || {}).direction === 'in',
      messages: q('SELECT direction, body, created_at FROM wa_messages WHERE user_id=? ORDER BY id DESC LIMIT 30').all(u.id).reverse() })),
  };
});
// A reply typed by the team. WhatsApp only allows free text within 24 hours of the member's last message.
route('POST', '/api/admin/whatsapp/reply', async (ctx) => {
  const admin = needAdmin(ctx), b = await readJson(ctx.req), body = str(b.body, 4000), u = q("SELECT * FROM users WHERE id=? AND wa_phone != '' AND disabled=0").get(Number(b.user_id)) || bad('That member is not connected on WhatsApp.', 404);
  if (!wa.enabled()) bad('WhatsApp is not set up yet.');
  if (!body) bad('Write a reply first.');
  if (!waWindowOpen(u)) bad(`${waName(u)} last wrote more than 24 hours ago, and WhatsApp only allows a reply within 24 hours.${String(u.email).endsWith(`@${WA_ONLY}`) ? '' : ` Email them at ${u.email} instead.`}`, 409);
  rateLimit(`wareply:${admin.id}`, 120, 3600000);
  const found = waSealed(body, u);
  if (found && !b.confirm) bad(`This reply contains ${found}. Addresses, names and contact details normally stay in the deal room until the confidentiality agreement is signed. Send it anyway?`, 409, { confirm: true });
  if (!(await wa.sendText(u.wa_phone, body))) bad('WhatsApp did not accept the message. Try again in a minute.', 502);
  q("INSERT INTO wa_messages (user_id, phone, direction, body) VALUES (?,?, 'team', ?)").run(u.id, u.wa_phone, body);
  q("UPDATE wa_requests SET status='done' WHERE user_id=? AND kind='team' AND status='open'").run(u.id);
  return { ok: true };
});
route('POST', '/api/admin/whatsapp/requests/(\\d+)', (ctx, id) => { needAdmin(ctx); q("UPDATE wa_requests SET status='done' WHERE id=?").run(Number(id)); return { ok: true }; });

const unsubscribe = (ctx) => {
  const p = ctx.url.searchParams, u = q('SELECT id, unsub_key FROM users WHERE id=?').get(Number(p.get('u')) || 0), k = String(p.get('k') || '');
  if (!u || !u.unsub_key || k.length !== u.unsub_key.length || !crypto.timingSafeEqual(Buffer.from(k), Buffer.from(u.unsub_key))) bad('That link is not valid. Sign in and turn the emails off under Dashboard, Account.', 400);
  const news = p.get('t') === 'news';
  q(`UPDATE users SET ${news ? 'news_emails' : 'deal_emails'}=0 WHERE id=?`).run(u.id);
  return { ok: true, news };
};
route('GET', '/api/unsubscribe', unsubscribe);
route('POST', '/api/unsubscribe', unsubscribe);
route('GET', '/api/me', (ctx) => ({
  referrals: ctx.user ? q('SELECT COUNT(*) c FROM users WHERE referred_by=?').get(ctx.user.id).c : 0,
  user: publicUser(ctx.user),
  unread: ctx.user ? q('SELECT COUNT(*) c FROM notifications WHERE user_id=? AND is_read=0').get(ctx.user.id).c : 0,
}));
route('PATCH', '/api/me', async (ctx) => {
  const u = needUser(ctx), b = await readJson(ctx.req);
  const name = line(b.name, 120); if (name.length < 2) bad('Enter your name.');
  if (b.new_password) {
    rateLimit(`pw:${u.id}`, 10, 900000);
    if (!(await checkPasswordAsync(String(b.current_password || ''), u.pass_hash))) bad('Your current password is not right. Nothing was changed.');
    if (String(b.new_password).length < 10) bad('Use a password of at least 10 characters.');
  }
  q('UPDATE users SET name=?, company=?, phone=?, all_cash=?, buyer_profile=?, deal_emails=? WHERE id=?').run(name, line(b.company, 120), line(b.phone, 40), b.all_cash ? 1 : 0, str(b.buyer_profile, 1500), b.deal_emails === undefined ? u.deal_emails : (b.deal_emails ? 1 : 0), u.id);
  if (b.news_emails !== undefined) q('UPDATE users SET news_emails=? WHERE id=?').run(b.news_emails ? 1 : 0, u.id);
  if (b.new_password) {
    q('UPDATE users SET pass_hash=? WHERE id=?').run(await hashPasswordAsync(String(b.new_password)), u.id);
    dropOtherSessions(ctx, u.id); // anyone else signed in to this account is signed out
  }
  return { user: publicUser(q('SELECT * FROM users WHERE id=?').get(u.id)) };
});

// --- browse
route('GET', '/api/listings', (ctx) => {
  const p = ctx.url.searchParams, u = ctx.user;
  const where = ["status IN ('live','under_contract')", "(public_at IS NULL OR public_at <= datetime('now') OR ?=1 OR EXISTS (SELECT 1 FROM early_access e WHERE e.listing_id=listings.id AND e.user_id=?))"];
  const args = [u && (u.plan === 'pro' || isAdmin(u)) ? 1 : 0, u ? u.id : 0];
  const multi = (key, col, allowed) => {
    const vals = (p.get(key) || '').split(',').filter((v) => allowed.includes(v));
    if (vals.length) { where.push(`${col} IN (${vals.map(() => '?').join(',')})`); args.push(...vals); }
  };
  multi('state', 'state', STATES); multi('asset_type', 'asset_type', ASSET_TYPES); multi('deal_type', 'deal_type', Object.keys(DEAL_TYPES));
  const range = (key, col, op) => { const v = Number(p.get(key)); if (p.get(key) && Number.isFinite(v)) { where.push(`${col} ${op} ?`); args.push(v); } };
  range('price_min', 'price', '>='); range('price_max', 'price', '<='); range('units_min', 'units', '>='); range('cap_min', 'cap_rate', '>=');
  if (p.get('portfolio') === '1') where.push('is_portfolio=1');
  // Area: a borough, all of New York City, or everything outside it.
  const area = str(p.get('area'), 20), ab = boroBy(area), inCity = (cs) => `(state='NY' AND (${cs.map(() => 'lower(city) LIKE ?').join(' OR ')}))`, pat = (cs) => cs.map((c) => `%${c}%`);
  if (ab && area === ab.slug) { where.push(inCity(ab.cities)); args.push(...pat(ab.cities)); }
  else if (area === 'nyc' || area === 'outside') { const all = BOROUGHS.flatMap((x) => x.cities); where.push(`${area === 'outside' ? 'NOT ' : ''}${inCity(all)}`); args.push(...pat(all)); }
  const text = str(p.get('q'), 80);
  if (text) {
    const like = `%${text.replace(/[%_]/g, '')}%`, st = STATE_NAMES[text.toLowerCase()] || (STATES.includes(text.toUpperCase()) ? text.toUpperCase() : '');
    where.push('(title LIKE ? OR summary LIKE ? OR city LIKE ? OR state = ?)'); args.push(like, like, like, st);
  }
  const sort = { newest: 'featured DESC, published_at DESC', price_asc: 'price ASC', price_desc: 'price DESC', cap_desc: 'cap_rate DESC', units_desc: 'units DESC' }[p.get('sort')] || 'featured DESC, published_at DESC';
  const per = int(p.get('per'), 25, 1, 50), page = int(p.get('page'), 1, 1, 100000);
  const w = where.join(' AND ');
  const total = q(`SELECT COUNT(*) c FROM listings WHERE ${w}`).get(...args).c;
  const rows = q(`SELECT * FROM listings WHERE ${w} ORDER BY ${sort}, id DESC LIMIT ? OFFSET ?`).all(...args, per, (page - 1) * per);
  return { total, page, per, listings: rows.map(teaser), new_week: q(`SELECT COUNT(*) c FROM listings WHERE ${PUBLIC_LIVE} AND deleted_at IS NULL AND published_at > datetime('now','-7 days')`).get().c };
});
route('GET', '/api/markets', () => ({
  markets: q("SELECT state, COUNT(*) deals, MIN(price) min_price, MAX(price) max_price FROM listings WHERE status='live' AND (public_at IS NULL OR public_at <= datetime('now')) GROUP BY state ORDER BY deals DESC, state").all(),
}));
route('GET', '/api/listings/(\\d+)', (ctx, id) => {
  const l = getListing(id), a = visibleOrThrow(l, ctx.user);
  if (!a.owner && !ctx.url.searchParams.has('quiet')) q('UPDATE listings SET views=views+1 WHERE id=?').run(l.id);
  return { listing: fullView(l, ctx.user) };
});

// --- list a deal
// The short start: a handful of fields, and for a new lister the account is made from the contact details. The rest of the form is filled in on the draft.
route('POST', '/api/listings/start', async (ctx) => {
  const b = await readJson(ctx.req); let u = ctx.user;
  const cap = ['owner', 'agent', 'broker'].includes(b.lister_capacity) ? b.lister_capacity : '', asset = str(b.asset_type, 40), address = str(b.address, 200), city = line(b.city, 80), state = str(b.state || 'NY', 2).toUpperCase();
  const price = num(b.price, { label: 'Asking price', field: 'price' }), units = num(b.units, { max: 100000, label: 'Units or keys', field: 'units' }), owner = str(b.owner_of_record, 160);
  if (!cap) bad('Say whether you are the owner, the owner\'s authorized representative, or the listing broker.', 400, { field: 'lister_capacity' });
  if (!address) bad('Enter the property address. Buyers see it only after they sign the confidentiality agreement.', 400, { field: 'address' });
  if (!owner) bad('Enter the owner of record. Only our reviewers see it.', 400, { field: 'owner_of_record' });
  if (!ASSET_TYPES.includes(asset)) bad('Choose a property type.', 400, { field: 'asset_type' });
  if (!city) bad('Enter the city or borough.', 400, { field: 'city' });
  if (!STATES.includes(state)) bad('Choose a state.', 400, { field: 'state' });
  if (!price) bad('Enter the asking price.', 400, { field: 'price' });
  if (!u) {
    rateLimit(`signup:${ctx.ip}`, 10, 600000);
    u = await register(ctx, { email: b.contact_email, name: b.contact_name, phone: b.contact_phone, company: b.company, license_no: b.license_no, accept_terms: b.accept_terms, ref: b.ref }, { role: cap === 'broker' ? 'broker' : 'seller', pw: crypto.randomBytes(18).toString('base64url'), quiet: true, source: 'list' });
    // One email does both jobs: it proves the address and lets the lister choose a password.
    sendEmail(u.email, `${CFG.siteName}: your draft is saved`, `Your deal is saved as a draft on ${CFG.siteName}.\n\nChoose a password to confirm your email and get back to it at any time:\n\n${CFG.baseUrl}/reset?token=${makeToken(u.id, 'reset', 72)}\n\nThe link works for three days. Nothing is shown to buyers until you send the deal for review and we approve it.`);
  } else if (u.role === 'buyer') q("UPDATE users SET role='seller' WHERE id=?").run(u.id);
  if (q("SELECT COUNT(*) c FROM listings WHERE owner_id=? AND deleted_at IS NULL AND status NOT IN ('sold','withdrawn')").get(u.id).c >= MAX_OPEN_DEALS && !isAdmin(u)) bad(`You can have up to ${MAX_OPEN_DEALS} open deals. Withdraw or delete one first.`);
  const kind = asset.replace(' / development', '').toLowerCase(), title = line(units ? `${units}-${asset === 'Hospitality' ? 'key' : 'unit'} ${kind} property in ${city}` : `${asset} property in ${city}`, 120).replace(/^./, (c) => c.toUpperCase());
  const r = q("INSERT INTO listings (owner_id, status, deal_type, asset_type, title, city, state, address, price, units, contact_name, contact_phone, contact_email, lister_capacity, owner_of_record) VALUES (?, 'draft', ?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(u.id, cap === 'broker' ? 'broker' : 'direct', asset, title, city, state, address, price, units, line(b.contact_name, 120) || u.name, line(b.contact_phone, 40) || u.phone || '', line(b.contact_email, 160).toLowerCase() || u.email, cap, owner);
  return { id: Number(r.lastInsertRowid), user: publicUser(q('SELECT * FROM users WHERE id=?').get(u.id)), set_password: !ctx.user };
});
route('POST', '/api/listings', async (ctx) => {
  const u = needVerified(ctx), o = listingInput(await readJson(ctx.req)); listerNotNamed(o, u);
  if (q("SELECT COUNT(*) c FROM listings WHERE owner_id=? AND deleted_at IS NULL AND status NOT IN ('sold','withdrawn')").get(u.id).c >= MAX_OPEN_DEALS && !isAdmin(u)) bad(`You can have up to ${MAX_OPEN_DEALS} open deals. Withdraw or delete one first.`);
  if (u.role === 'buyer') q("UPDATE users SET role='seller' WHERE id=?").run(u.id);
  const cols = Object.keys(o);
  const r = q(`INSERT INTO listings (owner_id, status, ${cols.join(',')}) VALUES (?, 'draft', ${cols.map(() => '?').join(',')})`).run(u.id, ...cols.map((c) => o[c]));
  return { listing: fullView(getListing(r.lastInsertRowid), u) };
});
route('PATCH', '/api/listings/(\\d+)', async (ctx, id) => {
  const u = needUser(ctx), l = getListing(id);
  if (!access(l, u).owner) bad('You can only edit your own deals.', 403);
  const o = listingInput(await readJson(ctx.req)), cols = Object.keys(o); listerNotNamed(o, q('SELECT * FROM users WHERE id=?').get(l.owner_id) || u);
  if (l.status === 'sold') bad('A sold deal cannot be changed.');
  // What a reviewer approved cannot be changed on a live deal without another review. Price and the numbers can.
  const REVIEWED = ['title', 'city', 'state', 'asset_type', 'deal_type', 'address', 'summary', 'details', 'contact_name', 'contact_phone', 'contact_email', 'owner_of_record', 'lister_capacity', 'is_portfolio'];
  const changed = REVIEWED.filter((c) => String(o[c] ?? '') !== String(l[c] ?? ''));
  const recheck = ['live', 'under_contract'].includes(l.status) && changed.length > 0 && !isAdmin(u);
  q(`UPDATE listings SET ${cols.map((c) => `${c}=?`).join(',')} WHERE id=?`).run(...cols.map((c) => o[c]), l.id);
  if (recheck) {
    q("UPDATE listings SET status='pending', seller_verified=0 WHERE id=?").run(l.id);
    for (const a of q("SELECT id FROM users WHERE role='admin'").all()) notify(a.id, l.id, 'review', `A live deal was edited and is waiting for review again: ${o.title}`, true);
  }
  return { listing: fullView(getListing(id), u), sent_for_review: recheck };
});
route('POST', '/api/listings/(\\d+)/status', async (ctx, id) => {
  const u = needUser(ctx), l = getListing(id), b = await readJson(ctx.req), to = str(b.status, 20);
  if (!access(l, u).owner) bad('You can only change your own deals.', 403);
  const allowed = {
    draft: ['pending', 'withdrawn'], rejected: ['pending', 'withdrawn'], pending: ['withdrawn'],
    live: ['under_contract', 'sold', 'withdrawn'], under_contract: ['live', 'sold', 'withdrawn'], withdrawn: ['pending'], sold: [],
  }[l.status] || [];
  if (!allowed.includes(to)) bad('That change is not available for this deal.');
  if (to === 'pending') {
    rateLimit(`review:${u.id}`, 15, 86400000); needVerified(ctx);
    try { listingInput(l); } catch (e) { if (e instanceof HttpError) bad(`Finish the deal form before sending it for review. ${e.message}`, 400, e.extra); throw e; }
  }
  if (to === 'pending' && l.agreement_version !== LISTING_TERMS_VERSION) {
    if (!b.accept_listing_terms) bad('Accept the listing terms to send this deal for review.');
    q("UPDATE listings SET agreement_at=datetime('now'), agreement_version=? WHERE id=?").run(LISTING_TERMS_VERSION, l.id);
  }
  q('UPDATE listings SET status=? WHERE id=?').run(to, l.id);
  if (to !== 'live') q('UPDATE listings SET featured=0 WHERE id=?').run(l.id);
  if (to === 'live') q("UPDATE listings SET confirmed_at=datetime('now'), expiry_warned=0, warned_at=NULL WHERE id=?").run(l.id); // back from under contract: restart the clock
  if (to === 'pending') for (const a of q("SELECT id FROM users WHERE role='admin'").all()) notify(a.id, l.id, 'review', `Deal waiting for review: ${l.title}`, true);
  return { listing: fullView(getListing(id), u) };
});
route('POST', '/api/listings/(\\d+)/confirm', (ctx, id) => {
  const u = needUser(ctx), l = getListing(id);
  if (!access(l, u).owner) bad('You can only confirm your own deals.', 403);
  if (l.status !== 'live') bad('Only live deals need confirming.');
  q("UPDATE listings SET confirmed_at=datetime('now'), expiry_warned=0, warned_at=NULL WHERE id=?").run(l.id);
  return { listing: fullView(getListing(id), u) };
});
route('DELETE', '/api/listings/(\\d+)', (ctx, id) => {
  const u = needUser(ctx), l = getListing(id);
  if (!access(l, u).owner) bad('You can only delete your own deals.', 403);
  if (!['draft', 'rejected', 'withdrawn'].includes(l.status) && !isAdmin(u)) bad('Withdraw the deal before deleting it.');
  // Once anyone has signed, offered or written, the record is kept: the deal is hidden, not erased.
  const has = (t) => q(`SELECT 1 FROM ${t} WHERE listing_id=? LIMIT 1`).get(l.id);
  if (has('ndas') || has('offers') || has('messages')) { q("UPDATE listings SET status='withdrawn', deleted_at=datetime('now') WHERE id=?").run(l.id); return { ok: true, kept_records: true }; }
  for (const f of q('SELECT id FROM files WHERE listing_id=?').all(l.id)) fs.rm(path.join(CFG.dataDir, 'uploads', f.id), { force: true }, () => {});
  q('DELETE FROM listings WHERE id=?').run(l.id);
  return { ok: true };
});

// --- files
route('PUT', '/api/listings/(\\d+)/files', async (ctx, id) => {
  const u = needUser(ctx), l = getListing(id);
  if (!access(l, u).owner) bad('You can only add files to your own deals.', 403);
  // 'source' is the original material a deal was written up from (a broker's offering memorandum, say). Only the lister and the team can open it.
  const kq = ctx.url.searchParams.get('kind'), kind = kq === 'photo' ? 'photo' : kq === 'source' ? 'source' : 'doc';
  const mime = String(ctx.req.headers['content-type'] || '').split(';')[0].trim();
  if (!(kind === 'photo' ? PHOTO_MIME : DOC_MIME)[mime]) bad(kind === 'photo' ? 'Photos must be JPG, PNG or WebP.' : 'Documents must be PDF, Excel, Word or CSV.');
  const count = q('SELECT COUNT(*) c FROM files WHERE listing_id=? AND kind=?').get(l.id, kind).c;
  if (count >= (kind === 'photo' ? MAX_PHOTOS : MAX_DOCS)) bad(`This deal already has the maximum number of ${kind === 'photo' ? 'photos' : 'documents'}.`);
  if (l.status === 'sold') bad('A sold deal cannot be changed.');
  if (q('SELECT COALESCE(SUM(f.size),0) c FROM files f JOIN listings x ON x.id=f.listing_id WHERE x.owner_id=?').get(l.owner_id).c > MAX_OWNER_BYTES) bad('This account has reached its storage limit. Remove some files first.');
  const name = line(ctx.url.searchParams.get('name'), 120).replace(/[^\w .()\-]/g, '_') || 'file';
  const fid = crypto.randomBytes(16).toString('hex'), dest = path.join(CFG.dataDir, 'uploads', fid), tmp = `${dest}.part`;
  let size = 0, head = Buffer.alloc(0);
  const meter = new Transform({ transform(c, _e, cb) { size += c.length; if (head.length < 12) head = Buffer.concat([head, c]).subarray(0, 12); cb(size > MAX_FILE ? new HttpError(413, 'That file is larger than 25 MB.') : null, c); } });
  try { await pipeline(ctx.req, meter, fs.createWriteStream(tmp)); }
  catch (e) { fs.rm(tmp, { force: true }, () => {}); if (e instanceof HttpError) throw e; bad('The upload was interrupted. Try again.'); }
  const fail = (msg) => { fs.rm(tmp, { force: true }, () => {}); bad(msg); };
  if (!size) fail('That file was empty.');
  const hex = head.toString('hex'), sig = { 'image/jpeg': /^ffd8ff/, 'image/png': /^89504e47/, 'image/webp': /^52494646.{8}57454250/, 'application/pdf': /^25504446/,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': /^504b0304/, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': /^504b0304/, 'application/vnd.ms-excel': /^d0cf11e0/ }[mime];
  if (sig && !sig.test(hex)) fail('That file does not look like the type its name says. Save it again and retry.');
  if (q('SELECT COUNT(*) c FROM files WHERE listing_id=? AND kind=?').get(l.id, kind).c >= (kind === 'photo' ? MAX_PHOTOS : MAX_DOCS)) fail(`This deal already has the maximum number of ${kind === 'photo' ? 'photos' : 'documents'}.`);
  fs.renameSync(tmp, dest);
  q('INSERT INTO files (id, listing_id, kind, name, mime, size) VALUES (?,?,?,?,?,?)').run(fid, l.id, kind, name, mime, size);
  if (['live', 'under_contract'].includes(l.status) && !isAdmin(u)) for (const a of q("SELECT id FROM users WHERE role='admin'").all()) notify(a.id, l.id, 'review', `A ${kind === 'photo' ? 'photo' : 'document'} was added to a live deal: ${l.title}`, false);
  return { file: { id: fid, kind, name, size, url: `/files/${fid}` } };
});
route('DELETE', '/api/files/([a-f0-9]{32})', (ctx, fid) => {
  const u = needUser(ctx), f = q('SELECT * FROM files WHERE id=?').get(fid) || bad('File not found.', 404);
  if (!access(getListing(f.listing_id), u).owner) bad('You can only remove files from your own deals.', 403);
  fs.rm(path.join(CFG.dataDir, 'uploads', fid), { force: true }, () => {});
  q('DELETE FROM files WHERE id=?').run(fid);
  return { ok: true };
});
// One deal sent to the admin's own WhatsApp, exactly as a member would get it, to see it on a phone.
route('POST', '/api/admin/listings/(\\d+)/wa-test', async (ctx, id) => {
  const u = needAdmin(ctx), l = getListing(Number(id)); rateLimit(`watest:${u.id}`, 10, 3600000);
  const to = String(u.wa_phone || '').replace(/\D/g, ''), ending = to.slice(-4);
  if (!wa.enabled()) return { sent: false, why: 'WhatsApp is not connected on the server.' };
  if (!to || !u.wa_optin_at) return { sent: false, why: 'This account has no WhatsApp number connected.' };
  const open = waWindowOpen(u), photo = openCover(l), post = dealBlurb(l);
  if (waSealed(post, null)) return { sent: false, ending, post, why: 'The post was held by the privacy check.' };
  // Inside 24 hours of this number's last message the post goes as written; outside it WhatsApp only allows the approved template.
  const link = `${CFG.baseUrl}/deals/${l.id}`, facts = [`${l.city}, ${l.state}`, l.asset_type, `$${Number(l.price || 0).toLocaleString('en-US')}`].filter(Boolean).join(' | ');
  const r = open ? await wa.sendChecked(photo ? { to, type: 'image', image: { link: photo, caption: post } } : { to, type: 'text', text: { preview_url: true, body: post } })
    : wa.hasTemplate() ? await wa.sendChecked({ to, type: 'template', template: { name: process.env.WHATSAPP_DEAL_TEMPLATE, language: { code: process.env.WHATSAPP_TEMPLATE_LANG || 'en_US' }, components: [{ type: 'body', parameters: [l.title, facts, link].map((t) => ({ type: 'text', text: String(t).replace(/\s+/g, ' ').trim().slice(0, 900) })) }] } })
      : { ok: false, error: 'More than 24 hours have passed since this number last messaged the business number, and no approved template is set.' };
  if (r.ok) waOut(u.id, u.wa_phone, `[test] ${post}`);
  return { sent: r.ok, ending, how: open ? (photo ? 'photo with caption' : 'text') : 'template', post, why: r.ok ? '' : `WhatsApp refused it: ${r.error}${r.code ? ` (code ${r.code})` : ''}` };
});
// The short link used in WhatsApp posts.
route('GET', '/d/(\\d+)', (ctx, id) => { ctx.res.writeHead(302, { ...SECURITY, Location: `/deals/${Number(id)}` }); ctx.res.end(); return undefined; });
// Aerial views for a deal with no photos. The public one is centred on a grid point up to about half a mile from the property and
// covers about a mile and a half, so it shows the neighbourhood without marking the building. The close one opens with the deal room.
const GEOCODE = env('GEOCODE_BASE', 'https://geocoding.geo.census.gov/geocoder').replace(/\/$/, '');
const AERIAL = { NY: env('AERIAL_NY_BASE', 'https://orthos.its.ny.gov/arcgis/rest/services/wms/Latest/MapServer').replace(/\/$/, ''), US: env('AERIAL_US_BASE', 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer').replace(/\/$/, '') };
const aerialPath = (id, kind) => path.join(CFG.dataDir, 'uploads', `aerial-${Number(id)}-${kind}.jpg`);
const aerialBusy = new Map();
async function aerialFile(l, kind) {
  const file = aerialPath(l.id, kind);
  if (l.geo_addr === l.address && fs.existsSync(file)) return file;
  if (aerialBusy.has(file)) return aerialBusy.get(file);
  const job = (async () => {
    let pt = l.geo_addr === l.address && l.lat && l.lng ? { lat: l.lat, lng: l.lng } : null;
    if (!pt) {
      const full = /,/.test(l.address) ? l.address : `${l.address}, ${l.city}, ${l.state}`;
      const r = await fetch(`${GEOCODE}/locations/onelineaddress?${new URLSearchParams({ address: full, benchmark: 'Public_AR_Current', format: 'json' })}`, { signal: AbortSignal.timeout(20000) });
      const m = (((await r.json()).result || {}).addressMatches || [])[0]; if (!m || !m.coordinates) throw new Error('address not located');
      pt = { lat: Number(m.coordinates.y), lng: Number(m.coordinates.x) }; if (!Number.isFinite(pt.lat) || !Number.isFinite(pt.lng)) throw new Error('address not located');
      for (const k of ['area', 'site']) fs.rmSync(aerialPath(l.id, k), { force: true });
      q('UPDATE listings SET lat=?, lng=?, geo_addr=? WHERE id=?').run(pt.lat, pt.lng, l.address, l.id);
    }
    const c = kind === 'area' ? { lat: Math.round(pt.lat * 100) / 100, lng: Math.round(pt.lng * 100) / 100 } : pt, dx = kind === 'area' ? 0.015 : 0.0014, dy = dx * 0.6 * Math.cos(c.lat * Math.PI / 180);
    const box = [c.lng - dx, c.lat - dy, c.lng + dx, c.lat + dy].map((v) => v.toFixed(6)).join(','), bases = l.state === 'NY' ? [AERIAL.NY, AERIAL.US] : [AERIAL.US];
    for (const base of bases) {
      try {
        const r = await fetch(`${base}/export?bbox=${box}&bboxSR=4326&imageSR=3857&size=1200,720&format=jpg&f=image`, { signal: AbortSignal.timeout(30000) });
        const buf = Buffer.from(await r.arrayBuffer());
        if (r.ok && buf.length > 5000 && buf[0] === 0xff && buf[1] === 0xd8) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, buf); return file; }
      } catch { /* try the next source */ }
    }
    throw new Error('no aerial image');
  })().finally(() => aerialBusy.delete(file));
  aerialBusy.set(file, job); return job;
}
route('GET', '/files/aerial/(\\d+)/(area|site)\\.jpg', async (ctx, id, kind) => {
  const l = getListing(id), a = visibleOrThrow(l, ctx.user);
  if (kind === 'site' && !a.unlocked) bad('Sign the confidentiality agreement to see this.', 403);
  let file; try { file = await aerialFile(l, kind); } catch { bad('No aerial view for this deal.', 404); }
  ctx.res.writeHead(200, { ...SECURITY, 'Content-Type': 'image/jpeg', 'Content-Length': fs.statSync(file).size, 'Cache-Control': kind === 'area' ? 'public, max-age=86400' : 'private, max-age=3600' });
  fs.createReadStream(file).on('error', () => ctx.res.destroy()).pipe(ctx.res);
  return undefined;
});
route('GET', '/files/([a-f0-9]{32})', (ctx, fid) => {
  const f = q('SELECT * FROM files WHERE id=?').get(fid) || bad('File not found.', 404);
  const l = getListing(f.listing_id), a = visibleOrThrow(l, ctx.user);
  if (f.kind === 'source' && !a.owner && !isAdmin(ctx.user)) bad('File not found.', 404);
  if (f.kind === 'doc' && !a.unlocked) bad('Sign the confidentiality agreement to open this document.', 403);
  const p = path.join(CFG.dataDir, 'uploads', fid);
  if (!fs.existsSync(p)) bad('File not found.', 404);
  ctx.res.writeHead(200, {
    ...SECURITY, 'Content-Type': f.mime, 'Content-Length': f.size,
    'Cache-Control': f.kind === 'photo' ? 'private, max-age=3600' : 'private, no-store',
    'Content-Disposition': `${f.kind === 'photo' ? 'inline' : 'attachment'}; filename="${f.name.replace(/"/g, '')}"`,
  });
  fs.createReadStream(p).on('error', () => ctx.res.destroy()).pipe(ctx.res);
  return undefined;
});

// --- NDA, watchlist
route('POST', '/api/listings/(\\d+)/nda', async (ctx, id) => {
  const u = needVerified(ctx), l = getListing(id), b = await readJson(ctx.req);
  visibleOrThrow(l, u);
  if (u.id === l.owner_id) bad('This is your own deal. You already have full access.');
  const signed = str(b.signed_name, 120);
  if (signed.toLowerCase() !== u.name.toLowerCase()) bad(`Type your full name exactly as on your account (${u.name}) to sign.`);
  if (!b.agree) bad('Tick the box to agree to the confidentiality agreement.');
  signCa(l, u, signed, ctx.ip);
  return { listing: fullView(l, u) };
});
// A visitor signs and creates the account in one form. The room opens once the email is confirmed.
route('POST', '/api/listings/(\\d+)/join', async (ctx, id) => {
  if (ctx.user) bad('You are already signed in. Sign the agreement on the deal page.');
  rateLimit(`signup:${ctx.ip}`, 10, 600000);
  const l = getListing(id), b = await readJson(ctx.req); visibleOrThrow(l, null);
  if (!b.agree) bad('Tick the box to agree to the confidentiality agreement.');
  const u = await register(ctx, { ...b, role: 'buyer' }, { why: `open the deal room for "${l.title}"`, source: 'sign' });
  if (CFG.requireVerified && !u.email_verified) { q('INSERT OR REPLACE INTO pending_ndas (listing_id, user_id, signed_name, ip) VALUES (?,?,?,?)').run(l.id, u.id, u.name, ctx.ip); return { user: publicUser(u), signed: false }; }
  return { user: publicUser(u), signed: signCa(l, u, u.name, ctx.ip) === 'signed' };
});
// One question to the desk before signing. It goes to the team only, never to the lister, and the team answers by email without giving away what the agreement protects.
route('POST', '/api/listings/(\\d+)/ask', async (ctx, id) => {
  const l = getListing(id), b = await readJson(ctx.req), u = ctx.user; visibleOrThrow(l, u);
  const email = u ? u.email : line(b.email, 160).toLowerCase(), body = str(b.question, 800);
  if (!isEmail(email)) bad('Enter your email so we can answer.', 400, { field: 'email' });
  if (body.length < 10) bad('Write your question first.', 400, { field: 'question' });
  rateLimit(`ask:${ctx.ip}`, 5, 86400000); rateLimit(`ask-e:${email}`, 3, 86400000);
  let sub = null; if (!u && b.alerts) sub = subscribe(ctx, email, 'question');
  q('INSERT INTO desk_questions (listing_id, user_id, email, body) VALUES (?,?,?,?)').run(l.id, u ? u.id : (sub && sub.u ? sub.u.id : null), email, body);
  for (const a of q("SELECT id FROM users WHERE role='admin' AND disabled=0").all()) notify(a.id, l.id, 'question', `Question for the desk on "${l.title}" from ${email}: ${body.slice(0, 200)}`, true, '/admin', 'Answer by email. Do not share the address, the owner or the documents: those open only after the confidentiality agreement is signed.');
  return { ok: true, subscribed: !!(sub && sub.u), confirm: !!(sub && sub.confirm) };
});
route('GET', '/api/admin/questions', (ctx) => { needAdmin(ctx); return { questions: q("SELECT d.*, l.title FROM desk_questions d JOIN listings l ON l.id=d.listing_id ORDER BY (d.status='open') DESC, d.id DESC LIMIT 100").all() }; });
route('POST', '/api/admin/questions/(\\d+)', (ctx, id) => { needAdmin(ctx); q("UPDATE desk_questions SET status='done' WHERE id=?").run(Number(id)); return { ok: true }; });
// What surrounds a deal, for the public page: the borough's sales figures and a few other deals. Borough level only, so nothing narrows down where the building is.
route('GET', '/api/listings/(\\d+)/context', async (ctx, id) => {
  const l = getListing(id); visibleOrThrow(l, ctx.user);
  const b = boroOf(l); let market = null;
  if (b && CFG.nycData) { try { const s = await day1(`borosales:${b.code}`, () => nyc.boroughSales(b.code)), r = s && s.report; if (r) market = { name: b.name, slug: b.slug, month: r.month, sales: r.sales, volume: r.volume, median_price: r.median_price, median_ppsf: r.median_ppsf }; } catch { /* the page works without it */ } }
  const others = q(`SELECT * FROM listings WHERE ${PUBLIC_LIVE} AND deleted_at IS NULL AND id != ? ORDER BY (asset_type=?) DESC, (state=?) DESC, published_at DESC LIMIT 3`).all(l.id, l.asset_type, l.state).map(teaser);
  return { market, others };
});
// Real figures for the home and data pages. Counted, never rounded up.
let statsAt = 0, statsVal = null;
route('GET', '/api/stats', () => {
  if (Date.now() - statsAt < 600000) return statsVal;
  const c = (sql) => q(sql).get();
  const d = c(`SELECT COUNT(*) n, COALESCE(SUM(price),0) v FROM listings WHERE ${PUBLIC_LIVE} AND deleted_at IS NULL`);
  let lenders = 0, owners = 0; try { const rk = JSON.parse((q("SELECT json FROM nyc_cache WHERE key='rankings'").get() || {}).json || '{}'); lenders = (rk.lenders || []).length; owners = (rk.buyers || []).length; } catch { /* not built yet */ }
  statsAt = Date.now();
  return (statsVal = { deals: d.n, asking: d.v, new_week: c(`SELECT COUNT(*) n FROM listings WHERE ${PUBLIC_LIVE} AND deleted_at IS NULL AND published_at > datetime('now','-7 days')`).n,
    sales: c(`SELECT COUNT(*) n FROM news WHERE kind='sale' AND ${NEWS_LIVE}`).n, filings: c(`SELECT COUNT(*) n FROM news WHERE kind='filing' AND ${NEWS_LIVE}`).n,
    sales_30d: c(`SELECT COUNT(*) n FROM news WHERE kind='sale' AND ${NEWS_LIVE} AND created_at > datetime('now','-30 days')`).n, lenders, owners, nyc: CFG.nycData });
});
// A public page for a building that has already been written about. It holds only what those articles say, taken from public records, and never points to a deal.
const BORO_WORDS = '(the Bronx|Manhattan|Brooklyn|Queens|Staten Island)';
function building(bbl) {
  const rows = q(`SELECT id, title, body, kind, created_at FROM news WHERE bbl=? AND kind IN ('sale','filing','loan') AND ${NEWS_LIVE} ORDER BY id DESC LIMIT 20`).all(String(bbl));
  if (!rows.length) return null;
  let address = '', borough = '';
  for (const r of rows) { const m = String(r.body).match(new RegExp(`(?:bought|building at|to alter|secured by) (.{3,80}?) in ${BORO_WORDS}\\b`)); if (m) { address = m[1]; borough = m[2]; break; } }
  if (!address) return null;
  return { bbl: String(bbl), address, borough, articles: rows.map((r) => ({ id: r.id, title: r.title, kind: r.kind, created_at: r.created_at, lead: String(r.body).split(/\n+/)[0] })) };
}
route('GET', '/api/buildings/(\\d{10})', (ctx, bbl) => ({ building: building(bbl) || bad('That building page was not found.', 404) }));
route('GET', '/api/listings/(\\d+)/ndas', (ctx, id) => {
  const u = needUser(ctx), l = getListing(id);
  if (!access(l, u).owner) bad('Only the seller can see who signed.', 403);
  return { ndas: q('SELECT n.signed_name, n.created_at, u.id user_id, u.company, u.email, u.phone, u.role, u.all_cash, u.buyer_profile, u.pof_verified FROM ndas n JOIN users u ON u.id=n.user_id WHERE n.listing_id=? ORDER BY n.id DESC').all(l.id),
    // Before approval the lister sees who is asking, not how to reach them.
    requests: q("SELECT r.signed_name, r.created_at, r.status, u.id user_id, u.company, u.role, u.all_cash, u.buyer_profile, u.pof_verified FROM nda_requests r JOIN users u ON u.id=r.user_id WHERE r.listing_id=? ORDER BY r.status DESC, r.created_at DESC").all(l.id) };
});
route('POST', '/api/listings/(\\d+)/requests/(\\d+)', async (ctx, id, uid) => {
  const u = needUser(ctx), l = getListing(id), b = await readJson(ctx.req);
  if (!access(l, u).owner) bad('Only the lister can decide who enters the deal room.', 403);
  const r = q('SELECT * FROM nda_requests WHERE listing_id=? AND user_id=?').get(l.id, Number(uid)) || bad('That request was not found.', 404);
  if (b.approve) {
    q('INSERT OR IGNORE INTO ndas (listing_id, user_id, signed_name, ip, nda_version) VALUES (?,?,?,?,?)').run(l.id, r.user_id, r.signed_name, r.ip, r.nda_version);
    q('DELETE FROM nda_requests WHERE listing_id=? AND user_id=?').run(l.id, r.user_id);
    notify(r.user_id, l.id, 'nda', `You were approved for the deal room on "${l.title}".`, true);
  } else if (r.status !== 'declined') {
    q("UPDATE nda_requests SET status='declined', decided_at=datetime('now') WHERE listing_id=? AND user_id=?").run(l.id, r.user_id);
    notify(r.user_id, l.id, 'nda', `The lister did not open the deal room on "${l.title}" to you.`, true);
  }
  return { ok: true };
});
route('POST', '/api/listings/(\\d+)/watch', (ctx, id) => {
  const u = needUser(ctx), l = getListing(id); visibleOrThrow(l, u);
  q('INSERT OR IGNORE INTO watchlist (user_id, listing_id) VALUES (?,?)').run(u.id, l.id);
  return { watching: true };
});
route('DELETE', '/api/listings/(\\d+)/watch', (ctx, id) => {
  q('DELETE FROM watchlist WHERE user_id=? AND listing_id=?').run(needUser(ctx).id, Number(id));
  return { watching: false };
});

// --- buy boxes and alerts
function criteriaInput(b) {
  const o = {
    name: line(b.name, 80) || 'My buy box', asset_types: JSON.stringify(list(b.asset_types, ASSET_TYPES)),
    states: JSON.stringify(list(b.states, STATES)), deal_types: JSON.stringify(list(b.deal_types, Object.keys(DEAL_TYPES))),
    price_min: num(b.price_min), price_max: num(b.price_max), units_min: num(b.units_min, { max: 100000 }),
    cap_min: num(b.cap_min, { max: 40, int: false }), alerts: b.alerts === false ? 0 : 1,
  };
  if (o.price_min != null && o.price_max != null && o.price_min > o.price_max) bad('The minimum price is above the maximum.');
  if (o.asset_types === '[]' && o.states === '[]' && o.price_min == null && o.price_max == null) bad('Choose at least a property type, a state or a price range, so we know what to match.');
  return o;
}
const criteriaOut = (c) => ({ ...c, asset_types: JSON.parse(c.asset_types), states: JSON.parse(c.states), deal_types: JSON.parse(c.deal_types), alerts: !!c.alerts });
route('GET', '/api/criteria', (ctx) => ({ criteria: q('SELECT * FROM criteria WHERE user_id=? ORDER BY id DESC').all(needUser(ctx).id).map(criteriaOut) }));
route('POST', '/api/criteria', async (ctx) => {
  const u = needUser(ctx), o = criteriaInput(await readJson(ctx.req)), cols = Object.keys(o);
  const cap = u.plan === 'pro' || isAdmin(u) ? 20 : CFG.freeBoxes;
  if (q('SELECT COUNT(*) c FROM criteria WHERE user_id=?').get(u.id).c >= cap) bad(cap === 20 ? 'You can keep up to 20 buy boxes.' : `The free plan includes ${cap} buy boxes. Upgrade to Pro for up to 20.`);
  q(`INSERT INTO criteria (user_id, ${cols.join(',')}) VALUES (?, ${cols.map(() => '?').join(',')})`).run(u.id, ...cols.map((c) => o[c]));
  return { ok: true };
});
route('PATCH', '/api/criteria/(\\d+)', async (ctx, id) => {
  const u = needUser(ctx), o = criteriaInput(await readJson(ctx.req)), cols = Object.keys(o);
  q(`UPDATE criteria SET ${cols.map((c) => `${c}=?`).join(',')} WHERE id=? AND user_id=?`).run(...cols.map((c) => o[c]), Number(id), u.id);
  return { ok: true };
});
route('DELETE', '/api/criteria/(\\d+)', (ctx, id) => { q('DELETE FROM criteria WHERE id=? AND user_id=?').run(Number(id), needUser(ctx).id); return { ok: true }; });
route('GET', '/api/notifications', (ctx) => ({ notifications: q('SELECT * FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 100').all(needUser(ctx).id) }));
route('POST', '/api/notifications/read', (ctx) => { q('UPDATE notifications SET is_read=1 WHERE user_id=?').run(needUser(ctx).id); return { ok: true }; });

// --- messages (one thread per buyer per deal)
function threadParties(ctx, id) {
  const u = needUser(ctx), l = getListing(id), a = access(l, u);
  if (!a.unlocked) bad('Sign the confidentiality agreement before messaging the seller.', 403);
  const buyerId = a.owner ? Number(ctx.url.searchParams.get('buyer')) : u.id;
  if (!buyerId || (a.owner && !q('SELECT 1 FROM ndas WHERE listing_id=? AND user_id=?').get(l.id, buyerId))) bad('That conversation was not found.', 404);
  return { u, l, a, buyerId };
}
route('GET', '/api/listings/(\\d+)/messages', (ctx, id) => {
  const { l, buyerId } = threadParties(ctx, id);
  return { messages: q('SELECT m.id, m.body, m.created_at, m.sender_id, u.name sender_name FROM messages m JOIN users u ON u.id=m.sender_id WHERE m.listing_id=? AND m.buyer_id=? ORDER BY m.id').all(l.id, buyerId) };
});
route('POST', '/api/listings/(\\d+)/messages', async (ctx, id) => {
  const { u, l, a, buyerId } = threadParties(ctx, id), raw = String((await readJson(ctx.req)).body ?? ''), body = str(raw, 4000);
  if (!body) bad('Write a message first.');
  if (raw.trim().length > 4000) bad('Messages can be up to 4,000 characters. Shorten it or send it in two parts.');
  rateLimit(`msg:${u.id}`, 60, 3600000);
  q('INSERT INTO messages (listing_id, buyer_id, sender_id, body) VALUES (?,?,?,?)').run(l.id, buyerId, u.id, body);
  notify(a.owner ? buyerId : l.owner_id, l.id, 'message', `New message from ${u.name} about "${l.title}".`, true, `/deals/${l.id}${a.owner ? '' : `?buyer=${buyerId}`}#offer`);
  return { ok: true };
});
route('GET', '/api/threads', (ctx) => {
  const u = needUser(ctx);
  return { threads: q(`SELECT m.listing_id, m.buyer_id, l.title, l.owner_id, b.name buyer_name, b.company buyer_company, COUNT(*) count, MAX(m.created_at) last_at
    FROM messages m JOIN listings l ON l.id=m.listing_id JOIN users b ON b.id=m.buyer_id
    WHERE l.deleted_at IS NULL AND (m.buyer_id=? OR l.owner_id=?) GROUP BY m.listing_id, m.buyer_id ORDER BY last_at DESC`).all(u.id, u.id) };
});

// --- offers: one negotiation per buyer per deal. Every offer and counter is its own row with its full terms, so nothing is overwritten;
// the newest row with status 'submitted' is the one on the table, and the side that did not send it can accept, counter or decline it.
const termsLine = (o) => [usd(o.price), o.deposit != null ? `${usd(o.deposit)} deposit` : '', o.dd_days != null ? `${o.dd_days} days due diligence` : '', o.closing_days != null ? `${o.closing_days} days to close` : '', o.financing].filter(Boolean).join(', ');
const listerWord = (l) => (l.deal_type === 'broker' ? 'listing broker' : 'seller');
const roomPath = (l, buyerId, toLister) => `/deals/${l.id}${toLister ? `?buyer=${buyerId}` : ''}#offer`;
route('POST', '/api/listings/(\\d+)/offers', async (ctx, id) => {
  const u = needVerified(ctx), l = getListing(id), a = access(l, u), b = await readJson(ctx.req), lister = u.id === l.owner_id || (isAdmin(u) && !!b.buyer);
  const buyerId = lister ? Number(b.buyer) || 0 : u.id;
  if (lister) {
    if (!buyerId) bad(u.id === l.owner_id ? 'You cannot make an offer on your own deal. To counter, open the buyer\'s offer.' : 'Choose the buyer you are countering.');
    if (!q('SELECT 1 FROM offers WHERE listing_id=? AND buyer_id=?').get(l.id, buyerId)) bad('You can counter once this buyer has made an offer.');
    if (!['live', 'under_contract'].includes(l.status)) bad('This deal is no longer active.');
  } else {
    if (!a.signed) bad('Sign the confidentiality agreement before submitting an offer.', 403);
    if (l.status !== 'live') bad('This deal is not taking offers right now.');
  }
  if (q("SELECT 1 FROM offers WHERE listing_id=? AND buyer_id=? AND status='accepted'").get(l.id, buyerId)) bad('Terms are already agreed in this negotiation.');
  rateLimit(`offer:${u.id}`, 30, 3600000);
  const price = num(b.price, { label: 'Price', field: 'price' }); if (!price) bad('Enter the price.', 400, { field: 'price' });
  const deposit = num(b.deposit, { label: 'Deposit', field: 'deposit' });
  if (deposit != null && deposit > price) bad('The deposit is larger than the offer price. Check both figures.', 400, { field: 'deposit' });
  if (!lister && l.price && (price < l.price * 0.25 || price > l.price * 2) && !b.confirm) bad(`That offer is far from the asking price of ${usd(l.price)}. Confirm it is what you mean.`, 409, { confirm: true });
  const o = { price, deposit, dd_days: num(b.dd_days, { max: 365, label: 'Due diligence days', field: 'dd_days' }), closing_days: num(b.closing_days, { max: 730, label: 'Days to close', field: 'closing_days' }), financing: line(b.financing, 60), notes: str(b.notes, 2000) };
  const replaced = q("UPDATE offers SET status='superseded' WHERE listing_id=? AND buyer_id=? AND status='submitted'").run(l.id, buyerId).changes;
  q('INSERT INTO offers (listing_id, buyer_id, price, deposit, dd_days, closing_days, financing, notes, by) VALUES (?,?,?,?,?,?,?,?,?)').run(l.id, buyerId, o.price, o.deposit, o.dd_days, o.closing_days, o.financing, o.notes, lister ? 'seller' : 'buyer');
  const more = `Terms: ${termsLine(o)}${o.notes ? `\nNote: ${o.notes}` : ''}\n\nAccept, counter or decline it in the deal room.`;
  if (lister) notify(buyerId, l.id, 'offer', `The ${listerWord(l)} countered at ${usd(price)} on "${l.title}".`, true, roomPath(l, buyerId, false), more);
  else notify(l.owner_id, l.id, 'offer', `${u.name}${u.company ? ` (${u.company})` : ''} ${replaced ? 'sent a new offer of' : 'submitted an offer of'} ${usd(price)} on "${l.title}".`, true, roomPath(l, buyerId, true), more);
  return { ok: true, replaced: !!replaced };
});
route('GET', '/api/offers', (ctx) => {
  const u = needUser(ctx);
  const forDeal = Number(ctx.url.searchParams.get('listing')) || 0, all = isAdmin(u) && forDeal ? 1 : 0; // an admin reviewing one deal sees its offers
  return { offers: q(`SELECT o.*, l.title, l.owner_id, l.price asking, l.deal_type, b.name buyer_name, b.company buyer_company, b.email buyer_email, b.phone buyer_phone
    FROM offers o JOIN listings l ON l.id=o.listing_id JOIN users b ON b.id=o.buyer_id
    WHERE l.deleted_at IS NULL AND (o.buyer_id=? OR l.owner_id=? OR (?=1 AND o.listing_id=?)) ORDER BY o.id DESC`).all(u.id, u.id, all, forDeal).map((o) => (o.owner_id === u.id || all ? o : { ...o, buyer_email: undefined, buyer_phone: undefined })) };
});
// The whole negotiation with one buyer, in order: messages and offers together.
route('GET', '/api/listings/(\\d+)/negotiation', (ctx, id) => {
  const { u, l, a, buyerId } = threadParties(ctx, id), asBuyer = u.id === buyerId;
  const msgs = q('SELECT m.id, m.body, m.created_at, m.sender_id, u.name sender_name FROM messages m JOIN users u ON u.id=m.sender_id WHERE m.listing_id=? AND m.buyer_id=? ORDER BY m.id').all(l.id, buyerId)
    .map((m) => ({ t: 'message', id: m.id, body: m.body, created_at: m.created_at, mine: m.sender_id === u.id, name: m.sender_name }));
  const offers = q('SELECT id, price, deposit, dd_days, closing_days, financing, notes, status, by, decline_note, created_at FROM offers WHERE listing_id=? AND buyer_id=? ORDER BY id').all(l.id, buyerId)
    .map((o) => ({ t: 'offer', ...o, mine: (o.by === 'buyer') === asBuyer }));
  const b = q('SELECT name, company, email, phone FROM users WHERE id=?').get(buyerId) || {};
  return { items: [...msgs, ...offers].sort((x, y) => (x.created_at < y.created_at ? -1 : x.created_at > y.created_at ? 1 : 0)), as_buyer: asBuyer, asking: l.price, deal_status: l.status, lister: listerWord(l), title: l.title,
    fee_pct: CFG.feePct, buyer: a.owner ? b : { name: b.name } };
});
route('PATCH', '/api/offers/(\\d+)', async (ctx, id) => {
  const u = needUser(ctx), o = q('SELECT * FROM offers WHERE id=?').get(Number(id)) || bad('Offer not found.', 404);
  const l = getListing(o.listing_id), b = await readJson(ctx.req), to = str(b.status, 20);
  const lister = l.owner_id === u.id || isAdmin(u), buyer = o.buyer_id === u.id;
  if (!lister && !buyer) bad('Offer not found.', 404);
  if (o.status !== 'submitted') bad('That offer is no longer open.');
  const sent = o.by === 'buyer' ? buyer : lister && !buyer, received = o.by === 'buyer' ? lister && !buyer : buyer; // who wrote this offer, and who it is waiting on
  const other = buyer ? l.owner_id : o.buyer_id, path = roomPath(l, o.buyer_id, buyer), who = buyer ? u.name : `The ${listerWord(l)}`;
  if (to === 'accepted' && received) {
    if (l.status !== 'live') bad(buyer ? 'This deal is not taking offers right now.' : 'Only offers on a live deal can be accepted.');
    if (q("SELECT 1 FROM offers WHERE listing_id=? AND status='accepted'").get(l.id)) bad('Another offer on this deal is already accepted.');
    q("UPDATE offers SET status='accepted' WHERE id=?").run(o.id);
    const more = `Agreed terms: ${termsLine(o)}\n\nThis is a non-binding agreement on terms. Nothing is binding until a contract is signed.`;
    notify(other, l.id, 'offer', `${who} accepted ${buyer ? 'your counter' : 'your offer'} of ${usd(o.price)} on "${l.title}".${buyer ? '' : ` The ${listerWord(l)}'s contact details are now in the deal room.`}`, true, path, more);
    notify(l.owner_id, l.id, 'offer', `Terms are agreed on "${l.title}" at ${usd(o.price)}. Mark the deal under contract when the contract is signed.`, false, `/list/${l.id}`);
    if (lister && b.decline_others) for (const x of q("SELECT * FROM offers WHERE listing_id=? AND buyer_id != ? AND status='submitted'").all(l.id, o.buyer_id)) {
      q("UPDATE offers SET status='declined', decline_note=? WHERE id=?").run('Another offer was accepted.', x.id);
      notify(x.buyer_id, l.id, 'offer', `The ${listerWord(l)} accepted another offer on "${l.title}", so the offer on the table with you is closed.`, true, roomPath(l, x.buyer_id, false));
    }
  } else if (to === 'declined' && received) {
    const note = str(b.note, 500);
    q("UPDATE offers SET status='declined', decline_note=? WHERE id=?").run(note, o.id);
    notify(other, l.id, 'offer', `${who} declined ${buyer ? 'your counter' : 'your offer'} of ${usd(o.price)} on "${l.title}".${note ? ` Reason: ${note}` : ''}`, true, path);
  } else if (to === 'withdrawn' && sent) {
    q("UPDATE offers SET status='withdrawn' WHERE id=?").run(o.id);
    notify(other, l.id, 'offer', `${who} withdrew ${buyer ? 'their offer' : 'the counter'} of ${usd(o.price)} on "${l.title}".`, true, path);
  } else bad(to === 'accepted' ? 'You cannot accept your own offer. It is waiting on the other side.' : 'That change is not available for this offer.');
  return { ok: true };
});

// --- dashboard
route('GET', '/api/dashboard', (ctx) => {
  const u = needUser(ctx);
  return {
    watchlist: q('SELECT l.* FROM watchlist w JOIN listings l ON l.id=w.listing_id WHERE w.user_id=? AND l.deleted_at IS NULL ORDER BY w.created_at DESC').all(u.id).map(teaser),
    signed: q('SELECT l.*, n.created_at signed_at FROM ndas n JOIN listings l ON l.id=n.listing_id WHERE n.user_id=? AND l.deleted_at IS NULL ORDER BY n.id DESC').all(u.id).map((l) => ({ ...teaser(l), signed_at: l.signed_at })),
    mine: q('SELECT * FROM listings WHERE owner_id=? AND deleted_at IS NULL ORDER BY id DESC').all(u.id).map((l) => ({
      ...teaser(l), views: l.views, review_note: l.review_note,
      nda_count: q('SELECT COUNT(*) c FROM ndas WHERE listing_id=?').get(l.id).c,
      offer_count: q('SELECT COUNT(DISTINCT buyer_id) c FROM offers WHERE listing_id=?').get(l.id).c,
    })),
  };
});

// --- admin
route('GET', '/api/admin/overview', (ctx) => {
  const find = str(ctx.url.searchParams.get('q'), 80), like = `%${find.replace(/[%_]/g, '')}%`; // the lists show the newest 200; search reaches the rest
  needAdmin(ctx);
  const c = (sql) => q(sql).get().c;
  return {
    stats: {
      users: c('SELECT COUNT(*) c FROM users'), pro: c("SELECT COUNT(*) c FROM users WHERE plan='pro'"),
      live: c("SELECT COUNT(*) c FROM listings WHERE status='live'"), pending: c("SELECT COUNT(*) c FROM listings WHERE status='pending'"),
      ndas: c('SELECT COUNT(*) c FROM ndas'), offers: c('SELECT COUNT(*) c FROM offers'),
      week_users: c("SELECT COUNT(*) c FROM users WHERE created_at > datetime('now','-7 days')"),
      week_deals: c("SELECT COUNT(*) c FROM listings WHERE published_at > datetime('now','-7 days')"),
      wa_spend: waSpend(),
      week_ndas: c("SELECT COUNT(*) c FROM ndas WHERE created_at > datetime('now','-7 days')"),
      week_offers: c("SELECT COUNT(*) c FROM offers WHERE created_at > datetime('now','-7 days')"),
      boxes: c('SELECT COUNT(*) c FROM criteria'), subscribers: c('SELECT COUNT(*) c FROM users WHERE lite=1'), whatsapp: c("SELECT COUNT(*) c FROM users WHERE wa_phone != '' AND wa_optin_at IS NOT NULL"), week_subs: c("SELECT COUNT(*) c FROM users WHERE lite=1 AND created_at > datetime('now','-7 days')"),
      questions: c("SELECT COUNT(*) c FROM desk_questions WHERE status='open'"),
      signed_14d: c("SELECT COUNT(*) c FROM listings l WHERE status='live' AND EXISTS (SELECT 1 FROM ndas n WHERE n.listing_id=l.id AND n.created_at < datetime(l.published_at,'+14 days'))"),
    },
    listings: q('SELECT l.*, u.name owner_name, u.email owner_email, u.license_no owner_license, u.company owner_company FROM listings l JOIN users u ON u.id=l.owner_id WHERE l.deleted_at IS NULL AND (?=\'\' OR l.status=\'pending\' OR l.title LIKE ? OR l.city LIKE ? OR l.address LIKE ? OR u.email LIKE ? OR u.name LIKE ?) ORDER BY (l.status=\'pending\') DESC, l.id DESC LIMIT 200').all(find, like, like, like, like, like)
      .map((l) => ({ ...teaser(l), address: l.address, owner_name: l.owner_name, owner_email: l.owner_email, views: l.views,
        owner_license: l.owner_license || '', owner_company: l.owner_company || '', lister_capacity: l.lister_capacity, owner_of_record: l.owner_of_record, seller_verified: !!l.seller_verified,
        photo_count: q("SELECT COUNT(*) c FROM files WHERE listing_id=? AND kind='photo'").get(l.id).c, doc_count: q("SELECT COUNT(*) c FROM files WHERE listing_id=? AND kind='doc'").get(l.id).c, match_count: l.status === 'pending' ? matchedUsers(l).size : null })),
    lenders: q("SELECT l.*, u.email owner_email FROM lenders l JOIN users u ON u.id=l.user_id ORDER BY (l.status='pending') DESC, l.id DESC").all().map(lenderOut),
    users: q('SELECT id, email, name, company, role, plan, disabled, license_no, created_at, pof_verified, email_verified, totp_enabled, lite, source, (wa_phone != \'\' AND wa_optin_at IS NOT NULL) whatsapp, (SELECT COUNT(*) FROM users r WHERE r.referred_by=users.id) referrals FROM users WHERE (?=\'\' OR email LIKE ? OR name LIKE ? OR company LIKE ?) ORDER BY id DESC LIMIT 200').all(find, like, like, like),
    find, total_listings: q('SELECT COUNT(*) c FROM listings WHERE deleted_at IS NULL').get().c, total_users: q('SELECT COUNT(*) c FROM users').get().c,
  };
});
route('POST', '/api/admin/listings/(\\d+)/review', async (ctx, id) => {
  needAdmin(ctx); const l = getListing(id), b = await readJson(ctx.req);
  if (b.action === 'approve') {
    if (l.status !== 'pending') bad('Only deals waiting for review can be approved.');
    q('UPDATE listings SET seller_verified=? WHERE id=?').run(b.seller_verified ? 1 : 0, l.id); publish(l);
  }
  else if (b.action === 'reject') {
    if (l.status !== 'pending') bad('Only deals waiting for review can be sent back.');
    const note = str(b.note, 600); if (note.length < 5) bad('Tell the seller what needs to change.', 400, { field: 'note' });
    q("UPDATE listings SET status='rejected', review_note=? WHERE id=?").run(note, l.id);
    notify(l.owner_id, l.id, 'rejected', `Your deal "${l.title}" needs changes: ${note}`, true);
  } else if (b.action === 'feature') q('UPDATE listings SET featured=? WHERE id=?').run(b.featured ? 1 : 0, l.id);
  else if (b.action === 'open') {
    // Ends the early-access window for this deal: it shows to everyone at once and goes out to members with no buy box.
    if (l.status !== 'live') bad('Only a live deal can be opened to everyone.');
    q("UPDATE listings SET public_at=datetime('now') WHERE id=?").run(l.id); try { broadcastDeals(); } catch (e) { console.error(e); }
  }
  else if (b.action === 'unpublish') {
    q("UPDATE listings SET status='withdrawn', review_note=? WHERE id=?").run(str(b.note, 600) || 'Taken down by the site.', l.id);
    notify(l.owner_id, l.id, 'rejected', `Your deal "${l.title}" was taken down. See the note on the deal.`, true);
  }
  else bad('Unknown action.');
  return { ok: true };
});
// Clears out test activity. An admin can remove one account's offers, loan requests and lender programs, its signed agreements and
// messages too if asked, or the whole account. Alerts other people received that name the account go with them.
route('POST', '/api/admin/users/(\\d+)/erase', async (ctx, id) => {
  const admin = needAdmin(ctx), b = await readJson(ctx.req), uid = Number(id), u = q('SELECT * FROM users WHERE id=?').get(uid) || bad('That account was not found.', 404);
  if (uid === admin.id) bad('You cannot erase your own admin account.');
  const n = {};
  const run = (label, sql, ...args) => { n[label] = q(sql).run(...args).changes; };
  run('offers', 'DELETE FROM offers WHERE buyer_id=?', uid);
  run('loan_requests', 'DELETE FROM loan_requests WHERE user_id=?', uid);
  run('lender_programs', 'DELETE FROM lenders WHERE user_id=?', uid);
  if (b.agreements || b.account) { run('agreements', 'DELETE FROM ndas WHERE user_id=?', uid); run('messages', 'DELETE FROM messages WHERE buyer_id=? OR sender_id=?', uid, uid); }
  if (u.name && u.name.length >= 4) run('alerts_to_others', "DELETE FROM notifications WHERE user_id != ? AND body LIKE ?", uid, `%${u.name.replace(/[%_]/g, '')}%`);
  if (b.account) {
    if (q('SELECT COUNT(*) c FROM listings WHERE owner_id=? AND deleted_at IS NULL').get(uid).c) bad('This account has deals listed. Delete or reassign them first.');
    q('DELETE FROM listings WHERE owner_id=?').run(uid); run('account', 'DELETE FROM users WHERE id=?', uid);
  }
  return { ok: true, removed: n };
});
route('PATCH', '/api/admin/users/(\\d+)', async (ctx, id) => {
  const admin = needAdmin(ctx), b = await readJson(ctx.req), uid = Number(id);
  if (b.plan !== undefined) { if (!['free', 'pro'].includes(b.plan)) bad('Unknown plan.'); q('UPDATE users SET plan=? WHERE id=?').run(b.plan, uid); }
  if (b.role !== undefined) {
    if (!['buyer', 'seller', 'broker', 'lender', 'admin'].includes(b.role)) bad('Unknown role.');
    if (uid === admin.id && b.role !== 'admin') bad('You cannot remove your own admin access.');
    q('UPDATE users SET role=? WHERE id=?').run(b.role, uid);
  }
  if (b.resend_verify) { const t = q('SELECT * FROM users WHERE id=?').get(uid) || bad('That account was not found.', 404); if (t.email_verified) bad('That email is already confirmed.'); if (t.email.endsWith('@whatsapp.invalid')) bad('That account has no email address.'); rateLimit(`reverify:${uid}`, 5, 86400000); sendVerification(t, `start getting new ${CFG.siteName} deals`); }
  if (b.reset_totp) q("UPDATE users SET totp_enabled=0, totp_secret='', totp_last_step=0 WHERE id=?").run(uid);
  if (b.pof_verified !== undefined) q('UPDATE users SET pof_verified=? WHERE id=?').run(b.pof_verified ? 1 : 0, uid);
  if (b.disabled !== undefined) {
    if (uid === admin.id) bad('You cannot disable your own account.');
    q('UPDATE users SET disabled=? WHERE id=?').run(b.disabled ? 1 : 0, uid);
    if (b.disabled) {
      q('DELETE FROM sessions WHERE user_id=?').run(uid);
      q("UPDATE listings SET status='withdrawn', review_note='Taken down by the site.' WHERE owner_id=? AND status IN ('live','under_contract','pending')").run(uid);
      q("UPDATE lenders SET status='rejected' WHERE user_id=?").run(uid);
    }
  }
  return { ok: true };
});

// --- billing (Stripe Checkout over REST, no SDK)
route('POST', '/api/billing/checkout', async (ctx) => {
  const u = needUser(ctx);
  if (!CFG.stripeKey || !CFG.stripePrice) bad('Online billing is not set up yet. Contact us to upgrade.', 503);
  if (u.plan === 'pro' && u.stripe_customer) bad('You are already on Pro. Use Manage billing under Dashboard, Account.');
  const form = new URLSearchParams({
    mode: 'subscription', 'line_items[0][price]': CFG.stripePrice, 'line_items[0][quantity]': '1',
    success_url: `${CFG.baseUrl}/dashboard?upgraded=1`, cancel_url: `${CFG.baseUrl}/pricing`,
    client_reference_id: String(u.id), ...(u.stripe_customer ? { customer: u.stripe_customer } : { customer_email: u.email }),
  });
  if (CFG.stripeTrialDays > 0) form.set('subscription_data[trial_period_days]', String(CFG.stripeTrialDays));
  const r = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST', headers: { Authorization: `Bearer ${CFG.stripeKey}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: form, signal: AbortSignal.timeout(15000),
  });
  const data = await r.json();
  if (!r.ok) { console.error('[stripe]', data); bad('Checkout could not be started. Try again shortly.', 502); }
  return { url: data.url };
});
// Until online billing is connected, a member asks for Pro and the desk switches the plan by hand.
route('POST', '/api/billing/request', async (ctx) => {
  const u = needUser(ctx);
  if (u.plan === 'pro') bad('You are already on Pro.');
  rateLimit(`proreq:${u.id}`, 2, 86400000);
  for (const a of q("SELECT id FROM users WHERE role='admin' AND disabled=0").all()) notify(a.id, null, 'system', `${u.name || 'A member'} (${u.email}) asked for Pro.`, true, '/admin', 'Reply to them about payment, then set their plan to Pro under Admin, Members.');
  return { ok: true };
});
route('POST', '/api/billing/portal', async (ctx) => {
  const u = needUser(ctx);
  if (!CFG.stripeKey || !u.stripe_customer) bad('There is no online subscription on this account.', 400);
  const r = await fetch('https://api.stripe.com/v1/billing_portal/sessions', {
    method: 'POST', headers: { Authorization: `Bearer ${CFG.stripeKey}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ customer: u.stripe_customer, return_url: `${CFG.baseUrl}/dashboard?tab=account` }),
  });
  const data = await r.json();
  if (!r.ok) { console.error('[stripe]', data); bad('The billing page could not be opened. Try again shortly.', 502); }
  return { url: data.url };
});

// --- New York City property records (live from the city's public data, cached)
const inflight = new Map();
async function cached(key, fn, complete = () => true) {
  const hit = q("SELECT json FROM nyc_cache WHERE key=? AND fetched_at > datetime('now')").get(key); // fetched_at holds the expiry time
  if (hit) return JSON.parse(hit.json);
  if (inflight.has(key)) return inflight.get(key); // visitors asking for the same thing share one request
  const p = (async () => {
    let val;
    try { val = await fn(); } catch (e) {
      console.error('[nyc]', key, e.message);
      // If the city service is down, show the last copy we have, marked as older, in place of an error.
      const old = q('SELECT json, fetched_at FROM nyc_cache WHERE key=?').get(key);
      if (old) { const v = JSON.parse(old.json); if (v && typeof v === 'object' && !Array.isArray(v)) v.stale = true; return v; }
      bad('The city data service did not answer. Try again in a minute.', 502);
    }
    // A report with a failed section is kept only briefly, so the next visit tries again soon.
    q("INSERT INTO nyc_cache (key, json, fetched_at) VALUES (?,?,datetime('now', ?)) ON CONFLICT(key) DO UPDATE SET json=excluded.json, fetched_at=excluded.fetched_at").run(key, JSON.stringify(val), complete(val) ? `+${CFG.nycCacheHours} hours` : '+10 minutes');
    return val;
  })();
  inflight.set(key, p);
  try { return await p; } finally { inflight.delete(key); }
}
// --- Data feed monitor: every hour the server asks each city source for a known building and records what answered.
const FEEDS = { checked_at: null, ok: null, lines: [] };
async function checkFeeds() {
  if (!CFG.nycData) return FEEDS;
  const lines = await nyc.selfCheck(), ok = !lines.some((l) => l.startsWith('FAIL'));
  if (!ok && FEEDS.ok !== false) for (const a of q("SELECT id FROM users WHERE role='admin' AND disabled=0").all()) notify(a.id, null, 'feeds', `A New York City data feed is not answering: ${lines.filter((l) => l.startsWith('FAIL')).map((l) => l.slice(6).split(':')[0]).join(', ')}. See Admin, Data feeds.`);
  Object.assign(FEEDS, { checked_at: new Date().toISOString(), ok, lines });
  return FEEDS;
}
route('GET', '/api/health', () => ({ ok: true, feeds: !CFG.nycData ? 'off' : FEEDS.ok === null ? 'not checked yet' : FEEDS.ok ? 'ok' : 'degraded', feeds_checked_at: FEEDS.checked_at }));
route('GET', '/api/admin/feeds', (ctx) => { needAdmin(ctx); return { ...FEEDS, on: CFG.nycData, app_token: !!process.env.NYC_APP_TOKEN, analyst: analyst.enabled(), analyst_model: analyst.MODEL }; });
route('POST', '/api/admin/feeds/check', async (ctx) => { const u = needAdmin(ctx); rateLimit(`feeds:${u.id}`, 12, 3600000); return { ...(await checkFeeds()), on: CFG.nycData, app_token: !!process.env.NYC_APP_TOKEN, analyst: analyst.enabled(), analyst_model: analyst.MODEL }; });

// --- Ask the analyst (an AI model answers a question about one deal from that deal's figures)
route('POST', '/api/listings/(\\d+)/analyst', async (ctx, id) => {
  const u = needUser(ctx); if (!analyst.enabled()) bad('The analyst is not turned on.', 503);
  const l = getListing(id); visibleOrThrow(l, u);
  const a = access(l, u), b = await readJson(ctx.req);
  if (u.plan !== 'pro' && !isAdmin(u)) bad('The analyst is part of Pro.', 402);
  const question = str(b.question, 600); if (question.length < 8) bad('Ask a full question, for example "What is the price per unit and how does the cap rate move if I pay 5% less?"', 400, { field: 'question' });
  rateLimit(`analyst:${u.id}`, 30, 86400000);
  const f = [['Deal', l.title], ['Property type', l.asset_type], ['Market', `${l.city}, ${l.state}`], ['Asking price (USD)', l.price], ['Units or keys', l.units], ['Building area (SF)', l.sqft], ['Net operating income (USD per year)', l.noi], ['Cap rate (%)', l.cap_rate], ['Year built', l.year_built], ['Offered', DEAL_TYPES[l.deal_type]], ['Public summary', l.summary]];
  if (a && a.unlocked) f.push(["Seller's notes", l.details]); // the address and the seller's identity are never sent
  let answer;
  try { answer = await analyst.ask(f.filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => `${k}: ${String(v).slice(0, 3000)}`).join('\n'), question); }
  catch (e) { console.error('[analyst]', e.message); bad('The analyst could not answer just now. Try again in a minute.', 502); }
  return { answer, model: analyst.MODEL };
});

const needNyc = (ctx) => { if (!CFG.nycData) bad('Property records are not turned on.', 404); return needUser(ctx); };
// Suggestions under the address box. Open to everyone, like the box itself; the report still asks for an account.
route('GET', '/api/nyc/suggest', async (ctx) => {
  const text = str(ctx.url.searchParams.get('q'), 80).replace(/\s+/g, ' ').trim();
  if (!CFG.nycData || text.length < 3) return { results: [] };
  rateLimit(`nycsg:${ctx.ip}`, 400, 3600000);
  try { return { results: await cached(`suggest:${text.toLowerCase()}`, () => nyc.suggest(text)) }; } catch { return { results: [] }; }
});
route('GET', '/api/nyc/search', async (ctx) => {
  const u = needNyc(ctx), text = str(ctx.url.searchParams.get('q'), 120);
  if (text.length < 4) bad('Enter a street address in New York City.');
  rateLimit(`nycs:${u.id}`, 120, 3600000);
  return { results: await cached(`search:${text.toLowerCase().replace(/\s+/g, ' ')}`, () => nyc.search(text)) };
});
route('GET', '/api/nyc/property/(\\d{10})', async (ctx, bbl) => {
  const u = needNyc(ctx), bin = str(ctx.url.searchParams.get('bin'), 7);
  if (!nyc.validBbl(bbl)) bad('That is not a valid borough-block-lot number.');
  const day = nowSql().slice(0, 10), paid = u.plan === 'pro' || isAdmin(u);
  rateLimit(`nycp:${u.id}`, 150, 3600000);
  // Reserve today's slot before fetching, so parallel requests cannot slip past the limit.
  const fresh = q('INSERT OR IGNORE INTO nyc_views (user_id, bbl, day) VALUES (?,?,?)').run(u.id, bbl, day).changes;
  if (!paid && fresh && q('SELECT COUNT(*) c FROM nyc_views WHERE user_id=? AND day=?').get(u.id, day).c > CFG.nycFreeReports) {
    q('DELETE FROM nyc_views WHERE user_id=? AND bbl=? AND day=?').run(u.id, bbl, day);
    bad(`The free plan includes ${CFG.nycFreeReports} property ${CFG.nycFreeReports === 1 ? 'report' : 'reports'} a day. The count resets at midnight UTC. Upgrade to Pro for unlimited reports.`, 402);
  }
  let report;
  try { report = await cached(`prop:${bbl}:${nyc.validBin(bin) ? bin : ''}`, () => nyc.property(bbl, bin), (r) => Object.values(r.sources).every(Boolean)); }
  catch (e) { if (fresh) q('DELETE FROM nyc_views WHERE user_id=? AND bbl=? AND day=?').run(u.id, bbl, day); throw e; }
  // Only tell a member that a building is on the tape if they already have access to that deal's address.
  const deal = q("SELECT l.id FROM listings l WHERE l.status='live' AND l.deleted_at IS NULL AND l.state='NY' AND l.address LIKE ? AND (?=1 OR l.owner_id=? OR EXISTS (SELECT 1 FROM ndas n WHERE n.listing_id=l.id AND n.user_id=?)) LIMIT 1")
    .get(`${(report.lot && report.lot.address ? report.lot.address : '\u0000').replace(/[%_]/g, '')}%`, isAdmin(u) ? 1 : 0, u.id, u.id);
  return { report, live_deal: deal ? deal.id : null, remaining: paid ? null : Math.max(0, CFG.nycFreeReports - q('SELECT COUNT(*) c FROM nyc_views WHERE user_id=? AND day=?').get(u.id, day).c) };
});
// Saved properties: a member's own list of buildings from the records, exported as a spreadsheet file from the page.
route('GET', '/api/saved-properties', (ctx) => ({ saved: q('SELECT bbl, bin, address, borough, owner, note, created_at, checked_at FROM saved_props WHERE user_id=? ORDER BY created_at DESC').all(needUser(ctx).id) }));
route('POST', '/api/saved-properties/(\\d{10})', async (ctx, bbl) => {
  const u = needUser(ctx), b = await readJson(ctx.req), cap = u.plan === 'pro' || isAdmin(u) ? 1000 : 25;
  if (!nyc.validBbl(bbl)) bad('That is not a valid borough-block-lot number.');
  if (!q('SELECT 1 FROM saved_props WHERE user_id=? AND bbl=?').get(u.id, bbl) && q('SELECT COUNT(*) c FROM saved_props WHERE user_id=?').get(u.id).c >= cap) bad(cap === 25 ? 'The free plan keeps 25 saved properties. Upgrade to Pro for 1,000.' : 'You can keep up to 1,000 saved properties.', 402);
  q('INSERT INTO saved_props (user_id, bbl, bin, address, borough, owner, note) VALUES (?,?,?,?,?,?,?) ON CONFLICT(user_id, bbl) DO UPDATE SET note=excluded.note').run(u.id, bbl, nyc.validBin(b.bin) ? String(b.bin) : '', str(b.address, 200), str(b.borough, 40), str(b.owner, 200), str(b.note, 300));
  return { saved: true };
});
route('DELETE', '/api/saved-properties/(\\d{10})', (ctx, bbl) => { q('DELETE FROM saved_props WHERE user_id=? AND bbl=?').run(needUser(ctx).id, bbl); return { saved: false }; });
// Most active lenders, buyers and sellers. Rebuilt once a day in the background; pages read the saved copy.
let rankingsBusy = false;
async function refreshRankings() {
  if (rankingsBusy || !CFG.nycData) return; rankingsBusy = true;
  try { const r = await nyc.rankings(); q("INSERT INTO nyc_cache (key, json, fetched_at) VALUES ('rankings', ?, datetime('now','+20 days')) ON CONFLICT(key) DO UPDATE SET json=excluded.json, fetched_at=excluded.fetched_at").run(JSON.stringify(r));
    for (const list of ['buyers', 'sellers']) for (const e of r[list] || []) for (const t of e.through || []) rememberEntity(t, { firm: titleCase(e.name), source: 'the address it gave on a recorded document' }); } // every company a firm bought or sold through is remembered
  catch (e) { console.error('[rankings]', e.message); } finally { rankingsBusy = false; }
}
function rankingsDue() { const row = q("SELECT json FROM nyc_cache WHERE key='rankings'").get(), r = row ? JSON.parse(row.json) : null; return !r || r.v !== 7 || Date.now() - Date.parse(r.built_at) > 20 * 3600000; }
// The transactions and loans lists: the latest deeds and mortgages recorded against whole buildings. Rebuilt daily in the background, like the rankings.
let tapesBusy = false;
async function refreshTapes() {
  if (tapesBusy || !CFG.nycData) return; tapesBusy = true;
  // each list is built and saved on its own, so one failing does not hold back the other
  for (const t of ['DEED', 'MTGE']) { try { const r = await nyc.recentDocs(t); q("INSERT INTO nyc_cache (key, json, fetched_at) VALUES (?, ?, datetime('now','+20 days')) ON CONFLICT(key) DO UPDATE SET json=excluded.json, fetched_at=excluded.fetched_at").run(`tape:${t}`, JSON.stringify(r)); } catch (e) { console.error('[tapes]', t, e.message); } }
  tapesBusy = false;
}
const tape = (t) => { try { const row = q('SELECT json FROM nyc_cache WHERE key=?').get(`tape:${t}`); return row ? JSON.parse(row.json) : null; } catch { return null; } };
function tapesDue() { const d = tape('DEED'), m = tape('MTGE'); return !d || !m || d.v !== 3 || m.v !== 3 || Date.now() - Math.min(Date.parse(d.built_at), Date.parse(m.built_at)) > 20 * 3600000; }
route('GET', '/api/nyc/tape/(deeds|loans)', (ctx, which) => {
  const u = needNyc(ctx), r = tape(which === 'loans' ? 'MTGE' : 'DEED');
  if (!r) { refreshTapes(); return { building: true }; }
  const full = paid(u);
  return { ...r, rows: full ? r.rows : r.rows.slice(0, 25), total: r.rows.length, full };
});
route('GET', '/api/nyc/rankings', (ctx) => {
  const u = needNyc(ctx), row = q("SELECT json FROM nyc_cache WHERE key='rankings'").get();
  if (!row || JSON.parse(row.json).v !== 7) { refreshRankings(); return { building: true }; } // lists built before the companies-only rule are rebuilt, not shown
  const r = JSON.parse(row.json), paid = u.plan === 'pro' || isAdmin(u), cut = (a) => (paid ? a : a.slice(0, 10));
  return { ...r, lenders: cut(r.lenders), buyers: cut(r.buyers), sellers: cut(r.sellers), full: paid };
});
route('GET', '/api/nyc/air-rights', async (ctx) => {
  const u = needNyc(ctx), p = ctx.url.searchParams;
  if (u.plan !== 'pro' && !isAdmin(u)) bad('The air rights screen is part of Pro.', 402);
  const o = { borough: str(p.get('borough'), 1), min_unused: num(p.get('min_unused') || 10000, { max: 1e8 }), min_lot: num(p.get('min_lot') || 2500, { max: 1e8 }) };
  return { results: await cached(`air:${JSON.stringify(o)}`, () => nyc.airRights(o)) };
});

// --- distressed list, lender match, borough pages, map and watch alerts
const BOROUGHS = [{ code: '3', slug: 'brooklyn', name: 'Brooklyn', cities: ['brooklyn'] }, { code: '4', slug: 'queens', name: 'Queens', cities: ['queens', 'astoria', 'long island city', 'flushing', 'jamaica', 'ridgewood', 'forest hills', 'jackson heights', 'sunnyside', 'woodside', 'elmhurst', 'far rockaway'] },
  { code: '1', slug: 'manhattan', name: 'Manhattan', cities: ['manhattan', 'new york', 'new york city', 'nyc'] }, { code: '2', slug: 'bronx', name: 'The Bronx', cities: ['bronx', 'the bronx'] }, { code: '5', slug: 'staten-island', name: 'Staten Island', cities: ['staten island'] }];
const boroBy = (v) => BOROUGHS.find((b) => b.code === String(v) || b.slug === String(v).toLowerCase());
const boroDeals = (b) => q(`SELECT * FROM listings WHERE ${PUBLIC_LIVE} AND deleted_at IS NULL AND state='NY' AND lower(trim(city)) IN (${b.cities.map(() => '?').join(',')}) ORDER BY featured DESC, published_at DESC LIMIT 12`).all(...b.cities);
const paid = (u) => u.plan === 'pro' || isAdmin(u);
const day1 = (key, fn) => cached(key, fn); // kept for the usual cache period
route('GET', '/api/nyc/distressed', async (ctx) => {
  const u = needNyc(ctx), b = boroBy(ctx.url.searchParams.get('borough') || '3') || bad('Choose a borough.');
  rateLimit(`dist:${u.id}`, 120, 3600000);
  const r = await day1(`distressed:${b.code}`, () => nyc.distressed({ borough: b.code }));
  return { ...r, borough: b.name, lots: paid(u) ? r.lots : r.lots.slice(0, 10), full: paid(u) };
});
const LOAN_BANDS = { a: [0, 2e6, 'Under $2M'], b: [2e6, 5e6, '$2M to $5M'], c: [5e6, 15e6, '$5M to $15M'], d: [15e6, 5e7, '$15M to $50M'], e: [5e7, 0, '$50M and up'] };
route('GET', '/api/nyc/lender-match', async (ctx) => {
  const u = needNyc(ctx), p = ctx.url.searchParams, b = boroBy(p.get('borough') || '') || bad('Choose a borough.');
  const group = str(p.get('group'), 30), band = LOAN_BANDS[str(p.get('band'), 1)] || bad('Choose a loan size.');
  if (!nyc.GROUPS[group] || group === 'small-residential') bad('Choose a kind of property.');
  rateLimit(`lm:${u.id}`, 40, 3600000);
  const r = await cached(`lendermatch:${b.code}:${group}:${band[0]}`, () => nyc.lenderMatch({ borough: b.code, group, min: band[0], max: band[1] }));
  return { ...r, borough: b.name, group, band: band[2], lenders: paid(u) ? r.lenders : r.lenders.slice(0, 3), full: paid(u), total_lenders: r.lenders.length };
});
route('GET', '/api/nyc/borough/([a-z-]+)', async (ctx, slug) => {
  if (!CFG.nycData) bad('Not found.', 404);
  const b = boroBy(slug) || bad('That borough was not found.', 404);
  rateLimit(`boro:${ctx.ip}`, 120, 3600000);
  let sales = null; try { sales = await day1(`borosales:${b.code}`, () => nyc.boroughSales(b.code)); } catch { /* the page still shows deals and news */ }
  return { borough: b.name, slug: b.slug, deals: boroDeals(b).map(teaser), sales, news: q("SELECT id, title, created_at FROM news WHERE kind='sale' AND bbl LIKE ? ORDER BY id DESC LIMIT 12").all(`${b.code}%`), boroughs: BOROUGHS.map((x) => ({ slug: x.slug, name: x.name })) };
});
// The Data page's front: this month's sales in each borough, the largest of them, the busiest lenders and buyers, and the newest filed plans.
// Everything comes from copies already kept for the borough, rankings and news pages, so it costs nothing extra to show.
let overviewAt = 0, overviewVal = null;
route('GET', '/api/nyc/overview', async (ctx) => {
  if (!CFG.nycData) bad('Not found.', 404);
  rateLimit(`ov:${ctx.ip}`, 240, 3600000);
  if (overviewVal && Date.now() - overviewAt < 1800000) return overviewVal;
  const boroughs = (await Promise.all(BOROUGHS.map(async (b) => { try { const s = await day1(`borosales:${b.code}`, () => nyc.boroughSales(b.code)), r = s && s.report; return r ? { name: b.name, slug: b.slug, month: r.month, sales: r.sales, volume: r.volume, median_price: r.median_price, median_ppsf: r.median_ppsf, top: r.top.map((x) => ({ ...x, borough: b.name })) } : null; } catch { return null; } }))).filter(Boolean);
  const order = ['manhattan', 'brooklyn', 'queens', 'bronx', 'staten-island']; boroughs.sort((a, b) => order.indexOf(a.slug) - order.indexOf(b.slug));
  const month = boroughs.map((b) => b.month).sort().pop() || '';
  let rk = {}; try { rk = JSON.parse((q("SELECT json FROM nyc_cache WHERE key='rankings'").get() || {}).json || '{}'); } catch { rk = {}; }
  if (rk.v !== 7) rk = {};
  const top5 = (rows) => (rows || []).slice(0, 5).map((x) => ({ name: x.name, count: x.count, volume: x.volume, through: x.through || [] }));
  const fs = q("SELECT json FROM nyc_cache WHERE key='feedstate'").get(), feed = fs ? JSON.parse(fs.json) : {};
  const out = { register_through: feed.register_through || '', checked_at: feed.checked_at || '', month, boroughs: boroughs.map(({ top, ...b }) => b), top_sales: boroughs.filter((b) => b.month === month).flatMap((b) => b.top).sort((a, b) => b.price - a.price).slice(0, 8),
    lenders: top5(rk.lenders), buyers: top5(rk.buyers), ranked_from: rk.mtge_from && rk.deed_from ? (rk.mtge_from > rk.deed_from ? rk.mtge_from : rk.deed_from) : '', ranked_min: rk.min || 0, deeds: ((tape('DEED') || {}).rows || []).slice(0, 6), loans: ((tape('MTGE') || {}).rows || []).slice(0, 6), filings: q(`SELECT id, title, created_at FROM news WHERE kind='filing' AND ${NEWS_LIVE} ORDER BY id DESC LIMIT 6`).all(), sales_news: q(`SELECT id, title, created_at FROM news WHERE kind='sale' AND ${NEWS_LIVE} ORDER BY id DESC LIMIT 6`).all() };
  if (boroughs.length && out.deeds.length && out.loans.length && out.lenders.length) { overviewVal = out; overviewAt = Date.now(); } // an incomplete picture is not kept
  return out;
});
route('GET', '/api/nyc/map', async (ctx) => {
  const u = needNyc(ctx), p = ctx.url.searchParams, layer = str(p.get('layer'), 12), b = boroBy(p.get('borough') || '3') || bad('Choose a borough.');
  rateLimit(`map:${u.id}`, 300, 3600000);
  const pt = (x, note) => ({ bbl: x.bbl, address: x.address, lat: x.lat, lng: x.lng, note });
  if (layer === 'liens') { const r = await day1(`distressed:${b.code}`, () => nyc.distressed({ borough: b.code })); return { points: r.lots.filter((x) => x.lat && x.lng).slice(0, paid(u) ? 200 : 25).map((x) => pt(x, `Tax lien ${String(r.cycle || 'sale').toLowerCase()} list, ${r.month}. ${x.type}${x.units ? `, ${x.units} units` : ''}`)) }; }
  if (layer === 'sales') {
    const rows = q("SELECT id, title, bbl FROM news WHERE kind='sale' AND bbl LIKE ? ORDER BY id DESC LIMIT 80").all(`${b.code}%`);
    const lots = rows.length ? await cached(`maplots:${rows.map((r) => r.bbl).join(',').slice(0, 900)}`, async () => Object.fromEntries(await nyc.plutoLots(rows.map((r) => r.bbl), 'bbl,address,latitude,longitude'))) : {};
    return { points: rows.map((r) => { const l = lots[r.bbl]; return l && { bbl: r.bbl, address: String(l.address || ''), lat: Number(l.latitude), lng: Number(l.longitude), note: r.title, news: r.id }; }).filter((x) => x && x.lat && x.lng) };
  }
  if (layer === 'lots') {
    const box = ['south', 'west', 'north', 'east'].map((k) => Number(p.get(k)));
    if (box.some((v) => !Number.isFinite(v)) || box[2] - box[0] > 0.2 || box[3] - box[1] > 0.3 || box[2] <= box[0] || box[3] <= box[1]) bad('Zoom in to see buildings.');
    const r3 = (v) => Math.round(v * 500) / 500, key = box.map(r3), min = paid(u) ? 10000 : 50000;
    const rows = await cached(`lotsview:${key.join(',')}:${min}`, () => nyc.lotsInView({ south: key[0] - 0.002, west: key[1] - 0.002, north: key[2] + 0.002, east: key[3] + 0.002, min_sqft: min, limit: 250 }));
    return { points: rows.map((x) => pt(x, `${x.type}${x.units ? `, ${x.units} units` : ''}${x.sqft ? `, ${x.sqft.toLocaleString('en-US')} sq ft` : ''}`)) };
  }
  bad('Unknown map layer.');
});
// Once a day each saved property is checked against the city records; its saver is told when a new deed, mortgage, permit or violation appears.
let watchBusy = false;
async function checkWatches(max = 300) {
  if (watchBusy || !CFG.nycData) return 0; watchBusy = true; let told = 0;
  try {
    const lots = q("SELECT bbl, MAX(bin) bin, MIN(COALESCE(checked_at, '')) last FROM saved_props GROUP BY bbl HAVING last < datetime('now','-20 hours') ORDER BY last LIMIT ?").all(max);
    for (const lot of lots) {
      let snap; try { snap = await nyc.watchSnapshot(lot.bbl, lot.bin); } catch { continue; }
      for (const s of q('SELECT s.*, u.disabled FROM saved_props s JOIN users u ON u.id=s.user_id WHERE s.bbl=?').all(lot.bbl)) {
        let old = null; try { old = s.snapshot ? JSON.parse(s.snapshot) : null; } catch { /* treat as a first check */ }
        const merged = { ...(old || {}), ...snap }, news = [];
        if (old && !s.disabled) {
          const changed = (k) => snap[k] !== undefined && old[k] !== undefined && snap[k] !== old[k] && snap[k] !== '';
          if (changed('deed')) news.push(`a new deed was recorded${snap.deed_amount ? ` for $${Number(snap.deed_amount).toLocaleString('en-US')}` : ''}`);
          if (changed('loan')) news.push(`a new mortgage was recorded${snap.loan_amount ? ` for $${Number(snap.loan_amount).toLocaleString('en-US')}` : ''}${snap.loan_lender ? ` by ${line(snap.loan_lender, 80)}` : ''}`);
          if (changed('permit')) news.push('a new building permit was filed');
          if (changed('dob')) news.push('a new Buildings Department violation was issued');
          if (changed('hpd')) news.push('a new housing violation was issued');
        }
        q("UPDATE saved_props SET snapshot=?, checked_at=datetime('now') WHERE user_id=? AND bbl=?").run(JSON.stringify(merged), s.user_id, s.bbl);
        if (news.length) {
          const body = line(`${s.address || `Lot ${s.bbl}`}: ${news.join('; ')}.`, 380); told++;
          q('INSERT INTO notifications (user_id, listing_id, kind, body) VALUES (?,NULL,?,?)').run(s.user_id, 'watch', body);
          const u = q('SELECT email, disabled, email_verified FROM users WHERE id=?').get(s.user_id);
          if (canEmail(u)) sendEmail(u.email, `${CFG.siteName}: change at ${line(s.address || s.bbl, 80)}`, `${body}\n\nSee the property record: ${CFG.baseUrl}/property/${s.bbl}\n\nYou get this because the property is on your saved list: ${CFG.baseUrl}/property`);
        }
      }
    }
  } finally { watchBusy = false; }
  return told;
}
// The monthly borough report is also written up as a news article, once per borough per month.
const monthName = (ym) => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
async function refreshBoroughReports() {
  if (!CFG.nycData || !CFG.autoNews) return 0; let added = 0;
  for (const b of BOROUGHS) {
    try {
      const s = await day1(`borosales:${b.code}`, () => nyc.boroughSales(b.code)), r = s && s.report; if (!r || r.sales < 5) continue;
      const ref = `report:${b.code}:${r.month}`; if (q('SELECT 1 FROM news WHERE ref=?').get(ref)) continue;
      const prev = r.previous, delta = prev && prev.sales ? Math.round((r.sales - prev.sales) / prev.sales * 100) : null;
      const body = [`${r.sales} building sales were recorded in ${b.name} in ${monthName(r.month)}, totaling ${millions(r.volume)}, according to the Department of Finance sales file.${delta === null ? '' : ` That is ${delta === 0 ? 'level with' : `${Math.abs(delta)}% ${delta > 0 ? 'more' : 'fewer'} than`} the month before.`}`,
        `The median price was $${Number(r.median_price || 0).toLocaleString('en-US')}${r.median_ppsf ? `, and the median price per square foot was $${r.median_ppsf.toLocaleString('en-US')}` : ''}.`,
        r.top[0] ? `The largest sale was ${titleCase(r.top[0].address)}${r.top[0].neighborhood ? ` in ${titleCase(r.top[0].neighborhood)}` : ''}, ${/^[aeiou]/i.test(r.top[0].type) ? 'an' : 'a'} ${r.top[0].type}, at $${r.top[0].price.toLocaleString('en-US')}.` : '',
        r.neighborhoods.length ? `Most active neighborhoods: ${r.neighborhoods.slice(0, 4).map((x) => `${titleCase(x.name)} (${x.sales})`).join(', ')}.` : '',
        'Counts cover apartment, mixed-use, retail, office, industrial and hotel buildings and development sites priced above $250,000. Co-op and condo units and small houses are left out.'].filter(Boolean).join('\n\n');
      q("INSERT INTO news (title, body, url, kind, ref, bbl) VALUES (?,?,?, 'report', ?, '')").run(`${b.name} building sales, ${monthName(r.month)}: ${r.sales} sales totaling ${millions(r.volume)}`, body, `${CFG.baseUrl}/nyc/${b.slug}`, ref); added++;
    } catch (e) { console.error('[borough report]', b.slug, e.message); }
  }
  return added;
}

// --- lender directory and loan requests
const jl = (s) => { try { return JSON.parse(s); } catch { return []; } };
const lenderOut = (l) => ({ ...l, loan_types: jl(l.loan_types), asset_types: jl(l.asset_types), states: jl(l.states) });
function lenderInput(b) {
  const o = {
    name: line(b.name, 120), contact_name: line(b.contact_name, 120), email: line(b.email, 160), phone: line(b.phone, 40), website: line(b.website, 200),
    loan_types: JSON.stringify(list(b.loan_types, LOAN_TYPES)), asset_types: JSON.stringify(list(b.asset_types, ASSET_TYPES)), states: JSON.stringify(list(b.states, STATES)),
    min_loan: num(b.min_loan, { label: 'Smallest loan', field: 'min_loan' }), max_loan: num(b.max_loan, { label: 'Largest loan', field: 'max_loan' }), notes: str(b.notes, 1500),
  };
  if (o.name.length < 2) bad('Enter the lender name.');
  if (!isEmail(o.email)) bad('Enter a contact email for the lender.');
  if (o.website && !/^https?:\/\//i.test(o.website)) o.website = `https://${o.website}`;
  if (o.website && !/^https?:\/\/[^\s/]+\.[^\s/]+/i.test(o.website)) bad('That website address does not look right.', 400, { field: 'website' });
  if (o.loan_types === '[]') bad('Choose at least one loan type.');
  if (o.min_loan != null && o.max_loan != null && o.min_loan > o.max_loan) bad('The smallest loan is above the largest loan.', 400, { field: 'max_loan' });
  return o;
}
route('GET', '/api/lenders', (ctx) => {
  const p = ctx.url.searchParams, all = q("SELECT * FROM lenders WHERE status='live' ORDER BY name").all().map(lenderOut);
  const amt = Number(p.get('amount')) || 0, st = p.get('state'), lt = p.get('loan_type'), at = p.get('asset_type');
  return { lenders: all.filter((l) => (!st || !l.states.length || l.states.includes(st)) && (!lt || l.loan_types.includes(lt)) && (!at || !l.asset_types.length || l.asset_types.includes(at))
    && (!amt || ((l.min_loan == null || amt >= l.min_loan) && (l.max_loan == null || amt <= l.max_loan))))
    .map((l) => (ctx.user ? l : { ...l, email: undefined, phone: undefined, contact_name: undefined })) };
});
route('GET', '/api/lenders/mine', (ctx) => ({ lender: (() => { const l = q('SELECT * FROM lenders WHERE user_id=?').get(needUser(ctx).id); return l ? lenderOut(l) : null; })() }));
route('POST', '/api/lenders', async (ctx) => {
  const u = needVerified(ctx), o = lenderInput(await readJson(ctx.req)), cols = Object.keys(o), mine = q('SELECT id FROM lenders WHERE user_id=?').get(u.id);
  const old = mine && q('SELECT status, name, website FROM lenders WHERE id=?').get(mine.id);
  // A live lender who only changes contact details, programs or loan sizes stays in the directory; a new name or website is reviewed again.
  const keep = old && old.status === 'live' && old.name === o.name && (old.website || '') === (o.website || ''), status = keep ? 'live' : 'pending';
  if (mine) q(`UPDATE lenders SET ${cols.map((c) => `${c}=?`).join(',')}, status=? WHERE id=?`).run(...cols.map((c) => o[c]), status, mine.id);
  else q(`INSERT INTO lenders (user_id, ${cols.join(',')}) VALUES (?, ${cols.map(() => '?').join(',')})`).run(u.id, ...cols.map((c) => o[c]));
  if (!keep && !(old && old.status === 'pending')) for (const a of q("SELECT id FROM users WHERE role='admin'").all()) notify(a.id, null, 'review', `Lender profile waiting for review: ${o.name}`, false);
  return { ok: true, status };
});
const loanFits = (l, r) => !((l.states.length && !l.states.includes(r.state)) || !l.loan_types.includes(r.loan_type) || (l.asset_types.length && !l.asset_types.includes(r.asset_type)) || (l.min_loan != null && r.amount < l.min_loan) || (l.max_loan != null && r.amount > l.max_loan));
route('GET', '/api/loan-requests', (ctx) => {
  const u = needUser(ctx), any = q('SELECT * FROM lenders WHERE user_id=?').get(u.id), lender = any && any.status === 'live' ? any : null, lo = lender && lenderOut(lender);
  const mine = q('SELECT * FROM loan_requests WHERE user_id=? ORDER BY id DESC').all(u.id).map((r) => ({ ...r,
    responses: q('SELECT lr.note, lr.created_at, l.name, l.contact_name, l.email, l.phone FROM loan_responses lr JOIN lenders l ON l.id=lr.lender_id WHERE lr.request_id=? ORDER BY lr.id').all(r.id) }));
  const open = lender || isAdmin(u) ? q("SELECT r.id, r.loan_type, r.asset_type, r.city, r.state, r.amount, r.ltv, r.notes, r.created_at FROM loan_requests r WHERE r.status='open' AND r.user_id != ? ORDER BY r.id DESC LIMIT 200").all(u.id)
    .map((r) => { const mineR = lender && q('SELECT note, created_at FROM loan_responses WHERE request_id=? AND lender_id=?').get(r.id, lender.id);
      return { ...r, responded: !!mineR, my_note: mineR ? mineR.note : null, responded_at: mineR ? mineR.created_at : null, fits: lo ? loanFits(lo, r) : null }; })
    .sort((x, y) => (y.fits === true) - (x.fits === true)) : [];
  return { mine, open, is_lender: !!lender, lender_status: any ? any.status : null };
});
route('POST', '/api/loan-requests', async (ctx) => {
  const u = needVerified(ctx), b = await readJson(ctx.req), amount = num(b.amount, { label: 'Loan amount', field: 'amount' });
  if (!LOAN_TYPES.includes(b.loan_type)) bad('Choose a loan type.');
  if (!ASSET_TYPES.includes(b.asset_type)) bad('Choose a property type.');
  if (!STATES.includes(b.state)) bad('Choose a state.');
  if (!amount) bad('Enter the loan amount.', 400, { field: 'amount' });
  if (amount < 50000) bad('Loan requests start at $50,000. Check the amount.', 400, { field: 'amount' });
  if (q("SELECT COUNT(*) c FROM loan_requests WHERE user_id=? AND status='open'").get(u.id).c >= 10) bad('You can have up to 10 open loan requests.');
  q('INSERT INTO loan_requests (user_id, loan_type, asset_type, city, state, amount, ltv, notes) VALUES (?,?,?,?,?,?,?,?)').run(u.id, b.loan_type, b.asset_type, line(b.city, 80), b.state, amount, num(b.ltv, { max: 100, int: false, label: 'Loan to value', field: 'ltv' }), str(b.notes, 1500));
  let alerted = 0;
  for (const l of q("SELECT * FROM lenders WHERE status='live' AND user_id != ?").all(u.id).map(lenderOut)) {
    if (!loanFits(l, { state: b.state, loan_type: b.loan_type, asset_type: b.asset_type, amount })) continue;
    alerted++;
    notify(l.user_id, null, 'loan', `New loan request that fits your program: $${amount.toLocaleString('en-US')} ${b.loan_type.toLowerCase()}, ${b.asset_type}, ${b.state}. See Dashboard, Loans.`, true);
  }
  return { ok: true, alerted };
});
route('POST', '/api/loan-requests/(\\d+)/close', (ctx, id) => { q("UPDATE loan_requests SET status='closed' WHERE id=? AND user_id=?").run(Number(id), needUser(ctx).id); return { ok: true }; });
route('POST', '/api/loan-requests/(\\d+)/respond', async (ctx, id) => {
  const u = needVerified(ctx), lender = q("SELECT * FROM lenders WHERE user_id=? AND status='live'").get(u.id) || bad('Only approved lenders can respond to loan requests.', 403);
  const r = q("SELECT * FROM loan_requests WHERE id=? AND status='open'").get(Number(id)) || bad('That request is closed.', 404);
  const res = q('INSERT OR IGNORE INTO loan_responses (request_id, lender_id, note) VALUES (?,?,?)').run(r.id, lender.id, str((await readJson(ctx.req)).note, 1000));
  if (res.changes) {
    q('INSERT INTO notifications (user_id, listing_id, kind, body) VALUES (?,NULL,?,?)').run(r.user_id, 'loan', `${lender.name} is interested in your ${r.loan_type.toLowerCase()} loan request. Their contact details are under Dashboard, Loans.`);
    const b = q('SELECT email FROM users WHERE id=?').get(r.user_id); if (b) sendEmail(b.email, `${CFG.siteName}: a lender responded to your loan request`, `${lender.name} is interested in your $${r.amount.toLocaleString('en-US')} ${r.loan_type.toLowerCase()} request.\n\n${CFG.baseUrl}/dashboard?tab=loans`);
  }
  return { ok: true };
});
route('POST', '/api/admin/lenders/(\\d+)', async (ctx, id) => {
  needAdmin(ctx); const b = await readJson(ctx.req), l = q('SELECT * FROM lenders WHERE id=?').get(Number(id)) || bad('Lender not found.', 404);
  if (!['live', 'pending', 'rejected'].includes(b.status)) bad('Unknown status.');
  q('UPDATE lenders SET status=? WHERE id=?').run(b.status, l.id);
  notify(l.user_id, null, 'lender', b.status === 'live' ? `Your lender profile "${l.name}" is live in the directory. Borrowers' loan requests are under Dashboard, Loans.` : `Your lender profile "${l.name}" is not listed.`, b.status !== 'pending');
  return { ok: true };
});

// --- forum and news
const author = "u.name author, u.company author_company, u.role author_role";
route('GET', '/api/forum', (ctx) => {
  const page = int(ctx.url.searchParams.get('page'), 1, 1, 100000);
  return { total: q('SELECT COUNT(*) c FROM topics').get().c, page, per: 30,
    topics: q(`SELECT t.id, t.title, t.pinned, t.reply_count, t.created_at, t.last_at, ${author} FROM topics t JOIN users u ON u.id=t.user_id ORDER BY t.pinned DESC, t.last_at DESC LIMIT 30 OFFSET ?`).all((page - 1) * 30) };
});
route('GET', '/api/forum/(\\d+)', (ctx, id) => {
  const t = q(`SELECT t.*, ${author} FROM topics t JOIN users u ON u.id=t.user_id WHERE t.id=?`).get(Number(id)) || bad('That topic was not found.', 404);
  const me = ctx.user, can = (uid) => !!me && (me.id === uid || isAdmin(me));
  return { topic: { ...t, can_delete: can(t.user_id) },
    posts: q(`SELECT p.id, p.body, p.created_at, p.user_id, ${author} FROM posts p JOIN users u ON u.id=p.user_id WHERE p.topic_id=? ORDER BY p.id`).all(t.id).map((p) => ({ ...p, can_delete: can(p.user_id) })) };
});
route('POST', '/api/forum', async (ctx) => {
  const u = needVerified(ctx), b = await readJson(ctx.req), title = str(b.title, 140), body = str(b.body, 6000);
  if (title.length < 6) bad('Give the topic a title of a few words.');
  if (body.length < 10) bad('Write a little more before posting.');
  rateLimit(`forum:${u.id}`, 20, 3600000);
  return { id: Number(q('INSERT INTO topics (user_id, title, body) VALUES (?,?,?)').run(u.id, title, body).lastInsertRowid) };
});
route('POST', '/api/forum/(\\d+)/posts', async (ctx, id) => {
  const u = needVerified(ctx), t = q('SELECT id FROM topics WHERE id=?').get(Number(id)) || bad('That topic was not found.', 404);
  const body = str((await readJson(ctx.req)).body, 6000); if (body.length < 2) bad('Write a reply first.');
  rateLimit(`forum:${u.id}`, 20, 3600000);
  q('INSERT INTO posts (topic_id, user_id, body) VALUES (?,?,?)').run(t.id, u.id, body);
  q("UPDATE topics SET reply_count=reply_count+1, last_at=datetime('now') WHERE id=?").run(t.id);
  const top = q('SELECT user_id, title FROM topics WHERE id=?').get(t.id);
  if (top.user_id !== u.id) q('INSERT INTO notifications (user_id, listing_id, kind, body) VALUES (?,NULL,?,?)').run(top.user_id, 'forum', line(`${u.name} replied to your forum topic "${top.title}".`, 400));
  return { ok: true };
});
route('DELETE', '/api/forum/(\\d+)', (ctx, id) => {
  const u = needUser(ctx), t = q('SELECT * FROM topics WHERE id=?').get(Number(id)) || bad('That topic was not found.', 404);
  if (t.user_id !== u.id && !isAdmin(u)) bad('You can only delete your own topics.', 403);
  q('DELETE FROM topics WHERE id=?').run(t.id); return { ok: true };
});
route('DELETE', '/api/forum/posts/(\\d+)', (ctx, id) => {
  const u = needUser(ctx), p = q('SELECT * FROM posts WHERE id=?').get(Number(id)) || bad('That reply was not found.', 404);
  if (p.user_id !== u.id && !isAdmin(u)) bad('You can only delete your own replies.', 403);
  q('DELETE FROM posts WHERE id=?').run(p.id); q('UPDATE topics SET reply_count=MAX(0, reply_count-1) WHERE id=?').run(p.topic_id); return { ok: true };
});
route('POST', '/api/admin/forum/(\\d+)/pin', async (ctx, id) => { needAdmin(ctx); q('UPDATE topics SET pinned=? WHERE id=?').run((await readJson(ctx.req)).pinned ? 1 : 0, Number(id)); return { ok: true }; });
const NEWS_LIVE = "COALESCE(status,'live')='live'";
route('GET', '/api/news', (ctx) => {
  const kinds = { sales: ['sale', 'condo'], financing: ['loan', 'payoff', 'assignment'], plans: ['filing'] }[str(ctx.url.searchParams.get('kind'), 12)];
  return { news: (kinds ? q(`SELECT * FROM news WHERE kind IN (${kinds.map(() => '?').join(',')}) AND ${NEWS_LIVE} ORDER BY id DESC LIMIT 100`).all(...kinds) : q(`SELECT * FROM news WHERE ${NEWS_LIVE} ORDER BY id DESC LIMIT 100`).all()).map((n) => { const { extra, ...rest } = n; return { ...rest, card: newsCard(n) }; }),
    counts: Object.fromEntries(q(`SELECT kind, COUNT(*) c FROM news WHERE ${NEWS_LIVE} GROUP BY kind`).all().map((r) => [r.kind, r.c])) };
});
// What a list or an email shows beside a headline: the dollar figure, the kind of property and where it is.
const TAGS = [[/walk-up|elevator|apartment/i, 'Multifamily'], [/office/i, 'Office'], [/retail/i, 'Retail'], [/mixed-use/i, 'Mixed-use'], [/hotel/i, 'Hotel'], [/warehouse|industrial|garage/i, 'Industrial'], [/loft/i, 'Loft'], [/development site/i, 'Dev site'], [/health|school|worship/i, 'Institutional']];
function newsCard(n) {
  let x = null; try { x = n.extra ? JSON.parse(n.extra) : null; } catch { x = null; }
  const amt = (String(n.title).match(/\$[\d.,]+[KMB]\b/) || [''])[0], cls = (x && x.facts && x.facts.class) || '';
  const tag = /\((Referee|Receiver)\)/.test(n.title) ? 'Foreclosure sale' : n.kind === 'filing' ? 'Development' : n.kind === 'report' ? 'Market' : n.kind === 'lease' ? 'Ground lease' : n.kind === 'airrights' ? 'Air rights' : n.kind === 'payoff' ? 'Loan payoff' : n.kind === 'assignment' ? 'Loan transfer' : n.kind === 'condo' ? 'New condo' : ((TAGS.find(([re]) => re.test(cls) || re.test(n.title)) || [])[1] || '');
  const boro = (String(n.title).match(/\b(Manhattan|Brooklyn|Queens|the Bronx|Staten Island)\b/) || [''])[0].replace(/^the /, '');
  const value = amt ? Number(amt.replace(/[$,KMB]/g, '')) * ({ K: 1e3, M: 1e6, B: 1e9 }[amt.slice(-1)] || 1) : 0;
  return { amount: amt, value, tag, place: [(x && x.site && x.site.neighborhood) || '', boro].filter(Boolean).join(', ') };
}
const newsRow = (n) => { const { extra, ...rest } = n; return { ...rest, card: newsCard(n) }; };
route('GET', '/api/news/(\\d+)', (ctx, id) => ({ item: newsRow(q(`SELECT * FROM news WHERE id=? AND ${NEWS_LIVE}`).get(Number(id)) || bad('That article was not found.', 404)) }));
// The photo position, building facts and names for one story, read from city records once and kept with the story.
const extraBusy = new Map();
// A headline names who is behind the deal when the record itself says so: the firm a company gave as its contact (c/o),
// a person who bought or borrowed in their own name, or the owner on a filed plan. Names reached only by matching an
// address stay in the story text, where the basis can be stated.
// The site's own memory of who stands behind a company, built up from every record it reads.
const entKey = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
function rememberEntity(name, { firm = '', signer = '', source = '' } = {}) {
  const k = entKey(name); if (k.length < 6 || (!firm && !signer)) return;
  const old = q('SELECT * FROM entity_links WHERE entity=?').get(k);
  if (!old) q('INSERT INTO entity_links (entity, display, firm, signer, source) VALUES (?,?,?,?,?)').run(k, String(name), firm, signer, source);
  else q("UPDATE entity_links SET firm=?, signer=?, source=?, seen_at=datetime('now') WHERE entity=?").run(firm || old.firm, signer || old.signer, source || old.source, k);
}
const knownEntity = (name) => { const k = entKey(name); return k.length < 6 ? null : (q('SELECT firm, signer, source FROM entity_links WHERE entity=?').get(k) || null); };
// ---------------------------------------------------------------------------------------------------------------------
// The site's own copy of the register. It is filled a page at a time in the background, oldest first, until it holds two
// years; after that only the newest weeks are read again whenever the city releases a batch.
const cacheGet = (key) => { try { const r = q('SELECT json FROM nyc_cache WHERE key=?').get(key); return r ? JSON.parse(r.json) : null; } catch { return null; } };
const cacheSet = (key, val) => q("INSERT INTO nyc_cache (key, json, fetched_at) VALUES (?, ?, datetime('now','+400 days')) ON CONFLICT(key) DO UPDATE SET json=excluded.json, fetched_at=excluded.fetched_at").run(key, JSON.stringify(val));
const coFirm = (address) => { const m = String(address || '').match(/C\/O[:.]?\s*([A-Za-z0-9&'. -]{4,60}?)(?=\s+\d|\s*$|,)/i), v = m ? m[1].replace(/^(the|attn)\s+/i, '').trim() : ''; return v.length > 3 && nyc.isEntity(v.toUpperCase()) && !nyc.isAdviser(v) ? titleCase(v) : ''; };
const ROLE = (type, side) => (type === 'DEED' || type === 'DEEDO' ? (side === 1 ? 'Seller' : 'Buyer') : ['MLEA', 'LEAS', 'ASSTO'].includes(type) ? (side === 1 ? 'Landlord' : 'Tenant') : type === 'DEVR' ? (side === 1 ? 'Seller' : 'Buyer') : (side === 1 ? 'Borrower' : 'Lender'));
function saveDocs(rows) {
  const fresh = [];
  db.exec('BEGIN');
  try {
    for (const r of rows) {
      if (!q('SELECT 1 FROM acris_doc WHERE id=?').get(r.id)) fresh.push(r);
      q('INSERT OR REPLACE INTO acris_doc (id, type, amount, doc_date, recorded, pct, unit, lots, bbl, address, borough, cls, units, sqft) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(r.id, r.type, r.amount, r.date || '', r.recorded || '', r.pct, r.unit, Math.max(1, r.lots.length), r.bbl || '', r.address || '', r.borough || '', r.cls || '', r.units || 0, r.sqft || 0);
      q('DELETE FROM acris_party WHERE doc_id=?').run(r.id); q('DELETE FROM acris_lot WHERE doc_id=?').run(r.id);
      for (const p of r.parties) { const k = entKey(p.name); if (k && (p.side === 1 || p.side === 2)) q('INSERT INTO acris_party (doc_id, side, name, key, address) VALUES (?,?,?,?,?)').run(r.id, p.side, p.name, k, p.address || ''); }
      for (const b of r.lots.slice(0, 80)) q('INSERT INTO acris_lot (doc_id, bbl) VALUES (?,?)').run(r.id, b);
    }
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch { /* nothing open */ } throw e; }
  // Every company that names a firm as its contact is remembered, so the firm can be shown wherever that company turns up later.
  for (const r of rows) for (const p of r.parties) { if (!nyc.isEntity(p.name) || ROLE(r.type, p.side) === 'Lender') continue; const firm = coFirm(p.address); if (firm && entKey(firm) !== entKey(p.name)) rememberEntity(p.name, { firm, source: 'the address it gave on a recorded document' }); }
  return fresh;
}
let storeBusy = false;
async function storeStep() {
  if (storeBusy || !CFG.nycData) return; storeBusy = true;
  try {
    const st = cacheGet('store') || { since: new Date(Date.now() - 730 * 86400000).toISOString().slice(0, 10), offset: 0, done: false };
    if (!st.done) {
      const { rows, more } = await nyc.storePage({ since: st.since, offset: st.offset });
      saveDocs(rows); st.offset += rows.length; st.done = !more; if (st.done) st.recent = { since: new Date(Date.now() - 75 * 86400000).toISOString().slice(0, 10), offset: 0 };
    } else if (st.recent) {
      const { rows, more } = await nyc.storePage({ since: st.recent.since, offset: st.recent.offset });
      const fresh = saveDocs(rows); st.recent.offset += rows.length; if (!more) delete st.recent;
      try { storeNews(fresh); notifyFollowers(fresh); } catch (e) { console.error('[store news]', e.message); }
    } else { storeBusy = false; return; }
    st.docs = q('SELECT COUNT(*) c FROM acris_doc').get().c; st.at = new Date().toISOString(); cacheSet('store', st);
  } catch (e) { console.error('[store]', e.message); } finally { storeBusy = false; }
}
// Ground leases and air-rights transfers become short stories of their own as they reach the store.
function storeNews(rows) {
  if (!CFG.autoNews) return;
  for (const r of rows) {
    const lease = ['MLEA', 'LEAS', 'ASSTO'].includes(r.type), air = r.type === 'DEVR'; if ((!lease && !air) || r.unit || !r.address || !nyc.validBbl(r.bbl) || r.amount < 2000000) continue;
    if (q('SELECT 1 FROM news WHERE ref=?').get(`doc:${r.id}`)) continue;
    const who = (side) => { const list = r.parties.filter((p) => p.side === side).map((p) => p.name), cos = list.filter(nyc.isEntity), use = cos.length ? cos : list.map(nyc.personName); const first = use[0] || ''; const known = first ? knownEntity(first) : null; return known && known.firm ? known.firm : titleCase(use.slice(0, 2).join(' and ')); };
    const a = who(1), b = who(2); if (!a || !b) continue;
    const addr = titleCase(r.address), boro = r.borough === 'Bronx' ? 'the Bronx' : r.borough, when = new Date(`${r.recorded}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }), more = r.lots.length > 1 ? ` and ${r.lots.length - 1} other ${r.lots.length === 2 ? 'lot' : 'lots'}` : '';
    const title = lease ? `${b} leases ${addr}${more} in ${boro} from ${a} in a ${millions(r.amount)} lease` : `${b} buys ${millions(r.amount)} of air rights at ${addr}${more} in ${boro} from ${a}`;
    const body = lease ? `${b} leased ${addr}${more} in ${boro} from ${a}, a ${r.type === 'ASSTO' ? 'lease assignment' : 'memorandum of lease'} recorded ${when} shows. The amount on the record is $${Math.round(r.amount).toLocaleString('en-US')}.`
      : `${b} bought development rights at ${addr}${more} in ${boro} from ${a} for $${Math.round(r.amount).toLocaleString('en-US')}, a transfer recorded ${when} shows.`;
    q('INSERT INTO news (title, body, url, kind, ref, bbl) VALUES (?,?,?,?,?,?)').run(line(title, 190), body, `https://a836-acris.nyc.gov/DS/DocumentSearch/DocumentDetail?doc_id=${encodeURIComponent(r.id)}`, lease ? 'lease' : 'airrights', `doc:${r.id}`, r.bbl);
  }
}
// Loans paid off, loans that changed hands and new condominium declarations. Read two weeks behind for loans, so that a payoff or
// transfer that is only one leg of a refinancing or a sale is left to the story about that refinancing or sale.
// One loan is one story, however many lots or documents its release or transfer is recorded on.
const evKey = (kind, title) => { const m = kind === 'payoff' ? String(title).match(/pays off (\$\S+ .+?) loan on /) : String(title).match(/takes over (\$\S+) mortgage on .+ from (.+)$/); return m ? `${kind}:${m.slice(1).join('|')}` : ''; };
let eventBusy = false;
async function eventNews() {
  if (eventBusy || !CFG.nycData || !CFG.autoNews) return 0; const st = cacheGet('events') || {}, today = new Date().toISOString().slice(0, 10);
  if (st.day === today) return 0; eventBusy = true; let added = 0;
  try {
    const d = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10), rows = await nyc.eventDocs({ since: d(45), until: d(-1) }), seen = new Set();
    const who = (r, side) => { const list = r.parties.filter((p) => p.side === side).map((p) => p.name), cos = list.filter(nyc.isEntity).filter((v) => !nyc.isAdviser(v)), first = cos[0] || ''; if (!first) return ''; const known = knownEntity(first); return known && known.firm ? known.firm : titleCase(first); };
    const told = new Set(q("SELECT kind, title FROM news WHERE kind IN ('payoff','assignment') AND created_at > datetime('now','-90 days')").all().map((n) => evKey(n.kind, n.title)).filter(Boolean));
    for (const r of rows.sort((a, b) => ((b.loan || {}).amount || 0) - ((a.loan || {}).amount || 0))) {
      if (r.unit || !r.address || !nyc.validBbl(r.bbl) || q('SELECT 1 FROM news WHERE ref=?').get(`doc:${r.id}`)) continue;
      const addr = titleCase(r.address), boro = r.borough === 'Bronx' ? 'the Bronx' : r.borough, when = new Date(`${r.recorded}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
      const url = `https://a836-acris.nyc.gov/DS/DocumentSearch/DocumentDetail?doc_id=${encodeURIComponent(r.id)}`, more = r.lots.length > 1 ? ` and ${r.lots.length - 1} other ${r.lots.length === 2 ? 'lot' : 'lots'}` : '';
      let title = '', body = '', kind = '';
      if (r.type === 'CDEC') {
        const a = who(r, 1); if (!a || nyc.groupOf(r.cls) === 'small-residential') continue;
        kind = 'condo'; title = `${a} files condominium declaration for ${addr} in ${boro}`;
        body = `${a} recorded a condominium declaration for ${addr}${more} in ${boro} on ${when}. A declaration divides a building into units that can be sold one at a time.`;
      } else {
        if (!r.loan || r.recorded > d(14) || seen.has(`${r.type}:${r.loan.id}`) || q('SELECT 1 FROM news WHERE ref=?').get(`loan:${r.type}:${r.loan.id}`)) continue; // too recent to know what else was recorded with it
        const near = q("SELECT d.type FROM acris_lot l JOIN acris_doc d ON d.id=l.doc_id WHERE l.bbl=? AND d.id != ? AND d.type IN ('MTGE','AGMT','M&CON','CMTG','DEED') AND d.recorded BETWEEN date(?, '-60 days') AND date(?, '+30 days')").all(r.bbl, r.loan.id, r.recorded, r.recorded);
        if (near.length) continue; // part of a refinancing or a sale
        const a = who(r, 1), b = who(r, 2); const w1 = (v) => (String(v).toLowerCase().match(/[a-z0-9]{3,}/) || [''])[0];
        if (!a || !b || entKey(a) === entKey(b) || (r.type === 'ASST' && w1(a) && w1(a) === w1(b))) continue; seen.add(`${r.type}:${r.loan.id}`); // a lender moving a loan between its own companies is not news
        const amt = millions(r.loan.amount), made = new Date(`${r.loan.recorded}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
        if (r.type === 'SAT') { kind = 'payoff'; title = `${a} pays off ${amt} ${b} loan on ${addr} in ${boro}`;
          body = `${b} recorded a satisfaction of its ${amt} mortgage on ${addr}${more} in ${boro} on ${when}, which means ${a} has paid the loan off. The mortgage was recorded in ${made}. No new mortgage or deed of $2 million or more was recorded against the property in the weeks around it.`; }
        else { kind = 'assignment'; title = `${b} takes over ${amt} mortgage on ${addr} in ${boro} from ${a}`;
          body = `${a} assigned its ${amt} mortgage on ${addr}${more} in ${boro} to ${b}, an assignment recorded ${when} shows. The mortgage was recorded in ${made}. No new loan was recorded with it, which points to the loan itself changing hands and not a refinancing.`; }
      }
      if (kind !== 'condo') { const k = evKey(kind, title); if (told.has(k)) continue; told.add(k); }
      q('INSERT INTO news (title, body, url, kind, ref, bbl) VALUES (?,?,?,?,?,?)').run(line(title, 190), body, url, kind, r.type === 'CDEC' ? `doc:${r.id}` : `loan:${r.type}:${r.loan.id}`, r.bbl); added += 1;
    }
    cacheSet('events', { day: today, at: new Date().toISOString(), read: rows.length, added });
  } catch (e) { console.error('[event news]', e.message); } finally { eventBusy = false; }
  return added;
}
const blockKey = (bbl) => `block:${String(bbl)[0]}:${String(bbl).slice(1, 6)}`;
// A member following a company or a block hears when a new document names it.
function notifyFollowers(rows) {
  if (!rows.length) return;
  const follows = q('SELECT f.key, f.name, u.email, u.id FROM follows f JOIN users u ON u.id=f.user_id WHERE u.disabled=0').all(); if (!follows.length) return;
  const byUser = new Map();
  for (const r of rows) { if (r.unit) continue; const keys = new Set(); for (const b of (r.lots && r.lots.length ? r.lots : [r.bbl])) if (nyc.validBbl(b)) keys.add(blockKey(b)); for (const p of r.parties) { keys.add(entKey(p.name)); const k = knownEntity(p.name); if (k && k.firm) keys.add(entKey(k.firm)); }
    for (const f of follows) if (keys.has(f.key)) { const list = byUser.get(f.email) || []; list.push(`${f.name}: ${r.type === 'DEED' ? 'deed' : r.type === 'MTGE' ? 'mortgage' : 'document'} recorded ${r.recorded}, ${titleCase(r.address || '')}${r.borough ? `, ${r.borough}` : ''}${r.amount ? `, ${millions(r.amount)}` : ''}\n${CFG.baseUrl}${f.key.startsWith('block:') ? `/building/${r.bbl}` : `/company/${slugOf(f.key)}`}`); byUser.set(f.email, list); } }
  for (const [email, list] of byUser) sendEmail(email, `${CFG.siteName}: new records for what you follow`, `${list.slice(0, 30).join('\n\n')}\n\n--\nYou follow these on ${CFG.siteName}. Open one and press Following to stop.`);
}
const slugOf = (key) => String(key).toLowerCase().replace(/ /g, '-');
// Everything the store holds about one name: a company, a firm that acts through companies, a lender or a person.
let aliasAt = 0, aliasMap = new Map();
function aliasesOf(key) {
  if (Date.now() - aliasAt > 300000) { aliasMap = new Map(); for (const r of q("SELECT entity, firm FROM entity_links WHERE firm != ''").all()) { const k = entKey(r.firm); if (!aliasMap.has(k)) aliasMap.set(k, []); aliasMap.get(k).push(r.entity); } aliasAt = Date.now(); }
  return aliasMap.get(key) || [];
}
const GROUP_LABEL = { multifamily: 'Multifamily', 'mixed-use': 'Mixed-use', retail: 'Retail', office: 'Office', industrial: 'Industrial', hotel: 'Hotel', land: 'Development site', 'small-residential': 'Small residential', other: 'Other' };
function companyProfile(key) {
  const through = aliasesOf(key), keys = [key, ...through].slice(0, 400), marks = keys.map(() => '?').join(',');
  const rows = q(`SELECT d.*, p.side, p.name AS party FROM acris_party p JOIN acris_doc d ON d.id=p.doc_id WHERE p.key IN (${marks}) AND d.unit=0 ORDER BY d.recorded DESC, d.id LIMIT 600`).all(...keys);
  const seen = new Set(), deals = [], tally = {}, byBoro = {}, byType = {}, others = new Map();
  for (const r of rows) {
    const role = ROLE(r.type, r.side), k = `${r.id}|${role}`; if (seen.has(k)) continue; seen.add(k);
    const counted = r.type === 'DEED' || r.type === 'MTGE'; // consolidations and spreaders restate a loan and are listed, not added up
    if (counted) { const t = tally[role] || (tally[role] = { count: 0, volume: 0 }); t.count += 1; t.volume += r.amount;
      const b = byBoro[r.borough || 'Unknown'] || (byBoro[r.borough || 'Unknown'] = { count: 0, volume: 0 }); b.count += 1; b.volume += r.amount;
      const g = GROUP_LABEL[r.lots > 1 ? 'other' : nyc.groupOf(r.cls)] || 'Other', ty = byType[g] || (byType[g] = { count: 0, volume: 0 }); ty.count += 1; ty.volume += r.amount; }
    const other = q('SELECT name FROM acris_party WHERE doc_id=? AND side=? LIMIT 3').all(r.id, r.side === 1 ? 2 : 1).map((o) => { const kn = knownEntity(o.name); return { name: kn && kn.firm ? kn.firm : titleCase(nyc.isEntity(o.name) ? o.name : nyc.personName(o.name)), slug: slugOf(kn && kn.firm ? entKey(kn.firm) : entKey(o.name)) }; });
    if (counted) for (const o of other.slice(0, 1)) { const e = others.get(o.slug) || { ...o, count: 0, volume: 0 }; e.count += 1; e.volume += r.amount; others.set(o.slug, e); }
    if (deals.length < 150) deals.push({ id: r.id, type: r.type, role, amount: r.amount, recorded: r.recorded, address: r.address, borough: r.borough, bbl: r.lots === 1 ? r.bbl : '', lots: r.lots, as: entKey(r.party) === key ? '' : titleCase(r.party), other });
  }
  const self = q('SELECT display, firm, signer FROM entity_links WHERE entity=?').get(key), named = q('SELECT name FROM acris_party WHERE key=? LIMIT 1').get(key);
  const firmRow = through.length ? q("SELECT firm FROM entity_links WHERE entity=?").get(through[0]) : null;
  const name = firmRow && firmRow.firm ? firmRow.firm : named ? titleCase(nyc.isEntity(named.name) ? named.name : nyc.personName(named.name)) : self ? titleCase(self.display) : '';
  const top = (o) => Object.entries(o).map(([label, v]) => ({ label, ...v })).sort((a, b) => b.volume - a.volume);
  return { name, key, slug: slugOf(key), firm: self && self.firm ? { name: self.firm, slug: slugOf(entKey(self.firm)) } : null, signer: (self && self.signer) || '', through: through.slice(0, 40).map((t) => titleCase((q('SELECT display FROM entity_links WHERE entity=?').get(t) || {}).display || t)),
    tally, boroughs: top(byBoro), types: top(byType), counterparties: [...others.values()].sort((a, b) => b.volume - a.volume).slice(0, 8), deals };
}
route('GET', '/api/company/([a-z0-9-]{3,120})', (ctx, slug) => {
  rateLimit(`co:${ctx.ip}`, 240, 3600000);
  const key = slug.replace(/-/g, ' ').toUpperCase(), p = companyProfile(key);
  if (!p.name && !p.deals.length) bad('Nothing is on file for that name.', 404);
  const st = cacheGet('store') || {}, u = ctx.user;
  return { company: p, store: { done: !!st.done, since: st.since || '' }, following: u ? !!q('SELECT 1 FROM follows WHERE user_id=? AND key=?').get(u.id, key) : false };
});
route('POST', '/api/company/([a-z0-9-]{3,120})/follow', async (ctx, slug) => {
  const u = needUser(ctx), b = await readJson(ctx.req), key = slug.replace(/-/g, ' ').toUpperCase();
  if (b.on === false) { q('DELETE FROM follows WHERE user_id=? AND key=?').run(u.id, key); return { following: false }; }
  if (q('SELECT COUNT(*) c FROM follows WHERE user_id=?').get(u.id).c >= 100) bad('You can follow up to 100 companies.');
  const p = companyProfile(key); if (!p.name && !p.deals.length) bad('Nothing is on file for that name.', 404);
  q('INSERT OR IGNORE INTO follows (user_id, key, name) VALUES (?,?,?)').run(u.id, key, p.name || titleCase(key)); return { following: true };
});
route('GET', '/api/block/(\\d{10})/follow', (ctx, bbl) => ({ following: ctx.user ? !!q('SELECT 1 FROM follows WHERE user_id=? AND key=?').get(ctx.user.id, blockKey(bbl)) : false }));
route('POST', '/api/block/(\\d{10})/follow', async (ctx, bbl) => {
  const u = needUser(ctx), b = await readJson(ctx.req), key = blockKey(bbl); if (!nyc.validBbl(bbl)) bad('That block was not found.', 404);
  if (b.on === false) { q('DELETE FROM follows WHERE user_id=? AND key=?').run(u.id, key); return { following: false }; }
  if (q('SELECT COUNT(*) c FROM follows WHERE user_id=?').get(u.id).c >= 100) bad('You can follow up to 100 companies and blocks.');
  q('INSERT OR IGNORE INTO follows (user_id, key, name) VALUES (?,?,?)').run(u.id, key, `Block ${Number(bbl.slice(1, 6))}, ${nyc.BORO[bbl[0]]}`); return { following: true };
});
route('GET', '/api/me/follows', (ctx) => { const u = needUser(ctx); return { follows: q('SELECT key, name FROM follows WHERE user_id=? ORDER BY name').all(u.id).map((f) => ({ ...f, slug: slugOf(f.key) })) }; });
// Rental market figures by neighborhood. StreetEasy publishes them monthly; the site looks for a new month once a week.
const rents = require('./rents');
let rentsBusy = false;
async function refreshRents(force) {
  if (rentsBusy) return; const have = cacheGet('rents');
  if (!force && have && Date.now() - Date.parse(have.built_at) < 7 * 86400000) return;
  rentsBusy = true;
  try { const d = await rents.load(); if (d.areas.length >= 5) cacheSet('rents', d); else { console.error('[rents] nothing usable', d.errors.join('; ')); cacheSet('rentserr', { at: new Date().toISOString(), errors: d.errors, files: d.files }); } }
  catch (e) { console.error('[rents]', e.message); } finally { rentsBusy = false; }
}
route('GET', '/api/rents', (ctx) => {
  const d = cacheGet('rents'); if (!d) { refreshRents().catch(() => {}); return { building: true, areas: [], status: isAdmin(ctx.user) ? cacheGet('rentserr') : undefined }; }
  return { through: d.through, built_at: d.built_at, areas: d.areas.map(rents.summary), status: isAdmin(ctx.user) ? { errors: d.errors, files: d.files } : undefined };
});
route('GET', '/api/rents/([a-z0-9-]{2,80})', (ctx, slug) => {
  const d = cacheGet('rents') || bad('Rent figures are still loading.', 404), a = d.areas.find((x) => rents.keyOf(x.name).replace(/ /g, '-') === slug) || bad('No rent figures for that area.', 404);
  return { through: d.through, area: { ...rents.summary(a), series: { rent: a.rent, inventory: a.inventory, cuts: a.cuts } } };
});
// A rent report for one building: the city's record of the building beside asking rents in its neighborhood.
route('GET', '/api/rent-find', async (ctx) => {
  const text = str(ctx.url.searchParams.get('q'), 120); if (text.length < 4) bad('Enter a street address in New York City.');
  rateLimit(`rentfind:${ctx.ip}`, 60, 3600000);
  const hits = await cached(`search:${text.toLowerCase().replace(/\s+/g, ' ')}`, () => nyc.search(text));
  return { results: hits.slice(0, 5).map((h) => ({ label: h.label, borough: h.borough, bbl: h.bbl })) };
});
route('GET', '/api/rents/building/(\\d{10})', async (ctx, bbl) => {
  rateLimit(`rentrep:${ctx.ip}`, 60, 3600000);
  const d = cacheGet('rents') || bad('Rent figures are still loading.', 404), boro = nyc.BORO[bbl[0]] || '';
  const b = await cached(`rentlot:${bbl}`, async () => {
    const p = (await nyc.plutoLots([bbl], 'bbl,address,bldgclass,unitsres,unitstotal,bldgarea,resarea,yearbuilt,numfloors,zipcode')).get(bbl); if (!p) return { none: true };
    let hood = ''; try { const hits = await nyc.search(`${p.address}, ${boro}`); hood = (hits.find((h) => h.bbl === bbl) || hits[0] || {}).hood || ''; } catch { hood = ''; }
    return { address: p.address || '', cls: p.bldgclass || '', units: Number(p.unitsres) || 0, sqft: Number(p.bldgarea) || 0, res_sqft: Number(p.resarea) || 0, year: Number(p.yearbuilt) || 0, floors: Number(p.numfloors) || 0, zip: p.zipcode || '', hood };
  });
  if (!b || b.none) bad('That building was not found on the city tax map.', 404);
  const a = rents.areaFor(d, b.hood, boro) || bad('No rent figures for that area.', 404), sum = rents.summary(a);
  const avg = b.units && b.res_sqft ? Math.round(b.res_sqft / b.units) : 0, SIZE = { studio: 500, one: 750, two: 1050, three: 1400 }; // gross area per apartment, common space included
  const likely = avg ? Object.keys(SIZE).filter((k) => sum.rent[k]).sort((x, y) => Math.abs(SIZE[x] - avg) - Math.abs(SIZE[y] - avg))[0] || '' : '';
  const gross = {}; for (const k of Object.keys(sum.rent)) gross[k] = b.units ? Math.round(sum.rent[k].value * b.units * 12) : null;
  return { through: d.through, bbl,
    building: { address: titleCase(b.address), borough: boro, zip: b.zip, type: nyc.classLabel(b.cls), units: b.units, sqft: b.sqft, res_sqft: b.res_sqft, year: b.year, floors: b.floors, avg_sqft: avg, may_be_regulated: b.units >= 6 && b.year > 0 && b.year < 1974 },
    area: { ...sum, series: { rent: a.rent, inventory: a.inventory, cuts: a.cuts } }, likely, gross,
    per_sqft: likely && avg ? Math.round((sum.rent[likely].value * 12 / avg) * 100) / 100 : null };
});
route('POST', '/api/admin/rents/refresh', async (ctx) => { needAdmin(ctx); await refreshRents(true); const d = cacheGet('rents'); return { areas: d ? d.areas.length : 0, through: d ? d.through : '', errors: d ? d.errors : (cacheGet('rentserr') || {}).errors }; });
// Loans recorded five, seven and ten years ago: the terms most commercial mortgages are written for, so the ones most likely to be
// refinanced or repaid soon. The page says when each was recorded; it does not claim to know a maturity date.
let dueBusy = false;
async function refreshDue() {
  if (dueBusy || !CFG.nycData) return; dueBusy = true;
  try {
    const day = (ms) => new Date(ms).toISOString().slice(0, 10), out = [];
    for (const years of [5, 7, 10]) {
      const from = Date.now() - years * 31557600000 - 30 * 86400000, to = from + 210 * 86400000;
      const { rows } = await nyc.storePage({ since: day(from), until: day(to), types: ['MTGE'], min: 5000000, limit: 300 });
      for (const r of rows) {
        if (r.unit || !r.address || !nyc.validBbl(r.bbl)) continue;
        const later = q("SELECT 1 FROM acris_lot l JOIN acris_doc d ON d.id=l.doc_id WHERE l.bbl=? AND d.type IN ('MTGE','AGMT','M&CON','DEED') AND d.recorded > ?").get(r.bbl, r.recorded); if (later) continue; // sold or refinanced since
        const name = (side) => { const list = r.parties.filter((p) => p.side === side).map((p) => p.name), cos = list.filter(nyc.isEntity), first = (cos.length ? cos : list)[0] || ''; const kn = first ? knownEntity(first) : null; return first ? { name: kn && kn.firm ? kn.firm : titleCase(nyc.isEntity(first) ? first : nyc.personName(first)), slug: slugOf(kn && kn.firm ? entKey(kn.firm) : entKey(first)) } : null; };
        out.push({ years, recorded: r.recorded, amount: r.amount, address: r.address, borough: r.borough, bbl: r.lots.length === 1 ? r.bbl : '', lots: r.lots.length, type: r.lots.length > 1 ? 'portfolio' : nyc.classLabel(r.cls), borrower: name(1), lender: name(2) });
      }
    }
    if (out.length) cacheSet('due', { built_at: new Date().toISOString(), rows: out.sort((a, b) => b.amount - a.amount) });
  } catch (e) { console.error('[due]', e.message); } finally { dueBusy = false; }
}
route('GET', '/api/nyc/due', () => { const d = cacheGet('due'); if (!d || Date.now() - Date.parse(d.built_at) > 7 * 86400000) refreshDue().catch(() => {}); return d || { building: true, rows: [] }; });
// A company named only as a "care of" mailing address is usually the owner's office, but a management company at that address may
// manage the building without owning it. Such a name leads a headline only when a second record agrees: the same name on another
// document for the same company, or on the building's housing registration. Otherwise the story names the company as recorded.
const MANAGER = /\b(management|mgmt|managers?|managing|property services|realty services|asset services)\b/i;
function leadFirm(y, x) {
  const co = (addr) => { const m = String(addr || '').match(/C\/O[:.]?\s*([A-Za-z0-9&'. -]{4,60}?)(?=\s+\d|\s*$|,)/i); const v = m ? m[1].replace(/^(the|attn)\s+/i, '').trim() : ''; return v.length > 3 && nyc.isEntity(v.toUpperCase()) && !nyc.isAdviser(v) ? titleCase(v) : ''; };
  if (!y || y.person) return '';
  const a = co(y.address), b = co(y.also_address), firm = a || b; if (!firm || !MANAGER.test(firm)) return firm;
  const reg = entKey(JSON.stringify((x && x.registration) || {}));
  return (a && b && entKey(a) === entKey(b)) || (entKey(firm).length > 5 && reg.includes(entKey(firm))) ? firm : '';
}
function namedHeadline(n, x) {
  const co = (p) => { const m = String((p && p.address) || '').match(/C\/O[:.]?\s*([A-Za-z0-9&'. -]{4,60}?)(?=\s+\d|\s*$|,)/i); const v = m ? m[1].replace(/^(the|attn)\s+/i, '').trim() : ''; return v.length > 3 && nyc.isEntity(v.toUpperCase()) && !nyc.isAdviser(v) ? titleCase(v) : ''; };
  // The firm behind the entity when the record names one, otherwise the party exactly as the document names it.
  // A person goes beside an LLC in a headline only on the strictest evidence the records give: a city filing made in that company's
  // exact name, signed by that person as its owner or officer, within five years of the deal. Parent firms, shared addresses and
  // filings by an earlier owner of the lot never put a name in a headline.
  const exact = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  const signer = (y) => {
    const when = (x.deal && x.deal.date) || String(n.created_at || '').slice(0, 10), okName = (v) => /^[A-Za-z][A-Za-z.'-]+( [A-Za-z][A-Za-z.'-]*){1,3}$/.test(v) && !nyc.isEntity(v.toUpperCase()) && !/\b(n\/?a|none|unknown|owner|agent|manager|member|tbd|test)\b/i.test(v);
    const hits = (x.people || []).filter((p) => p.tie === 'party' && p.side === y.side && /^(Signed a building application as owner|Head officer|Officer)/.test(p.role) && p.for && exact(p.for) === exact(y.name) && exact(y.name).length > 5 && okName(String(p.name || '')) && p.date && when && Math.abs(new Date(p.date) - new Date(when)) < 5 * 31557600000);
    const names = [...new Set(hits.map((p) => exact(p.name)))];
    return names.length === 1 ? titleCase(hits[0].name) : ''; // two different signers for one company: name neither
  };
  const of = (side) => { const y = (x.parties || []).find((p) => p.side === side); if (!y) return ''; if (y.person) return titleCase(nyc.personName(y.name)); const firm = leadFirm(y, x), who = firm ? '' : signer(y);
    if (firm || who) rememberEntity(y.name, { firm, signer: who, source: firm ? 'the address it gave on a recorded document' : 'a city filing in its own name' });
    if (firm) return firm;
    const known = who ? null : knownEntity(y.name); // nothing on this record: what an earlier one showed
    if (known && known.firm && !MANAGER.test(known.firm)) return known.firm;
    const person = who || (known && known.signer) || '';
    return titleCase(y.name) + (person ? ` (${person})` : ''); };
  let t = String(n.title).replace(/ \(The\)(?= )/g, ''), m, out = '';
  // A headline that already carries names is taken back to its plain form first, so every story is named the same way.
  if (n.kind === 'sale' && (m = t.match(/^.+? buys (.+) for (\$[\d.,]+[KMB]?)(?: from .+?)?((?:, (?:up|down|[\d.]+x) .*)?)$/))) t = `${m[1]} sells for ${m[2]}${m[3]}`;
  else if (n.kind === 'sale' && !/ sells? for /.test(t) && (m = t.match(/^.+? sells (.+) for (\$[\d.,]+[KMB]?)(.*)$/))) t = `${m[1]} sells for ${m[2]}${m[3]}`;
  else if (n.kind === 'loan' && (m = t.match(/^(.+) lends (\$[\d.,]+[KMB]?) to .+ on (.+)$/))) t = `${m[1]} lends ${m[2]} on ${m[3]}`;
  if (n.kind === 'sale' && (m = t.match(/^(.+) sells? for (\$[\d.,]+[KMB]?)(.*)$/))) {
    let b = of('Buyer'), sl = of('Seller');
    // The same firm on both sides is a transfer between its own companies: name the companies, not the firm twice.
    if (b && sl && b === sl) { const nm = (side) => { const y = (x.parties || []).find((p) => p.side === side); return y ? titleCase(y.person ? nyc.personName(y.name) : y.name) : ''; }; b = nm('Buyer'); sl = nm('Seller'); }
    const tries = b ? [`${b} buys ${m[1]} for ${m[2]}${sl ? ` from ${sl}` : ''}${m[3]}`, `${b} buys ${m[1]} for ${m[2]}${sl ? ` from ${sl}` : ''}`, `${b} buys ${m[1]} for ${m[2]}`] : sl ? [`${sl} sells ${m[1]} for ${m[2]}${m[3]}`, `${sl} sells ${m[1]} for ${m[2]}`] : [];
    out = tries.find((h) => h.length <= 150) || tries.find((h) => h.length <= 190) || '';
  }
  else if (n.kind === 'loan' && (m = t.match(/^(.+) lends (\$[\d.,]+[KMB]?) on (.+)$/))) { const b = of('Borrower'); out = b ? `${m[1]} lends ${m[2]} to ${b} on ${m[3]}` : ''; }
  else if (n.kind === 'filing' && (m = t.match(/^(Demolition plans|Plans) filed (for|to convert) (.+)$/))) {
    const p = (x.people || []).find((y) => /^Signed/.test(y.role)), who = p ? (p.for && nyc.isEntity(p.for.toUpperCase()) ? titleCase(p.for) : titleCase(p.name)) : '';
    out = who ? `${who} files ${m[1] === 'Plans' ? 'plans' : 'demolition plans'} ${m[2]} ${m[3]}` : '';
  }
  return out && out.length <= 190 && out !== String(n.title) ? out : '';
}
async function newsExtra(n) {
  if (!CFG.nycData || !['sale', 'loan', 'filing'].includes(n.kind) || !nyc.validBbl(n.bbl)) return null;
  let old = null; try { old = n.extra ? JSON.parse(n.extra) : null; } catch { old = null; }
  const unnamed = old && n.kind !== 'filing' && !(old.people || []).some((p) => p.side === 'Buyer' || p.side === 'Borrower') && Date.parse(String(n.created_at || '').replace(' ', 'T') + 'Z') > Date.now() - 270 * 86400000;
  if (old && old.v === 17 && old.at > Date.now() - (unnamed ? 7 : 30) * 86400000) return old; // a new owner's own filings arrive later, so those are looked up again weekly
  if (extraBusy.has(n.id)) return extraBusy.get(n.id);
  const p = (async () => {
    try {
      const x = await nyc.newsExtra(n.bbl, n.kind, n.kind === 'loan' ? loanIds(n.ref)[0] : n.ref);
      if (!x.lat && !x.people.length && !x.parties.length) return old; // the city did not answer; try again on the next view
      const val = { v: 17, at: Date.now(), ...x }, head = namedHeadline(n, x);
      q('UPDATE news SET extra=? WHERE id=?').run(JSON.stringify(val), n.id); if (head) q('UPDATE news SET title=? WHERE id=?').run(head, n.id);
      return val;
    } catch (e) { console.error('[news extra]', n.id, e.message); return old; } finally { extraBusy.delete(n.id); }
  })();
  extraBusy.set(n.id, p); return p;
}
route('GET', '/api/news/(\\d+)/extra', async (ctx, id) => {
  const n = q(`SELECT * FROM news WHERE id=? AND ${NEWS_LIVE}`).get(Number(id)) || bad('That article was not found.', 404);
  if (!n.extra) rateLimit(`nx:${ctx.ip}`, 60, 3600000);
  const x = await newsExtra(n); if (!x) return { extra: null };
  // Other recent sales and loans by the same buyer or borrower, from the lists the site already keeps.
  const other = [], names = new Set((x.parties || []).filter((p) => p.side === 'Buyer' || p.side === 'Borrower').map((p) => p.name.toUpperCase())), self = new Set(n.kind === 'loan' ? loanIds(n.ref) : [String(n.ref)]);
  if (names.size) for (const [t, what, side] of [['DEED', 'Bought', 'to'], ['MTGE', 'Borrowed against', 'from']]) for (const r of ((tape(t) || {}).rows || [])) {
    if (other.length >= 6 || self.has(r.doc_id) || !r[side].names.some((nm) => names.has(String(nm).toUpperCase()))) continue;
    other.push({ what, address: r.address, borough: r.borough, more: r.lots > 1 ? r.lots - 1 : 0, amount: r.amount, date: r.recorded, bbl: r.lots === 1 ? r.bbl : '' });
  }
  const { v, at, ...rest } = x, multi = /\band \d+ other lots?\b/.test(n.body);
  if (n.kind === 'loan' && self.size > 1 && rest.deal) { // the figures are for the whole financing, not its largest piece
    const total = ((tape('MTGE') || {}).rows || []).filter((r) => self.has(r.doc_id)).reduce((t, r) => t + r.amount, 0), f = rest.facts || {};
    rest.deal = { ...rest.deal, amount: total || rest.deal.amount, per_sf: total && f.sqft ? Math.round(total / f.sqft) : undefined, per_unit: total && f.units ? Math.round(total / f.units) : undefined, pieces: self.size };
  }
  if (multi && rest.deal) { rest.deal = { ...rest.deal }; delete rest.deal.per_sf; delete rest.deal.per_unit; delete rest.deal.unused_sqft; } // one lot's size says nothing about a loan on several
  // Where each side stands on the site's own most-active lists, and what earlier records showed about a company this one does not explain.
  let rk = {}; try { rk = JSON.parse((q("SELECT json FROM nyc_cache WHERE key='rankings'").get() || {}).json || '{}'); } catch { rk = {}; }
  const ranks = [], LIST = { Buyer: 'buyers', Seller: 'sellers', Lender: 'lenders', Borrower: 'buyers' };
  for (const y of (rest.parties || [])) {
    const rows = rk.v === 7 ? (rk[LIST[y.side]] || []) : [], k = entKey(y.name);
    const i = rows.findIndex((r) => entKey(r.name) === k || (r.through || []).some((t) => entKey(t) === k));
    if (i >= 0 && y.side !== 'Borrower') ranks.push({ side: y.side, name: rows[i].name, rank: i + 1, list: LIST[y.side], count: rows[i].count, volume: rows[i].volume });
    const known = y.person ? null : knownEntity(y.name); if (known && (known.firm || known.signer)) y.known = known;
    const lf = leadFirm(y, rest) || (known && known.firm && !MANAGER.test(known.firm) ? known.firm : ''); if (lf && entKey(lf) !== entKey(y.name)) y.firm = lf;
  }
  // Asking rents for the building's neighborhood, or its borough when the neighborhood has no figures of its own.
  let rent = null; try { const card = newsCard(n), boro = (card.place.split(', ').pop() || ''); rent = rents.summary(rents.areaFor(cacheGet('rents'), rest.site && rest.site.neighborhood, boro)); } catch { rent = null; }
  return { extra: { ...rest, other, multi, ranks, rent } };
});
// Members send leads; nothing is published until an admin reads it and decides.
const newsFields = (b) => {
  const title = line(b.title, 160), body = str(b.body, 8000); let url = line(b.url, 300);
  if (url && !/^[a-z][a-z0-9+.-]*:/i.test(url)) url = `https://${url}`;
  if (title.length < 4 || body.length < 10) bad('Enter a headline and what happened.');
  if (url && !/^https?:\/\//i.test(url)) bad('The link should start with https://');
  return { title, body, url };
};
route('POST', '/api/news/leads', async (ctx) => {
  const u = needUser(ctx); rateLimit(`lead:${u.id}`, 5, 86400000);
  const f = newsFields(await readJson(ctx.req));
  q("INSERT INTO news (title, body, url, kind, status, user_id) VALUES (?,?,?, 'lead', 'pending', ?)").run(f.title, f.body, f.url, u.id);
  return { ok: true };
});
route('GET', '/api/admin/news/leads', (ctx) => { needAdmin(ctx); return { leads: q("SELECT n.*, u.name AS user_name, u.email AS user_email FROM news n LEFT JOIN users u ON u.id=n.user_id WHERE n.status='pending' ORDER BY n.id DESC LIMIT 100").all() }; });
route('POST', '/api/admin/news/(\\d+)/decide', async (ctx, id) => {
  needAdmin(ctx); const b = await readJson(ctx.req), row = q("SELECT * FROM news WHERE id=? AND status='pending'").get(Number(id)) || bad('That lead was not found.', 404);
  if (b.action === 'discard') { q('DELETE FROM news WHERE id=?').run(row.id); return { ok: true }; }
  if (b.action !== 'publish') bad('Choose publish or discard.');
  const f = newsFields({ title: b.title ?? row.title, body: b.body ?? row.body, url: b.url ?? row.url });
  q("UPDATE news SET title=?, body=?, url=?, status='live', created_at=datetime('now') WHERE id=?").run(f.title, f.body, f.url, row.id);
  return { ok: true };
});
// Sales news is written from deeds recorded with the city. Companies are named as recorded; private individuals are not named.
const millions = (v) => (v >= 1e9 ? `$${(v / 1e9).toFixed(2).replace(/\.?0+$/, '')}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(v >= 1e7 ? 1 : 2).replace(/\.?0+$/, '')}M` : `$${Math.round(v / 1e3)}K`);
const titleCase = (t) => String(t).toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\b(Llc|Lp|Llp|Inc|Hdfc|Ny|Nyc|Usa|Ii|Iii|Iv|Na|Fsb)\b/g, (m) => m.toUpperCase());
// Stories say what the record shows in as few words as it takes. The same rewrite is applied once to stories written before it.
function plainBody(body) {
  return String(body || '')
    .replace(/, according to (a deed|a mortgage|\d+ mortgages) recorded with the New York City Department of Finance on ([A-Z][a-z]+ \d{1,2}, \d{4})/g, (m, what, when) => `, ${what} recorded ${when} ${/^\d/.test(what) ? 'show' : 'shows'}`)
    .replace(/, according to an application filed with the New York City Department of Buildings on ([A-Z][a-z]+ \d{1,2}, \d{4})/g, ', an application filed with the Buildings Department on $1 shows')
    .replace(/City records describe the property as (an?) /g, (m, an) => `The property is ${an} `)
    .replace(/\n*Figures are taken from city records as filed\. A recorded price can reflect a transfer that was not an open-market sale\./g, '')
    .replace(/\n*A filing is an application, not an approval\. Figures are taken from the application as filed and can change before a permit is issued\./g, '')
    .replace(/\n*The figure is the mortgage amount as recorded\. When an existing loan is refinanced and consolidated, only the new money is recorded as a mortgage, so the full loan can be larger\./g, '')
    .trim();
}
function saleArticle(x) {
  const who = (names, word) => { const cos = names.filter(nyc.isEntity), use = cos.length ? cos : names.map(nyc.personName); return use.length ? titleCase(use.slice(0, 2).join(' and ')) : `a private ${word}`; };
  const addr = titleCase(x.address), buyer = who(x.buyers, 'buyer'), seller = who(x.sellers, 'seller'), boro = x.borough === 'Bronx' ? 'the Bronx' : x.borough, an = /^[aeiou]/i.test(x.type) ? 'an' : 'a';
  const change = x.prior && x.prior.price && x.prior.year ? (x.price - x.prior.price) / x.prior.price : null;
  const moved = change === null || Math.abs(change) < 0.03 || change > 9 || change < -0.9 ? '' : change >= 1 ? `, ${(x.price / x.prior.price).toFixed(1)}x its ${x.prior.year} price` : `, ${change > 0 ? 'up' : 'down'} ${Math.round(Math.abs(change) * 100)}% since ${x.prior.year}`;
  const facts = [x.units ? `${x.units} ${x.units === 1 ? 'unit' : 'units'}` : '', x.sqft ? `${x.sqft.toLocaleString('en-US')} square feet` : '', x.year ? `built in ${x.year}` : ''].filter(Boolean);
  const when = new Date(`${x.recorded}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const multi = x.lots > 1, more = multi ? ` and ${x.lots - 1} other ${x.lots === 2 ? 'lot' : 'lots'}` : '';
  const at = multi || x.type === 'property' ? '' : ` ${x.type}`;
  return {
    title: line(`${addr}${more}${at} in ${boro} ${multi ? 'sell' : 'sells'} for ${millions(x.price)}${multi ? '' : moved}`, 160),
    body: plainBody([`${buyer.charAt(0).toUpperCase()}${buyer.slice(1)} bought ${addr}${more} in ${boro} from ${seller} for $${x.price.toLocaleString('en-US')}, according to a deed recorded with the New York City Department of Finance on ${when}.`,
      multi ? `The deed covers ${x.lots} tax lots sold together.` : x.type !== 'property' || facts.length ? `City records describe the property as ${an} ${x.type}${facts.length ? ` with ${facts.join(', ')}` : ''}.` : '',
      !multi && x.prior && x.prior.price && x.prior.year ? `It last changed hands in ${x.prior.year} for $${x.prior.price.toLocaleString('en-US')}.` : '',
      'Figures are taken from city records as filed. A recorded price can reflect a transfer that was not an open-market sale.'].filter(Boolean).join('\n\n')),
  };
}
// Filing news is written from job applications filed with the Department of Buildings. Companies are named as filed; individuals are not.
const sentence = (t) => { const s = t === t.toUpperCase() ? t.toLowerCase() : t; return s.replace(/(^|[.!?]\s+)([a-z])/g, (m, a, b) => a + b.toUpperCase()).replace(/[\s.]+$/, '') + (t.length >= 220 ? '…' : '.'); };
function filingArticle(x) {
  const addr = titleCase(x.address).replace(/\b(\d+) (Street|Avenue|Road|Drive|Place)\b/g, (m, d, w) => `${d}${['th', 'st', 'nd', 'rd'][(d % 100 > 10 && d % 100 < 14) || d % 10 > 3 ? 0 : d % 10]} ${w}`);
  const boro = /bronx/i.test(x.borough) ? 'the Bronx' : titleCase(x.borough), owner = x.owner ? `${titleCase(x.owner)}${x.owner_signer ? ` (${titleCase(x.owner_signer)} signed as owner)` : ''}` : 'The owner';
  const when = new Date(`${x.filed}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const size = [x.stories ? `${x.stories}-story` : '', x.units ? `${x.units}-unit` : ''].filter(Boolean).join(', ');
  const facts = [x.area ? `${x.area.toLocaleString('en-US')} square feet of construction floor area` : '', x.cost >= 100000 ? `an estimated cost of $${Math.round(x.cost).toLocaleString('en-US')}` : ''].filter(Boolean);
  const title = x.kind === 'demolition' ? `Demolition plans filed for ${addr} in ${boro}` : x.kind === 'new' ? `Plans filed for ${size ? `${size} ` : ''}building at ${addr} in ${boro}` : `Plans filed to convert ${addr} in ${boro}${x.units ? ` to ${x.units} units` : ''}`;
  const lead = x.kind === 'demolition' ? `${owner} filed plans to demolish the ${x.was_stories ? `${x.was_stories}-story ` : ''}building at ${addr} in ${boro}${x.was ? `, which has ${x.was} dwelling ${x.was === 1 ? 'unit' : 'units'}` : ''}`
    : x.kind === 'new' ? `${owner} filed plans for a new ${size ? `${size} ` : ''}building at ${addr} in ${boro}`
    : `${owner} filed plans to alter ${addr} in ${boro}${x.units !== x.was ? `, taking it from ${x.was} dwelling ${x.was === 1 ? 'unit' : 'units'} to ${x.units}` : ''}`;
  return { title: line(title, 160), body: plainBody([`${lead}, according to an application filed with the New York City Department of Buildings on ${when}.`,
    facts.length && x.kind !== 'demolition' ? `The filing lists ${facts.join(' and ')}.` : '',
    x.description ? `The application describes the work as: "${sentence(x.description)}"` : '',
    'A filing is an application, not an approval. Figures are taken from the application as filed and can change before a permit is issued.'].filter(Boolean).join('\n\n')) };
}
// Financing news is written from mortgages recorded against whole buildings. Lenders and company borrowers are named as recorded; individuals are not.
function loanArticle(x, parts = []) {
  const several = parts.length > 1, total = several ? parts.reduce((t, p) => t + p.amount, 0) : x.amount;
  const addr = titleCase(x.address), boro = /bronx/i.test(x.borough) ? 'the Bronx' : x.borough, lender = titleCase(x.to.names.slice(0, 2).join(' and '));
  const borrower = x.from.names.length ? titleCase(x.from.names.slice(0, 2).join(' and ')) : 'a private borrower', more = x.lots > 1 ? ` and ${x.lots - 1} other ${x.lots === 2 ? 'lot' : 'lots'}` : '';
  const kind = x.lots > 1 || !x.type || x.type === 'property' || x.type === 'portfolio' ? '' : ` ${x.type}`, an = /^[aeiou]/i.test(x.type || '') ? 'an' : 'a';
  const facts = x.lots > 1 ? [] : [x.units ? `${x.units} ${x.units === 1 ? 'unit' : 'units'}` : '', x.sqft ? `${x.sqft.toLocaleString('en-US')} square feet` : ''].filter(Boolean);
  const when = new Date(`${x.recorded}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  return { title: line(`${lender} lends ${millions(total)} on ${addr}${kind} in ${boro}`, 160),
    body: plainBody([several ? `${lender} made loans totaling $${total.toLocaleString('en-US')} to ${borrower} secured by ${addr} in ${boro}${more}, according to ${parts.length} mortgages recorded with the New York City Department of Finance on ${when}: ${parts.map((p, i2) => `${i2 && i2 === parts.length - 1 ? 'and ' : ''}$${p.amount.toLocaleString('en-US')}`).join(parts.length > 2 ? ', ' : ' ').replace(', and ', ' and ')}.`
      : `${lender} made a $${x.amount.toLocaleString('en-US')} loan to ${borrower} secured by ${addr} in ${boro}${more}, according to a mortgage recorded with the New York City Department of Finance on ${when}.`,
      several ? 'Mortgages recorded together by one lender on one property are usually parts of a single financing, such as separate notes.' : '',
      kind && facts.length ? `City records describe the property as ${an} ${x.type} with ${facts.join(' and ')}.` : '',
      'The figure is the mortgage amount as recorded. When an existing loan is refinanced and consolidated, only the new money is recorded as a mortgage, so the full loan can be larger.'].filter(Boolean).join('\n\n')) };
}
let loansNewsBusy = false;
// Mortgages recorded the same day by the same lender to the same borrower on the same property are one financing: one story.
const loanIds = (ref) => String(ref || '').replace(/^loan:/, '').split('+').filter(Boolean);
function loanGroups(rows) {
  const by = new Map();
  for (const x of rows) { if (!x.to.names.length || !x.address) continue; const k = [x.bbl, x.recorded, x.to.names.join('|'), x.from.names.join('|')].join('~'); by.set(k, [...(by.get(k) || []), x]); }
  return [...by.values()].map((g) => g.sort((a, b) => b.amount - a.amount)).map((g) => ({ lead: g[0], parts: g, total: g.reduce((t, p) => t + p.amount, 0) }));
}
async function refreshLoansNews() {
  if (loansNewsBusy || !CFG.nycData || !CFG.autoNews) return 0; loansNewsBusy = true; let added = 0;
  try {
    if (!tape('MTGE')) await refreshTapes();
    const recent = ((tape('MTGE') || {}).rows || []).filter((x) => x.recorded > new Date(Date.now() - 60 * 86400000).toISOString().slice(0, 10));
    const have = q("SELECT id, ref FROM news WHERE kind='loan'").all(), idOf = new Map(); for (const n of have) for (const d of loanIds(n.ref)) idOf.set(d, n.id);
    const link = (d) => `https://a836-acris.nyc.gov/DS/DocumentSearch/DocumentDetail?doc_id=${encodeURIComponent(d)}`;
    for (const g of loanGroups(recent).filter((x) => x.total >= CFG.newsLoanMin).slice(0, 60).reverse()) {
      const ids = g.parts.map((p) => p.doc_id), ref = `loan:${ids.join('+')}`, mine = [...new Set(ids.map((d) => idOf.get(d)).filter(Boolean))].sort((a, b) => a - b);
      const a = loanArticle(g.lead, g.parts);
      if (mine.length) { // stories written one mortgage at a time are folded into the first of them
        const keep = have.find((n) => n.id === mine[0]); if (g.parts.length === 1 || (mine.length === 1 && keep.ref === ref)) continue;
        q("UPDATE news SET title=?, body=?, url=?, ref=?, bbl=?, extra='' WHERE id=?").run(a.title, a.body, link(g.lead.doc_id), ref, g.lead.bbl || '', keep.id);
        for (const id of mine.slice(1)) q("DELETE FROM news WHERE id=? AND kind='loan'").run(id);
        continue;
      }
      if (added >= 15) continue;
      q("INSERT INTO news (title, body, url, kind, ref, bbl) VALUES (?,?,?, 'loan', ?, ?)").run(a.title, a.body, link(g.lead.doc_id), ref, g.lead.bbl || ''); added++;
    }
  } catch (e) { console.error('[loans news]', e.message); } finally { loansNewsBusy = false; }
  return added;
}
let filingsBusy = false;
async function refreshFilingsNews() {
  if (filingsBusy || !CFG.nycData || !CFG.autoNews) return 0; filingsBusy = true; let added = 0;
  try {
    const done = new Set(q("SELECT ref FROM news WHERE kind='filing'").all().map((r) => r.ref));
    for (const x of (await nyc.recentFilings({ skip: done })).reverse()) {
      if (q('SELECT 1 FROM news WHERE ref=?').get(x.id)) continue;
      const a = filingArticle(x);
      q("INSERT INTO news (title, body, url, kind, ref, bbl) VALUES (?,?,?, 'filing', ?, ?)").run(a.title, a.body, 'https://a810-dobnow.nyc.gov/publish/Index.html#!/', x.id, x.bbl); added++;
    }
  } catch (e) { console.error('[filings news]', e.message); } finally { filingsBusy = false; }
  return added;
}
let newsBusy = false;
async function refreshSalesNews() {
  if (newsBusy || !CFG.nycData || !CFG.autoNews) return 0; newsBusy = true; let added = 0;
  try {
    const done = new Set(q("SELECT ref FROM news WHERE kind='sale'").all().map((r) => r.ref)); // by document, so a building that sells again gets a new story
    const sales = await nyc.recentSales({ min: CFG.newsMinPrice, skip: done });
    for (const x of sales.reverse()) {
      if (q("SELECT 1 FROM news WHERE ref=? OR (kind='sale' AND bbl=? AND created_at > datetime('now','-60 days'))").get(x.doc_id, x.bbl)) continue;
      const a = saleArticle(x);
      q("INSERT INTO news (title, body, url, kind, ref, bbl) VALUES (?,?,?, 'sale', ?, ?)").run(a.title, a.body, `https://a836-acris.nyc.gov/DS/DocumentSearch/DocumentDetail?doc_id=${encodeURIComponent(x.doc_id)}`, x.doc_id, x.bbl); added++;
    }
    q("INSERT INTO nyc_cache (key, json, fetched_at) VALUES ('salesnews', ?, datetime('now','+20 days')) ON CONFLICT(key) DO UPDATE SET json=excluded.json, fetched_at=excluded.fetched_at").run(JSON.stringify({ ran_at: new Date().toISOString(), added }));
  } catch (e) { console.error('[sales news]', e.message); } finally { newsBusy = false; }
  return added;
}
function salesNewsDue() { const row = q("SELECT json FROM nyc_cache WHERE key='salesnews'").get(); return !row || Date.now() - Date.parse(JSON.parse(row.json).ran_at) > 20 * 3600000; }
route('GET', '/api/admin/news/weekly', (ctx) => { needAdmin(ctx); const w = weeklyNews(), last = q("SELECT json FROM nyc_cache WHERE key='newsweekly'").get(); return { readers: weeklyReaders().length, asked: q('SELECT COUNT(*) c FROM users WHERE news_emails=1 AND disabled=0').get().c, preview: w, records: recordsNews(30), last: last ? JSON.parse(last.json) : null }; });
// One copy of this week's email to one address, to see it in a real inbox. Nothing is recorded, so the Tuesday send is unaffected.
route('POST', '/api/admin/news/weekly/test', async (ctx) => {
  const u = needAdmin(ctx), b = await readJson(ctx.req), email = line(b.email, 160).toLowerCase();
  if (!isEmail(email)) bad('Enter the address to send the test to.');
  rateLimit(`weeklytest:${u.id}`, 6, 86400000);
  const w = b.which === 'records' ? recordsNews(30) : weeklyNews(); if (!w) bad('There is nothing recent to send for that email.');
  const stop = `${CFG.baseUrl}/alerts`;
  sendEmail(email, `[Test] ${w.subject}`, `${w.text}\n\n--\nThis is a test copy of a ${CFG.siteName} news email.`, undefined, w.html.replace('{{STOP}}', h(stop)));
  return { ok: true, subject: w.subject, emailing: !!CFG.resendKey };
});
route('POST', '/api/admin/news/weekly', (ctx) => { const u = needAdmin(ctx); rateLimit(`weekly:${u.id}`, 3, 86400000); return sendWeeklyNews(true); });
route('POST', '/api/admin/news/refresh', async (ctx) => { const u = needAdmin(ctx); rateLimit(`newsref:${u.id}`, 6, 3600000); return { added: await refreshSalesNews() + await refreshFilingsNews() + await refreshLoansNews() }; });
route('DELETE', '/api/admin/news/(\\d+)', (ctx, id) => { needAdmin(ctx); q('DELETE FROM news WHERE id=?').run(Number(id)); return { ok: true }; });


function verifyStripe(raw, header, secret, now = Date.now()) {
  const pairs = String(header || '').split(',').map((p) => p.trim().split('=')), t = (pairs.find((p) => p[0] === 't') || [])[1];
  if (!t || Math.abs(now / 1000 - Number(t)) > 300) return false;
  const a = Buffer.from(crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex'));
  return pairs.filter((p) => p[0] === 'v1').some((p) => { const b = Buffer.from(String(p[1] || '')); return a.length === b.length && crypto.timingSafeEqual(a, b); });
}
route('POST', '/api/billing/webhook', async (ctx) => {
  if (!CFG.stripeWebhookSecret) bad('Billing webhook is not configured.', 503);
  const raw = (await readBody(ctx.req, 1024 * 1024)).toString('utf8');
  if (!verifyStripe(raw, ctx.req.headers['stripe-signature'], CFG.stripeWebhookSecret)) bad('Bad signature.', 400);
  let ev; try { ev = JSON.parse(raw); } catch { bad('Bad event.'); }
  const obj = (ev && ev.data && ev.data.object) || {};
  if (ev.type === 'checkout.session.completed' && obj.client_reference_id) {
    q("UPDATE users SET plan='pro', stripe_customer=? WHERE id=?").run(String(obj.customer || ''), Number(obj.client_reference_id));
  } else if (ev.type === 'customer.subscription.updated' && obj.customer) {
    q('UPDATE users SET plan=? WHERE stripe_customer=?').run(['active', 'trialing'].includes(obj.status) ? 'pro' : 'free', String(obj.customer));
  } else if (ev.type === 'customer.subscription.deleted' && obj.customer) {
    q("UPDATE users SET plan='free' WHERE stripe_customer=?").run(String(obj.customer));
  }
  return { received: true };
});

// ---------------------------------------------------------------- server
const STATIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8' };
const SECURITY = {
  'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'strict-origin-when-cross-origin',
  ...(CFG.prod ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob: https://tile.openstreetmap.org https://orthos.its.ny.gov; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};
// Plain HTML for search engines and link previews. The browser app replaces it once it loads.
const h = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PUBLIC_LIVE = "status='live' AND (public_at IS NULL OR public_at <= datetime('now'))";
const usd = (n) => (n == null ? '' : `$${Number(n).toLocaleString('en-US')}`);
function dealList(rows) {
  return rows.length ? `<ul>${rows.map((l) => `<li><a href="${dealPath(l)}">${h(l.title)}</a>, ${h(l.city)}, ${h(l.state)}. ${h(l.asset_type)}. ${usd(l.price)}${l.cap_rate ? `, ${l.cap_rate}% cap rate` : ''}.</li>`).join('')}</ul>` : '<p>No deals are listed here yet.</p>';
}
function prerender(pathname) {
  let m;
  if (pathname === '/news') {
    const rows = q(`SELECT id, title, created_at FROM news WHERE ${NEWS_LIVE} ORDER BY id DESC LIMIT 60`).all();
    return { title: `New York City building sales, financing and filed plans | ${CFG.siteName}`, desc: 'Building sales, new loans and filed building plans across New York City, written from city records.',
      html: `<h1>News</h1><ul>${rows.map((r) => `<li><a href="/news/${r.id}">${h(r.title)}</a></li>`).join('')}</ul>` };
  }
  if ((m = pathname.match(/^\/news\/(\d+)$/))) {
    const r = q(`SELECT * FROM news WHERE id=? AND ${NEWS_LIVE}`).get(Number(m[1])); if (!r) return null;
    return { title: `${r.title} | ${CFG.siteName}`, desc: String(r.body).split('\n')[0].slice(0, 155), html: `<h1>${h(r.title)}</h1>${String(r.body).split(/\n+/).map((p) => `<p>${h(p)}</p>`).join('')}` };
  }
  if ((m = pathname.match(/^\/nyc\/([a-z-]+)$/)) && boroBy(m[1])) {
    const b = boroBy(m[1]), rows = q("SELECT id, title FROM news WHERE kind IN ('sale','report') AND (bbl LIKE ? OR ref LIKE ?) ORDER BY id DESC LIMIT 30").all(`${b.code}%`, `report:${b.code}:%`);
    return { title: `${b.name} off-market deals, building sales and prices | ${CFG.siteName}`, desc: `Off-market buildings for sale in ${b.name}, recorded building sales, prices and a monthly sales report.`,
      html: `<h1>${h(b.name)}</h1><h2>Off-market deals</h2>${dealList(boroDeals(b))}<h2>Recorded sales</h2><ul>${rows.map((r) => `<li><a href="/news/${r.id}">${h(r.title)}</a></li>`).join('')}</ul>` };
  }
  if (pathname === '/data') return { title: `New York City property data | ${CFG.siteName}`, desc: 'Property records, owner and lender rankings and unused development rights for every lot in New York City.', html: '<h1>Data</h1><p>Property records, the most active lenders, buyers and sellers, and unused development rights for every lot in New York City, read from city records.</p>' };
  if ((m = pathname.match(/^\/building\/(\d{10})$/))) {
    const b = building(m[1]); if (!b) return null;
    return { title: `${b.address}, ${b.borough}: recorded sales and filed plans | ${CFG.siteName}`, desc: `Recorded sales and building plans filed for ${b.address} in ${b.borough}, from New York City records.`,
      html: `<h1>${h(b.address)}</h1><p>${h(b.borough)}, New York City</p>${b.articles.map((a) => `<h2><a href="/news/${a.id}">${h(a.title)}</a></h2><p>${h(a.lead)}</p>`).join('')}` };
  }
  { const PAGES = {
    '/about': ['About', 'A desk for off-market buildings: owners and brokers list quietly, buyers sign a confidentiality agreement to see the address and the numbers.', 'About the desk'],
    '/pricing': ['Pricing', 'Browsing deals and deal alerts are free. Pro adds unlimited New York City property reports and the full transaction and loan lists.', 'Pricing'],
    '/lenders': ['Lenders and loan requests', 'Lenders post the loans they make; borrowers post what they need financed. Free to list.', 'Lenders'],
    '/list': ['List an off-market building', 'Send a building to the desk in two minutes. Your name and the address stay private until a buyer signs a confidentiality agreement.', 'List a deal'],
    '/transactions': ['New York City building sales, newest first', 'Every recorded building sale of $2 million or more in New York City, with buyer, seller, price per square foot and the deed.', 'Transactions'],
    '/loans': ['New York City commercial mortgages, newest first', 'Every recorded mortgage of $2 million or more on a New York City building, with lender, borrower and the document.', 'Loans'],
    '/terms': ['Terms of use', 'The terms for using the site.', 'Terms of use'], '/privacy': ['Privacy', 'What the site collects and how it is used.', 'Privacy'],
    '/nda': ['Confidentiality agreement', 'The confidentiality agreement a buyer signs before seeing a deal.', 'Confidentiality agreement'],
    '/contact': ['Contact', 'How to reach the desk by email or WhatsApp.', 'Contact'],
  }; const pg = PAGES[pathname]; if (pg) return { title: `${pg[0]} | ${CFG.siteName}`, desc: pg[1], html: `<h1>${h(pg[2])}</h1><p>${h(pg[1])}</p>` }; }
  if (pathname === '/alerts') return { title: `Off-market deal alerts by email and WhatsApp | ${CFG.siteName}`, desc: 'New off-market buildings sent to your email and WhatsApp the day they are listed. Free.', html: '<h1>New off-market deals, sent to you</h1><p>Enter your email to get each new deal the day it is listed. Add WhatsApp in one tap.</p>' };
  if (pathname === '/' || pathname === '/deals') {
    return { title: pathname === '/' ? `${CFG.siteName}: off-market buildings for sale` : `Off-market buildings for sale | ${CFG.siteName}`, desc: 'Off-market buildings offered by owners and their brokers. Free to browse. The address opens when you sign a confidentiality agreement.',
      html: `<h1>${pathname === '/' ? 'Off-market deals, straight to you.' : 'Deals'}</h1><p>${h(CFG.tagline)}</p>${dealList(q(`SELECT * FROM listings WHERE ${PUBLIC_LIVE} ORDER BY featured DESC, published_at DESC LIMIT 25`).all())}<p><a href="/markets">Browse by state</a></p>` };
  }
  if (pathname === '/markets') {
    const rows = q(`SELECT state, COUNT(*) c FROM listings WHERE ${PUBLIC_LIVE} GROUP BY state ORDER BY state`).all();
    return { title: `Off-market real estate deals by state | ${CFG.siteName}`, desc: 'Off-market commercial and multifamily deals by state.',
      html: `<h1>Markets</h1><ul>${rows.map((r) => `<li><a href="/markets/${r.state}">${r.state}</a>: ${r.c} ${r.c === 1 ? 'deal' : 'deals'}</li>`).join('')}</ul>` };
  }
  if ((m = pathname.match(/^\/markets\/([A-Za-z]{2})$/)) && STATES.includes(m[1].toUpperCase())) {
    const st = m[1].toUpperCase();
    return { title: `Off-market real estate deals in ${st} | ${CFG.siteName}`, desc: `Off-market commercial and multifamily deals in ${st}.`,
      html: `<h1>Off-market deals in ${st}</h1>${dealList(q(`SELECT * FROM listings WHERE ${PUBLIC_LIVE} AND state=? ORDER BY published_at DESC LIMIT 50`).all(st))}` };
  }
  if ((m = pathname.match(DEAL_RE))) {
    const l = q(`SELECT * FROM listings WHERE id=? AND deleted_at IS NULL AND ${PUBLIC_LIVE}`).get(Number(m[1]));
    if (!l) return null;
    const facts = `${h(l.city)}, ${h(l.state)}. ${h(l.asset_type)}. Asking ${usd(l.price)}${l.cap_rate ? `, ${l.cap_rate}% cap rate` : ''}${l.units ? `, ${l.units} units` : ''}${l.sqft ? `, ${Number(l.sqft).toLocaleString('en-US')} square feet` : ''}.`;
    // Search engines get the public facts only: market, type, price and size. No street address, no owner, no broker.
    const ld = { '@context': 'https://schema.org', '@type': 'RealEstateListing', name: l.title, description: String(l.summary).slice(0, 300), url: `${CFG.baseUrl}${dealPath(l)}`, datePosted: (l.published_at || l.created_at).slice(0, 10),
      offers: { '@type': 'Offer', price: l.price, priceCurrency: 'USD', availability: 'https://schema.org/InStock' }, contentLocation: { '@type': 'Place', address: { '@type': 'PostalAddress', addressLocality: l.city, addressRegion: l.state, addressCountry: 'US' } }, provider: { '@type': 'Organization', name: CFG.siteName, url: CFG.baseUrl } };
    return { title: `${l.title}, ${l.city}, ${l.state} | ${CFG.siteName}`, desc: `${l.asset_type} in ${l.city}, ${l.state}. Asking ${usd(l.price)}. ${String(l.summary)}`.slice(0, 155), canonical: dealPath(l), ld,
      html: `<h1>${h(l.title)}</h1><p>${facts}</p><p>${h(l.summary)}</p><p>The address, documents and seller are available after signing a confidentiality agreement.</p>` };
  }
  return null;
}
const APP_ROUTES = /^\/(|rankings|deals|deals\/\d+|deals\/\d+\/book|list|list\/\d+|dashboard|admin|login|signup|forgot|reset|verify|pricing|terms|privacy|nda|listing-terms|markets|markets\/[A-Za-z]{2}|property|property\/\d{10}|air-rights|lenders|forum|forum\/\d+|news|news\/\d+|data|unsubscribe|two-step-reset|contact|alerts|about|transactions|loans|building\/\d{10}|deals\/\d+-[a-z0-9-]*|distressed|lender-match|map|nyc\/(brooklyn|queens|manhattan|bronx|staten-island))$/;
// The app's files carry a version in their address, so browsers can keep them for a year and still pick up every deploy.
const VERSION = sha(['app.js', 'styles.css', 'features.css'].map((f) => { try { return fs.readFileSync(path.join(STATIC, f)); } catch { return ''; } }).join('|')).slice(0, 10);
const ZIPPED = /^(text\/|application\/(json|xml|manifest\+json|rss\+xml)|image\/svg)/;
const gzCache = new Map();
function send(req, res, status, headers, body, cacheKey) {
  let out = body;
  if (body && body.length > 900 && ZIPPED.test(headers['Content-Type'] || '') && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
    out = cacheKey ? gzCache.get(cacheKey) : null;
    if (!out) { out = zlib.gzipSync(body, { level: cacheKey ? 9 : 5 }); if (cacheKey) gzCache.set(cacheKey, out); }
    headers = { ...headers, 'Content-Encoding': 'gzip' };
  }
  res.writeHead(status, { ...headers, Vary: 'Accept-Encoding', 'Content-Length': out ? out.length : 0 });
  res.end(req.method === 'HEAD' ? undefined : out);
}
function serveStatic(req, res, pathname, versioned) {
  let file = path.normalize(path.join(STATIC, pathname)), status = 200;
  if (pathname === '/robots.txt') { res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end(`User-agent: *\nDisallow: /api/\nDisallow: /files/\nDisallow: /dashboard\nDisallow: /admin\nSitemap: ${CFG.baseUrl}/sitemap.xml\n`); }
  if (!file.startsWith(STATIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    if (path.extname(pathname)) { res.writeHead(404, { ...SECURITY, 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found'); }
    file = path.join(STATIC, 'index.html');
    const deal = pathname.match(DEAL_RE);
    // Unknown pages, and deals that are not public, answer 404 so search engines drop them; the app still loads for signed-in members.
    const article = pathname.match(/^\/news\/(\d+)$/), bld = pathname.match(/^\/building\/(\d{10})$/);
    if (!APP_ROUTES.test(pathname) || (bld && !building(bld[1])) || (article && !q(`SELECT 1 FROM news WHERE id=? AND ${NEWS_LIVE}`).get(Number(article[1]))) || (deal && !q(`SELECT 1 FROM listings WHERE id=? AND deleted_at IS NULL AND ${PUBLIC_LIVE}`).get(Number(deal[1])))) status = 404;
  }
  const ext = path.extname(file);
  let body = fs.readFileSync(file);
  if (ext === '.html') {
    const site = CFG.siteName.replace(/[<>&"]/g, ''), tag = CFG.tagline.replace(/[<>&"]/g, '');
    let page = body.toString('utf8').replaceAll('<span>{{SITE_NAME}}</span>', () => `<span>${site}</span>`).replaceAll('{{SITE_NAME}} home', () => `${site} home`).replaceAll('{{V}}', VERSION), pre = null;
    try { pre = prerender(pathname); } catch (e) { console.error(e); }
    const title = pre ? pre.title : site, desc = pre ? pre.desc : tag, url = `${CFG.baseUrl}${(pre && pre.canonical) || (pathname === '/' ? '' : pathname)}`;
    // Function replacers insert the text literally; a string replacement would treat "$" patterns in listing text as instructions.
    const head = `${status === 200 ? `<link rel="canonical" href="${h(url)}">` : '<meta name="robots" content="noindex">'}<meta property="og:site_name" content="${h(site)}"><meta property="og:type" content="website"><meta property="og:title" content="${h(title)}"><meta property="og:description" content="${h(desc)}"><meta property="og:url" content="${h(url)}"><meta property="og:image" content="${CFG.baseUrl}/icon-512.png"><meta name="twitter:card" content="summary">${pre && pre.ld ? `<script type="application/ld+json">${JSON.stringify(pre.ld).replace(/</g, '\\u003c')}</script>` : ''}`;
    page = page.replace('<title>{{SITE_NAME}}</title>', () => `<title>${h(title)}</title>`).replace('content="{{TAGLINE}}"', () => `content="${h(desc)}"`).replace('</head>', () => `${head}\n</head>`);
    if (pre) page = page.replace('<main id="main" class="wrap" tabindex="-1"></main>', () => `<main id="main" class="wrap" tabindex="-1">${pre.html}</main>`);
    return send(req, res, status, { ...SECURITY, 'Content-Type': TYPES[ext], 'Cache-Control': 'no-cache' }, Buffer.from(page));
  }
  send(req, res, status, { ...SECURITY, 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': versioned ? 'public, max-age=31536000, immutable' : 'public, max-age=300' }, body, `${file}:${fs.statSync(file).mtimeMs}`);
}
const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, 'http://x'); }
  catch { res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }); return res.end('{"error":"Bad request."}'); }
  const isApi = url.pathname.startsWith('/api/') || url.pathname.startsWith('/files/');
  try {
    if (!isApi) {
      if (req.method !== 'GET' && req.method !== 'HEAD') bad('Not found.', 404);
      if (url.pathname === '/feed.xml') {
        const rows = q("SELECT * FROM listings WHERE status='live' AND deleted_at IS NULL AND (public_at IS NULL OR public_at <= datetime('now')) ORDER BY COALESCE(public_at, published_at) DESC LIMIT 40").all();
        const item = (l) => `<item><title>${h(`${l.title}, ${l.city}, ${l.state}`)}</title><link>${CFG.baseUrl}${dealPath(l)}</link><guid isPermaLink="true">${CFG.baseUrl}/deals/${l.id}</guid><pubDate>${new Date(`${(l.public_at || l.published_at || l.created_at).replace(' ', 'T')}Z`).toUTCString()}</pubDate><description>${h(`${l.asset_type}. Asking $${Number(l.price || 0).toLocaleString('en-US')}${l.units ? `, ${l.units} units` : ''}${l.cap_rate ? `, ${l.cap_rate}% cap rate` : ''}. ${l.summary}`)}</description></item>`;
        res.writeHead(200, { ...SECURITY, 'Content-Type': 'application/rss+xml; charset=utf-8', 'Cache-Control': 'public, max-age=600' });
        return res.end(`<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>${h(CFG.siteName)}: new off-market deals</title><link>${CFG.baseUrl}/deals</link><description>${h(CFG.tagline)}</description>\n${rows.map(item).join('\n')}\n</channel></rss>\n`);
      }
      if (url.pathname === '/manifest.webmanifest') {
        res.writeHead(200, { ...SECURITY, 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
        return res.end(JSON.stringify({ name: CFG.siteName, short_name: CFG.siteName, description: CFG.tagline, start_url: '/deals', display: 'standalone', background_color: '#ffffff', theme_color: '#ffffff',
          icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png' }, { src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml' }] }));
      }
      if (url.pathname === '/sitemap.xml') {
        const live = "status='live' AND (public_at IS NULL OR public_at <= datetime('now'))";
        const paths = ['/', '/deals', '/alerts', '/about', '/list', '/markets', '/lenders', '/forum', '/news', '/data', '/pricing', ...q(`SELECT bbl FROM news WHERE kind IN ('sale','filing') AND bbl != '' AND ${NEWS_LIVE} GROUP BY bbl ORDER BY MAX(id) DESC LIMIT 400`).all().filter((r) => building(r.bbl)).map((r) => `/building/${r.bbl}`), ...BOROUGHS.map((b) => `/nyc/${b.slug}`), ...q(`SELECT id FROM news WHERE ${NEWS_LIVE} ORDER BY id DESC LIMIT 500`).all().map((r) => `/news/${r.id}`), ...q(`SELECT DISTINCT state FROM listings WHERE ${live}`).all().map((r) => `/markets/${r.state}`), ...q(`SELECT * FROM listings WHERE ${live} AND deleted_at IS NULL`).all().map((r) => dealPath(r))];
        res.writeHead(200, { ...SECURITY, 'Content-Type': 'application/xml; charset=utf-8' });
        return res.end(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${paths.map((p) => `<url><loc>${CFG.baseUrl}${p}</loc></url>`).join('\n')}\n</urlset>\n`);
      }
      let pathname; try { pathname = decodeURIComponent(url.pathname); } catch { bad('Not found.', 404); }
      const short = pathname.match(/^\/d\/(\d+)$/); // short deal link used in WhatsApp posts
      if (short) { res.writeHead(302, { ...SECURITY, Location: `/deals/${Number(short[1])}` }); return res.end(); }
      if (pathname === '/contact.vcf' && wa.enabled()) { // one tap saves the WhatsApp number under the site's name
        res.writeHead(200, { ...SECURITY, 'Content-Type': 'text/vcard; charset=utf-8', 'Content-Disposition': `attachment; filename="${CFG.siteName.replace(/[^\w]/g, '')}.vcf"`, 'Cache-Control': 'public, max-age=3600' });
        return res.end(`BEGIN:VCARD\r\nVERSION:3.0\r\nFN:${CFG.siteName}\r\nORG:${CFG.siteName}\r\nTEL;TYPE=CELL:+${wa.NUMBER}\r\n${CFG.contactEmail ? `EMAIL:${CFG.contactEmail}\r\n` : ''}URL:${CFG.baseUrl}\r\nEND:VCARD\r\n`);
      }
      return serveStatic(req, res, pathname, url.searchParams.has('v'));
    }
    if (!['GET', 'HEAD'].includes(req.method) && url.pathname !== '/api/billing/webhook' && url.pathname !== '/api/whatsapp/webhook' && req.headers.origin) {
      let host = ''; try { host = new URL(req.headers.origin).host; } catch { /* ignore */ }
      let site = ''; try { site = new URL(CFG.baseUrl).host; } catch { /* ignore */ }
      if (host !== req.headers.host && host !== site) bad('Request blocked.', 403);
    }
    const ctx = { req, res, url, ip: clientIp(req), user: currentUser(req) };
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = url.pathname.match(r.re); if (!m) continue;
      const out = await r.handler(ctx, ...m.slice(1));
      if (out !== undefined && !res.writableEnded) {
        send(req, res, 200, { ...SECURITY, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, Buffer.from(JSON.stringify(out)));
      }
      return;
    }
    bad('Not found.', 404);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) console.error(e);
    if (!res.headersSent) res.writeHead(status, { ...SECURITY, 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: status === 500 ? 'Something went wrong on our side. Try again.' : e.message, ...(e.extra || {}) }));
  }
});

function backfill() {
  for (const u of q("SELECT id FROM users WHERE ref_code IS NULL OR ref_code=''").all()) q('UPDATE users SET ref_code=? WHERE id=?').run(crypto.randomBytes(4).toString('hex'), u.id);
}
function ensureAdmin() {
  if (q("SELECT 1 FROM users WHERE role='admin'").get()) return;
  const email = env('ADMIN_EMAIL'); let pw = env('ADMIN_PASSWORD'), generated = false;
  if (!email) { console.warn('No admin account exists. Set ADMIN_EMAIL and ADMIN_PASSWORD and restart.'); return; }
  if (pw.length < 10) { pw = crypto.randomBytes(12).toString('base64url'); generated = true; }
  const existing = q('SELECT id, email_verified FROM users WHERE email=?').get(email);
  if (existing && !existing.email_verified) { console.warn(`An unconfirmed account already uses ${email}; it was not made an admin. Confirm that email or choose another ADMIN_EMAIL.`); return; }
  if (existing) q("UPDATE users SET role='admin', pass_hash=? WHERE id=?").run(hashPassword(pw), existing.id);
  else q("INSERT INTO users (email, pass_hash, name, role, plan, email_verified, ref_code) VALUES (?,?,?,'admin','pro',1,?)").run(email, hashPassword(pw), 'Admin', crypto.randomBytes(4).toString('hex'));
  if (generated) fs.writeFileSync(path.join(CFG.dataDir, 'admin-password.txt'), `${pw}\n`, { mode: 0o600 });
  console.log(`Admin account ready: ${email}${generated ? ` (a password was generated and saved in ${path.join(CFG.dataDir, 'admin-password.txt')}; sign in, change it, then delete that file)` : ''}`);
}

if (require.main === module) {
  backfill(); ensureAdmin();
  const hourly = () => {
    q("DELETE FROM sessions WHERE expires_at < datetime('now')").run(); q("DELETE FROM tokens WHERE expires_at < datetime('now')").run();
    q("DELETE FROM nyc_cache WHERE fetched_at < datetime('now','-30 days')").run(); q("DELETE FROM nyc_views WHERE day < date('now','-2 days')").run();
    try { expireListings(); } catch (e) { console.error(e); }
    try { broadcastDeals(); } catch (e) { console.error(e); }
    try { nudgeUnverified(); } catch (e) { console.error('[confirm reminder]', e); }
    sendDigests().catch((e) => console.error(e));
    try { sendWeeklyNews(); } catch (e) { console.error('[weekly]', e); }
    try { sendRecordsNews(); } catch (e) { console.error('[records email]', e); }
    checkFeeds().catch((e) => console.error(e));
    (async () => { if (rankingsDue()) await refreshRankings(); if (tapesDue()) await refreshTapes(); })().catch((e) => console.error(e));
    if (CFG.autoNews && !q("SELECT 1 FROM news WHERE kind='loan'").get()) refreshLoansNews().catch((e) => console.error(e)); // the first financing stories do not wait for the daily news run
    if (salesNewsDue()) refreshSalesNews().then(() => refreshFilingsNews()).then(() => refreshLoansNews()).then(() => refreshBoroughReports()).catch((e) => console.error(e));
    checkWatches().catch((e) => console.error('[watch]', e.message));
  };
  hourly(); setInterval(hourly, 3600000).unref();
    // New stories get their photo position, facts and names without anyone opening them: a few every ten minutes.
    setInterval(async () => { try { for (const n of q(`SELECT * FROM news WHERE kind IN ('sale','loan','filing') AND bbl != '' AND (extra IS NULL OR extra = '' OR extra NOT LIKE '{"v":17,%') AND ${NEWS_LIVE} ORDER BY id DESC LIMIT 4`).all()) await newsExtra(n); } catch (e) { console.error('[news extra]', e.message); } }, 600000).unref();
    // Every ten minutes, ask the city how far its feeds reach. The moment one moves, rebuild the lists and write the news from it.
    let feedBusy = false;
    const watchFeeds = async () => {
      if (feedBusy || !CFG.nycData) return; feedBusy = true;
      try {
        const now = await nyc.feedState(), row = q("SELECT json FROM nyc_cache WHERE key='feedstate'").get(), was = row ? JSON.parse(row.json) : {};
        q("INSERT INTO nyc_cache (key, json, fetched_at) VALUES ('feedstate', ?, datetime('now','+400 days')) ON CONFLICT(key) DO UPDATE SET json=excluded.json, fetched_at=excluded.fetched_at").run(JSON.stringify({ ...now, checked_at: new Date().toISOString() }));
        if (!row) return; // first look: nothing to compare with
        if (now.register_through && now.register_through !== was.register_through) { console.log('[feeds] register moved to', now.register_through); q("INSERT INTO nyc_cache (key, json, fetched_at) VALUES ('recordsdue', ?, datetime('now','+400 days')) ON CONFLICT(key) DO UPDATE SET json=excluded.json, fetched_at=excluded.fetched_at").run(JSON.stringify({ through: now.register_through, at: new Date(Date.now() + 26 * 3600000).toISOString() })); { const st = cacheGet('store'); if (st && st.done) { st.recent = { since: new Date(Date.now() - 75 * 86400000).toISOString().slice(0, 10), offset: 0 }; cacheSet('store', st); } } await refreshTapes(); await refreshSalesNews(); await refreshLoansNews(); refreshRankings().catch((e) => console.error(e)); }
        if (now.filings_newest && now.filings_newest !== was.filings_newest) { console.log('[feeds] new filings', now.filings_newest); await refreshFilingsNews(); }
      } catch (e) { console.error('[feeds]', e.message); } finally { feedBusy = false; }
    };
    watchFeeds(); setInterval(watchFeeds, 600000).unref();
    try { const keep = new Set(); for (const n of q("SELECT id, title, kind FROM news WHERE kind IN ('payoff','assignment') ORDER BY id").all()) { const k = evKey(n.kind, n.title) || `id:${n.id}`, own = n.kind === 'assignment' && (() => { const m = n.title.match(/^(\S+) .* from (\S+)/); return m && m[1].length >= 3 && m[1].toLowerCase() === m[2].toLowerCase(); })(); if (keep.has(k) || own) q('DELETE FROM news WHERE id=?').run(n.id); else keep.add(k); } } catch (e) { console.error('[event tidy]', e.message); }
    setTimeout(storeStep, 90000).unref(); setInterval(storeStep, 40000).unref(); setTimeout(() => eventNews().catch(() => {}), 240000).unref(); setInterval(() => eventNews().catch(() => {}), 3 * 3600000).unref(); // the register store fills in the background
    setTimeout(() => refreshDue().catch(() => {}), 240000).unref();
    setTimeout(() => refreshRents().catch(() => {}), 60000).unref(); setInterval(() => refreshRents().catch(() => {}), 6 * 3600000).unref(); // looks weekly; the timer only checks whether a week has passed
    setTimeout(() => refreshLoansNews().catch((e) => console.error(e)), 20000).unref();
    try { for (const n of q("SELECT * FROM news WHERE kind IN ('sale','loan') AND extra LIKE '{%'").all()) { const h2 = namedHeadline(n, JSON.parse(n.extra)); if (h2) q('UPDATE news SET title=? WHERE id=?').run(h2, n.id); } } catch (e) { console.error('[headlines]', e.message); }
    try { for (const r of q("SELECT id, body FROM news WHERE kind IN ('sale','loan','filing')").all()) { const b = plainBody(r.body); if (b !== r.body) q('UPDATE news SET body=? WHERE id=?').run(b, r.id); } } catch (e) { console.error('[news wording]', e.message); }
    setTimeout(async () => { try { for (const n of q(`SELECT * FROM news WHERE kind IN ('sale','loan','filing') AND bbl != '' AND (extra IS NULL OR extra = '' OR extra NOT LIKE '{"v":17,%') AND ${NEWS_LIVE} ORDER BY id DESC LIMIT 120`).all()) await newsExtra(n); } catch (e) { console.error('[news extra]', e.message); } }, 45000).unref();
    try { const byDoc = new Map((((tape('MTGE') || {}).rows) || []).map((r) => [r.doc_id, r.bbl])); for (const n of q("SELECT id, ref FROM news WHERE kind='loan' AND (bbl IS NULL OR bbl='')").all()) { const b = byDoc.get(String(n.ref).replace(/^loan:/, '')); if (b && nyc.validBbl(b)) q('UPDATE news SET bbl=? WHERE id=?').run(b, n.id); } } catch (e) { console.error('[loan lots]', e.message); }
  process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
  process.on('uncaughtException', (e) => console.error('[uncaughtException]', e));
  process.on('SIGTERM', () => { server.close(() => { try { db.close(); } catch { /* already closed */ } process.exit(0); }); setTimeout(() => process.exit(0), 10000).unref(); });
  server.listen(CFG.port, () => console.log(`${CFG.siteName} running at http://localhost:${CFG.port}`));
}
module.exports = { nudgeUnverified, eventNews, waSpend, waCapOk, recordsNews, sendRecordsNews, namedHeadline, refreshLoansNews, loanArticle, refreshTapes, sendWeeklyNews, weeklyNews, building, dealPath, applyPending, refreshFilingsNews, filingArticle, identifies, checkWatches, refreshBoroughReports, refreshSalesNews, saleArticle, broadcastDeals, waInbound, refreshRankings, checkFeeds, db, CFG, server, hashPassword, verifyStripe, publish, ASSET_TYPES, STATES, totp, totpCheck, expireListings, sendDigests, makeToken, backfill, ensureAdmin };
