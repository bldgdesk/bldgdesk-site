'use strict';
// End-to-end tests. Run with `npm test`. Uses a throwaway database and a stand-in for the city data services.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http'), crypto = require('node:crypto');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'om-test-'));
const MOCK_PORT = 39000 + Math.floor(Math.random() * 900);
Object.assign(process.env, { DATA_DIR: DIR, PORT: '0', NODE_ENV: 'test', TRUST_PROXY: '1', REQUIRE_VERIFIED_EMAIL: '0', BASE_URL: 'http://localhost', STRIPE_WEBHOOK_SECRET: 'whsec_test',
  EARLY_ACCESS_HOURS: '24', FREE_BUY_BOXES: '3', NYC_FREE_REPORTS: '1', GEOCODE_BASE: `http://localhost:${MOCK_PORT}/census`, AERIAL_NY_BASE: `http://localhost:${MOCK_PORT}/aerial`, AERIAL_US_BASE: `http://localhost:${MOCK_PORT}/aerial`, NYC_SODA_BASE: `http://localhost:${MOCK_PORT}`, NYS_SODA_BASE: `http://localhost:${MOCK_PORT}`, NYC_RETRY_MS: '5', NYC_GEO_BASE: `http://localhost:${MOCK_PORT}/geo`, RESEND_API_KEY: '', STRIPE_SECRET_KEY: '',
  WHATSAPP_NUMBER: '+1 (212) 555-0100', WHATSAPP_PHONE_ID: 'PH1', WHATSAPP_TOKEN: 'wa-token', WHATSAPP_APP_SECRET: 'wa-secret', WHATSAPP_VERIFY_TOKEN: 'wa-verify', WHATSAPP_DEAL_TEMPLATE: 'new_deal', WHATSAPP_API_BASE: `http://localhost:${MOCK_PORT}` });
const app = require('../server');
const q = (s) => app.db.prepare(s);
let BASE, mock, ipn = 0;
const WA = [], AI = [], SRC = {};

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
    if (req.method === 'POST') {
      let body = ''; req.on('data', (c) => { body += c; }); req.on('end', () => {
        const b = JSON.parse(body || '{}');
        if (u.pathname === '/v26.0/PH1/messages') { WA.push(b); return j({ messages: [{ id: 'out' }] }); }
        if (u.pathname === '/v1/messages') {
          AI.push(b); const last = b.messages[b.messages.length - 1];
          if (Array.isArray(last.content)) return j({ stop_reason: 'end_turn', content: [{ type: 'text', text: `Tool said: ${last.content[0].content}` }] });
          if (/call/i.test(last.content)) return j({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'request_meeting', input: { deal_id: Number(last.content.match(/deal (\d+)/)[1]), kind: 'call', times: 'Tuesday 2pm' } }] });
          return j({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't2', name: 'list_deals', input: {} }] });
        }
        j({});
      }); return;
    }
    if (u.pathname === '/census/locations/onelineaddress') return j({ result: { addressMatches: [{ coordinates: { x: -73.98765, y: 40.69321 } }] } });
    if (u.pathname === '/aerial/export') { SRC.aerial = (SRC.aerial || []).concat(u.searchParams.get('bbox')); res.writeHead(200, { 'Content-Type': 'image/jpeg' }); return res.end(Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(6000, 1)])); }
    if (u.pathname === '/geo/search') return j({ features: [{ properties: { label: '1 TEST PLACE, Brooklyn, NY, USA', borough: 'Brooklyn', postalcode: '11201', addendum: { pad: { bbl: '3000010001', bin: '3000001' } } } }] });
    const ds = u.pathname.split('/').pop().replace('.json', '');
    if (ds === 'w9ak-ipjd') return j([
      { job_filing_number: 'M01-I1', filing_status: 'Pending', filing_date: '2026-12-22T00:00:00.000', house_no: '142', street_name: 'WEST   30 STREET', borough: 'Manhattan', bbl: '1008050087', job_type: 'New Building', initial_cost: '0', total_construction_floor_area: '103356', building_type: 'Other', proposed_no_of_stories: '30', proposed_dwelling_units: '99', owner_s_business_name: 'E 53 STREET LLC', owner_type: 'Corporation', job_description: 'PROPOSED MIXED USE NEW BUILDING' },
      { job_filing_number: 'Q02-I1', filing_status: 'Pending', filing_date: '2026-12-22T00:00:00.000', house_no: '166-50GAR', street_name: '21 ROAD', borough: 'Queens', job_type: 'New Building', total_construction_floor_area: '380', building_type: '1 Family', proposed_dwelling_units: '0', owner_s_business_name: 'Not Applicable', owner_type: 'Individual', job_description: 'ONE CAR GARAGE' },
      { job_filing_number: 'B03-I1', filing_status: 'Pending', filing_date: '2026-12-21T00:00:00.000', house_no: '9', street_name: 'ELM STREET', borough: 'Brooklyn', job_type: 'Full Demolition', building_type: 'Other', existing_stories: '4', existing_dwelling_units: '8', owner_s_business_name: 'Not Applicable', owner_type: 'Individual', job_description: 'FULL DEMOLITION' }]);
    if (ds === '64uk-42ks') return j([{ bbl: '3000010001', zipcode: '11201', bldgclass: 'C4', address: '1 TEST PLACE', ownername: 'TEST PLACE LLC', latitude: '40.6931', longitude: '-73.9897', lotarea: '4000', bldgarea: '10000', builtfar: '2.5', residfar: '6', commfar: '2', facilfar: '6.5', zonedist1: 'R8', unused: '14000', borough: 'BK' }]);
    const w = u.searchParams.get('$where') || '', ago = (n) => `${new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)}T00:00:00.000`;
    if (ds === 'bnx9-e6tj' && /'SAT','ASST','CDEC'/.test(w)) return j(u.searchParams.get('$offset') !== '0' ? [] : [{ document_id: 'S1', doc_type: 'SAT', recorded_datetime: ago(20) }, { document_id: 'A1', doc_type: 'ASST', recorded_datetime: ago(20) }, { document_id: 'S2', doc_type: 'SAT', recorded_datetime: ago(3) }, { document_id: 'C1', doc_type: 'CDEC', recorded_datetime: ago(3) }]);
    if (ds === 'bnx9-e6tj' && /crfn in/.test(w)) return j([{ document_id: 'M9', crfn: '2020000000001', doc_type: 'MTGE', document_amt: '30000000', recorded_datetime: '2020-01-05T00:00:00.000' }]);
    if (ds === 'pwkr-dpni') return j([{ document_id: 'S1', reference_by_crfn_: '2020000000001' }, { document_id: 'A1', reference_by_crfn_: '2020000000001' }, { document_id: 'S2', reference_by_crfn_: '2020000000001' }]);
    if (ds === '8h5j-fqxa' && /'S1'/.test(w)) return j([{ document_id: 'S1', borough: '3', block: '77', lot: '5', street_number: '9', street_name: 'PAYOFF ROAD' }, { document_id: 'A1', borough: '3', block: '78', lot: '6', street_number: '11', street_name: 'TRANSFER ROAD' }, { document_id: 'S2', borough: '3', block: '79', lot: '7', street_number: '13', street_name: 'TOO NEW ROAD' }, { document_id: 'C1', borough: '3', block: '80', lot: '8', street_number: '15', street_name: 'CONDO ROAD' }]);
    if (ds === '636b-3b5g' && /'S1'/.test(w)) return j([{ document_id: 'S1', party_type: '1', name: 'BORROWER HOLDINGS LLC' }, { document_id: 'S1', party_type: '2', name: 'BIG BANK NA' }, { document_id: 'A1', party_type: '1', name: 'BIG BANK NA' }, { document_id: 'A1', party_type: '1', name: 'MORTGAGE ELECTRONIC REGISTRATION SYSTEMS, INC.' }, { document_id: 'A1', party_type: '2', name: 'DEBT FUND LP' }, { document_id: 'S2', party_type: '1', name: 'NEW BORROWER LLC' }, { document_id: 'S2', party_type: '2', name: 'BIG BANK NA' }, { document_id: 'C1', party_type: '1', name: 'SPONSOR DEVELOPMENT LLC' }]);
    if (ds === '8h5j-fqxa') return j([{ document_id: 'D1', borough: '3', block: '1', lot: '1', street_number: '1', street_name: 'TEST PLACE' }, { document_id: 'M1', borough: '3', block: '1', lot: '1', street_number: '1', street_name: 'TEST PLACE' }]);
    if (ds === 'bnx9-e6tj') return j([{ document_id: 'D1', doc_type: 'DEED', document_date: '2015-06-01T00:00:00.000', recorded_datetime: '2015-06-09T00:00:00.000', document_amt: '7000000' }, { document_id: 'M1', doc_type: 'MTGE', recorded_datetime: '2015-06-09T00:00:00.000', document_amt: '4500000' }]);
    if (ds === '636b-3b5g') return j([{ document_id: 'D1', party_type: '1', name: 'SELLER CO' }, { document_id: 'D1', party_type: '2', name: 'TEST PLACE LLC' }, { document_id: 'M1', party_type: '2', name: 'BIG BANK NA' }]);
    if (ds === 'n9v6-gdp6') return j([{ dos_id: '77', current_entity_name: 'TEST PLACE LLC', initial_dos_filing_date: '2014-02-03T00:00:00.000', county: 'Kings', jurisdiction: 'New York', entity_type: 'DOMESTIC LIMITED LIABILITY COMPANY', dos_process_name: 'TEST PLACE LLC', dos_process_address_1: '10 MAIN ST', dos_process_city: 'BROOKLYN', dos_process_state: 'NY', dos_process_zip: '11201' }]);
    if (ds === '59kj-x8nc') return j([{ casetype: 'Tenant Action', caseopendate: '2026-05-01T00:00:00.000', casestatus: 'OPEN', casejudgement: 'NO', respondent: 'TEST PLACE LLC' }]);
    if (ds === 'wvxf-dwi5') return j([{ class: 'C', inspectiondate: '2026-03-02T00:00:00.000', violationstatus: 'Open', currentstatus: 'NOV SENT', apartment: '2A', novdescription: 'REPAIR   THE  BROKEN  WINDOW' }, { class: 'A', inspectiondate: '2020-01-05T00:00:00.000', violationstatus: 'Close', currentstatus: 'VIOLATION CLOSED', novdescription: 'PAINT' }]);
    if (ds === 'tesw-yqqr') return j([{ registrationid: '4411', lastregistrationdate: '2026-08-01T00:00:00.000', registrationenddate: '2027-09-01T00:00:00.000' }]);
    if (ds === 'feu5-w2e2') return j([{ type: 'CorporateOwner', corporationname: 'TEST PLACE LLC', businesshousenumber: '10', businessstreetname: 'MAIN ST', businesscity: 'BROOKLYN', businessstate: 'NY', businesszip: '11201' }, { type: 'Agent', firstname: 'ALEX', lastname: 'AGENT' }]);
    if (ds === 'usep-8jbt') return j([{ address: '9 NEAR ST', block: '9', lot: '9', sale_price: '5000000', gross_square_feet: '10000', total_units: '10', sale_date: '2026-10-01T00:00:00.000', building_class_at_time_of: 'C4' }, { address: '1 UNIT SALE', block: '8', lot: '8', sale_price: '900000', gross_square_feet: null, building_class_at_time_of: 'C6', sale_date: '2026-10-02T00:00:00.000' }, { address: '1 TEST PLACE', block: '1', lot: '1', sale_price: '7000000', gross_square_feet: '10000', building_class_at_time_of: 'C4', sale_date: '2026-09-02T00:00:00.000' }]);
    if (ds === '9rz4-mjek' && u.searchParams.get('$limit') === '6000') return j([{ borough: '3', block: '1', lot: '1', month: '2026-05-01T00:00:00.000', cycle: '90 Day Notice', water_debt_only: 'NO' }]);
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
  // Original material (a broker's offering memorandum, say) is for the lister and the team only.
  const src = await seller.put(`/api/listings/${dealId}/files?kind=source&name=broker-om.pdf`, Buffer.from('%PDF-1.4 test'), 'application/pdf'); assert.equal(src.status, 200); assert.equal(src.data.file.kind, 'source');
  assert.equal((await seller.get(`/api/listings/${dealId}`)).data.listing.sources.length, 1);
  assert.equal((await seller.get(src.data.file.url)).status, 200);
  assert.equal((await client().get(src.data.file.url)).status >= 400, true, 'visitors cannot open original material');
  assert.equal((await client().get(`/deals/${dealId}/book`)).status < 500, true);
  SRC.url = src.data.file.url;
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
  assert.equal(open.sources, undefined, 'a signed buyer is not told original material exists'); assert.equal((await buyer.get(SRC.url)).status, 404, 'and cannot open it');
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
  const buyerId = mine[0].buyer_id;
  assert.equal((await buyer.patch(`/api/offers/${mine[0].id}`, { status: 'accepted' })).status, 400, 'a buyer cannot accept their own offer');
  assert.equal((await seller.post(`/api/listings/${dealId}/offers`, { buyer: buyerId })).status, 400, 'a counter needs a price');
  assert.equal((await seller.post(`/api/listings/${dealId}/offers`, { buyer: buyerId, price: '9.8M', deposit: '600k', dd_days: 20, closing_days: 30, financing: 'All cash', notes: 'Best and final.' })).status, 200);
  const neg = (await buyer.get(`/api/listings/${dealId}/negotiation`)).data;
  const cards = neg.items.filter((x) => x.t === 'offer'), counter = cards[cards.length - 1];
  assert.equal(cards.filter((x) => x.status === 'submitted').length, 1, 'only the newest offer is open');
  assert.equal(cards[cards.length - 2].status, 'superseded', 'the offer a counter answers is kept, marked superseded');
  assert.equal(counter.mine, false); assert.equal(counter.by, 'seller');
  assert.ok(neg.items.some((x) => x.t === 'message'), 'messages and offers share one timeline');
  assert.equal((await seller.patch(`/api/offers/${counter.id}`, { status: 'accepted' })).status, 400, 'the lister cannot accept their own counter');
  assert.equal((await other.get(`/api/listings/${dealId}/negotiation`)).status, 403, 'a third party cannot read the negotiation');
  assert.equal((await buyer.patch(`/api/offers/${counter.id}`, { status: 'accepted' })).status, 200, 'the buyer can accept a counter');
  assert.equal((await buyer.get(`/api/listings/${dealId}`)).data.listing.contact.phone, DEAL.contact_phone, 'contact details open once an offer is accepted');
  const agreed = (await buyer.get(`/api/listings/${dealId}`)).data.listing.my_offer;
  assert.equal(agreed.price, 9800000); assert.equal(agreed.dd_days, 20, 'the agreed terms are the counter\'s own terms'); assert.equal(agreed.deposit, 600000);
  assert.equal((await buyer.post(`/api/listings/${dealId}/offers`, { price: 9700000 })).status, 400, 'no new offers once terms are agreed');
  assert.equal((await buyer.patch(`/api/offers/${offer.id}`, { status: 'accepted' })).status, 400, 'a closed offer cannot be accepted');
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
  for (const [m, u, b] of [['get', '/api/admin/overview'], ['post', `/api/admin/listings/${dealId}/review`, { action: 'unpublish' }], ['patch', `/api/admin/users/${seller.id}`, { role: 'admin' }], ['get', '/api/admin/news/leads']]) assert.equal((await buyer[m](u, b)).status, 403, u);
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

