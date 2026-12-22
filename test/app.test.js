'use strict';
// End-to-end tests. Run with `npm test`. Uses a throwaway database and a stand-in for the city data services.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http'), crypto = require('node:crypto');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'om-test-'));
const MOCK_PORT = 39000 + Math.floor(Math.random() * 900);
Object.assign(process.env, { DATA_DIR: DIR, PORT: '0', NODE_ENV: 'test', TRUST_PROXY: '1', REQUIRE_VERIFIED_EMAIL: '0', BASE_URL: 'http://localhost', STRIPE_WEBHOOK_SECRET: 'whsec_test',
  EARLY_ACCESS_HOURS: '24', FREE_BUY_BOXES: '3', NYC_FREE_REPORTS: '1', NYC_SODA_BASE: `http://localhost:${MOCK_PORT}`, NYS_SODA_BASE: `http://localhost:${MOCK_PORT}`, NYC_RETRY_MS: '5', NYC_GEO_BASE: `http://localhost:${MOCK_PORT}/geo`, RESEND_API_KEY: '', STRIPE_SECRET_KEY: '' });
const app = require('../server');
const q = (s) => app.db.prepare(s);
let BASE, mock, ipn = 0;

function client() {
  let cookie = '';
  const call = async (method, url, body, headers = {}) => {
    const r = await fetch(BASE + url, { method, redirect: 'manual', headers: { ...(body !== undefined && !(body instanceof Buffer) ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), 'X-Forwarded-For': `10.9.${Math.floor(++ipn / 250)}.${ipn % 250}`, ...headers },
      body: body === undefined ? undefined : body instanceof Buffer ? body : JSON.stringify(body) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const text = await r.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data };
  };
  return { get: (u) => call('GET', u), post: (u, b = {}, h) => call('POST', u, b, h), patch: (u, b) => call('PATCH', u, b), del: (u) => call('DELETE', u), put: (u, buf, type) => call('PUT', u, buf, { 'Content-Type': type }) };
}
async function member(email, name, role = 'buyer', extra = {}) {
  const c = client(), r = await c.post('/api/auth/signup', { email, name, password: 'a-long-password-1', role, accept_terms: true, ...extra });
  assert.equal(r.status, 200, JSON.stringify(r.data)); c.id = r.data.user.id; return c;
}
const DEAL = { deal_type: 'direct', asset_type: 'Multifamily', title: '40-unit building by the park', city: 'Brooklyn', state: 'NY', address: '1 Test Place, Brooklyn NY', price: 10000000, units: 40, noi: 550000, cap_rate: 5.5,
  summary: 'A test deal with a public summary long enough to pass.', details: 'Private notes.', contact_name: 'Sam', contact_phone: '555-0100', contact_email: 'sam@example.com', lister_capacity: 'owner', owner_of_record: 'Test Place LLC' };
let admin, seller, buyer, other, dealId, docId;

before(async () => {
  mock = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'), j = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/geo/search') return j({ features: [{ properties: { label: '1 TEST PLACE, Brooklyn, NY, USA', borough: 'Brooklyn', postalcode: '11201', addendum: { pad: { bbl: '3000010001', bin: '3000001' } } } }] });
    const ds = u.pathname.split('/').pop().replace('.json', '');
    if (ds === '64uk-42ks') return j([{ bbl: '3000010001', zipcode: '11201', bldgclass: 'C4', address: '1 TEST PLACE', ownername: 'TEST PLACE LLC', lotarea: '4000', bldgarea: '10000', builtfar: '2.5', residfar: '6', commfar: '2', facilfar: '6.5', zonedist1: 'R8', unused: '14000', borough: 'BK' }]);
    if (ds === '8h5j-fqxa') return j([{ document_id: 'D1' }, { document_id: 'M1' }]);
    if (ds === 'bnx9-e6tj') return j([{ document_id: 'D1', doc_type: 'DEED', document_date: '2015-06-01T00:00:00.000', recorded_datetime: '2015-06-09T00:00:00.000', document_amt: '7000000' }, { document_id: 'M1', doc_type: 'MTGE', recorded_datetime: '2015-06-09T00:00:00.000', document_amt: '4500000' }]);
    if (ds === '636b-3b5g') return j([{ document_id: 'D1', party_type: '1', name: 'SELLER CO' }, { document_id: 'D1', party_type: '2', name: 'TEST PLACE LLC' }]);
    if (ds === 'n9v6-gdp6') return j([{ dos_id: '77', current_entity_name: 'TEST PLACE LLC', initial_dos_filing_date: '2014-02-03T00:00:00.000', county: 'Kings', jurisdiction: 'New York', entity_type: 'DOMESTIC LIMITED LIABILITY COMPANY', dos_process_name: 'TEST PLACE LLC', dos_process_address_1: '10 MAIN ST', dos_process_city: 'BROOKLYN', dos_process_state: 'NY', dos_process_zip: '11201' }]);
    if (ds === '59kj-x8nc') return j([{ casetype: 'Tenant Action', caseopendate: '2026-05-01T00:00:00.000', casestatus: 'OPEN', casejudgement: 'NO', respondent: 'TEST PLACE LLC' }]);
    if (ds === 'wvxf-dwi5') return j([{ class: 'C', inspectiondate: '2026-03-02T00:00:00.000', violationstatus: 'Open', currentstatus: 'NOV SENT', apartment: '2A', novdescription: 'REPAIR   THE  BROKEN  WINDOW' }, { class: 'A', inspectiondate: '2020-01-05T00:00:00.000', violationstatus: 'Close', currentstatus: 'VIOLATION CLOSED', novdescription: 'PAINT' }]);
    if (ds === 'tesw-yqqr') return j([{ registrationid: '4411', lastregistrationdate: '2026-08-01T00:00:00.000', registrationenddate: '2027-09-01T00:00:00.000' }]);
    if (ds === 'feu5-w2e2') return j([{ type: 'CorporateOwner', corporationname: 'TEST PLACE LLC', businesshousenumber: '10', businessstreetname: 'MAIN ST', businesscity: 'BROOKLYN', businessstate: 'NY', businesszip: '11201' }, { type: 'Agent', firstname: 'ALEX', lastname: 'AGENT' }]);
    if (ds === 'usep-8jbt') return j([{ address: '9 NEAR ST', block: '9', lot: '9', sale_price: '5000000', gross_square_feet: '10000', total_units: '10', sale_date: '2026-10-01T00:00:00.000', building_class_at_time_of: 'C4' }, { address: '1 UNIT SALE', block: '8', lot: '8', sale_price: '900000', gross_square_feet: null, building_class_at_time_of: 'C6', sale_date: '2026-10-02T00:00:00.000' }, { address: '1 TEST PLACE', block: '1', lot: '1', sale_price: '7000000', gross_square_feet: '10000', building_class_at_time_of: 'C4', sale_date: '2026-09-02T00:00:00.000' }]);
    return j([]);
  }).listen(MOCK_PORT);
  app.backfill();
  q("INSERT INTO users (email, pass_hash, name, role, plan, email_verified, ref_code) VALUES ('admin@example.com', ?, 'Admin', 'admin', 'pro', 1, 'adminref')").run(app.hashPassword('admin-password-123'));
  await new Promise((r) => app.server.listen(0, r)); BASE = `http://localhost:${app.server.address().port}`;
  admin = client(); assert.equal((await admin.post('/api/auth/login', { email: 'admin@example.com', password: 'admin-password-123' })).status, 200);
  seller = await member('seller@example.com', 'Sam Seller', 'seller'); buyer = await member('buyer@example.com', 'Bea Buyer'); other = await member('other@example.com', 'Otto Other');
});
after(() => { app.server.close(); mock.close(); app.db.close(); fs.rmSync(DIR, { recursive: true, force: true }); });

