'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function open(dataDir) {
  fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'app.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, pass_hash TEXT NOT NULL,
    name TEXT NOT NULL, company TEXT DEFAULT '', phone TEXT DEFAULT '',
    role TEXT NOT NULL DEFAULT 'buyer', license_no TEXT DEFAULT '',
    plan TEXT NOT NULL DEFAULT 'free', stripe_customer TEXT DEFAULT '',
    disabled INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS listings (
    id INTEGER PRIMARY KEY, owner_id INTEGER NOT NULL REFERENCES users(id),
    status TEXT NOT NULL DEFAULT 'draft', deal_type TEXT NOT NULL, asset_type TEXT NOT NULL,
    title TEXT NOT NULL, city TEXT NOT NULL, state TEXT NOT NULL, address TEXT DEFAULT '',
    price INTEGER, units INTEGER, sqft INTEGER, cap_rate REAL, noi INTEGER, year_built INTEGER,
    summary TEXT DEFAULT '', details TEXT DEFAULT '',
    is_portfolio INTEGER NOT NULL DEFAULT 0, property_count INTEGER,
    contact_name TEXT DEFAULT '', contact_phone TEXT DEFAULT '', contact_email TEXT DEFAULT '',
    featured INTEGER NOT NULL DEFAULT 0, is_sample INTEGER NOT NULL DEFAULT 0,
    review_note TEXT DEFAULT '', views INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), published_at TEXT
  );
  CREATE INDEX IF NOT EXISTS listings_status ON listings(status, published_at);
  CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY, listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS ndas (
    id INTEGER PRIMARY KEY, listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    signed_name TEXT NOT NULL, ip TEXT DEFAULT '', nda_version TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(listing_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS watchlist (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY(user_id, listing_id)
  );
  CREATE TABLE IF NOT EXISTS criteria (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL, asset_types TEXT NOT NULL DEFAULT '[]', states TEXT NOT NULL DEFAULT '[]',
    deal_types TEXT NOT NULL DEFAULT '[]', price_min INTEGER, price_max INTEGER,
    units_min INTEGER, cap_min REAL, alerts INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    listing_id INTEGER REFERENCES listings(id) ON DELETE CASCADE, kind TEXT NOT NULL,
    body TEXT NOT NULL, is_read INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY, listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
    buyer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS messages_thread ON messages(listing_id, buyer_id, id);
  CREATE TABLE IF NOT EXISTS offers (
    id INTEGER PRIMARY KEY, listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
    buyer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    price INTEGER NOT NULL, deposit INTEGER, dd_days INTEGER, closing_days INTEGER,
    financing TEXT DEFAULT '', notes TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'submitted',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS tokens (
    token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, expires_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS early_access (
    listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY(listing_id, user_id)
  );
  `);
  db.exec(`
  CREATE TABLE IF NOT EXISTS nyc_cache (key TEXT PRIMARY KEY, json TEXT NOT NULL, fetched_at TEXT NOT NULL DEFAULT (datetime('now')));
  CREATE TABLE IF NOT EXISTS saved_props (user_id INTEGER NOT NULL, bbl TEXT NOT NULL, bin TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '', borough TEXT NOT NULL DEFAULT '', owner TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY(user_id, bbl));
  CREATE TABLE IF NOT EXISTS nyc_views (user_id INTEGER NOT NULL, bbl TEXT NOT NULL, day TEXT NOT NULL, PRIMARY KEY(user_id, bbl, day));
  CREATE TABLE IF NOT EXISTS lenders (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, status TEXT NOT NULL DEFAULT 'pending',
    name TEXT NOT NULL, contact_name TEXT DEFAULT '', email TEXT DEFAULT '', phone TEXT DEFAULT '', website TEXT DEFAULT '',
    loan_types TEXT NOT NULL DEFAULT '[]', asset_types TEXT NOT NULL DEFAULT '[]', states TEXT NOT NULL DEFAULT '[]',
    min_loan INTEGER, max_loan INTEGER, notes TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS loan_requests (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, status TEXT NOT NULL DEFAULT 'open',
    loan_type TEXT NOT NULL, asset_type TEXT NOT NULL, city TEXT DEFAULT '', state TEXT NOT NULL, amount INTEGER NOT NULL,
    ltv REAL, notes TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS loan_responses (
    id INTEGER PRIMARY KEY, request_id INTEGER NOT NULL REFERENCES loan_requests(id) ON DELETE CASCADE,
    lender_id INTEGER NOT NULL REFERENCES lenders(id) ON DELETE CASCADE, note TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(request_id, lender_id)
  );
  `);
  db.exec(`
  CREATE TABLE IF NOT EXISTS topics (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, title TEXT NOT NULL, body TEXT NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0, reply_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')), last_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS posts (
    id INTEGER PRIMARY KEY, topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, body TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS news (
    id INTEGER PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, url TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  `);
  // What the records have shown about a company so far: the firm it named as its contact, and who signed for it. Kept for good, so a
  // company seen once is recognised on every later deal.
  db.exec(`CREATE TABLE IF NOT EXISTS entity_links (
    entity TEXT PRIMARY KEY, display TEXT NOT NULL DEFAULT '', firm TEXT NOT NULL DEFAULT '', signer TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT '', seen_at TEXT NOT NULL DEFAULT (datetime('now'))
  );`);
  // The site's own copy of the city register for larger deals: each document, the lots it covers and the parties on it.
  db.exec(`CREATE TABLE IF NOT EXISTS acris_doc (
    id TEXT PRIMARY KEY, type TEXT NOT NULL, amount REAL NOT NULL DEFAULT 0, doc_date TEXT, recorded TEXT, pct REAL, unit INTEGER NOT NULL DEFAULT 0,
    lots INTEGER NOT NULL DEFAULT 1, bbl TEXT DEFAULT '', address TEXT DEFAULT '', borough TEXT DEFAULT '', cls TEXT DEFAULT '', units INTEGER DEFAULT 0, sqft INTEGER DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS acris_doc_rec ON acris_doc(recorded);
  CREATE INDEX IF NOT EXISTS acris_doc_bbl ON acris_doc(bbl);
  CREATE TABLE IF NOT EXISTS acris_party (doc_id TEXT NOT NULL, side INTEGER NOT NULL, name TEXT NOT NULL, key TEXT NOT NULL, address TEXT DEFAULT '');
  CREATE INDEX IF NOT EXISTS acris_party_key ON acris_party(key);
  CREATE INDEX IF NOT EXISTS acris_party_doc ON acris_party(doc_id);
  CREATE TABLE IF NOT EXISTS acris_lot (doc_id TEXT NOT NULL, bbl TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS acris_lot_bbl ON acris_lot(bbl);
  CREATE INDEX IF NOT EXISTS entity_links_firm ON entity_links(firm);
  CREATE TABLE IF NOT EXISTS follows (user_id INTEGER NOT NULL, key TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (user_id, key));`);
  // Columns added after version 1. Safe to run on every start.
  const addCol = (t, col, def) => {
    if (db.prepare(`PRAGMA table_info(${t})`).all().some((c) => c.name === col)) return false;
    db.exec(`ALTER TABLE ${t} ADD COLUMN ${col} ${def}`); return true;
  };
  if (addCol('users', 'email_verified', 'INTEGER NOT NULL DEFAULT 0')) db.exec('UPDATE users SET email_verified=1');
  addCol('users', 'totp_secret', "TEXT DEFAULT ''"); addCol('users', 'totp_enabled', 'INTEGER NOT NULL DEFAULT 0');
  addCol('users', 'all_cash', 'INTEGER NOT NULL DEFAULT 0'); addCol('users', 'buyer_profile', "TEXT DEFAULT ''");
  addCol('users', 'pof_verified', 'INTEGER NOT NULL DEFAULT 0'); addCol('users', 'ref_code', "TEXT DEFAULT ''");
  addCol('users', 'referred_by', 'INTEGER'); addCol('users', 'last_digest_at', 'TEXT');
  addCol('saved_props', 'snapshot', "TEXT DEFAULT ''"); addCol('saved_props', 'checked_at', 'TEXT');
  addCol('news', 'kind', "TEXT DEFAULT ''"); addCol('news', 'extra', "TEXT DEFAULT ''"); addCol('news', 'ref', "TEXT DEFAULT ''"); addCol('news', 'bbl', "TEXT DEFAULT ''"); addCol('news', 'status', "TEXT DEFAULT 'live'"); addCol('news', 'user_id', 'INTEGER');
  db.exec("CREATE INDEX IF NOT EXISTS news_ref ON news(ref)");
  addCol('users', 'wa_phone', "TEXT DEFAULT ''"); addCol('users', 'wa_optin_at', 'TEXT'); addCol('users', 'wa_last_in', 'TEXT');
  addCol('users', 'wa_code', "TEXT DEFAULT ''"); addCol('users', 'wa_code_at', 'TEXT');
  db.exec(`
  CREATE TABLE IF NOT EXISTS wa_messages (
    id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE, phone TEXT NOT NULL, direction TEXT NOT NULL,
    body TEXT NOT NULL, wa_id TEXT UNIQUE, created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS wa_messages_user ON wa_messages(user_id, id);
  CREATE TABLE IF NOT EXISTS wa_requests (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, listing_id INTEGER REFERENCES listings(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  `);
  addCol('users', 'verify_nudged_at', 'TEXT'); addCol('users', 'verify_nudges', 'INTEGER NOT NULL DEFAULT 0');
  addCol('users', 'deal_emails', 'INTEGER NOT NULL DEFAULT 1'); addCol('users', 'unsub_key', "TEXT DEFAULT ''");
  // Deals that were already live when this column arrived are marked as announced, so members are not emailed about old deals.
  if (addCol('listings', 'broadcast_at', 'TEXT')) db.exec("UPDATE listings SET broadcast_at=datetime('now') WHERE published_at IS NOT NULL");
  addCol('listings', 'fee_terms', "TEXT DEFAULT ''"); addCol('listings', 'coop', "TEXT DEFAULT ''");
  addCol('listings', 'lister_capacity', "TEXT DEFAULT ''"); addCol('listings', 'owner_of_record', "TEXT DEFAULT ''");
  addCol('listings', 'seller_verified', 'INTEGER NOT NULL DEFAULT 0'); addCol('listings', 'agreement_at', 'TEXT');
  addCol('listings', 'agreement_version', "TEXT DEFAULT ''"); addCol('listings', 'confirmed_at', 'TEXT');
  addCol('listings', 'public_at', 'TEXT'); addCol('listings', 'expiry_warned', 'INTEGER NOT NULL DEFAULT 0');
  addCol('offers', 'counter_price', 'INTEGER'); addCol('offers', 'counter_note', "TEXT DEFAULT ''");
  addCol('offers', 'by', "TEXT NOT NULL DEFAULT 'buyer'"); addCol('offers', 'decline_note', "TEXT DEFAULT ''");
  // Older counters were a price and a note written onto the buyer's offer. Each becomes its own offer from the lister, carrying the buyer's other terms.
  for (const o of db.prepare("SELECT * FROM offers WHERE status='countered'").all()) {
    db.prepare("UPDATE offers SET status='superseded' WHERE id=?").run(o.id);
    db.prepare("INSERT INTO offers (listing_id, buyer_id, price, deposit, dd_days, closing_days, financing, notes, by) VALUES (?,?,?,?,?,?,?,?,'seller')").run(o.listing_id, o.buyer_id, o.counter_price || o.price, o.deposit, o.dd_days, o.closing_days, o.financing, o.counter_note || '');
  }
  addCol('users', 'news_emails', 'INTEGER NOT NULL DEFAULT 0');
  addCol('users', 'lite', 'INTEGER NOT NULL DEFAULT 0'); addCol('users', 'lite_key', "TEXT DEFAULT ''"); addCol('users', 'source', "TEXT DEFAULT ''"); addCol('users', 'google_sub', "TEXT DEFAULT ''");
  db.exec(`
  CREATE TABLE IF NOT EXISTS pending_ndas (
    listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    signed_name TEXT NOT NULL, ip TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY(listing_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS desk_questions (
    id INTEGER PRIMARY KEY, listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE, user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    email TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  `);
  addCol('listings', 'approve_buyers', 'INTEGER NOT NULL DEFAULT 0');
  addCol('listings', 'lat', 'REAL'); addCol('listings', 'lng', 'REAL'); addCol('listings', 'geo_addr', "TEXT DEFAULT ''");
  db.exec("CREATE TABLE IF NOT EXISTS nda_requests (listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, signed_name TEXT NOT NULL, ip TEXT DEFAULT '', nda_version TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT (datetime('now')), decided_at TEXT, PRIMARY KEY (listing_id, user_id))");
  addCol('listings', 'warned_at', 'TEXT'); addCol('listings', 'deleted_at', 'TEXT'); addCol('users', 'totp_last_step', 'INTEGER NOT NULL DEFAULT 0');
  db.exec(`
  CREATE INDEX IF NOT EXISTS files_listing ON files(listing_id, kind, created_at);
  CREATE INDEX IF NOT EXISTS notif_user ON notifications(user_id, is_read);
  CREATE INDEX IF NOT EXISTS criteria_user ON criteria(user_id);
  CREATE INDEX IF NOT EXISTS offers_listing ON offers(listing_id);
  CREATE INDEX IF NOT EXISTS offers_buyer ON offers(buyer_id);
  CREATE INDEX IF NOT EXISTS ndas_user ON ndas(user_id);
  CREATE INDEX IF NOT EXISTS listings_owner ON listings(owner_id);
  CREATE INDEX IF NOT EXISTS posts_topic ON posts(topic_id);
  CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS users_stripe ON users(stripe_customer);
  CREATE INDEX IF NOT EXISTS users_ref ON users(referred_by);
  CREATE INDEX IF NOT EXISTS loanreq_user ON loan_requests(user_id);
  `);
  return db;
}
module.exports = { open };