test('lenders, loan requests, forum and news', async () => {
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
  assert.equal((await client().post('/api/forum', { title: 'Hello there', body: 'A first post here.' })).status, 401);
  const tid = (await buyer.post('/api/forum', { title: 'Cap rates in Brooklyn', body: 'Where are walk-ups trading?' })).data.id;
  assert.equal((await seller.post(`/api/forum/${tid}/posts`, { body: 'Mid fives.' })).status, 200);
  assert.equal((await client().get(`/api/forum/${tid}`)).data.posts.length, 1);
  assert.equal((await seller.del(`/api/forum/${tid}`)).status, 403);
  assert.equal((await buyer.del(`/api/forum/${tid}`)).status, 200);
  assert.equal((await client().post('/api/news/leads', { title: 'Market note', body: 'Volume rose this quarter.' })).status, 401);
  assert.equal((await buyer.post('/api/news/leads', { title: 'Market note', body: 'Volume rose this quarter.', url: 'javascript:alert(1)' })).status, 400);
  assert.equal((await buyer.post('/api/news/leads', { title: 'Market note', body: 'Volume rose this quarter.' })).status, 200);
  assert.equal((await buyer.post('/api/news/leads', { title: 'Second lead', body: 'A building is coming to market.' })).status, 200);
  assert.equal((await client().get('/api/news')).data.news.some((n) => n.kind === 'lead'), false, 'leads stay hidden until published');
  assert.equal((await buyer.get('/api/admin/news/leads')).status, 403);
  const leads = (await admin.get('/api/admin/news/leads')).data.leads; assert.equal(leads.length, 2);
  assert.equal((await client().get(`/api/news/${leads[0].id}`)).status, 404);
  assert.equal((await buyer.post(`/api/admin/news/${leads[0].id}/decide`, { action: 'publish' })).status, 403);
  assert.equal((await admin.post(`/api/admin/news/${leads[0].id}/decide`, { action: 'discard' })).status, 200);
  assert.equal((await admin.post(`/api/admin/news/${leads[1].id}/decide`, { action: 'publish', title: 'Market note, edited' })).status, 200);
  assert.equal((await client().get(`/api/news/${leads[1].id}`)).data.item.title, 'Market note, edited');
  assert.equal((await admin.get('/api/admin/news/leads')).data.leads.length, 0);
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
  assert.equal((await seller.post(`/api/listings/${dealId}/nda`, { signed_name: 'Sam Seller', agree: true })).status, 400, 'sellers cannot sign their own deal');
  assert.equal((await seller.post(`/api/listings/${dealId}/offers`, { price: 1 })).status, 400);
  assert.equal((await seller.post('/api/listings', { ...DEAL, title: '1 Test Place walk-up' })).status, 400, 'the address cannot be in the public title');
  assert.equal((await seller.post('/api/listings', { ...DEAL, units: '18 units', sqft: '14,200 SF', price: '$9.2M', noi: '460k', cap_rate: 9 })).data.listing.cap_rate, 5, 'shorthand is read and the cap rate follows income and price');
  assert.equal((await client().get('/api/listings?q=new+york')).data.total >= 1, true, 'state names search');
  const tricky = { ...DEAL, title: 'Deal $& with $$ upside', summary: 'Great deal $` http-equiv=refresh content=0;url=evil.example z' };
  assert.equal((await seller.patch(`/api/listings/${dealId}`, { ...DEAL, price: 9900000 })).data.listing.status, 'live', 'a price change does not need review');
  const edited = await seller.patch(`/api/listings/${dealId}`, tricky);
  assert.equal(edited.data.listing.status, 'pending', 'changing reviewed text sends a live deal back to review'); assert.equal(edited.data.listing.seller_verified, false);
  await admin.post(`/api/admin/listings/${dealId}/review`, { action: 'approve' });
  const page = (await client().get(`/deals/${dealId}`)).data;
  assert.equal((page.match(/<title>/g) || []).length, 1); assert.ok(/<meta name="description" content="[^"<>]*Great deal \$` http-equiv=refresh/.test(page), 'listing text stays inside the description attribute, so it cannot add a redirect');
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

test('new-deal emails: everything to members with no buy box, only matches to members with one, once, and can be turned off', async () => {
  const s2 = await member('seller2@example.com', 'Sal Seller', 'seller'), m1 = await member('m1@example.com', 'Mia Member'), m2 = await member('m2@example.com', 'Max Member'), m3 = await member('m3@example.com', 'Moe Matched');
  await m3.post('/api/criteria', { name: 'Queens retail', asset_types: ['Retail'], states: ['NY'], alerts: true });
  const m4 = await member('m4@example.com', 'Nia NoFit'); await m4.post('/api/criteria', { name: 'Texas offices', asset_types: ['Office'], states: ['TX'], alerts: true });
  const id = (await s2.post('/api/listings', { ...DEAL, title: 'Corner retail in Queens', asset_type: 'Retail', city: 'Queens' })).data.listing.id;
  await s2.post(`/api/listings/${id}/status`, { status: 'pending', accept_listing_terms: true });
  assert.equal((await admin.post(`/api/admin/listings/${id}/review`, { action: 'approve' })).status, 200);
  assert.equal(q('SELECT broadcast_at b FROM listings WHERE id=?').get(id).b, null, 'nothing goes out during early access');
  assert.equal((await m2.patch('/api/me', { name: 'Max Member', deal_emails: false })).data.user.deal_emails, false);
  q("UPDATE listings SET public_at=datetime('now','-1 minute') WHERE id=?").run(id);
  const out = app.broadcastDeals();
  assert.equal(out.deals, 1); assert.ok(out.emails.includes('m1@example.com'));
  for (const e of ['m2@example.com', 'm3@example.com', 'm4@example.com', 'seller2@example.com']) assert.ok(!out.emails.includes(e), `${e} is skipped`);
  assert.equal(app.broadcastDeals().deals, 0, 'a deal is announced once');
  const u = q("SELECT id, unsub_key k FROM users WHERE email='m1@example.com'").get(); assert.equal(u.k.length, 32);
  assert.equal((await fetch(`${BASE}/api/unsubscribe?u=${u.id}&k=${'0'.repeat(32)}`)).status, 400);
  assert.equal((await fetch(`${BASE}/api/unsubscribe?u=${u.id}&k=${u.k}`, { method: 'POST' })).status, 200);
  assert.equal((await m1.get('/api/me')).data.user.deal_emails, false);
  assert.equal((await fetch(`${BASE}/unsubscribe?u=${u.id}&k=${u.k}`)).status, 200);
  assert.equal((await m1.patch('/api/me', { name: 'Mia Member', deal_emails: true })).data.user.deal_emails, true);
});

test('WhatsApp: connect by code, new deals, assistant with tools, stop and hand-off', async () => {
  const sign = (raw) => `sha256=${crypto.createHmac('sha256', 'wa-secret').update(raw).digest('hex')}`;
  let n = 0;
  const inbound = async (from, text, type = 'text') => {
    const raw = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ from, id: `wamid.${++n}`, type, ...(type === 'text' ? { text: { body: text } } : {}) }] } }] }] });
    const before = WA.length, r = await fetch(`${BASE}/api/whatsapp/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sign(raw) }, body: raw });
    assert.equal(r.status, 200);
    for (let i = 0; i < 80 && WA.length === before; i++) await new Promise((res) => setTimeout(res, 25));
    return WA[WA.length - 1];
  };
  assert.equal(await (await fetch(`${BASE}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wa-verify&hub.challenge=abc123`)).text(), 'abc123');
  assert.equal((await fetch(`${BASE}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=x`)).status, 404);
  assert.equal((await fetch(`${BASE}/api/whatsapp/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': 'sha256=bad' }, body: '{}' })).status, 400, 'unsigned events are refused');
  const s3 = await member('seller3@example.com', 'Sid Seller', 'seller'), w = await member('wa@example.com', 'Wren Walker');
  assert.match((await inbound('15550001111', 'hello')).text.body, /not connected/);
  const c = (await w.post('/api/me/whatsapp/code')).data; assert.match(c.link, /^https:\/\/wa\.me\/12125550100\?text=JOIN%20\d{6}$/);
  assert.match((await inbound('15550001111', 'JOIN 000000')).text.body, /not valid/);
  assert.match((await inbound('15550001111', `join ${c.code}`)).text.body, /You're connected, Wren/);
  let me = (await w.get('/api/me')).data.user; assert.equal(me.whatsapp_deals, true); assert.equal(me.whatsapp_ending, '1111');
  const id = (await s3.post('/api/listings', { ...DEAL, title: 'Warehouse by the port', asset_type: 'Industrial', city: 'Newark', state: 'NJ' })).data.listing.id;
  await s3.post(`/api/listings/${id}/status`, { status: 'pending', accept_listing_terms: true }); await admin.post(`/api/admin/listings/${id}/review`, { action: 'approve' });
  q("UPDATE listings SET public_at=datetime('now','-1 minute') WHERE id=?").run(id);
  let mark = WA.length; assert.ok(app.broadcastDeals().whatsapp >= 1);
  for (let i = 0; i < 80 && WA.length === mark; i++) await new Promise((res) => setTimeout(res, 25));
  let m = WA.slice(mark).find((x) => x.to === '15550001111'); assert.equal(m.type, 'text', 'inside the 24-hour window a plain message is sent'); assert.match(m.text.body, /Warehouse by the port. Newark, NJ.*Asking \$.*\/d\/\d+/); assert.ok(!/1 Test Place/.test(m.text.body), 'no address');
  q("UPDATE users SET wa_last_in=datetime('now','-2 days') WHERE id=?").run(w.id); q('UPDATE listings SET broadcast_at=NULL WHERE id=?').run(id);
  mark = WA.length; app.broadcastDeals(); for (let i = 0; i < 80 && WA.length === mark; i++) await new Promise((res) => setTimeout(res, 25));
  m = WA.slice(mark).find((x) => x.to === '15550001111'); assert.equal(m.type, 'template'); assert.equal(m.template.name, 'new_deal'); assert.equal(m.template.components[0].parameters.length, 3);
  assert.match((await inbound('15550001111', 'what is new?')).text.body, /Your message is with the/, 'without an AI key a person is told');
  process.env.ANTHROPIC_API_KEY = 'test-key'; process.env.ANTHROPIC_BASE = `http://localhost:${MOCK_PORT}`;
  const listed = (await inbound('15550001111', 'show me deals')).text.body; assert.match(listed, /Warehouse by the port/); assert.ok(!/1 Test Place|sam@example\.com|555-0100/.test(listed), 'the assistant is never given the address or the seller');
  assert.match(AI[AI.length - 1].system, /automated assistant/);
  assert.match((await inbound('15550001111', `set up a call on deal ${id}`)).text.body, /has not signed/);
  await w.post(`/api/listings/${id}/nda`, { signed_name: 'Wren Walker', agree: true });
  assert.match((await inbound('15550001111', `set up a call on deal ${id}`)).text.body, /"ok":true/);
  assert.match(q('SELECT body FROM messages WHERE listing_id=? AND buyer_id=? ORDER BY id DESC').get(id, w.id).body, /Request for a call[\s\S]*Tuesday 2pm/, 'the seller sees the request in the deal room');
  assert.match((await inbound('15550001111', '', 'image')).text.body, /only read text/);
  assert.match((await inbound('15550001111', 'TEAM')).text.body, /passed this to/);
  const chat = (await admin.get('/api/admin/whatsapp')).data.chats.find((x) => x.email === 'wa@example.com'); assert.ok(chat && chat.window_open && chat.messages.length > 1, 'the team sees the whole chat');
  mark = WA.length; assert.equal((await admin.post('/api/admin/whatsapp/reply', { user_id: chat.user_id, body: 'Happy to help. What size deal are you after?' })).status, 200);
  assert.equal(WA.length, mark + 1, 'the team reply goes out on WhatsApp'); assert.equal((await w.post('/api/admin/whatsapp/reply', { user_id: chat.user_id, body: 'x' })).status, 403);
  assert.equal((await admin.post('/api/admin/whatsapp/reply', { user_id: chat.user_id, body: 'Call the owner on 212-555-0199' })).status, 409, 'a reply with contact details asks first');
  const adm = (await admin.get('/api/admin/whatsapp')).data; assert.equal(adm.on, true); assert.ok(adm.requests.some((r) => r.kind === 'team')); assert.ok(adm.requests.some((r) => r.kind === 'call'));
  assert.equal((await w.get('/api/admin/whatsapp')).status, 403);
  assert.match((await inbound('15550001111', 'Stop')).text.body, /will not send you deals/);
  assert.equal((await w.get('/api/me')).data.user.whatsapp_deals, false);
  q('UPDATE listings SET broadcast_at=NULL WHERE id=?').run(id); assert.equal(app.broadcastDeals().whatsapp, 0, 'nothing is sent after STOP');
  assert.equal((await w.del('/api/me/whatsapp')).data.user.whatsapp, false);
  delete process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_BASE;
});

test('sales news is written from recorded deeds, names companies only, and has its own pages', async () => {
  assert.equal(await app.refreshSalesNews(), 1, 'one deed, one article; the mortgage is ignored');
  assert.equal(await app.refreshSalesNews(), 0, 'the same deed is not written up twice');
  const n = (await (await fetch(`${BASE}/api/news`)).json()).news.find((x) => x.kind === 'sale');
  assert.equal(n.title, '1 Test Place walk-up apartment building in Brooklyn sells for $7M'); assert.equal(n.bbl, '3000010001');
  assert.match(n.body, /^Test Place LLC bought 1 Test Place in Brooklyn from Seller Co for \$7,000,000, a deed recorded June 9, 2015 shows\./);
  const page = await fetch(`${BASE}/news/${n.id}`); assert.equal(page.status, 200); assert.match(await page.text(), /<h1>1 Test Place walk-up apartment building in Brooklyn sells for \$7M<\/h1>/);
  assert.equal((await fetch(`${BASE}/news/99999`)).status, 404); assert.equal((await fetch(`${BASE}/data`)).status, 200);
  assert.match(await (await fetch(`${BASE}/sitemap.xml`)).text(), new RegExp(`/news/${n.id}<`));
  const a = app.saleArticle({ address: '950 LEGGETT AVENUE', borough: 'Bronx', price: 2500000, recorded: '2026-12-18', buyers: ['SMITH, JOHN'], sellers: ['LEGGETT HOLDINGS LLC'], type: 'industrial building', units: 1, sqft: 12000, year: 1931, prior: { price: 1736000, year: 2025 } });
  assert.equal(a.title, '950 Leggett Avenue industrial building in the Bronx sells for $2.5M, up 44% since 2025');
  assert.match(a.body, /^John Smith bought 950 Leggett Avenue in the Bronx from Leggett Holdings LLC/, 'a person on the deed is named, first name first');
  assert.match(a.body, /is an industrial building with 1 unit, 12,000 square feet, built in 1931/);
  assert.equal((await other.post('/api/admin/news/refresh')).status, 403);
});

test('borough pages, tax lien list, lender match, seller score, map points and watch alerts', async () => {
  const r = (await admin.get('/api/nyc/property/3000010001?bin=3000001')).data.report;
  assert.equal(r.motivation, undefined, 'no score is published');
  const d = (await admin.get('/api/nyc/distressed?borough=3')).data; assert.equal(d.month, '2026-05-01'); assert.equal(d.lots[0].address, '1 TEST PLACE'); assert.equal(d.lots[0].type, 'walk-up apartment building'); assert.equal(d.full, true);
  assert.equal((await fetch(`${BASE}/api/nyc/distressed?borough=3`)).status, 401, 'members only');
  const lm = (await admin.get('/api/nyc/lender-match?borough=3&group=multifamily&band=b')).data;
  assert.ok(lm.lenders, JSON.stringify(lm)); assert.equal(lm.lenders.length, 1); assert.equal(lm.lenders[0].name, 'BIG BANK NA'); assert.equal(lm.lenders[0].loans, 1); assert.equal(lm.lenders[0].volume, 4500000); assert.equal(lm.lenders[0].examples[0].bbl, '3000010001');
  assert.equal((await admin.get('/api/nyc/lender-match?borough=3&group=office&band=b')).data.lenders.length, 0, 'another kind of building does not match');
  assert.equal((await admin.get('/api/nyc/lender-match?borough=3&group=nonsense&band=b')).status, 400);
  const b = await (await fetch(`${BASE}/api/nyc/borough/brooklyn`)).json(); assert.equal(b.borough, 'Brooklyn');
  assert.equal(b.sales.months.length, 2); assert.equal(b.sales.report.month, '2026-10'); assert.equal(b.sales.report.top[0].address, '9 NEAR ST'); assert.ok(!b.sales.recent.some((x) => x.address === '1 UNIT SALE'), 'unit sales are left out');
  assert.ok(b.deals.every((x) => !('address' in x) && !('contact' in x)), 'borough pages show public deal facts only');
  assert.equal((await fetch(`${BASE}/api/nyc/borough/nowhere`)).status, 404); assert.equal((await fetch(`${BASE}/nyc/brooklyn`)).status, 200); assert.equal((await fetch(`${BASE}/nyc/nowhere`)).status, 404);
  const mp = (await admin.get('/api/nyc/map?layer=liens&borough=3')).data.points; assert.equal(mp.length, 1); assert.equal(mp[0].lat, 40.6931);
  assert.equal((await admin.get('/api/nyc/map?layer=sales&borough=3')).data.points[0].bbl, '3000010001', 'the sale written up earlier is on the map');
  assert.equal((await admin.get('/api/nyc/map?layer=lots&borough=3&south=40.69&west=-73.99&north=40.70&east=-73.98')).data.points.length, 1);
  assert.equal((await admin.get('/api/nyc/map?layer=lots&borough=3&south=40&west=-75&north=41&east=-73')).status, 400, 'a whole-city view is refused');
  const w = await member('watch@example.com', 'Wes Watcher');
  await w.post('/api/saved-properties/3000010001', { bin: '3000001', address: '1 TEST PLACE', borough: 'Brooklyn', owner: 'TEST PLACE LLC' });
  assert.equal(await app.checkWatches(), 0, 'the first check only records what is there');
  assert.equal(await app.checkWatches(), 0, 'nothing is checked twice in a day');
  const snap = JSON.parse(q('SELECT snapshot s FROM saved_props WHERE user_id=?').get(w.id).s); assert.equal(snap.deed, 'D1'); assert.equal(snap.loan, 'M1');
  q("UPDATE saved_props SET snapshot=?, checked_at=datetime('now','-2 days') WHERE user_id=?").run(JSON.stringify({ ...snap, deed: 'D0', loan: 'M0' }), w.id);
  assert.equal(await app.checkWatches(), 1);
  const note = q("SELECT body FROM notifications WHERE user_id=? AND kind='watch'").get(w.id).body;
  assert.match(note, /1 TEST PLACE: a new deed was recorded for \$7,000,000; a new mortgage was recorded for \$4,500,000 by BIG BANK NA\./);
});

test('a lost authenticator can be reset by email, and an admin can end early access', async () => {
  const c = await member('lost@example.com', 'Lou Lost');
  assert.equal((await c.post('/api/auth/two-step-lost', { email: 'lost@example.com', password: 'wrong-password-1' })).status, 401);
  assert.equal((await c.post('/api/auth/two-step-lost', { email: 'lost@example.com', password: 'a-long-password-1' })).status, 200);
  assert.equal((await c.post('/api/auth/two-step-reset', { token: 'nope' })).status, 400);
  assert.equal((await client().post('/api/admin/listings/1/review', { action: 'open' })).status, 401);
});

test('an admin can erase a test account\'s activity', async () => {
  const c = await member('tester@example.com', 'Terry Tester');
  assert.equal((await c.post('/api/loan-requests', { loan_type: 'Bridge', asset_type: 'Multifamily', state: 'NY', amount: 2000000 })).status, 200);
  assert.equal((await c.post(`/api/admin/users/${c.id}/erase`, {})).status, 403);
  const r = await admin.post(`/api/admin/users/${c.id}/erase`, {}); assert.equal(r.status, 200); assert.equal(r.data.removed.loan_requests, 1);
  assert.equal((await c.get('/api/loan-requests')).data.mine.length, 0);
  assert.equal((await admin.post(`/api/admin/users/${c.id}/erase`, { account: true })).data.removed.account, 1);
  assert.equal((await c.get('/api/me')).data.user, null);
});

test('public text and WhatsApp replies never identify a property or the people behind it', () => {
  const { identifies } = require('../server.js');
  assert.equal(identifies('24-unit walk-up two blocks from the train, $9,800,000, 5.6% cap', ['148 Duane Street', 'Sam Seller']), '');
  assert.equal(identifies('Call me on (212) 555-0188 for the rent roll'), 'a phone number');
  assert.equal(identifies('Email sam@example.com for details'), 'an email address');
  assert.equal(identifies('More at https://other-site.example/deal'), 'a web link');
  assert.equal(identifies('It is the building at 148 duane street.', ['148 Duane Street']), 'a name or contact detail');
  assert.equal(identifies('Offered by SAM  SELLER of Harbor.', ['Sam Seller']), 'a name or contact detail');
});


test('plans filed with the Department of Buildings become news; houses and garages do not', async () => {
  assert.equal(await app.refreshFilingsNews(), 2, 'the tower and the demolition, not the garage');
  assert.equal(await app.refreshFilingsNews(), 0, 'the same filing is not written up twice');
  const items = (await (await fetch(`${BASE}/api/news`)).json()).news.filter((x) => x.kind === 'filing');
  const tower = items.find((x) => x.ref === 'M01-I1'), demo = items.find((x) => x.ref === 'B03-I1');
  assert.equal(tower.title, 'Plans filed for 30-story, 99-unit building at 142 West 30th Street in Manhattan');
  assert.match(tower.body, /^E 53 Street LLC filed plans/); assert.doesNotMatch(tower.body, /not an approval|according to/, 'no disclaimers in the story');
  assert.equal(demo.title, 'Demolition plans filed for 9 Elm Street in Brooklyn'); assert.match(demo.body, /^The owner filed plans to demolish the 4-story building/, 'an individual owner is not named');
});

test('an email is enough to get deals; signing creates the account; the short listing form; area, questions and public pages', async () => {
  // a fresh public deal
  const s9 = await member('s9@example.com', 'Nine Seller', 'seller');
  const id = (await s9.post('/api/listings', { ...DEAL, title: 'Six-story elevator building near the bridge', address: '77 Quiet Lane, Brooklyn NY', owner_of_record: 'Quiet Lane Owner LLC' })).data.listing.id;
  await s9.post(`/api/listings/${id}/status`, { status: 'pending', accept_listing_terms: true }); await admin.post(`/api/admin/listings/${id}/review`, { action: 'approve' });
  await admin.post(`/api/admin/listings/${id}/review`, { action: 'open' });

  // email-only subscriber
  const v = client(), sub = await v.post('/api/subscribe', { email: 'Reader@Example.com', source: 'home' });
  assert.equal(sub.status, 200); assert.match(sub.data.whatsapp.link, /^https:\/\/wa\.me\/12125550100\?text=JOIN/);
  const row = () => q('SELECT * FROM users WHERE email=?').get('reader@example.com');
  assert.equal(row().lite, 1); assert.equal((await v.get('/api/subscribe')).data.subscribed, true);
  assert.equal((await v.get('/api/me')).data.user, null, 'a subscriber is not signed in');
  assert.equal((await client().post('/api/subscribe', { email: 'nope' })).status, 400);
  assert.equal((await client().post('/api/subscribe', { email: 's9@example.com' })).data.member, true, 'a member is told to sign in');
  const again = await client().post('/api/subscribe', { email: 'reader@example.com' });
  assert.equal(again.data.whatsapp, null, 'another browser cannot attach its WhatsApp to the address');
  await app.waInbound({ from: '15550009911', id: 'wamid.sub1', type: 'text', text: { body: `join ${sub.data.whatsapp.code}` } });
  assert.equal(row().wa_phone, '15550009911'); assert.equal((await v.get('/api/subscribe')).data.whatsapp, true);
  q("UPDATE listings SET broadcast_at=NULL WHERE id=?").run(id);
  assert.ok(app.broadcastDeals().emails.includes('reader@example.com'), 'a subscriber is emailed the deal when it is public');
  const up = await v.post('/api/auth/signup', { email: 'reader@example.com', name: 'Rea Der', password: 'a-long-password-1', accept_terms: true });
  assert.equal(up.status, 200); assert.equal(row().lite, 0); assert.equal(row().wa_phone, '15550009911', 'the same browser keeps its WhatsApp link');
  await client().post('/api/subscribe', { email: 'taken@example.com' }); q("UPDATE users SET wa_phone='15550009922', email_verified=1 WHERE email='taken@example.com'").run();
  app.CFG.requireVerified = true;
  const thief = client(); await thief.post('/api/auth/signup', { email: 'taken@example.com', name: 'Not Them', password: 'a-long-password-1', accept_terms: true });
  const t = q("SELECT * FROM users WHERE email='taken@example.com'").get();
  assert.equal(t.wa_phone, ''); assert.equal(t.email_verified, 0, 'signing up over someone else\'s subscription starts unconfirmed and without their WhatsApp');

  // sign and create the account in one step
  const j = client(), jr = await j.post(`/api/listings/${id}/join`, { name: 'Jo Signer', email: 'jo@example.com', password: 'a-long-password-1', agree: true, accept_terms: true });
  assert.equal(jr.status, 200, JSON.stringify(jr.data)); assert.equal(jr.data.signed, false);
  let view = (await j.get(`/api/listings/${id}`)).data.listing;
  assert.equal(view.pending_signature, true); assert.equal(view.address, undefined, 'the room stays shut until the email is confirmed');
  assert.equal((await j.get(`/files/${'0'.repeat(32)}`)).status, 404);
  const done = await j.post('/api/auth/verify', { token: app.makeToken(jr.data.user.id, 'verify', 1) });
  assert.equal(done.data.opened.length, 1); assert.match(done.data.opened[0].path, new RegExp(`^/deals/${id}-six-story`));
  view = (await j.get(`/api/listings/${id}`)).data.listing;
  assert.equal(view.address, '77 Quiet Lane, Brooklyn NY'); assert.equal(view.access.signed, true);
  assert.equal((await client().post(`/api/listings/${id}/join`, { name: 'Jo Signer', email: 'jo@example.com', password: 'a-long-password-1', agree: true, accept_terms: true })).status, 409);
  assert.equal((await client().post(`/api/listings/${id}/join`, { name: 'No Tick', email: 'nt@example.com', password: 'a-long-password-1', accept_terms: true })).status, 400);
  app.CFG.requireVerified = false;

  // the short listing form
  const n = client(), st = await n.post('/api/listings/start', { lister_capacity: 'owner', asset_type: 'Multifamily', address: '5 Hidden Row, Queens NY', city: 'Queens', state: 'NY', price: '4.2M', units: 12, owner_of_record: 'Hidden Row LLC', contact_name: 'Newt Owner', contact_email: 'newt@example.com', contact_phone: '555-0199', accept_terms: true });
  assert.equal(st.status, 200, JSON.stringify(st.data)); assert.equal(st.data.user.role, 'seller'); assert.equal(st.data.set_password, true);
  const draft = (await n.get(`/api/listings/${st.data.id}`)).data.listing;
  assert.equal(draft.status, 'draft'); assert.equal(draft.title, '12-unit multifamily property in Queens'); assert.equal(draft.price, 4200000);
  const early = await n.post(`/api/listings/${st.data.id}/status`, { status: 'pending', accept_listing_terms: true });
  assert.equal(early.status, 400); assert.match(early.data.error, /Finish the deal form/);
  assert.equal((await client().post('/api/listings/start', { lister_capacity: 'owner', asset_type: 'Multifamily', address: '5 Hidden Row', city: 'Queens', price: 1e6, contact_name: 'X Y', contact_email: 'x@example.com', accept_terms: true })).status, 400, 'the owner of record is still required');
  assert.equal((await client().get(`/api/listings/${st.data.id}`)).status, 404, 'a draft is private');

  // area filter and new this week
  const inB = (await client().get('/api/listings?area=brooklyn')).data, out = (await client().get('/api/listings?area=outside')).data;
  assert.ok(inB.listings.some((l) => l.id === id)); assert.ok(!out.listings.some((l) => l.id === id)); assert.ok(inB.new_week >= 1);
  assert.equal(inB.listings.find((l) => l.id === id).is_new, true);

  // a question to the desk goes to the team, never the lister
  assert.equal((await client().post(`/api/listings/${id}/ask`, { question: 'Is it delivered vacant?' })).status, 400);
  const ask = await client().post(`/api/listings/${id}/ask`, { email: 'curious@example.com', question: 'Is it delivered vacant?', alerts: true });
  assert.equal(ask.status, 200); assert.equal(ask.data.subscribed, true);
  assert.equal((await admin.get('/api/admin/questions')).data.questions[0].email, 'curious@example.com');
  assert.equal(q("SELECT COUNT(*) c FROM notifications WHERE user_id=? AND kind='question'").get(s9.id).c, 0);
  assert.equal((await s9.get('/api/admin/questions')).status, 403);

  // public pages: address-free, compressed, with a contact card
  const pg = await fetch(`${BASE}/deals/${id}-whatever`, { headers: { 'Accept-Encoding': 'gzip' } }), html = await pg.text();
  assert.equal(pg.status, 200); assert.equal(pg.headers.get('content-encoding'), 'gzip');
  assert.match(html, new RegExp(`<link rel="canonical" href="http://localhost/deals/${id}-six-story-elevator-building-near-the-bridge-brooklyn">`));
  assert.match(html, /application\/ld\+json/); assert.ok(!/Quiet Lane/i.test(html), 'no address or owner in the public page');
  assert.match(html, /app\.js\?v=[0-9a-f]{10}/);
  const js = await fetch(`${BASE}/app.js?v=x`); assert.match(js.headers.get('cache-control'), /immutable/);
  assert.match((await client().get('/contact.vcf')).data, /TEL;TYPE=CELL:\+12125550100/);
  const ctx = (await client().get(`/api/listings/${id}/context`)).data; assert.ok(Array.isArray(ctx.others));
  assert.ok((await client().get('/api/stats')).data.deals >= 1);

  // a building page exists only for a building already written about, and never mentions a deal
  q("INSERT INTO news (title, body, kind, ref, bbl) VALUES ('10 Main Street in Brooklyn sells for $9M', 'Acme Holdings LLC bought 10 Main Street in Brooklyn from a private seller for $9,000,000, according to a deed.', 'sale', 'doc-bp1', '3077770077')").run();
  const bp = (await client().get('/api/buildings/3077770077')).data.building;
  assert.equal(bp.address, '10 Main Street'); assert.equal(bp.borough, 'Brooklyn'); assert.equal(bp.articles.length, 1);
  assert.equal((await client().get('/api/buildings/3999990001')).status, 404);
  const bh = await fetch(`${BASE}/building/3077770077`); assert.equal(bh.status, 200); assert.match(await bh.text(), /<h1>10 Main Street<\/h1>/);
  assert.equal((await fetch(`${BASE}/building/3999990001`)).status, 404);
});

test('WhatsApp alone is enough: JOIN subscribes a new number, and an email can be added by reply', async () => {
  const before = WA.length;
  await app.waInbound({ from: '15550007701', id: 'wamid.wj1', type: 'text', text: { body: 'JOIN' } });
  const u = () => q("SELECT * FROM users WHERE wa_phone='15550007701'").get();
  assert.equal(u().lite, 1); assert.ok(u().wa_optin_at); assert.equal(u().deal_emails, 0); assert.ok(WA.length > before, 'a welcome is sent');
  await app.waInbound({ from: '15550007701', id: 'wamid.wj2', type: 'text', text: { body: 'Pat@Example.com' } });
  assert.equal(u().email, 'pat@example.com'); assert.equal(u().deal_emails, 1);
  assert.equal((await client().get('/api/config')).data.whatsappJoin.link, 'https://wa.me/12125550100?text=JOIN');
  await app.waInbound({ from: '15550007701', id: 'wamid.wj3', type: 'text', text: { body: 'stop' } });
  assert.equal(u().wa_optin_at, null);
});

test('the weekly news email goes to people who asked for it, and one link stops it', async () => {
  q("INSERT INTO news (title, body, kind, ref, bbl) VALUES ('1 Week Street in Queens sells for $5M', 'Body.', 'sale', 'doc-wk1', '4000990001')").run();
  const c = client(), r = await c.post('/api/subscribe', { email: 'weekly@example.com', source: 'news', news: true });
  assert.equal(r.data.news, true); assert.equal(q("SELECT news_emails FROM users WHERE email='weekly@example.com'").get().news_emails, 1);
  assert.equal(q("SELECT news_emails FROM users WHERE email='jo@example.com'").get().news_emails, 0, 'nobody is signed up without asking');
  const m = await member('wkm@example.com', 'Wee Kly'); await m.patch('/api/me', { name: 'Wee Kly', news_emails: true });
  assert.equal((await m.get('/api/me')).data.user.news_emails, true);
  q("INSERT INTO news (title, body, kind, ref, bbl) VALUES ('Plans filed for 9-story building at 2 Week Street in Queens', 'Body.', 'filing', 'job-wk1', '4000990002')").run();
  const rec = app.recordsNews(); assert.match(rec.text, /SALES\n/); assert.match(rec.text, /1 Week Street in Queens/); assert.ok(!/FILED PLANS/.test(rec.text));
  const w = app.weeklyNews(); assert.match(w.text, /FILED PLANS\n/); assert.match(w.text, /2 Week Street in Queens/); assert.ok(!/SALES\n|1 Week Street/.test(w.text), 'sales wait for the records email');
  assert.equal(app.sendRecordsNews().skipped, true, 'nothing goes out until the city releases a batch'); assert.ok(app.sendRecordsNews(true).sent >= 2); assert.ok(!/Quiet Lane|Hidden Row/.test(w.text), 'no addresses of deals'); assert.ok(!/NEW OFF-MARKET DEALS|\/deals\//.test(w.text), 'no single deal is named'); assert.match(w.text, /\/alerts/, 'ends with a way to sign up for deals');
  assert.equal(app.sendWeeklyNews().skipped || app.sendWeeklyNews().sent >= 0, true);
  const sent = app.sendWeeklyNews(true); assert.ok(sent.sent >= 2);
  assert.equal(app.sendWeeklyNews().sent, 0, 'not twice in a week');
  const prev = await admin.get('/api/admin/news/weekly'); assert.ok(prev.data.readers >= 2); assert.equal((await m.get('/api/admin/news/weekly')).status, 403);
  const u = q("SELECT id, unsub_key FROM users WHERE email='wkm@example.com'").get();
  const off = await client().get(`/api/unsubscribe?u=${u.id}&k=${u.unsub_key}&t=news`);
  assert.equal(off.data.news, true); const after = q('SELECT news_emails, deal_emails FROM users WHERE id=?').get(u.id);
  assert.equal(after.news_emails, 0); assert.equal(after.deal_emails, 1, 'deal alerts are left alone');
});

test('transactions and loans lists are built from recorded deeds and mortgages', async () => {
  await app.refreshTapes();
  const m = await member('tape@example.com', 'Tay Pe');
  for (const which of ['deeds', 'loans']) {
    const r = await m.get(`/api/nyc/tape/${which}`); assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 200));
    assert.ok(Array.isArray(r.data.rows)); assert.equal(r.data.full, false);
    for (const x of r.data.rows) { assert.ok(x.address && x.amount >= 2000000); assert.ok(Array.isArray(x.from.names) && Array.isArray(x.to.names)); }
  }
  assert.equal((await client().get('/api/nyc/tape/deeds')).status, 401);
  const ov = await client().get('/api/nyc/overview'); assert.equal(ov.status, 200); assert.ok(Array.isArray(ov.data.deeds) && Array.isArray(ov.data.boroughs));
});