test('sign-up rules and sign-in', async () => {
  const c = client();
  assert.equal((await c.post('/api/auth/signup', { email: 'x@example.com', name: 'X Y', password: 'short', accept_terms: true })).status, 400);
  assert.equal((await c.post('/api/auth/signup', { email: 'b@example.com', name: 'Bo Broker', password: 'a-long-password-1', role: 'broker', accept_terms: true })).status, 400, 'broker needs a license');
  assert.equal((await c.post('/api/auth/signup', { email: 'buyer@example.com', name: 'Dup', password: 'a-long-password-1', accept_terms: true })).status, 409);
  assert.equal((await c.post('/api/auth/login', { email: 'buyer@example.com', password: 'wrong' })).status, 401);
  assert.equal((await c.get('/api/me')).data.user, null);
  assert.equal((await client().get('/api/dashboard')).status, 401);
});

test('a deal goes from draft to live only through review', async () => {
  assert.equal((await seller.post('/api/listings', { ...DEAL, owner_of_record: '' })).status, 400);
  const r = await seller.post('/api/listings', DEAL); assert.equal(r.status, 200); dealId = r.data.listing.id;
  assert.equal(r.data.listing.status, 'draft');
  assert.equal((await buyer.get(`/api/listings/${dealId}`)).status, 404, 'drafts are private');
  assert.equal((await buyer.patch(`/api/listings/${dealId}`, DEAL)).status, 403);
  assert.equal((await seller.put(`/api/listings/${dealId}/files?kind=doc&name=evil.html`, Buffer.from('<script>'), 'text/html')).status, 400);
  const f = await seller.put(`/api/listings/${dealId}/files?kind=doc&name=Rent%20Roll.pdf`, Buffer.from('%PDF-1.4 test'), 'application/pdf'); assert.equal(f.status, 200); docId = f.data.file.id;
  assert.equal((await seller.post(`/api/listings/${dealId}/status`, { status: 'pending' })).status, 400, 'listing terms required');
  assert.equal((await seller.post(`/api/listings/${dealId}/status`, { status: 'live' })).status, 400, 'sellers cannot publish');
  assert.equal((await seller.post(`/api/listings/${dealId}/status`, { status: 'pending', accept_listing_terms: true })).status, 200);
  assert.equal((await buyer.post(`/api/admin/listings/${dealId}/review`, { action: 'approve' })).status, 403);
});

