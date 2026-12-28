'use strict';
// New York City property records, read live from the city's public data services and cached.
// Sources: NYC Open Data (Socrata) and the Department of City Planning address search.
const SODA = (process.env.NYC_SODA_BASE || 'https://data.cityofnewyork.us/resource').replace(/\/$/, '');
const GEO = (process.env.NYC_GEO_BASE || 'https://geosearch.planninglabs.nyc/v2').replace(/\/$/, '');
const TOKEN = process.env.NYC_APP_TOKEN || '';
const NYS = (process.env.NYS_SODA_BASE || 'https://data.ny.gov/resource').replace(/\/$/, '');
const DS = { companies: 'n9v6-gdp6', litigation: '59kj-x8nc', evictions: '6z8x-wfk4', liens: '9rz4-mjek', hpd: 'wvxf-dwi5', hpdreg: 'tesw-yqqr', hpdcontacts: 'feu5-w2e2', sales: 'usep-8jbt', pluto: '64uk-42ks', legals: '8h5j-fqxa', master: 'bnx9-e6tj', parties: '636b-3b5g', dob: '3h2n-5cm9', ecb: '6bgk-3dad', permits: 'ipu4-2q9a', filings: 'w9ak-ipjd', jobs: 'ic3t-wcy2', co: 'bs8b-p36w', refs: 'pwkr-dpni' };
const BORO = { 1: 'Manhattan', 2: 'Bronx', 3: 'Brooklyn', 4: 'Queens', 5: 'Staten Island' };
const BORO_CODE = { 1: 'MN', 2: 'BX', 3: 'BK', 4: 'QN', 5: 'SI' };

const RETRY_MS = Number(process.env.NYC_RETRY_MS || 500);
async function getOnce(url) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(url, { headers: TOKEN ? { 'X-App-Token': TOKEN } : {}, signal: ctl.signal });
    if (!r.ok) { const e = new Error(`The city data service answered ${r.status}`); e.retry = r.status === 429 || r.status >= 500; throw e; }
    return await r.json();
  } catch (e) { if (e.retry === undefined) e.retry = true; throw e; } finally { clearTimeout(timer); }
}
// A busy or briefly unreachable city service is tried up to three times before a section is reported as unavailable.
async function get(url) {
  for (let attempt = 0; ; attempt++) {
    try { return await getOnce(url); }
    catch (e) { if (!e.retry || attempt >= 2) throw e; await new Promise((r) => setTimeout(r, RETRY_MS * (attempt * 2 + 1))); }
  }
}
const soda = (ds, params) => get(`${SODA}/${ds}.json?${new URLSearchParams(params)}`);
const n = (v) => (v === undefined || v === null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const validBbl = (bbl) => /^[1-5]\d{9}$/.test(String(bbl));
const validBin = (bin) => /^[1-5]\d{6}$/.test(String(bin));
const splitBbl = (bbl) => ({ borough: String(bbl)[0], block: String(Number(String(bbl).slice(1, 6))), lot: String(Number(String(bbl).slice(6))) });
const inList = (ids) => `document_id in(${ids.map((i) => `'${String(i).replace(/[^A-Za-z0-9_]/g, '')}'`).join(',')})`;
// The city writes dates three ways: 20230620, 12/07/2020 and 2024-05-30T00:00:00. All are returned as 2024-05-30.
const dobDate = (v) => { const s = String(v || '').trim(); let m; if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}`; if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/))) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`; return s.slice(0, 10); };
const tidy = (v) => String(v || '').replace(/\s+/g, ' ').trim();
// The register writes N/A where a lot has no house number; show the street alone.
const streetAddr = (l) => tidy(`${/^(N\/?A|NONE|0+)$/i.test(tidy(l.street_number)) ? '' : l.street_number || ''} ${l.street_name || ''}`);

async function search(text) {
  const d = await get(`${GEO}/search?${new URLSearchParams({ text, size: '8' })}`);
  return (d.features || []).map((f) => {
    const p = f.properties || {}, pad = (p.addendum && p.addendum.pad) || {};
    const bin = String(pad.bin || '');
    return { label: String(p.label || p.name || '').slice(0, 200), borough: String(p.borough || '').slice(0, 40), zip: String(p.postalcode || '').slice(0, 10), bbl: String(pad.bbl || ''), bin: validBin(bin) ? bin : '', hood: String(p.neighbourhood || '').slice(0, 80) };
  }).filter((x) => validBbl(x.bbl));
}

// Address suggestions while someone types: the city's own address matcher, tuned for partial input.
async function suggest(text) {
  const d = await get(`${GEO}/autocomplete?${new URLSearchParams({ text, size: '7' })}`);
  return (d.features || []).map((f) => { const p = f.properties || {}, pad = (p.addendum && p.addendum.pad) || {}, bin = String(pad.bin || '');
    return { label: String(p.name || p.label || '').slice(0, 120), borough: String(p.borough || '').slice(0, 40), bbl: String(pad.bbl || ''), bin: validBin(bin) ? bin : '' }; }).filter((x) => validBbl(x.bbl)).slice(0, 6);
}
async function acris(bbl) {
  const legals = await soda(DS.legals, { ...splitBbl(bbl), $limit: '400' });
  const ids = [...new Set(legals.map((l) => l.document_id).filter(Boolean))].slice(0, 150);
  if (!ids.length) return [];
  const chunks = []; for (let i = 0; i < ids.length; i += 50) chunks.push(ids.slice(i, i + 50));
  const [masters, parties] = await Promise.all([
    Promise.all(chunks.map((c) => soda(DS.master, { $where: inList(c), $limit: '200' }))).then((a) => a.flat()),
    Promise.all(chunks.map((c) => soda(DS.parties, { $where: inList(c), $limit: '1000' }))).then((a) => a.flat()),
  ]);
  return masters.map((m) => {
    const ps = parties.filter((p) => p.document_id === m.document_id);
    const names = (t) => [...new Set(ps.filter((p) => String(p.party_type) === t).map((p) => p.name).filter(Boolean))];
    // the address each party gave on the recorded document
    const at = (t) => ps.filter((p) => String(p.party_type) === t && p.name).map((p) => ({ name: tidy(p.name), address: tidy([p.address_1, p.address_2, p.city, p.state, p.zip].filter(Boolean).join(', ')) }));
    return {
      id: m.document_id, type: m.doc_type || '', date: String(m.document_date || m.recorded_datetime || '').slice(0, 10),
      recorded: String(m.recorded_datetime || '').slice(0, 10), amount: n(m.document_amt), pct: n(m.percent_trans),
      party1: names('1'), party2: names('2'), party1_at: at('1'), party2_at: at('2'),
      url: `https://a836-acris.nyc.gov/DS/DocumentSearch/DocumentDetail?doc_id=${encodeURIComponent(m.document_id)}`,
    };
  }).sort((a, b) => (b.recorded || b.date).localeCompare(a.recorded || a.date));
}

