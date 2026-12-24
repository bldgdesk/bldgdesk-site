'use strict';
// Rental market figures by neighborhood, from the monthly files StreetEasy publishes for public use on its data dashboard.
// Each file is a small zip holding one CSV: a row per area, a column per month. Nothing here reads listings.
const zlib = require('node:zlib');

const BASE = (process.env.RENTS_BASE || 'https://cdn-charts.streeteasy.com/rentals').replace(/\/$/, '');
const BEDS = { all: 'All', studio: 'Studio', one: 'OneBd', two: 'TwoBd', three: 'ThreePlusBd' };
const METRICS = { rent: 'medianAskingRent', inventory: 'rentalInventory', cuts: 'discountShare' };
const KEEP = 37; // months kept per series: three years and the month before, for year-on-year figures

// The first file inside a zip, as text. Only the two storage methods zip files actually use are handled.
function unzipFirst(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not a zip file');
  let p = buf.readUInt32LE(eocd + 16);
  const count = buf.readUInt16LE(eocd + 10);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad zip directory');
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20), nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (/\.csv$/i.test(name) && !/^__MACOSX/.test(name)) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28), raw = buf.subarray(start, start + size);
      if (method === 0) return raw.toString('utf8');
      if (method === 8) return zlib.inflateRawSync(raw).toString('utf8');
      throw new Error(`zip method ${method} not supported`);
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error('no csv in zip');
}
// One CSV line into fields, honoring quotes.
function splitCsv(line) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur); return out;
}
// A file's rows: area name, borough, kind of area, and the last months as [month, value] pairs.
function parse(csv) {
  const lines = csv.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim()); if (lines.length < 2) return [];
  const head = splitCsv(lines[0]).map((h) => h.trim()), months = head.map((h, i) => (/^\d{4}-\d{2}/.test(h) ? [i, h.slice(0, 7)] : null)).filter(Boolean).slice(-KEEP);
  const col = (re) => head.findIndex((h) => re.test(h)), iName = col(/^area ?name$/i) >= 0 ? col(/^area ?name$/i) : 0, iBoro = col(/^borough$/i), iType = col(/^area ?type$/i);
  return lines.slice(1).map((l) => { const f = splitCsv(l); return { name: String(f[iName] || '').trim(), borough: iBoro >= 0 ? String(f[iBoro] || '').trim() : '', type: iType >= 0 ? String(f[iType] || '').trim() : '',
    series: months.map(([i, m]) => { const v = Number(String(f[i] || '').replace(/[$,%\s]/g, '')); return [m, f[i] === '' || f[i] == null || !Number.isFinite(v) ? null : v]; }) }; }).filter((r) => r.name);
}
async function fetchCsv(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(30000), headers: { 'User-Agent': 'BLDGDESK market data (hello@bldgdesk.com)' } });
  if (!r.ok) throw new Error(`${url.split('/').pop()} ${r.status}`);
  return parse(unzipFirst(Buffer.from(await r.arrayBuffer())));
}
const keyOf = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// Everything, joined by area. A file that fails to load leaves its figures out; the rest still loads.
async function load() {
  const areas = new Map(), errors = [], files = [];
  for (const [metric, file] of Object.entries(METRICS)) for (const [bed, folder] of Object.entries(BEDS)) {
    if (metric !== 'rent' && bed !== 'all') continue; // listing counts and rent cuts are kept for all apartments together
    const url = `${BASE}/${folder}/${file}_${folder}.zip`;
    try {
      const rows = await fetchCsv(url); files.push(`${file}_${folder}: ${rows.length}`);
      for (const r of rows) { const k = keyOf(r.name), a = areas.get(k) || { name: r.name, borough: r.borough, type: r.type, rent: {}, inventory: null, cuts: null }; if (metric === 'rent') a.rent[bed] = r.series; else a[metric] = r.series; if (!a.borough && r.borough) a.borough = r.borough; if (!a.type && r.type) a.type = r.type; areas.set(k, a); }
    } catch (e) { errors.push(e.message); }
  }
  const list = [...areas.values()].filter((a) => a.rent.all && a.rent.all.some(([, v]) => v != null));
  const through = list.reduce((m, a) => { const last = [...a.rent.all].reverse().find(([, v]) => v != null); return last && last[0] > m ? last[0] : m; }, '');
  return { v: 1, built_at: new Date().toISOString(), through, areas: list, errors, files };
}
// The latest value of a series, the value twelve months before it, and the change between them.
function latest(series) {
  if (!series) return null;
  let i = series.length - 1; while (i >= 0 && series[i][1] == null) i--; if (i < 0) return null;
  const now = series[i], prev = i >= 12 ? series[i - 12] : null, was = prev && prev[1] != null ? prev[1] : null;
  return { month: now[0], value: now[1], year_ago: was, change: was ? (now[1] - was) / was : null };
}
// The area that fits a building: its neighborhood by name where the names agree, otherwise its borough.
function areaFor(data, neighborhood, borough) {
  if (!data || !data.areas) return null;
  const byKey = new Map(data.areas.map((a) => [keyOf(a.name), a])), tries = [];
  const n = String(neighborhood || ''); if (n) { tries.push(n, ...n.split(/[-\/]| and /)); }
  for (const t of tries) { const k = keyOf(t); if (!k) continue; const hit = byKey.get(k) || byKey.get(k.replace(/^(north|south|east|west) /, '')); if (hit && /neighbou?rhood|submarket/i.test(hit.type || 'neighborhood')) return hit; if (hit) return hit; }
  const b = keyOf(String(borough || '').replace(/^the /i, '')); return b ? (byKey.get(b) || null) : null;
}
function summary(a) {
  if (!a) return null;
  const beds = {}; for (const b of Object.keys(BEDS)) { const l = latest(a.rent[b]); if (l) beds[b] = l; }
  return { name: a.name, borough: a.borough, type: a.type, slug: keyOf(a.name).replace(/ /g, '-'), rent: beds, inventory: latest(a.inventory), cuts: latest(a.cuts) };
}
module.exports = { load, areaFor, summary, latest, keyOf, parse, unzipFirst, BEDS };