test('matching, early access and alerts', async () => {
  assert.equal((await buyer.post('/api/criteria', { name: 'NY apartments', asset_types: ['Multifamily'], states: ['NY'], price_max: 15000000 })).status, 200);
  assert.equal((await seller.get(`/api/listings/${dealId}`)).data.listing.match_count, 1);
  assert.equal((await admin.post(`/api/admin/listings/${dealId}/review`, { action: 'approve', seller_verified: true })).status, 200);
  assert.equal((await buyer.get(`/api/listings/${dealId}`)).data.listing.early, true, 'matched buyer sees it early');
  assert.equal((await other.get(`/api/listings/${dealId}`)).status, 403, 'unmatched free member waits');
  assert.equal((await client().get(`/api/listings/${dealId}`)).status, 403);
  assert.equal((await other.get('/api/listings')).data.total, 0);
  assert.equal((await buyer.get('/api/listings')).data.total, 1);
  assert.ok((await buyer.get('/api/notifications')).data.notifications.some((n) => n.kind === 'alert'));
  q("UPDATE listings SET public_at=datetime('now','-1 hour') WHERE id=?").run(dealId);
  assert.equal((await client().get('/api/listings?state=NY&asset_type=Multifamily&price_max=11000000')).data.total, 1);
  assert.equal((await client().get('/api/listings?state=TX')).data.total, 0);
  assert.equal((await buyer.post('/api/criteria', { name: 'everything' })).status, 400, 'a buy box needs at least one filter');
  for (let i = 0; i < 2; i++) assert.equal((await buyer.post('/api/criteria', { name: `box ${i}`, states: ['TX'] })).status, 200);
  assert.equal((await buyer.post('/api/criteria', { name: 'one too many', states: ['TX'] })).status, 400, 'free plan cap');
});

test('the deal room stays locked until the agreement is signed', async () => {
  const locked = (await buyer.get(`/api/listings/${dealId}`)).data.listing;
  for (const k of ['address', 'details', 'docs', 'contact']) assert.equal(locked[k], undefined, `${k} must be hidden`);
  assert.equal(locked.doc_count, 1);
  assert.equal((await buyer.get(`/files/${docId}`)).status, 403);
  assert.equal((await client().get(`/files/${docId}`)).status, 403);
  assert.equal((await buyer.post(`/api/listings/${dealId}/messages`, { body: 'hi' })).status, 403);
  assert.equal((await buyer.post(`/api/listings/${dealId}/offers`, { price: 9000000 })).status, 403);
  assert.equal((await buyer.post(`/api/listings/${dealId}/nda`, { signed_name: 'Someone Else', agree: true })).status, 400);
  const open = (await buyer.post(`/api/listings/${dealId}/nda`, { signed_name: 'bea buyer', agree: true })).data.listing;
  assert.equal(open.address, DEAL.address); assert.equal(open.docs.length, 1);
  assert.equal(open.contact, undefined, 'direct contact is a Pro feature');
  assert.equal((await buyer.get(`/files/${docId}`)).status, 200);
  assert.equal((await other.get(`/files/${docId}`)).status, 403);
  await admin.patch(`/api/admin/users/${buyer.id}`, { plan: 'pro' });
  assert.equal((await buyer.get(`/api/listings/${dealId}`)).data.listing.contact.phone, DEAL.contact_phone);
  await admin.patch(`/api/admin/users/${buyer.id}`, { plan: 'free' });
});