test('financing news is written from recorded mortgages and names companies only', async () => {
  const a = app.loanArticle({ doc_id: 'D1', amount: 69500000, recorded: '2026-11-30', borough: 'Manhattan', address: '165 EAST 56 STREET', bbl: '1013110033', lots: 1, type: 'office building', units: 7, sqft: 59400, from: { names: [], people: 2 }, to: { names: ['JPMORGAN CHASE BANK NATIONAL ASSOCIATION'], people: 0 } });
  assert.equal(a.title, 'Jpmorgan Chase Bank National Association lends $69.5M on 165 East 56 Street office building in Manhattan');
  assert.match(a.body, /to a private borrower secured by 165 East 56 Street in Manhattan/); assert.doesNotMatch(a.body, /only the new money is recorded|according to/);
  q("INSERT INTO news (title, body, kind, ref, bbl) VALUES (?,?, 'loan', 'loan:D1', '1013110033')").run(a.title, a.body);
  const fin = await client().get('/api/news?kind=financing'); assert.ok(fin.data.news.length >= 1 && fin.data.news.every((n) => n.kind === 'loan')); assert.ok(fin.data.counts.loan >= 1);
  assert.ok((await client().get('/api/news?kind=sales')).data.news.every((n) => n.kind === 'sale'));
  assert.equal((await client().get('/api/buildings/1013110033')).data.building.address, '165 East 56 Street');
  assert.match(app.recordsNews().text, /FINANCING/);
  const part = (id, amount) => ({ doc_id: id, amount, recorded: '2026-11-19', borough: 'Manhattan', address: '350 PARK AVENUE', bbl: '1012870033', lots: 1, type: 'office building', units: 2, sqft: 536992, from: { names: ['350 PARK EAT LLC'], people: 0 }, to: { names: ['350 PARK LENDER LLC'], people: 0 } });
  const parts = [part('P1', 240000000), part('P2', 105000000), part('P3', 55000000)], one = app.loanArticle(parts[0], parts);
  assert.equal(one.title, '350 Park Lender LLC lends $400M on 350 Park Avenue office building in Manhattan', 'pieces of one financing make one story');
  assert.equal(app.namedHeadline({ kind: 'loan', title: one.title }, { parties: [{ side: 'Borrower', name: '350 PARK EAT LLC', address: 'C/O VORNADO REALTY TRUST, 888 SEVENTH AVENUE, NEW YORK, NY, 10106' }] }), '350 Park Lender LLC lends $400M to Vornado Realty Trust on 350 Park Avenue office building in Manhattan');
  assert.equal(app.namedHeadline({ kind: 'sale', title: '1 Test Place walk-up apartment building in Brooklyn sells for $7M, up 5% since 2020' }, { parties: [{ side: 'Buyer', name: 'JOHN SMITH', address: '', person: true }, { side: 'Seller', name: 'X LLC', address: 'C/O EXTELL DEVELOPMENT COMPANY 805 THIRD AVE' }] }), 'John Smith buys 1 Test Place walk-up apartment building in Brooklyn for $7M from Extell Development Company, up 5% since 2020');
  assert.equal(app.namedHeadline({ kind: 'sale', title: 'A sells for $2M' }, { parties: [{ side: 'Buyer', name: 'NEW LLC', address: '38 W 31ST ST' }, { side: 'Seller', name: 'GUTIERREZ, ESQ., AS REFEREE, RICHARD M.', address: '', person: true }] }), 'New LLC buys A for $2M from Richard M. Gutierrez (Referee)', 'every sale names its buyer and seller as the deed does');
  assert.equal(app.namedHeadline({ kind: 'sale', title: 'Old Firm buys A for $2M from Somebody Else, up 5% since 2020' }, { parties: [{ side: 'Buyer', name: 'NEW LLC', address: '' }] }), 'New LLC buys A for $2M, up 5% since 2020', 'a headline is renamed from the record, not stacked');
  assert.equal(app.namedHeadline({ kind: 'sale', title: 'A sells for $2M' }, { parties: [] }), '', 'no party on the record, no change');
  const ppl = (o) => ({ name: 'Jane Roe', role: 'Signed a building application as owner', for: 'OLD OWNER LLC', source: 'Buildings Department', date: '2025-03-01', tie: 'party', side: 'Seller', ...o });
  const sale = (people) => app.namedHeadline({ kind: 'sale', title: 'A sells for $2M' }, { deal: { date: '2026-11-01' }, parties: [{ side: 'Buyer', name: 'NEW LLC', address: '' }, { side: 'Seller', name: 'OLD OWNER LLC', address: '1 MAIN ST' }], people });
  assert.equal(sale([ppl({ for: 'OLD OWNER CORP' })]), 'New LLC buys A for $2M from Old Owner LLC', 'a different company with a similar name is not');
  assert.equal(sale([ppl({ tie: 'lot' })]), 'New LLC buys A for $2M from Old Owner LLC', 'a filing on the lot is not');
  assert.equal(sale([ppl({ tie: 'address' })]), 'New LLC buys A for $2M from Old Owner LLC', 'a shared address is not');
  assert.equal(sale([ppl({ side: 'Buyer' })]), 'New LLC buys A for $2M from Old Owner LLC', 'a signer never crosses to the other side');
  assert.equal(sale([ppl({ date: '2015-03-01' })]), 'New LLC buys A for $2M from Old Owner LLC', 'an old filing is not');
  assert.equal(sale([ppl(), ppl({ name: 'John Doe' })]), 'New LLC buys A for $2M from Old Owner LLC', 'two different signers: neither is named');
  assert.equal(app.namedHeadline({ kind: 'sale', title: 'A sells for $2M' }, { parties: [{ side: 'Buyer', name: 'NEWEST BUYER LLC', address: '1 MAIN ST', also_address: 'C/O BIG SPONSOR GROUP, 9 WEST ST, NEW YORK, NY', also_on: 'mortgage' }] }), 'Big Sponsor Group buys A for $2M', 'the parent a buyer names on its purchase mortgage is used');
  assert.equal(app.namedHeadline({ kind: 'sale', title: 'B sells for $3M' }, { parties: [{ side: 'Seller', name: 'NEWEST BUYER LLC', address: '5 BARE ADDRESS' }] }), 'Big Sponsor Group sells B for $3M', 'a company seen once is recognised on a later deal');
  assert.equal(app.namedHeadline({ kind: 'sale', title: 'A sells for $2M' }, { parties: [{ side: 'Seller', name: 'OLD LLC', address: '1 MAIN ST', also_address: 'C/O PAUL HASTINGS LLP, 75 EAST 55TH STREET' }] }), 'Old LLC sells A for $2M', 'a law firm in a c/o is not the seller');
  assert.equal(sale([ppl({ name: 'N/A N/A' })]), 'New LLC buys A for $2M from Old Owner LLC', 'a placeholder is not a name');
  assert.equal(sale([ppl()]), 'New LLC buys A for $2M from Old Owner LLC (Jane Roe)', 'a signer for the exact company is named beside it');
  assert.equal(sale([]), 'New LLC buys A for $2M from Old Owner LLC (Jane Roe)', 'and is remembered when a later record names no one');
  assert.match(one.body, /loans totaling \$400,000,000 to 350 Park Eat LLC .*, 3 mortgages recorded .* show: \$240,000,000, \$105,000,000 and \$55,000,000\./);
});