// Housing violations and the owner registration on file with Housing Preservation and Development (residential buildings with three or more units).
async function hpdViolations(bbl) {
  const sp = splitBbl(bbl);
  const rows = await soda(DS.hpd, { boroid: sp.borough, block: sp.block, lot: sp.lot, $order: 'inspectiondate DESC', $limit: '300' });
  return rows.map((v) => ({ cls: tidy(v.class), date: dobDate(v.inspectiondate), open: /open/i.test(v.violationstatus || ''), status: tidy(v.currentstatus), apartment: tidy(v.apartment), description: tidy(v.novdescription).slice(0, 400) }));
}
async function hpdContacts(bbl) {
  const sp = splitBbl(bbl);
  const reg = (await soda(DS.hpdreg, { boroid: sp.borough, block: sp.block, lot: sp.lot, $order: 'lastregistrationdate DESC', $limit: '1' }))[0];
  if (!reg || !/^\d+$/.test(String(reg.registrationid || ''))) return { registered: null, expires: null, contacts: [] };
  const rows = await soda(DS.hpdcontacts, { registrationid: String(reg.registrationid), $limit: '40' });
  const ROLE = { CorporateOwner: 'Owner (company)', IndividualOwner: 'Owner', JointOwner: 'Owner', HeadOfficer: 'Head officer', Officer: 'Officer', Shareholder: 'Shareholder', Agent: 'Managing agent', SiteManager: 'Site manager', Lessee: 'Lessee' };
  return { registered: dobDate(reg.lastregistrationdate), expires: dobDate(reg.registrationenddate),
    contacts: rows.map((c) => ({ role: ROLE[c.type] || tidy(c.type), name: tidy(c.corporationname) || tidy(`${c.firstname || ''} ${c.lastname || ''}`), title: tidy(c.title),
      house: tidy(c.businesshousenumber), street: tidy(c.businessstreetname), zip: tidy(c.businesszip).slice(0, 5), address: tidy([c.businesshousenumber, c.businessstreetname, c.businessapartment && `Unit ${c.businessapartment}`].filter(Boolean).join(' ')), city: [tidy(c.businesscity), String(c.businessstate || '').trim().toUpperCase(), String(c.businesszip || '').trim().slice(0, 5)].filter(Boolean).join(', ') })).filter((c) => c.name) };
}
// Other buildings whose owner registration names the same business address: the usual way one owner's holdings are tied together when each sits in its own company.
async function sameOwnerBuildings(contacts, bbl) {
  const c = contacts.find((x) => /^(Head officer|Owner|Officer)/.test(x.role) && x.house && x.street && x.zip) || contacts.find((x) => x.house && x.street && x.zip);
  if (!c) return { address: '', buildings: [] };
  const q = (v) => String(v).replace(/'/g, "''");
  const rows = await soda(DS.hpdcontacts, { $select: 'registrationid', $where: `businesshousenumber='${q(c.house)}' AND upper(businessstreetname)='${q(c.street.toUpperCase())}' AND businesszip='${q(c.zip)}'`, $group: 'registrationid', $limit: '400' });
  const ids = rows.map((r) => String(r.registrationid)).filter((x) => /^\d+$/.test(x));
  const out = [];
  for (let i = 0; i < ids.length && out.length < 300; i += 80) {
    const regs = await soda(DS.hpdreg, { $select: 'boroid,block,lot,housenumber,streetname,boro,zip', $where: `registrationid in(${ids.slice(i, i + 80).join(',')})`, $limit: '200' });
    for (const r of regs) { const b = `${r.boroid}${String(r.block).padStart(5, '0')}${String(r.lot).padStart(4, '0')}`; if (validBbl(b) && b !== String(bbl) && !out.some((x) => x.bbl === b)) out.push({ bbl: b, address: tidy(`${r.housenumber || ''} ${r.streetname || ''}`), borough: tidy(r.boro) }); }
  }
  return { address: tidy(`${c.house} ${c.street}, ${c.zip}`), buildings: out.sort((a, b) => a.address.localeCompare(b.address)), more: ids.length >= 400 };
}
// Recent recorded sales of whole buildings of the same class in the same ZIP code (Department of Finance rolling sales).
async function comps(lot, bbl) {
  const zip = String(lot.zip || '').replace(/\D/g, '').slice(0, 5), letter = String(lot.bldgclass || '').slice(0, 1).toUpperCase();
  if (zip.length !== 5 || !/^[A-Z]$/.test(letter)) return [];
  const rows = await soda(DS.sales, { $where: `zip_code='${zip}' AND building_class_at_time_of like '${letter}%' AND sale_price > 100000`, $order: 'sale_date DESC', $limit: '200' });
  const sp = splitBbl(bbl), UNIT_SALES = /^(C6|C8|D0|D4|R|A8|H7)/; // co-op and condo unit sales are not building sales
  return rows.filter((r) => n(r.gross_square_feet) > 0 && !UNIT_SALES.test(r.building_class_at_time_of || '') && !(Number(r.block) === Number(sp.block) && Number(r.lot) === Number(sp.lot)))
    .slice(0, 12).map((r) => { const price = n(r.sale_price), sf = n(r.gross_square_feet), units = n(r.total_units);
      return { address: tidy(r.address), date: dobDate(r.sale_date), price, sf, units, cls: tidy(r.building_class_at_time_of), year: n(r.year_built), ppsf: sf ? Math.round(price / sf) : null, ppu: units ? Math.round(price / units) : null }; });
}

// New York Department of State record for a company that owns property: where it accepts legal papers, when it was formed, and any officer on file.
// The state does not publish members of a limited liability company, or anyone's phone number.
const isCompany = (name) => /\b(LLC|L\.L\.C|L L C|INC|CORP|CORPORATION|COMPANY|CO|LP|L\.P|LLP|LTD|ASSOCIATES|ASSOC|REALTY|HOLDINGS|PARTNERS|PARTNERSHIP|TRUST|FUND|HDFC)\b\.?/i.test(String(name || ''));
async function company(name) {
  const base = tidy(name).toUpperCase().replace(/'/g, ''); if (base.length < 3) return null;
  const forms = new Set([base, base.replace(/,? L\.?L\.?C\.?$/, ' LLC'), base.replace(/,? L\.?L\.?C\.?$/, ', LLC'), base.replace(/,? L\.?L\.?C\.?$/, ' L.L.C.'), base.replace(/,? L\.?L\.?C\.?$/, ', L.L.C.'), base.replace(/,? INC\.?$/, ' INC.'), base.replace(/,? INC\.?$/, ', INC.'), base.replace(/,? CORP\.?$/, ' CORP.')]);
  const rows = await get(`${NYS}/${DS.companies}.json?${new URLSearchParams({ $where: `current_entity_name in(${[...forms].map((f) => `'${f}'`).join(',')})`, $limit: '3' })}`);
  const c = rows[0]; if (!c) return null;
  const addr = (p) => tidy([c[`${p}_address_1`], c[`${p}_address_2`], c[`${p}_city`], c[`${p}_state`], c[`${p}_zip`]].filter(Boolean).join(', '));
  return { name: tidy(c.current_entity_name), dos_id: tidy(c.dos_id), formed: dobDate(c.initial_dos_filing_date), county: tidy(c.county), jurisdiction: tidy(c.jurisdiction), type: tidy(c.entity_type),
    process_name: tidy(c.dos_process_name), process_address: addr('dos_process'), officer: tidy(c.ceo_name), officer_address: addr('ceo'), agent: tidy(c.registered_agent_name), agent_address: addr('registered_agent') };
}
// Most active lenders, buyers and sellers: built from the largest mortgages and deeds recorded in the city's register over the last 12 months.
async function rankings({ min = 5000000, max_docs = 1500 } = {}) {
  const since = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10), out = { v: 7, built_at: new Date().toISOString(), since, min };
  const clean = (s) => tidy(s).toUpperCase().replace(/[.,]/g, '').replace(/\s+/g, ' ');
  const SKIP = /MORTGAGE ELECTRONIC REGISTRATION|^MERS\b/;
  const viaOf = new Map(), coOf = (p) => { const v = clean(((`${p.address_1 || ''} ${p.address_2 || ''}`).match(/C\/O[:.]?\s*([A-Z0-9&'. -]{4,60}?)(?=\s+\d|\s*$|,)/i) || [])[1] || '').replace(/^(THE|ATTN)\s+/, ''); return v.length > 3 && isEntity(v) && !isAdviser(v) ? v : ''; };
  for (const [type, roles] of [['MTGE', { lenders: '2' }], ['DEED', { buyers: '2', sellers: '1' }]]) {
    const docs = await soda(DS.master, { $select: 'document_id,document_amt,recorded_datetime', $where: `doc_type='${type}' AND document_amt >= ${Number(min)} AND recorded_datetime > '${since}'`, $order: 'recorded_datetime DESC', $limit: String(max_docs) });
    const byId = new Map(docs.map((d) => [d.document_id, d])), ids = [...byId.keys()], parties = [];
    for (let i = 0; i < ids.length; i += 50) parties.push(...await soda(DS.parties, { $select: 'document_id,party_type,name,address_1,address_2', $where: inList(ids.slice(i, i + 50)), $limit: '1000' }));
    // a company that named its parent on any document (often the mortgage, not the deed) carries that parent everywhere
    for (const p of parties) { const v = coOf(p); if (v && p.name && !(type === 'MTGE' && String(p.party_type) === '2')) viaOf.set(clean(p.name), v); }
    for (const [key, pt] of Object.entries(roles)) {
      const agg = new Map(), seen = new Set();
      for (const p of parties) { if (String(p.party_type) !== pt || !p.name) continue; const llc = clean(p.name);
        // A deed names the company formed for the purchase. Where that company gave a larger firm as its contact (c/o), the deal is counted for that firm.
        const via = key === 'lenders' ? '' : (coOf(p) || viaOf.get(llc) || '');
        const name = via && via !== llc ? via : llc, k = `${p.document_id}|${name}`; if (SKIP.test(name) || seen.has(k)) continue; seen.add(k);
        const d = byId.get(p.document_id), a = agg.get(name) || { name, count: 0, volume: 0, last: '', through: [] }; if (name !== llc && !a.through.includes(llc) && a.through.length < 4) a.through.push(llc); a.count++; a.volume += n(d.document_amt) || 0; const when = dobDate(d.recorded_datetime); if (when > a.last) a.last = when; agg.set(name, a); }
      out[key] = [...agg.values()].sort((a, b) => b.volume - a.volume).slice(0, 50);
    }
    out[`${type.toLowerCase()}_docs`] = docs.length; out[`${type.toLowerCase()}_from`] = docs.length ? dobDate(docs[docs.length - 1].recorded_datetime) : since;
  }
  return out;
}

// Building sales recorded in the last few days, for the news page. One row per deed that covers a single whole lot.
// Left out: partial interests, deeds covering several lots or a condo unit, and deeds where the same name is on both sides.
const CLASS_NAMES = { A: 'one-family house', B: 'two-family house', C: 'walk-up apartment building', D: 'elevator apartment building', E: 'warehouse', F: 'industrial building', G: 'garage', H: 'hotel', I: 'health facility', K: 'retail building', L: 'loft building', M: 'house of worship', O: 'office building', S: 'mixed-use building', V: 'development site', W: 'school building' };
const classLabel = (c) => CLASS_NAMES[String(c || '').charAt(0).toUpperCase()] || 'property';
// A "c/o" on a deed is often the party's lawyer, accountant, title company or registered agent, not its owner. Those are never treated as the firm behind a company.
const isAdviser = (v) => { const t = String(v || '').toUpperCase();
  return /\b(LLP|L\.L\.P|PLLC|P\.L\.L\.C|P\.C|PC|ESQS?|ESQUIRE|LAW|ATTORNEYS?|COUNSEL|COUNSELL?ORS?|CPAS?|ACCOUNTANTS?|ACCOUNTING|TITLE|ABSTRACT|ESCROW|REGISTERED AGENTS?|CORPORATION SERVICE|CT CORPORATION|COGENCY|INCORP\w*|COHNREZNICK|MARCUM|EISNERAMPER|KPMG|DELOITTE|ERNST|PRICEWATERHOUSE\w*|BERDON|ANCHIN)\b/.test(t)
    || (/\s&\s/.test(t) && !/\b(REALTY|REAL ESTATE|PROPERT\w*|DEVELOP\w*|HOLDINGS?|CAPITAL|PARTNERS|EQUIT\w*|INVEST\w*|MANAGEMENT|MGMT|GROUP|FUNDS?|COMPAN\w*|CO|ASSOCIATES|LLC|INC|CORP|TRUST|HOUSING|L\+M)\b/.test(t)); };
const personName = (v) => {
  // Deeds list a person as "LAST, FIRST", sometimes with a title or a court role mixed in ("GUTIERREZ, ESQ., AS REFEREE, RICHARD M.").
  let t = tidy(v); const role = (t.match(/\bAS\s+(REFEREE|TRUSTEE|EXECUTOR|EXECUTRIX|ADMINISTRATOR|ADMINISTRATRIX|RECEIVER)\b/i) || [])[1];
  t = tidy(t.replace(/,?\s*\bAS\s+(REFEREE|TRUSTEE|EXECUTOR|EXECUTRIX|ADMINISTRATOR|ADMINISTRATRIX|RECEIVER)\b/ig, '').replace(/,?\s*\bESQ(UIRE)?\b\.?/ig, '').replace(/\s*,\s*(,\s*)+/g, ', ').replace(/^[,\s]+|[,\s]+$/g, ''));
  const m = t.match(/^([^,]+),\s*(.+)$/), n = m ? tidy(`${m[2]} ${m[1]}`) : t;
  return role ? `${n} (${role.toLowerCase()})` : n;
};
const isEntity = (name) => !/\b(FAMILY|REVOCABLE|IRREVOCABLE|LIVING|TESTAMENTARY|ESTATE OF|AS TRUSTEE|TRUSTEE)\b/i.test(String(name || '')) && (isCompany(name) || /\b(BANK|PROPERTIES|EQUITIES|GROUP|MANAGEMENT|DEVELOPMENT|CAPITAL|VENTURES|ESTATES|CHURCH|AUTHORITY|ASSOCIATION|INCORPORATED|CITY OF NEW YORK)\b/i.test(String(name || '')));
// The city refreshes its deed file about once a month, so the window is wide and deeds already written up are passed in as `skip`.
async function recentSales({ min = 2000000, days = 50, limit = 30, skip = new Set() } = {}) {
  const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  const clean = (s) => tidy(s).toUpperCase().replace(/[.,]/g, '').replace(/\s+/g, ' ');
  const picked = [];
  // The register is read a page at a time, newest first, until enough new sales are found or the window is exhausted, so a large
  // monthly release is worked through to its end instead of stopping at its newest few hundred deeds.
  for (let offset = 0; offset < 4200 && picked.length < limit; offset += 600) {
    const page = await soda(DS.master, { $select: 'document_id,doc_type,document_amt,document_date,recorded_datetime,percent_trans', $where: `doc_type='DEED' AND document_amt >= ${Number(min)} AND recorded_datetime > '${since}'`, $order: 'recorded_datetime DESC, document_id', $limit: '600', $offset: String(offset) });
    const docs = page.filter((d) => { const p = n(d.percent_trans); return !skip.has(d.document_id) && (!d.doc_type || d.doc_type === 'DEED') && (n(d.document_amt) || 0) >= min && (p === null || p === 0 || p >= 100); });
    for (let i = 0; i < docs.length && picked.length < limit; i += 40) {
      const part = docs.slice(i, i + 40), ids = part.map((d) => d.document_id);
      const [legals, parties] = await Promise.all([
        soda(DS.legals, { $select: 'document_id,borough,block,lot,street_number,street_name,unit', $where: inList(ids), $limit: '2000' }),
        soda(DS.parties, { $select: 'document_id,party_type,name', $where: inList(ids), $limit: '2000' }),
      ]);
      for (const d of part) {
        const ls = legals.filter((l) => l.document_id === d.document_id), lots = new Set(ls.map((l) => `${l.borough}-${l.block}-${l.lot}`));
        // Whole buildings only: one lot, or several lots sold together as a portfolio. Condo and co-op units are left out.
        if (!lots.size || lots.size > 60 || ls.some((l) => tidy(l.unit))) continue;
        const l = ls.find((y) => streetAddr(y)) || ls[0], bbl = `${l.borough}${String(l.block).padStart(5, '0')}${String(l.lot).padStart(4, '0')}`;
        if (!validBbl(bbl) || picked.some((p) => p.bbl === bbl)) continue;
        const names = (t) => [...new Set(parties.filter((p) => p.document_id === d.document_id && String(p.party_type) === t && p.name).map((p) => clean(p.name)))];
        const sellers = names('1'), buyers = names('2');
        if (!buyers.length || !sellers.length || buyers.some((b) => sellers.includes(b))) continue;
        picked.push({ doc_id: d.document_id, bbl, lots: lots.size, borough: BORO[l.borough] || '', address: streetAddr(l), price: n(d.document_amt), date: dobDate(d.document_date || d.recorded_datetime), recorded: dobDate(d.recorded_datetime), buyers, sellers });
        if (picked.length >= limit) break;
      }
    }
    if (page.length < 600) break;
  }
  if (!picked.length) return [];
  const pluto = await plutoLots(picked.map((p) => p.bbl), 'bbl,address,bldgclass,unitstotal,bldgarea,yearbuilt').catch(() => new Map());
  for (const p of picked) {
    const lot = pluto.get(p.bbl) || {};
    if (!p.address && lot.address) p.address = tidy(lot.address);
    p.house = /^[AB]/i.test(lot.bldgclass || '');
    Object.assign(p, { type: classLabel(lot.bldgclass), units: n(lot.unitstotal), sqft: n(lot.bldgarea), year: n(lot.yearbuilt) });
    if (p.lots > 1) continue; // a portfolio has no single earlier price
    try {
      const prior = (await acris(p.bbl)).find((x) => x.type === 'DEED' && x.id !== p.doc_id && (x.amount || 0) >= 100000 && (x.pct === null || x.pct === 0 || x.pct >= 100) && (x.recorded || x.date) < p.recorded);
      if (prior) p.prior = { price: prior.amount, year: Number(String(prior.date || prior.recorded).slice(0, 4)) || null };
    } catch { /* the article simply leaves the earlier sale out */ }
  }
  return picked.filter((p) => p.address && (!p.house || p.lots > 1)); // one- and two-family houses are not news
}

// One page of the register for the site's own store: deeds, mortgages and the documents that travel with them (consolidations,
// spreaders, assumptions, memoranda of lease, air-rights transfers), $2M and up, oldest first. Each document comes back with its
// lots and its parties so it can be kept whole. Condo and co-op units are marked, not dropped, so the store stays a true copy.
const STORE_TYPES = ['DEED', 'MTGE', 'AGMT', 'M&CON', 'SPRD', 'CMTG', 'ASPM', 'MLEA', 'LEAS', 'ASSTO', 'DEVR', 'DEEDO'];
async function storePage({ since, until = '', types = STORE_TYPES, offset = 0, limit = 200, min = 2000000, order = 'recorded_datetime, document_id' } = {}) {
  const docs = await soda(DS.master, { $select: 'document_id,doc_type,document_amt,document_date,recorded_datetime,percent_trans', $where: `doc_type in (${types.map((t) => `'${t}'`).join(',')}) AND document_amt >= ${Number(min)} AND recorded_datetime > '${since}'${until ? ` AND recorded_datetime < '${until}'` : ''}`, $order: order, $limit: String(limit), $offset: String(offset) });
  const ids = docs.map((d) => d.document_id), legals = [], parties = [];
  for (let i = 0; i < ids.length; i += 40) {
    const [l, p] = await Promise.all([
      soda(DS.legals, { $select: 'document_id,borough,block,lot,street_number,street_name,unit', $where: inList(ids.slice(i, i + 40)), $limit: '3000' }),
      soda(DS.parties, { $select: 'document_id,party_type,name,address_1,address_2,city,state,zip', $where: inList(ids.slice(i, i + 40)), $limit: '3000' }),
    ]);
    legals.push(...l); parties.push(...p);
  }
  const rows = docs.map((d) => {
    const ls = legals.filter((l) => l.document_id === d.document_id), lots = [...new Set(ls.map((l) => `${l.borough}${String(l.block).padStart(5, '0')}${String(l.lot).padStart(4, '0')}`))].filter(validBbl);
    const lead = ls.find((y) => streetAddr(y)) || ls[0] || {}, bbl = lead.borough ? `${lead.borough}${String(lead.block).padStart(5, '0')}${String(lead.lot).padStart(4, '0')}` : '';
    return { id: d.document_id, type: d.doc_type, amount: n(d.document_amt) || 0, date: dobDate(d.document_date || d.recorded_datetime), recorded: dobDate(d.recorded_datetime), pct: n(d.percent_trans),
      unit: ls.some((l) => tidy(l.unit) || (Number(l.lot) >= 1001 && Number(l.lot) <= 6999)) ? 1 : 0, lots, bbl: validBbl(bbl) ? bbl : (lots[0] || ''), address: streetAddr(lead), borough: BORO[lead.borough] || '',
      parties: parties.filter((p) => p.document_id === d.document_id && p.name).map((p) => ({ side: Number(p.party_type) || 0, name: tidy(p.name).toUpperCase(), address: tidy([p.address_1, p.address_2, p.city, p.state, p.zip].filter(Boolean).join(', ')) })) };
  });
  const pluto = await plutoLots(rows.filter((r) => !r.unit).map((r) => r.bbl).filter(Boolean), 'bbl,address,bldgclass,unitstotal,bldgarea').catch(() => new Map());
  for (const r of rows) { const lot = pluto.get(r.bbl) || {}; if (!r.address && lot.address) r.address = tidy(lot.address); r.cls = String(lot.bldgclass || ''); r.units = n(lot.unitstotal) || 0; r.sqft = n(lot.bldgarea) || 0; }
  return { rows, more: docs.length === limit };
}
// The latest deeds or mortgages recorded against whole buildings, newest first, for the transactions and loans lists.
// Left out: condo and co-op units, one- and two-family houses, partial interests, and deeds with the same name on both sides.
// Companies and institutions are named as recorded; private individuals are not named.
async function recentDocs(type, { min = 2000000, max_docs = 500, days = 150 } = {}) {
  const kind = type === 'MTGE' ? 'MTGE' : 'DEED', since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  const docs = (await soda(DS.master, { $select: 'document_id,doc_type,document_amt,document_date,recorded_datetime,percent_trans', $where: `doc_type='${kind}' AND document_amt >= ${Number(min)} AND recorded_datetime > '${since}'`, $order: 'recorded_datetime DESC', $limit: String(max_docs) }))
    .filter((d) => { const p = n(d.percent_trans); return (!d.doc_type || d.doc_type === kind) && (n(d.document_amt) || 0) >= min && (kind === 'MTGE' || p === null || p === 0 || p >= 100); });
  const ids = docs.map((d) => d.document_id), legals = [], parties = [], chunks = [];
  for (let i = 0; i < ids.length; i += 40) chunks.push(ids.slice(i, i + 40));
  for (let i = 0; i < chunks.length; i += 3) {
    const got = await Promise.all(chunks.slice(i, i + 3).flatMap((c) => [soda(DS.legals, { $select: 'document_id,borough,block,lot,street_number,street_name,unit', $where: inList(c), $limit: '1000' }), soda(DS.parties, { $select: 'document_id,party_type,name', $where: inList(c), $limit: '1000' })]));
    got.forEach((rows, k) => (k % 2 ? parties : legals).push(...rows));
  }
  const clean = (s) => tidy(s).toUpperCase().replace(/[.,]/g, '').replace(/\s+/g, ' '), SKIP = /MORTGAGE ELECTRONIC REGISTRATION|^MERS\b/, rows = [];
  for (const d of docs) {
    const ls = legals.filter((l) => l.document_id === d.document_id); if (!ls.length || ls.some((l) => tidy(l.unit) || (Number(l.lot) >= 1001 && Number(l.lot) <= 6999))) continue;
    const lots = [...new Set(ls.map((l) => `${l.borough}${String(l.block).padStart(5, '0')}${String(l.lot).padStart(4, '0')}`))], l = ls[0], bbl = validBbl(lots[0]) ? lots[0] : '';
    const names = (t) => [...new Set(parties.filter((p) => p.document_id === d.document_id && String(p.party_type) === t && p.name).map((p) => clean(p.name)))].filter((x) => !SKIP.test(x));
    const a = names('1'), b = names('2'); if (!a.length || !b.length || (kind === 'DEED' && b.some((x) => a.includes(x)))) continue;
    // Everyone on the document is named as recorded: companies first, then people (the register writes them surname first).
    const shown = (list) => { const cos = list.filter(isEntity), ppl = list.filter((x) => !isEntity(x)).map(personName); return { names: [...cos, ...ppl].slice(0, 3), people: ppl.length }; };
    rows.push({ doc_id: d.document_id, amount: n(d.document_amt), recorded: dobDate(d.recorded_datetime), date: dobDate(d.document_date || d.recorded_datetime), borough: BORO[l.borough] || '', address: streetAddr(l), bbl, lots: lots.length, from: shown(a), to: shown(b) });
  }
  const pluto = await plutoLots(rows.map((r) => r.bbl).filter(Boolean), 'bbl,address,bldgclass,unitstotal,bldgarea').catch(() => new Map());
  for (const r of rows) { const lot = pluto.get(r.bbl) || {}; if (!r.address && lot.address) r.address = tidy(lot.address); r.cls = String(lot.bldgclass || ''); r.type = r.lots > 1 ? 'portfolio' : classLabel(lot.bldgclass); r.units = r.lots > 1 ? null : n(lot.unitstotal); r.sqft = r.lots > 1 ? null : n(lot.bldgarea); }
  const kept = rows.filter((r) => r.address && !/^[ABR]/i.test(r.cls)).map(({ cls, ...r }) => r);
  return { v: 3, built_at: new Date().toISOString(), type: kind, min, from: kept.length ? kept[kept.length - 1].recorded : since, rows: kept };
}

// Plans newly filed with the Department of Buildings: new buildings, full demolitions and conversions that change a building's use or size.
// Only first filings count (the number ends -I1), and one- and two-family houses, garages and small jobs are left out.
async function recentFilings({ days = 12, limit = 15, skip = new Set() } = {}) {
  const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  const rows = await soda(DS.filings, { $select: 'job_filing_number,filing_status,filing_date,house_no,street_name,borough,bbl,job_type,initial_cost,total_construction_floor_area,building_type,existing_stories,existing_dwelling_units,proposed_no_of_stories,proposed_dwelling_units,owner_s_business_name,owner_type,job_description',
    $where: `job_type in('New Building','Full Demolition','ALT-CO - New Building with Existing Elements to Remain','Alteration CO') AND filing_date > '${since}' AND job_filing_number like '%-I1'`, $order: 'filing_date DESC', $limit: '800' });
  const out = [];
  for (const r of rows) {
    const id = tidy(r.job_filing_number), house = /^[123] family$/i.test(tidy(r.building_type)), units = n(r.proposed_dwelling_units) || 0, was = n(r.existing_dwelling_units) || 0, area = n(r.total_construction_floor_area) || 0, cost = n(r.initial_cost) || 0;
    if (!id || skip.has(id) || house || /withdrawn/i.test(r.filing_status || '') || !tidy(r.house_no) || !tidy(r.street_name)) continue;
    const kind = /demolition/i.test(r.job_type) ? 'demolition' : /new building/i.test(r.job_type) ? 'new' : 'conversion';
    if (kind === 'new' && units < 4 && area < 10000) continue;
    if (kind === 'demolition' && was < 3 && (n(r.existing_stories) || 0) < 3) continue;
    if (kind === 'conversion' && Math.abs(units - was) < 4 && cost < 5000000) continue;
    const co = tidy(r.owner_s_business_name), named = co.length > 3 && !/^(not applicable|n\/?a|none)$/i.test(co) && isEntity(co.toUpperCase()); const pers = tidy(`${r.owner_first_name || ''} ${r.owner_last_name || ''}`); // a company is named as filed; a person is not
    const bblKey = validBbl(r.bbl) ? `${kind}:${r.bbl}` : ''; if (kind === 'demolition' && bblKey) { if (skip.has(bblKey)) continue; skip.add(bblKey); } // one demolition story per lot
    out.push({ id, kind, borough: tidy(r.borough), address: tidy(`${r.house_no} ${r.street_name}`), bbl: validBbl(r.bbl) ? String(r.bbl) : '', filed: dobDate(r.filing_date), units, was, area: Math.round(area), cost, stories: n(r.proposed_no_of_stories), was_stories: n(r.existing_stories), owner: named ? co : (pers.length > 3 && !/^(n\/?a|none)/i.test(pers) ? pers : ''), owner_signer: named && pers.length > 3 ? pers : '', description: tidy(r.job_description).slice(0, 220) });
    if (out.length >= limit) break;
  }
  return out;
}
async function property(bbl, bin) {
  const part = async (fn) => { try { return { ok: true, rows: await fn() }; } catch (e) { return { ok: false, error: e.message, rows: [] }; } };
  // A report opened from a list has no building number; the permit file knows it for most buildings.
  if (!validBin(bin)) { try { const hit = (await soda(DS.permits, { bbl: String(bbl), $select: 'bin__', $limit: '1' }))[0]; if (hit && validBin(hit.bin__)) bin = String(hit.bin__); } catch { /* the report still loads without it */ } }
  const hasBin = validBin(bin), spj = splitBbl(bbl);
  const jobs = await part(() => soda(DS.jobs, { $select: 'owner_s_first_name,owner_s_last_name,owner_s_business_name,latest_action_date', $where: `borough='${(BORO[String(bbl)[0]] || '').toUpperCase()}' AND block='${String(spj.block).padStart(5, '0')}' AND lot='${String(spj.lot).padStart(5, '0')}'`, $order: 'job__ DESC', $limit: '60' }));
  const [pluto, docs, dob, ecb, permits, hpd, owners] = await Promise.all([
    part(() => soda(DS.pluto, { bbl: String(bbl), $limit: '1' })),
    part(() => acris(bbl)),
    part(() => (hasBin ? soda(DS.dob, { bin: String(bin), $order: 'issue_date DESC', $limit: '100' }) : [])),
    part(() => (hasBin ? soda(DS.ecb, { bin: String(bin), $order: 'issue_date DESC', $limit: '100' }) : [])),
    part(() => soda(DS.permits, hasBin ? { bin__: String(bin), $order: 'job__ DESC', $limit: '50' } : { bbl: String(bbl), $order: 'job__ DESC', $limit: '50' })),
    part(() => hpdViolations(bbl)), part(() => hpdContacts(bbl).then((r) => [r])),
  ]);
  const [lit, evi] = await Promise.all([part(() => soda(DS.litigation, { bbl: String(bbl), $order: 'caseopendate DESC', $limit: '50' })), part(() => soda(DS.evictions, { bbl: String(bbl), $order: 'executed_date DESC', $limit: '100' }))]);
  const liens = await part(() => soda(DS.liens, { ...splitBbl(bbl), $order: 'month DESC', $limit: '20' }));
  // Keep only violation and permit rows that belong to this lot, in case the building number passed in is for another lot.
  const sp = splitBbl(bbl), same = (r) => (r.block === undefined || r.lot === undefined) || (Number(r.block) === Number(sp.block) && Number(r.lot) === Number(sp.lot));
  for (const part of [dob, ecb, permits]) part.rows = part.rows.filter(same);
  const p = pluto.rows[0] || null;
  let lot = null;
  if (p) {
    const far = Math.max(n(p.residfar) || 0, n(p.commfar) || 0, n(p.facilfar) || 0), lotarea = n(p.lotarea), bldgarea = n(p.bldgarea);
    lot = {
      address: p.address || '', borough: BORO[String(bbl)[0]], zip: p.zipcode || '', owner: p.ownername || '', bldgclass: p.bldgclass || '',
      landuse: p.landuse || '', yearbuilt: n(p.yearbuilt), yearalter: n(p.yearalter1) || n(p.yearalter2), floors: n(p.numfloors),
      units_res: n(p.unitsres), units_total: n(p.unitstotal), lotarea, bldgarea, builtfar: n(p.builtfar), residfar: n(p.residfar),
      commfar: n(p.commfar), facilfar: n(p.facilfar), zoning: [p.zonedist1, p.zonedist2].filter(Boolean).join(', '), overlay: p.overlay1 || '',
      histdist: p.histdist || '', landmark: p.landmark || '', assess_total: n(p.assesstot), assess_land: n(p.assessland),
      community_district: p.cd || '', council: p.council || '', school_district: p.schooldist || '', precinct: p.policeprct || '', lat: n(p.latitude), lng: n(p.longitude),
      flood_2007: String(p.firm07_flag || '') === '1', flood_2015: String(p.pfirm15_flag || '') === '1',
      max_far: far || null, unused_sf: far && lotarea ? Math.max(0, Math.round(far * lotarea - (bldgarea || 0))) : null,
    };
  }
  const sold = lot ? await part(() => comps(lot, bbl)) : { ok: true, rows: [] };
  const ent = lot && isCompany(lot.owner) ? await part(() => company(lot.owner).then((c) => (c ? [c] : []))) : { ok: true, rows: [] };
  const reg = owners.rows[0] || { registered: null, expires: null, contacts: [] };
  const deeds = docs.rows.filter((d) => /^DEED/.test(d.type));
  const sale = deeds.find((d) => (d.amount || 0) > 0) || null;
  // Public-record facts that often go with an owner under pressure. Each is a fact from the report, not a judgment about the owner.
  const signals = [], lienRows = liens.rows.map((r) => ({ date: dobDate(r.month), cycle: tidy(r.cycle), water_only: /yes/i.test(r.water_debt_only || '') }));
  const openC = hpd.rows.filter((v) => v.open && v.cls === 'C').length, ecbDue = ecb.rows.reduce((t, v) => t + (n(v.balance_due) || 0), 0), dobActive = dob.rows.filter((v) => /ACTIVE/i.test(v.violation_category || '')).length;
  const held = deeds[0] && deeds[0].date ? Math.floor((Date.now() - new Date(`${deeds[0].date}T00:00:00Z`)) / 31557600000) : null;
  if (lienRows[0]) signals.push({ label: 'On a city tax lien sale list', detail: `${lienRows[0].cycle || 'Listed'}, ${lienRows[0].date}${lienRows[0].water_only ? ' (water and sewer debt only)' : ''}. Appearing on a list means unpaid property tax or water charges at that date; many owners pay before the sale.` });
  if (openC) signals.push({ label: `${openC} open class C housing ${openC === 1 ? 'violation' : 'violations'}`, detail: 'Class C is the city\'s "immediately hazardous" grade.' });
  if (ecbDue > 0) signals.push({ label: `$${Math.round(ecbDue).toLocaleString('en-US')} in unpaid Environmental Control Board penalties`, detail: 'The sum of the balance due on the violations listed below.' });
  if (dobActive >= 3) signals.push({ label: `${dobActive} active Buildings Department violations`, detail: 'Counted from the violations listed below whose status is active.' });
  if (held !== null && held >= 20) signals.push({ label: `Same owner for ${held} years`, detail: `Counted from the last recorded deed, ${deeds[0].date}. Long-held buildings often carry low debt and a low tax basis.` });
  const litigation = lit.rows.map((c) => ({ type: tidy(c.casetype), opened: dobDate(c.caseopendate), status: tidy(c.casestatus), judgement: /yes/i.test(c.casejudgement || ''), respondent: tidy(c.respondent) }));
  const evictions = evi.rows.map((e) => ({ date: dobDate(e.executed_date), kind: tidy(e.residential_commercial_ind), unit: tidy(e.eviction_apt_num) }));
  const openLit = litigation.filter((c) => /open|pending/i.test(c.status)).length, recentEv = evictions.filter((e) => e.date > new Date(Date.now() - 3 * 31557600000).toISOString().slice(0, 10)).length;
  if (openLit) signals.push({ label: `${openLit} open housing court ${openLit === 1 ? 'case' : 'cases'} brought by the city`, detail: 'Cases filed by Housing Preservation and Development against the owner, listed below.' });
  if (recentEv >= 3) signals.push({ label: `${recentEv} marshal evictions in the last three years`, detail: 'Evictions carried out by city marshals at this lot, listed below.' });
  if (lot && (lot.units_res || 0) >= 3 && owners.ok && !reg.contacts.length) signals.push({ label: 'No current owner registration', detail: 'Residential buildings with three or more units must register with Housing Preservation and Development each year.' });
  // A rough 0-100 score of how many public-record signs of a possible sale this lot shows. It adds up facts; it does not predict anything.
  const loans = docs.rows.filter((d) => d.type === 'MTGE' && (d.amount || 0) > 0), loanAge = loans[0] && (loans[0].recorded || loans[0].date) ? Math.floor((Date.now() - new Date(`${loans[0].recorded || loans[0].date}T00:00:00Z`)) / 31557600000) : null;
  const pts = [];
  if (lienRows[0]) pts.push([25, 'On a city tax lien sale list']);
  if (held !== null && held >= 20) pts.push([15, `Held ${held} years`]); else if (held !== null && held >= 10) pts.push([8, `Held ${held} years`]);
  if (loanAge !== null && loanAge >= 8) pts.push([15, `Last mortgage recorded ${loanAge} years ago; many commercial loans run 5 to 10 years, so it may be near its end. The city does not record maturity dates.`]);
  if (openC >= 5) pts.push([10, `${openC} open class C housing violations`]); else if (openC >= 1) pts.push([5, `${openC} open class C housing ${openC === 1 ? 'violation' : 'violations'}`]);
  if (ecbDue >= 10000) pts.push([8, 'Unpaid Environmental Control Board penalties']);
  if (openLit) pts.push([10, 'Open housing court case brought by the city']);
  if (recentEv >= 3) pts.push([5, 'Several recent marshal evictions']);
  if (lot && lot.owner && !isCompany(lot.owner) && held !== null && held >= 15) pts.push([5, 'Owned in a personal name for many years']);
  if (lot && (lot.units_res || 0) >= 3 && owners.ok && !reg.contacts.length) pts.push([5, 'No current owner registration']);
  const score = Math.min(100, pts.reduce((t, p) => t + p[0], 0));
  // Everyone named in connection with this building in public filings, with the address and phone number they gave the agency.
  const people = [], addPerson = (name, role, source, address, phone, date) => { name = tidy(name); if (name.length < 2 || /^(N\/?A|NONE|NOT APPLICABLE)$/i.test(name)) return; const digits = String(phone || '').replace(/\D/g, ''); people.push({ name, role, source, address: tidy(address), phone: digits.length === 10 && !/^(\d)\1{9}$/.test(digits) ? `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}` : '', date: date || '' }); };
  if (sale) for (const x of sale.party2_at || []) addPerson(x.name, 'Buyer on the last deed', 'City register', x.address, '', sale.date);
  if (loans[0]) for (const x of loans[0].party1_at || []) addPerson(x.name, 'Borrower on the latest mortgage', 'City register', x.address, '', loans[0].date);
  for (const c of reg.contacts) addPerson(c.name, c.role + (c.title && c.title.toLowerCase() !== c.role.toLowerCase() ? `, ${c.title.toLowerCase()}` : ''), 'Housing registration', [c.address, c.city].filter(Boolean).join(', '), '', reg.registered);
  for (const v of permits.rows) { const who = tidy(`${v.owner_s_first_name || ''} ${v.owner_s_last_name || ''}`), co = tidy(v.owner_s_business_name), addr = [tidy(`${v.owner_s_house__ || ''} ${v.owner_s_house_street_name || ''}`), tidy(v.city), tidy(v.state), tidy(v.owner_s_zip_code)].filter(Boolean).join(', ');
    if (who) addPerson(who, co && !/^(N\/?A|NONE)$/i.test(co) ? `Owner on a building permit, for ${co}` : 'Owner on a building permit', 'Buildings Department', addr, v.owner_s_phone__, dobDate(v.issuance_date)); else if (co) addPerson(co, 'Owner on a building permit', 'Buildings Department', addr, v.owner_s_phone__, dobDate(v.issuance_date)); }
  for (const v of jobs.rows) { const who = tidy(`${v.owner_s_first_name || ''} ${v.owner_s_last_name || ''}`), co = tidy(v.owner_s_business_name), okCo = co && !/^(N\/?A|NONE|NOT APPLICABLE|OWNER)$/i.test(co);
    if (who) addPerson(who, okCo ? `Owner on a building application, for ${co}` : 'Owner on a building application', 'Buildings Department', '', '', dobDate(v.latest_action_date)); else if (okCo) addPerson(co, 'Owner on a building application', 'Buildings Department', '', '', dobDate(v.latest_action_date)); }
  if (ent.rows[0]) { const e = ent.rows[0]; if (e.officer) addPerson(e.officer, 'Chief executive on the state record', 'Department of State', e.officer_address, '', ''); if (e.process_name) addPerson(e.process_name, 'Receives legal papers for the company', 'Department of State', e.process_address, '', ''); if (e.agent) addPerson(e.agent, 'Registered agent', 'Department of State', e.agent_address, '', ''); }
  // one line per name and role; the newest filing wins, and a phone number found on any filing is kept
  const merged = new Map();
  for (const x of people) { const k = `${x.name.toUpperCase()}|${x.source}`, old = merged.get(k); if (!old) merged.set(k, { ...x }); else { if (x.date > old.date) Object.assign(old, { role: x.role, address: x.address || old.address, date: x.date }); if (!old.phone && x.phone) old.phone = x.phone; if (!old.address && x.address) old.address = x.address; } }
  const portfolio = reg.contacts.length ? await part(() => sameOwnerBuildings(reg.contacts, bbl).then((r) => [r])) : { ok: true, rows: [] };
  const motivation = { score, level: score >= 50 ? 'High' : score >= 25 ? 'Moderate' : 'Low', reasons: pts.map(([points, text]) => ({ points, text })) };
  return {
    signals, liens: lienRows, litigation, evictions, owner_company: ent.rows[0] || null, owner_is_company: !!(lot && isCompany(lot.owner)),
    bbl: String(bbl), bin: hasBin ? String(bin) : '', ...splitBbl(bbl), borough_name: BORO[String(bbl)[0]], fetched_at: new Date().toISOString(),
    lot, sources: { lot: pluto.ok, documents: docs.ok, dob: dob.ok, ecb: ecb.ok, permits: permits.ok, hpd: hpd.ok, owners: owners.ok, comps: sold.ok, liens: liens.ok, litigation: lit.ok, evictions: evi.ok, company: ent.ok },
    hpd: hpd.rows.slice(0, 100), hpd_open: { A: 0, B: 0, C: 0, I: 0, ...hpd.rows.filter((v) => v.open).reduce((a, v) => ({ ...a, [v.cls]: (a[v.cls] || 0) + 1 }), {}) }, hpd_total: hpd.rows.length,
    registration: reg, comps: sold.rows, people: [...merged.values()], portfolio: portfolio.rows[0] || null,
    last_sale: sale && { date: sale.date, amount: sale.amount, buyer: sale.party2, seller: sale.party1 },
    last_deed: deeds[0] ? { date: deeds[0].date, buyer: deeds[0].party2 } : null,
    deeds, mortgages: docs.rows.filter((d) => ['MTGE', 'AGMT', 'ASST', 'SAT', 'CORRM', 'M&CON', 'SPRD'].includes(d.type)),
    other_docs: docs.rows.filter((d) => !/^DEED/.test(d.type) && !['MTGE', 'AGMT', 'ASST', 'SAT', 'CORRM', 'M&CON', 'SPRD'].includes(d.type)).slice(0, 40),
    dob: dob.rows.map((v) => ({ number: v.violation_number || v.number || '', date: dobDate(v.issue_date), type: tidy(v.violation_type), category: tidy(v.violation_category), description: tidy(v.description) })),
    ecb: ecb.rows.map((v) => ({ number: v.ecb_violation_number || '', date: dobDate(v.issue_date), status: v.ecb_violation_status || '', severity: v.severity || '', description: v.violation_description || '', penalty: n(v.penality_imposed), balance: n(v.balance_due), respondent: v.respondent_name || '' })),
    permits: permits.rows.map((v) => ({ job: v.job__ || '', type: v.job_type || '', work: v.work_type || '', status: v.permit_status || '', issued: dobDate(v.issuance_date), expires: dobDate(v.expiration_date), permittee: tidy(v.permittee_s_business_name) })).sort((a, b) => b.issued.localeCompare(a.issued)),
    has_bin: hasBin,
  };
}

// Lots built well under their permitted floor area. An estimate from the tax-lot file, not a zoning analysis.
// Lots for a list of tax-lot numbers. The lot table keeps the number as a number, so it is tried unquoted first.
async function plutoLots(bbls, select = 'bbl,address,ownername,bldgclass,unitsres,unitstotal,bldgarea,yearbuilt,zipcode,latitude,longitude') {
  const out = new Map(), ids = [...new Set(bbls.filter(validBbl))];
  for (let i = 0; i < ids.length; i += 80) {
    const part = ids.slice(i, i + 80); let rows;
    try { rows = await soda(DS.pluto, { $select: select, $where: `bbl in(${part.join(',')})`, $limit: '200' }); }
    catch { rows = await soda(DS.pluto, { $select: select, $where: `bbl in(${part.map((b) => `'${b}'`).join(',')})`, $limit: '200' }); }
    for (const r of rows) out.set(String(r.bbl || '').split('.')[0], r);
  }
  return out;
}
const GROUPS = { multifamily: ['C', 'D'], 'mixed-use': ['S'], retail: ['K'], office: ['O'], industrial: ['E', 'F', 'G'], hotel: ['H'], land: ['V'], 'small-residential': ['A', 'B'] };
const groupOf = (cls) => { const c = String(cls || '').charAt(0).toUpperCase(); return Object.keys(GROUPS).find((g) => GROUPS[g].includes(c)) || 'other'; };
const UNIT_CLASS = /^(C6|C8|D0|D4|R|A8|H7)/; // co-op and condo unit classes
const lotRow = (bbl, p = {}) => ({ bbl, address: tidy(p.address), owner: tidy(p.ownername), cls: tidy(p.bldgclass), type: classLabel(p.bldgclass), group: groupOf(p.bldgclass), units: n(p.unitstotal), sqft: n(p.bldgarea), year: n(p.yearbuilt), zip: tidy(p.zipcode), lat: n(p.latitude), lng: n(p.longitude) });

// Lots on the city's most recent tax lien sale list for a borough, larger buildings first. One- and two-family houses and condo units are left out.
async function distressed({ borough, limit = 200 }) {
  const rows = await soda(DS.liens, { borough: String(borough), $order: 'month DESC', $limit: '6000' });
  if (!rows.length) return { month: null, lots: [] };
  const month = rows[0].month, seen = new Map();
  for (const r of rows) { if (r.month !== month) continue; const bbl = `${borough}${String(r.block).padStart(5, '0')}${String(r.lot).padStart(4, '0')}`; if (validBbl(bbl) && !seen.has(bbl)) seen.set(bbl, r); }
  const lots = await plutoLots([...seen.keys()]);
  const out = [...seen.entries()].map(([bbl, r]) => ({ ...lotRow(bbl, lots.get(bbl)), cycle: tidy(r.cycle), water_only: /yes/i.test(r.water_debt_only || '') }))
    .filter((x) => x.address && !UNIT_CLASS.test(x.cls) && !['small-residential', 'other'].includes(x.group))
    .sort((a, b) => (b.sqft || 0) - (a.sqft || 0));
  return { month: dobDate(month), cycle: tidy(rows[0].cycle), total: out.length, lots: out.slice(0, limit) };
}

// Lenders ranked by the mortgages they have recorded on comparable property: same borough, same kind of building, same size of loan.
// The deed file's own borough column is not the property's borough, so the borough comes from each document's lot.
async function lenderMatch({ borough, group, min = 0, max = 0, months = 24, max_docs = 3000 }) {
  const since = new Date(Date.now() - months * 30.44 * 86400000).toISOString().slice(0, 10);
  const where = `doc_type='MTGE' AND document_amt >= ${Number(min) || 1}${Number(max) ? ` AND document_amt < ${Number(max)}` : ''} AND recorded_datetime > '${since}'`;
  const q1 = { $select: 'document_id,doc_type,document_amt,recorded_datetime', $order: 'recorded_datetime DESC', $limit: String(max_docs) };
  let docs = await soda(DS.master, { ...q1, $where: where });
  docs = docs.filter((d) => !d.doc_type || d.doc_type === 'MTGE');
  const byId = new Map(docs.map((d) => [d.document_id, d])), ids = [...byId.keys()], legals = [];
  for (let i = 0; i < ids.length; i += 100) legals.push(...await soda(DS.legals, { $select: 'document_id,borough,block,lot,street_number,street_name', $where: `${inList(ids.slice(i, i + 100))} AND borough='${Number(borough)}'`, $limit: '2000' }));
  const docLot = new Map();
  for (const l of legals) { if (String(l.borough) !== String(borough) || docLot.has(l.document_id)) continue; const bbl = `${l.borough}${String(l.block).padStart(5, '0')}${String(l.lot).padStart(4, '0')}`; if (validBbl(bbl)) docLot.set(l.document_id, { bbl, address: streetAddr(l) }); }
  const lots = await plutoLots([...new Set([...docLot.values()].map((x) => x.bbl))], 'bbl,bldgclass,address');
  const keep = [...docLot.entries()].filter(([, x]) => { const p = lots.get(x.bbl); return p && !UNIT_CLASS.test(p.bldgclass || '') && (!group || groupOf(p.bldgclass) === group); }).map(([id]) => id);
  const parties = [];
  for (let i = 0; i < keep.length; i += 100) parties.push(...await soda(DS.parties, { $select: 'document_id,party_type,name', $where: `${inList(keep.slice(i, i + 100))} AND party_type='2'`, $limit: '2000' }));
  const clean = (s) => tidy(s).toUpperCase().replace(/[.,]/g, '').replace(/\s+/g, ' '), agg = new Map(), seen = new Set();
  for (const p of parties) {
    if (String(p.party_type) !== '2' || !p.name) continue; const name = clean(p.name), k = `${p.document_id}|${name}`;
    if (/MORTGAGE ELECTRONIC REGISTRATION|^MERS\b/.test(name) || seen.has(k)) continue; seen.add(k);
    const d = byId.get(p.document_id), x = docLot.get(p.document_id); if (!d || !x || !keep.includes(p.document_id)) continue;
    const a = agg.get(name) || { name, loans: 0, volume: 0, last: '', examples: [] };
    const amount = n(d.document_amt) || 0, date = dobDate(d.recorded_datetime);
    a.loans++; a.volume += amount; if (date > a.last) a.last = date;
    if (a.examples.length < 3) a.examples.push({ address: x.address || tidy((lots.get(x.bbl) || {}).address), bbl: x.bbl, amount, date, url: `https://a836-acris.nyc.gov/DS/DocumentSearch/DocumentDetail?doc_id=${encodeURIComponent(p.document_id)}` });
    agg.set(name, a);
  }
  return { built_at: new Date().toISOString(), since, searched: docs.length, matched: keep.length, lenders: [...agg.values()].sort((a, b) => b.loans - a.loans || b.volume - a.volume).slice(0, 40) };
}

// Building sales in one borough over the past year from the Department of Finance sales file: a month-by-month table and a report on the latest full month.
async function boroughSales(borough) {
  const since = new Date(Date.now() - 400 * 86400000).toISOString().slice(0, 10);
  const classes = "(building_class_at_time_of like 'C%' OR building_class_at_time_of like 'D%' OR building_class_at_time_of like 'S%' OR building_class_at_time_of like 'K%' OR building_class_at_time_of like 'O%' OR building_class_at_time_of like 'E%' OR building_class_at_time_of like 'F%' OR building_class_at_time_of like 'G%' OR building_class_at_time_of like 'H%' OR building_class_at_time_of like 'V%')";
  const rows = (await soda(DS.sales, { $select: 'address,neighborhood,building_class_at_time_of,sale_price,sale_date,gross_square_feet,total_units,block,lot', $where: `borough='${Number(borough)}' AND sale_price > 250000 AND sale_date > '${since}' AND ${classes}`, $order: 'sale_date DESC', $limit: '20000' }))
    .filter((r) => !UNIT_CLASS.test(r.building_class_at_time_of || ''))
    .map((r) => ({ address: tidy(r.address), neighborhood: tidy(r.neighborhood), cls: tidy(r.building_class_at_time_of), group: groupOf(r.building_class_at_time_of), price: n(r.sale_price), date: dobDate(r.sale_date), sf: n(r.gross_square_feet), units: n(r.total_units), bbl: `${borough}${String(r.block || '').padStart(5, '0')}${String(r.lot || '').padStart(4, '0')}` }));
  { const seen = new Set(); for (let i = rows.length - 1; i >= 0; i--) { const k = `${rows[i].price}|${rows[i].date}`; if (rows[i].price >= 1000000 && seen.has(k)) rows.splice(i, 1); else seen.add(k); } }
  const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };
  const months = new Map();
  for (const r of rows) { const m = r.date.slice(0, 7); if (!months.has(m)) months.set(m, []); months.get(m).push(r); }
  const table = [...months.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([month, rs]) => ({ month, sales: rs.length, volume: rs.reduce((t, r) => t + r.price, 0), median_price: median(rs.map((r) => r.price)), median_ppsf: median(rs.filter((r) => r.sf > 0).map((r) => Math.round(r.price / r.sf))), last_day: rs.reduce((d, r) => (r.date > d ? r.date : d), '') }));
  // The newest month in the file is usually incomplete; report on the newest month that has sales dated on or after its 20th.
  const pick = table.find((t) => Number(t.last_day.slice(8, 10)) >= 20) || table[0] || null;
  let report = null;
  if (pick) {
    const rs = months.get(pick.month), i = table.indexOf(pick), prev = table[i + 1] || null, count = (key) => Object.entries(rs.reduce((a, r) => ({ ...a, [r[key] || 'Other']: (a[r[key] || 'Other'] || 0) + 1 }), {})).sort((a, b) => b[1] - a[1]);
    report = { ...pick, previous: prev, by_type: count('group').map(([group, sales]) => ({ group, sales })), neighborhoods: count('neighborhood').slice(0, 6).map(([name, sales]) => ({ name, sales })),
      top: [...rs].sort((a, b) => b.price - a.price).slice(0, 8).map((r) => ({ address: r.address, neighborhood: r.neighborhood, type: classLabel(r.cls), price: r.price, date: r.date, bbl: validBbl(r.bbl) ? r.bbl : '' })) };
  }
  return { borough: BORO[borough], built_at: new Date().toISOString(), months: table.slice(0, 13), report, recent: rows.slice(0, 25).map((r) => ({ address: r.address, neighborhood: r.neighborhood, type: classLabel(r.cls), price: r.price, date: r.date, bbl: validBbl(r.bbl) ? r.bbl : '' })) };
}

// The newest record of each kind at one lot, so that a later check can tell when something new has been filed.
async function watchSnapshot(bbl, bin) {
  const sp = splitBbl(bbl), first = (p) => p.then((r) => r[0] || null).catch(() => undefined);
  const [docs, hpd, permit, dob] = await Promise.all([
    acris(bbl).catch(() => undefined),
    first(soda(DS.hpd, { boroid: sp.borough, block: sp.block, lot: sp.lot, $order: 'inspectiondate DESC', $limit: '1' })),
    validBin(bin) ? first(soda(DS.permits, { bin__: String(bin), $order: 'job__ DESC', $limit: '1' })) : null,
    validBin(bin) ? first(soda(DS.dob, { bin: String(bin), $order: 'issue_date DESC', $limit: '1' })) : null,
  ]);
  const snap = {};
  if (docs) { const deed = docs.find((d) => /^DEED/.test(d.type)), loan = docs.find((d) => d.type === 'MTGE'); snap.deed = deed ? deed.id : ''; snap.deed_amount = deed ? deed.amount : null; snap.loan = loan ? loan.id : ''; snap.loan_amount = loan ? loan.amount : null; snap.loan_lender = loan ? (loan.party2[0] || '') : ''; }
  if (hpd !== undefined) snap.hpd = hpd ? `${hpd.violationid || ''}|${dobDate(hpd.inspectiondate)}` : '';
  if (permit !== undefined && permit !== null) snap.permit = `${permit.job__ || ''}|${permit.job_type || ''}`; else if (permit === null && validBin(bin)) snap.permit = '';
  if (dob !== undefined && dob !== null) snap.dob = `${dob.number || dob.isn_dob_bis_viol || ''}|${dobDate(dob.issue_date)}`; else if (dob === null && validBin(bin)) snap.dob = '';
  return snap;
}

// Lots inside a rectangle on the map, largest buildings first.
async function lotsInView({ south, west, north, east, min_sqft = 0, limit = 300 }) {
  const b = [south, west, north, east].map(Number); if (b.some((v) => !Number.isFinite(v))) return [];
  const rows = await soda(DS.pluto, { $select: 'bbl,address,ownername,bldgclass,unitsres,unitstotal,bldgarea,yearbuilt,zipcode,latitude,longitude', $where: `latitude between ${b[0]} and ${b[2]} AND longitude between ${b[1]} and ${b[3]} AND bldgarea >= ${Number(min_sqft) || 0}`, $order: 'bldgarea DESC', $limit: String(Math.min(500, Number(limit) || 300)) });
  return rows.map((r) => lotRow(String(r.bbl || '').split('.')[0], r)).filter((x) => validBbl(x.bbl) && x.lat && x.lng);
}

async function airRights({ borough, min_unused = 10000, min_lot = 2500, limit = 50 }) {
  // Parks, public facilities, utilities and government-owned lots are left out: they are not buildable sites a buyer can pursue.
  const where = ['residfar > 0', `lotarea >= ${Number(min_lot) || 0}`, `(residfar * lotarea - bldgarea) >= ${Number(min_unused) || 0}`,
    "landuse in('1','2','3','4','5','6','10','11','01','02','03','04','05','06')", "(ownertype IS NULL OR ownertype not in('C','M','O','X'))"];
  if (BORO_CODE[borough]) where.push(`borough = '${BORO_CODE[borough]}'`);
  const rows = await soda(DS.pluto, {
    $select: 'bbl, address, borough, ownername, zonedist1, lotarea, bldgarea, builtfar, residfar, yearbuilt, (residfar * lotarea - bldgarea) as unused',
    $where: where.join(' AND '), $order: 'unused DESC', $limit: String(Math.min(100, Number(limit) || 50)),
  });
  return rows.filter((r) => validBbl(String(r.bbl || '').split('.')[0])).map((r) => ({ bbl: String(r.bbl || '').split('.')[0], address: r.address || '', borough: r.borough || '', owner: r.ownername || '', zoning: r.zonedist1 || '', lotarea: n(r.lotarea), bldgarea: n(r.bldgarea), builtfar: n(r.builtfar), residfar: n(r.residfar), yearbuilt: n(r.yearbuilt), unused_sf: Math.round(n(r.unused) || 0) }));
}

// Run `npm run check:nyc` on the live server to confirm each city data source answers with the fields this module reads.
async function selfCheck(address = '350 Fifth Avenue, Manhattan') {
  const out = [], step = async (name, fn) => { try { out.push(`ok    ${name}: ${await fn()}`); } catch (e) { out.push(`FAIL  ${name}: ${e.message}`); } };
  let hit;
  await step('address search', async () => { hit = (await search(address))[0]; if (!hit) throw new Error('no match with a BBL'); return `${hit.label} -> BBL ${hit.bbl}, BIN ${hit.bin || 'missing'}`; });
  if (hit) {
    const p = await property(hit.bbl, hit.bin);
    await step('tax lot (PLUTO)', async () => { if (!p.lot) throw new Error('no row'); const miss = ['owner', 'lotarea', 'bldgarea', 'residfar', 'zoning'].filter((k) => p.lot[k] === null || p.lot[k] === ''); return `owner ${p.lot.owner}${miss.length ? `; EMPTY FIELDS: ${miss.join(', ')}` : ''}`; });
    await step('recorded documents (ACRIS)', async () => { if (!p.sources.documents) throw new Error('request failed'); return `${p.deeds.length} deeds, ${p.mortgages.length} mortgage documents; party names ${p.deeds.some((d) => d.party2.length) ? 'present' : 'MISSING'}`; });
    await step('DOB violations', async () => { if (!p.sources.dob) throw new Error('request failed'); return `${p.dob.length} rows`; });
    await step('ECB violations', async () => { if (!p.sources.ecb) throw new Error('request failed'); return `${p.ecb.length} rows`; });
    await step('DOB permits', async () => { if (!p.sources.permits) throw new Error('request failed'); return `${p.permits.length} rows`; });
    await step('HPD violations', async () => { if (!p.sources.hpd) throw new Error('request failed'); return `${p.hpd_total} rows`; });
    await step('HPD owner registration', async () => { if (!p.sources.owners) throw new Error('request failed'); return `${p.registration.contacts.length} contacts`; });
    await step('tax lien sale lists', async () => { if (!p.sources.liens) throw new Error('request failed'); return `${p.liens.length} rows`; });
    await step('housing court cases', async () => { if (!p.sources.litigation) throw new Error('request failed'); return `${p.litigation.length} rows`; });
    await step('marshal evictions', async () => { if (!p.sources.evictions) throw new Error('request failed'); return `${p.evictions.length} rows`; });
    await step('state company records', async () => { if (!p.sources.company) throw new Error('request failed'); return p.owner_company ? `${p.owner_company.name}, formed ${p.owner_company.formed}` : 'no match for this owner name'; });
    await step('comparable sales', async () => { if (!p.sources.comps) throw new Error('request failed'); return `${p.comps.length} rows`; });
  }
  await step('air rights screen', async () => `${(await airRights({ borough: '1', limit: 5 })).length} rows`);
  return out;
}
// What city records add to a news story about one lot: where it is (for the aerial photo), the building's basic facts,
// the companies on the recorded document with the address each gave, and the people named on city filings acting for a company
// or as the architect or engineer. A person who bought, sold or borrowed in their own name is never listed.
async function newsExtra(bbl, kind, docId) {
  const part = async (fn) => { try { return await fn(); } catch { return null; } };
  const sp = splitBbl(bbl), boro = BORO[String(bbl)[0]] || '';
  const person = (f, l) => { const t = tidy(`${f || ''} ${l || ''}`); return /^(n\/?a|none|not applicable|owner)?$/i.test(t) || t.length < 4 ? '' : t; };
  const company = (c) => { const t = tidy(c); return t.length > 3 && !/^(n\/?a|none|not applicable|owner|individual|self)$/i.test(t) ? t : ''; };
  const [lot, docs, now, jobs, reg] = await Promise.all([
    part(() => soda(DS.pluto, { bbl: String(bbl), $limit: '1' })),
    kind === 'filing' ? null : part(() => acris(bbl)),
    part(() => soda(DS.filings, kind === 'filing' && docId ? { job_filing_number: docId, $limit: '1' } : { bbl: String(bbl), $order: 'filing_date DESC', $limit: '8' })),
    kind === 'filing' ? null : part(() => soda(DS.jobs, { $select: 'owner_s_first_name,owner_s_last_name,owner_s_business_name,applicant_s_first_name,applicant_s_last_name,applicant_professional_title,latest_action_date', $where: `borough='${boro.toUpperCase()}' AND block='${sp.block.padStart(5, '0')}' AND lot='${sp.lot.padStart(5, '0')}'`, $order: 'job__ DESC', $limit: '12' })),
    kind === 'filing' ? null : part(() => hpdContacts(bbl)),
  ]);
  // The public record around the lot: violations and penalties in the last year, the first certificate of occupancy, and the rest of its block.
  const yearAgo = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10), code = BORO_CODE[String(bbl)[0]];
  const [viol, ecb, cofo, blockLots] = await Promise.all([
    part(() => soda(DS.hpd, { boroid: sp.borough, block: sp.block, lot: sp.lot, $select: 'count(*) as n', $where: `inspectiondate > '${yearAgo}'` })),
    part(() => soda(DS.ecb, { $select: 'penality_imposed,issue_date', $where: `boro='${sp.borough}' AND block='${sp.block.padStart(5, '0')}' AND lot in ('${sp.lot.padStart(4, '0')}','${sp.lot.padStart(5, '0')}') AND issue_date > '${yearAgo.replace(/-/g, '')}'`, $limit: '200' })),
    part(() => soda(DS.co, { bbl: String(bbl), $select: 'min(c_o_issue_date) as first, max(nta) as nta' })),
    code ? part(() => soda(DS.pluto, { $select: 'bbl,ownername,bldgclass,bldgarea', $where: `borough='${code}' AND block=${Number(sp.block)}`, $limit: '800' })) : null,
  ]);
  const L = lot && lot[0], people = [], seen = new Set();
  const add = (name, role, forCo, source, date) => { if (!name) return; const k = `${name.toUpperCase()}|${source}`; if (seen.has(k) || people.length >= 14) return; seen.add(k); people.push({ name, role, for: forCo || '', source, date: date || '' }); };
  for (const f of now || []) {
    const co = company(f.owner_s_business_name), d = String(f.filing_date || f.current_status_date || '').slice(0, 10);
    if (co) add(person(f.owner_first_name, f.owner_last_name), 'Signed the building application as owner', co, 'Buildings Department', d);
    const title = { RA: 'Architect', PE: 'Engineer' }[tidy(f.applicant_professional_title).toUpperCase()];
    if (title) add(person(f.applicant_first_name, f.applicant_last_name), `${title} who filed the plans`, company(f.applicant_business_name), 'Buildings Department', d);
  }
  for (const j of jobs || []) {
    const co = company(j.owner_s_business_name), d = dobDate(j.latest_action_date);
    if (co) add(person(j.owner_s_first_name, j.owner_s_last_name), 'Signed a building application as owner', co, 'Buildings Department', d);
  }
  if (reg && reg.contacts) {
    const owner = (reg.contacts.find((c) => c.role === 'Owner (company)') || {}).name || '';
    for (const c of reg.contacts) if (owner && c.name !== owner && /^(Head officer|Officer|Managing agent|Site manager)/.test(c.role) && !isEntity(c.name.toUpperCase())) add(c.name, c.role, c.role.startsWith('Managing') || c.role.startsWith('Site') ? '' : owner, 'Housing registration', reg.registered);
  }
  // The companies on the recorded deed or mortgage, with the address each gave on it.
  const parties = [], doc = docId && docs ? docs.find((d) => d.id === docId) : null;
  const same = (t) => String(t || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  if (doc) {
    const sides = kind === 'loan' ? [['Borrower', doc.party1_at], ['Lender', doc.party2_at]] : [['Seller', doc.party1_at], ['Buyer', doc.party2_at]];
    for (const [side, list] of sides) for (const x of (list || []).slice(0, 3)) { const co = isEntity(x.name.toUpperCase()); parties.push({ side, name: co ? x.name : personName(x.name), address: co ? x.address : '', person: !co }); } // a person's own address is left out
    // A new company often names its parent on one recorded document and not on another: the deed gives a bare address, the purchase
    // mortgage says "c/o" the sponsor. When the very same company appears on another document for this lot, its c/o address is kept too.
    for (const y of parties.filter((q) => !q.person && q.side !== 'Lender' && !/C\/O/i.test(q.address || ''))) {
      for (const d of docs) {
        if (d.id === doc.id || !['DEED', 'MTGE'].includes(d.type)) continue;
        const hit = [...(d.party1_at || []), ...(d.party2_at || [])].find((q) => same(q.name) === same(y.name) && /C\/O/i.test(q.address || ''));
        if (hit) { y.also_address = hit.address; y.also_on = d.type === 'DEED' ? 'deed' : 'mortgage'; y.also_date = d.date || d.recorded || ''; break; }
      }
    }
    // The same company on other city filings: who signed for it there.
    for (const x of parties.filter((y) => y.side !== 'Lender' && !y.person).slice(0, 3)) {
      const nm = x.name.toUpperCase().replace(/'/g, "''");
      const hits = await part(() => soda(DS.filings, { $select: 'owner_first_name,owner_last_name,filing_date', $where: `upper(owner_s_business_name)='${nm}'`, $order: 'filing_date DESC', $limit: '3' }));
      for (const h of hits || []) add(person(h.owner_first_name, h.owner_last_name), 'Signed a building application as owner', x.name, 'Buildings Department', String(h.filing_date || '').slice(0, 10));
    }
  }
  const num = (v) => { const x = n(v); return x && x > 0 ? x : null; };
  // What the recorded history adds: the seller's own purchase, or what stood behind a new loan.
  const deal = {}, entNames = (list) => (list || []).filter((x) => isEntity(String(x).toUpperCase())).slice(0, 2).map(tidy);
  if (doc && docs) {
    const when = (d) => d.date || d.recorded || '', before = (types) => docs.filter((d) => types.includes(d.type) && d.id !== doc.id && d.amount > 0 && when(d) && when(d) < when(doc)).sort((x, y) => (when(x) < when(y) ? 1 : -1))[0];
    deal.amount = doc.amount || null; deal.date = when(doc);
    if (L && doc.amount) { const sf = num(L.bldgarea), un = num(L.unitstotal); if (sf) deal.per_sf = Math.round(doc.amount / sf); if (un) deal.per_unit = Math.round(doc.amount / un); }
    if (kind === 'sale') { const prev = before(['DEED']); if (prev && prev.amount >= 10000) deal.prior_sale = { price: prev.amount, date: when(prev), years: Math.max(0, Math.round((new Date(when(doc)) - new Date(when(prev))) / 31557600000)) }; }
    if (kind === 'loan') {
      const near = docs.find((d) => d.type === 'DEED' && d.amount > 0 && Math.abs(new Date(when(d)) - new Date(when(doc))) < 75 * 86400000);
      if (near) deal.with_sale = { price: near.amount, date: when(near) };
      const prev = before(['MTGE']); if (prev) deal.prior_loan = { amount: prev.amount, date: when(prev), lenders: entNames(prev.party2) };
    }
  }
  if (L && num(L.residfar) && num(L.builtfar) != null && num(L.lotarea)) { const spare = Math.round((n(L.residfar) - (n(L.builtfar) || 0)) * n(L.lotarea)); if (spare >= 1000) deal.unused_sqft = spare; }
  // Put a person beside each company on the document wherever the records allow it. In order of confidence:
  // a filing made in that company's own name; a filing on this lot made while that side owned it; a filing by the
  // company it gave as its contact (c/o); and the people on housing registrations filed from the very address it gave.
  const NORM = (t) => String(t || '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\b(LLC|INC|CORP|CO|LP|LTD|THE)\b/g, ' ').replace(/\s+/g, ' ').trim();
  const cos = parties.filter((y) => !y.person), principal = (p) => /^(Signed|Head officer|Officer)/.test(p.role), docDate = deal.date || '';
  const yearsApart = (a2, b2) => Math.abs(new Date(a2) - new Date(b2)) / 31557600000;
  for (const p of people) {
    if (kind === 'filing') { p.tie = 'party'; continue; }
    if (!principal(p)) continue;
    const hit = p.for && cos.find((y) => NORM(y.name) === NORM(p.for) || (NORM(p.for).length > 5 && NORM(y.address).includes(NORM(p.for))));
    if (hit) { p.tie = 'party'; p.side = hit.side; continue; }
    if (!p.date || !docDate || yearsApart(p.date, docDate) > 3) continue;
    // A filing on the lot belongs to whoever owned it that day. It is put on the seller's side only when it was made after the
    // seller's own purchase and before this sale. On a loan it is never assumed to be the borrower's: the building may have changed hands since.
    if (kind === 'sale' && p.source === 'Housing registration' && p.date < docDate && (!deal.prior_sale || p.date >= deal.prior_sale.date) && cos.some((y) => y.side === 'Seller')) { p.tie = 'lot'; p.side = 'Seller'; }
  }
  for (const side of kind === 'loan' ? ['Borrower', 'Lender'] : kind === 'sale' ? ['Buyer', 'Seller'] : []) {
    // A lender is never given a person this way. Its address is an office tower or a servicer's, and whoever else files from there
    // has nothing to do with the loan.
    if (side === 'Lender') continue;
    const y = cos.find((c) => c.side === side); if (!y || !y.address || people.some((p) => p.side === side)) continue;
    const via = (y.address.match(/C\/O[:.]?\s*([^,]{4,60})/i) || String(y.also_address || '').match(/C\/O[:.]?\s*([^,]{4,60})/i) || [])[1];
    if (via && !isAdviser(via)) {
      const hits = await part(() => soda(DS.filings, { $select: 'owner_first_name,owner_last_name,owner_s_business_name,filing_date', $where: `upper(owner_s_business_name) like '${NORM(via).replace(/'/g, '')}%'`, $order: 'filing_date DESC', $limit: '3' }));
      for (const h of hits || []) { const nm = person(h.owner_first_name, h.owner_last_name), k = `${nm.toUpperCase()}|co|${side}`; if (!nm || seen.has(k)) continue; seen.add(k); people.unshift({ name: nm, role: 'Signed a building application as owner', for: tidy(h.owner_s_business_name), source: 'Buildings Department', date: String(h.filing_date || '').slice(0, 10), tie: 'co', side }); }
      if (people.some((p) => p.side === side)) continue;
    }
    const seg = y.address.toUpperCase().split(',').map((t) => t.trim()).find((t) => /^\d/.test(t)) || '', zip = (y.address.match(/\b(\d{5})(?:-?\d{4})?\s*$/) || [])[1];
    const house = (seg.match(/^(\d+(?:-\d+)?)\b/) || [])[1], rest = seg.replace(/^\S+\s+/, ''), whole = y.address.toUpperCase(), suite = (whole.match(/\b(?:SUITE|STE\.?|APT\.?|UNIT|RM|ROOM|FL|FLOOR|#)\s*#?\s*([A-Z0-9-]+)/) || whole.match(/\b(\d+)(?:ST|ND|RD|TH)?\s+(?:FLOOR|FL)\b/) || [])[1] || '';
    const key = (rest.match(/\b(\d+)(?:ST|ND|RD|TH)?\b/) || [])[1] || (rest.split(' ').find((w) => w.length >= 5 && !/^(NORTH|SOUTH|STREET|AVENUE|SUITE|FLOOR)$/.test(w)) || '');
    if (!house || !zip || !key) continue;
    // An address that is the building itself says nothing about who is behind the company: the registrations and companies found
    // there belong to whoever owned it before.
    { const own = same(L && L.address); if (own && own.startsWith(`${house} `) && own.includes(key)) continue; }
    const rows = await part(() => soda(DS.hpdcontacts, { $select: 'firstname,lastname,businessapartment', $where: `businesshousenumber='${house}' AND businesszip like '${zip}%' AND upper(businessstreetname) like '%${key.replace(/'/g, '')}%' AND type in ('HeadOfficer','IndividualOwner','Officer')`, $limit: '200' }));
    const flat = (t) => String(t || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^(SUITE|STE|APT|UNIT|RM|FL|FLOOR)/, ''), tally = new Map();
    // The suite or floor has to agree. Where the company gave none, the address counts only when everyone registered there shares one office.
    const apt = (t) => String(t || '').toUpperCase().replace(/\b(SUITE|STE|APT|UNIT|RM|ROOM|FL|FLOOR)\b/g, ' ').replace(/(\d+)(ST|ND|RD|TH)\b/g, '$1').replace(/[^A-Z0-9]/g, '');
    const offices = new Set((rows || []).map((r) => apt(r.businessapartment)).filter(Boolean));
    if (!suite && offices.size > 1) continue;
    for (const r of rows || []) { if (suite && apt(r.businessapartment) !== apt(suite)) continue; const nm = person(r.firstname, r.lastname); if (!nm || isEntity(nm.toUpperCase())) continue; tally.set(nm.toUpperCase(), { name: nm, count: ((tally.get(nm.toUpperCase()) || {}).count || 0) + 1 }); }
    if (tally.size && (suite || tally.size <= 3)) {
      for (const t of [...tally.values()].sort((a2, b2) => b2.count - a2.count).slice(0, 2).reverse()) people.unshift({ name: t.name, role: `Head officer on ${t.count === 1 ? 'a housing registration' : `${t.count} housing registrations`} at the ${side.toLowerCase()}'s address`, for: '', source: 'Housing registration', date: '', tie: 'address', side, count: t.count });
      continue;
    }
    // Small owners run every building through its own company but from one address. Other companies that gave this same address on
    // recorded deeds and mortgages are found, and the person who signed building applications as their owner is named, with those companies.
    // An address shared by many unrelated companies (a law office, a registered agent) is passed over.
    const street = `${house} %${key.replace(/'/g, '')}%`;
    const near = await part(() => soda(DS.parties, { $select: 'name,address_1,address_2', $where: `zip like '${zip}%' AND upper(address_1) like '${street}'`, $group: 'name,address_1,address_2', $limit: '300' }));
    const SKIPCO = /\b(BANK|MORTGAGE|N\.?A\.?|TITLE|ABSTRACT|ESCROW|TRUST CO|CREDIT UNION|LENDING|FUNDING|CAPITAL ONE|P\.?L\.?L\.?C|L\.?L\.?P|ESQ|LAW|ATTORNEY)\b/, sisters = new Set(), me = same(y.name);
    for (const r of near || []) {
      const nm = tidy(r.name).toUpperCase(); if (!nm || !isEntity(nm) || SKIPCO.test(nm) || isAdviser(nm) || parties.some((q) => same(q.name) === same(nm))) continue; // never the other side of this deal
      if (suite && (flat(suite).length < 2 || !flat(`${r.address_1 || ''} ${r.address_2 || ''}`).includes(flat(suite)))) continue;
      sisters.add(nm);
    }
    if (!sisters.size || sisters.size > 12) continue;
    const list = [...sisters].slice(0, 12).map((t) => `'${t.replace(/'/g, "''")}'`).join(',');
    const signed = await part(() => soda(DS.filings, { $select: 'owner_first_name,owner_last_name,owner_s_business_name,filing_date', $where: `upper(owner_s_business_name) in (${list})`, $order: 'filing_date DESC', $limit: '80' }));
    const by = new Map();
    for (const h of signed || []) { const nm = person(h.owner_first_name, h.owner_last_name); if (!nm || isEntity(nm.toUpperCase()) || nm.split(' ').length < 2) continue; const e = by.get(nm.toUpperCase()) || { name: nm, cos: new Set(), date: '' }; e.cos.add(tidy(h.owner_s_business_name).toUpperCase()); if (!e.date) e.date = String(h.filing_date || '').slice(0, 10); by.set(nm.toUpperCase(), e); }
    const rank = [...by.values()].sort((a2, b2) => b2.cos.size - a2.cos.size), top = rank[0];
    // One clear name only: the same person for at least two of those companies, or for the only one or two there are; a tie names no one.
    if (!top || (rank[1] && rank[1].cos.size === top.cos.size) || (top.cos.size < 2 && sisters.size > 2)) continue;
    people.unshift({ name: top.name, role: 'Signed building applications as owner', for: [...top.cos].slice(0, 2).join(' and '), source: 'Buildings Department', date: top.date, tie: 'sister', side, count: top.cos.size });
  }
  // What the state's corporation records add for a buyer or borrower nobody has been found for: when it was formed and who receives its legal papers.
  for (const y of cos.filter((c) => (c.side === 'Buyer' || c.side === 'Borrower') && !people.some((p) => p.side === c.side)).slice(0, 1)) {
    const c = await part(() => company(y.name)); if (!c) continue;
    const own = same(c.process_name) === same(y.name) || !c.process_name;
    y.state = { formed: c.formed || '', process_name: own ? '' : c.process_name, process_address: c.process_address || '', jurisdiction: c.jurisdiction || '' };
  }
  return {
    deal,
    lat: L ? num(L.latitude) : null, lng: L && n(L.longitude) ? n(L.longitude) : null,
    facts: L ? { built: num(L.yearbuilt), floors: num(L.numfloors), units: num(L.unitstotal), sqft: num(L.bldgarea), lot_sqft: num(L.lotarea), zoning: tidy(L.zonedist1), class: classLabel(tidy(L.bldgclass)) || '', far_built: num(L.builtfar), far_allowed: num(L.residfar) } : null,
    parties, people,
    site: (() => {
      const o = {};
      if (L) { const fr = num(L.lotfront), dp = num(L.lotdepth); if (fr && dp) { o.frontage = Math.round(fr); o.depth = Math.round(dp); } if (num(L.assesstot)) o.assessed = Math.round(n(L.assesstot)); if (num(L.commfar)) o.far_commercial = n(L.commfar); }
      if (viol && viol[0] && viol[0].n != null) o.violations_1y = n(viol[0].n) || 0;
      if (ecb) { o.penalty_count = ecb.length; o.penalties_1y = Math.round(ecb.reduce((t, r) => t + (n(r.penality_imposed) || 0), 0)); }
      if (cofo && cofo[0]) { if (cofo[0].first) o.first_co = String(cofo[0].first).slice(0, 10); if (cofo[0].nta) o.neighborhood = tidy(cofo[0].nta); }
      if (kind !== 'filing' && now) o.big_jobs = now.filter((f) => /new building|alteration/i.test(f.job_type || '') && (n(f.initial_cost) || 0) >= 1000000 && !/sign|complet|withdraw|cancel/i.test(f.filing_status || '')).length;
      if (doc) { o.closed = doc.date || ''; o.recorded = doc.recorded || ''; }
      return o;
    })(),
    // The block: how much of it there is, who holds the most of it by the city's ownership roll, and what kind of buildings stand on it.
    block: (() => {
      const rows = (blockLots || []).filter((r) => num(r.bldgarea)); if (rows.length < 3) return null;
      const total = rows.reduce((t, r) => t + n(r.bldgarea), 0), own = new Map(), mix = new Map();
      for (const r of rows) {
        const nm = tidy(r.ownername).toUpperCase().replace(/[\s,.]+$/, ''); if (nm && !/^(UNAVAILABLE|NOT ON FILE|N\/?A)/.test(nm)) { const e = own.get(nm) || { owner: nm, sqft: 0, lots: 0 }; e.sqft += n(r.bldgarea); e.lots += 1; own.set(nm, e); }
        const g = classLabel(r.bldgclass); mix.set(g, (mix.get(g) || 0) + n(r.bldgarea));
      }
      return { lots: rows.length, sqft: Math.round(total), top: [...own.values()].sort((a2, b2) => b2.sqft - a2.sqft).slice(0, 3).map((e) => ({ ...e, sqft: Math.round(e.sqft) })),
        mix: [...mix.entries()].sort((a2, b2) => b2[1] - a2[1]).slice(0, 2).map(([g, v]) => ({ group: g, pct: Math.round((v / total) * 100) })) };
    })(),
    // The owner registration the housing department holds for the building, as last filed.
    registration: reg && reg.contacts && reg.contacts.length ? { registered: reg.registered || '', owner: (reg.contacts.find((c) => c.role === 'Owner (company)') || {}).name || '',
      officers: reg.contacts.filter((c, i, all) => /^(Head officer|Officer|Owner$)/.test(c.role) && !isEntity(c.name.toUpperCase()) && all.findIndex((d) => d.name.toUpperCase() === c.name.toUpperCase() && /^(Head officer|Officer|Owner$)/.test(d.role)) === i).slice(0, 3).map((c) => ({ name: c.name, role: c.role })),
      agent: (reg.contacts.find((c) => c.role === 'Managing agent') || {}).name || '' } : null,
  };
}
// How far the city's own feeds reach right now: two small questions, cheap enough to ask every few minutes.
// Records that carry no dollar amount of their own. A satisfaction or an assignment points at the mortgage it concerns, so the
// amount is read from that mortgage; a condominium declaration is read as recorded. Returned for whole lots with a street address.
const MERS = /MORTGAGE ELECTRONIC REGISTRATION|^MERS\b/i;
async function eventDocs({ since, until, min = 5000000 } = {}) {
  const docs = [];
  for (let off = 0; off < 12000; off += 3000) {
    const page = await soda(DS.master, { $select: 'document_id,doc_type,document_date,recorded_datetime', $where: `doc_type in ('SAT','ASST','CDEC') AND recorded_datetime >= '${since}T00:00:00' AND recorded_datetime < '${until}T00:00:00'`, $order: 'recorded_datetime, document_id', $limit: '3000', $offset: String(off) });
    docs.push(...page); if (page.length < 3000) break;
  }
  const loanIds = docs.filter((d) => d.doc_type !== 'CDEC').map((d) => d.document_id), refs = new Map();
  for (let i = 0; i < loanIds.length; i += 60) for (const r of await soda(DS.refs, { $select: 'document_id,reference_by_crfn_', $where: inList(loanIds.slice(i, i + 60)), $limit: '3000' })) {
    const c = String(r.reference_by_crfn_ || '').replace(/[^0-9]/g, ''); if (c.length >= 10) { if (!refs.has(r.document_id)) refs.set(r.document_id, []); refs.get(r.document_id).push(c); }
  }
  const crfns = [...new Set([...refs.values()].flat())], big = new Map();
  for (let i = 0; i < crfns.length; i += 60) for (const m of await soda(DS.master, { $select: 'document_id,crfn,doc_type,document_amt,recorded_datetime', $where: `crfn in(${crfns.slice(i, i + 60).map((c) => `'${c}'`).join(',')}) AND document_amt >= ${Number(min)} AND doc_type in ('MTGE','AGMT','M&CON','CMTG')`, $limit: '500' }))
    big.set(String(m.crfn), { id: m.document_id, amount: n(m.document_amt) || 0, recorded: dobDate(m.recorded_datetime), type: m.doc_type });
  const want = docs.filter((d) => d.doc_type === 'CDEC' || (refs.get(d.document_id) || []).some((c) => big.has(c))), ids = want.map((d) => d.document_id), legals = [], parties = [];
  for (let i = 0; i < ids.length; i += 40) {
    const [l, p] = await Promise.all([
      soda(DS.legals, { $select: 'document_id,borough,block,lot,street_number,street_name,unit', $where: inList(ids.slice(i, i + 40)), $limit: '3000' }),
      soda(DS.parties, { $select: 'document_id,party_type,name', $where: inList(ids.slice(i, i + 40)), $limit: '3000' }),
    ]);
    legals.push(...l); parties.push(...p);
  }
  const rows = want.map((d) => {
    const ls = legals.filter((l) => l.document_id === d.document_id), lots = [...new Set(ls.map((l) => `${l.borough}${String(l.block).padStart(5, '0')}${String(l.lot).padStart(4, '0')}`))].filter(validBbl);
    const lead = ls.find((y) => streetAddr(y)) || ls[0] || {}, bbl = lead.borough ? `${lead.borough}${String(lead.block).padStart(5, '0')}${String(lead.lot).padStart(4, '0')}` : '';
    const loan = (refs.get(d.document_id) || []).map((c) => big.get(c)).filter(Boolean).sort((a, b) => b.amount - a.amount)[0] || null;
    return { id: d.document_id, type: d.doc_type, recorded: dobDate(d.recorded_datetime), date: dobDate(d.document_date || d.recorded_datetime), lots, bbl: validBbl(bbl) ? bbl : (lots[0] || ''), address: streetAddr(lead), borough: BORO[lead.borough] || '',
      unit: d.doc_type !== 'CDEC' && ls.some((l) => tidy(l.unit) || (Number(l.lot) >= 1001 && Number(l.lot) <= 6999)) ? 1 : 0, loan,
      parties: parties.filter((p) => p.document_id === d.document_id && p.name && !MERS.test(p.name)).map((p) => ({ side: Number(p.party_type) || 0, name: tidy(p.name).toUpperCase() })) };
  });
  const pluto = await plutoLots(rows.map((r) => r.bbl).filter(Boolean), 'bbl,address,bldgclass,unitstotal,bldgarea').catch(() => new Map());
  for (const r of rows) { const lot = pluto.get(r.bbl) || {}; if (!r.address && lot.address) r.address = tidy(lot.address); r.cls = String(lot.bldgclass || ''); r.units = n(lot.unitstotal) || 0; r.sqft = n(lot.bldgarea) || 0; }
  return rows;
}
async function feedState() {
  const [m, f] = await Promise.all([soda(DS.master, { $select: 'max(good_through_date) as through, max(recorded_datetime) as newest' }), soda(DS.filings, { $select: 'max(filing_date) as newest' })]);
  return { register_through: String((m[0] || {}).through || (m[0] || {}).newest || '').slice(0, 10), filings_newest: String((f[0] || {}).newest || '').slice(0, 19) };
}
module.exports = { eventDocs, storePage, STORE_TYPES, isAdviser, suggest, personName, feedState, newsExtra,  recentDocs, recentFilings, plutoLots, distressed, lenderMatch, boroughSales, watchSnapshot, lotsInView, GROUPS, groupOf, classLabel, recentSales, isEntity, rankings, company, search, property, airRights, selfCheck, validBbl, validBin, BORO };
if (require.main === module) selfCheck(process.argv[2]).then((o) => console.log(o.join('\n')));