test('messages and offers stay between the buyer and the seller', async () => {
  assert.equal((await buyer.post(`/api/listings/${dealId}/messages`, { body: 'Is timing flexible?' })).status, 200);
  assert.equal((await seller.get(`/api/listings/${dealId}/messages?buyer=${buyer.id}`)).data.messages.length, 1);
  assert.equal((await seller.get(`/api/listings/${dealId}/messages?buyer=${other.id}`)).status, 404);
  assert.equal((await other.get(`/api/listings/${dealId}/messages`)).status, 403);
  assert.equal((await buyer.post(`/api/listings/${dealId}/offers`, { price: 9500000, deposit: 500000, dd_days: 30 })).status, 200);
  const offer = (await seller.get('/api/offers')).data.offers[0];
  assert.equal(offer.buyer_email, 'buyer@example.com');
  assert.equal((await other.get('/api/offers')).data.offers.length, 0);
  assert.equal((await other.patch(`/api/offers/${offer.id}`, { status: 'accepted' })).status, 404);
  assert.equal((await buyer.post(`/api/listings/${dealId}/offers`, { price: 9500000, deposit: 99000000 })).status, 400, 'deposit above price');
  assert.equal((await buyer.post(`/api/listings/${dealId}/offers`, { price: 5 })).status, 409, 'far from asking needs confirming');
  assert.equal((await buyer.post(`/api/listings/${dealId}/offers`, { price: '9.6M', deposit: '$500k' })).data.replaced, true, 'a new offer replaces the open one and shorthand is read');
  const mine = (await buyer.get('/api/offers')).data.offers; assert.equal(mine.filter((o) => o.status === 'submitted').length, 1); assert.equal(mine[0].price, 9600000);
  assert.equal((await seller.patch(`/api/offers/${mine[0].id}`, { status: 'countered' })).status, 400, 'a counter needs a price');
  assert.equal((await seller.patch(`/api/offers/${mine[0].id}`, { status: 'countered', counter_price: '9.8M', counter_note: 'Best and final.' })).status, 200);
  assert.equal((await buyer.patch(`/api/offers/${mine[0].id}`, { status: 'accepted' })).status, 200, 'the buyer can accept a counter');
  assert.equal((await buyer.get(`/api/listings/${dealId}`)).data.listing.contact.phone, DEAL.contact_phone, 'contact details open once an offer is accepted');
  assert.equal((await buyer.get(`/api/listings/${dealId}`)).data.listing.my_offer.price, 9800000);
  assert.equal((await buyer.patch(`/api/offers/${offer.id}`, { status: 'accepted' })).status, 400, 'a buyer cannot accept their own offer');
  assert.equal((await seller.get(`/api/listings/${dealId}/ndas`)).data.ndas.length, 1);
  assert.equal((await buyer.get(`/api/listings/${dealId}/ndas`)).status, 403);
});