test('short deal link redirects to the deal page', async () => {
  const r = await fetch(`${BASE}/d/1`, { redirect: 'manual' });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/deals/1');
});

test('a lister can choose to approve each buyer after they sign', async () => {
  const l0 = q('SELECT approve_buyers, status FROM listings WHERE id=?').get(dealId);
  assert.equal(l0.approve_buyers, 0, 'the room opens on signing unless the lister chooses otherwise');
  q("UPDATE listings SET approve_buyers=1, status='live', public_at=NULL, deleted_at=NULL WHERE id=?").run(dealId);
  const ann = await member('ann.approve@example.com', 'Ann Approve'), ben = await member('ben.decline@example.com', 'Ben Decline');
  const wr = await ann.post(`/api/listings/${dealId}/nda`, { signed_name: 'Ann Approve', agree: true }); assert.equal(wr.status, 200, JSON.stringify(wr.data)); const w = wr.data.listing;
  assert.equal(w.approval, 'pending'); assert.equal(w.address, undefined, 'nothing opens before approval');
  assert.equal((await ann.get(`/files/${docId}`)).status, 403);
  await ben.post(`/api/listings/${dealId}/nda`, { signed_name: 'Ben Decline', agree: true });
  const list = (await admin.get(`/api/listings/${dealId}/ndas`)).data;
  assert.equal(list.requests.length, 2); assert.equal(list.requests[0].email, undefined, 'no contact details before approval');
  assert.equal((await ann.post(`/api/listings/${dealId}/requests/${ann.id}`, { approve: true })).status, 403, 'a buyer cannot approve themselves');
  assert.equal((await admin.post(`/api/listings/${dealId}/requests/${ann.id}`, { approve: true })).status, 200);
  assert.equal((await admin.post(`/api/listings/${dealId}/requests/${ben.id}`, { approve: false })).status, 200);
  assert.equal((await ann.get(`/api/listings/${dealId}`)).data.listing.address, DEAL.address);
  const b = (await ben.get(`/api/listings/${dealId}`)).data.listing;
  assert.equal(b.approval, 'declined'); assert.equal(b.address, undefined);
  q('UPDATE listings SET approve_buyers=0, status=? WHERE id=?').run(l0.status, dealId);
});

