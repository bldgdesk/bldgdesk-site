'use strict';
// New York City property records, read live from the city's public data services and cached.
// Sources: NYC Open Data (Socrata) and the Department of City Planning address search.
const SODA = (process.env.NYC_SODA_BASE || 'https://data.cityofnewyork.us/resource').replace(/\/$/, '');
const GEO = (process.env.NYC_GEO_BASE || 'https://geosearch.planninglabs.nyc/v2').replace(/\/$/, '');
const TOKEN = process.env.NYC_APP_TOKEN || '';
const NYS = (process.env.NYS_SODA_BASE || 'https://data.ny.gov/resource').replace(/\/$/, '');
const DS = { companies: 'n9v6-gdp6', litigation: '59kj-x8nc', evictions: '6z8x-wfk4', liens: '9rz4-mjek', hpd: 'wvxf-dwi5', hpdreg: 'tesw-yqqr', hpdcontacts: 'feu5-w2e2', sales: 'usep-8jbt', pluto: '64uk-42ks', legals: '8h5j-fqxa', master: 'bnx9-e6tj', parties: '636b-3b5g', dob: '3h2n-5cm9', ecb: '6bgk-3dad', permits: 'ipu4-2q9a' };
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

async function search(text) {
  const d = await get(`${GEO}/search?${new URLSearchParams({ text, size: '8' })}`);
  return (d.features || []).map((f) => {
    const p = f.properties || {}, pad = (p.addendum && p.addendum.pad) || {};
    const bin = String(pad.bin || '');
    return { label: String(p.label || p.name || '').slice(0, 200), borough: String(p.borough || '').slice(0, 40), zip: String(p.postalcode || '').slice(0, 10), bbl: String(pad.bbl || ''), bin: validBin(bin) ? bin : '' };
  }).filter((x) => validBbl(x.bbl));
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
    return {
      id: m.document_id, type: m.doc_type || '', date: String(m.document_date || m.recorded_datetime || '').slice(0, 10),
      recorded: String(m.recorded_datetime || '').slice(0, 10), amount: n(m.document_amt), pct: n(m.percent_trans),
      party1: names('1'), party2: names('2'),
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
      address: tidy([c.businesshousenumber, c.businessstreetname, c.businessapartment && `Unit ${c.businessapartment}`].filter(Boolean).join(' ')), city: tidy([c.businesscity, c.businessstate, c.businesszip].filter(Boolean).join(', ')) })).filter((c) => c.name) };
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
  const since = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10), out = { built_at: new Date().toISOString(), since, min };
  const clean = (s) => tidy(s).toUpperCase().replace(/[.,]/g, '').replace(/\s+/g, ' ');
  const SKIP = /MORTGAGE ELECTRONIC REGISTRATION|^MERS\b/;
  for (const [type, roles] of [['MTGE', { lenders: '2' }], ['DEED', { buyers: '2', sellers: '1' }]]) {
    const docs = await soda(DS.master, { $select: 'document_id,document_amt,recorded_datetime', $where: `doc_type='${type}' AND document_amt >= ${Number(min)} AND recorded_datetime > '${since}'`, $order: 'recorded_datetime DESC', $limit: String(max_docs) });
    const byId = new Map(docs.map((d) => [d.document_id, d])), ids = [...byId.keys()], parties = [];
    for (let i = 0; i < ids.length; i += 50) parties.push(...await soda(DS.parties, { $select: 'document_id,party_type,name', $where: inList(ids.slice(i, i + 50)), $limit: '1000' }));
    for (const [key, pt] of Object.entries(roles)) {
      const agg = new Map(), seen = new Set();
      for (const p of parties) { if (String(p.party_type) !== pt || !p.name) continue; const name = clean(p.name), k = `${p.document_id}|${name}`; if (SKIP.test(name) || seen.has(k)) continue; seen.add(k);
        const d = byId.get(p.document_id), a = agg.get(name) || { name, count: 0, volume: 0, last: '' }; a.count++; a.volume += n(d.document_amt) || 0; const when = dobDate(d.recorded_datetime); if (when > a.last) a.last = when; agg.set(name, a); }
      out[key] = [...agg.values()].sort((a, b) => b.volume - a.volume).slice(0, 50);
    }
    out[`${type.toLowerCase()}_docs`] = docs.length; out[`${type.toLowerCase()}_from`] = docs.length ? dobDate(docs[docs.length - 1].recorded_datetime) : since;
  }
  return out;
}

async function property(bbl, bin) {
  const part = async (fn) => { try { return { ok: true, rows: await fn() }; } catch (e) { return { ok: false, error: e.message, rows: [] }; } };
  const hasBin = validBin(bin);
  const [pluto, docs, dob, ecb, permits, hpd, owners] = await Promise.all([
    part(() => soda(DS.pluto, { bbl: String(bbl), $limit: '1' })),
    part(() => acris(bbl)),
    part(() => (hasBin ? soda(DS.dob, { bin: String(bin), $order: 'issue_date DESC', $limit: '100' }) : [])),
    part(() => (hasBin ? soda(DS.ecb, { bin: String(bin), $order: 'issue_date DESC', $limit: '100' }) : [])),
    part(() => (hasBin ? soda(DS.permits, { bin__: String(bin), $order: 'job__ DESC', $limit: '50' }) : [])),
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
  return {
    signals, liens: lienRows, litigation, evictions, owner_company: ent.rows[0] || null, owner_is_company: !!(lot && isCompany(lot.owner)),
    bbl: String(bbl), bin: hasBin ? String(bin) : '', ...splitBbl(bbl), borough_name: BORO[String(bbl)[0]], fetched_at: new Date().toISOString(),
    lot, sources: { lot: pluto.ok, documents: docs.ok, dob: dob.ok, ecb: ecb.ok, permits: permits.ok, hpd: hpd.ok, owners: owners.ok, comps: sold.ok, liens: liens.ok, litigation: lit.ok, evictions: evi.ok, company: ent.ok },
    hpd: hpd.rows.slice(0, 100), hpd_open: { A: 0, B: 0, C: 0, I: 0, ...hpd.rows.filter((v) => v.open).reduce((a, v) => ({ ...a, [v.cls]: (a[v.cls] || 0) + 1 }), {}) }, hpd_total: hpd.rows.length,
    registration: reg, comps: sold.rows,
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
module.exports = { rankings, company, search, property, airRights, selfCheck, validBbl, validBin, BORO };
if (require.main === module) selfCheck(process.argv[2]).then((o) => console.log(o.join('\n')));