test('password reset, email confirmation and two-step sign-in', async () => {
  const u = await member('reset@example.com', 'Rita Reset');
  assert.equal((await client().post('/api/auth/forgot', { email: 'nobody@example.com' })).status, 200, 'does not reveal whether an account exists');
  const token = app.makeToken(u.id, 'reset', 1);
  assert.equal((await client().post('/api/auth/reset', { token, password: 'short' })).status, 400);
  assert.equal((await client().post('/api/auth/reset', { token, password: 'a-new-long-password' })).status, 200);
  assert.equal((await client().post('/api/auth/reset', { token, password: 'another-long-password' })).status, 400, 'single use');
  assert.equal((await u.get('/api/me')).data.user, null, 'old sessions end');
  const c = client(); assert.equal((await c.post('/api/auth/login', { email: 'reset@example.com', password: 'a-new-long-password' })).status, 200);
  assert.equal((await c.post('/api/me/totp/setup', {})).status, 400, 'setup needs the password');
  const secret = (await c.post('/api/me/totp/setup', { password: 'a-new-long-password' })).data.secret;
  assert.equal((await c.post('/api/me/totp/enable', { code: '000000' })).status, 400);
  const step = Math.floor(Date.now() / 30000), code = app.totp(secret, step), next = app.totp(secret, step + 1);
  assert.equal((await c.post('/api/me/totp/enable', { code })).status, 200);
  assert.equal((await client().post('/api/auth/login', { email: 'reset@example.com', password: 'a-new-long-password', code })).status, 401, 'a code cannot be used twice');
  const need = await client().post('/api/auth/login', { email: 'reset@example.com', password: 'a-new-long-password' });
  assert.equal(need.status, 401); assert.equal(need.data.need_code, true);
  assert.equal((await client().post('/api/auth/login', { email: 'reset@example.com', password: 'a-new-long-password', code: next })).status, 200);
  const s1 = client(), s2 = client();
  for (const s of [s1, s2]) assert.equal((await s.post('/api/auth/login', { email: 'other@example.com', password: 'a-long-password-1' })).status, 200);
  assert.equal((await s1.patch('/api/me', { name: 'Changed Name', current_password: 'wrong', new_password: 'another-long-password' })).status, 400);
  assert.equal((await s1.get('/api/me')).data.user.name, 'Otto Other', 'nothing is saved when the password check fails');
  assert.equal((await s1.patch('/api/me', { name: 'Otto Other', current_password: 'a-long-password-1', new_password: 'another-long-password' })).status, 200);
  assert.equal((await s2.get('/api/me')).data.user, null, 'other sessions end when the password changes');
  assert.equal((await other.get('/api/me')).data.user, null); assert.equal((await other.post('/api/auth/login', { email: 'other@example.com', password: 'another-long-password' })).status, 200);
  assert.equal(app.totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 1), '287082', 'RFC 6238 test vector');
  q('UPDATE users SET email_verified=0 WHERE id=?').run(other.id); app.CFG.requireVerified = true;
  assert.equal((await other.post(`/api/listings/${dealId}/nda`, { signed_name: 'Otto Other', agree: true })).status, 403);
  assert.equal((await client().post('/api/auth/verify', { token: app.makeToken(other.id, 'verify', 1) })).status, 200);
  { const rr = await other.post(`/api/listings/${dealId}/nda`, { signed_name: 'Otto Other', agree: true }); assert.equal(rr.status, 200, JSON.stringify(rr.data)); }
  app.CFG.requireVerified = false;
});

test('stale deals are warned, then removed, and can be confirmed', async () => {
  q("UPDATE listings SET confirmed_at=datetime('now','-40 days') WHERE id=?").run(dealId); app.expireListings();
  assert.equal(q('SELECT expiry_warned w FROM listings WHERE id=?').get(dealId).w, 1);
  assert.equal((await seller.post(`/api/listings/${dealId}/confirm`)).status, 200);
  assert.equal(q('SELECT expiry_warned w FROM listings WHERE id=?').get(dealId).w, 0);
  const r = await seller.post('/api/listings', { ...DEAL, title: 'A second deal that will expire' }); const id2 = r.data.listing.id;
  q("UPDATE listings SET status='live', published_at=datetime('now','-50 days'), confirmed_at=datetime('now','-50 days') WHERE id=?").run(id2); app.expireListings();
  assert.equal(q('SELECT status s FROM listings WHERE id=?').get(id2).s, 'live', 'warned first, never removed without a week of notice');
  q("UPDATE listings SET warned_at=datetime('now','-8 days') WHERE id=?").run(id2); app.expireListings();
  assert.equal(q('SELECT status s FROM listings WHERE id=?').get(id2).s, 'withdrawn');
  assert.equal(typeof (await app.sendDigests()), 'number');
});