test('a rent report for a building pairs the city record with area rents', async () => {
  const pts = (v) => Array.from({ length: 13 }, (_, i) => [i < 12 ? `2025-${String(i + 1).padStart(2, "0")}` : "2026-01", v + i * 10]);
  const area = { name: 'Brooklyn', borough: 'Brooklyn', type: 'borough', rent: { all: pts(3000), studio: pts(2400), one: pts(2900), two: pts(3600) }, inventory: pts(900), cuts: null };
  q("INSERT INTO nyc_cache (key, json, fetched_at) VALUES ('rents', ?, datetime('now','+400 days')) ON CONFLICT(key) DO UPDATE SET json=excluded.json").run(JSON.stringify({ v: 1, through: '2026-01', built_at: new Date().toISOString(), areas: [area], errors: [], files: [] }));
  const f = await client().get('/api/rent-find?q=1%20Test%20Place%20Brooklyn');
  assert.equal(f.status, 200, JSON.stringify(f.data)); assert.equal(f.data.results[0].bbl, '3000010001');
  const r = await client().get('/api/rents/building/3000010001');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.area.name, 'Brooklyn'); assert.ok(r.data.area.rent.all.value > 0);
  if (r.data.building.units) assert.equal(r.data.gross.all, Math.round(r.data.area.rent.all.value * r.data.building.units * 12));
  q("DELETE FROM nyc_cache WHERE key='rents'").run();
});

