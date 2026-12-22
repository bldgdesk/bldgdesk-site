'use strict';
// Loads clearly-labelled SAMPLE deals so the site is not empty while you test.
// Run `npm run seed` to add them and `npm run seed:clear` to remove them before launch.
const crypto = require('node:crypto');
const { db, hashPassword } = require('./server');
const q = (s) => db.prepare(s);

if (process.argv.includes('--clear')) {
  const r = q('DELETE FROM listings WHERE is_sample=1').run();
  q("DELETE FROM users WHERE email='sample-seller@example.com'").run();
  console.log(`Removed ${r.changes} sample deals.`);
  process.exit(0);
}
let seller = q("SELECT id FROM users WHERE email='sample-seller@example.com'").get();
if (!seller) {
  const r = q("INSERT INTO users (email, pass_hash, name, company, role) VALUES ('sample-seller@example.com', ?, 'Sample Seller', 'Sample Holdings', 'seller')")
    .run(hashPassword(crypto.randomBytes(24).toString('hex')));
  seller = { id: Number(r.lastInsertRowid) };
}
const rows = [
  ['direct', 'Multifamily', '24-unit walk-up, two blocks from the train', 'Brooklyn', 'NY', 9800000, 24, 18400, 5.6, 548800, 1928],
  ['broker', 'Mixed-use', 'Corner mixed-use, 12 apartments over 3 stores', 'Jersey City', 'NJ', 6450000, 15, 14900, 6.1, 393450, 1962],
  ['direct', 'Industrial', 'Last-mile warehouse with 28-foot clear height', 'Dallas', 'TX', 14200000, null, 112000, 6.8, 965600, 2004],
  ['fsbo', 'Retail', 'Grocery-anchored strip center, 94% leased', 'Tampa', 'FL', 11750000, null, 68500, 7.2, 846000, 1996],
  ['broker', 'Multifamily', '148-unit garden community, value-add', 'Charlotte', 'NC', 27500000, 148, 131000, 5.4, 1485000, 1987],
  ['direct', 'Self-storage', '612-unit climate-controlled storage', 'Phoenix', 'AZ', 8900000, 612, 71000, 6.5, 578500, 2011],
  ['direct', 'Office', 'Medical office, single tenant, 9 years left', 'Columbus', 'OH', 5300000, null, 22400, 7.6, 402800, 2008],
  ['broker', 'Land / development', 'Entitled site for 210 apartments', 'Nashville', 'TN', 7200000, null, 96000, null, null, null],
  ['fsbo', 'Multifamily', '8-unit brownstone, family owned 40 years', 'Boston', 'MA', 4150000, 8, 7200, 5.1, 211650, 1899],
  ['direct', 'Hospitality', '96-key limited-service hotel off the interstate', 'Atlanta', 'GA', 10400000, 96, 52000, 9.1, 946400, 2001],
  ['broker', 'Single-family portfolio', '41 rental houses, one metro', 'Indianapolis', 'IN', 9650000, 41, 58000, 6.9, 665850, null],
  ['direct', 'Mixed-use', '6 apartments over a restaurant, long-term owner', 'Chicago', 'IL', 2950000, 7, 9800, 6.3, 185850, 1915],
  ['direct', 'Multifamily', '62-unit elevator building near the medical center', 'Los Angeles', 'CA', 21900000, 62, 54000, 4.9, 1073100, 1971],
  ['broker', 'Industrial', 'Three-building flex portfolio, 11 tenants', 'Denver', 'CO', 18300000, null, 164000, 6.6, 1207800, 1999],
];
const ins = q(`INSERT INTO listings (owner_id, status, deal_type, asset_type, title, city, state, address, price, units, sqft, cap_rate, noi, year_built,
  summary, details, is_portfolio, property_count, contact_name, contact_phone, contact_email, is_sample, featured, published_at)
  VALUES (?, 'live', ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?, datetime('now', ?))`);
rows.forEach((r, i) => {
  const portfolio = /portfolio/i.test(r[1] + r[2]) ? 1 : 0;
  ins.run(seller.id, r[0], r[1], r[2], r[3], r[4], `${100 + i * 7} Sample Street, ${r[3]}, ${r[4]}`, r[5], r[6], r[7], r[8], r[9], r[10],
    'Sample listing for testing only. The owner has not listed with a broker and will consider offers from qualified principals. In-place income with room to raise rents to market.',
    'Sample deal-room notes. Rent roll, trailing-12 operating statement and offering memorandum would appear in the documents list. Seller prefers a 30-day due diligence period and a 60-day close.',
    portfolio, portfolio ? (r[6] || 3) : null, 'Sample Seller', '(555) 010-0100', 'sample-seller@example.com', i < 2 ? 1 : 0, `-${i * 2} days`);
});
console.log(`Added ${rows.length} sample deals.`);