test('admin controls are admin only', async () => {
  for (const [m, u, b] of [['get', '/api/admin/overview'], ['post', `/api/admin/listings/${dealId}/review`, { action: 'unpublish' }], ['patch', `/api/admin/users/${seller.id}`, { role: 'admin' }], ['post', '/api/admin/news', { title: 'x', body: 'y' }]]) assert.equal((await buyer[m](u, b)).status, 403, u);
  assert.equal((await admin.get('/api/admin/overview')).status, 200);
  assert.equal((await admin.patch(`/api/admin/users/${(await admin.get('/api/me')).data.user.id}`, { role: 'buyer' })).status, 400, 'cannot demote yourself');
  assert.equal((await buyer.post(`/api/listings/${dealId}/watch`, {}, { Origin: 'https://evil.example' })).status, 403, 'cross-site requests are blocked');
});

test('billing webhook only trusts signed events', async () => {
  const body = JSON.stringify({ type: 'checkout.session.completed', data: { object: { client_reference_id: String(other.id), customer: 'cus_1' } } }), t = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', 'whsec_test').update(`${t}.${body}`).digest('hex');
  const send = (s) => fetch(`${BASE}/api/billing/webhook`, { method: 'POST', headers: { 'Stripe-Signature': s }, body });
  assert.equal((await send(`t=${t},v1=bad`)).status, 400);
  assert.equal((await send(`t=${t - 4000},v1=${sig}`)).status, 400, 'old timestamps are rejected');
  assert.equal((await send(`t=${t},v1=${sig}`)).status, 200);
  assert.equal((await other.get('/api/me')).data.user.plan, 'pro');
  assert.equal((await buyer.post('/api/billing/checkout')).status, 503);
});

test('New York City property records, limits and air rights', async () => {
  assert.equal((await client().get('/api/nyc/search?q=1+test+place')).status, 401);
  assert.equal((await buyer.get('/api/nyc/search?q=1+test+place')).data.results[0].bbl, '3000010001');
  const r = (await buyer.get('/api/nyc/property/3000010001?bin=3000001')).data;
  assert.equal(r.report.lot.owner, 'TEST PLACE LLC'); assert.equal(r.report.lot.unused_sf, 16000); assert.equal(r.report.last_sale.amount, 7000000);
  assert.equal(r.live_deal, dealId, 'links back to the deal for a buyer who has signed for it');
  assert.equal((await admin.get('/api/nyc/property/3000010001?bin=3000001')).data.live_deal, dealId);
  const stranger = await member('stranger@example.com', 'Sid Stranger');
  assert.equal((await stranger.get('/api/nyc/property/3000010001?bin=3000001')).data.live_deal, null, 'does not reveal that a building is listed');
  assert.equal((await buyer.get('/api/nyc/property/3000010002')).status, 402, 'free daily limit');
  assert.equal((await buyer.get('/api/nyc/property/9000010002')).status, 400, 'not a real borough');
  assert.equal((await buyer.get('/api/nyc/air-rights')).status, 402);
  assert.equal((await admin.get('/api/nyc/air-rights?borough=3')).data.results[0].unused_sf, 14000);
});

test('lenders, loan requests, 1031 tracker, forum and news', async () => {
  assert.equal((await seller.post('/api/lenders', { name: 'Harbor Capital', email: 'loans@example.com', loan_types: ['Bridge'], states: ['NY'], min_loan: 1000000, max_loan: 20000000 })).status, 200);
  assert.equal((await client().get('/api/lenders')).data.lenders.length, 0, 'hidden until approved');
  const lid = (await admin.get('/api/admin/overview')).data.lenders[0].id; await admin.post(`/api/admin/lenders/${lid}`, { status: 'live' });
  assert.equal((await client().get('/api/lenders?state=NY&amount=5000000')).data.lenders[0].email, undefined, 'contacts need sign-in');
  assert.equal((await client().get('/api/lenders?amount=50000000')).data.lenders.length, 0);
  assert.equal((await buyer.post('/api/loan-requests', { loan_type: 'Bridge', asset_type: 'Multifamily', state: 'NY', amount: 6000000 })).status, 200);
  const open = (await seller.get('/api/loan-requests')).data.open; assert.equal(open.length, 1); assert.equal(open[0].user_id, undefined);
  assert.equal((await other.post(`/api/loan-requests/${open[0].id}/respond`, {})).status, 403);
  assert.equal((await seller.post(`/api/loan-requests/${open[0].id}/respond`, { note: 'Can quote.' })).status, 200);
  assert.equal((await buyer.get('/api/loan-requests')).data.mine[0].responses[0].name, 'Harbor Capital');
  assert.equal((await buyer.post('/api/exchanges', { sale_date: 'soon' })).status, 400);
  assert.equal((await buyer.post('/api/exchanges', { sale_date: '2026-12-01', sale_price: 5000000 })).status, 200);
  assert.equal((await other.get('/api/exchanges')).data.exchanges.length, 0);
  assert.equal((await client().post('/api/forum', { title: 'Hello there', body: 'A first post here.' })).status, 401);
  const tid = (await buyer.post('/api/forum', { title: 'Cap rates in Brooklyn', body: 'Where are walk-ups trading?' })).data.id;
  assert.equal((await seller.post(`/api/forum/${tid}/posts`, { body: 'Mid fives.' })).status, 200);
  assert.equal((await client().get(`/api/forum/${tid}`)).data.posts.length, 1);
  assert.equal((await seller.del(`/api/forum/${tid}`)).status, 403);
  assert.equal((await buyer.del(`/api/forum/${tid}`)).status, 200);
  assert.equal((await admin.post('/api/admin/news', { title: 'Market note', body: 'Volume rose this quarter.', url: 'javascript:alert(1)' })).status, 400);
  assert.equal((await admin.post('/api/admin/news', { title: 'Market note', body: 'Volume rose this quarter.' })).status, 200);
  assert.equal((await client().get('/api/news')).data.news.length, 1);
});