test('payoffs, loan transfers and condo declarations become stories; a block can be followed; WhatsApp has a monthly ceiling', async () => {
  assert.equal(await app.eventNews(), 3, 'the payoff, the transfer and the declaration; the three-day-old satisfaction waits');
  assert.equal(await app.eventNews(), 0, 'read once a day');
  const t = (k) => (q('SELECT title, body FROM news WHERE kind=?').get(k) || {});
  assert.equal(t('payoff').title, 'Borrower Holdings LLC pays off $30M Big Bank NA loan on 9 Payoff Road in Brooklyn');
  assert.equal(t('assignment').title, 'Debt Fund LP takes over $30M mortgage on 11 Transfer Road in Brooklyn from Big Bank NA');
  assert.equal(t('condo').title, 'Sponsor Development LLC files condominium declaration for 15 Condo Road in Brooklyn');
  assert.ok(!/Too New/.test(JSON.stringify(q('SELECT title FROM news').all())));
  const fin = (await client().get('/api/news?kind=financing')).data.news.map((n) => n.kind);
  assert.ok(fin.includes('payoff') && fin.includes('assignment') && !fin.includes('condo'));
  const m = await member('blockfan@example.com', 'Block Fan');
  assert.equal((await m.post('/api/block/3000770005/follow', {})).data.following, true);
  assert.equal((await m.get('/api/block/3000770005/follow')).data.following, true);
  assert.equal((await m.post('/api/block/3000770005/follow', { on: false })).data.following, false);
  const before = app.waSpend(); assert.equal(before.cap, 20);
  q("INSERT INTO wa_messages (phone, direction, body) VALUES ('1', 'out', '[template] x')").run();
  assert.equal(app.waSpend().templates, before.templates + 1, 'an alert is counted toward the ceiling');
  for (let i = 0; i < 640; i++) q("INSERT INTO wa_messages (phone, direction, body) VALUES ('1', 'out', '[template] x')").run();
  assert.equal(app.waCapOk('template'), true, 'still under the ceiling'); assert.equal(q("SELECT json FROM nyc_cache WHERE key LIKE 'wacap:%'").get().json, '80', 'the admins are told at 80%');
  for (let i = 0; i < 200; i++) q("INSERT INTO wa_messages (phone, direction, body) VALUES ('1', 'out', '[template] x')").run();
  assert.equal(app.waCapOk('template'), false, 'nothing is sent past the ceiling'); assert.equal(q("SELECT json FROM nyc_cache WHERE key LIKE 'wacap:%'").get().json, '100');
  q("DELETE FROM wa_messages WHERE body='[template] x'").run();
});

test('a deal with no photos shows aerial views: the area for everyone, the property only in the deal room', async () => {
  q("UPDATE listings SET status='live', public_at=NULL, deleted_at=NULL WHERE id=?").run(dealId);
  q("DELETE FROM files WHERE listing_id=? AND kind='photo'").run(dealId);
  const anon = client(), pub = (await anon.get(`/api/listings/${dealId}`)).data.listing;
  assert.deepEqual(pub.aerials.map((x) => x.url), [`/files/aerial/${dealId}/area.jpg`]);
  assert.equal((await anon.get(`/files/aerial/${dealId}/site.jpg`)).status, 403, 'the close view needs a signed agreement');
  assert.equal((await fetch(`${BASE}/files/aerial/${dealId}/area.jpg`)).status, 200);
  const [w, s0, e, n] = SRC.aerial[SRC.aerial.length - 1].split(',').map(Number), cx = (w + e) / 2, cy = (s0 + n) / 2;
  assert.ok(Math.abs(cx - -73.99) < 1e-6 && Math.abs(cy - 40.69) < 1e-6, 'the public view is centred on a grid point, not on the property');
  assert.ok(e - w > 0.02, 'and covers a wide area');
  const own = (await admin.get(`/api/listings/${dealId}`)).data.listing;
  assert.equal(own.aerials.length, 2); assert.equal((await admin.get(`/files/aerial/${dealId}/site.jpg`)).status, 200);
});