test('pages for search engines show public facts only', async () => {
  const page = (await client().get(`/deals/${dealId}`)).data;
  assert.ok(page.includes(DEAL.title)); assert.ok(!page.includes(DEAL.address), 'address must never be in the page source'); assert.ok(!page.includes(DEAL.contact_phone));
  assert.ok((await client().get('/markets/NY')).data.includes(DEAL.title));
  assert.ok((await client().get('/sitemap.xml')).data.includes(`/deals/${dealId}`));
  assert.ok(!(await client().get('/../server.js')).data.includes('scryptSync'), 'no path traversal');
});

test('hardening: bad input, edits after approval, own-deal offers, kept records', async () => {
  assert.equal((await fetch(`${BASE}//`)).status, 400, 'a malformed address must not stop the server');
  assert.equal((await client().get('/%')).status, 404);
  assert.equal((await client().post('/api/auth/login', null)).status, 400);
  assert.equal((await fetch(`${BASE}/api/config`, { headers: { Cookie: 'sid=%E0%A4%A' } })).status, 200);
  assert.equal((await client().get('/api/listings?page=1.5&per=2.5')).status, 200);
  assert.equal((await client().get('/robots.txt')).data.includes('Sitemap:'), true);
  assert.equal((await client().get('/no/such/page')).status, 404); assert.equal((await client().get('/deals/999999')).status, 404);
  assert.equal((await buyer.post('/api/exchanges', { sale_date: '2026-02-31' })).status, 400);
  assert.equal((await seller.post(`/api/listings/${dealId}/nda`, { signed_name: 'Sam Seller', agree: true })).status, 400, 'sellers cannot sign their own deal');
  assert.equal((await seller.post(`/api/listings/${dealId}/offers`, { price: 1 })).status, 400);
  assert.equal((await seller.post('/api/listings', { ...DEAL, title: '1 Test Place walk-up' })).status, 400, 'the address cannot be in the public title');
  assert.equal((await seller.post('/api/listings', { ...DEAL, units: '18 units', sqft: '14,200 SF', price: '$9.2M', noi: '460k', cap_rate: 9 })).data.listing.cap_rate, 5, 'shorthand is read and the cap rate follows income and price');
  assert.equal((await client().get('/api/listings?q=new+york')).data.total >= 1, true, 'state names search');
  const tricky = { ...DEAL, title: 'Deal $& with $$ upside', summary: 'Great deal $` http-equiv=refresh content=0;url=http://evil.example z' };
  assert.equal((await seller.patch(`/api/listings/${dealId}`, { ...DEAL, price: 9900000 })).data.listing.status, 'live', 'a price change does not need review');
  const edited = await seller.patch(`/api/listings/${dealId}`, tricky);
  assert.equal(edited.data.listing.status, 'pending', 'changing reviewed text sends a live deal back to review'); assert.equal(edited.data.listing.seller_verified, false);
  await admin.post(`/api/admin/listings/${dealId}/review`, { action: 'approve' });
  const page = (await client().get(`/deals/${dealId}`)).data;
  assert.equal((page.match(/<title>/g) || []).length, 1); assert.ok(page.includes('content="Great deal $` http-equiv=refresh'), 'listing text stays inside the description attribute, so it cannot add a redirect');
  assert.equal((await buyer.get(`/api/listings/${dealId}`)).status, 200, 'a buyer who signed keeps access after a re-review');
  await seller.post(`/api/listings/${dealId}/status`, { status: 'withdrawn' });
  assert.equal((await seller.del(`/api/listings/${dealId}`)).data.kept_records, true);
  assert.equal(q('SELECT COUNT(*) c FROM ndas WHERE listing_id=?').get(dealId).c > 0, true, 'signed agreements survive deletion');
  assert.equal((await seller.get(`/api/listings/${dealId}`)).status, 404);
  const r = await seller.post('/api/listings', { ...DEAL, title: 'A third deal for the disable test' }); const id3 = r.data.listing.id;
  await seller.post(`/api/listings/${id3}/status`, { status: 'pending', accept_listing_terms: true }); await admin.post(`/api/admin/listings/${id3}/review`, { action: 'approve' });
  await admin.patch(`/api/admin/users/${seller.id}`, { disabled: true });
  assert.equal(q('SELECT status s FROM listings WHERE id=?').get(id3).s, 'withdrawn', "disabling a seller takes their deals down");
});