test('a management company at a care-of address leads a headline only when a second record agrees', () => {
  const n = { kind: 'sale', title: '9 Rule Street in Brooklyn sells for $12M', created_at: '2026-12-01 00:00:00' };
  let k = 0; const party = (address, extra = {}) => ({ parties: [{ side: 'Buyer', name: `RULE OWNER ${['ALPHA', 'BRAVO', 'CHARLIE', 'DELTA'][k++]} LLC`, address, ...extra }], people: [] });
  assert.match(app.namedHeadline(n, party('C/O ACME CAPITAL LLC, 1 MAIN ST, NEW YORK, NY')), /^Acme Capital LLC buys/);
  assert.match(app.namedHeadline(n, party('C/O BRICK MANAGEMENT CORP, 1 MAIN ST, NEW YORK, NY')), /^Rule Owner Bravo LLC buys/);
  assert.match(app.namedHeadline(n, party('C/O BRICK MANAGEMENT CORP, 1 MAIN ST, NEW YORK, NY', { also_address: 'C/O BRICK MANAGEMENT CORP, 1 MAIN ST' })), /^Brick Management Corp buys/);
  assert.match(app.namedHeadline(n, { ...party('C/O BRICK MANAGEMENT CORP, 1 MAIN ST, NEW YORK, NY'), registration: { owner: 'Brick Management Corp', officers: [] } }), /^Brick Management Corp buys/);
});

test('an unconfirmed email is reminded once a day for a week, then left alone', () => {
  const { db } = app, q = (s) => db.prepare(s);
  const id = Number(q("INSERT INTO users (email, name, pass_hash, role, email_verified, created_at) VALUES ('late@example.com','Late','x','buyer',0, datetime('now','-3 days'))").run().lastInsertRowid);
  const mine = (list) => list.filter((x) => x === id).length, t0 = Date.now();
  assert.equal(mine(app.nudgeUnverified(new Date(t0), true)), 1);
  assert.equal(mine(app.nudgeUnverified(new Date(t0 + 3600000), true)), 0); // not twice in a day
  for (let d = 1; d <= 6; d++) assert.equal(mine(app.nudgeUnverified(new Date(t0 + d * 86400000), true)), 1);
  assert.equal(mine(app.nudgeUnverified(new Date(t0 + 8 * 86400000), true)), 0); // seven sent: no more
  assert.equal(q('SELECT verify_nudges n FROM users WHERE id=?').get(id).n, 7);
  q('UPDATE users SET email_verified=1, verify_nudges=0, verify_nudged_at=NULL WHERE id=?').run(id);
  assert.equal(mine(app.nudgeUnverified(new Date(t0 + 9 * 86400000), true)), 0); // confirmed: never
  q('DELETE FROM users WHERE id=?').run(id);
});

test('a connected member who writes JOIN again is sent what is on the desk', async () => {
  const { db } = app, q = (s) => db.prepare(s);
  const id = Number(q("INSERT INTO users (email, name, pass_hash, role, email_verified, wa_phone, wa_optin_at) VALUES ('again@example.com','Again','x','buyer',1,'15550001234', datetime('now','-5 days'))").run().lastInsertRowid);
  await app.waInbound({ from: '15550001234', id: 'wamid.again1', type: 'text', text: { body: 'Join' } });
  const out = q("SELECT body FROM wa_messages WHERE user_id=? AND direction='out' ORDER BY id DESC LIMIT 1").get(id);
  assert.ok(out && /^You're connected/.test(out.body), out && out.body);
  assert.ok(!/with the .* team/.test(out.body));
  q('DELETE FROM wa_messages WHERE user_id=?').run(id); q('DELETE FROM users WHERE id=?').run(id);
});