test('new feeds, QR code, deal feed, app manifest, health and analyst', async () => {
  const r = (await admin.get('/api/nyc/property/3000010001?bin=3000001')).data.report;
  assert.equal(r.registration.contacts.length, 2); assert.equal(r.registration.contacts[1].name, 'ALEX AGENT'); assert.equal(r.registration.contacts[1].role, 'Managing agent');
  assert.equal(r.hpd_open.C, 1); assert.equal(r.hpd[0].description, 'REPAIR THE BROKEN WINDOW', 'extra spaces are removed');
  assert.deepEqual(r.comps.map((c) => c.address), ['9 NEAR ST'], 'unit sales and the subject lot are left out'); assert.equal(r.comps[0].ppsf, 500); assert.equal(r.comps[0].ppu, 500000);
  const c = await member('qr@example.com', 'Quinn Code');
  const s = (await c.post('/api/me/totp/setup', { password: 'a-long-password-1' })).data;
  assert.ok(s.qr && s.qr.size >= 29 && s.qr.d.startsWith('M'), 'setup returns a QR code');
  const feed = await fetch(`${BASE}/feed.xml`); assert.equal(feed.status, 200); assert.match(await feed.text(), /<rss version="2.0">/);
  const man = await (await fetch(`${BASE}/manifest.webmanifest`)).json(); assert.equal(man.display, 'standalone');
  assert.equal((await (await fetch(`${BASE}/api/health`)).json()).ok, true);
  const f = (await admin.post('/api/admin/feeds/check', {})).data; assert.equal(f.ok, true, f.lines.join(' | ')); assert.equal(f.lines.length, 14);
  assert.equal((await c.get('/api/admin/feeds')).status, 403);
  assert.equal(r.owner_company.dos_id, '77'); assert.equal(r.litigation[0].status, 'OPEN'); assert.ok(r.signals.some((x) => /open housing court case/.test(x.label)));
  assert.equal((await c.get('/api/nyc/rankings')).data.building, true, 'the first request starts the build');
  let rk; for (let i = 0; i < 50; i++) { rk = (await c.get('/api/nyc/rankings')).data; if (!rk.building) break; await new Promise((r) => setTimeout(r, 100)); }
  assert.equal(rk.buyers[0].name, 'TEST PLACE LLC'); assert.equal(rk.buyers[0].volume, 7000000); assert.equal(rk.full, false);
  assert.ok(Array.isArray(r.signals) && r.liens.length === 0 && r.lot.flood_2007 === false);
  assert.equal((await c.post('/api/saved-properties/3000010001', { address: '1 TEST PLACE', borough: 'Brooklyn', owner: 'TEST PLACE LLC' })).status, 200);
  assert.equal((await c.get('/api/saved-properties')).data.saved[0].owner, 'TEST PLACE LLC');
  await c.del('/api/saved-properties/3000010001'); assert.equal((await c.get('/api/saved-properties')).data.saved.length, 0);
  assert.equal((await admin.post('/api/listings/1/analyst', { question: 'What is the price per unit?' })).status, 503, 'the analyst is off without a key');
});
