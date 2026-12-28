'use strict';
/* Single-page front end. No build step, no dependencies. */
const S = { me: null, cfg: null, unread: 0, referrals: 0 };
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } } };
const main = document.getElementById('main');
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => (n == null ? '—' : '$' + Number(n).toLocaleString('en-US'));
const num = (v) => Number(v).toLocaleString('en-US');
const short = (n) => (n == null ? '—' : n >= 1e9 ? '$' + (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? '$' + (n / 1e6).toFixed(2) + 'M' : '$' + Math.round(n / 1e3) + 'K');
const pct = (n) => (n == null ? '—' : Number(n).toFixed(2) + '%');
const plural = (n, one, many) => `${Number(n || 0).toLocaleString('en-US')} ${Number(n) === 1 ? one : many}`;
// Reads figures as people type them: "$12,500,000", "9.2M", "750k", "5 million", "18 units". Returns null for blank and NaN when unreadable.
function parseFigure(v) {
  let t = String(v ?? '').trim().toLowerCase().replace(/[$,\s]/g, '');
  if (!t) return null;
  t = t.replace(/(units?|keys?|sf|sqft|squarefeet|%|percent|days?|years?|yrs?|x)$/, '');
  const m = t.match(/^(-?\d*\.?\d+)(k|thousand|m|mm|mil|mn|million|b|bn|billion)?$/);
  if (!m) return NaN;
  return Number(m[1]) * ({ k: 1e3, thousand: 1e3, m: 1e6, mm: 1e6, mil: 1e6, mn: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9 }[m[2]] || 1);
}
const size = (l) => (l.units ? `${l.units.toLocaleString()} ${l.asset_type === 'Hospitality' ? 'keys' : 'units'}` : l.sqft ? `${l.sqft.toLocaleString()} SF` : '—');
const day = (s) => (s ? new Date(s.replace(' ', 'T') + 'Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '');
const when = (s) => (s ? new Date(s.replace(' ', 'T') + 'Z').toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const bytes = (n) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
const STATUS = { draft: ['Draft', 'quiet'], pending: ['In review', 'hold'], live: ['Live', 'live'], under_contract: ['Under contract', 'hold'], sold: ['Sold', 'quiet'], withdrawn: ['Withdrawn', 'quiet'], rejected: ['Needs changes', 'stamp'] };
const tag = (status) => `<span class="tag ${STATUS[status][1]}">${STATUS[status][0]}</span>`;
const redact = (cls = '') => `<span class="redact ${cls}" role="img" title="Shown after you sign the confidentiality agreement" aria-label="Hidden until you sign the confidentiality agreement"></span>`;

function toast(msg, err) {
  const t = $('#toast'); t.textContent = msg; t.className = 'show' + (err ? ' err' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.className = ''; }, err ? 15000 : 3500); // errors stay long enough to read; a click dismisses them
}
document.getElementById('toast').addEventListener('click', (e) => { e.currentTarget.className = ''; });
// Runs a button's action once: the button is disabled while it works, and any error is shown.
async function act(btn, fn) {
  if (btn.disabled) return; btn.disabled = true;
  try { await fn(); } catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
}
async function api(method, url, body) {
  const opt = { method, headers: {}, credentials: 'same-origin' };
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const r = await fetch(url, opt);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(data.error || 'Something went wrong. Try again.'); e.status = r.status; e.data = data; throw e; }
  return data;
}
const formData = (form) => {
  const o = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === 'checkbox') { if (el.dataset.multi) { (o[el.name] ||= []); if (el.checked) o[el.name].push(el.value); } else o[el.name] = el.checked; }
    else o[el.name] = el.value;
  }
  return o;
};
function onSubmit(form, fn) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('button[type=submit]', form); if (btn) btn.disabled = true;
    $$('[aria-invalid]', form).forEach((el) => el.removeAttribute('aria-invalid'));
    try { await fn(formData(form)); }
    catch (err) {
      toast(err.message, true);
      const bad = err.data && err.data.field && form.elements[err.data.field]; // point at the field the server could not accept
      if (bad && bad.focus) { bad.setAttribute('aria-invalid', 'true'); bad.focus(); }
    } finally { if (btn) btn.disabled = false; }
  });
  form.addEventListener('input', (e) => e.target.removeAttribute && e.target.removeAttribute('aria-invalid'));
}
function go(path) { history.pushState(null, '', path); render(); }
const needLogin = () => { if (!S.me) { go('/login?next=' + encodeURIComponent(location.pathname + location.search)); return true; } return false; };
const opts = (arr, sel, any) => (any ? `<option value="">${any}</option>` : '') + arr.map((a) => { const [v, t] = Array.isArray(a) ? a : [a, a]; return `<option value="${esc(v)}"${String(sel ?? '') === String(v) ? ' selected' : ''}>${esc(t)}</option>`; }).join('');

function nav() {
  const here = location.pathname;
  const cur = (href) => here === href || here.startsWith(href + '/') || (href === '/data' && (here.startsWith('/property') || here.startsWith('/nyc/') || ['/transactions', '/loans', '/air-rights', '/rankings', '/distressed', '/lender-match', '/map'].includes(here)));
  const a = (href, text) => `<a href="${href}"${cur(href) ? ' aria-current="page"' : ''}>${text}</a>`;
  // Four sections on the left; listing and the account on the right. Markets, forum and pricing live in the footer.
  const dash = `<a href="/dashboard"${cur('/dashboard') || cur('/admin') ? ' aria-current="page"' : ''}>Dashboard${S.unread ? `<span class="dot" aria-label="${plural(S.unread, 'unread alert', 'unread alerts')}">${S.unread}</span>` : ''}</a>`;
  $('#nav').innerHTML = a('/deals', 'Deals') + (S.cfg.nycData ? a('/data', 'Data') : '') + a('/news', 'News') + a('/lenders', 'Lenders') +
    (S.me
      ? '<a class="btn sm push" href="/list">List a deal</a>' + dash + '<button class="linkbtn" id="logout">Sign out</button>'
      : `<a class="push" href="/list"${cur('/list') ? ' aria-current="page"' : ''}>List a deal</a>` + a('/login', 'Sign in') + '<a class="btn sm" href="/signup">Create account</a>');
  const lo = $('#logout'); if (lo) lo.onclick = async () => { await api('POST', '/api/auth/logout'); S.me = null; S.unread = 0; go('/'); };
  const ct = $('#contact'); if (ct) { ct.innerHTML = (S.cfg.contactEmail ? '<a href="/contact">Contact</a>' : '') + (S.me ? '<a href="/" id="logout2" class="phone-only">Sign out</a>' : '<a href="/signup" class="phone-only">Create account</a>'); const l2 = $('#logout2'); if (l2) l2.onclick = (e) => { e.preventDefault(); e.stopPropagation(); $('#logout').click(); }; }
}

// ------------------------------------------------------------ the tape
function tape(listings, caption, opt = {}) {
  if (!listings.length) return `<div class="empty"><h3>No deals match these filters</h3><p class="muted">Widen the filters, or save the search as a buy box and we will alert you when a matching deal is listed.</p><div class="row"><a class="btn ghost" href="/deals">Clear filters</a></div></div>`;
  return `<table class="tape">${caption ? `<caption>${caption}</caption>` : ''}
  <thead><tr><th>No.</th><th>Deal</th><th>Market</th><th>Type</th><th class="num">Size</th><th class="num">Asking</th><th class="num">Cap rate</th><th>Offered by</th><th>Address</th></tr></thead>
  <tbody>${listings.map((l) => `<tr data-href="${l.path || `/deals/${l.id}`}">
    <td class="no" data-label="No.">${l.deal_no}</td>
    <td class="c-title"><a href="${l.path || `/deals/${l.id}`}">${esc(l.title)}</a>${l.is_new ? '<span class="tag new">New</span>' : ''}${l.status === 'under_contract' ? tag('under_contract') : ''}${l.early ? '<span class="tag live">Early access</span>' : ''}${l.featured ? '<span class="tag feat">Featured</span>' : ''}${l.is_portfolio ? '<span class="tag quiet">Portfolio</span>' : ''}${l.is_sample ? '<span class="tag quiet">Sample</span>' : ''}</td>
    <td data-label="Market">${esc(l.city)}, ${l.state}</td><td data-label="Type">${esc(l.asset_type)}</td>
    <td class="num" data-label="Size">${size(l)}</td><td class="num" data-label="Asking">${short(l.price)}</td><td class="num" data-label="Cap rate">${pct(l.cap_rate)}</td>
    <td class="c-src">${esc(l.deal_type_label)}</td><td class="c-addr" data-label="Address">${opt.open ? '<span class="tag live">Open to you</span>' : redact()}</td></tr>`).join('')}</tbody></table>
  ${opt.open ? '' : '<p class="hint">A black bar marks what is shown after you sign the confidentiality agreement for that deal.</p>'}`;
}
main.addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-href]');
  if (tr && !e.target.closest('a,button,input,select')) go(tr.dataset.href);
});

// ------------------------------------------------------------ photo stamp
// Every photo is stamped with the logo in its lower right corner before it leaves the browser, so the copy the site stores and shows is always the stamped one.
// Large photos are also brought down to 2,400 pixels on the long side.
let stampLogo = null;
const stampImage = () => stampLogo || (stampLogo = new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => { stampLogo = null; rej(new Error('the logo could not be loaded. Try again.')); }; i.src = '/logo-stamp.svg'; }));
async function stampPhoto(file) {
  let bmp; try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { throw new Error('this photo could not be read. Use a JPG, PNG or WebP.'); }
  const k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height)), w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.drawImage(bmp, 0, 0, w, h);
  const logo = await stampImage(), lw = Math.round(Math.min(Math.max(w * 0.24, 130), 520, w * 0.6)), lh = Math.round(lw * 48 / 195.05), m = Math.round(Math.max(8, w * 0.025));
  g.globalAlpha = 0.94; g.drawImage(logo, w - lw - m, h - lh - m, lw, lh); g.globalAlpha = 1;
  const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.88));
  if (!blob) throw new Error('this photo could not be prepared. Try another.');
  return blob;
}

// ------------------------------------------------------------ prompts
// One small dialog at a time, each shown once per browser. Closing it, pressing Escape or following a link inside it all dismiss it.
function prompt(key, html) {
  if (store.get(key) || document.querySelector('dialog.prompt') || typeof HTMLDialogElement === 'undefined') return;
  store.set(key, '1');
  const d = document.createElement('dialog'); d.className = 'prompt'; d.setAttribute('aria-labelledby', 'prompt-h');
  d.innerHTML = `<button type="button" class="linkbtn x" aria-label="Close">Close</button>${html}`;
  d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('a, button:not([type=submit])')) d.close(); });
  d.addEventListener('close', () => d.remove());
  document.body.append(d); d.showModal();
}
// A visitor who is not signed in sees this once, after they have shown interest: a second deal or a third news article.
function joinPrompt(counter, after) {
  if (S.me) return;
  const n = Number(store.get(counter) || 0) + 1; store.set(counter, String(n));
  if (n >= after && !store.get('subscribed')) prompt('joinPrompt', `<h2 id="prompt-h">Get the next deal before it is gone</h2><p>New off-market buildings, sent the day they are listed${S.cfg.whatsapp ? ', by email and WhatsApp' : ', by email'}. Free, and one tap to stop.</p>${captureForm('popup')}<p class="small muted">Already a member? <a href="/login?next=${encodeURIComponent(location.pathname)}">Sign in</a></p>`);
}
function welcomePrompt() {
  prompt(`welcome:${S.me.id}`, `<h2 id="prompt-h">Welcome to ${esc(S.cfg.siteName)}</h2><p>${S.cfg.whatsapp ? 'Two steps' : 'One step'} and deals start coming to you:</p><ol><li><b>Set up a buy box.</b> Say what you buy and you hear about matching deals first. Without one you hear about every deal, later.</li>${S.cfg.whatsapp ? '<li><b>Connect WhatsApp.</b> One tap, and new deals reach your phone the moment they are listed.</li>' : ''}</ol><div class="row"><button type="button" class="btn">Set up my buy box</button>${S.cfg.whatsapp ? '<a class="btn ghost" href="/alerts">Connect WhatsApp</a>' : ''}</div>`);
}

// ------------------------------------------------------------ pages
// A row of buildings drawn in the logo's own lines: outlined blocks divided into panes, with one pane filled the way the mark's corner is.
// The filled panes come and go slowly, a building at a time, like deals arriving on the desk.
function skyline() {
  const C = 16, blocks = [[3, 5, [[1, 3]]], [2, 3, [[0, 1]]], [4, 7, [[2, 2], [0, 5]]], [3, 4, [[2, 3]]], [2, 6, [[1, 1]]], [5, 3, [[3, 2]]], [3, 8, [[1, 4], [2, 7]]], [2, 4, [[0, 2]]], [4, 5, [[3, 4]]], [3, 3, [[1, 0]]]];
  const H = 8 * C + 2; let x = 1, n = 0, out = '';
  for (const [cols, rows, lit] of blocks) {
    const w = cols * C, h = rows * C, y = H - h - 1; let lines = '';
    for (let i = 1; i < cols; i++) lines += `M${x + i * C} ${y}V${y + h}`;
    for (let j = 1; j < rows; j++) lines += `M${x} ${y + j * C}H${x + w}`;
    out += `<path class="sk-pane" d="${lines}"/>${lit.map(([cx, cy]) => `<rect class="sk-lit sk-${(n++ % 6) + 1}" x="${x + cx * C}" y="${y + cy * C}" width="${C}" height="${C}"/>`).join('')}<rect class="sk-wall" x="${x}" y="${y}" width="${w}" height="${h}"/>`;
    x += w + 10;
  }
  return `<svg class="skyline" viewBox="0 0 ${x - 9} ${H}" aria-hidden="true" focusable="false">${out}</svg>`;
}
async function home() {
  const [{ listings, total, new_week: fresh }, st] = await Promise.all([api('GET', '/api/listings?per=8'), api('GET', '/api/stats').catch(() => null)]);
  const site = esc(S.cfg.siteName), figs = st && st.deals >= 10 && st.sales >= 100 ? [[st.deals.toLocaleString('en-US'), 'off-market deals live now'], st.asking && [short(st.asking), 'total asking price of live deals'], [st.sales.toLocaleString('en-US'), 'NYC building sales reported in News'], st.filings >= 100 && [st.filings.toLocaleString('en-US'), 'new building plans reported in News']].filter(Boolean) : [];
  main.innerHTML = `
  <section class="hero">
    <div><h1>Off-market deals, straight to you.</h1>${skyline()}</div>
    <div><p>Buildings for sale that are never advertised, offered by owners and their brokers. Free to browse. The address opens when you sign.</p>
      <div class="row"><a class="btn" href="/deals">${total > 1 ? `Browse ${total} deals` : 'Browse deals'}</a><a class="btn ghost" href="/alerts">Get deal alerts</a></div>
      <p class="owner">Own a building? <a href="/list">Sell it quietly.</a> No public listing and no address shown. Buyers sign before they see it.</p></div>
  </section>
  ${figs.length >= 2 ? `<dl class="proof">${figs.map(([n, t]) => `<div><dt>${esc(t)}</dt><dd>${esc(n)}</dd></div>`).join('')}</dl>` : ''}
  ${alertsBand('home')}
  ${total ? tape(listings, `Latest deals${fresh ? ` <span class="tag new">${fresh} new this week</span>` : ''}`) : '<div class="empty"><h3>Nothing is on the desk yet</h3><p class="muted">The first deals are being reviewed. Leave your email above and you hear the day one is listed, or list a deal of your own.</p><div class="row"><a class="btn" href="/alerts">Get deal alerts</a><a class="btn ghost" href="/list">List a deal</a></div></div>'}
  ${total > listings.length ? `<p class="pager"><span class="muted small">Showing ${listings.length} of ${total}</span><a href="/deals">See every deal</a></p>` : ''}
  ${S.cfg.nycData ? `<p class="share boros"><span class="muted">New York City</span>${BOROS.map((b) => `<a href="/nyc/${b[2]}">${b[1]}</a>`).join('')}<a href="/data">All data</a></p>` : ''}
  <ol class="steps">
    <li><h3>Find a deal</h3><p class="muted">Every deal shows the market, size, asking price and cap rate. The address and the seller stay hidden.</p></li>
    <li><h3>Sign the confidentiality agreement</h3><p class="muted">One signature opens that deal's room: the address, the seller's notes and the documents the seller has uploaded.</p></li>
    <li><h3>Deal with the seller</h3><p class="muted">Message the owner or their broker through the site and submit an offer with your price, deposit and timing.</p></li>
  </ol>
  <section class="about"><h2>About the desk</h2><p>${site} is a private marketplace for buildings that are for sale but not advertised. Owners and their brokers list here because nothing identifying is shown in public: no address, no owner, no broker. A buyer signs a confidentiality agreement for one deal, and that deal's room opens. Every deal is reviewed before it goes live. From there, buyers and sellers connect directly.</p><p><a href="/about">How ${site} works</a></p></section>
  ${S.me ? `<section class="band dark"><div><h2>Tell us what you buy</h2><p>Save a buy box and matching deals reach you first, before they open to everyone.</p></div><a class="btn inv" href="/dashboard?tab=boxes">Set up a buy box</a></section>`
    : `<section class="band dark"><div><h2>The next deal, in your inbox</h2><p>One email the day a building is listed${S.cfg.whatsapp ? ', and WhatsApp if you want it' : ''}. Free.</p></div>${store.get('subscribed') ? '<a class="btn inv" href="/alerts">Manage alerts</a>' : captureForm('home-foot')}</section>`}`;
}
function aboutPage() {
  const site = esc(S.cfg.siteName);
  main.innerHTML = `<div class="prose"><h1>About ${site}</h1>
  <p class="lede">${site} is a private marketplace for buildings that are for sale but not advertised, with the public record for every lot in New York City beside them.</p>
  <h2>For buyers</h2><p>Browsing is free and needs no account. Each deal shows its market, type, size, asking price and cap rate. The address, the documents and the people behind the deal stay hidden until you sign that deal's confidentiality agreement, which takes a minute and is recorded with your name and the time. Then you message the seller's side and make offers through the site.</p>
  <h2>For owners and brokers</h2><p>Listing is free. Nothing identifying is shown in public, every buyer signs before seeing the address, and you see everyone who signed. Each deal is reviewed, including the lister's authority to offer it, before it goes live. <a href="/list">List a deal</a></p>
  <h2>The data</h2><p>Ownership, deeds and mortgages, violations, permits, liens and recorded sales are read from New York City and New York State records. News is written from recorded deeds and filed building plans. <a href="/data">See the data</a></p>
  <h2>Deal alerts</h2><p>New deals are sent by email${S.cfg.whatsapp ? ' and WhatsApp' : ''} the day they are listed. <a href="/alerts">Get deal alerts</a></p>
  ${S.cfg.contactEmail ? `<h2>Contact</h2><p><a href="/contact">Reach the ${site} team</a></p>` : ''}</div>`;
}

async function deals() {
  const p = new URLSearchParams(location.search), c = S.cfg, g = (k) => p.get(k) || '';
  const data = await api('GET', '/api/listings?' + p.toString());
  const pages = Math.max(1, Math.ceil(data.total / data.per));
  const link = (pg) => { const n = new URLSearchParams(p); n.set('page', pg); return '/deals?' + n; };
  const AREAS = [['nyc', 'All of New York City'], ['manhattan', 'Manhattan'], ['brooklyn', 'Brooklyn'], ['queens', 'Queens'], ['bronx', 'The Bronx'], ['staten-island', 'Staten Island']];
  const moreOn = ['state', 'deal_type', 'price_min', 'price_max', 'units_min', 'cap_min', 'portfolio'].some((k) => g(k));
  main.innerHTML = `<h1>Deals${data.new_week ? ` <span class="tag new">${data.new_week} new this week</span>` : ''}</h1>${alertsBand('deals', true)}
  <form class="filters" id="f">
    <div class="wide"><label for="q">Search</label><input id="q" name="q" value="${esc(g('q'))}" placeholder="City, state or keyword"></div>
    <div><label for="ar">Area</label><select id="ar" name="area"><option value="">Anywhere</option><optgroup label="New York City">${opts(AREAS, g('area'))}</optgroup><option value="outside"${g('area') === 'outside' ? ' selected' : ''}>Outside New York City</option></select></div>
    <div><label for="at">Property type</label><select id="at" name="asset_type">${opts(c.assetTypes, g('asset_type'), 'Any')}</select></div>
    <div><label for="so">Sort</label><select id="so" name="sort">${opts([['newest', 'Newest'], ['price_asc', 'Price, low to high'], ['price_desc', 'Price, high to low'], ['cap_desc', 'Cap rate'], ['units_desc', 'Units']], g('sort') || 'newest')}</select></div>
    <div class="row"><button class="btn" type="submit">Apply</button><a href="/deals">Clear</a></div>
    <details class="more"${moreOn ? ' open' : ''}><summary>More filters: price, size, state</summary><div class="morein">
      <div><label for="pmin">Min price</label><input id="pmin" name="price_min" inputmode="numeric" value="${esc(g('price_min'))}"></div>
      <div><label for="pmax">Max price</label><input id="pmax" name="price_max" inputmode="numeric" value="${esc(g('price_max'))}"></div>
      <div><label for="um">Min units</label><input id="um" name="units_min" inputmode="numeric" value="${esc(g('units_min'))}"></div>
      <div><label for="cm">Min cap rate %</label><input id="cm" name="cap_min" inputmode="decimal" value="${esc(g('cap_min'))}"></div>
      <div><label for="st">State</label><select id="st" name="state">${opts(c.states, g('state'), 'Any')}</select></div>
      <div><label for="dt">Offered by</label><select id="dt" name="deal_type">${opts(Object.entries(c.dealTypes), g('deal_type'), 'Any')}</select></div>
      <div><label class="check"><input type="checkbox" name="portfolio" ${g('portfolio') === '1' ? 'checked' : ''}><span>Portfolios only</span></label></div>
    </div></details>
  </form>
  <div class="pager"><span class="muted small">${plural(data.total, 'deal', 'deals')}${data.total ? `, page ${data.page} of ${pages}` : ''}</span><button class="btn ghost sm" id="savebox">Save this search as a buy box</button></div>
  ${tape(data.listings)}
  ${pages > 1 ? `<div class="pager"><span></span><span class="row">${data.page > 1 ? `<a class="btn ghost sm" href="${link(data.page - 1)}">Previous</a>` : ''}${data.page < pages ? `<a class="btn ghost sm" href="${link(data.page + 1)}">Next</a>` : ''}</span></div>` : ''}`;
  $('#f').addEventListener('submit', (e) => {
    e.preventDefault(); const o = formData(e.target), n = new URLSearchParams();
    $$('[aria-invalid]', e.target).forEach((el) => el.removeAttribute('aria-invalid'));
    for (const [k, v] of Object.entries(o)) {
      if (k === 'portfolio') { if (v) n.set(k, '1'); continue; }
      if (!v || (k === 'sort' && v === 'newest')) continue;
      if (/price|units|cap/.test(k)) {
        const f = parseFigure(v); // an unreadable figure stops the search, so it is never run as if no limit was set
        if (Number.isNaN(f)) { const el = e.target.elements[k]; el.setAttribute('aria-invalid', 'true'); el.focus(); toast(`We could not read "${v}". Enter a number such as 5,000,000 or 5M.`, true); return; }
        n.set(k, String(f));
      } else n.set(k, v);
    }
    go('/deals' + (n.toString() ? '?' + n : ''));
  });
  $('#savebox').onclick = async () => {
    if (!S.me) store.set('saveSearch', '1'); // carry the request through sign-in
    if (needLogin()) return;
    if (!g('asset_type') && !g('state') && !g('price_min') && !g('price_max')) { toast('Choose a property type, a state (under More filters) or a price range first, then save the search.', true); return; }
    try {
      await api('POST', '/api/criteria', { name: [g('asset_type') || 'Any type', g('state') || 'any state'].join(', '), asset_types: g('asset_type') ? [g('asset_type')] : [], states: g('state') ? [g('state')] : [], deal_types: g('deal_type') ? [g('deal_type')] : [], price_min: g('price_min'), price_max: g('price_max'), units_min: g('units_min'), cap_min: g('cap_min') });
      toast('Saved as a buy box. Alerts are on.');
    } catch (err) { toast(err.message, true); }
  };
  if (S.me && store.get('saveSearch')) { store.set('saveSearch', ''); $('#savebox').click(); }
}

const ndaText = () => { const site = esc(S.cfg.siteName), fee = esc(String(S.cfg.feePct)); return `<p><b>Summary.</b> You agree to keep this deal confidential, not to go around ${site} or the listing party, and to pay ${site} a fee of ${fee}% of the purchase price at closing if you or an affiliate buys this property.</p>
<p><b>Confidentiality, non-circumvention and fee agreement.</b> By signing, you ("Buyer") agree with the seller of this property, with any broker listing it (together, the "Listing Party"), and with the operator of ${site} ("${site}"), as follows.</p>
<p>1. <b>Confidential information.</b> All information in the deal room, including the property address, the identity of the owner, rent rolls, financial statements and offering materials, and the fact that the property is available (the "Information"), is confidential. Buyer will use it only to evaluate a purchase of the property.</p>
<p>2. <b>Permitted sharing.</b> Buyer may share the Information only with its partners, lenders, attorneys and advisers who need it for that evaluation and who are bound to keep it confidential. Buyer is responsible for any breach by them.</p>
<p>3. <b>No contact.</b> Buyer will not contact the property's owner, tenants, staff or lenders, or visit the property, except through ${site} or with the Listing Party's consent.</p>
<p>4. <b>Non-circumvention.</b> For 24 months from the date of signing, Buyer will not, directly or through an affiliate, partner, nominee or anyone acting with it, buy, contract to buy, finance, lease as a whole, or acquire any interest in the property or in the entity that owns it, or negotiate with the owner about doing so, except in a transaction in which ${site} and the Listing Party are recognised and paid as this agreement and the listing provide.</p>
<p>5. <b>${site} fee.</b> If, within 24 months from the date of signing, Buyer or anyone described in paragraph 4 closes on the purchase of the property, of any part of it, or of a controlling interest in the entity that owns it, Buyer will pay ${site} a fee equal to ${fee}% of the gross purchase price. The fee is earned at closing, is due at closing, and will be shown on the closing statement. It is owed whether or not the deal was completed through the site, and it is separate from, and in addition to, any commission owed to a listing or cooperating broker. No fee is owed if no closing occurs.</p>
<p>6. <b>Capacity.</b> Buyer is acting as a principal, or as a licensed broker for a principal it has named to the Listing Party. Buyer will not claim a commission from the seller unless the seller has agreed to one in writing.</p>
<p>7. <b>No warranty.</b> The Information is provided without any representation or warranty. Buyer will rely on its own review. Nothing in the Information is an offer, and no one is bound to sell until a contract is signed.</p>
<p>8. <b>Return.</b> On request, Buyer will delete or return the Information and confirm that it has done so.</p>
<p>9. <b>Remedies.</b> Money damages may not be enough for a breach of paragraphs 1 to 4, so a court may also order Buyer to comply. If Buyer breaches paragraph 4 or does not pay the fee when due, Buyer will also pay interest at 9% a year and the reasonable legal fees and costs of collecting it.</p>
<p>10. <b>Who may enforce.</b> The seller, the Listing Party and ${site} may each enforce this agreement.</p>
<p>11. <b>Term.</b> The confidentiality obligations last two years from the date of signing. Paragraphs 4, 5 and 9 apply to any closing within their 24-month period and survive until the fee is paid.</p>
<p>12. <b>General.</b> New York law governs this agreement, and disputes will be heard in the state or federal courts in New York County. Buyer agrees that typing its name and submitting this form is its signature, recorded with the date, time and network address, and has the same effect as a signature on paper.</p>`; };

// The one house format every deal is presented in: our name, our layout, nobody else's logo or contact details.
async function dealBook(id) {
  const l = (await api('GET', `/api/listings/${id}`)).listing, site = esc(S.cfg.siteName), link = `${location.origin}/deals/${l.id}`;
  if (!l.access.unlocked) return go(`/deals/${id}`);
  const row = (k, v) => (v || v === 0) ? `<tr><th scope="row">${k}</th><td>${v}</td></tr>` : '';
  main.innerHTML = `<article class="book"><p class="noprint"><a href="/deals/${l.id}">Back to the deal</a> <button class="btn sm" id="printbook" type="button">Print or save as PDF</button></p>
  <p class="small muted">${site} deal summary, ${esc(l.deal_no)}. Confidential.</p><h1>${esc(l.title)}</h1><p class="lead">${esc(l.address)}</p>
  <table class="list narrow facts"><tbody>${row('Asking price', money(l.price))}${row('Property type', esc(l.asset_type))}${row('Market', `${esc(l.city)}, ${esc(l.state)}`)}${row('Units', l.units ? Number(l.units).toLocaleString() : '')}${row('Building area', l.sqft ? `${Number(l.sqft).toLocaleString()} SF` : '')}${row('Net operating income', l.noi ? money(l.noi) : '')}${row('Cap rate', l.cap_rate ? pct(l.cap_rate) : '')}${row('Year built', l.year_built || '')}${row('Offered', esc(l.deal_type_label || ''))}</tbody></table>
  <h2>Overview</h2><p class="pre">${esc(l.summary)}</p>
  ${l.details ? `<h2>Property and financial notes</h2><p class="pre">${esc(l.details)}</p>` : ''}
  ${l.photos.length ? `<h2>Photos</h2><div class="bookphotos">${l.photos.map((p) => `<img src="${p.url}" alt="Photo of the property">`).join('')}</div>` : ''}
  <h2>Next steps</h2><p>Questions, tours and offers all go through ${site}, in this deal's room: ${esc(link)}</p>
  <p class="small muted">Prepared by ${site} from information supplied by the owner or the owner's representative, which ${site} has not independently verified. Buyers should make their own inspection and analysis. This summary is confidential under the confidentiality and non-circumvention agreement you signed on ${site} and may not be passed on.</p></article>`;
  $('#printbook').onclick = () => window.print();
}
async function deal(id) {
  joinPrompt('dealViews', 2);
  let l;
  try { l = (await api('GET', `/api/listings/${id}`)).listing; }
  catch (e) {
    if (!(e.data && e.data.early)) throw e;
    main.innerHTML = `<div class="empty"><h1>This deal is in early access</h1><p class="muted">Buyers whose buy box matches it, and Pro members, see a new deal first. It opens to every member within a day.</p><div class="row">${S.me ? '<a class="btn" href="/dashboard?tab=boxes">Set up a buy box</a><a href="/pricing">See Pro</a>' : `<a class="btn" href="/login?next=${encodeURIComponent(location.pathname)}">Sign in</a>`}<a href="/deals">Browse deals</a></div></div>`;
    return;
  }
  const a = l.access, locked = !a.unlocked, here = encodeURIComponent(location.pathname);
  main.innerHTML = `${S.me && S.me.role === 'admin' && l.status === 'pending' ? `<div class="note info review-bar"><span><b>This deal is waiting for your review.</b> Members cannot see it yet.</span><span class="row"><button class="btn sm" data-quickrev="${l.id}">Approve and publish</button><a href="/admin">Other options</a></span></div>` : ''}<div class="deal"><div>
    <p class="muted small"><a href="/deals">Deals</a> / ${l.deal_no} ${tag(l.status)}${l.early ? '<span class="tag live">Early access</span>' : ''}${l.is_sample ? '<span class="tag quiet">Sample</span>' : ''}</p>
    <h1>${esc(l.title)}</h1>
    <p class="muted">${esc(l.city)}, ${l.state} &nbsp;|&nbsp; ${esc(l.asset_type)} &nbsp;|&nbsp; ${esc(l.deal_type_label)}${l.is_portfolio ? ` &nbsp;|&nbsp; Portfolio${l.property_count ? ` of ${l.property_count}` : ''}` : ''}</p>
    ${l.early && !a.owner ? `<p class="note info">Early access. You are seeing this deal before it opens to every member on ${when(l.public_at)}.</p>` : ''}
    <dl class="facts">
      <div><dt>Asking price</dt><dd>${money(l.price)}</dd></div><div><dt>Cap rate</dt><dd>${pct(l.cap_rate)}</dd></div>
      <div><dt>Net operating income</dt><dd>${money(l.noi)}</dd></div><div><dt>Size</dt><dd>${size(l)}</dd></div>
      ${l.units && l.price ? `<div><dt>Price per unit</dt><dd>${money(Math.round(l.price / l.units))}</dd></div>` : ''}
      ${l.sqft && l.price ? `<div><dt>Price per SF</dt><dd>${money(Math.round(l.price / l.sqft))}</dd></div>` : ''}
      ${l.sqft && l.units ? `<div><dt>Building area</dt><dd>${l.sqft.toLocaleString()} SF</dd></div>` : ''}
      ${l.year_built ? `<div><dt>Year built</dt><dd>${l.year_built}</dd></div>` : ''}
    </dl>
    ${l.photos.length ? `<div class="photos">${l.photos.map((p) => `<img src="${p.url}" alt="Photo of the property" loading="lazy">`).join('')}</div>`  : (l.aerials || []).length ? `<div class="photos aerials">${l.aerials.map((p) => `<figure><img src="${p.url}" alt="${esc(p.name)}" loading="lazy" width="1200" height="720"><figcaption class="muted small">${esc(p.name)}</figcaption></figure>`).join('')}</div>` : ''}
    <p class="pre">${esc(l.summary)}</p>
    <section class="room" id="room">
      <header><h2>Deal room</h2><span class="tag ${locked ? 'stamp' : 'live'}">${locked ? 'Confidential' : 'Open to you'}</span></header>
      <div class="body">
        <dl class="kv">
          <dt>Address</dt><dd>${locked ? redact('long') : esc(l.address)}</dd>
          <dt>${l.deal_type === 'broker' ? 'Listing broker' : 'Seller contact'}</dt><dd>${l.contact ? `${esc(l.contact.name)}${l.contact.company ? `, ${esc(l.contact.company)}` : ''}${l.contact.license ? ` <span class="muted small">(license ${esc(l.contact.license)})</span>` : ''}${l.contact.phone ? `, ${esc(l.contact.phone)}` : ''}${l.contact.email ? `, <a href="mailto:${esc(l.contact.email)}">${esc(l.contact.email)}</a>` : ''}` : locked ? redact() : `Message the seller below. Their direct phone and email are shown to Pro members, and to you once the seller accepts your offer. <a href="/pricing">See Pro</a>`}</dd>
          ${locked ? '' : `<dt>Deal summary</dt><dd><a href="/deals/${l.id}/book">${esc(S.cfg.siteName)} deal summary</a> <span class="muted small">print or save as PDF</span></dd>`}
          <dt>Documents</dt><dd>${locked ? `${l.doc_count ? `${plural(l.doc_count, 'file', 'files')} ` : ''}${redact('short')}` : (l.docs.length ? l.docs.map((d) => `<div><a href="${d.url}">${esc(d.name)}</a> <span class="muted small">${bytes(d.size)}</span></div>`).join('') : 'None uploaded yet')}</dd>
          ${locked ? '' : `<dt>Seller's notes</dt><dd class="pre">${esc(l.details) || '—'}</dd>${l.fee_terms ? `<dt>Commission terms</dt><dd>${esc(l.fee_terms)}</dd>` : ''}`}
          ${l.coop ? `<dt>Buyers' brokers</dt><dd>${l.coop === 'open' ? 'Welcome' : 'Principals only'}</dd>` : ''}
          ${!locked && S.cfg.nycData && l.state === 'NY' ? `<dt>Public records</dt><dd><a href="/property?q=${encodeURIComponent(l.address)}">Look up this building's ownership, debt and violations</a> <span class="muted small">(New York City only)</span></dd>` : ''}
        </dl>
        ${locked ? `<div id="nda">${l.approval === 'pending' ? `<p class="note info"><b>Your signature is recorded.</b> The lister approves each buyer on this deal. The deal room opens when they approve you, and we email you then.</p>` : l.approval === 'declined' ? `<p class="note">The lister did not open this deal room to you.</p>` : l.pending_signature ? `<p class="note info"><b>Your signature is recorded.</b> Confirm your email to open this deal room: we sent a link to ${esc(S.me.email)}. <button type="button" class="linkbtn" id="resend2">Send it again</button></p>` : S.me ? `
          <div class="ndatext" tabindex="0">${ndaText()}</div>
          <form id="ndaform" class="stack">
            <div><label for="sn">Type your full name to sign</label><input id="sn" name="signed_name" autocomplete="name" required placeholder="${esc(S.me.name)}"></div>
            <label class="check"><input type="checkbox" name="agree" required><span>I agree to this confidentiality agreement</span></label>
            <button class="btn" type="submit">Sign and open the deal room</button>
          </form>` : `<p><b>Sign to open the deal room.</b> The address, the documents and the seller's notes open as soon as your email is confirmed. Signing creates your free account.</p>
          <div class="ndatext" tabindex="0">${ndaText()}</div>
          <form id="joinform" class="stack">
            <div><label for="jn">Full name, which is your signature</label><input id="jn" name="name" autocomplete="name" required></div>
            <div><label for="je">Email</label><input id="je" name="email" type="email" autocomplete="email" required></div>
            <div><label for="jp">Choose a password</label><input id="jp" name="password" type="password" autocomplete="new-password" required minlength="10"><div class="hint">At least 10 characters.</div></div>
            <label class="check"><input type="checkbox" name="agree" required><span>I agree to this confidentiality agreement, and to the <a href="/terms" target="_blank" rel="noopener">terms</a> and <a href="/privacy" target="_blank" rel="noopener">privacy policy</a></span></label>
            <button class="btn" type="submit">Sign and open the deal room</button>
            <p class="small muted">Already a member? <a href="/login?next=${here}">Sign in</a>${S.cfg.google ? ` or <a href="/api/auth/google?next=${here}">continue with Google</a>` : ''}</p>
          </form>`}</div>` : ''}
      </div>
    </section>
    <div id="ctx"></div>
    ${a.owner ? '' : '<div id="after"></div>'}
  </div>
  <aside class="side stack${a.owner ? ' own' : ''}">
    <div><div class="muted small">Asking</div><div class="price">${money(l.price)}</div></div>
    ${a.owner ? `<p class="small muted">${l.viewer_is_admin ? 'You are viewing this deal as an admin.' : 'This is your deal.'} ${plural(l.views, 'view', 'views')}, ${plural(l.nda_count, 'signed agreement', 'signed agreements')}${l.request_count ? `, <a href="#reqs">${l.request_count} waiting for your approval</a>` : ''}, ${plural(l.match_count, 'matching buy box', 'matching buy boxes')}.${l.days_left != null ? ` Comes off the list in ${plural(l.days_left, 'day', 'days')} unless you confirm it.` : ''}</p>${l.review_note ? `<p class="note small">${esc(l.review_note)}</p>` : ''}<a class="btn" href="/list/${l.id}">Edit deal</a>`
      : `${l.my_offer ? `<p class="small">${l.my_offer.by === 'buyer' ? 'Your offer' : 'Their counter'}: <b>${money(l.my_offer.price)}</b>. ${esc(standing(l.my_offer, true, l.deal_type === 'broker' ? 'listing broker' : 'seller'))}.</p>` : ''}
         <button class="btn ghost" id="watch">${l.watching ? 'Remove from watchlist' : 'Save to watchlist'}</button>
         ${locked ? '<a class="btn" href="#room">Sign to open the deal room</a>' : `<a class="btn" href="#offer">${!l.my_offer ? 'Make an offer' : l.my_offer.status === 'accepted' ? 'See agreed terms' : l.my_offer.status === 'submitted' && l.my_offer.by === 'seller' ? 'Review the counter' : l.my_offer.status === 'submitted' ? 'See your offer' : 'Make a new offer'}</a>`}`}
    ${l.published_at ? `<p class="small muted">Listed ${day(l.published_at)}</p>` : ''}
    ${a.owner ? '' : `<div class="how"><h3>How the deal room works</h3><ol><li>Sign this deal's confidentiality agreement.</li><li>The address, documents and seller's notes open.</li><li>Message the ${l.deal_type === 'broker' ? 'listing broker' : 'seller'} and make an offer here.</li></ol>
      <p class="small muted">${esc(l.deal_type_label)}${l.coop ? `. Buyers' brokers: ${l.coop === 'open' ? 'welcome' : 'principals only'}` : ''}. Free to browse and to offer. A buyer who closes pays ${esc(S.cfg.siteName)} ${esc(String(S.cfg.feePct))}% of the price at closing.</p></div>`}
  </aside></div>${a.owner ? '<div id="after"></div>' : ''}`;
  $$('.aerials img').forEach((im) => { im.onerror = () => { const f = im.closest('figure'); if (f) f.remove(); }; });
  const w = $('#watch'); if (w) w.onclick = () => act(w, async () => { if (needLogin()) return; await api(l.watching ? 'DELETE' : 'POST', `/api/listings/${id}/watch`); toast(l.watching ? 'Removed from watchlist' : 'Saved to watchlist'); render(); });
  const nf = $('#ndaform'); if (nf) onSubmit(nf, async (o) => { const r = await api('POST', `/api/listings/${id}/nda`, o); toast(r.listing && r.listing.approval === 'pending' ? 'Signed. The lister will review your request.' : 'Signed. The deal room is open.'); render(); });
  const jf = $('#joinform'); if (jf) onSubmit(jf, async (o) => {
    let r; try { r = await api('POST', `/api/listings/${id}/join`, { ...o, accept_terms: o.agree, ref: store.get('ref') || '' }); }
    catch (e) { if (e.data && e.data.login) { toast('You already have an account with that email. Sign in to sign this agreement.', true); return go(`/login?next=${here}`); } throw e; }
    await refreshMe(); toast(r.signed ? 'Signed. The deal room is open.' : S.me && S.me.email_verified ? 'Signed. The lister will review your request.' : 'Signed. Confirm your email to open the deal room.'); render();
  });
  const rs2 = $('#resend2'); if (rs2) rs2.onclick = () => act(rs2, async () => { await api('POST', '/api/auth/resend-verification'); toast('Sent. Check your email.'); });
  // On a phone the action bar steps aside while the agreement itself is on screen.
  const bar = $('.side'), nd = $('#nda'); if (bar && nd && 'IntersectionObserver' in window) new IntersectionObserver((es) => bar.classList.toggle('away', es[0].isIntersecting)).observe(nd);
  if (!a.owner) api('GET', `/api/listings/${id}/context`).then((c) => {
    const box = $('#ctx'); if (!box || location.pathname.indexOf(`/deals/${id}`) !== 0) return;
    box.innerHTML = `${c.others.length ? `<h2>Other deals on the desk</h2><table class="list"><tbody>${c.others.map((o) => `<tr data-href="${o.path}"><td><a href="${o.path}">${esc(o.title)}</a>${o.is_new ? '<span class="tag new">New</span>' : ''}<div class="muted small">${esc(o.city)}, ${o.state} | ${esc(o.asset_type)} | ${size(o)}</div></td><td class="right"><b>${short(o.price)}</b><div class="muted small">${o.cap_rate ? `${pct(o.cap_rate)} cap` : ''}</div></td></tr>`).join('')}</tbody></table><p class="pager"><a href="/deals">See every deal</a></p>` : ''}`;
  }).catch(() => {});
  dealExtras(l);
  if (a.owner) await ownerPanel(l); else if (a.signed) buyerPanel(l);
}
// Share links for a public deal, and the analyst box. Only the public title and link are shared.
function dealExtras(l) {
  const room = $('#room'); if (!room) return;
  let html = '';
  if (l.status === 'live' && !l.early) {
    const url = `${location.origin}${l.path || `/deals/${l.id}`}`, text = `${l.title}, ${l.city}, ${l.state} (${l.deal_no})`;
    if (l.wa_post) html += `<fieldset class="form"><legend>WhatsApp post</legend><p id="wapost">${esc(l.wa_post)}</p><p><button class="btn ghost sm" type="button" id="wacopy">Copy post</button> <button class="btn ghost sm" type="button" id="watest">Send to my WhatsApp</button>${l.cover ? ` <a href="${esc(l.cover)}" target="_blank" rel="noopener">Open the photo</a>` : ''}</p></fieldset>`;
    html += `<p class="share small"><span class="muted">Share this deal</span><a href="https://wa.me/?text=${encodeURIComponent(`${text} ${url}`)}" target="_blank" rel="noopener">WhatsApp</a><a href="mailto:?subject=${encodeURIComponent(text)}&body=${encodeURIComponent(url)}">Email</a><button type="button" class="linkbtn" id="copylink" data-url="${esc(url)}">Copy link</button>${S.me && (S.me.role === 'admin' || l.access.owner) ? `<button type="button" class="linkbtn" id="copypost" data-post="${esc(`New on ${S.cfg.siteName}\n${l.title}\n${[`${l.city}, ${l.state}`, l.asset_type, money(l.price), l.units ? `${l.units} units` : '', l.cap_rate ? `${l.cap_rate}% cap` : ''].filter(Boolean).join(' | ')}\n\n${String(l.summary || '').slice(0, 280)}\n\nDetails and documents after a short confidentiality agreement:\n${url}`)}">Copy group post</button>` : ''}</p>`;
  }
  if (S.cfg.analyst) {
    const pro = S.me && (S.me.plan === 'pro' || S.me.role === 'admin');
    html += `<fieldset class="analyst"><legend>Ask the analyst</legend>${pro
      ? `<form id="askf" class="stack"><label for="askq">Your question about this deal</label><textarea id="askq" name="question" rows="2" maxlength="600" required placeholder="What is the price per unit, and what cap rate do I get at 5% under asking?"></textarea><div><button class="btn ghost" type="submit">Ask</button></div></form><div id="askout" class="answer" aria-live="polite"></div><p class="muted small">Answers are written by an AI model from the figures on this page${l.access.unlocked ? " and the seller's notes" : ''}. The address and the seller's name are never sent. Check every number before you rely on it.</p>`
      : `<p class="muted">Ask a question about this deal's numbers and get a written answer that shows its arithmetic. Part of Pro.</p><a class="btn ghost" href="${S.me ? '/pricing' : `/login?next=${encodeURIComponent(location.pathname)}`}">${S.me ? 'See Pro' : 'Sign in'}</a>`}</fieldset>`;
  }
  if (!l.access.unlocked && !l.pending_signature) html += `<details class="ask"><summary>Ask the desk a question before you sign</summary><form id="deskq" class="stack">
    ${S.me ? '' : '<div><label for="dqe">Your email</label><input id="dqe" name="email" type="email" autocomplete="email" required></div>'}
    <div><label for="dqq">Your question</label><textarea id="dqq" name="question" rows="3" maxlength="800" required placeholder="Is the building delivered vacant? What is the in-place rent roll?"></textarea>
    <div class="hint">Goes to the ${esc(S.cfg.siteName)} team, not the seller, and we answer by email. We cannot share the address, the owner or documents before you sign.</div></div>
    ${S.me ? '' : '<label class="check"><input type="checkbox" name="alerts" checked><span>Also email me new deals</span></label>'}
    <div><button class="btn ghost" type="submit">Send question</button></div></form></details>`;
  if (!html) return;
  room.insertAdjacentHTML('afterend', html);
  const dq = $('#deskq'); if (dq) onSubmit(dq, async (o) => { const r = await api('POST', `/api/listings/${l.id}/ask`, o); if (r.subscribed) store.set('subscribed', '1'); dq.outerHTML = `<p class="note info" role="status"><b>Sent.</b> We will answer by email, usually within one business day.${r.confirm ? ' We also sent a link to confirm your email for deal alerts.' : ''}</p>`; });
  const gp = $('#copypost'); if (gp) gp.onclick = async () => { try { await navigator.clipboard.writeText(gp.dataset.post); toast('Post copied. Paste it into your WhatsApp group.'); } catch { toast(gp.dataset.post); } };
  const wc = $('#wacopy'); if (wc) wc.onclick = async () => { try { await navigator.clipboard.writeText($('#wapost').textContent); toast('Post copied'); } catch { toast('Select the text and copy it'); } };
  const wt = $('#watest'); if (wt) wt.onclick = async () => { const x = await api('POST', `/api/admin/listings/${l.id}/wa-test`, {}); toast(x.sent ? `Sent as ${x.how} to the number ending ${x.ending}.` : x.why); };
  const cp = $('#copylink'); if (cp) cp.onclick = async () => { try { await navigator.clipboard.writeText(cp.dataset.url); toast('Link copied'); } catch { toast(cp.dataset.url); } };
  const f = $('#askf'); if (f) onSubmit(f, async (o) => { const out = $('#askout'); out.textContent = 'Working on it. This takes a few seconds.'; try { out.textContent = (await api('POST', `/api/listings/${l.id}/analyst`, o)).answer; } catch (e) { out.textContent = ''; throw e; } });
}
// ------------------------------------------------------------ negotiation: messages and offers in one timeline per buyer
const FIN = ['All cash', 'Financed, no contingency', 'Financing contingency', 'Assumption of existing debt'];
const termRows = (o) => [['Deposit', o.deposit != null ? money(o.deposit) : null], ['Due diligence', o.dd_days != null ? plural(o.dd_days, 'day', 'days') : null], ['Closing', o.closing_days != null ? `${plural(o.closing_days, 'day', 'days')} after due diligence` : null], ['Financing', o.financing || null]];
const offerTerms = (o) => termRows(o).filter((r) => r[1]).map((r) => `${r[0].toLowerCase()} ${esc(r[1])}`).join(', ');
const ofAsking = (price, asking) => (asking ? `${Math.round(price / asking * 100)}% of asking` : '');
// Where one offer stands, in words, from the reader's side.
function standing(o, asBuyer, lister) {
  const mine = (o.by === 'buyer') === asBuyer, them = asBuyer ? `the ${lister}` : 'the buyer';
  if (o.status === 'submitted') return mine ? `Waiting for ${them}` : 'Waiting for you';
  return { accepted: 'Terms agreed', declined: mine ? `Declined by ${them}` : 'You declined', withdrawn: mine ? 'You withdrew it' : `Withdrawn by ${them}`, superseded: 'Replaced by a later offer' }[o.status] || o.status;
}
function offerForm(id, from, asking, label, noteLabel) {
  const v = (k) => (from && from[k] != null ? esc(String(from[k])) : '');
  return `<form id="${id}" class="form oform"><div class="grid">
    <div><label for="${id}p">Price</label><input id="${id}p" name="price" inputmode="decimal" required placeholder="9,200,000 or 9.2M" value="${v('price')}">${asking ? `<p class="hint small">Asking is ${money(asking)}.</p>` : ''}</div>
    <div><label for="${id}d">Deposit</label><input id="${id}d" name="deposit" inputmode="decimal" placeholder="500,000 or 500K" value="${v('deposit')}"></div>
    <div><label for="${id}dd">Due diligence, days</label><input id="${id}dd" name="dd_days" inputmode="numeric" placeholder="30" value="${v('dd_days')}"></div>
    <div><label for="${id}c">Days to close after due diligence</label><input id="${id}c" name="closing_days" inputmode="numeric" placeholder="60" value="${v('closing_days')}"></div>
    <div class="full"><label for="${id}f">Financing</label><select id="${id}f" name="financing">${opts(FIN, from ? from.financing : '')}</select></div>
    <div class="full"><label for="${id}n">${noteLabel}</label><textarea id="${id}n" name="notes" maxlength="2000"></textarea></div>
  </div><p class="hint">${from ? 'The terms start from the offer on the table. Change what you want changed; the other side sees exactly these terms. ' : ''}Non-binding. Nothing is binding until a contract is signed.</p>
  <p class="row"><button class="btn" type="submit">${label}</button><button class="linkbtn" type="button" data-cancel>Cancel</button></p></form>`;
}
async function negotiation(el, l, buyerId, others = 0) {
  const qs = buyerId ? `?buyer=${buyerId}` : '';
  const d = await api('GET', `/api/listings/${l.id}/negotiation${qs}`), asBuyer = d.as_buyer, them = asBuyer ? `the ${d.lister}` : (d.buyer.name || 'the buyer');
  const offers = d.items.filter((x) => x.t === 'offer'), last = offers[offers.length - 1], open = last && last.status === 'submitted' ? last : null, agreed = offers.find((o) => o.status === 'accepted');
  const title = (o) => (o.mine ? (o.by === 'buyer' ? 'Your offer' : 'Your counter') : o.by === 'buyer' ? `Offer from ${esc(d.buyer.name || 'the buyer')}` : `Counter from the ${d.lister}`);
  let prev = null;
  const card = (o) => {
    const was = prev, rows = termRows(o), pr = was ? termRows(was) : null; prev = o;
    return `<div class="ocard${o === open ? ' open' : ''}${o.status === 'accepted' ? ' agreed' : ''}"><div class="ohead"><b>${title(o)}</b><time>${when(o.created_at)}</time><span class="tag ${o === open ? (o.mine ? 'quiet' : 'stamp') : o.status === 'accepted' ? 'live' : 'quiet'}">${esc(standing(o, asBuyer, d.lister))}</span></div>
      <div class="oprice">${money(o.price)}${was && was.price !== o.price ? ` <span class="was">was ${money(was.price)}</span>` : ''} <span class="muted small">${ofAsking(o.price, d.asking)}</span></div>
      <dl class="oterms">${rows.map((r, i) => `<div${pr && pr[i][1] !== r[1] ? ' class="chg"' : ''}><dt>${r[0]}</dt><dd>${r[1] ? esc(r[1]) : '<span class="muted">Not stated</span>'}${pr && pr[i][1] !== r[1] && pr[i][1] ? ` <span class="was">was ${esc(pr[i][1])}</span>` : ''}</dd></div>`).join('')}</dl>
      ${o.notes ? `<p class="pre small">${esc(o.notes)}</p>` : ''}${o.status === 'declined' && o.decline_note ? `<p class="small"><b>Reason:</b> ${esc(o.decline_note)}</p>` : ''}</div>`;
  };
  const state = agreed ? `Terms agreed at ${money(agreed.price)}.` : open ? (open.mine ? `Your ${open.by === 'buyer' ? 'offer' : 'counter'} of ${money(open.price)} is with ${esc(them)}.` : `${open.by === 'buyer' ? 'An offer' : 'A counter'} of ${money(open.price)} is waiting for your answer.`)
    : offers.length ? 'No offer is on the table right now.' : asBuyer ? 'No offer yet. Ask a question, or make an offer when you are ready.' : 'This buyer has not made an offer yet.';
  const canOffer = !agreed && (asBuyer ? d.deal_status === 'live' : offers.length && ['live', 'under_contract'].includes(d.deal_status));
  const offerLabel = !offers.length ? 'Make an offer' : open && !open.mine ? 'Counter' : open ? 'Change your terms' : asBuyer ? 'Make a new offer' : 'Send a counter';
  const agreedBox = agreed ? `<div class="note agreedbox"><h3>Agreed terms</h3><p><b>${money(agreed.price)}</b>${offerTerms(agreed) ? `, ${offerTerms(agreed)}` : ''}.</p>
    <p class="small"><b>Next steps.</b> ${asBuyer ? `The ${d.lister}'s contact details are now shown in the deal room above${l.contact && (l.contact.email || l.contact.phone) ? ` (${esc([l.contact.name, l.contact.email, l.contact.phone].filter(Boolean).join(', '))})` : ''}. Have your attorney prepare the contract with theirs.`
      : `Contact the buyer to move to contract: ${esc([d.buyer.name, d.buyer.company, d.buyer.email, d.buyer.phone].filter(Boolean).join(', '))}. When the contract is signed, <a href="/list/${l.id}">mark the deal under contract</a>.`}</p>
    <p class="small muted">These terms are not binding until a contract is signed. At closing the buyer pays ${esc(S.cfg.siteName)} ${esc(String(S.cfg.feePct))}% of the purchase price, as set out in the confidentiality agreement.</p>
    <p><button class="btn ghost sm" type="button" data-copyterms>Copy the agreed terms</button></p></div>` : '';
  el.innerHTML = `<p class="negstate${open && !open.mine ? ' turn' : ''}">${state}</p>
    <div class="timeline" tabindex="0">${d.items.length ? d.items.map((x) => (x.t === 'offer' ? card(x) : `<div class="msg${x.mine ? ' mine' : ''}"><b>${x.mine ? 'You' : esc(x.name)}</b><time>${when(x.created_at)}</time><p>${esc(x.body)}</p></div>`)).join('') : '<p class="muted small">Nothing here yet.</p>'}</div>
    ${agreedBox}
    <div class="negacts row">${open && !open.mine ? `<button class="btn" data-do="accepted">Accept ${money(open.price)}</button>` : ''}${canOffer ? `<button class="btn${open && !open.mine ? ' ghost' : offers.length ? ' ghost' : ''}" data-offerform>${offerLabel}</button>` : ''}${open && !open.mine ? '<button class="btn quiet" data-declineform>Decline</button>' : ''}${open && open.mine ? `<button class="btn quiet" data-do="withdrawn">Withdraw ${open.by === 'buyer' ? 'offer' : 'counter'}</button>` : ''}</div>
    <div class="negform"></div>
    <form class="stack msgform"><label for="mb${l.id}_${buyerId || ''}">Message to ${esc(them)}</label><textarea id="mb${l.id}_${buyerId || ''}" name="body" required maxlength="4000"></textarea>${canOffer ? `<div class="hint">A price typed in a message is not an offer. Use “${offerLabel}” to put terms on the table.</div>` : ''}<button class="btn sm ghost" type="submit">Send message</button></form>`;
  const tl = $('.timeline', el); tl.scrollTop = 1e6;
  const again = () => negotiation(el, l, buyerId, others), box = $('.negform', el);
  onSubmit($('.msgform', el), async (o) => { await api('POST', `/api/listings/${l.id}/messages${qs}`, o); toast('Message sent'); await again(); });
  const cp = $('[data-copyterms]', el); if (cp) cp.onclick = async () => { const t = `${d.title}: agreed terms ${money(agreed.price)}${offerTerms(agreed) ? ', ' + offerTerms(agreed).replace(/&amp;/g, '&') : ''}. Non-binding until a contract is signed.`; try { await navigator.clipboard.writeText(t); toast('Agreed terms copied'); } catch { toast(t); } };
  $$('[data-do]', el).forEach((b) => { b.onclick = () => act(b, async () => {
    const to = b.dataset.do, body = { status: to };
    if (to === 'accepted') {
      if (!confirm(`Accept ${money(open.price)}${offerTerms(open) ? ', ' + offerTerms(open).replace(/&amp;/g, '&') : ''}?\n\nThis agrees terms. It is not binding until a contract is signed.`)) return;
      if (!asBuyer && others > 0) body.decline_others = confirm(`${plural(others, 'other buyer has', 'other buyers have')} an open offer on this deal.\n\nPress OK to decline ${others === 1 ? 'it' : 'them'} now and tell ${others === 1 ? 'that buyer' : 'those buyers'} another offer was accepted.\nPress Cancel to keep ${others === 1 ? 'it' : 'them'} open as a backup.`);
    } else if (!confirm(`Withdraw your ${open.by === 'buyer' ? 'offer' : 'counter'} of ${money(open.price)}?`)) return;
    await api('PATCH', `/api/offers/${open.id}`, body); toast(to === 'accepted' ? 'Terms agreed. The other side has been told.' : 'Withdrawn'); render();
  }); });
  const of = $('[data-offerform]', el); if (of) of.onclick = () => {
    box.innerHTML = offerForm(`of${l.id}_${buyerId || ''}`, last || null, d.asking, !offers.length ? 'Submit offer' : open && !open.mine ? 'Send counter' : 'Send these terms', `Note for ${esc(them)}`);
    const f = $('form', box); $('[data-cancel]', f).onclick = () => { box.innerHTML = ''; };
    onSubmit(f, async (o) => {
      const send = { ...o, ...(buyerId ? { buyer: buyerId } : {}) };
      try { await api('POST', `/api/listings/${l.id}/offers`, send); }
      catch (e) { if (!(e.data && e.data.confirm) || !confirm(`${e.message}\n\nSend it anyway?`)) throw e; await api('POST', `/api/listings/${l.id}/offers`, { ...send, confirm: true }); }
      toast(!offers.length ? `Offer sent to ${them}` : open && !open.mine ? `Counter sent to ${them}` : `New terms sent to ${them}`); render();
    });
    f.scrollIntoView({ block: 'nearest' }); $('input', f).focus();
  };
  const df = $('[data-declineform]', el); if (df) df.onclick = () => {
    box.innerHTML = `<form class="stack"><label for="dn${open.id}">Reason for declining (optional, sent to ${esc(them)})</label><textarea id="dn${open.id}" name="note" maxlength="500" placeholder="For example: we need a shorter due diligence period."></textarea><p class="row"><button class="btn" type="submit">Decline ${money(open.price)}</button><button class="linkbtn" type="button" data-cancel>Cancel</button></p></form>`;
    const f = $('form', box); $('[data-cancel]', f).onclick = () => { box.innerHTML = ''; };
    onSubmit(f, async (o) => { await api('PATCH', `/api/offers/${open.id}`, { status: 'declined', note: o.note }); toast('Declined'); render(); });
    $('textarea', f).focus();
  };
}
const toOffer = () => { if (location.hash === '#offer') { const t = $('#offer'); if (t) t.scrollIntoView(); } };
async function buyerPanel(l) {
  $('#after').innerHTML = `<fieldset id="offer"><legend>Offers and messages with the ${l.deal_type === 'broker' ? 'listing broker' : 'seller'}</legend><div id="th"></div></fieldset>`;
  await negotiation($('#th'), l); toOffer();
}
// One row per buyer for the lister: who they are, the offer on the table, and whose move it is.
function byBuyer(offers) {
  const m = new Map();
  for (const o of [...offers].sort((a, b) => a.id - b.id)) m.set(`${o.listing_id}:${o.buyer_id}`, o); // the newest row of each negotiation
  return [...m.values()];
}
async function ownerPanel(l) {
  const [{ ndas, requests = [] }, { offers }] = await Promise.all([api('GET', `/api/listings/${l.id}/ndas`), api('GET', `/api/offers?listing=${l.id}`)]);
  const latest = new Map(byBuyer(offers.filter((o) => o.listing_id === l.id)).map((o) => [o.buyer_id, o])), lister = l.deal_type === 'broker' ? 'listing broker' : 'seller';
  const rank = (n) => { const o = latest.get(n.user_id); return !o ? 0 : o.status === 'accepted' ? 3e12 : o.status === 'submitted' ? 1e12 + o.price : o.price / 1e6; };
  const rows = [...ndas].sort((a, b) => rank(b) - rank(a)), openCount = rows.filter((n) => (latest.get(n.user_id) || {}).status === 'submitted').length;
  const cell = (label, html) => `<div><span class="lbl">${label}</span>${html}</div>`;
  const reqHtml = requests.length ? `<fieldset id="reqs"><legend>Waiting for your approval</legend><p class="muted small">These buyers signed the confidentiality agreement. They see nothing more until you approve them. You see their contact details once you do.</p>
    <div class="scroll"><table class="list"><thead><tr><th>Buyer</th><th>Signed</th><th></th></tr></thead><tbody>${requests.map((n) => `<tr><td><b>${esc(n.signed_name)}</b>${n.pof_verified ? '<span class="tag live">Funds verified</span>' : ''}${n.all_cash ? '<span class="tag quiet">Cash buyer</span>' : ''}<div class="muted small">${esc(n.company || '')} ${n.role === 'broker' ? '(broker)' : ''}</div>${n.buyer_profile ? `<div class="small pre muted">${esc(n.buyer_profile)}</div>` : ''}</td><td>${day(n.created_at)}${n.status === 'declined' ? '<div class="muted small">Declined</div>' : ''}</td><td class="right"><button class="btn sm" data-req="${n.user_id}" data-ok="1">Approve</button> ${n.status === 'declined' ? '' : `<button class="btn ghost sm" data-req="${n.user_id}" data-ok="0">Decline</button>`}</td></tr>`).join('')}</tbody></table></div></fieldset>` : '';
  $('#after').innerHTML = `${reqHtml}<fieldset id="offer"><legend>Buyers and offers</legend>${rows.length ? `<p class="muted small">One row per buyer who signed, best open offer first. Open a row to see the whole negotiation with that buyer and to accept, counter, decline or message.</p>
    <div class="cmp"><div class="cmp-h"><div>Buyer</div><div>Price</div><div>Deposit</div><div>Due diligence</div><div>Closing</div><div>Financing</div><div>Where it stands</div><div></div></div>
    ${rows.map((n) => { const o = latest.get(n.user_id); return `<div class="cmp-r${o && o.status === 'submitted' && o.by === 'buyer' ? ' turn' : ''}">
      ${cell('Buyer', `<b>${esc(n.signed_name)}</b>${n.pof_verified ? '<span class="tag live">Funds verified</span>' : ''}${n.all_cash ? '<span class="tag quiet">Cash buyer</span>' : ''}<div class="muted small">${esc(n.company || '')} ${n.role === 'broker' ? '(broker)' : ''}</div><div class="small">${esc(n.email)} ${esc(n.phone || '')}</div>${n.buyer_profile ? `<div class="small pre muted">${esc(n.buyer_profile)}</div>` : ''}`)}
      ${o ? `${cell(o.by === 'buyer' ? 'Their price' : 'Your counter', `<b>${money(o.price)}</b><div class="muted small">${ofAsking(o.price, l.price)}${o.by === 'seller' ? ', your counter' : ''}</div>`)}${cell('Deposit', o.deposit != null ? money(o.deposit) : '<span class="muted">—</span>')}${cell('Due diligence', o.dd_days != null ? plural(o.dd_days, 'day', 'days') : '<span class="muted">—</span>')}${cell('Closing', o.closing_days != null ? plural(o.closing_days, 'day', 'days') : '<span class="muted">—</span>')}${cell('Financing', esc(o.financing || '—'))}${cell('Where it stands', `${esc(standing(o, false, lister))}<div class="muted small">${when(o.created_at)}</div>`)}`
        : `<div class="none muted">Signed ${day(n.created_at)}. No offer yet.</div>`}
      <div><button class="btn ${o && o.status === 'submitted' && o.by === 'buyer' ? '' : 'ghost '}sm" data-buyer="${n.user_id}">${o && o.status === 'submitted' && o.by === 'buyer' ? 'Review offer' : o ? 'Open' : 'Message'}</button></div></div>`; }).join('')}</div>
    ${latest.size ? '<p><button class="linkbtn" id="csv" type="button">Download offer summary (CSV)</button> <span class="muted small">to share with your client or keep on file.</span></p>' : ''}
    <div id="th"></div>` : '<p class="muted">No one has signed the confidentiality agreement yet. Buyers appear here when they do, and their offers show beside their names.</p>'}</fieldset>`;
  const openBuyer = async (id, scroll) => {
    const n = rows.find((x) => String(x.user_id) === String(id)); if (!n) return;
    $$('.cmp-r').forEach((r) => r.classList.toggle('sel', !!$(`[data-buyer="${id}"]`, r)));
    const o = latest.get(n.user_id), th = $('#th');
    th.innerHTML = `<h3 class="sub">Negotiation with ${esc(n.signed_name)}</h3><div></div>`;
    await negotiation($('div', th), l, n.user_id, openCount - (o && o.status === 'submitted' ? 1 : 0));
    if (scroll) th.scrollIntoView({ block: 'start' });
  };
  $$('[data-buyer]').forEach((b) => { b.onclick = () => openBuyer(b.dataset.buyer, true); });
  $$('[data-req]').forEach((b) => { b.onclick = () => act(b, async () => { await api('POST', `/api/listings/${l.id}/requests/${b.dataset.req}`, { approve: b.dataset.ok === '1' }); toast(b.dataset.ok === '1' ? 'Approved. The deal room is open to them.' : 'Declined.'); render(); }); });
  const csv = $('#csv'); if (csv) csv.onclick = () => {
    const q2 = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`, head = ['Buyer', 'Company', 'Email', 'Phone', 'Funds verified', 'Latest terms from', 'Price', 'Percent of asking', 'Deposit', 'Due diligence days', 'Days to close', 'Financing', 'Status', 'Date', 'Note'];
    const lines = rows.filter((n) => latest.has(n.user_id)).map((n) => { const o = latest.get(n.user_id); return [n.signed_name, n.company, n.email, n.phone, n.pof_verified ? 'Yes' : 'No', o.by === 'buyer' ? 'Buyer' : 'Lister', o.price, l.price ? Math.round(o.price / l.price * 100) + '%' : '', o.deposit, o.dd_days, o.closing_days, o.financing, standing(o, false, lister), day(o.created_at), o.notes].map(q2).join(','); });
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([[head.map(q2).join(','), ...lines].join('\r\n')], { type: 'text/csv' })); a.download = `BD-${1000 + l.id}-offers.csv`; a.click(); URL.revokeObjectURL(a.href);
  };
  const want = new URLSearchParams(location.search).get('buyer'), first = rows.find((n) => { const o = latest.get(n.user_id); return o && o.status === 'submitted' && o.by === 'buyer'; });
  if (want) await openBuyer(want, true); else { if (first && rows.length === 1) await openBuyer(first.user_id, false); toOffer(); }
}
// Dashboard: one row per negotiation, with whose move it is and one button.
function negotiationRows(offers, lister) {
  const rows = byBuyer(offers).sort((a, b) => (b.status === 'submitted') - (a.status === 'submitted') || b.id - a.id);
  if (!rows.length) return `<p class="muted">${lister ? 'No offers on your deals yet.' : 'No offers yet. Open a deal room and make an offer from there.'}</p>`;
  return rows.map((o) => { const word = o.deal_type === 'broker' ? 'listing broker' : 'seller', st = standing(o, !lister, word), mine = (o.by === 'buyer') !== lister, turn = o.status === 'submitted' && !mine;
    return `<div class="card-row neg-row"><div><a href="/deals/${o.listing_id}${lister ? `?buyer=${o.buyer_id}` : ''}#offer"><b>${esc(o.title)}</b></a>${lister ? `<div class="small">${esc(o.buyer_name)}${o.buyer_company ? `, ${esc(o.buyer_company)}` : ''}</div>` : ''}<div class="muted small">${when(o.created_at)}</div></div>
      <div><b>${money(o.price)}</b> <span class="muted small">${mine ? (o.by === 'buyer' ? 'your offer' : 'your counter') : o.by === 'buyer' ? 'their offer' : `the ${word}'s counter`}${o.asking ? `, ${ofAsking(o.price, o.asking)}` : ''}</span><div class="small">${offerTerms(o)}</div><div><span class="tag ${turn ? 'stamp' : o.status === 'accepted' ? 'live' : 'quiet'}">${esc(st)}</span></div></div>
      <div><a class="btn ${turn ? '' : 'ghost '}sm" href="/deals/${o.listing_id}${lister ? `?buyer=${o.buyer_id}` : ''}#offer">${turn ? (o.by === 'buyer' ? 'Review offer' : 'Review counter') : o.status === 'accepted' ? 'See agreed terms' : 'Open'}</a></div></div>`; }).join('');
}
// ------------------------------------------------------------ list a deal
async function listDeal(id) {
  if (!S.me && !id) { // a short start: a few fields make the draft and the account together
    const c0 = S.cfg;
    main.innerHTML = `<h1>List a deal</h1><p class="lede">For owners, and for brokers with a listing. Free to list. Nothing is public until we review it, and buyers see no address, no names and no documents until they sign.</p>
    <form id="sf" class="form"><fieldset><legend>Start with the basics</legend><div class="grid">
      <div><label for="s1">You are</label><select id="s1" name="lister_capacity">${opts([['owner', 'The owner'], ['agent', "The owner's authorized representative"], ['broker', 'The listing broker']], 'owner')}</select></div>
      <div><label for="s2">Property type</label><select id="s2" name="asset_type">${opts(c0.assetTypes, 'Multifamily')}</select></div>
      <div class="full"><label for="s3">Property address</label><input id="s3" name="address" required autocomplete="off"><div class="hint">Never shown in public. A buyer sees it only after signing the confidentiality agreement.</div></div>
      <div><label for="s4">City or borough</label><input id="s4" name="city" required placeholder="Brooklyn"></div>
      <div><label for="s5">State</label><select id="s5" name="state">${opts(c0.states, 'NY')}</select></div>
      <div><label for="s6">Asking price</label><input id="s6" name="price" inputmode="decimal" required placeholder="12,500,000 or 12.5M"></div>
      <div><label for="s7">Units or keys, if any</label><input id="s7" name="units" inputmode="numeric"></div>
      <div class="full"><label for="s8">Owner of record</label><input id="s8" name="owner_of_record" required><div class="hint">The name on the deed. Only our reviewers see it, to confirm authority to sell.</div></div>
      <div><label for="s9">Your name</label><input id="s9" name="contact_name" autocomplete="name" required></div>
      <div><label for="s10">Email</label><input id="s10" name="contact_email" type="email" autocomplete="email" required></div>
      <div><label for="s11">Phone</label><input id="s11" name="contact_phone" autocomplete="tel"></div>
      <div id="slic" hidden><label for="s12">Broker license number and state</label><input id="s12" name="license_no"></div>
      <div class="full"><label class="check"><input type="checkbox" name="accept_terms" required><span>I accept the <a href="/terms" target="_blank" rel="noopener">terms</a> and <a href="/privacy" target="_blank" rel="noopener">privacy policy</a></span></label></div>
    </div></fieldset>
    <p><button class="btn" type="submit">Save my draft</button> <a href="/login?next=%2Flist">I already have an account</a></p>
    <p class="hint">This saves a private draft and creates your account from your email. Next you add a public summary, photos and documents, then send it for review. ${esc(c0.siteName)} earns ${esc(String(c0.feePct))}% from the buyer at closing; your commission is separate and untouched.</p></form>
    <ol class="steps"><li><h3>Enter the deal</h3><p class="muted">The basics now. The public summary, photos and deal room documents on the next screen.</p></li>
    <li><h3>We review it</h3><p class="muted">Every deal is checked before it goes live, including your authority to offer it. You get an email with the result.</p></li>
    <li><h3>Buyers sign, then see it</h3><p class="muted">A buyer signs a confidentiality agreement, recorded with their name and the time, before anything identifying is shown. You see everyone who signed.</p></li></ol>`;
    const cap = $('#s1'); cap.onchange = () => { $('#slic').hidden = cap.value !== 'broker'; }; cap.onchange();
    onSubmit($('#sf'), async (o) => {
      let r; try { r = await api('POST', '/api/listings/start', { ...o, ref: store.get('ref') || '' }); }
      catch (e) { if (e.data && e.data.login) { toast('You already have an account with that email. Sign in to list this deal.', true); return go('/login?next=%2Flist'); } throw e; }
      await refreshMe(); toast('Draft saved. We emailed you a link to choose a password.'); go(`/list/${r.id}`);
    });
    return;
  }
  if (needLogin()) return;
  const c = S.cfg, l = id ? (await api('GET', `/api/listings/${id}`)).listing : {}, v = (k) => esc(l[k] ?? '');
  const ct = l.contact || { name: S.me.name, phone: S.me.phone, email: S.me.email }, live = ['live', 'under_contract'].includes(l.status);
  main.innerHTML = `<h1>${id ? 'Edit deal' : 'List a deal'}</h1>
  <p class="small muted">${id ? '<a href="#files-step">Skip to photos, documents and sending for review</a>' : 'Step 1 of 3: the deal. Next: photos and documents, then send for review.'}</p>
  ${id && l.status === 'draft' && !l.summary ? '<p class="note info"><b>Your draft is saved.</b> Add a public summary, check the title we wrote for you, then add photos and documents and send it for review.</p>' : ''}
  <p class="muted">${id ? `${l.deal_no} ${tag(l.status)}` : 'Listing a deal is free. We review every deal before it goes live. Buyers see the address, your documents and your notes only after they sign the confidentiality agreement.'}</p>
  ${l.review_note ? `<p class="note">${esc(l.review_note)}</p>` : ''}
  ${l.status === 'pending' ? '<p class="note info">This deal is in review. We aim to review within one business day and will email you the result.</p>' : ''}
  ${live ? '<p class="note info">Changing the title, location, type, summary, address, notes or contact details sends a live deal back for review. Changes to the price and the numbers go live at once.</p>' : ''}
  <form id="lf" class="form">
    <fieldset><legend>Shown to everyone</legend><div class="grid">
      <div class="full"><label for="t">Public title</label><input id="t" name="title" value="${v('title')}" required maxlength="120"><div class="hint">Describe the deal without the address, for example "24-unit walk-up near the train".</div></div>
      <div><label for="dt">Offered by</label><select id="dt" name="deal_type">${opts(Object.entries(c.dealTypes), l.deal_type || (S.me.role === 'broker' ? 'broker' : 'direct'))}</select><div class="hint">Direct to owner: buyers deal with the owner or the owner's representative. Broker represented: a licensed broker is marketing it. For sale by owner: the owner is selling with no broker and no representative.</div></div>
      <div><label for="at">Property type</label><select id="at" name="asset_type">${opts(c.assetTypes, l.asset_type)}</select></div>
      <div><label for="ci">City or submarket</label><input id="ci" name="city" value="${v('city')}" required></div>
      <div><label for="st">State</label><select id="st" name="state">${opts(c.states, l.state, 'Choose')}</select></div>
      <div><label for="pr">Asking price</label><input id="pr" name="price" inputmode="decimal" value="${l.price ? l.price.toLocaleString('en-US') : ''}" required placeholder="12,500,000 or 12.5M"></div>
      <div><label for="no">Net operating income, annual</label><input id="no" name="noi" inputmode="decimal" value="${l.noi ? l.noi.toLocaleString('en-US') : ''}"></div>
      <div><label for="cr">Cap rate, %</label><input id="cr" name="cap_rate" inputmode="decimal" value="${v('cap_rate')}"><div class="hint">When income and price are both entered, the cap rate is calculated as net operating income divided by asking price, and anything typed here is replaced.</div></div>
      <div><label for="un">Units or keys</label><input id="un" name="units" inputmode="numeric" value="${v('units')}"></div>
      <div><label for="sf">Building area, SF</label><input id="sf" name="sqft" inputmode="numeric" value="${l.sqft ? l.sqft.toLocaleString('en-US') : ''}"></div>
      <div><label for="yb">Year built</label><input id="yb" name="year_built" inputmode="numeric" value="${v('year_built')}"></div>
      <div><label class="check"><input type="checkbox" name="is_portfolio" ${l.is_portfolio ? 'checked' : ''}><span>This is a portfolio</span></label></div>
      <div><label for="pc">Properties in the portfolio</label><input id="pc" name="property_count" inputmode="numeric" value="${v('property_count')}"></div>
      <div class="full"><label for="su">Public summary</label><textarea id="su" name="summary" required maxlength="1200">${v('summary')}</textarea></div>
    </div></fieldset>
    <fieldset><legend>Shown only after a buyer signs</legend><div class="grid">
      <div class="full"><label for="ad">Property address</label><input id="ad" name="address" value="${v('address')}" required></div>
      <div><label for="lc">You are</label><select id="lc" name="lister_capacity">${opts([['owner', 'The owner'], ['agent', "The owner's authorized representative"], ['broker', 'The listing broker']], l.lister_capacity || (S.me.role === 'broker' ? 'broker' : 'owner'))}</select></div>
      <div><label for="oor">Owner of record</label><input id="oor" name="owner_of_record" value="${v('owner_of_record')}" required><div class="hint">The name on the deed. Only our reviewers see it, to confirm authority to sell.</div></div>
      <div><label for="coop">Buyers' brokers</label><select id="coop" name="coop">${[['', 'Not stated'], ['open', "Buyers' brokers welcome"], ['principals', 'Principals only']].map(([k, t]) => `<option value="${k}"${(l.coop || '') === k ? ' selected' : ''}>${t}</option>`).join('')}</select><p class="hint">Shown on the public deal page.</p></div>
      <div><label for="apb">Deal room access</label><select id="apb" name="approve_buyers"><option value="0"${l.approve_buyers ? '' : ' selected'}>Opens as soon as a buyer signs</option><option value="1"${l.approve_buyers ? ' selected' : ''}>I approve each buyer after they sign</option></select><p class="hint">Either way, no one sees the address or files without a signed confidentiality agreement.</p></div>
      <div><label for="fee">Commission terms</label><input id="fee" name="fee_terms" maxlength="300" value="${v('fee_terms')}" placeholder="Seller pays the listing commission; 1% to a buyer's broker"><p class="hint">Shown in the deal room, after a buyer signs.</p></div>
      <div class="full"><label for="de">Notes for buyers</label><textarea id="de" name="details" maxlength="8000">${v('details')}</textarea><div class="hint">Rent roll highlights, debt, reason for selling, how you want offers.</div></div>
      <div><label for="cn">Contact name</label><input id="cn" name="contact_name" value="${esc(ct.name || '')}"></div>
      <div><label for="cp">Contact phone</label><input id="cp" name="contact_phone" value="${esc(ct.phone || '')}"></div>
      <div class="full"><label for="ce">Contact email</label><input id="ce" name="contact_email" type="email" value="${esc(ct.email || '')}"><div class="hint">Buyers who sign can message you through the site. Your phone and email are shown to Pro members and to a buyer whose offer you accept.</div></div>
    </div></fieldset>
    <p><button class="btn" type="submit">${id ? 'Save changes' : 'Save and add files'}</button></p>
  </form>
  ${id ? `<fieldset class="form" id="files-step"><legend>Photos</legend><p class="hint">Shown to everyone. Avoid photos that give away the address. Each photo is stamped with the ${esc(S.cfg.siteName)} logo in its lower right corner when you add it. JPG, PNG or WebP, up to 12, 25 MB each.</p><div id="ph"></div><label for="phin">Add photos</label><input type="file" id="phin" accept="image/jpeg,image/png,image/webp" multiple></fieldset>
  <fieldset class="form"><legend>Deal room documents</legend><p class="hint">Rent roll, trailing-12 statement and other files buyers may open after they sign. Do not put another firm's offering memorandum here: buyers get the ${esc(S.cfg.siteName)} deal summary, built from this form, in its place. PDF, Excel, Word or CSV, up to 15, 25 MB each.</p><div id="dc"></div><label for="dcin">Add documents</label><input type="file" id="dcin" accept=".pdf,.xlsx,.xls,.docx,.csv" multiple></fieldset>
  <fieldset class="form"><legend>Original material, team only</legend><p class="hint">The offering memorandum or other source this deal was written up from. Only you and the ${esc(S.cfg.siteName)} team can open these. Buyers never see them, signed or not.</p><div id="src"></div><label for="srcin">Add original material</label><input type="file" id="srcin" accept=".pdf,.xlsx,.xls,.docx,.csv" multiple></fieldset>
  <fieldset class="form"><legend>Status</legend>
    <p>${l.match_count ? `<b>${l.match_count}</b> ${l.match_count === 1 ? 'buyer has' : 'buyers have'} a buy box this deal fits. They are alerted first when it goes live${c.earlyHours ? `, ${c.earlyHours} hours before it opens to everyone` : ''}.` : 'When it goes live, every member can see it and any buyer whose buy box it fits is alerted.'}</p>
    ${l.status === 'live' ? `<p class="muted" id="daysleft">Stays listed for ${plural(l.days_left, 'more day', 'more days')}. Confirm it is still available to restart the ${c.listingDays} days.</p>` : ''}
    ${['draft', 'rejected', 'withdrawn'].includes(l.status) && !l.terms_accepted ? '<label class="check"><input type="checkbox" id="lterms"><span>I accept the <a href="/listing-terms" target="_blank" rel="noopener">listing terms</a> and confirm I am authorized to offer this property</span></label>' : ''}
    <div class="row" id="st-actions"></div></fieldset>` : ''}`;
  onSubmit($('#lf'), async (o) => {
    const r = id ? await api('PATCH', `/api/listings/${id}`, o) : await api('POST', '/api/listings', o);
    toast(!id ? 'Draft saved. Add photos and documents, then send it for review.' : r.sent_for_review ? 'Saved. Because the public details changed, the deal is back in review.' : 'Changes saved');
    if (id) render(); else { S.toFiles = true; go(`/list/${r.listing.id}`); }
  });
  if (!id) return;
  if (S.toFiles) { S.toFiles = false; const f = $('#files-step'); if (f) f.scrollIntoView(); }
  const drawFiles = (x) => {
    $('#ph').innerHTML = x.photos.length ? `<ul class="thumbs">${x.photos.map((f) => `<li><img src="${f.url}" alt="${esc(f.name)}"><button class="linkbtn small" data-del="${f.id}">Remove photo</button></li>`).join('')}</ul>` : '<p class="muted small">None yet.</p>';
    $('#dc').innerHTML = (x.docs || []).length ? `<table class="list narrow"><tbody>${x.docs.map((f) => `<tr><td><a href="${f.url}" target="_blank" rel="noopener">${esc(f.name)}</a></td><td class="right muted small">${bytes(f.size)}</td><td class="right"><button class="linkbtn" data-del="${f.id}">Remove</button></td></tr>`).join('')}</tbody></table>` : '<p class="muted small">None yet.</p>';
    $('#src').innerHTML = (x.sources || []).length ? `<table class="list narrow"><tbody>${x.sources.map((f) => `<tr><td><a href="${f.url}" target="_blank" rel="noopener">${esc(f.name)}</a></td><td class="right muted small">${bytes(f.size)}</td><td class="right"><button class="linkbtn" data-del="${f.id}">Remove</button></td></tr>`).join('')}</tbody></table>` : '<p class="muted small">None yet.</p>';
    $$('[data-del]').forEach((b) => { b.onclick = () => act(b, async () => { await api('DELETE', `/api/files/${b.dataset.del}`); await reloadFiles(); }); });
  };
  // Only the file lists are redrawn after an upload, so anything typed in the form above is kept.
  const reloadFiles = async () => drawFiles((await api('GET', `/api/listings/${id}`)).listing);
  drawFiles(l);
  const up = (input, kind) => { input.onchange = async () => {
    const send = async (f) => {
      let body = f, type = f.type || 'application/octet-stream', name = f.name;
      if (kind === 'photo') { body = await stampPhoto(f); type = 'image/jpeg'; name = `${f.name.replace(/\.[^.]*$/, '')}.jpg`; }
      const r = await fetch(`/api/listings/${id}/files?kind=${kind}&name=${encodeURIComponent(name)}`, { method: 'PUT', headers: { 'Content-Type': type }, body });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'the upload failed.');
    };
    let failed = '';
    for (const f of input.files) {
      if (f.size > 25 * 1024 * 1024) { failed = `${f.name} is larger than 25 MB, so it was not uploaded.`; continue; }
      toast(`Uploading ${f.name}`);
      try { await send(f); } catch (e) { failed = `${f.name}: ${e instanceof TypeError ? 'the upload was interrupted. Try again.' : e.message}`; }
    }
    input.value = ''; await reloadFiles();
    toast(failed || 'Files added', !!failed);
  }; };
  up($('#phin'), 'photo'); up($('#dcin'), 'doc'); up($('#srcin'), 'source');
  const acts = { draft: [['pending', 'Send for review']], rejected: [['pending', 'Send for review again']], pending: [['withdrawn', 'Withdraw']], live: [['under_contract', 'Mark under contract'], ['sold', 'Mark sold'], ['withdrawn', 'Withdraw']], under_contract: [['live', 'Back to live'], ['sold', 'Mark sold']], withdrawn: [['pending', 'Send for review']], sold: [] }[l.status];
  const said = { pending: 'Sent for review. We will email you the result.', withdrawn: 'Deal withdrawn', under_contract: 'Marked under contract', sold: 'Marked sold', live: 'Back to live' };
  $('#st-actions').innerHTML = (l.status === 'live' ? '<button class="btn" id="reconf">Confirm still available</button>' : '') + acts.map(([to, t]) => `<button class="btn ${to === 'pending' ? '' : to === 'withdrawn' ? 'quiet' : 'ghost'}" data-to="${to}">${t}</button>`).join('') + `<a href="/deals/${id}">Preview the deal</a>${['draft', 'rejected', 'withdrawn'].includes(l.status) ? '<button class="linkbtn" id="deldeal">Delete deal</button>' : ''}`;
  const rc = $('#reconf'); if (rc) rc.onclick = () => act(rc, async () => { await api('POST', `/api/listings/${id}/confirm`); toast(`Confirmed. Listed for another ${c.listingDays} days.`); render(); });
  const dd = $('#deldeal'); if (dd) dd.onclick = () => act(dd, async () => { if (!confirm('Delete this deal? This cannot be undone.')) return; await api('DELETE', `/api/listings/${id}`); toast('Deal deleted'); go('/dashboard?tab=mine'); });
  $$('#st-actions [data-to]').forEach((b) => { b.onclick = () => act(b, async () => {
    if (b.dataset.to === 'withdrawn' && !confirm('Withdraw this deal? It comes off the list and must be reviewed again to return.')) return;
    if (b.dataset.to === 'pending' && $('#lterms') && !$('#lterms').checked) { toast('Tick the box to accept the listing terms first.', true); return; }
    await api('POST', `/api/listings/${id}/status`, { status: b.dataset.to, accept_listing_terms: !!$('#lterms')?.checked }); toast(said[b.dataset.to]); render();
  }); });
}

// ------------------------------------------------------------ dashboard
async function dashboard() {
  if (needLogin()) return;
  const raw = new URLSearchParams(location.search).get('tab') || ({ lender: 'loans' }[S.me.role] || 'deals');
  // Five sections. Older links to a single list (?tab=watch and so on) open the section that now holds it.
  const sellerFirst = ['seller', 'broker'].includes(S.me.role);
  const groups = { deals: sellerFirst ? ['mine', 'offers', 'rooms', 'watch'] : ['rooms', 'offers', 'watch', 'mine'], inbox: ['alerts', 'messages'] };
  const titles = { watch: 'Watchlist', rooms: 'Deal rooms', mine: 'My deals', alerts: 'Alerts', messages: 'Messages', offers: '' };
  const group = Object.keys(groups).find((g) => groups[g].includes(raw)) || raw;
  const tabs = [['deals', 'Deals'], ['boxes', 'Buy boxes'], ['inbox', `Inbox${S.unread ? ` (${S.unread})` : ''}`], ['loans', 'Loans'], ['account', 'Account']].concat(S.me.role === 'admin' ? [['admin', 'Admin']] : []);
  main.innerHTML = `<h1>Dashboard</h1><nav class="tabs" aria-label="Dashboard sections">${tabs.map(([k, t]) => `<a href="${k === 'admin' ? '/admin' : `/dashboard?tab=${k}`}"${k === group ? ' aria-current="page"' : ''}>${t}</a>`).join('')}</nav><div id="pane"></div>`;
  const c = S.cfg; let dashData;
  const show = async (tab, pane) => {
  if (tab === 'watch' || tab === 'rooms' || tab === 'mine') {
    const d = await (dashData ||= api('GET', '/api/dashboard'));
    if (tab === 'watch') pane.innerHTML = d.watchlist.length ? tape(d.watchlist) : '<div class="empty"><h3>Nothing saved yet</h3><p class="muted">Open a deal and choose "Save to watchlist".</p><a class="btn" href="/deals">Browse deals</a></div>';
    if (tab === 'rooms') pane.innerHTML = d.signed.length ? tape(d.signed, 'Deal rooms you have opened', { open: true }) : '<div class="empty"><h3>No deal rooms opened yet</h3><p class="muted">Sign the confidentiality agreement on a deal to open its room.</p></div>';
    if (tab === 'mine') pane.innerHTML = (d.mine.length ? `<div class="scroll"><table class="list"><thead><tr><th>Deal</th><th>Status</th><th class="right">Asking</th><th class="right">Views</th><th class="right">Agreements signed</th><th class="right">Offers</th><th></th></tr></thead><tbody>${d.mine.map((l) => `<tr><td><a href="/deals/${l.id}">${esc(l.title)}</a><div class="muted small">${l.deal_no}, ${esc(l.city)}, ${l.state}</div>${l.review_note ? `<div class="small note">${esc(l.review_note)}</div>` : ''}</td><td>${tag(l.status)}</td><td class="right">${short(l.price)}</td><td class="right">${l.views}</td><td class="right">${l.nda_count}</td><td class="right">${l.offer_count}</td><td><a class="btn ghost sm" href="/list/${l.id}">Edit</a></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty"><h3>You have not listed a deal</h3><p class="muted">Listing a deal is free. We review each one before it goes live.</p></div>') + '<p><a class="btn" href="/list">List a deal</a></p>';
  } else if (tab === 'boxes') {
    const { criteria } = await api('GET', '/api/criteria');
    const chk = (name, arr) => arr.map((a) => { const [v, t] = Array.isArray(a) ? a : [a, a]; return `<label class="check"><input type="checkbox" data-multi="1" name="${name}" value="${esc(v)}"><span>${esc(t)}</span></label>`; }).join('');
    const welcome = new URLSearchParams(location.search).get('welcome'); if (welcome) welcomePrompt();
    pane.innerHTML = `${welcome ? '<p class="note info">Welcome. Set up a buy box so we can match new deals to you the moment they are listed.</p>' : ''}${criteria.length ? `<div class="scroll"><table class="list"><thead><tr><th>Buy box</th><th>Looking for</th><th>Alerts</th><th></th></tr></thead><tbody>${criteria.map((b) => `<tr><td>${esc(b.name)}</td>
      <td class="small">${[b.asset_types.join(', ') || 'Any type', b.states.join(', ') || 'Any state', b.deal_types.map((d) => c.dealTypes[d]).join(', '), b.price_min != null || b.price_max != null ? `${b.price_min != null ? short(b.price_min) : 'Any'} to ${b.price_max != null ? short(b.price_max) : 'any'}` : '', b.units_min ? `${b.units_min}+ units` : '', b.cap_min ? `${b.cap_min}%+ cap` : ''].filter(Boolean).map(esc).join('; ')}</td>
      <td>${b.alerts ? 'On' : 'Off'} <button class="linkbtn small" data-togbox="${b.id}">${b.alerts ? 'Turn off' : 'Turn on'}</button></td><td class="acts"><button class="linkbtn" data-delbox="${b.id}">Delete</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">A buy box tells us what you buy. We alert you here and by email when a matching deal goes live.</p>'}
    <form id="bf" class="form"><fieldset><legend>New buy box</legend><div class="grid">
      <div class="full"><label for="bn">Name</label><input id="bn" name="name" placeholder="Sunbelt multifamily, 50+ units"></div>
      <div class="full"><label>Property types</label><div class="chips">${chk('asset_types', c.assetTypes)}</div></div>
      <div class="full"><label>Offered by</label><div class="chips">${chk('deal_types', Object.entries(c.dealTypes))}</div></div>
      <div class="full"><label>States</label><details><summary>Choose states (none selected means anywhere)</summary><div class="chips">${chk('states', c.states)}</div></details></div>
      <div><label for="b1">Min price</label><input id="b1" name="price_min" inputmode="numeric"></div><div><label for="b2">Max price</label><input id="b2" name="price_max" inputmode="numeric"></div>
      <div><label for="b3">Min units</label><input id="b3" name="units_min" inputmode="numeric"></div><div><label for="b4">Min cap rate %</label><input id="b4" name="cap_min" inputmode="decimal"></div>
    </div><p><button class="btn" type="submit">Save buy box</button></p></fieldset></form>`;
    onSubmit($('#bf'), async (o) => { await api('POST', '/api/criteria', o); toast('Buy box saved. Alerts are on.'); go('/dashboard?tab=boxes'); });
    $$('[data-delbox]').forEach((b) => { b.onclick = () => act(b, async () => { if (!confirm('Delete this buy box?')) return; await api('DELETE', `/api/criteria/${b.dataset.delbox}`); toast('Buy box deleted'); render(); }); });
    $$('[data-togbox]').forEach((b) => { b.onclick = () => act(b, async () => { const x = criteria.find((k) => String(k.id) === b.dataset.togbox); await api('PATCH', `/api/criteria/${x.id}`, { ...x, alerts: !x.alerts }); toast(x.alerts ? 'Alerts turned off for this buy box' : 'Alerts turned on for this buy box'); render(); }); });
  } else if (tab === 'alerts') {
    const { notifications } = await api('GET', '/api/notifications');
    pane.innerHTML = notifications.length ? `<table class="list"><tbody>${notifications.map((n) => `<tr><td>${n.is_read ? '' : '<span class="tag stamp">Unread</span> '}${n.listing_id ? `<a href="/deals/${n.listing_id}">${esc(n.body)}</a>` : ['loan', 'lender'].includes(n.kind) ? `<a href="/dashboard?tab=loans">${esc(n.body)}</a>` : esc(n.body)}</td><td class="right muted small">${when(n.created_at)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty"><h3>No alerts yet</h3><p class="muted">Save a buy box to be alerted when a matching deal is listed.</p></div>';
    if (S.unread) { await api('POST', '/api/notifications/read'); S.unread = 0; nav(); }
  } else if (tab === 'messages') {
    const { threads } = await api('GET', '/api/threads');
    pane.innerHTML = threads.length ? threads.map((t) => { const own = t.owner_id === S.me.id; return `<div class="card-row neg-row"><div><a href="/deals/${t.listing_id}${own ? `?buyer=${t.buyer_id}` : ''}#offer"><b>${esc(t.title)}</b></a></div><div>${own ? `${esc(t.buyer_name)}${t.buyer_company ? `, ${esc(t.buyer_company)}` : ''}` : 'With the lister'}<div class="muted small">${plural(t.count, 'message', 'messages')}, latest ${when(t.last_at)}</div></div><div><a class="btn ghost sm" href="/deals/${t.listing_id}${own ? `?buyer=${t.buyer_id}` : ''}#offer">Open</a></div></div>`; }).join('') + '<p class="muted small">Messages sit in the deal room, in the same timeline as the offers for that deal.</p>' : '<div class="empty"><h3>No messages yet</h3><p class="muted">Messages with a seller or a buyer appear here. Start one from a deal room.</p></div>';
  } else if (tab === 'offers') {
    const { offers } = await api('GET', '/api/offers');
    const made = offers.filter((o) => o.buyer_id === S.me.id), got = offers.filter((o) => o.owner_id === S.me.id);
    pane.innerHTML = `${got.length ? `<h2>Offers on your deals</h2>${negotiationRows(got, true)}` : ''}<h2>Offers you made</h2>${negotiationRows(made, false)}`;
  } else if (tab === 'loans') {
    const d = await api('GET', '/api/loan-requests'), pre = new URLSearchParams(location.search), deal = pre.get('deal');
    const line = (r) => `${esc(r.loan_type)}, ${esc(r.asset_type)}, ${r.city ? esc(r.city) + ', ' : ''}${r.state}${r.ltv ? `, ${r.ltv}% loan to value` : ''}`;
    const lenderFirst = !!d.lender_status || S.me.role === 'lender';
    const mineHtml = `<section class="dsec"><h2>Your loan requests</h2>${d.mine.length ? d.mine.map((r) => `<div class="card-row"><div><b>${money(r.amount)}</b> ${line(r)}<div class="muted small">Posted ${day(r.created_at)}${r.status === 'closed' ? ', closed' : ''}</div>${r.notes ? `<div class="small pre">${esc(r.notes)}</div>` : ''}</div>
      <div><div class="small muted">Lenders interested</div>${r.responses.length ? r.responses.map((x) => `<div class="resp"><b>${esc(x.name)}</b>${x.contact_name ? `, ${esc(x.contact_name)}` : ''}<div><a href="mailto:${esc(x.email)}">${esc(x.email)}</a>${x.phone ? ` &nbsp;${esc(x.phone)}` : ''}</div>${x.note ? `<div class="small pre">${esc(x.note)}</div>` : ''}</div>`).join('') : '<span class="muted">None yet. Lenders who are interested send you their contact details here.</span>'}</div>
      ${r.status === 'open' ? `<div><button class="linkbtn" data-closereq="${r.id}">Close request</button></div>` : ''}</div>`).join('') : '<p class="muted">Post what you need. Lenders whose programs fit are alerted, and the ones who are interested send you their contact details and indicative terms.</p>'}
    <form id="lr" class="form"><fieldset><legend>Post a loan request</legend><p class="muted small">Approved lenders in the directory see the request below without your name or contact details. You choose which lenders to contact.</p><div class="grid">
      <div><label for="l1">Loan type</label><select id="l1" name="loan_type">${opts(c.loanTypes)}</select></div><div><label for="l2">Property type</label><select id="l2" name="asset_type">${opts(c.assetTypes, pre.get('asset_type') || '')}</select></div>
      <div><label for="l3">City</label><input id="l3" name="city" value="${esc(pre.get('city') || '')}"></div><div><label for="l4">State</label><select id="l4" name="state">${opts(c.states, pre.get('state') || '', 'Choose')}</select></div>
      <div><label for="l8">Purchase price or property value (optional)</label><input id="l8" inputmode="numeric" placeholder="10,000,000 or 10M" value="${esc(pre.get('price') || '')}"></div><div><label for="l5">Loan amount</label><input id="l5" name="amount" inputmode="numeric" placeholder="6,500,000 or 6.5M" required></div>
      <div><label for="l6">Loan to value %</label><input id="l6" name="ltv" inputmode="decimal"><p class="hint small">The loan amount divided by the price or value above. Filled in for you when both are entered.</p></div>
      <div class="full"><label for="l7">Details</label><textarea id="l7" name="notes" maxlength="1500" placeholder="Business plan, timing, sponsor experience. Do not include the address.">${deal ? esc(`For deal BD-${1000 + Number(deal)} on ${S.cfg.siteName}.`) : ''}</textarea></div>
    </div><p><button class="btn" type="submit">Post loan request</button> <a href="/lenders">Browse lenders</a></p></fieldset></form></section>`;
    const openRows = d.open.map((r) => `<div class="card-row"><div><b>${money(r.amount)}</b> ${line(r)} ${r.fits === true ? '<span class="tag stamp">Fits your program</span>' : r.fits === false ? '<span class="tag quiet">Outside your program</span>' : ''}<div class="muted small">Posted ${day(r.created_at)}</div>${r.notes ? `<div class="small pre">${esc(r.notes)}</div>` : ''}</div>
      <div>${r.responded ? `<span class="tag quiet">Sent ${day(r.responded_at)}</span><div class="small pre">${r.my_note ? esc(r.my_note) : '<span class="muted">Contact details sent, no note.</span>'}</div><div class="muted small">The borrower has your name, email and phone and will contact you directly.</div>` : (d.is_lender ? `<label class="small" for="ln${r.id}">Indicative terms or a note to the borrower</label><textarea id="ln${r.id}" maxlength="1000" rows="2" placeholder="For example: 65% loan to value, 12 months, interest only."></textarea><div class="row"><button class="btn sm" data-respond="${r.id}">Send my details</button></div>` : '')}</div></div>`).join('');
    const lenderHtml = d.is_lender || S.me.role === 'admin' ? `<section class="dsec"><h2>Open loan requests from borrowers</h2><p class="muted small">Borrowers stay unnamed. When you send your details the borrower receives your name, email, phone and note, and contacts you directly. Requests a borrower closes leave this list.</p>${d.open.length ? openRows : '<p class="muted">No open requests right now. You are alerted here and by email when one fits your program.</p>'}</section>`
      : d.lender_status === 'pending' ? '<section class="dsec"><h2>Open loan requests from borrowers</h2><p class="note info">Your lender profile is in review. We check each new lender, usually within one business day, and alert you here and by email when it is live. Borrowers\' requests appear here once it is approved. <a href="/lenders#lp">View your profile</a></p></section>'
      : d.lender_status ? '<section class="dsec"><h2>Open loan requests from borrowers</h2><p class="note info">Your lender profile is not listed, so borrowers\' requests are not shown. <a href="/lenders#lp">Update your profile</a> to send it for review again.</p></section>'
      : '<p class="muted small">Are you a lender? Borrowers\' open requests are shown only to approved lenders. <a href="/lenders#lp">Add your lending program</a> to see and answer them.</p>';
    pane.innerHTML = lenderFirst ? lenderHtml + mineHtml : mineHtml + lenderHtml;
    const val = $('#l8'), amt = $('#l5'), ltv = $('#l6'), fill = () => { const v = parseFigure(val.value), x = parseFigure(amt.value); if (v > 0 && x > 0 && x <= v) ltv.value = String(Math.round(x / v * 1000) / 10); };
    val.oninput = fill; amt.oninput = fill;
    onSubmit($('#lr'), async (o) => { const r = await api('POST', '/api/loan-requests', o); toast(r.alerted ? `Loan request posted. ${plural(r.alerted, 'lender', 'lenders')} whose program fits ${r.alerted === 1 ? 'has' : 'have'} been alerted.` : 'Loan request posted. No lender in the directory fits it yet; lenders who join later will see it.'); render(); });
    $$('[data-closereq]').forEach((b) => { b.onclick = () => act(b, async () => { if (!confirm('Close this loan request? Lenders will no longer see it.')) return; await api('POST', `/api/loan-requests/${b.dataset.closereq}/close`); toast('Loan request closed'); render(); }); });
    $$('[data-respond]').forEach((b) => { b.onclick = () => act(b, async () => { await api('POST', `/api/loan-requests/${b.dataset.respond}/respond`, { note: $(`#ln${b.dataset.respond}`).value }); toast('Sent. The borrower now has your contact details and note.'); render(); }); });
  } else if (tab === 'account') {
    const u = S.me, link = `${location.origin}/signup?ref=${u.ref_code}`;
    const contact = c.contactEmail ? `<a href="mailto:${esc(c.contactEmail)}">${esc(c.contactEmail)}</a>` : 'our team';
    pane.innerHTML = `<dl class="kv"><dt>Plan</dt><dd><b>${u.plan === 'pro' ? 'Pro' : 'Free'}</b> ${u.plan === 'pro' ? (c.billingEnabled ? '<button class="linkbtn" id="portal">Manage billing</button>' : '') : '<a href="/pricing">See Pro</a>'}</dd></dl>
    <form id="af" class="form"><div class="grid">
      <div><label for="an">Name</label><input id="an" name="name" value="${esc(u.name)}" required><div class="hint">You sign confidentiality agreements with this name.</div></div>
      <div><label for="ac">Company</label><input id="ac" name="company" value="${esc(u.company)}"></div>
      <div><label for="ap">Phone</label><input id="ap" name="phone" value="${esc(u.phone)}"></div><div><label for="ae">Email</label><input id="ae" value="${esc(u.email)}" disabled>${c.requireVerified ? `<div class="hint">${u.email_verified ? 'Confirmed' : 'Not confirmed yet'}</div>` : ''}</div>
      <div class="full"><label for="bp">About you as a buyer</label><textarea id="bp" name="buyer_profile" maxlength="1500" placeholder="What you buy, recent purchases, source of capital">${esc(u.buyer_profile)}</textarea><div class="hint">Sellers see this when you sign for their deal.${u.pof_verified ? ' Your proof of funds is verified.' : ` To be marked "Funds verified", send proof of funds to ${contact}.`}</div></div>
      <div class="full"><label class="check"><input type="checkbox" name="all_cash" ${u.all_cash ? 'checked' : ''}><span>I can close all cash</span></label></div>
      ${c.dealEmails ? `<div class="full"><label class="check"><input type="checkbox" name="deal_emails" ${u.deal_emails ? 'checked' : ''}><span>Email me new deals</span></label><div class="hint">With no buy box you hear about every new deal. Once you set up a buy box, you hear only about deals that fit it, and you hear first.</div></div>` : ''}
    </div>
    <fieldset><legend>Change password</legend><div class="grid">
      <div><label for="a1">Current password</label><input id="a1" name="current_password" type="password" autocomplete="current-password"></div>
      <div><label for="a2">New password</label><input id="a2" name="new_password" type="password" autocomplete="new-password"><div class="hint">At least 10 characters. Changing it signs you out everywhere else.</div></div>
    </div></fieldset><p><button class="btn" type="submit">Save changes</button></p></form>
    ${c.whatsapp ? `<fieldset class="form"><legend>WhatsApp</legend><div id="wabox">${u.whatsapp
      ? `<p>Connected to the number ending ${esc(u.whatsapp_ending)}. ${u.whatsapp_deals ? 'New deals arrive on WhatsApp, and you can message the assistant there about deals, agreements, offers, calls and tours.' : 'New deals on WhatsApp are off. Send START in the chat to turn them back on.'}</p><p><button class="btn ghost" type="button" id="waoff">Disconnect WhatsApp</button></p>`
      : `<p class="muted">Get every new deal on WhatsApp and message the ${esc(c.siteName)} assistant about deals, your agreements and offers, or to set up a call or tour with a seller.</p><p><a class="btn" href="/alerts">Connect WhatsApp</a></p><p class="muted small">By connecting you agree to receive ${esc(c.siteName)} messages on WhatsApp. The assistant is automated; type TEAM there for a person and STOP to turn it off.</p>`}</div></fieldset>` : ''}
    <fieldset class="form"><legend>Two-step sign-in</legend><div id="tw">${u.totp_enabled
      ? '<p>Two-step sign-in is on. You enter a code from your authenticator app each time you sign in.</p><form id="twoff" class="form row"><div><label for="twp">Password</label><input id="twp" name="password" type="password" required></div><button class="btn ghost" type="submit">Turn off two-step sign-in</button></form>'
      : `<p class="muted">Add a second step at sign-in using an authenticator app such as Google Authenticator, 1Password or Authy. If you lose the phone, write to ${contact} and we will turn it off after confirming who you are.</p><form id="twsetup" class="form row"><div><label for="twpw">Your password</label><input id="twpw" name="password" type="password" autocomplete="current-password" required></div><button class="btn ghost" type="submit">Set up two-step sign-in</button></form>`}</div></fieldset>
    <fieldset class="form"><legend>Invite someone</legend><p class="muted">Share your link. ${S.referrals} ${S.referrals === 1 ? 'person has' : 'people have'} joined through it.</p><input readonly value="${esc(link)}" aria-label="Your invitation link"></fieldset>`;
    onSubmit($('#af'), async (o) => { o.deal_emails = !!o.deal_emails; S.me = (await api('PATCH', '/api/me', o)).user; toast('Changes saved'); render(); });
    const waon = $('#waon'); if (waon) waon.onclick = () => act(waon, async () => {
      const r = await api('POST', '/api/me/whatsapp/code');
      $('#wabox').innerHTML = `<p><b>One step left.</b> Open WhatsApp with the button below and send the message that is already typed in: <b>JOIN ${esc(r.code)}</b>. That proves the number is yours. The code works for ${r.minutes} minutes.</p><p><a class="btn" href="${esc(r.link)}" target="_blank" rel="noopener">Open WhatsApp</a> <button class="linkbtn" type="button" id="wadone">I sent it</button></p>`;
      $('#wadone').onclick = async () => { await refreshMe(); if (S.me.whatsapp) { toast('WhatsApp connected'); render(); } else toast('Not connected yet. Send the JOIN message in WhatsApp, then press this again.', true); };
    });
    const waoff = $('#waoff'); if (waoff) waoff.onclick = () => act(waoff, async () => { if (!confirm('Disconnect WhatsApp from this account?')) return; S.me = (await api('DELETE', '/api/me/whatsapp')).user; toast('WhatsApp disconnected'); render(); });
    const po = $('#portal'); if (po) po.onclick = async () => { try { location.href = (await api('POST', '/api/billing/portal')).url; } catch (e) { toast(e.message, true); } };
    const on = $('#twsetup'); if (on) onSubmit(on, async (o) => {
      const r = await api('POST', '/api/me/totp/setup', o);
      $('#tw').innerHTML = `${r.qr ? `<p>Scan this code with your authenticator app.</p><svg class="qr" viewBox="0 0 ${r.qr.size} ${r.qr.size}" width="184" height="184" role="img" aria-label="QR code for your authenticator app"><rect width="${r.qr.size}" height="${r.qr.size}" fill="#fff"/><path d="${r.qr.d}"/></svg><p>If you cannot scan it, add an account in the app and enter this setup key:</p>` : '<p>In your authenticator app, add an account and enter this setup key:</p>'}<p><b class="key">${esc(r.secret.replace(/(.{4})/g, '$1 ').trim())}</b></p><form id="twf" class="form row"><div><label for="twc">6-digit code from the app</label><input id="twc" name="code" inputmode="numeric" autocomplete="one-time-code" required></div><button class="btn" type="submit">Turn on two-step sign-in</button></form>`;
      onSubmit($('#twf'), async (o) => { await api('POST', '/api/me/totp/enable', o); await refreshMe(); toast('Two-step sign-in is on'); render(); });
      $('#twc').focus();
    });
    const off = $('#twoff'); if (off) onSubmit(off, async (o) => { await api('POST', '/api/me/totp/disable', o); await refreshMe(); toast('Two-step sign-in is off'); render(); });
  }
  };
  if (groups[group]) {
    $('#pane').innerHTML = groups[group].map((k) => `<section class="dsec" id="sec-${k}">${titles[k] ? `<h2>${titles[k]}</h2>` : ''}<div></div></section>`).join('');
    for (const k of groups[group]) await show(k, $(`#sec-${k} > div`));
    const want = raw !== group && $(`#sec-${raw}`); if (want) want.scrollIntoView();
  } else await show(group, $('#pane'));
}

// ------------------------------------------------------------ admin
// Admin: whether each outside data source answered at the last hourly check.
function waBox(w) {
  if (!w) return '';
  if (!w.on) return '<fieldset><legend>WhatsApp</legend><p class="muted">Not set up. Add the five WHATSAPP settings on the host to turn it on.</p></fieldset>';
  const open = w.requests.filter((r) => r.status === 'open');
  return `<fieldset><legend>WhatsApp</legend><p class="muted">${plural(w.connected, 'member', 'members')} connected. Assistant: ${w.assistant ? 'on' : 'off (add ANTHROPIC_API_KEY); messages are passed to you instead'}. New-deal template: ${w.template ? 'set' : 'not set, so deals reach only members who wrote in the last day'}.</p>
    ${open.length ? `<div class="scroll"><table class="list narrow"><thead><tr><th>Member</th><th>Request</th><th>Detail</th><th></th></tr></thead><tbody>${open.map((r) => `<tr><td>${esc(r.name)}<div class="muted small">${esc(r.email)}</div></td><td>${r.kind === 'team' ? 'Wants a person' : `${esc(r.kind)} on ${esc(r.title || '')}`}<div class="muted small">${when(r.created_at)}</div></td><td class="small">${esc(r.detail)}</td><td class="acts"><button class="btn ghost sm" data-wadone="${r.id}">Done</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted small">No open requests.</p>'}
    <h3 class="sub">Chats</h3>${(w.chats || []).length ? w.chats.map((c) => `<details class="wachat"${c.waiting ? ' open' : ''}><summary><b>${esc(c.name)}</b>${c.company ? `, ${esc(c.company)}` : ''} ${c.waiting ? '<span class="tag stamp">Waiting for a reply</span>' : ''} <span class="muted small">last wrote ${when(c.last_in)}</span></summary>
      <div class="timeline">${c.messages.map((m) => `<div class="msg${m.direction === 'in' ? '' : ' mine'}"><b>${m.direction === 'in' ? esc(c.name) : m.direction === 'team' ? 'You (team)' : m.direction === 'held' ? 'Held back, not sent' : 'Automatic'}</b><time>${when(m.created_at)}</time><p>${esc(m.body)}</p></div>`).join('')}</div>
      ${c.window_open ? `<form class="stack wareply" data-user="${c.user_id}"><label for="wr${c.user_id}">Reply to ${esc(c.name)} on WhatsApp</label><textarea id="wr${c.user_id}" name="body" required maxlength="4000"></textarea><div class="hint">Sent from the ${esc(S.cfg.siteName)} number. Keep addresses, names and contact details in the deal room.</div><button class="btn sm" type="submit">Send reply</button></form>`
        : `<p class="note small">${esc(c.name)} last wrote more than 24 hours ago. WhatsApp only allows a reply within 24 hours of their last message. Email them instead: <a href="mailto:${esc(c.email)}">${esc(c.email)}</a></p>`}</details>`).join('') : '<p class="muted small">No chats yet. When a connected member writes to the number, the chat appears here with a reply box.</p>'}
    <details><summary>Recent messages</summary><div class="scroll"><table class="list narrow"><tbody>${w.messages.map((m) => `<tr><td class="nowrap small">${when(m.created_at)}</td><td class="small">${m.direction === 'in' ? esc(m.name || 'Unknown number') : `${m.direction === 'held' ? '<span class="tag stamp">Held back, not sent</span> ' : m.direction === 'team' ? 'Team ' : 'Automatic '}${m.name ? `to ${esc(m.name)}` : ''}`}</td><td class="small pre">${esc(m.body)}</td></tr>`).join('') || '<tr><td class="muted">None yet.</td></tr>'}</tbody></table></div></details></fieldset>`;
}
document.addEventListener('submit', (e) => { const f = e.target.closest('.wareply'); if (!f) return; e.preventDefault();
  const btn = $('button', f), body = $('textarea', f).value, user_id = Number(f.dataset.user); btn.disabled = true;
  (async () => {
    try { await api('POST', '/api/admin/whatsapp/reply', { user_id, body }); }
    catch (err) { if (!(err.data && err.data.confirm) || !confirm(err.message)) throw err; await api('POST', '/api/admin/whatsapp/reply', { user_id, body, confirm: true }); }
    toast('Reply sent on WhatsApp'); render();
  })().catch((err) => { toast(err.message, true); btn.disabled = false; });
});
document.addEventListener('click', (e) => { const b = e.target.closest('[data-wadone]'); if (b) act(b, async () => { await api('POST', `/api/admin/whatsapp/requests/${b.dataset.wadone}`); toast('Marked done'); render(); }); });
function feedsBox(f, open) {
  if (!f) return '';
  const line = (l) => { const ok = l.startsWith('ok'), [name, ...rest] = l.slice(6).split(':'); return `<tr><td>${esc(name)}</td><td><span class="tag ${ok ? 'live' : 'stamp'}">${ok ? 'Answering' : 'Not answering'}</span></td><td class="small">${esc(rest.join(':').trim())}</td></tr>`; };
  const state = !f.on ? 'turned off' : f.ok === null ? 'not checked yet' : f.ok ? 'every source answering' : 'a source is not answering';
  return `<details class="fold" data-fold="feeds"${open ? ' open' : ''}><summary>Data feeds: ${state}${f.on && f.ok === false ? ' <span class="tag stamp">Check</span>' : ''}</summary><fieldset><legend>Data feeds</legend>${!f.on ? '<p class="muted">New York City property records are turned off (NYC_DATA=0).</p>' : `<p class="${f.ok === false ? 'note' : 'muted'}">${f.ok === null ? 'Not checked yet since the server started.' : f.ok ? 'Every New York City data source answered at the last check.' : 'One or more sources did not answer. Property reports show the last saved copy until it returns.'} ${f.checked_at ? `Checked ${when(f.checked_at.slice(0, 19).replace('T', ' '))}.` : ''} The server checks every hour.</p>
    ${f.lines.length ? `<div class="scroll"><table class="list narrow"><thead><tr><th>Source</th><th>Status</th><th>Detail</th></tr></thead><tbody>${f.lines.map(line).join('')}</tbody></table></div>` : ''}
    <p class="small muted">City app token: ${f.app_token ? 'set' : 'not set (requests may be slowed at busy times; add NYC_APP_TOKEN)'}. Analyst: ${f.analyst ? `on (${esc(f.analyst_model)})` : 'off (add ANTHROPIC_API_KEY to turn it on)'}.</p>
    <button class="btn ghost sm" type="button" id="feedcheck">Check now</button>`}</fieldset></details>`;
}
document.addEventListener('submit', (e) => { if (e.target.id !== 'afind') return; e.preventDefault(); const v = e.target.q.value.trim(); go(v ? `/admin?q=${encodeURIComponent(v)}` : '/admin'); });
document.addEventListener('click', (e) => { const b = e.target.closest('#feedcheck'); if (b) act(b, async () => { $('#feeds').innerHTML = feedsBox(await api('POST', '/api/admin/feeds/check'), true); toast('Feeds checked'); }); });
document.addEventListener('click', (e) => { const b = e.target.closest('[data-quickrev]'); if (b) act(b, async () => { await api('POST', `/api/admin/listings/${b.dataset.quickrev}/review`, { action: 'approve', seller_verified: false }); toast('Deal approved and live'); render(); }); });
const ADMIN_OPEN = new Set();
document.addEventListener('toggle', (e) => { const d = e.target; if (d && d.dataset && d.dataset.fold) { if (d.open) ADMIN_OPEN.add(d.dataset.fold); else ADMIN_OPEN.delete(d.dataset.fold); } }, true);
const fold = (id, label, inner, force) => `<details class="fold" data-fold="${id}"${force || ADMIN_OPEN.has(id) ? ' open' : ''}><summary>${label}</summary>${inner}</details>`;
async function admin() {
  if (needLogin()) return;
  const find = new URLSearchParams(location.search).get('q') || '', d = await api('GET', `/api/admin/overview${find ? `?q=${encodeURIComponent(find)}` : ''}`), s = d.stats, feeds = await api('GET', '/api/admin/feeds').catch(() => null), wap = await api('GET', '/api/admin/whatsapp').catch(() => null);
  const lpend = d.lenders.filter((l) => l.status === 'pending').length, wawait = wap && wap.on ? wap.requests.filter((r) => r.status === 'open').length + (wap.chats || []).filter((c) => c.waiting).length : 0;
  const pending = d.listings.filter((l) => l.status === 'pending'), cap = { owner: 'the owner', agent: 'an authorized representative', broker: 'the listing broker' };
  main.innerHTML = `<h1>Admin</h1>
  <h2>Waiting for review${pending.length ? ` (${pending.length})` : ''}</h2>
  ${pending.length ? pending.map((l) => `<div class="review"><div><p class="rt"><a href="/deals/${l.id}">${esc(l.title)}</a> <span class="muted">${money(l.price)}</span></p><p class="muted small">${esc(l.address)}</p><p class="small">Owner of record: ${esc(l.owner_of_record || 'not given')}. Listed by ${cap[l.lister_capacity] || 'unknown'}${l.lister_capacity === 'broker' ? ` (${esc(l.owner_company || 'no brokerage given')}, license ${esc(l.owner_license || 'not given')})` : ''}: ${esc(l.owner_name)}, ${esc(l.owner_email)}.</p><p class="small muted">Income ${money(l.noi)}, cap rate ${pct(l.cap_rate)}, ${size(l)}. ${plural(l.photo_count, 'photo', 'photos')}, ${plural(l.doc_count, 'document', 'documents')}. ${plural(l.match_count, 'matching buy box', 'matching buy boxes')}.</p></div>
    <div class="ra"><div class="row"><button class="btn" data-rev="${l.id}" data-act="approve">Approve and publish</button><a class="btn ghost" href="/deals/${l.id}">Open the deal</a></div><label class="check small"><input type="checkbox" id="sv${l.id}"><span>Show the seller as verified</span></label>
      <details><summary>Send it back for changes</summary><label class="small" for="rn${l.id}">What must change</label><input id="rn${l.id}" maxlength="600"><div class="row"><button class="btn ghost sm" data-rev="${l.id}" data-act="reject">Request changes</button></div></details></div></div>`).join('') : '<p class="muted">Nothing is waiting.</p>'}
  <div id="deskqs"></div>
  <div id="leads"></div>
  <div class="stats"><div><b>${s.pending}</b>In review</div><div><b>${s.live}</b>Live deals</div><div><b>${s.users}</b>Accounts</div><div><b>${s.pro}</b>Pro members</div><div><b>${s.ndas}</b>Agreements signed</div><div><b>${s.offers}</b>Offers</div></div>
  <div class="stats"><div><b>${s.subscribers}</b>Email-only subscribers</div><div><b>${s.whatsapp}</b>On WhatsApp</div><div><b>${s.week_subs}</b>New subscribers, 7 days</div><div><b>${s.boxes}</b>Buy boxes</div><div><b>${s.questions}</b>Open questions</div><div><b>${s.week_users}</b>New accounts, 7 days</div></div>
  <p class="muted small">Last 7 days: ${plural(s.week_deals, 'deal', 'deals')} went live, ${plural(s.week_users, 'account', 'accounts')} created, ${plural(s.week_ndas, 'agreement', 'agreements')} signed, ${plural(s.week_offers, 'offer', 'offers')}. ${plural(s.boxes, 'buy box', 'buy boxes')} saved. ${s.signed_14d} of ${plural(s.live, 'live deal', 'live deals')} had an agreement signed within 14 days. ${s.users ? Math.round(s.pro / s.users * 100) : 0}% of accounts are Pro.${s.wa_spend ? ` WhatsApp this month: about $${s.wa_spend.spent.toFixed(2)} of the $${s.wa_spend.cap} ceiling (${plural(s.wa_spend.templates, 'alert', 'alerts')}, ${plural(s.wa_spend.replies, 'reply', 'replies')}).${s.wa_spend.template_set ? '' : ' No alert template is set, so alerts only reach members inside the 24-hour reply window.'}` : ''}</p>
  ${d.lenders.length ? fold('lenders', `Lender profiles (${d.lenders.length})${lpend ? ` <span class="tag hold">${lpend} in review</span>` : ''}`, `<div class="scroll"><table class="list"><thead><tr><th>Lender</th><th>Program</th><th>Submitted by</th><th>Status</th><th></th></tr></thead><tbody>${d.lenders.map((l) => `<tr><td>${esc(l.name)}<div class="muted small">${esc(l.contact_name)} ${esc(l.email)} ${esc(l.phone)}</div>${l.website ? `<div class="small"><a href="${esc(l.website)}" target="_blank" rel="noopener nofollow">Website</a></div>` : ''}</td><td class="small wide">${esc(l.loan_types.join(', '))}. ${esc(l.asset_types.join(', ') || 'All property types')}. ${esc(l.states.join(', ') || 'Nationwide')}. ${l.min_loan != null || l.max_loan != null ? `${l.min_loan != null ? short(l.min_loan) : 'Any'} to ${l.max_loan != null ? short(l.max_loan) : 'any'}.` : ''}${l.notes ? `<div class="muted pre">${esc(l.notes)}</div>` : ''}</td><td class="small">${esc(l.owner_email)}</td><td>${l.status === 'live' ? '<span class="tag live">Live</span>' : l.status === 'pending' ? '<span class="tag hold">In review</span>' : '<span class="tag quiet">Not listed</span>'}</td><td class="acts"><div class="row">${l.status !== 'live' ? `<button class="btn sm" data-lender="${l.id}" data-st="live" data-say="Lender approved">Approve</button>` : ''}${l.status !== 'rejected' ? `<button class="btn quiet sm" data-lender="${l.id}" data-st="rejected" data-say="${l.status === 'live' ? 'Lender taken down' : 'Lender declined'}">${l.status === 'live' ? 'Take down' : 'Decline'}</button>` : ''}</div></td></tr>`).join('')}</tbody></table></div>`, lpend > 0) : ''}
  <form id="afind" class="form row" role="search"><div><label for="afq">Find a deal or an account</label><input id="afq" name="q" value="${esc(find)}" placeholder="Title, city, address, name or email"></div><button class="btn ghost" type="submit">Search</button>${find ? '<a href="/admin">Clear</a>' : ''}</form>
  <p class="muted small">${find ? `Showing matches for "${esc(find)}".` : `Showing the newest ${Math.min(200, d.total_listings)} of ${d.total_listings} deals and ${Math.min(200, d.total_users)} of ${d.total_users} accounts. Search to reach older ones.`}</p>
  ${fold('deals', `All deals (${d.total_listings})`, `<div class="scroll"><table class="list"><thead><tr><th>Deal</th><th>Status</th><th>Seller</th><th class="right">Views</th><th></th></tr></thead><tbody>${d.listings.map((l) => `<tr><td><a href="/deals/${l.id}">${esc(l.title)}</a><div class="muted small">${l.deal_no}, ${esc(l.city)}, ${l.state}</div></td><td>${tag(l.status)}${l.featured ? '<span class="tag feat">Featured</span>' : ''}${l.seller_verified ? '<span class="tag live">Verified</span>' : ''}</td><td class="small">${esc(l.owner_email)}</td><td class="right">${l.views}</td>
    <td class="acts"><div class="row">${l.status === 'live' ? `<button class="btn ghost sm" data-rev="${l.id}" data-act="feature" data-on="${l.featured ? 0 : 1}">${l.featured ? 'Unfeature' : 'Feature'}</button>${l.early ? `<button class="btn ghost sm" data-rev="${l.id}" data-act="open">Open to everyone now</button>` : ''}<button class="btn quiet sm" data-rev="${l.id}" data-act="unpublish">Withdraw deal</button>` : ''}</div></td></tr>`).join('')}</tbody></table></div>`, !!find)}
  ${fold('accounts', `Accounts (${d.total_users})`, `<div class="scroll"><table class="list"><thead><tr><th>Person</th><th>Role</th><th>Plan</th><th>Joined</th><th></th></tr></thead><tbody>${d.users.map((u) => { const me = u.id === S.me.id; return `<tr><td>${esc(u.name || (u.email.endsWith('@whatsapp.invalid') ? 'WhatsApp subscriber' : u.email))} ${u.lite ? '<span class="tag quiet">Subscriber</span>' : ''}${u.whatsapp ? '<span class="tag live">WhatsApp</span>' : ''}${u.disabled ? '<span class="tag stamp">Disabled</span>' : ''}${me ? '<span class="tag quiet">You</span>' : ''}<div class="muted small">${u.email.endsWith('@whatsapp.invalid') ? '' : esc(u.email)} ${esc(u.company || '')} ${u.license_no ? `Lic. ${esc(u.license_no)}` : ''}</div></td>
    <td>${me ? esc(u.role) : `<select data-user="${u.id}" data-field="role" aria-label="Role for ${esc(u.name)}">${opts(['buyer', 'seller', 'broker', 'lender', 'admin'], u.role)}</select>`}</td>
    <td><select data-user="${u.id}" data-field="plan" aria-label="Plan for ${esc(u.name)}">${opts(['free', 'pro'], u.plan)}</select></td>
    <td class="small nowrap">${day(u.created_at)}${u.referrals ? `<div class="muted">${u.referrals} referred</div>` : ''}${u.email_verified ? '' : '<div class="muted">Email not confirmed</div>'}</td><td class="acts"><div class="row"><button class="btn ghost sm" data-user="${u.id}" data-pof="${u.pof_verified ? 0 : 1}">${u.pof_verified ? 'Remove funds verified' : 'Mark funds verified'}</button>${!u.email_verified && !u.email.endsWith('@whatsapp.invalid') ? `<button class="btn ghost sm" data-user="${u.id}" data-reverify="1">Send confirmation again</button>` : ''}${u.totp_enabled && !me ? `<button class="btn ghost sm" data-user="${u.id}" data-totp="1">Reset two-step</button>` : ''}${me ? '' : `<button class="btn quiet sm" data-user="${u.id}" data-disable="${u.disabled ? 0 : 1}">${u.disabled ? 'Enable' : 'Disable'}</button>`}</div></td></tr>`; }).join('')}</tbody></table></div>`, !!find)}
  ${wap ? fold('wa', `WhatsApp${wap.on ? `: ${plural(wap.connected, 'member', 'members')} connected` : ': not set up'}${wawait ? ` <span class="tag stamp">${wawait} waiting</span>` : ''}`, waBox(wap), wawait > 0) : ''}
  <div id="feeds">${feedsBox(feeds, ADMIN_OPEN.has('feeds'))}</div>`;
  const run = (el, fn, said) => act(el, async () => { await fn(); toast(said); render(); });
  if (s.questions) api('GET', '/api/admin/questions').then(({ questions }) => {
    const box = $('#deskqs'), open = questions.filter((x) => x.status === 'open'); if (!box || !open.length) return;
    box.innerHTML = `<h2>Questions for the desk</h2><p class="muted small">Asked before signing. Answer by email, and do not share the address, the owner or documents. Only you see these; the lister does not.</p>${open.map((x) => `<div class="msg"><p class="muted small">${esc(x.email)} on "${esc(x.title)}", ${when(x.created_at)}</p><p>${esc(x.body)}</p><div class="row"><a class="btn sm" href="mailto:${esc(x.email)}?subject=${encodeURIComponent(`Your question about ${x.title}`)}">Answer by email</a><button class="btn ghost sm" data-dq="${x.id}">Mark answered</button></div></div>`).join('')}`;
    $$('[data-dq]').forEach((b) => { b.onclick = () => run(b, () => api('POST', `/api/admin/questions/${b.dataset.dq}`), 'Marked answered'); });
  }).catch(() => {});
  api('GET', '/api/admin/news/leads').then(({ leads }) => {
    const box = $('#leads'); if (!box || !leads.length) return;
    box.innerHTML = `<h2>News leads</h2><p class="muted small">Sent by members. Edit the wording, then publish or discard. Nothing appears on the News page until you publish it.</p>${leads.map((n) => `<div class="msg"><p class="muted small">From ${esc(n.user_name || 'a member')}${n.user_email ? ` (${esc(n.user_email)})` : ''}, ${day(n.created_at)}${n.url ? `. <a href="${esc(n.url)}" target="_blank" rel="noopener nofollow">Source</a>` : ''}</p><label class="small" for="lt${n.id}">Headline</label><input id="lt${n.id}" value="${esc(n.title)}" maxlength="160"><label class="small" for="lb${n.id}">Text</label><textarea id="lb${n.id}">${esc(n.body)}</textarea><div class="row"><button class="btn sm" data-lead="${n.id}" data-act="publish">Publish</button><button class="btn ghost sm" data-lead="${n.id}" data-act="discard">Discard</button></div></div>`).join('')}`;
    $$('[data-lead]').forEach((b) => { b.onclick = () => act(b, async () => { const id = b.dataset.lead; await api('POST', `/api/admin/news/${id}/decide`, { action: b.dataset.act, title: $(`#lt${id}`).value, body: $(`#lb${id}`).value }); toast(b.dataset.act === 'publish' ? 'Published' : 'Discarded'); render(); }); });
  }).catch(() => {});
  $$('[data-rev]').forEach((b) => { b.onclick = () => {
    const body = { action: b.dataset.act }, id = b.dataset.rev; let said = 'Saved';
    if (body.action === 'reject') { body.note = $(`#rn${id}`).value.trim(); if (body.note.length < 5) { toast('Write what the seller needs to change.', true); $(`#rn${id}`).focus(); return; } said = 'Sent back to the seller with your note'; }
    if (body.action === 'feature') { body.featured = b.dataset.on === '1'; said = body.featured ? 'Deal featured' : 'Deal no longer featured'; }
    if (body.action === 'approve') { body.seller_verified = !!$(`#sv${id}`)?.checked; said = 'Deal approved and live'; }
    if (body.action === 'open') said = 'Open to everyone';
    if (body.action === 'unpublish') { body.note = prompt('Reason shown to the seller:', 'Taken down by the site.'); if (body.note === null) return; said = 'Deal withdrawn'; }
    run(b, () => api('POST', `/api/admin/listings/${id}/review`, body), said);
  }; });
  $$('[data-lender]').forEach((b) => { b.onclick = () => run(b, () => api('POST', `/api/admin/lenders/${b.dataset.lender}`, { status: b.dataset.st }), b.dataset.say); });
  $$('select[data-user]').forEach((el) => { el.onchange = () => run(el, () => api('PATCH', `/api/admin/users/${el.dataset.user}`, { [el.dataset.field]: el.value }), `${el.dataset.field === 'plan' ? 'Plan' : 'Role'} changed to ${el.value}`); });
  $$('button[data-user]').forEach((b) => { b.onclick = () => {
    if (b.dataset.pof !== undefined) return run(b, () => api('PATCH', `/api/admin/users/${b.dataset.user}`, { pof_verified: b.dataset.pof === '1' }), b.dataset.pof === '1' ? 'Marked funds verified' : 'Funds verified removed');
    if (b.dataset.reverify) return run(b, () => api('PATCH', `/api/admin/users/${b.dataset.user}`, { resend_verify: true }), 'Confirmation email sent');
    if (b.dataset.totp) { if (!confirm('Turn off two-step sign-in for this account? Do this only after confirming who is asking.')) return; return run(b, () => api('PATCH', `/api/admin/users/${b.dataset.user}`, { reset_totp: true }), 'Two-step sign-in turned off for that account'); }
    const off = b.dataset.disable === '1';
    if (off && !confirm('Disable this account? The person is signed out, cannot sign in, and their live deals and lender profile are taken down.')) return;
    run(b, () => api('PATCH', `/api/admin/users/${b.dataset.user}`, { disabled: off }), off ? 'Account disabled and its deals taken down' : 'Account enabled');
  }; });
}

// ------------------------------------------------------------ account pages
function authPage(mode) {
  const next = new URLSearchParams(location.search).get('next') || '/dashboard', signup = mode === 'signup';
  const gq = new URLSearchParams(location.search).get('google');
  main.innerHTML = `<h1>${signup ? 'Create account' : 'Sign in'}</h1>${new URLSearchParams(location.search).has('next') ? '<p class="muted">Sign in or create a free account to continue.</p>' : ''}
  ${gq === 'twostep' ? '<p class="note info">This account uses two-step sign-in, so sign in with your password and code.</p>' : gq ? '<p class="note">Google sign-in did not complete. Try again, or use your email and password.</p>' : ''}
  ${S.cfg.google ? `<p><a class="btn ghost google" href="/api/auth/google?next=${encodeURIComponent(next)}">Continue with Google</a></p><p class="muted small">${signup ? 'By continuing you accept the <a href="/terms">terms</a> and <a href="/privacy">privacy policy</a>. ' : ''}Or use your email:</p>` : ''}
  <form id="af" class="form stack">
    ${signup ? `<div><label for="n">Full name</label><input id="n" name="name" autocomplete="name" required></div>
    <div><label for="co">Company</label><input id="co" name="company" autocomplete="organization"></div>
    <div><label for="ro">I am mainly</label><select id="ro" name="role">${opts([['buyer', 'A buyer or investor'], ['seller', 'An owner selling property'], ['broker', 'A licensed broker'], ['lender', 'A lender']], new URLSearchParams(location.search).get('role') || 'buyer')}</select></div>
    <div id="lic" hidden><label for="li">Broker license number and state</label><input id="li" name="license_no"></div>
    <div><label for="ph">Phone</label><input id="ph" name="phone" autocomplete="tel"></div>` : ''}
    <div><label for="e">Email</label><input id="e" name="email" type="email" autocomplete="email" required></div>
    <div><label for="p">Password</label><input id="p" name="password" type="password" autocomplete="${signup ? 'new-password' : 'current-password'}" required minlength="${signup ? 10 : 1}">${signup ? '<div class="hint">At least 10 characters.</div>' : '<div class="hint"><a href="/forgot">Forgot your password?</a></div>'}</div>
    ${signup ? '' : '<div id="codewrap" hidden><label for="c">6-digit code from your authenticator app</label><input id="c" name="code" inputmode="numeric" autocomplete="one-time-code"><div class="hint">Lost the app or the phone? <button type="button" class="linkbtn" id="lostcode">Email me a link to turn two-step off</button></div></div>'}
    ${signup ? '<label class="check"><input type="checkbox" name="accept_terms" required><span>I accept the <a href="/terms" target="_blank" rel="noopener">terms</a> and <a href="/privacy" target="_blank" rel="noopener">privacy policy</a></span></label>' : ''}
    <div class="row"><button class="btn" type="submit">${signup ? 'Create account' : 'Sign in'}</button>
    <a href="${signup ? '/login' : '/signup'}?next=${encodeURIComponent(next)}">${signup ? 'I already have an account' : 'Create account'}</a></div>
  </form>`;
  const ro = $('#ro'); if (ro) { ro.onchange = () => { $('#lic').hidden = ro.value !== 'broker'; const cl = $('label[for=co]'); if (cl) cl.textContent = ro.value === 'broker' ? 'Brokerage' : 'Company'; }; ro.onchange(); }
  const explicit = new URLSearchParams(location.search).has('next');
  const lost = $('#lostcode'); if (lost) lost.onclick = () => act(lost, async () => {
    const f = $('#af'); await api('POST', '/api/auth/two-step-lost', { email: f.email.value, password: f.password.value });
    toast('Sent. Open the link in the email, then sign in with your password.');
  });
  onSubmit($('#af'), async (o) => {
    if (signup) o.ref = store.get('ref') || '';
    try { S.me = (await api('POST', `/api/auth/${signup ? 'signup' : 'login'}`, o)).user; }
    catch (e) { if (e.data && e.data.need_code) { $('#codewrap').hidden = false; $('#c').focus(); } throw e; }
    await refreshMe();
    if (signup && !explicit && S.me.role === 'buyer') return go('/alerts');
    if (signup && !explicit && S.me.role === 'lender') return go('/lenders');
    if (!explicit && S.me.role === 'admin') return go('/admin');
    go(/^\/[^/\\]/.test(next) ? next : '/dashboard');
  });
}
function forgot() {
  main.innerHTML = `<h1>Reset your password</h1><form id="ff" class="form stack"><div><label for="e">Email</label><input id="e" name="email" type="email" autocomplete="email" required></div><div class="row"><button class="btn" type="submit">Email me a reset link</button><a href="/login">Back to sign in</a></div></form>`;
  onSubmit($('#ff'), async (o) => { await api('POST', '/api/auth/forgot', o); main.innerHTML = '<h1>Check your email</h1><p>If an account exists for that address, a reset link is on its way. The link works for one hour.</p><p><a href="/login">Back to sign in</a></p>'; });
}
async function reset() {
  const token = new URLSearchParams(location.search).get('token') || '';
  const { valid } = await api('GET', '/api/auth/reset-check?token=' + encodeURIComponent(token));
  if (!valid) { main.innerHTML = '<h1>That link no longer works</h1><p class="muted">Reset links work once and for one hour.</p><p><a class="btn" href="/forgot">Send a new link</a></p>'; return; }
  main.innerHTML = `<h1>Choose a new password</h1><form id="rf" class="form stack"><div><label for="p">New password</label><input id="p" name="password" type="password" autocomplete="new-password" required minlength="10"><div class="hint">At least 10 characters.</div></div><button class="btn" type="submit">Save new password</button></form>`;
  onSubmit($('#rf'), async (o) => { await api('POST', '/api/auth/reset', { ...o, token }); toast('Password saved. Sign in with it.'); go('/login'); });
}
async function verify() {
  try {
    const r = await api('POST', '/api/auth/verify', { token: new URLSearchParams(location.search).get('token') || '' }); await refreshMe();
    if (r.subscriber) { store.set('subscribed', '1'); if (r.news) store.set('newsSub', '1'); main.innerHTML = `<div class="alerts"><h1>You are on the list</h1><p class="lede">${r.news ? 'The weekly email arrives on Tuesdays, and new deals are emailed the day they are listed.' : 'New deals will be emailed to you the day they are listed.'}</p>${r.whatsapp ? `<section class="chan"><h2>Add WhatsApp</h2>${waConnect(r.whatsapp)}</section>` : ''}<p><a class="btn ghost" href="/deals">Browse deals</a></p></div>`; return; }
    const o = r.opened && r.opened[0];
    main.innerHTML = o ? `<h1>Email confirmed</h1><p>Your signature on "${esc(o.title)}" is now in effect and its deal room is open.</p><p><a class="btn" href="${S.me ? esc(o.path) : `/login?next=${encodeURIComponent(o.path)}`}">${S.me ? 'Open the deal room' : 'Sign in to open the deal room'}</a></p>`
      : `<h1>Email confirmed</h1><p><a class="btn" href="/deals">Browse deals</a> ${S.me ? '<a href="/alerts">Set up deal alerts</a>' : ''}</p>`;
  } catch (e) { main.innerHTML = `<h1>That link did not work</h1><p class="muted">${esc(e.message)}</p>`; }
}
async function unsubscribePage() {
  try { const r = await api('GET', `/api/unsubscribe${location.search}`); if (S.me) await refreshMe(); main.innerHTML = r.news ? '<h1>The weekly email is off</h1><p class="muted">You will no longer get the weekly news email. Deal alerts are not affected.</p><p><a class="btn" href="/news">Read the news</a> <a href="/alerts">Manage alerts</a></p>' : '<h1>New-deal emails are off</h1><p class="muted">You will no longer get an email for every new deal. If you set up a buy box, alerts for deals that fit it still arrive, along with messages about your own deals and offers.</p><p><a class="btn" href="/deals">Browse deals</a> <a href="/dashboard?tab=account">Turn them back on</a></p>'; }
  catch (e) { main.innerHTML = `<h1>That link did not work</h1><p class="muted">${esc(e.message)}</p>`; }
}
const STATE_NAMES = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'Washington, D.C.', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming' };
async function markets(code) {
  if (code) {
    const st = code.toUpperCase(), name = STATE_NAMES[st];
    if (!name) { main.innerHTML = '<div class="empty"><h1>Market not found</h1><p><a href="/markets">See all markets</a></p></div>'; return; }
    const { listings, total } = await api('GET', `/api/listings?per=50&state=${st}`);
    main.innerHTML = `<p class="muted small"><a href="/markets">Markets</a> / ${esc(name)}</p><h1>Off-market deals in ${esc(name)}</h1><p class="muted">${plural(total, 'deal', 'deals')} listed. Save a buy box to hear about new ${esc(name)} deals first.</p>${tape(listings)}<p class="pager"><a href="/deals?state=${st}">Filter these deals</a><a class="btn" href="/dashboard?tab=boxes">Set up a buy box</a></p>`;
    return;
  }
  const { markets: m } = await api('GET', '/api/markets');
  main.innerHTML = `<h1>Markets</h1>${m.length ? `${stateMap(m)}<table class="list narrow"><thead><tr><th>State</th><th class="right">Deals</th><th class="right">Asking prices</th></tr></thead><tbody>${m.map((x) => `<tr><td><a href="/markets/${x.state}">${esc(STATE_NAMES[x.state] || x.state)}</a></td><td class="right">${x.deals}</td><td class="right">${short(x.min_price)}${x.max_price !== x.min_price ? ` to ${short(x.max_price)}` : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty"><h3>No live deals yet</h3></div>'}`;
}
// The country as a grid of squares, one per state, so markets with deals can be seen at a glance. Addresses stay hidden, so deals are never pinned to a street map.
const STATE_GRID = { AK: [0, 0], ME: [10, 0], VT: [9, 1], NH: [10, 1], WA: [0, 2], ID: [1, 2], MT: [2, 2], ND: [3, 2], MN: [4, 2], IL: [5, 2], WI: [6, 2], MI: [7, 2], NY: [8, 2], RI: [9, 2], MA: [10, 2],
  OR: [0, 3], NV: [1, 3], WY: [2, 3], SD: [3, 3], IA: [4, 3], IN: [5, 3], OH: [6, 3], PA: [7, 3], NJ: [8, 3], CT: [9, 3], CA: [0, 4], UT: [1, 4], CO: [2, 4], NE: [3, 4], MO: [4, 4], KY: [5, 4], WV: [6, 4], VA: [7, 4], MD: [8, 4], DE: [9, 4],
  AZ: [1, 5], NM: [2, 5], KS: [3, 5], AR: [4, 5], TN: [5, 5], NC: [6, 5], SC: [7, 5], DC: [8, 5], OK: [3, 6], LA: [4, 6], MS: [5, 6], AL: [6, 6], GA: [7, 6], HI: [0, 7], TX: [3, 7], FL: [8, 7] };
function stateMap(m) {
  const by = Object.fromEntries(m.map((x) => [x.state, x.deals]));
  return `<div class="statemap" role="list" aria-label="Deals by state">${Object.entries(STATE_GRID).map(([st, [c, r]]) => { const n = by[st] || 0, name = STATE_NAMES[st] || st;
    return n ? `<a role="listitem" class="st on c${c} r${r}" href="/markets/${st}" title="${esc(name)}: ${plural(n, 'deal', 'deals')}"><b>${st}</b><span>${n}</span></a>` : `<span role="listitem" class="st c${c} r${r}" title="${esc(name)}: no deals yet"><b>${st}</b></span>`; }).join('')}</div>`;
}
function pricing() {
  const c = S.cfg, pro = S.me && S.me.plan === 'pro';
  main.innerHTML = `<h1>Pricing</h1><p class="muted">Listing a deal is always free.</p>
  <div class="plans"><div><h2>Free</h2><p class="p">$0</p><ul><li>Browse every deal</li><li>Sign confidentiality agreements and open deal rooms: address, documents and seller's notes</li><li>Message sellers through the site and submit offers</li><li>${c.freeBoxes} buy boxes with deal alerts</li><li>Early access to deals that match your buy boxes</li><li>List your own deals</li><li>Lender directory and loan requests</li><li>No charge to browse or offer. A buyer who closes on a deal found here pays ${esc(S.cfg.siteName)} ${esc(String(c.feePct))}% of the purchase price at closing, as set out in the confidentiality agreement</li>${c.nycData ? `<li>${c.nycFreeReports} New York City property reports a day</li>` : ''}</ul>${S.me ? '' : '<a class="btn ghost" href="/signup">Create account</a>'}</div>
  <div><h2>Pro</h2><p class="p">${esc(c.proPriceLabel)}</p><ul><li>Everything in Free</li><li>The seller's direct phone and email in every deal room you open</li>${c.earlyHours ? `<li>Every new deal ${c.earlyHours} hours before it opens to all members</li>` : ''}<li>Up to 20 buy boxes</li>${c.nycData ? '<li>Unlimited New York City property reports and the air rights screen</li>' : ''}</ul>
  ${pro ? '<p><b>You are on Pro.</b></p>' : c.billingEnabled ? '<button class="btn" id="up">Upgrade to Pro</button>' : '<button class="btn" id="reqpro">Request Pro</button><p class="muted small">Card payment opens soon. Until then we set you up by email.</p>'}</div></div>`;
  const rq = $('#reqpro'); if (rq) rq.onclick = async () => { if (needLogin()) return; try { await api('POST', '/api/billing/request'); rq.outerHTML = '<p class="note info">Request sent. We will email you to set up Pro.</p>'; } catch (e) { toast(e.message, true); } };
  const up = $('#up'); if (up) up.onclick = async () => { if (needLogin()) return; try { location.href = (await api('POST', '/api/billing/checkout')).url; } catch (e) { toast(e.message, true); } };
}
const DRAFT = () => (S.me && S.me.role === 'admin' ? '<p class="note">Admin note, not shown to members: this text is a starting draft. Have your attorney review and replace it before launch.</p>' : '');
const legal = {
  terms: () => { const site = esc(S.cfg.siteName), fee = esc(String(S.cfg.feePct)); return `<div class="prose"><h1>Terms of use</h1>${DRAFT()}
    <h2>What this site is</h2><p>${site} is a marketplace where owners and their brokers present real estate that is not publicly listed to prospective buyers. ${site} is not the buyer or the seller in any transaction, does not hold deposits, and does not verify listings beyond the review described on the site.</p>
    <h2>Your account</h2><p>You must be at least 18 and give accurate information. You are responsible for activity on your account and for the accuracy of what you post. Brokers must hold the licenses required where they operate and give their license number. We may suspend or close an account that breaks these terms.</p>
    <h2>Fees</h2><p>Listing a property is free. A Pro membership is billed monthly at the price shown on the pricing page until cancelled. In addition, ${site} earns a fee of ${fee}% of the gross purchase price on the closing of any property bought by a member who opened its deal room, payable by the buyer at closing, as set out in the confidentiality, non-circumvention and fee agreement the buyer signs for that deal. That fee is separate from any broker's commission.</p>
    <h2>Non-circumvention</h2><p>Members will not use the site to identify a property, an owner or a buyer and then deal outside it to avoid the fee or a broker's commission. The agreement signed for each deal and the listing terms govern.</p>
    <h2>Listings and offers</h2><p>Listings are not offers to sell. Offers and counters submitted through the site are non-binding expressions of interest until the parties sign a contract.</p>
    <h2>Confidentiality</h2><p>Deal room materials are governed by the agreement you sign for each deal. Do not post or share them elsewhere.</p>
    <h2>Property records and analysis</h2><p>Property records shown on the site come from public agencies and are reproduced as published; they can be incomplete or out of date. Figures, signals, rankings and answers from the analyst, which is an automated AI tool, are for information only. Nothing on the site is investment, legal, tax or appraisal advice. Do your own diligence.</p>
    <h2>Acceptable use</h2><p>Do not post property you are not authorised to offer, misstate facts, harvest other members' details, copy the site's data in bulk, or use the site to contact people for purposes unrelated to a transaction.</p>
    <h2>Liability</h2><p>The site is provided as is. To the extent the law allows, ${site} is not liable for indirect or consequential loss, and its total liability to a member is limited to the fees that member paid to ${site} in the prior 12 months.</p>
    <h2>General</h2><p>New York law governs these terms and disputes will be heard in the courts in New York County. We may change these terms; we will post the new version and, for a material change, tell members by email. Questions: ${esc(S.cfg.contactEmail || 'the contact address on this page')}.</p></div>`; },
  privacy: () => { const site = esc(S.cfg.siteName); return `<div class="prose"><h1>Privacy policy</h1>${DRAFT()}
    <h2>What we collect</h2><p>What you give us: your name, company, role, license number, email and phone; the deals you list and the documents you upload; your buy boxes; and the messages and offers you send. What we record: the deals you view, save and sign for, and, when you sign an agreement, the name you typed, the date and time, and your network address.</p>
    <h2>How we use it</h2><p>To run the marketplace: showing a deal's lister who signed for it, matching deals to buy boxes, sending alerts you asked for, reviewing listings, collecting fees, and preventing misuse. We do not sell your information.</p>
    <h2>What other members see</h2><p>When you sign for a deal, its lister sees your name, company, email, phone and buyer profile. When your deal is live, buyers who sign see the address, your documents and the contact details you entered. Forum posts show your name, company and role.</p>
    <h2>Companies that help us run the site</h2><p>Our hosting provider stores the site's data. Our payment processor handles card payments; we never see or store card numbers. Our email provider sends messages on our behalf. When a member uses the analyst, the deal's figures and the question are sent to an AI model provider to produce the answer; the property address and people's names are not sent.</p>
    <h2>Public records</h2><p>Property records, including owner names and business addresses, are taken from public government sources and shown as published. To report an error in a record, contact the agency that publishes it; to raise a concern with us, write to the address below.</p>
    <h2>Cookies</h2><p>We use one cookie, to keep you signed in. We do not use advertising or tracking cookies.</p>
    <h2>Keeping and deleting</h2><p>We keep account and transaction records while your account is open and for as long afterwards as we need them for legal, tax and fee purposes, including records of signed agreements. You can ask for a copy of your information, or ask us to correct or delete it, by writing to ${esc(S.cfg.contactEmail || 'the contact address on this page')}.</p>
    <h2>Changes</h2><p>We will post changes here and, for a material change, tell members by email.</p></div>`; },
  listing: () => { const site = esc(S.cfg.siteName), fee = esc(String(S.cfg.feePct)); return `<div class="prose"><h1>Listing terms</h1>${DRAFT()}<p class="muted">Version ${esc(S.cfg.listingTermsVersion)}. You accept these when you send a deal for review.</p>
    <h2>Authority</h2><p>You are the owner of the property, or you are authorised in writing by the owner to offer it, or you are the owner's licensed listing broker. You will give us evidence of that if we ask.</p>
    <h2>Accuracy</h2><p>The information and documents you post are accurate to the best of your knowledge, you have the right to share them, and you will correct them if they change.</p>
    <h2>Availability</h2><p>You will confirm when asked that the property is still available, and mark it under contract, sold or withdrawn promptly.</p>
    <h2>Buyers</h2><p>Buyers who sign the confidentiality, non-circumvention and fee agreement receive the address, your documents and your contact details. You choose for each deal whether that happens as soon as a buyer signs or only after you approve the buyer. You can see everyone who signed.</p>
    <h2>${site} fee</h2><p>Listing is free and ${site} charges the lister nothing. ${site} earns a fee of ${fee}% of the gross purchase price, paid by the buyer at closing, on a sale of the property to any buyer who signed for it through the site, if the closing is within 24 months of that signature. You agree that the fee may be shown on the closing statement, and you will tell us when the property goes under contract with such a buyer, and the price and date when it closes.</p>
    <h2>Non-circumvention</h2><p>For 24 months after a buyer signs for your deal, you will not arrange or complete a sale of the property to that buyer, or to anyone acting with it, in a way intended to avoid the ${site} fee. Your own commission and your agreement with the owner are not affected by these terms.</p>
    <h2>General</h2><p>We may decline or remove a listing. New York law governs these terms.</p></div>`; },
  nda: () => `<div class="prose"><h1>Confidentiality agreement</h1>${DRAFT()}<p class="muted">Version ${esc(S.cfg.ndaVersion)}. You sign this once for each deal.</p>${ndaText()}</div>`,
};

// ------------------------------------------------------------ New York City property records
const DOC_NAMES = { DEED: 'Deed', DEEDO: 'Deed, other', MTGE: 'Mortgage', SAT: 'Satisfaction of mortgage', ASST: 'Assignment of mortgage', AGMT: 'Agreement', 'M&CON': 'Mortgage and consolidation', SPRD: 'Mortgage spreader', CORRM: 'Correction mortgage', 'AL&R': 'Assignment of leases and rents', UCC1: 'UCC financing statement', UCC3: 'UCC amendment', LEAS: 'Lease', MLIEN: 'Mechanic\'s lien', LPNS: 'Lis pendens', TLS: 'Tax lien sale certificate', RPTT: 'Transfer tax return', EASE: 'Easement', DECL: 'Declaration' };
const sf = (x) => (x == null ? '—' : Number(x).toLocaleString('en-US') + ' SF');
async function propertySearch() {
  if (needLogin()) return;
  const text = new URLSearchParams(location.search).get('q') || '';
  main.innerHTML = `<h1>New York City property records</h1><p class="muted">${S.me.plan === 'pro' || S.me.role === 'admin' ? '' : `The free plan includes ${plural(S.cfg.nycFreeReports, 'report', 'reports')} a day. `}Ownership, sales, mortgages, development potential, violations and permits for any building in the five boroughs, read from the city's public records.</p>
  <form id="ps" class="filters"><div class="wide"><label for="pq">Street address</label><input id="pq" name="q" value="${esc(text)}" placeholder="350 Fifth Avenue, Manhattan" required></div><div><button class="btn" type="submit">Find the building</button></div></form>
  <div id="pr"></div><p class="small"><a href="/rankings">Most active lenders, buyers and sellers</a> <span class="muted">·</span> <a href="/air-rights">Air rights screen</a> <span class="muted">(Pro)</span></p><div id="savedprops"></div>`;
  savedProps();
  suggestBox($('#pq'));
  $('#ps').addEventListener('submit', (e) => { e.preventDefault(); go('/property?q=' + encodeURIComponent($('#pq').value.trim())); });
  if (text) {
    const { results } = await api('GET', '/api/nyc/search?q=' + encodeURIComponent(text));
    if (results.length === 1) { history.replaceState(null, '', `/property/${results[0].bbl}${results[0].bin ? `?bin=${results[0].bin}` : ''}`); return render(); }
    $('#pr').innerHTML = results.length ? `<div class="scroll"><table class="list narrow"><thead><tr><th>Address</th><th>Borough</th><th>Borough-block-lot</th></tr></thead><tbody>${results.map((r) => { const href = `/property/${esc(r.bbl)}${r.bin ? `?bin=${esc(r.bin)}` : ''}`; return `<tr data-href="${href}"><td><a href="${href}">${esc(r.label)}</a></td><td>${esc(r.borough)}</td><td>${esc(r.bbl)}</td></tr>`; }).join('')}</tbody></table></div>` : '<div class="empty"><h3>No building found at that address</h3><p class="muted">Add the borough, or check the street number.</p></div>';
  }
}
// The member's saved buildings, under the records search, with a download as a spreadsheet file.
async function savedProps() {
  const box = $('#savedprops'); if (!box) return;
  const { saved } = await api('GET', '/api/saved-properties'); if (!saved.length) { box.innerHTML = ''; return; }
  box.innerHTML = `<h2>Your saved properties</h2><p class="muted small">Each is checked against city records daily. You get an alert when a new deed, mortgage, permit or violation is recorded.</p><div class="scroll"><table class="list"><thead><tr><th>Address</th><th>Borough</th><th>Owner of record</th><th>Saved</th><th></th></tr></thead><tbody>${saved.map((p) => `<tr><td><a href="/property/${esc(p.bbl)}${p.bin ? `?bin=${esc(p.bin)}` : ''}">${esc(p.address || p.bbl)}</a></td><td>${esc(p.borough)}</td><td class="small">${esc(p.owner) || '—'}</td><td class="nowrap small">${day(p.created_at)}</td><td class="acts"><button class="btn quiet sm" data-unsave="${esc(p.bbl)}">Remove</button></td></tr>`).join('')}</tbody></table></div><p><button class="btn ghost sm" id="propcsv" type="button">Download as a spreadsheet file</button></p>`;
  $$('[data-unsave]', box).forEach((b) => { b.onclick = () => act(b, async () => { await api('DELETE', `/api/saved-properties/${b.dataset.unsave}`); toast('Removed from your list'); savedProps(); }); });
  $('#propcsv').onclick = () => {
    const cell = (v) => { let t = String(v ?? ''); if (/^[=+\-@]/.test(t)) t = `'${t}`; return `"${t.replace(/"/g, '""')}"`; }; // a leading quote stops a spreadsheet from running a cell as a formula
    const csv = [['Address', 'Borough', 'Borough-block-lot', 'Owner of record', 'Saved'], ...saved.map((p) => [p.address, p.borough, p.bbl, p.owner, p.created_at.slice(0, 10)])].map((r) => r.map(cell).join(',')).join('\r\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = 'saved-properties.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
}
async function propertyReport(bbl) {
  if (needLogin()) return;
  let data;
  try { data = await api('GET', `/api/nyc/property/${bbl}${location.search}`); }
  catch (e) { if (e.status !== 402) throw e; main.innerHTML = `<div class="empty"><h1>Daily limit reached</h1><p class="muted">${esc(e.message)}</p><a class="btn" href="/pricing">See Pro</a></div>`; return; }
  const dt = (x) => (/^\d{4}-\d{2}-\d{2}/.test(x || '') ? new Date(x.slice(0, 10) + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : esc(x || ''));
  const r = data.report, L = r.lot, docRow = (d, a, b) => `<tr><td class="nowrap">${dt(d.date)}</td><td>${esc(DOC_NAMES[d.type] || d.type)}</td><td class="right">${d.amount ? money(d.amount) : '—'}</td><td class="small">${esc(d.party1.join('; ')) || '—'}</td><td class="small">${esc(d.party2.join('; ')) || '—'}</td><td><a href="${esc(d.url)}" target="_blank" rel="noopener">Document</a><span class="printonly small">${esc(d.id || '')}</span></td></tr>`;
  const docs = (rows, h1, h2) => (rows.length ? `<div class="scroll"><table class="list"><thead><tr><th>Date</th><th>Document</th><th class="right">Amount</th><th>${h1}</th><th>${h2}</th><th>Record</th></tr></thead><tbody>${rows.map(docRow).join('')}</tbody></table></div>` : '<p class="muted">None on record.</p>');
  const failed = Object.entries(r.sources).filter(([, ok]) => !ok).map(([k]) => ({ lot: 'the tax lot record', documents: 'deeds and mortgages', dob: 'Buildings Department violations', ecb: 'Environmental Control Board violations', permits: 'permits', hpd: 'the housing registration', owners: 'registered owner contacts', comps: 'nearby sales', liens: 'tax liens', litigation: 'housing court cases', evictions: 'evictions', company: 'the state company record' }[k])).filter(Boolean);
  const na = '<p class="note">Not available: the city did not answer for this section. <a href="" data-reload="1">Try again</a></p>';
  const years = r.last_deed && r.last_deed.date ? Math.floor((Date.now() - new Date(r.last_deed.date)) / 31557600000) : null;
  main.innerHTML = `<p class="muted small"><a href="/property">Property records</a> / ${esc(r.borough_name)}, block ${esc(r.block)}, lot ${esc(r.bbl.slice(6).replace(/^0+/, ''))}</p>
  <h1>${esc(L ? L.address : `Lot ${r.bbl}`)}</h1><p class="muted">${esc(r.borough_name)}${L && L.zip ? ` ${esc(L.zip)}` : ''} &nbsp;|&nbsp; Borough-block-lot ${r.bbl}</p>${data.live_deal ? `<p class="note info">This building is listed as a deal you have access to. <a href="/deals/${Number(data.live_deal)}">Open the deal</a></p>` : ''}${data.remaining != null ? `<p class="muted small">${plural(data.remaining, 'free report', 'free reports')} left today.</p>` : ''}
  ${failed.length ? `<p class="note">The city did not return ${esc(failed.join(', '))} for this request. Those sections are marked not available.</p>` : ''}
  ${L ? `<dl class="facts"><div><dt>Owner of record</dt><dd>${esc(L.owner) || '—'}</dd></div><div><dt>Last sale</dt><dd>${r.last_sale ? `${money(r.last_sale.amount)}` : '—'}${r.last_sale ? `<div class="small muted">${dt(r.last_sale.date)}</div>` : ''}</dd></div><div><dt>Held</dt><dd>${years != null ? `${years} ${years === 1 ? 'year' : 'years'}` : '—'}</dd></div><div><dt>Assessed value</dt><dd>${money(L.assess_total)}</dd></div>
    <div><dt>Building class</dt><dd>${esc(L.bldgclass) || '—'}</dd></div><div><dt>Units</dt><dd>${L.units_total ?? '—'}${L.units_res != null ? ` (${L.units_res} residential)` : ''}</dd></div><div><dt>Building area</dt><dd>${sf(L.bldgarea)}</dd></div><div><dt>Built</dt><dd>${L.yearbuilt || '—'}${L.yearalter ? `, altered ${L.yearalter}` : ''}</dd></div></dl>
  ${L ? `<p class="row"><button class="btn ghost sm" type="button" id="saveprop">Save to my list</button><a class="small" target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${L.address}, ${L.borough}, NY ${L.zip}`)}">Open in Google Maps</a></p>` : ''}
  ${r.signals ? `<fieldset><legend>Signals</legend>${r.signals.length ? `<dl class="kv">${r.signals.map((x) => `<dt>${esc(x.label)}</dt><dd class="small">${esc(x.detail)}</dd>`).join('')}</dl>` : '<p class="muted">None of the signals we check for appear on this lot: no tax lien sale listing, no open class C housing violations, no unpaid Environmental Control Board penalties, fewer than three active Buildings Department violations, and an owner of under 20 years.</p>'}</fieldset>` : ''}
  ${L && L.community_district !== undefined ? `<fieldset><legend>Location</legend><dl class="kv"><dt>Community district</dt><dd>${esc(L.community_district) || '—'}</dd><dt>City Council district</dt><dd>${esc(L.council) || '—'}</dd><dt>School district</dt><dd>${esc(L.school_district) || '—'}</dd><dt>Police precinct</dt><dd>${esc(L.precinct) || '—'}</dd><dt>Flood zone</dt><dd>${L.flood_2007 || L.flood_2015 ? `In the 1% annual chance floodplain on the ${[L.flood_2007 && '2007 flood insurance map', L.flood_2015 && '2015 preliminary map'].filter(Boolean).join(' and the ')}` : 'Not flagged on the 2007 flood insurance map or the 2015 preliminary map'} <span class="muted small">(city tax-lot file; confirm with a flood determination)</span></dd></dl></fieldset>` : ''}
  <fieldset><legend>Development</legend><dl class="kv"><dt>Zoning</dt><dd>${esc(L.zoning) || '—'}${L.overlay ? `, overlay ${esc(L.overlay)}` : ''}</dd><dt>Lot area</dt><dd>${sf(L.lotarea)}</dd><dt>Floors</dt><dd>${L.floors ?? '—'}</dd>
    <dt>Built floor area ratio</dt><dd>${L.builtfar ?? '—'}</dd><dt>Permitted floor area ratio</dt><dd>Residential ${L.residfar ?? '—'}, commercial ${L.commfar ?? '—'}, community facility ${L.facilfar ?? '—'}</dd>
    <dt>Unused floor area, estimate</dt><dd>${L.unused_sf != null ? sf(L.unused_sf) : '—'}<div class="hint">Highest permitted ratio times lot area, less existing building area. An estimate from the tax-lot file, not a zoning analysis.</div></dd>
    <dt>Historic district</dt><dd>${esc(L.histdist) || 'None'}</dd><dt>Landmark</dt><dd>${esc(L.landmark) || 'None'}</dd></dl></fieldset>` : '<p class="note">No tax-lot record was returned for this number.</p>'}
  <fieldset><legend>Deeds</legend>${r.sources.documents ? docs(r.deeds, 'From', 'To') : na}</fieldset>
  <fieldset><legend>Mortgages and related documents</legend>${r.sources.documents ? docs(r.mortgages, 'Borrower or assignor', 'Lender or assignee') : na}</fieldset>
  ${r.other_docs.length ? `<fieldset><legend>Other recorded documents</legend>${docs(r.other_docs, 'Party 1', 'Party 2')}</fieldset>` : ''}
  <fieldset><legend>Buildings Department violations</legend>${!r.has_bin ? '<p class="muted">The city has no building number on file for this lot, so Buildings Department violations cannot be matched to it. Search the street address to load them.</p>' : !r.sources.dob ? na : r.dob.length ? `<div class="scroll"><table class="list"><thead><tr><th>Issued</th><th>Number</th><th>Type</th><th>Status</th></tr></thead><tbody>${r.dob.map((v) => `<tr><td class="nowrap">${dt(v.date)}</td><td>${esc(v.number)}</td><td class="small">${esc(v.type)}${v.description ? `<div class="muted">${esc(v.description)}</div>` : ''}</td><td class="small">${esc(v.category)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">None on record.</p>'}</fieldset>
  ${r.has_bin ? `<fieldset><legend>Environmental Control Board violations</legend>${!r.sources.ecb ? na : r.ecb.length ? `<div class="scroll"><table class="list"><thead><tr><th>Issued</th><th>Number</th><th>Description</th><th>Status</th><th class="right">Penalty</th><th class="right">Balance due</th></tr></thead><tbody>${r.ecb.map((v) => `<tr><td class="nowrap">${dt(v.date)}</td><td>${esc(v.number)}</td><td class="small">${esc(v.description)}<div class="muted">${esc(v.respondent)}</div></td><td class="small">${esc(v.status)} ${esc(v.severity)}</td><td class="right">${money(v.penalty)}</td><td class="right">${money(v.balance)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">None on record.</p>'}</fieldset>
  <fieldset><legend>Permits</legend>${!r.sources.permits ? na : r.permits.length ? `<div class="scroll"><table class="list"><thead><tr><th>Issued</th><th>Job</th><th>Type</th><th>Status</th><th>Contractor</th></tr></thead><tbody>${r.permits.map((v) => `<tr><td class="nowrap">${dt(v.issued)}</td><td>${esc(v.job)}</td><td>${esc(v.type)} ${esc(v.work)}</td><td>${esc(v.status)}</td><td class="small">${esc(v.permittee)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">None on record.</p>'}</fieldset>` : ''}
  ${r.people && r.people.length ? `<fieldset id="people"><legend>People behind this building</legend>
  <div class="scroll"><table class="list"><thead><tr><th>Name</th><th>Role</th><th>Address on the filing</th>${r.people.some((x) => x.phone) ? '<th>Phone on the filing</th>' : ''}<th>Filed with</th></tr></thead><tbody>${[...r.people].sort((a, b) => (b.phone ? 1 : 0) - (a.phone ? 1 : 0) || String(b.date).localeCompare(String(a.date))).map((x) => `<tr><td><b>${esc(titleCase(x.name))}</b></td><td class="small">${esc(x.role)}</td><td class="small">${esc(titleCase(x.address)) || '—'}</td>${r.people.some((y) => y.phone) ? `<td class="nowrap">${x.phone ? `<a href="tel:${esc(x.phone.replace(/\D/g, ''))}">${esc(x.phone)}</a>` : '—'}</td>` : ''}<td class="small nowrap">${esc(x.source)}${x.date ? `<div class="muted">${dt(x.date)}</div>` : ''}</td></tr>`).join('')}</tbody></table></div>
  ${r.portfolio && r.portfolio.buildings.length ? `<h3 class="sub">${plural(r.portfolio.buildings.length, 'other building', 'other buildings')} registered from the same business address${r.portfolio.more ? ' (first 300)' : ''}</h3><p class="share small">${r.portfolio.buildings.slice(0, 40).map((b) => `<a href="/property/${esc(b.bbl)}">${esc(titleCase(b.address))}${b.borough ? `, ${esc(titleCase(b.borough))}` : ''}</a>`).join('')}${r.portfolio.buildings.length > 40 ? `<span class="muted">and ${r.portfolio.buildings.length - 40} more</span>` : ''}</p>` : ''}
  </fieldset>` : ''}
  <fieldset><legend>Owner registration</legend>${!r.registration || r.sources.owners === false ? na : r.registration.contacts.length ? `<div class="scroll"><table class="list"><thead><tr><th>Role</th><th>Name</th><th>Business address</th></tr></thead><tbody>${r.registration.contacts.map((c) => `<tr><td class="nowrap">${esc(c.role)}</td><td>${esc(c.name)}${c.title ? `<div class="muted small">${esc(c.title)}</div>` : ''}</td><td class="small">${esc([c.address, c.city].filter(Boolean).join(', ')) || '—'}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No registration on file. The city requires one for residential buildings with three or more units.</p>'}</fieldset>
  ${r.owner_is_company ? `<fieldset><legend>Owner company record</legend>${r.sources.company === false ? na : r.owner_company ? `<dl class="kv"><dt>Company</dt><dd>${esc(r.owner_company.name)} <span class="muted small">(${esc(r.owner_company.type.toLowerCase())}, state ID ${esc(r.owner_company.dos_id)})</span></dd><dt>Formed</dt><dd>${dt(r.owner_company.formed)}${r.owner_company.jurisdiction ? `, ${esc(r.owner_company.jurisdiction)}` : ''}</dd><dt>Address for legal papers</dt><dd>${esc([r.owner_company.process_name, r.owner_company.process_address].filter(Boolean).join(', ')) || '—'}</dd>${r.owner_company.officer ? `<dt>Chief executive on file</dt><dd>${esc([r.owner_company.officer, r.owner_company.officer_address].filter(Boolean).join(', '))}</dd>` : ''}${r.owner_company.agent ? `<dt>Registered agent</dt><dd>${esc([r.owner_company.agent, r.owner_company.agent_address].filter(Boolean).join(', '))}</dd>` : ''}</dl>` : '<p class="muted">No New York Department of State record matches this owner name exactly. The company may be registered under a slightly different name or in another state.</p>'}</fieldset>` : ''}
  ${r.litigation ? `<fieldset><legend>Housing court cases and evictions</legend>${r.sources.litigation === false || r.sources.evictions === false ? na : `<p>${r.litigation.length ? `<b>${r.litigation.length}</b> ${r.litigation.length === 1 ? 'case' : 'cases'} brought by the city against the owner` : 'No cases brought by the city against the owner'}; ${r.evictions.length ? `<b>${r.evictions.length}</b> marshal ${r.evictions.length === 1 ? 'eviction' : 'evictions'} on record${r.evictions.length ? `, the latest ${dt(r.evictions[0].date)}` : ''}` : 'no marshal evictions on record'}.</p>${r.litigation.length ? `<div class="scroll"><table class="list"><thead><tr><th>Opened</th><th>Case type</th><th>Status</th><th>Judgement</th><th>Respondent</th></tr></thead><tbody>${r.litigation.slice(0, 20).map((c) => `<tr><td class="nowrap">${dt(c.opened)}</td><td>${esc(c.type)}</td><td>${esc(c.status)}</td><td>${c.judgement ? 'Yes' : 'No'}</td><td class="small">${esc(c.respondent)}</td></tr>`).join('')}</tbody></table></div>` : ''}`}</fieldset>` : ''}
  <fieldset><legend>Housing violations</legend>${!r.hpd || r.sources.hpd === false ? na : r.hpd_total ? `<p>Open now: <b>${r.hpd_open.C || 0}</b> class C (immediately hazardous), <b>${r.hpd_open.B || 0}</b> class B (hazardous), <b>${r.hpd_open.A || 0}</b> class A (non-hazardous). <span class="muted">${r.hpd_total >= 300 ? 'More than 300' : r.hpd_total} on record${r.hpd_total > r.hpd.length ? `; the latest ${r.hpd.length} are listed` : ''}.</span></p><div class="scroll"><table class="list"><thead><tr><th>Inspected</th><th>Class</th><th>Status</th><th>Apt</th><th>Description</th></tr></thead><tbody>${r.hpd.slice(0, 40).map((v) => `<tr><td class="nowrap">${dt(v.date)}</td><td>${esc(v.cls)}</td><td>${v.open ? '<span class="tag stamp">Open</span>' : '<span class="tag quiet">Closed</span>'}</td><td>${esc(v.apartment) || '—'}</td><td class="small">${esc(v.description)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No housing violations on record for this lot.</p>'}</fieldset>
  <fieldset><legend>Recent building sales nearby</legend>${!r.comps || r.sources.comps === false ? na : r.comps.length ? (() => { const v = r.comps.map((c) => c.ppsf).filter(Boolean).sort((a, b) => a - b), med = v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : Math.round((v[v.length / 2 - 1] + v[v.length / 2]) / 2)) : null;
    return `<p>${med ? `Median price per square foot: <b>$${med.toLocaleString('en-US')}</b>. ` : ''}<span class="muted">Whole-building sales of the same building class in ZIP code ${esc(L ? L.zip : '')}, most recent first. Price per square foot is the recorded sale price divided by the gross building area; the median is the middle value across these ${r.comps.length} sales. Sales of single co-op and condo units are left out.</span></p><div class="scroll"><table class="list"><thead><tr><th>Sold</th><th>Address</th><th>Class</th><th class="right">Price</th><th class="right">Building SF</th><th class="right">Per SF</th><th class="right">Units</th><th class="right">Per unit</th></tr></thead><tbody>${r.comps.map((c) => `<tr><td class="nowrap">${dt(c.date)}</td><td>${esc(c.address)}</td><td>${esc(c.cls)}</td><td class="right">${money(c.price)}</td><td class="right">${c.sf ? c.sf.toLocaleString('en-US') : '—'}</td><td class="right">${c.ppsf ? `$${c.ppsf.toLocaleString('en-US')}` : '—'}</td><td class="right">${c.units || '—'}</td><td class="right">${c.ppu ? money(c.ppu) : '—'}</td></tr>`).join('')}</tbody></table></div>`; })() : '<p class="muted">No whole-building sales of this class recorded in this ZIP code in the last year.</p>'}</fieldset>
  ${r.stale ? '<p class="note">The city data service is not answering right now. This is the last copy we saved.</p>' : ''}
  <p class="small"><button class="linkbtn" id="print">Print this report</button></p>`;
  $('#print').onclick = () => window.print();
  const sp = $('#saveprop'); if (sp) sp.onclick = () => act(sp, async () => { await api('POST', `/api/saved-properties/${r.bbl}`, { bin: r.bin, address: L.address, borough: L.borough, owner: L.owner }); toast('Saved. Your list is on the NYC records page.'); });
  $$('[data-reload]').forEach((x) => { x.onclick = (e) => { e.preventDefault(); render(); }; });
}
// Every name on the record leads to its own page: the deals it has done, through which companies, and with whom.
const coSlug = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const coName = (t) => titleCase(t).replace(/\bLlc\b/g, 'LLC').replace(/\bLp\b/g, 'LP').replace(/\bLlp\b/g, 'LLP').replace(/\bNa\b/g, 'NA');
const coLink = (name, slug) => { const sl = slug || coSlug(name); return sl.length >= 3 ? `<a href="/company/${esc(sl)}">${esc(coName(name))}</a>` : esc(coName(name)); };
async function companyPage(slug) {
  let r; try { r = await api('GET', `/api/company/${encodeURIComponent(slug)}`); } catch { main.innerHTML = '<div class="empty"><h1>Nothing on file for that name</h1><p><a href="/rankings">Most active</a></p></div>'; return; }
  const c = r.company, order = ['Buyer', 'Seller', 'Borrower', 'Lender', 'Landlord', 'Tenant'], verb = { Buyer: 'Bought', Seller: 'Sold', Borrower: 'Borrowed', Lender: 'Lent', Landlord: 'Leased out', Tenant: 'Leased' };
  const cells = order.filter((k) => c.tally[k]).map((k) => [verb[k], `${short(c.tally[k].volume)}`, plural(c.tally[k].count, 'deal', 'deals')]);
  const lender = c.tally.Lender && (!c.tally.Buyer || c.tally.Lender.count > c.tally.Buyer.count);
  const split = (title, rows) => (rows.length > 1 ? `<div><h2>${title}</h2><table class="list nxfacts"><tbody>${rows.slice(0, 8).map((x) => `<tr><td class="muted">${esc(x.label)}</td><td>${short(x.volume)} <span class="muted small">${plural(x.count, 'deal', 'deals')}</span></td></tr>`).join('')}</tbody></table></div>` : '');
  const what = { DEED: 'Sale', MTGE: 'Mortgage', AGMT: 'Consolidation', 'M&CON': 'Consolidation', SPRD: 'Spreader', CMTG: 'Mortgage', ASPM: 'Assumption', MLEA: 'Lease', LEAS: 'Lease', ASSTO: 'Lease assignment', DEVR: 'Air rights', DEEDO: 'Deed' };
  document.title = `${coName(c.name || slug)} | ${S.cfg.siteName}`;
  main.innerHTML = `<p class="muted small"><a href="/data">Data</a> / <a href="/rankings">Most active</a></p><h1>${esc(coName(c.name || slug.replace(/-/g, ' ')))}</h1>
  ${c.firm ? `<p>Recorded documents tie this company to ${coLink(c.firm.name, c.firm.slug)}.</p>` : ''}${c.signer ? `<p>${esc(titleCase(c.signer))} has signed city filings for it.</p>` : ''}
  ${c.through.length ? `<p class="muted">Acts through ${esc(c.through.slice(0, 12).map(coName).join(', '))}${c.through.length > 12 ? ` and ${c.through.length - 12} more` : ''}.</p>` : ''}
  ${S.me ? `<p><button class="btn ghost sm" type="button" id="cofollow">${r.following ? 'Following' : 'Follow'}</button> <span class="muted small">Email me when a new deed or mortgage names it.</span></p>` : ''}
  ${cells.length ? `<dl class="factbox">${cells.map(([k, v, n2]) => `<div><dt>${k}</dt><dd>${v}</dd><dt>${n2}</dt></div>`).join('')}</dl>` : ''}
  <div class="cosplit">${split('By property type', c.types)}${split('By borough', c.boroughs)}${c.counterparties.length ? `<div><h2>${lender ? 'Largest borrowers' : 'Most frequent on the other side'}</h2><table class="list nxfacts"><tbody>${c.counterparties.map((x) => `<tr><td>${coLink(x.name, x.slug)}</td><td>${short(x.volume)} <span class="muted small">${plural(x.count, 'deal', 'deals')}</span></td></tr>`).join('')}</tbody></table></div>` : ''}</div>
  <h2>Recorded deals${r.store.since ? ` since ${day(`${r.store.since} 00:00:00`)}` : ''}</h2>
  ${c.deals.length ? `<div class="scroll"><table class="list doclist"><thead><tr><th>Recorded</th><th>Deal</th><th>Property</th><th class="right">Amount</th><th>Other side</th></tr></thead><tbody>${c.deals.map((d) => `<tr><td class="nowrap small">${day(`${d.recorded} 00:00:00`)}</td><td>${esc(what[d.type] || 'Document')}<div class="muted small">${esc(d.role)}${d.as ? ` as ${esc(coName(d.as))}` : ''}</div></td><td>${d.bbl ? `<a href="/building/${esc(d.bbl)}">${esc(titleCase(d.address))}</a>` : esc(titleCase(d.address))}${d.lots > 1 ? ` and ${plural(d.lots - 1, 'more lot', 'more lots')}` : ''}<div class="muted small">${esc(d.borough)}</div></td><td class="right"><b>${short(d.amount)}</b></td><td>${d.other.map((o) => coLink(o.name, o.slug)).join(', ')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No deals of $2 million or more are on file for this name yet.</p>'}`;
  const fb = $('#cofollow'); if (fb) fb.addEventListener('click', async () => { const on = fb.textContent !== 'Following'; const x = await api('POST', `/api/company/${encodeURIComponent(slug)}/follow`, { on }); fb.textContent = x.following ? 'Following' : 'Follow'; toast(x.following ? 'You will get an email when a new record names it.' : 'Stopped following.'); });
}
// Rental market: asking rents, listings and rent cuts by neighborhood.
const pctChange = (v) => (v == null ? "" : `${v > 0 ? "+" : ""}${(v * 100).toFixed(1)}%`);
const monthName = (m) => (/^\d{4}-\d{2}/.test(m || '') ? new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : '');
async function rentsPage() {
  const r = await api('GET', '/api/rents'), boro = new URLSearchParams(location.search).get('borough') || '';
  const head = '<p class="muted small"><a href="/data">Data</a> / Rents</p><h1>Asking rents by neighborhood</h1>';
  if (!r.areas.length) { main.innerHTML = `${head}<div class="empty"><h3>Rent figures are loading</h3><p class="muted">Reload this page in a minute.</p></div>`; return; }
  const boros = ['Manhattan', 'Brooklyn', 'Queens', 'Bronx', 'Staten Island'].filter((b) => r.areas.some((a) => a.borough === b));
  const whole = r.areas.filter((a) => !/neighbou?rhood/i.test(a.type || '') && (a.name === 'NYC' || boros.includes(a.name) || /^(all|nyc|new york)/i.test(a.name) || /borough|city/i.test(a.type || '')));
  const hoods = r.areas.filter((a) => !whole.includes(a) && (!boro || a.borough === boro) && a.rent.all).sort((a, b) => b.rent.all.value - a.rent.all.value);
  const cell = (x) => (x ? `$${num(Math.round(x.value))}` : '');
  const row = (a) => `<tr><td><a href="/rents/${esc(a.slug)}">${esc(a.name)}</a><div class="muted small">${esc(a.borough && a.borough !== a.name ? a.borough : '')}</div></td><td class="right"><b>${cell(a.rent.all)}</b></td><td class="right">${pctChange(a.rent.all && a.rent.all.change)}</td><td class="right">${cell(a.rent.studio)}</td><td class="right">${cell(a.rent.one)}</td><td class="right">${cell(a.rent.two)}</td><td class="right">${cell(a.rent.three)}</td><td class="right">${a.inventory ? num(Math.round(a.inventory.value)) : ''}</td><td class="right">${a.cuts ? `${(a.cuts.value <= 1 ? a.cuts.value * 100 : a.cuts.value).toFixed(0)}%` : ''}</td></tr>`;
  const thead = '<thead><tr><th>Area</th><th class="right">Median rent</th><th class="right">12 months</th><th class="right">Studio</th><th class="right">1 bed</th><th class="right">2 bed</th><th class="right">3+ bed</th><th class="right">Listings</th><th class="right">Cut rent</th></tr></thead>';
  main.innerHTML = `${head}<p class="muted">Median asking rent on listed apartments, ${esc(monthName(r.through))}.</p>
  <form id="rentfind" class="filters"><div class="wide"><label for="rfq">Rent report for a building</label><input id="rfq" name="q" placeholder="350 Fifth Avenue, Manhattan" required></div><div><button class="btn" type="submit">Find the building</button></div></form>
  ${whole.length ? `<div class="scroll"><table class="list">${thead}<tbody>${whole.map(row).join('')}</tbody></table></div>` : ''}
  <nav class="tabs" aria-label="Borough">${[['', 'All boroughs'], ...boros.map((b) => [b, b])].map(([k, t]) => `<a href="/rents${k ? `?borough=${encodeURIComponent(k)}` : ''}"${k === boro ? ' aria-current="page"' : ''}>${t}</a>`).join('')}</nav>
  <div class="scroll"><table class="list">${thead}<tbody>${hoods.map(row).join('')}</tbody></table></div>`;
  suggestBox($('#rfq'), (r) => go(`/rents/building/${r.bbl}`));
  onSubmit($('#rentfind'), async (o) => {
    const { results } = await api('GET', `/api/rent-find?q=${encodeURIComponent(o.q)}`);
    if (!results.length) return toast('No building found at that address. Add the borough and try again.', true);
    go(`/rents/building/${results[0].bbl}`);
  });
}
async function rentBuildingPage(bbl) {
  let r; try { r = await api('GET', `/api/rents/building/${bbl}`); } catch (e) { main.innerHTML = `<div class="empty"><h1>No rent report for that building</h1><p class="muted">${esc(e.message || '')}</p><p><a href="/rents">Rents by neighborhood</a></p></div>`; return; }
  const b = r.building, a = r.area, names = { all: 'All apartments', studio: 'Studio', one: '1 bed', two: '2 bed', three: '3+ bed' }, keys = ['all', 'studio', 'one', 'two', 'three'].filter((k) => a.rent[k]);
  const pick = r.likely && a.rent[r.likely] ? r.likely : 'all';
  document.title = `${b.address} rent report | ${S.cfg.siteName}`;
  const facts = [['Apartments', b.units ? num(b.units) : ''], ['Type', b.type], ['Built', b.year || ''], ['Floors', b.floors || ''], ['Building area', b.sqft ? `${num(b.sqft)} SF` : ''], ['Residential area', b.res_sqft ? `${num(b.res_sqft)} SF` : ''], ['Area per apartment', b.avg_sqft ? `${num(b.avg_sqft)} SF, common space included` : '']].filter(([, v]) => v);
  const cells = [[`${a.name} median rent`, `$${num(Math.round(a.rent.all.value))}`], ['12 months', pctChange(a.rent.all.change)], ['Rent per SF a year', r.per_sqft ? `$${r.per_sqft.toFixed(0)}` : '']].filter(([, v]) => v);
  main.innerHTML = `<p class="muted small"><a href="/data">Data</a> / <a href="/rents">Rents</a></p><h1>${esc(b.address)}</h1><p class="muted">${esc([a.name !== b.borough ? a.name : '', b.borough, b.zip, `Rents for ${monthName(r.through)}`].filter(Boolean).join(' | '))}</p>
  <dl class="factbox">${cells.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
  ${b.units ? '' : '<p class="note">The city records no apartments in this building, so the report shows area rents only.</p>'}
  <h2>The building</h2><table class="list nxfacts"><tbody>${facts.map(([k, v]) => `<tr><td class="muted">${k}</td><td>${esc(String(v))}</td></tr>`).join('')}</tbody></table>
  <p><a href="/property/${esc(r.bbl)}">Full property report</a></p>
  <h2>Asking rents in ${esc(a.name)}</h2>
  <div class="scroll"><table class="list"><thead><tr><th>Size</th><th class="right">Median rent</th><th class="right">12 months</th><th class="right">A year ago</th></tr></thead><tbody>${keys.map((k) => `<tr><td>${k === pick && r.likely ? `<b>${names[k]}</b><div class="muted small">Closest to this building's apartment size</div>` : names[k]}</td><td class="right">$${num(Math.round(a.rent[k].value))}</td><td class="right">${pctChange(a.rent[k].change)}</td><td class="right">${a.rent[k].year_ago ? `$${num(Math.round(a.rent[k].year_ago))}` : ''}</td></tr>`).join('')}</tbody></table></div>
  ${b.may_be_regulated ? '<p class="muted small">The building was built before 1974 and has six or more apartments, so some or all of them may be rent stabilized and rent for less.</p>' : ''}
  <h2>Three years of asking rents</h2>${lineChart(keys.filter((k) => a.series.rent[k]).map((k) => ({ label: names[k], points: a.series.rent[k] })))}
  ${a.inventory || a.cuts ? `<h2>The market now</h2><table class="list nxfacts"><tbody>${[['Apartments listed', a.inventory ? `${num(Math.round(a.inventory.value))}${a.inventory.change != null ? `, ${pctChange(a.inventory.change)} in 12 months` : ''}` : ''], ['Listings that cut their rent', a.cuts ? `${(a.cuts.value <= 1 ? a.cuts.value * 100 : a.cuts.value).toFixed(0)}%` : '']].filter(([, v]) => v).map(([k, v]) => `<tr><td class="muted">${k}</td><td>${esc(v)}</td></tr>`).join('')}</tbody></table>` : ''}
  <p><a href="/rents/${esc(a.slug)}">More on ${esc(a.name)} rents</a></p>`;
}
// A small line chart drawn as SVG: one line per series, months along the bottom.
function lineChart(seriesList, { money: isMoney = true } = {}) {
  const all = seriesList.flatMap((s2) => s2.points.filter(([, v]) => v != null).map(([, v]) => v)); if (all.length < 2) return '';
  const months = seriesList[0].points.map(([m]) => m), W = 720, H = 260, L = 56, R = 12, T = 12, B = 28, lo = Math.min(...all), hi = Math.max(...all), pad = (hi - lo) * 0.08 || 1, y0 = lo - pad, y1 = hi + pad;
  const X = (i) => L + (i / Math.max(1, months.length - 1)) * (W - L - R), Y = (v) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
  const ticks = [0, 0.5, 1].map((t) => y0 + t * (y1 - y0)), fmt = (v) => (isMoney ? `$${num(Math.round(v / 50) * 50)}` : num(Math.round(v)));
  const grid = ticks.map((v) => `<line x1="${L}" x2="${W - R}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}" class="ch-grid"/><text x="${L - 8}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end" class="ch-label">${fmt(v)}</text>`).join('');
  const xl = months.map((m, i) => (i % 12 === 0 || i === months.length - 1 ? `<text x="${X(i).toFixed(1)}" y="${H - 8}" text-anchor="middle" class="ch-label">${esc(m)}</text>` : '')).join('');
  const lines = seriesList.map((s2, k) => { const pts = s2.points.map(([, v], i) => (v == null ? null : `${X(i).toFixed(1)},${Y(v).toFixed(1)}`)).filter(Boolean).join(' '); return `<polyline points="${pts}" class="ch-line ch-${k}"/>`; }).join('');
  return `<figure class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(seriesList.map((s2) => s2.label).join(', '))} over time">${grid}${xl}${lines}</svg><figcaption class="small">${seriesList.map((s2, k) => `<span class="ch-key ch-${k}"></span>${esc(s2.label)}`).join(' ')}</figcaption></figure>`;
}
async function rentAreaPage(slug) {
  let r; try { r = await api('GET', `/api/rents/${encodeURIComponent(slug)}`); } catch { main.innerHTML = '<div class="empty"><h1>No rent figures for that area</h1><p><a href="/rents">All areas</a></p></div>'; return; }
  const a = r.area, names = { all: 'All apartments', studio: 'Studio', one: '1 bed', two: '2 bed', three: '3+ bed' }, keys = ['all', 'studio', 'one', 'two', 'three'].filter((k) => a.rent[k]);
  document.title = `${a.name} rents | ${S.cfg.siteName}`;
  const cells = [['Median asking rent', a.rent.all ? `$${num(Math.round(a.rent.all.value))}` : ''], ['12 months', pctChange(a.rent.all && a.rent.all.change)], ['Listings', a.inventory ? num(Math.round(a.inventory.value)) : ''], ['Cut their rent', a.cuts ? `${(a.cuts.value <= 1 ? a.cuts.value * 100 : a.cuts.value).toFixed(0)}%` : '']].filter(([, v]) => v);
  main.innerHTML = `<p class="muted small"><a href="/data">Data</a> / <a href="/rents">Rents</a></p><h1>${esc(a.name)} rents</h1><p class="muted">${esc([a.borough && a.borough !== a.name ? a.borough : '', monthName(r.through)].filter(Boolean).join(' | '))}</p>
  <dl class="factbox">${cells.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
  <h2>Median asking rent</h2>${lineChart(keys.filter((k) => a.series.rent[k]).map((k) => ({ label: names[k], points: a.series.rent[k] })))}
  <table class="list nxfacts"><thead><tr><th>Size</th><th class="right">Rent</th><th class="right">12 months</th></tr></thead><tbody>${keys.map((k) => `<tr><td class="muted">${names[k]}</td><td class="right">$${num(Math.round(a.rent[k].value))}</td><td class="right">${pctChange(a.rent[k].change)}</td></tr>`).join('')}</tbody></table>
  ${a.series.inventory ? `<h2>Apartments listed</h2>${lineChart([{ label: 'Listings', points: a.series.inventory }], { money: false })}` : ''}`;
}
async function loansDuePage() {
  const r = await api('GET', '/api/nyc/due');
  const head = '<p class="muted small"><a href="/data">Data</a> / Loans due</p><h1>Loans reaching five, seven and ten years</h1><p class="muted">Mortgages of $5 million or more recorded five, seven and ten years ago on buildings that have not sold or refinanced on the record since.</p>';
  if (!r.rows.length) { main.innerHTML = `${head}<div class="empty"><h3>The list is being built</h3><p class="muted">Reload this page in a few minutes.</p></div>`; return; }
  const yr = new URLSearchParams(location.search).get('years') || '', rows = r.rows.filter((x) => !yr || String(x.years) === yr);
  main.innerHTML = `${head}<nav class="tabs" aria-label="Loan age">${[['', 'All'], ['5', 'Five years'], ['7', 'Seven years'], ['10', 'Ten years']].map(([k, t]) => `<a href="/loans-due${k ? `?years=${k}` : ''}"${k === yr ? ' aria-current="page"' : ''}>${t}</a>`).join('')}</nav>
  <div class="scroll"><table class="list doclist"><thead><tr><th>Recorded</th><th>Property</th><th class="right">Loan</th><th>Lender</th><th>Borrower</th></tr></thead><tbody>${rows.map((x) => `<tr><td class="nowrap small">${day(`${x.recorded} 00:00:00`)}<div class="muted">${x.years} years</div></td><td>${x.bbl ? `<a href="/building/${esc(x.bbl)}">${esc(titleCase(x.address))}</a>` : esc(titleCase(x.address))}${x.lots > 1 ? ` and ${plural(x.lots - 1, 'more lot', 'more lots')}` : ''}<div class="muted small">${esc([x.type === 'property' ? '' : x.type, x.borough].filter(Boolean).join(', '))}</div></td><td class="right"><b>${short(x.amount)}</b></td><td>${x.lender ? coLink(x.lender.name, x.lender.slug) : ''}</td><td>${x.borrower ? coLink(x.borrower.name, x.borrower.slug) : ''}</td></tr>`).join('')}</tbody></table></div>`;
}
async function rankingsPage() {
  if (needLogin()) return;
  const r = await api('GET', '/api/nyc/rankings');
  if (r.building) { main.innerHTML = '<h1>Most active lenders, buyers and sellers</h1><div class="empty"><h3>The lists are being built</h3><p class="muted">The first build reads a year of recorded mortgages and deeds and takes a minute or two. Reload this page shortly.</p></div>'; return; }
  const tab = (id, title, rows, what) => `<h2 id="${id}">${title}</h2><div class="scroll"><table class="list"><thead><tr><th>#</th><th>Name on the record</th><th class="right">${what}</th><th class="right">Total recorded</th><th>Latest</th></tr></thead><tbody>${rows.map((x, i) => `<tr><td>${i + 1}</td><td>${coLink(x.name)}${x.through && x.through.length ? `<div class="muted small">through ${esc(x.through.join(', '))}</div>` : ''}</td><td class="right">${x.count}</td><td class="right">${money(x.volume)}</td><td class="nowrap small">${day(x.last + ' 00:00:00')}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Nothing recorded in this period.</td></tr>'}</tbody></table></div>`;
  main.innerHTML = `<p class="muted small"><a href="/data">Data</a> / Rankings</p><h1>Most active lenders, buyers and sellers</h1>
  <p class="muted">New York City, from the ${r.mtge_docs.toLocaleString('en-US')} most recent mortgages and ${r.deed_docs.toLocaleString('en-US')} most recent deeds of ${money(r.min)} or more recorded in the city register since ${day((r.mtge_from < r.deed_from ? r.mtge_from : r.deed_from) + ' 00:00:00')}. "Total recorded" is the sum of the document amounts each name appears on; a document with two names counts in full for both. Names are shown as recorded, so one firm can appear under several spellings or lending entities. Rebuilt daily; last built ${when(r.built_at.slice(0, 19).replace('T', ' '))}.</p>
  <p class="small"><a href="#rk-l">Lenders</a> <span class="muted">·</span> <a href="#rk-b">Buyers</a> <span class="muted">·</span> <a href="#rk-s">Sellers</a></p>
  ${tab('rk-l', 'Lenders', r.lenders, 'Mortgages')}${tab('rk-b', 'Buyers', r.buyers, 'Purchases')}${tab('rk-s', 'Sellers', r.sellers, 'Sales')}
  ${r.full ? '' : '<p class="note">The free plan shows the top 10 of each list. <a href="/pricing">Pro shows the top 50.</a></p>'}`;
}
async function airRights() {
  if (needLogin()) return;
  const p = new URLSearchParams(location.search), g = (k, d = '') => p.get(k) || d;
  const pro = S.me.plan === 'pro' || S.me.role === 'admin';
  if (!pro) { main.innerHTML = '<h1>Air rights screen</h1><p class="muted">New York City lots built below their permitted residential floor area, largest unused area first.</p><div class="empty"><h3>The air rights screen is part of Pro</h3><a class="btn" href="/pricing">See Pro</a></div>'; return; }
  const BORO = { MN: 'Manhattan', BX: 'Bronx', BK: 'Brooklyn', QN: 'Queens', SI: 'Staten Island' };
  main.innerHTML = `<h1>Air rights screen</h1><p class="muted">New York City lots built below their permitted residential floor area, largest unused area first. Estimates from the tax-lot file, not a zoning analysis.</p>
  <form id="ar" class="filters"><div><label for="ab">Borough</label><select id="ab" name="borough">${opts([['1', 'Manhattan'], ['2', 'Bronx'], ['3', 'Brooklyn'], ['4', 'Queens'], ['5', 'Staten Island']], g('borough'), 'All')}</select></div>
  <div><label for="au">Min unused SF</label><input id="au" name="min_unused" inputmode="numeric" value="${esc(g('min_unused', '10000'))}"></div><div><label for="al">Min lot SF</label><input id="al" name="min_lot" inputmode="numeric" value="${esc(g('min_lot', '2500'))}"></div><div><button class="btn" type="submit">Run screen</button></div></form><div id="arr"></div>`;
  $('#ar').addEventListener('submit', (e) => { e.preventDefault(); const o = formData(e.target); go('/air-rights?' + new URLSearchParams({ borough: o.borough, min_unused: String(o.min_unused).replace(/\D/g, ''), min_lot: String(o.min_lot).replace(/\D/g, ''), run: '1' })); });
  if (!g('run')) return;
  try {
    const { results } = await api('GET', '/api/nyc/air-rights?' + p);
    $('#arr').innerHTML = results.length ? `<div class="scroll"><table class="list"><thead><tr><th>Address</th><th>Owner of record</th><th>Zoning</th><th class="right">Lot SF</th><th class="right">Built ratio</th><th class="right">Permitted ratio</th><th class="right">Unused SF, estimate</th></tr></thead><tbody>${results.map((r) => `<tr data-href="/property/${esc(r.bbl)}"><td><a href="/property/${esc(r.bbl)}">${esc(r.address)}</a><div class="muted small">${esc(BORO[r.borough] || r.borough)}</div></td><td class="small">${esc(r.owner)}</td><td>${esc(r.zoning)}</td><td class="right">${(r.lotarea ?? 0).toLocaleString()}</td><td class="right">${r.builtfar ?? '—'}</td><td class="right">${r.residfar ?? '—'}</td><td class="right">${r.unused_sf.toLocaleString()}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty"><h3>No lots match</h3><p class="muted">Lower the minimum unused area or choose all boroughs.</p></div>';
  } catch (e) { $('#arr').innerHTML = `<div class="empty"><h3>${e.status === 402 ? 'The air rights screen is part of Pro' : 'The screen could not run'}</h3><p class="muted">${esc(e.message)}</p>${e.status === 402 ? '<a class="btn" href="/pricing">See Pro</a>' : ''}</div>`; }
}

// ------------------------------------------------------------ underwriting
function irr(flows) {
  const npv = (r) => flows.reduce((a, f, t) => a + f / (1 + r) ** t, 0);
  let lo = -0.95, hi = 5; if (npv(lo) * npv(hi) > 0) return null;
  for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (npv(lo) * npv(mid) <= 0) hi = mid; else lo = mid; }
  return (lo + hi) / 2;
}
function underwriteCalc(i) {
  const price = i.price, loan = price * i.ltv / 100, cost = price * (1 + i.closing / 100), equity = cost - loan, rm = i.rate / 100 / 12, N = i.amort * 12;
  const pmt = !loan ? 0 : (i.amort > 0 && rm > 0 ? loan * rm / (1 - (1 + rm) ** -N) : i.amort > 0 ? loan / N : loan * rm);
  const ds = pmt * 12, k = i.hold * 12;
  const balance = !loan ? 0 : (i.amort > 0 ? (rm > 0 ? loan * (1 + rm) ** k - pmt * (((1 + rm) ** k - 1) / rm) : loan - pmt * k) : loan);
  const years = []; for (let t = 1; t <= i.hold; t++) { const noi = i.noi * (1 + i.growth / 100) ** (t - 1); years.push({ t, noi, ds, cf: noi - ds }); }
  const exitNoi = i.noi * (1 + i.growth / 100) ** i.hold, salePrice = exitNoi / (i.exitcap / 100), saleNet = salePrice * (1 - i.selling / 100), proceeds = saleNet - Math.max(0, balance);
  const unlev = [-cost, ...years.map((y, x) => y.noi + (x === i.hold - 1 ? saleNet : 0))], lev = [-equity, ...years.map((y, x) => y.cf + (x === i.hold - 1 ? proceeds : 0))];
  return { loan, cost, equity, ds, balance: Math.max(0, balance), years, exitNoi, salePrice, saleNet, proceeds, cap: i.noi / price, dscr: ds ? i.noi / ds : null, coc: equity > 0 ? years[0].cf / equity : null,
    irrU: irr(unlev), irrL: equity > 0 ? irr(lev) : null, multiple: equity > 0 ? lev.slice(1).reduce((a, b) => a + b, 0) / equity : null };
}
async function underwrite() {
  const p = new URLSearchParams(location.search), dealId = p.get('deal'); let d = null;
  if (dealId) { try { d = (await api('GET', `/api/listings/${dealId}?quiet=1`)).listing; } catch { d = null; } }
  const def = { price: d?.price || 10000000, noi: d?.noi || 600000, growth: 3, hold: 5, exitcap: d?.cap_rate ? Math.round((d.cap_rate + 0.5) * 100) / 100 : 6.5, closing: 2, selling: 2, ltv: 60, rate: 6.5, amort: 30 };
  const F = [['price', 'Purchase price, $'], ['noi', 'Year 1 net operating income, $'], ['growth', 'Income growth a year, %'], ['hold', 'Years held'], ['exitcap', 'Cap rate at sale, %'], ['closing', 'Closing costs, % of price'], ['selling', 'Selling costs, % of sale price'], ['ltv', 'Loan to value, %'], ['rate', 'Interest rate, %'], ['amort', 'Amortization, years (0 for interest only)']];
  main.innerHTML = `<h1>Underwriting</h1><p class="muted">${d ? `Starting from <a href="/deals/${d.id}">${esc(d.title)}</a>. ` : ''}A quick return check from ten inputs. Change any figure and the results update.</p>
  <div class="deal"><form id="uw" class="form"><div class="grid">${F.map(([k, label]) => `<div><label for="u_${k}">${label}</label><input id="u_${k}" name="${k}" inputmode="decimal" value="${['price', 'noi'].includes(k) ? def[k].toLocaleString('en-US') : def[k]}"></div>`).join('')}</div></form>
  <aside class="side"><div id="uwr" aria-live="polite"></div></aside></div>
  <div id="uwy"></div>
  <fieldset><legend>How each figure is calculated</legend><dl class="kv">
    <dt>Going-in cap rate</dt><dd>Year 1 net operating income divided by purchase price.</dd>
    <dt>Loan</dt><dd>Purchase price times loan to value.</dd>
    <dt>Equity</dt><dd>Purchase price plus closing costs (purchase price times the closing cost percentage), less the loan.</dd>
    <dt>Annual debt service</dt><dd>Twelve monthly payments. The monthly payment is the level payment that repays the loan over the amortization period at the interest rate divided by twelve; with amortization of 0 it is interest only, the loan times the interest rate.</dd>
    <dt>Debt service coverage</dt><dd>Year 1 net operating income divided by annual debt service.</dd>
    <dt>Net operating income each year</dt><dd>Year 1 net operating income, increased by the income growth rate each year after the first.</dd>
    <dt>Cash flow after debt</dt><dd>That year's net operating income less annual debt service.</dd>
    <dt>Cash-on-cash return</dt><dd>Year 1 cash flow after debt divided by equity.</dd>
    <dt>Sale price</dt><dd>Net operating income for the year after the last year held, divided by the cap rate at sale.</dd>
    <dt>Net sale proceeds</dt><dd>Sale price less selling costs (sale price times the selling cost percentage), less the loan balance still owed after the years held.</dd>
    <dt>Unlevered return (IRR)</dt><dd>The annual rate that sets to zero the present value of: purchase price plus closing costs paid at the start, each year's net operating income, and the sale price less selling costs in the last year.</dd>
    <dt>Levered return (IRR)</dt><dd>The annual rate that sets to zero the present value of: equity paid at the start, each year's cash flow after debt, and net sale proceeds in the last year.</dd>
    <dt>Equity multiple</dt><dd>All cash flow after debt plus net sale proceeds, divided by equity.</dd></dl>
    <p class="hint">Before tax, capital expenditures, reserves and financing fees. A screening tool, not a full model.</p></fieldset>`;
  const pc = (x) => (x == null || !Number.isFinite(x) ? '—' : (x * 100).toFixed(1) + '%'), m0 = (x) => money(Math.round(x));
  const run = () => {
    const i = {}; for (const [k] of F) { const f = parseFigure($(`#u_${k}`).value); i[k] = f === null ? NaN : f; }
    i.hold = Math.round(i.hold);
    if (!(i.price > 0) || !(i.noi > 0) || !(i.hold >= 1 && i.hold <= 30) || !(i.exitcap > 0) || !(i.ltv >= 0 && i.ltv < 100) || !(i.rate >= 0) || !(i.amort >= 0) || !Object.values(i).every(Number.isFinite)) { $('#uwr').innerHTML = '<p class="note">Enter a purchase price, income, a hold of 1 to 30 years, a sale cap rate above zero and a loan to value below 100.</p>'; $('#uwy').innerHTML = ''; return; }
    const r = underwriteCalc(i);
    $('#uwr').innerHTML = `<dl class="kv figures"><dt>Levered return (IRR)</dt><dd><b>${pc(r.irrL)}</b></dd><dt>Equity multiple</dt><dd><b>${r.multiple == null ? '—' : r.multiple.toFixed(2) + 'x'}</b></dd><dt>Unlevered return (IRR)</dt><dd>${pc(r.irrU)}</dd><dt>Cash-on-cash, year 1</dt><dd>${pc(r.coc)}</dd><dt>Going-in cap rate</dt><dd>${pc(r.cap)}</dd><dt>Debt service coverage</dt><dd>${r.dscr == null ? '—' : r.dscr.toFixed(2) + 'x'}</dd><dt>Equity</dt><dd>${m0(r.equity)}</dd><dt>Loan</dt><dd>${m0(r.loan)}</dd><dt>Annual debt service</dt><dd>${m0(r.ds)}</dd><dt>Sale price</dt><dd>${m0(r.salePrice)}</dd><dt>Loan balance at sale</dt><dd>${m0(r.balance)}</dd><dt>Net sale proceeds</dt><dd>${m0(r.proceeds)}</dd></dl>${r.dscr != null && r.dscr < 1.2 ? '<p class="note small">Debt service coverage is below 1.20x, under what most lenders require.</p>' : ''}<p><button class="linkbtn" id="uwp">Print this page</button></p>`;
    $('#uwy').innerHTML = `<div class="scroll"><table class="list narrow"><thead><tr><th>Year</th><th class="right">Net operating income</th><th class="right">Debt service</th><th class="right">Cash flow after debt</th><th class="right">Return on equity</th></tr></thead><tbody>${r.years.map((y) => `<tr><td>${y.t}</td><td class="right">${m0(y.noi)}</td><td class="right">${m0(y.ds)}</td><td class="right">${m0(y.cf)}</td><td class="right">${pc(r.equity > 0 ? y.cf / r.equity : null)}</td></tr>`).join('')}</tbody></table></div>`;
    $('#uwp').onclick = () => window.print();
  };
  $('#uw').addEventListener('input', run); $('#uw').addEventListener('submit', (e) => e.preventDefault()); run();
}

// ------------------------------------------------------------ forum and news
const byline = (x) => `${esc(x.author)}${x.author_company ? `, ${esc(x.author_company)}` : ''}${x.author_role === 'admin' ? ' <span class="tag quiet">Staff</span>' : x.author_role === 'broker' ? ' <span class="tag quiet">Broker</span>' : ''}`;
async function forum() {
  const page = Number(new URLSearchParams(location.search).get('page')) || 1, d = await api('GET', `/api/forum?page=${page}`), pages = Math.max(1, Math.ceil(d.total / d.per));
  main.innerHTML = `<h1>Forum</h1><p class="muted">Questions and discussion among members. Do not post addresses or anything covered by a confidentiality agreement.</p>
  ${d.topics.length ? `<div class="scroll"><table class="list"><thead><tr><th>Topic</th><th class="right">Replies</th><th class="right">Last activity</th></tr></thead><tbody>${d.topics.map((t) => `<tr data-href="/forum/${t.id}"><td>${t.pinned ? '<span class="tag quiet">Pinned</span> ' : ''}<a href="/forum/${t.id}">${esc(t.title)}</a><div class="muted small">${byline(t)}</div></td><td class="right">${t.reply_count}</td><td class="right muted small">${when(t.last_at)}</td></tr>`).join('')}</tbody></table></div>
  <div class="pager"><span class="muted small">Page ${d.page} of ${pages}</span><span class="row">${d.page > 1 ? `<a class="btn ghost sm" href="/forum?page=${d.page - 1}">Previous</a>` : ''}${d.page < pages ? `<a class="btn ghost sm" href="/forum?page=${d.page + 1}">Next</a>` : ''}</span></div>` : '<div class="empty"><h3>No topics yet</h3><p class="muted">Start the first one.</p></div>'}
  ${S.me ? `<form id="tf" class="form"><fieldset><legend>Start a topic</legend><div class="stack"><div><label for="tt">Title</label><input id="tt" name="title" maxlength="140" required></div><div><label for="tb">Your post</label><textarea id="tb" name="body" required></textarea></div><p><button class="btn" type="submit">Post topic</button></p></div></fieldset></form>` : '<p><a class="btn" href="/login?next=/forum">Sign in to post</a></p>'}`;
  const tf = $('#tf'); if (tf) onSubmit(tf, async (o) => { const r = await api('POST', '/api/forum', o); go(`/forum/${r.id}`); });
}
async function forumTopic(id) {
  let t, posts;
  try { ({ topic: t, posts } = await api('GET', `/api/forum/${id}`)); }
  catch (e) { if (e.status !== 404) throw e; main.innerHTML = '<div class="empty"><h1>That topic is gone</h1><p class="muted">It may have been deleted.</p><a class="btn" href="/forum">Back to the forum</a></div>'; return; }
  main.innerHTML = `<p class="muted small"><a href="/forum">Forum</a></p><h1>${esc(t.title)}</h1>
  <div class="msg"><b>${byline(t)}</b><time>${when(t.created_at)}</time>${t.can_delete ? ` <button class="linkbtn small" id="deltopic">Delete topic</button>` : ''}${S.me?.role === 'admin' ? ` <button class="linkbtn small" id="pin">${t.pinned ? 'Unpin' : 'Pin'}</button>` : ''}<p>${esc(t.body)}</p></div>
  <fieldset><legend>${posts.length} ${posts.length === 1 ? 'reply' : 'replies'}</legend>${posts.map((p) => `<div class="msg"><b>${byline(p)}</b><time>${when(p.created_at)}</time>${p.can_delete ? ` <button class="linkbtn small" data-delpost="${p.id}">Delete</button>` : ''}<p>${esc(p.body)}</p></div>`).join('')}
  ${S.me ? `<form id="rf" class="form stack"><div><label for="rb">Reply</label><textarea id="rb" name="body" required></textarea></div><p><button class="btn" type="submit">Post reply</button></p></form>` : `<p><a class="btn" href="/login?next=/forum/${id}">Sign in to reply</a></p>`}</fieldset>`;
  const rf = $('#rf'); if (rf) onSubmit(rf, async (o) => { await api('POST', `/api/forum/${id}/posts`, o); render(); });
  const dt = $('#deltopic'); if (dt) dt.onclick = async () => { if (!confirm('Delete this topic and all its replies?')) return; await api('DELETE', `/api/forum/${id}`); go('/forum'); };
  const pin = $('#pin'); if (pin) pin.onclick = async () => { await api('POST', `/api/admin/forum/${id}/pin`, { pinned: !t.pinned }); render(); };
  $$('[data-delpost]').forEach((b) => { b.onclick = () => act(b, async () => { if (!confirm('Delete this reply?')) return; await api('DELETE', `/api/forum/posts/${b.dataset.delpost}`); toast('Reply deleted'); render(); }); });
}
const newsBody = (n) => String(n.body).split(/\n+/).map((p) => `<p>${esc(p)}</p>`).join('');
const newsFoot = (n) => `<p class="small">${n.bbl && ['sale', 'filing', 'loan'].includes(n.kind) ? `<a href="/building/${esc(n.bbl)}">The building's page</a>` : ''}${n.url ? `${n.bbl ? ' <span class="muted">|</span> ' : ''}<a href="${esc(n.url)}" target="_blank" rel="noopener nofollow">${n.kind === 'sale' ? 'The recorded deed' : n.kind === 'loan' ? 'The recorded mortgage' : n.kind === 'filing' ? 'Buildings Department filings' : ['payoff', 'assignment', 'condo', 'lease', 'airrights'].includes(n.kind) ? 'The recorded document' : 'Read the source'}</a>` : ''}</p>`;
// A headline with whoever acted set in green.
const actor = (t) => { const m = String(t).match(/^(.+?) (buys|sells|lends|files|leases) (.+)$/); return m ? `<span class="actor">${esc(m[1])}</span> ${esc(m[2])} ${esc(m[3])}` : esc(t); };
async function newsPage() {
  const kind = new URLSearchParams(location.search).get('kind') || '', { news, counts } = await api('GET', `/api/news${kind ? `?kind=${encodeURIComponent(kind)}` : ''}`), admin = S.me?.role === 'admin';
  const tabs = [['', 'All'], ['sales', 'Sales'], ['financing', 'Financing'], ['plans', 'Filed plans']], label = { sale: 'Sale', loan: 'Financing', filing: 'Filed plan', report: 'Report', lease: 'Ground lease', airrights: 'Air rights', payoff: 'Loan payoff', assignment: 'Loan transfer', condo: 'New condo' };
  main.innerHTML = `<h1>News</h1><p class="muted">Sales, financing and filed plans across New York City.</p>${newsLine('news')}
  <nav class="tabs" aria-label="News sections">${tabs.map(([k, t]) => `<a href="/news${k ? `?kind=${k}` : ''}"${k === kind ? ' aria-current="page"' : ''}>${t}</a>`).join('')}</nav>
  ${news.length ? `<div class="ledger">${news.map((n) => { const c = n.card || {}; return `<article><h2><a href="/news/${n.id}">${actor(n.title)}</a></h2><p class="muted small">${[`<time>${day(n.created_at)}</time>`, label[n.kind] || '', c.tag && c.tag !== 'Development' ? esc(c.tag) : '', esc(c.place || '')].filter(Boolean).join(' | ')}${admin ? ` <button class="linkbtn small" data-delnews="${n.id}">Delete</button>` : ''}</p></article>`; }).join('')}</div>` : '<div class="empty"><h3>Nothing here yet</h3><p class="muted">Sales, new loans and newly filed building plans appear here each day as the city records them.</p></div>'}
  ${admin ? '<p><button class="btn ghost sm" type="button" id="newsref">Fetch new recorded sales now</button> <button class="btn ghost sm" type="button" id="weeklynow">Weekly email</button> <a href="/admin">Review news leads</a></p>' : ''}
  ${S.me ? `<form id="nf" class="form"><fieldset><legend>Send us a lead</legend><p class="hint">Know about a sale, a financing or a building coming to market? Tell us. We read every lead and decide what to publish. Your name is not shown.</p><div class="stack"><div><label for="n1">Headline</label><input id="n1" name="title" required maxlength="160"></div><div><label for="n2">What happened</label><textarea id="n2" name="body" required></textarea></div><div><label for="n3">Link to a source, if there is one</label><input id="n3" name="url" placeholder="https://"></div><p><button class="btn" type="submit">Send lead</button></p></div></fieldset></form>` : '<p class="muted">Have a lead on a sale or a building coming to market? <a href="/login">Sign in</a> to send it to us.</p>'}`;
  const nf = $('#nf'); if (nf) onSubmit(nf, async (o) => { await api('POST', '/api/news/leads', o); toast('Lead sent. We will review it.'); render(); });
  const nr = $('#newsref'); if (nr) nr.onclick = () => act(nr, async () => { const r = await api('POST', '/api/admin/news/refresh'); toast(r.added ? `${plural(r.added, 'article', 'articles')} added` : 'No new sales to add'); render(); });
  const wk = $('#weeklynow'); if (wk) wk.onclick = () => act(wk, async () => {
    const i = await api('GET', '/api/admin/news/weekly');
    if (!i.preview) return toast('Nothing was published in the last 7 days, so there is no weekly email to send.', true);
    if (!i.readers) return toast(`${plural(i.asked, 'person has', 'people have')} asked for the weekly email and none has a confirmed address yet. It goes out by itself on Tuesdays.`);
    if (!confirm(`Send "${i.preview.subject}" to ${plural(i.readers, 'reader', 'readers')} now? It also goes out by itself on Tuesdays.${i.last ? ` Last sent ${i.last.sent_at.slice(0, 10)}.` : ''}`)) return;
    const r = await api('POST', '/api/admin/news/weekly'); toast(`Sent to ${plural(r.sent, 'reader', 'readers')}`);
  });
  $$('[data-delnews]').forEach((b) => { b.onclick = async () => { await api('DELETE', `/api/admin/news/${b.dataset.delnews}`); render(); }; });
}
async function newsItem(id) {
  let n; try { n = (await api('GET', `/api/news/${id}`)).item; } catch { main.innerHTML = '<div class="empty"><h1>Article not found</h1><p><a href="/news">All news</a></p></div>'; return; }
  document.title = `${n.title} | ${S.cfg.siteName}`; joinPrompt('newsViews', 3);
  const url = `${location.origin}/news/${n.id}`;
  main.innerHTML = `<p class="muted small"><a href="/news">News</a></p><article class="story"><h1>${esc(n.title)}</h1><p class="muted small">${day(n.created_at)}${['sale', 'report', 'filing', 'loan'].includes(n.kind) ? ` | ${esc(S.cfg.siteName)} Research` : ''}</p><div id="nxbox"></div><div id="nxphoto"></div>${String(n.body).split(/\n+/).map((p, i) => `<p>${esc(p)}</p>${i ? '' : '<div id="nxlead"></div>'}`).join('')}<div id="nx"></div>${newsFoot(n)}
  <p class="share small"><span class="muted">Share</span><a href="https://wa.me/?text=${encodeURIComponent(`${n.title} ${url}`)}" target="_blank" rel="noopener">WhatsApp</a><a href="mailto:?subject=${encodeURIComponent(n.title)}&body=${encodeURIComponent(url)}">Email</a><a href="https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(url)}" target="_blank" rel="noopener">LinkedIn</a><button type="button" class="linkbtn" id="copylink" data-url="${esc(url)}">Copy link</button></p></article>
  ${newsLine('article')}`;
  if (['sale', 'loan', 'filing'].includes(n.kind) && n.bbl) api('GET', `/api/news/${n.id}/extra`).then(({ extra: x }) => {
    if (!x || location.pathname !== `/news/${n.id}`) return;
    if (x.lat && x.lng && $('#nxphoto')) {
      // An aerial photo of the block, centred on the lot: about 150 metres across.
      const dx = 0.0009, dy = 0.00038, box = [x.lng - dx, x.lat - dy, x.lng + dx, x.lat + dy].map((v) => v.toFixed(6)).join(',');
      $('#nxphoto').innerHTML = `<figure class="aerial"><div><img src="https://orthos.its.ny.gov/arcgis/rest/services/wms/Latest/MapServer/export?bbox=${box}&bboxSR=4326&imageSR=3857&size=1200,570&format=jpg&f=image" alt="Aerial photo of the block; the marker is on the lot" width="1200" height="570"><span class="pin" aria-hidden="true"></span></div><figcaption class="muted small">Aerial photo: NYS ITS. <a href="https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${x.lat},${x.lng}" target="_blank" rel="noopener">Open street view</a></figcaption></figure>`;
      const im = $('#nxphoto img'); im.onerror = () => { $('#nxphoto').innerHTML = ''; };
    }
    const f = x.facts || {}, num = (v) => Number(v).toLocaleString('en-US');
    const st = x.site || {};
    const facts = [['Neighborhood', st.neighborhood || ''], ['Type', f.class && f.class !== 'property' ? f.class.charAt(0).toUpperCase() + f.class.slice(1) : ''], ['Built', f.built], ['Floors', f.floors], ['Units', f.units], ['Building area', f.sqft ? `${num(f.sqft)} SF` : ''], ['Lot area', f.lot_sqft ? `${num(f.lot_sqft)} SF` : ''], ['Lot dimensions', st.frontage && st.depth ? `${st.frontage} ft wide, ${st.depth} ft deep` : ''], ['Zoning', f.zoning], ['Floor area ratio', f.far_built ? `${f.far_built}${f.far_allowed ? ` of ${f.far_allowed}` : ''}` : ''], ['Assessed value', st.assessed ? short(st.assessed) : ''], [f.built >= 2012 ? 'First certificate of occupancy' : 'Certificate of occupancy issued', /^\d{4}/.test(st.first_co || '') ? new Date(`${st.first_co}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '']].filter(([, v]) => v);
    const d8 = (v) => (/^\d{4}-\d{2}-\d{2}/.test(v || '') ? new Date(`${v.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '');
    const dl = x.deal || {}, my = (v) => (/^\d{4}-\d{2}/.test(v || '') ? new Date(`${v.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : '');
    const rankOf = (sd) => { const r = (x.ranks || []).find((y) => y.side === sd && y.count >= 3); return r ? `${titleCase(r.name).replace(/\bLlc\b/g, 'LLC').replace(/\bLp\b/g, 'LP')} is #${r.rank} among the most active ${r.list} of the past 12 months (${r.count} ${r.count === 1 ? 'deal' : 'deals'}, ${short(r.volume)})` : ''; };
    const sale = n.kind === 'sale', numbers = [
      ['Closed', st.closed && st.recorded && st.closed !== st.recorded ? d8(st.closed) : ''],
      ['Seller paid', dl.prior_sale ? `${money(dl.prior_sale.price)} in ${my(dl.prior_sale.date)}` : ''], ['Held for', dl.prior_sale ? (dl.prior_sale.years < 1 ? 'Under a year' : plural(dl.prior_sale.years, 'year', 'years')) : ''],
      ['Recorded with a sale', dl.with_sale ? `${money(dl.with_sale.price)} purchase, ${my(dl.with_sale.date)}` : ''],
      ['Earlier mortgage', dl.prior_loan ? `${money(Math.round(dl.prior_loan.amount))}${dl.prior_loan.lenders.length ? ` from ${dl.prior_loan.lenders.map(titleCase).join(' and ')}` : ''}, ${my(dl.prior_loan.date)}` : ''],
      ['Unused floor area', dl.unused_sqft ? `${num(dl.unused_sqft)} SF` : '']].filter(([, v]) => v);
    const numbersHtml = numbers.length ? `<h2>${sale ? 'The sale' : n.kind === 'loan' ? 'The loan' : 'The site'} in numbers</h2><table class="list nxfacts"><tbody>${numbers.map(([k, v]) => `<tr><td class="muted">${k}</td><td>${esc(v)}</td></tr>`).join('')}</tbody></table>${dl.prior_loan && !dl.with_sale ? '' : ''}` : '';
    const otherHtml = x.other && x.other.length ? `<h2>Also by the same ${sale ? 'buyer' : 'borrower'}</h2><div class="scroll"><table class="list"><tbody>${x.other.map((r) => `<tr><td class="nowrap small">${d8(r.date)}</td><td>${r.what} ${r.bbl ? `<a href="/building/${esc(r.bbl)}">${esc(titleCase(r.address))}</a>` : esc(titleCase(r.address))}${r.more ? ` and ${plural(r.more, 'more lot', 'more lots')}` : ''}, ${esc(r.borough)}</td><td class="right"><b>${short(r.amount)}</b></td></tr>`).join('')}</tbody></table></div>` : '';
    // One card for each side of the deal: who it is, the firm behind it where a record says so, its address, the people tied to it, its rank.
    const sideOrder = sale ? ['Buyer', 'Seller'] : n.kind === 'loan' ? ['Borrower', 'Lender'] : [];
    const cardOf = (sd) => { const ps = x.parties.filter((p) => p.side === sd); if (!ps.length) return '';
      const y = ps[0], rk = (x.ranks || []).find((q2) => q2.side === sd && q2.count >= 3), ppl = x.people.filter((p) => p.side === sd && p.tie).slice(0, 3), via = y.known && y.known.firm ? y.known.firm : '';
      return `<div class="pcard"><div class="muted small">${sd}</div><div class="pc-name">${ps.slice(0, 2).map((p) => coLink(p.name)).join(' and ')}</div>${via ? `<div>${coLink(via)}</div>` : ''}${y.address ? `<div class="small muted">${esc(fixAddr2(y.address))}</div>` : ''}${ppl.length ? `<div class="small">${ppl.map((p) => esc(titleCase(p.name))).join(', ')}</div>` : ''}${rk ? `<div class="small">#${rk.rank} most active ${rk.list.slice(0, -1)}, ${plural(rk.count, 'deal', 'deals')}, ${short(rk.volume)}</div>` : ''}</div>`; };
    const fixAddr2 = (t) => titleCase(t).replace(/, ([A-Za-z]{2}), (\d{5})\d*/, (m, st2, z) => `, ${st2.toUpperCase()} ${z}`).replace(/\bC\/o:?/g, 'c/o');
    const partiesHtml = sideOrder.length && x.parties.length ? `<h2>The parties</h2><div class="pcards">${sideOrder.map(cardOf).join('')}</div>` : '';
    // Asking rents around the building, and for an apartment building what its units would gross at the area's median.
    const rt = x.rent, rentRows = rt && rt.rent.all ? [['Median asking rent', `$${num(Math.round(rt.rent.all.value))}${rt.rent.all.change != null ? `, ${pctChange(rt.rent.all.change)} in 12 months` : ''}`],
      ['By size', ['studio', 'one', 'two', 'three'].filter((k) => rt.rent[k]).map((k) => `${{ studio: 'Studio', one: '1 bed', two: '2 bed', three: '3+ bed' }[k]} $${num(Math.round(rt.rent[k].value))}`).join(', ')],
      ['Apartments listed', rt.inventory ? `${num(Math.round(rt.inventory.value))}${rt.inventory.change != null ? `, ${pctChange(rt.inventory.change)} in 12 months` : ''}` : '']].filter(([, v]) => v) : [];
    const rentHtml = rentRows.length ? `<h2>Rents in <a href="/rents/${esc(rt.slug)}">${esc(rt.name)}</a></h2><table class="list nxfacts"><tbody>${rentRows.map(([k, v]) => `<tr><td class="muted">${k}</td><td>${esc(v)}</td></tr>`).join('')}</tbody></table>` : '';
    const record = [['Housing violations, past 12 months', st.violations_1y != null ? (st.violations_1y ? num(st.violations_1y) : 'None') : ''],
      ['Buildings Department penalties, past 12 months', st.penalties_1y != null ? (st.penalty_count ? `${money(st.penalties_1y)} on ${plural(st.penalty_count, 'violation', 'violations')}` : 'None') : ''],
      ['New buildings or major alterations under way', st.big_jobs != null ? (st.big_jobs ? `${st.big_jobs} with a filed cost of $1M or more` : 'None') : '']].filter(([, v]) => v && v !== 'None');
    const recordHtml = record.some(([, v]) => v !== 'None') ? `<h2>Violations and construction</h2><table class="list nxfacts"><tbody>${record.map(([k, v]) => `<tr><td class="muted">${k}</td><td>${esc(String(v))}</td></tr>`).join('')}</tbody></table>` : '';
    const rg = x.registration, tc = (t) => titleCase(t).replace(/\bLlc\b/g, 'LLC').replace(/\bLp\b/g, 'LP'), regRows = rg ? [['Owner', tc(rg.owner)], ...rg.officers.map((o) => [o.role, titleCase(o.name)]), ['Managing agent', rg.agent && rg.agent.toUpperCase() !== String(rg.owner).toUpperCase() ? tc(rg.agent) : ''], ['Last filed', d8(rg.registered)]].filter(([, v]) => v) : [];
    const regHtml = regRows.length > 1 ? `<h2>Housing registration${sale && rg.registered && st.closed && rg.registered < st.closed ? ' before the sale' : ''}</h2><table class="list nxfacts"><tbody>${regRows.map(([k, v]) => `<tr><td class="muted">${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</tbody></table>` : '';
    const pl = (g) => (g === 'property' ? 'other properties' : g === 'house of worship' ? 'houses of worship' : /y$/.test(g) ? `${g.slice(0, -1)}ies` : `${g}s`);
    const bk = x.block, blockHtml = bk ? `<h2>The block</h2><p>${esc(`The block holds ${num(bk.lots)} buildings with ${num(bk.sqft)} square feet. ${bk.top.length ? `On the city's ownership roll the largest ${bk.top.length === 1 ? 'holder is' : 'holders are'} ${bk.top.map((o) => `${titleCase(o.owner).replace(/\bLlc\b/g, 'LLC').replace(/\bLp\b/g, 'LP')} (${num(o.sqft)} SF${o.lots > 1 ? `, ${o.lots} lots` : ''})`).join(', ')}. ` : ''}${bk.mix.length ? `${bk.mix[0].pct}% of the space is in ${pl(bk.mix[0].group)}${bk.mix[1] ? `, followed by ${pl(bk.mix[1].group)} at ${bk.mix[1].pct}%` : ''}.` : ''}`)}</p>` : '';
    // The names go into the story itself, right under the opening paragraph.
    const side = sale ? 'Buyer' : 'Borrower', who = x.parties.filter((p) => p.side === side), fixAddr = (t) => titleCase(t).replace(/, ([A-Za-z]{2}), (\d{5})\d*/, (m, st, z) => `, ${st.toUpperCase()} ${z}`).replace(/\bC\/o:?/g, 'c/o');
    // In the story text, a person is named only when the filing ties them to the buyer or borrower itself, or to the company it gave as its address. A filed plan names the people on that filing.
    // Under the opening paragraph: for each side of the deal, the address it gave and the people the records put beside it.
    const lead = [], co = (t) => titleCase(t).replace(/\bLlc\b/g, 'LLC').replace(/\bLp\b/g, 'LP'), sides = n.kind === 'filing' ? [''] : sale ? ['Buyer', 'Seller'] : ['Borrower', 'Lender'];
    // The firm and the company it acted through, said once and plainly.
    if (n.kind !== 'filing') { const via = (sd) => { const y = x.parties.find((p) => p.side === sd); return y && y.firm ? `${co(y.firm)} through the entity ${co(y.name)}` : ''; }, a1 = via(sale ? 'Buyer' : 'Borrower'), a2 = sale ? via('Seller') : '';
      if (a1 || a2) lead.push(sale ? `${a1 && a2 ? `${a1} bought from ${a2}` : a1 ? `${a1} was the buyer` : `${a2} was the seller`}.` : `${a1} was the borrower.`); }
    const say = (p) => p.tie === 'sister' ? `${titleCase(p.name)}, who signed building applications as owner for ${co(p.for)}${p.count > 2 ? ` and ${p.count - 2} more` : ''}, ${p.count > 1 ? 'companies' : 'a company'} that gave the same address on recorded documents` : `${titleCase(p.name)}${p.tie === 'address' ? `, head officer on ${p.count > 1 ? `${p.count} housing registrations` : 'a housing registration'} filed from that address`
      : p.for ? `, ${/^Signed/.test(p.role) ? 'who signed city filings as owner for' : `${p.role.toLowerCase()} of`} ${co(p.for)}` : `, ${p.role.toLowerCase()}`}${p.tie !== 'address' && my(p.date) ? ` (${my(p.date)})` : ''}`;
    for (const sd of sides) {
      const y = x.parties.find((p) => p.side === sd && !p.person), ppl = x.people.filter((p) => p.tie && (n.kind === 'filing' ? /^(Signed|Head officer|Officer)/.test(p.role) : p.side === sd)).slice(0, 2);
      if (y && y.address && (sd === 'Buyer' || sd === 'Borrower' || ppl.length)) lead.push(`${co(y.name)}, the ${sd.toLowerCase()}, gave its address as ${fixAddr(y.address)}.`);
      if (y && y.known && y.known.firm && !/C\/O/i.test(`${y.address} ${y.also_address || ''}`)) lead.push(`An earlier record ties ${co(y.name)} to ${co(y.known.firm)}.`);
      if (y && y.also_address) lead.push(`On its ${y.also_on || 'mortgage'} for the same lot, ${co(y.name)} gave its address as ${fixAddr(y.also_address)}.`);
      if (y && y.state && (y.state.process_name || y.state.formed)) lead.push(`State records show ${co(y.name)} was ${y.state.formed ? `formed ${my(y.state.formed) || y.state.formed}` : 'registered'}${y.state.process_name ? `, with legal papers going to ${co(y.state.process_name)}${y.state.process_address ? ` at ${fixAddr(y.state.process_address)}` : ''}` : ''}.`);
      if (ppl.length) lead.push(`${n.kind === 'filing' ? 'The filing names' : `On the ${sd.toLowerCase()}'s side, city records name`} ${ppl.map(say).join('; ')}.`);
    }
    const cells = [[sale ? 'Price' : 'Amount', (n.card && n.card.amount) || (dl.amount ? short(dl.amount) : '')], ['Per SF', dl.per_sf ? `$${num(dl.per_sf)}` : ''], ['Per unit', dl.per_unit && f.units >= 4 ? `$${num(dl.per_unit)}` : ''], ['Recorded', d8(st.recorded)]].filter(([, v]) => v);
    if (n.kind !== 'filing' && cells.length > 1 && $('#nxbox')) $('#nxbox').innerHTML = `<dl class="factbox">${cells.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`;
    if (lead.length && $('#nxlead')) $('#nxlead').innerHTML = `<p>${esc(lead.join(' '))}</p>`;
    $('#nx').innerHTML = `${numbersHtml}${facts.length ? `<h2>${x.multi ? 'The first lot' : 'The building'}</h2><table class="list nxfacts"><tbody>${facts.map(([k, v]) => `<tr><td class="muted">${k}</td><td>${esc(String(v))}</td></tr>`).join('')}</tbody></table>` : ''}
      ${partiesHtml}
      ${x.people.length ? `<h2>People on the city's filings</h2><div class="scroll"><table class="list"><thead><tr><th>Name</th><th>Role</th><th>For</th><th>Filed with</th></tr></thead><tbody>${x.people.map((p) => `<tr><td><b>${esc(titleCase(p.name))}</b></td><td>${esc(p.role)}</td><td class="small">${esc(titleCase(p.for).replace(/\bLlc\b/g, 'LLC').replace(/\bLp\b/g, 'LP')) || '—'}</td><td class="small nowrap">${esc(p.source)}${d8(p.date) ? `<div class="muted">${d8(p.date)}</div>` : ''}</td></tr>`).join('')}</tbody></table></div>` : ''}${rentHtml}${otherHtml}${recordHtml}${regHtml}${blockHtml}${bk && S.me ? '<p><button class="btn ghost sm" type="button" id="blkfollow">Follow this block</button> <span class="muted small">Email me when a deed or mortgage of $2 million or more is recorded on it.</span></p>' : ''}`;
    const bf = $('#blkfollow'); if (bf) { const set = (on) => { bf.textContent = on ? 'Following this block' : 'Follow this block'; };
      api('GET', `/api/block/${n.bbl}/follow`).then((r) => set(r.following)).catch(() => {});
      bf.addEventListener('click', async () => { const r = await api('POST', `/api/block/${n.bbl}/follow`, { on: bf.textContent !== 'Following this block' }); set(r.following); toast(r.following ? 'You will get an email when a new record lands on this block.' : 'Stopped following this block.'); }); }
  }).catch(() => {});
  const cp = $('#copylink'); if (cp) cp.onclick = async () => { try { await navigator.clipboard.writeText(cp.dataset.url); toast('Link copied'); } catch { toast(cp.dataset.url); } };
}
// Suggestions under an address box: appear as the person types, arrow keys move, Enter or a click opens the building.
function suggestBox(input, onPick) {
  if (!input || input.dataset.sg) return; input.dataset.sg = '1'; input.setAttribute('autocomplete', 'off'); input.setAttribute('role', 'combobox'); input.setAttribute('aria-autocomplete', 'list');
  const box = document.createElement('ul'); box.className = 'suggest'; box.setAttribute('role', 'listbox'); box.hidden = true; input.parentNode.classList.add('sgwrap'); input.after(box);
  let timer = null, rows = [], at = -1, seq = 0;
  const close = () => { box.hidden = true; at = -1; input.setAttribute('aria-expanded', 'false'); };
  const open = onPick || ((r) => go(`/property/${r.bbl}${r.bin ? `?bin=${r.bin}` : ''}`));
  const paint = () => { box.innerHTML = rows.map((r, i) => `<li role="option" data-i="${i}"${i === at ? ' aria-selected="true"' : ''}><b>${esc(titleCase(r.label))}</b> <span class="muted">${esc(r.borough)}</span></li>`).join(''); box.hidden = !rows.length; input.setAttribute('aria-expanded', String(!!rows.length)); };
  input.addEventListener('input', () => { clearTimeout(timer); const v = input.value.trim(); if (v.length < 3) { rows = []; return close(); }
    timer = setTimeout(async () => { const mine = ++seq; try { const { results } = await api('GET', `/api/nyc/suggest?q=${encodeURIComponent(v)}`); if (mine !== seq) return; rows = results || []; at = -1; paint(); } catch { /* typing carries on without suggestions */ } }, 180); });
  input.addEventListener('keydown', (e) => { if (box.hidden) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); at = (at + (e.key === 'ArrowDown' ? 1 : -1) + rows.length + (at < 0 && e.key === 'ArrowUp' ? 1 : 0)) % rows.length; paint(); }
    else if (e.key === 'Enter' && at >= 0) { e.preventDefault(); const r = rows[at]; close(); open(r); }
    else if (e.key === 'Escape') close(); });
  box.addEventListener('mousedown', (e) => { const li = e.target.closest('li'); if (!li) return; e.preventDefault(); const r = rows[Number(li.dataset.i)]; close(); open(r); });
  input.addEventListener('blur', () => setTimeout(close, 120));
}
async function dataPage() {
  const d = await api('GET', '/api/nyc/overview').catch(() => null), ppsf = (v) => (v ? `$${Number(v).toLocaleString('en-US')}` : '—');
  const tot = d && d.boroughs.length ? d.boroughs.filter((x) => x.month === d.month) : [];
  const names = (title, rows, what) => (rows.length ? `<div><h3>${title}</h3><table class="list ranked"><tbody>${rows.map((x, i) => `<tr><td class="muted">${i + 1}</td><td>${esc(titleCase(x.name))}<div class="muted small">${plural(x.count, what, `${what}s`)}${x.through && x.through.length ? `, through ${esc(x.through.map((t) => titleCase(t).replace(/\bLlc\b/g, 'LLC')).join(', '))}` : ''}</div></td><td class="right"><b>${short(x.volume)}</b></td></tr>`).join('')}</tbody></table></div>` : '');
  const heads = (title, rows) => (rows.length ? `<div><h3>${title}</h3><table class="list"><tbody>${rows.map((x) => `<tr><td><a href="/news/${x.id}">${esc(x.title)}</a></td><td class="right muted small nowrap">${day(x.created_at)}</td></tr>`).join('')}</tbody></table></div>` : '');
  main.innerHTML = `<h1>Data</h1><p class="lede">What is selling, who is buying and lending, and what is being built in New York City, read from city and state records.</p>
  <nav class="tabs" aria-label="Data sections"><a href="/data" aria-current="page">Overview</a>${[['/transactions', 'Transactions'], ['/loans', 'Loans'], ['/rankings', 'Most active'], ['/loans-due', 'Loans due'], ['/rents', 'Rents'], ['/lender-match', 'Find a lender'], ['/distressed', 'Distressed'], ['/air-rights', 'Air rights'], ['/map', 'Map']].map(([h, t]) => `<a href="${h}">${t}</a>`).join('')}</nav>
  <form id="dq" class="lookup" role="search"><label for="dqa">Look up any New York City building</label><div><input id="dqa" name="q" placeholder="Address" autocomplete="off" required><button class="btn" type="submit">Look up</button></div><p class="hint">Ownership, every deed and mortgage, violations, permits, liens, nearby sales and unused floor area.</p></form>
  ${d && d.register_through ? `<p class="muted small">City register published through ${new Date(`${d.register_through}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}.</p>` : ''}
  ${d ? `<h2>Latest transactions</h2>${d.deeds.length ? `${docTable(d.deeds, false)}<p class="small"><a href="/transactions"><b>See every transaction</b></a> <span class="muted">search by buyer, seller, borough and price</span></p>` : '<p class="muted">The list is being rebuilt from the city register. Reload in a minute or two.</p>'}
  <h2>Latest loans</h2>${d.loans.length ? `${docTable(d.loans, true)}<p class="small"><a href="/loans"><b>See every loan</b></a> <span class="muted">search by lender, borrower, borough and amount</span></p>` : '<p class="muted">The list is being rebuilt from the city register. Reload in a minute or two.</p>'}
  ${d.lenders.length || d.buyers.length ? `<h2>Most active${d.ranked_from ? ` since ${day(`${d.ranked_from} 00:00:00`)}` : ''}</h2><div class="cols">${names('Lenders', d.lenders, 'mortgage')}${names('Buyers', d.buyers, 'purchase')}</div><p class="small"><a href="/rankings">The full lists of lenders, buyers and sellers</a> <span class="muted">companies only, from recorded deeds and mortgages${d.ranked_min ? ` of ${short(d.ranked_min)} or more` : ''}</span></p>` : ''}
  ${d.boroughs.length ? `<h2>Building sales by borough, ${ym(d.month)}</h2>
  <div class="scroll"><table class="list"><thead><tr><th>Borough</th><th class="right">Sales</th><th class="right">Total volume</th><th class="right">Median price</th><th class="right">Median per sq ft</th></tr></thead><tbody>
  ${d.boroughs.map((x) => `<tr data-href="/nyc/${x.slug}"><td><a href="/nyc/${x.slug}">${esc(x.name)}</a>${x.month !== d.month ? ` <span class="muted small">${ym(x.month)}</span>` : ''}</td><td class="right">${x.sales.toLocaleString('en-US')}</td><td class="right">${short(x.volume)}</td><td class="right">${short(x.median_price)}</td><td class="right">${ppsf(x.median_ppsf)}</td></tr>`).join('')}
  ${tot.length > 1 ? `<tr class="total"><td><b>New York City</b></td><td class="right"><b>${tot.reduce((t, x) => t + x.sales, 0).toLocaleString('en-US')}</b></td><td class="right"><b>${short(tot.reduce((t, x) => t + x.volume, 0))}</b></td><td></td><td></td></tr>` : ''}</tbody></table></div>
  
  ${d.top_sales.length ? `<h2>Largest sales, ${ym(d.month)}</h2><div class="scroll"><table class="list"><thead><tr><th>Address</th><th>Borough</th><th>Kind</th><th>Date</th><th class="right">Price</th></tr></thead><tbody>${d.top_sales.map((x) => `<tr><td>${S.me ? lotLink({ ...x, address: titleCase(x.address) }) : esc(titleCase(x.address))}<div class="muted small">${esc(titleCase(x.neighborhood))}</div></td><td>${esc(x.borough)}</td><td>${esc(x.type)}</td><td class="nowrap">${esc(x.date)}</td><td class="right"><b>${money(x.price)}</b></td></tr>`).join('')}</tbody></table></div>` : ''}` : ''}
  ${d.sales_news.length || d.filings.length ? `<h2>Latest news</h2><div class="cols">${heads('Sales', d.sales_news)}${heads('Filed plans', d.filings)}</div><p class="small"><a href="/news">All news</a></p>` : ''}
  ` : '<p class="muted">The figures are not available right now. Try again shortly.</p>'}
  `;
  suggestBox($('#dqa'));
  $('#dq').addEventListener('submit', (e) => { e.preventDefault(); const v = $('#dqa').value.trim(); if (v) go(`/property?q=${encodeURIComponent(v)}`); });
}
// Transactions and loans: the latest deeds and mortgages recorded against whole buildings.
const partyText = (p, none) => { const out = p.names.map((x) => esc(titleCase(x))); if (p.people) out.push(p.names.length ? `and ${plural(p.people, 'individual', 'individuals')}` : none); return out.join(', ') || none; };
const docRow = (x, loan) => `<tr><td class="nowrap small" data-label="Recorded">${day(`${x.recorded} 00:00:00`)}</td><td>${S.me && x.bbl ? lotLink({ bbl: x.bbl, address: titleCase(x.address) }) : esc(titleCase(x.address))}${x.lots > 1 ? ` <span class="muted small">and ${x.lots - 1} more ${x.lots === 2 ? 'lot' : 'lots'}</span>` : ''}<div class="muted small">${esc(x.borough)}${x.type && x.type !== 'property' ? ` | ${esc(x.type)}` : ''}${x.units ? ` | ${x.units} units` : ''}${x.sqft ? ` | ${Number(x.sqft).toLocaleString('en-US')} SF` : ''}</div></td><td data-label="${loan ? 'Borrower' : 'Seller'}">${partyText(x.from, loan ? 'Individual borrower' : 'Private seller')}</td><td data-label="${loan ? 'Lender' : 'Buyer'}">${partyText(x.to, loan ? 'Private lender' : 'Private buyer')}</td><td class="right amt"><b>${short(x.amount)}</b>${!loan && x.lots === 1 && (x.sqft || x.units) ? `<div class="muted small nowrap">${x.sqft ? `$${Math.round(x.amount / x.sqft).toLocaleString('en-US')}/SF` : ''}${x.sqft && x.units ? ' · ' : ''}${x.units ? `${short(Math.round(x.amount / x.units))}/unit` : ''}</div>` : ''}<div class="small"><a href="https://a836-acris.nyc.gov/DS/DocumentSearch/DocumentDetail?doc_id=${encodeURIComponent(x.doc_id)}" target="_blank" rel="noopener nofollow">${loan ? 'Mortgage' : 'Deed'}</a></div></td></tr>`;
const docTable = (rows, loan) => `<div class="scroll"><table class="list doclist"><thead><tr><th>Recorded</th><th>Property</th><th>${loan ? 'Borrower' : 'Seller'}</th><th>${loan ? 'Lender' : 'Buyer'}</th><th class="right">${loan ? 'Loan amount' : 'Price'}</th></tr></thead><tbody>${rows.map((x) => docRow(x, loan)).join('') || '<tr><td colspan="5" class="muted">Nothing matches. Widen the filters.</td></tr>'}</tbody></table></div>`;
async function tapePage(which) {
  if (needLogin()) return;
  const loan = which === 'loans', title = loan ? 'Loans' : 'Transactions', r = await api('GET', `/api/nyc/tape/${loan ? 'loans' : 'deeds'}`);
  const other = `<a href="${loan ? '/transactions' : '/loans'}">${loan ? 'Transactions' : 'Loans'}</a>`;
  if (r.building) { main.innerHTML = `<p class="muted small"><a href="/data">Data</a> / ${title}</p><h1>${title}</h1><div class="empty"><h3>The list is being built</h3><p class="muted">The first build reads the latest recorded ${loan ? 'mortgages' : 'deeds'} from the city register and takes a minute or two. Reload this page shortly.</p></div>`; return; }
  const p = new URLSearchParams(location.search), g = (k) => p.get(k) || '';
  const want = (x) => (!g('borough') || x.borough === g('borough')) && (!g('min') || x.amount >= Number(g('min'))) && (!g('q') || `${x.address} ${x.from.names.join(' ')} ${x.to.names.join(' ')} ${x.type}`.toLowerCase().includes(g('q').toLowerCase()));
  const rows = r.rows.filter(want);
  main.innerHTML = `<p class="muted small"><a href="/data">Data</a> / ${title}</p><h1>${title}</h1>
  <p class="muted">${loan ? 'Mortgages' : 'Building sales'} of ${money(r.min)} or more recorded in the New York City register since ${day(`${r.from} 00:00:00`)}, newest first. Whole buildings and sites only: condo and co-op units and one- and two-family houses are left out. Rebuilt daily. See also ${other}.</p>
  <form class="filters" id="tf"><div class="wide"><label for="tq">Search</label><input id="tq" name="q" value="${esc(g('q'))}" placeholder="Street, ${loan ? 'lender or borrower' : 'buyer or seller'}"></div>
    <div><label for="tb">Borough</label><select id="tb" name="borough">${opts(['Manhattan', 'Brooklyn', 'Queens', 'Bronx', 'Staten Island'], g('borough'), 'All')}</select></div>
    <div><label for="tm">${loan ? 'Loan' : 'Price'} of at least</label><select id="tm" name="min">${opts([['3000000', '$3M'], ['5000000', '$5M'], ['10000000', '$10M'], ['25000000', '$25M'], ['50000000', '$50M'], ['100000000', '$100M']], g('min'), 'Any')}</select></div>
    <div class="row"><button class="btn" type="submit">Apply</button><a href="/${which}">Clear</a></div></form>
  <div class="pager"><span class="muted small">${plural(rows.length, loan ? 'loan' : 'sale', loan ? 'loans' : 'sales')}, ${short(rows.reduce((t, x) => t + (x.amount || 0), 0))} in total</span></div>
  ${docTable(rows, loan)}
  ${r.full || r.total <= 25 ? '' : `<p class="note info">You are seeing and searching the newest 25 of ${r.total}. <a href="/pricing">Pro opens the whole list.</a></p>`}`;
  $('#tf').addEventListener('submit', (e) => { e.preventDefault(); const n = new URLSearchParams(); for (const [k, v] of Object.entries(formData(e.target))) if (v) n.set(k, v); go(`/${which}${n.toString() ? `?${n}` : ''}`); });
}
async function buildingPage(bbl) {
  let b; try { b = (await api('GET', `/api/buildings/${bbl}`)).building; } catch { main.innerHTML = '<div class="empty"><h1>Building page not found</h1><p class="muted">We publish a page for a building once a recorded sale or a filed plan has been written up.</p><a class="btn" href="/news">See the news</a></div>'; return; }
  main.innerHTML = `<p class="muted small"><a href="/data">Data</a> / <a href="/news">News</a></p><h1>${esc(b.address)}</h1><p class="muted">${esc(b.borough === 'the Bronx' ? 'The Bronx' : b.borough)}, New York City</p>
  <h2>On the record</h2>${b.articles.map((x) => `<article class="msg"><h2><a href="/news/${x.id}">${esc(x.title)}</a></h2><time>${day(x.created_at)}</time> <span class="muted small">${x.kind === 'sale' ? 'Recorded sale' : x.kind === 'loan' ? 'Financing' : 'Filed plan'}</span><p>${esc(x.lead)}</p></article>`).join('')}
  
  <h2>The full record</h2><p>Ownership, every deed and mortgage, violations, permits, liens and unused floor area for this lot.</p>
  <p>${S.me ? `<a class="btn" href="/property/${esc(b.bbl)}">Open the property record</a>` : `<a class="btn" href="/signup?next=${encodeURIComponent(`/property/${b.bbl}`)}">Create a free account to open it</a> <a href="/login?next=${encodeURIComponent(`/property/${b.bbl}`)}">Sign in</a>`}</p>
  ${S.me ? '' : alertsBand('building', true)}`;
}

// ------------------------------------------------------------ data pages: boroughs, distressed list, lender match, map
const BOROS = [['3', 'Brooklyn', 'brooklyn', 40.65, -73.95, 12], ['4', 'Queens', 'queens', 40.728, -73.795, 11], ['1', 'Manhattan', 'manhattan', 40.776, -73.971, 12], ['2', 'The Bronx', 'bronx', 40.845, -73.865, 12], ['5', 'Staten Island', 'staten-island', 40.58, -74.15, 11]];
const GROUP_NAMES = { multifamily: 'Apartment buildings', 'mixed-use': 'Mixed-use buildings', retail: 'Retail', office: 'Office', industrial: 'Industrial and warehouse', hotel: 'Hotels', land: 'Development sites', other: 'Other' };
const boroOpts = (sel) => BOROS.map(([c, nm]) => `<option value="${c}"${String(sel) === c ? ' selected' : ''}>${nm}</option>`).join('');
const ym = (m) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const proNote = (shown, total, what) => `<p class="note info">Showing ${shown} of ${Number(total).toLocaleString('en-US')} ${what}. <a href="/pricing">Pro</a> shows all of them.</p>`;
const lotLink = (x) => (x.bbl ? `<a href="/property/${esc(x.bbl)}">${esc(x.address || x.bbl)}</a>` : esc(x.address || ''));

async function boroughPage(slug) {
  let d; try { d = await api('GET', `/api/nyc/borough/${slug}`); } catch (e) { main.innerHTML = `<div class="empty"><h1>Borough not found</h1><p class="muted">${esc(e.message)}</p></div>`; return; }
  const s = d.sales, r = s && s.report; document.title = `${d.borough} off-market deals, sales and prices | ${S.cfg.siteName}`;
  main.innerHTML = `<p class="muted small"><a href="/data">Data</a> / New York City</p><h1>${esc(d.borough)}</h1>
  <p class="share small">${d.boroughs.map((b) => (b.slug === d.slug ? `<b>${esc(b.name)}</b>` : `<a href="/nyc/${b.slug}">${esc(b.name)}</a>`)).join('')}</p>
  <h2>Off-market deals</h2>${d.deals.length ? tape(d.deals) : `<div class="empty"><h3>No ${esc(d.borough)} deals are listed yet</h3><p class="muted">Save a buy box and you hear first when one is.</p><div class="row"><a class="btn" href="/dashboard?tab=boxes">Set up a buy box</a><a class="btn ghost" href="/list">List a deal</a></div></div>`}
  ${r ? `<h2>Monthly report: ${ym(r.month)}</h2>
  <div class="stats"><div><b>${r.sales.toLocaleString('en-US')}</b>Building sales</div><div><b>${short(r.volume)}</b>Total volume</div><div><b>${short(r.median_price)}</b>Median price</div><div><b>${r.median_ppsf ? `$${r.median_ppsf.toLocaleString('en-US')}` : '—'}</b>Median price per sq ft</div></div>
  ${r.previous ? `<p class="muted small">The month before: ${plural(r.previous.sales, 'sale', 'sales')}, ${short(r.previous.volume)}, median ${short(r.previous.median_price)}.</p>` : ''}
  <div class="cols"><div><h3>By kind of building</h3><table class="list narrow"><tbody>${r.by_type.map((t) => `<tr><td>${esc(GROUP_NAMES[t.group] || t.group)}</td><td class="right">${t.sales}</td></tr>`).join('')}</tbody></table></div>
  <div><h3>Most active neighborhoods</h3><table class="list narrow"><tbody>${r.neighborhoods.map((t) => `<tr><td>${esc(titleCase(t.name))}</td><td class="right">${t.sales}</td></tr>`).join('')}</tbody></table></div></div>
  <h3>Largest sales of the month</h3><div class="scroll"><table class="list"><thead><tr><th>Address</th><th>Neighborhood</th><th>Kind</th><th>Date</th><th class="right">Price</th></tr></thead><tbody>${r.top.map((x) => `<tr><td>${S.me ? lotLink({ ...x, address: titleCase(x.address) }) : esc(titleCase(x.address))}</td><td>${esc(titleCase(x.neighborhood))}</td><td>${esc(x.type)}</td><td class="nowrap">${esc(x.date)}</td><td class="right">${money(x.price)}</td></tr>`).join('')}</tbody></table></div>` : ''}
  ${s ? `<h2>Sales and prices, past year</h2><div class="scroll"><table class="list"><thead><tr><th>Month</th><th class="right">Sales</th><th class="right">Volume</th><th class="right">Median price</th><th class="right">Median per sq ft</th></tr></thead><tbody>${s.months.map((m) => `<tr><td>${ym(m.month)}${r && m.month > r.month ? ' <span class="muted small">(still being recorded)</span>' : ''}</td><td class="right">${m.sales.toLocaleString('en-US')}</td><td class="right">${short(m.volume)}</td><td class="right">${short(m.median_price)}</td><td class="right">${m.median_ppsf ? `$${m.median_ppsf.toLocaleString('en-US')}` : '—'}</td></tr>`).join('')}</tbody></table></div>
  ` : '<p class="muted">Sales figures are not available right now. Try again shortly.</p>'}
  ${d.news.length ? `<h2>Recorded sales</h2>${d.news.map((n) => `<article class="msg"><h2><a href="/news/${n.id}">${esc(n.title)}</a></h2><time>${day(n.created_at)}</time></article>`).join('')}` : ''}
`;
}
const titleCase = (t) => String(t || '').toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());

async function distressedPage() {
  if (needLogin()) return;
  const b = new URLSearchParams(location.search).get('borough') || '3';
  main.innerHTML = `<p class="muted small"><a href="/data">Data</a> / Distressed</p><h1>Buildings on the tax lien sale list</h1><p class="muted">Lots on the most recent lien sale list the city has published, largest buildings first. A lot on a notice list had unpaid property tax or water charges at that date, and many owners pay before the sale. A lot on a final sale list had its lien sold. Check the list's date: the city holds lien sales irregularly. One- and two-family houses and condo units are left out.</p>
  <form id="df" class="filters"><div><label for="db">Borough</label><select id="db" name="borough">${boroOpts(b)}</select></div><div><button class="btn" type="submit">Show</button></div></form><div id="dr"><p class="muted">Loading.</p></div>`;
  $('#df').onsubmit = (e) => { e.preventDefault(); go(`/distressed?borough=${$('#db').value}`); };
  try {
    const d = await api('GET', `/api/nyc/distressed?borough=${encodeURIComponent(b)}`);
    $('#dr').innerHTML = d.lots.length ? `${d.full ? '' : proNote(d.lots.length, d.total, 'buildings')}<p class="muted small">${esc(d.borough)}, ${esc((d.cycle || 'list').toLowerCase())} list dated ${esc(d.month)}. ${plural(d.total, 'building', 'buildings')}. <a href="/map?borough=${esc(b)}&layer=liens">See them on the map</a></p>
    <div class="scroll"><table class="list"><thead><tr><th>Address</th><th>Kind</th><th class="right">Units</th><th class="right">Sq ft</th><th>Owner of record</th><th>Debt</th></tr></thead><tbody>${d.lots.map((x) => `<tr><td>${lotLink({ ...x, address: titleCase(x.address) })}</td><td>${esc(x.type)}</td><td class="right">${x.units ?? '—'}</td><td class="right">${x.sqft ? x.sqft.toLocaleString('en-US') : '—'}</td><td class="small">${esc(titleCase(x.owner)) || '—'}</td><td class="small">${x.water_only ? 'Water and sewer only' : 'Property tax or other'}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty"><h3>No buildings on the current list</h3><p class="muted">The city publishes lien sale lists a few times a year.</p></div>';
  } catch (e) { $('#dr').innerHTML = `<p class="note">${esc(e.message)}</p>`; }
}

async function lenderMatchPage() {
  if (needLogin()) return;
  const p = new URLSearchParams(location.search), g = (k) => p.get(k) || '';
  const bands = [['a', 'Under $2M'], ['b', '$2M to $5M'], ['c', '$5M to $15M'], ['d', '$15M to $50M'], ['e', '$50M and up']], groups = Object.entries(GROUP_NAMES).filter(([k]) => k !== 'other');
  main.innerHTML = `<p class="muted small"><a href="/data">Data</a> / Find a lender</p><h1>Who lends on deals like yours</h1><p class="muted">Lenders ranked by the mortgages they have recorded in the past two years on comparable property: the same borough, the same kind of building and the same size of loan. Each comes with the loans that prove it.</p>
  <form id="lm" class="filters"><div><label for="l1">Borough</label><select id="l1" name="borough">${boroOpts(g('borough') || '3')}</select></div>
  <div><label for="l2">Kind of property</label><select id="l2" name="group">${groups.map(([k, t]) => `<option value="${k}"${g('group') === k ? ' selected' : ''}>${t}</option>`).join('')}</select></div>
  <div><label for="l3">Loan size</label><select id="l3" name="band">${bands.map(([k, t]) => `<option value="${k}"${(g('band') || 'b') === k ? ' selected' : ''}>${t}</option>`).join('')}</select></div><div><button class="btn" type="submit">Find lenders</button></div></form><div id="lr"></div>`;
  $('#lm').onsubmit = (e) => { e.preventDefault(); go(`/lender-match?${new URLSearchParams(new FormData(e.target))}`); };
  if (!g('group')) return;
  $('#lr').innerHTML = '<p class="muted">Reading recorded mortgages. The first search for a combination takes up to a minute.</p>';
  try {
    const d = await api('GET', `/api/nyc/lender-match?${p}`);
    $('#lr').innerHTML = d.lenders.length ? `${d.full ? '' : proNote(d.lenders.length, d.total_lenders, 'lenders')}<p class="muted small">${plural(d.matched, 'matching mortgage', 'matching mortgages')} recorded since ${esc(d.since)} in ${esc(d.borough)}, ${esc(d.band.toLowerCase())}.</p>
    <div class="scroll"><table class="list"><thead><tr><th>Lender</th><th class="right">Loans</th><th class="right">Total lent</th><th>Latest</th><th>Recent loans</th></tr></thead><tbody>${d.lenders.map((l) => `<tr><td>${esc(titleCase(l.name))}</td><td class="right">${l.loans}</td><td class="right">${short(l.volume)}</td><td class="nowrap">${esc(l.last)}</td><td class="small">${l.examples.map((x) => `${lotLink({ ...x, address: titleCase(x.address) })}, ${short(x.amount)}, <a href="${esc(x.url)}" target="_blank" rel="noopener nofollow">${esc(x.date)}</a>`).join('<br>')}</td></tr>`).join('')}</tbody></table></div>
    <p class="small">To ask lenders for a quote, <a href="/dashboard?tab=loans">post a loan request</a>.</p>` : '<div class="empty"><h3>No recorded loans matched</h3><p class="muted">Try a wider loan size or another kind of property.</p></div>';
  } catch (e) { $('#lr').innerHTML = `<p class="note">${esc(e.message)}</p>`; }
}

// A small map drawn from OpenStreetMap tiles: drag to move, buttons to zoom, markers that open a note beside the map.
function tileMap(el, start, onSettle) {
  const T = 256, st = { ...start }; let pts = [], drag = null, timer = null;
  const px = (lat, lng, z) => { const s = T * 2 ** z, r = lat * Math.PI / 180; return [(lng + 180) / 360 * s, (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * s]; };
  const ll = (x, y, z) => { const s = T * 2 ** z; return [Math.atan(Math.sinh(Math.PI * (1 - 2 * y / s))) * 180 / Math.PI, x / s * 360 - 180]; };
  const layer = document.createElement('div'); layer.className = 'tiles-layer'; el.append(layer);
  const ctl = document.createElement('div'); ctl.className = 'mapctl'; ctl.innerHTML = '<button type="button" aria-label="Zoom in">+</button><button type="button" aria-label="Zoom out">&minus;</button>'; el.append(ctl);
  const credit = document.createElement('div'); credit.className = 'mapcredit'; credit.innerHTML = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'; el.append(credit);
  const bounds = () => { const w = el.clientWidth, h = el.clientHeight, [cx, cy] = px(st.lat, st.lng, st.zoom), a = ll(cx - w / 2, cy + h / 2, st.zoom), b = ll(cx + w / 2, cy - h / 2, st.zoom); return { south: a[0], west: a[1], north: b[0], east: b[1], zoom: st.zoom }; };
  function draw() {
    const w = el.clientWidth, h = el.clientHeight, [cx, cy] = px(st.lat, st.lng, st.zoom), x0 = cx - w / 2, y0 = cy - h / 2, max = 2 ** st.zoom;
    layer.textContent = '';
    for (let tx = Math.floor(x0 / T); tx * T < x0 + w; tx++) for (let ty = Math.floor(y0 / T); ty * T < y0 + h; ty++) {
      if (ty < 0 || ty >= max) continue; const img = new Image(T, T); img.alt = ''; img.draggable = false; img.className = 'tile-img'; img.onerror = () => img.remove();
      img.style.left = `${Math.round(tx * T - x0)}px`; img.style.top = `${Math.round(ty * T - y0)}px`; img.src = `https://tile.openstreetmap.org/${st.zoom}/${((tx % max) + max) % max}/${ty}.png`; layer.append(img);
    }
    pts.forEach((p, i) => { const [x, y] = px(p.lat, p.lng, st.zoom), left = x - x0, top = y - y0; if (left < -10 || top < -10 || left > w + 10 || top > h + 10) return;
      const m = document.createElement('button'); m.type = 'button'; m.className = 'pin'; m.dataset.i = i; m.setAttribute('aria-label', p.address || 'Building'); m.style.left = `${Math.round(left)}px`; m.style.top = `${Math.round(top)}px`; layer.append(m); });
  }
  const settle = () => { clearTimeout(timer); timer = setTimeout(() => onSettle && onSettle(bounds()), 350); };
  el.addEventListener('pointerdown', (e) => { if (e.target.closest('button, a')) return; drag = { x: e.clientX, y: e.clientY, c: px(st.lat, st.lng, st.zoom) }; el.setPointerCapture(e.pointerId); el.classList.add('dragging'); });
  el.addEventListener('pointermove', (e) => { if (!drag) return; const [la, ln] = ll(drag.c[0] - (e.clientX - drag.x), drag.c[1] - (e.clientY - drag.y), st.zoom); st.lat = la; st.lng = ln; draw(); });
  const end = () => { if (!drag) return; drag = null; el.classList.remove('dragging'); settle(); };
  el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
  const zoomBy = (d) => { const z = Math.max(10, Math.min(18, st.zoom + d)); if (z === st.zoom) return; st.zoom = z; draw(); settle(); };
  ctl.firstChild.onclick = () => zoomBy(1); ctl.lastChild.onclick = () => zoomBy(-1);
  el.addEventListener('dblclick', (e) => { if (!e.target.closest('button, a')) zoomBy(1); });
  window.addEventListener('resize', draw);
  draw();
  return { set(points) { pts = points; draw(); }, go(lat, lng, zoom) { Object.assign(st, { lat, lng, zoom }); draw(); settle(); }, bounds, point: (i) => pts[i] };
}
async function mapPage() {
  if (needLogin()) return;
  const p = new URLSearchParams(location.search), b = BOROS.find((x) => x[0] === (p.get('borough') || '3')) || BOROS[0], layer = ['lots', 'sales', 'liens'].includes(p.get('layer')) ? p.get('layer') : 'sales';
  main.innerHTML = `<p class="muted small"><a href="/data">Data</a> / Map</p><h1>Property map</h1>
  <form id="mf" class="filters"><div><label for="m1">Borough</label><select id="m1" name="borough">${boroOpts(b[0])}</select></div>
  <div><label for="m2">Show</label><select id="m2" name="layer">${[['sales', 'Recently recorded sales'], ['liens', 'Tax lien sale list'], ['lots', 'Largest buildings in view']].map(([k, t]) => `<option value="${k}"${layer === k ? ' selected' : ''}>${t}</option>`).join('')}</select></div><div><button class="btn" type="submit">Show</button></div></form>
  <div class="mapwrap"><div id="map" class="map" tabindex="0" aria-label="Map of ${esc(b[1])}"></div><div id="mapside" class="mapside"><p class="muted" id="mapmsg">Loading.</p></div></div><div id="maplist"></div>`;
  $('#mf').onsubmit = (e) => { e.preventDefault(); go(`/map?${new URLSearchParams(new FormData(e.target))}`); };
  const side = $('#mapside'), list = $('#maplist');
  const show = (pts, msg) => {
    map.set(pts);
    side.innerHTML = `<p class="muted">${msg}</p>`;
    list.innerHTML = pts.length ? `<div class="scroll"><table class="list"><thead><tr><th>Address</th><th>Detail</th></tr></thead><tbody>${pts.slice(0, 100).map((x) => `<tr><td>${lotLink({ ...x, address: titleCase(x.address) })}</td><td class="small">${esc(x.note || '')}</td></tr>`).join('')}</tbody></table></div>` : '';
  };
  const load = async (bd) => {
    try {
      if (layer === 'lots') {
        if (bd.zoom < 15) return show([], 'Zoom in to see the largest buildings in view.');
        const d = await api('GET', `/api/nyc/map?layer=lots&borough=${b[0]}&south=${bd.south}&west=${bd.west}&north=${bd.north}&east=${bd.east}`);
        return show(d.points, `${plural(d.points.length, 'building', 'buildings')} in view. Select a marker.`);
      }
      const d = await api('GET', `/api/nyc/map?layer=${layer}&borough=${b[0]}`);
      show(d.points, d.points.length ? `${plural(d.points.length, layer === 'sales' ? 'recorded sale' : 'building', layer === 'sales' ? 'recorded sales' : 'buildings')}. Select a marker.` : (layer === 'sales' ? 'No recorded sales have been written up for this borough yet.' : 'Nothing on the current list.'));
    } catch (e) { side.innerHTML = `<p class="note">${esc(e.message)}</p>`; }
  };
  const map = tileMap($('#map'), { lat: b[3], lng: b[4], zoom: layer === 'lots' ? 15 : b[5] }, (bd) => { if (layer === 'lots') load(bd); });
  $('#map').addEventListener('click', (e) => { const pin = e.target.closest('.pin'); if (!pin) return; const x = map.point(Number(pin.dataset.i)); $$('.pin.on').forEach((n) => n.classList.remove('on')); pin.classList.add('on');
    side.innerHTML = `<h3>${esc(titleCase(x.address) || 'Building')}</h3><p class="small">${esc(x.note || '')}</p><p><a class="btn ghost sm" href="/property/${esc(x.bbl)}">Property record</a>${x.news ? ` <a href="/news/${x.news}">Article</a>` : ''}</p>`; });
  load(map.bounds());
}

// ------------------------------------------------------------ lenders
async function lendersPage() {
  const c = S.cfg, p = new URLSearchParams(location.search), g = (k) => p.get(k) || '';
  const [{ lenders }, mine] = await Promise.all([api('GET', '/api/lenders?' + p), S.me ? api('GET', '/api/lenders/mine') : { lender: null }]);
  const m = mine.lender, range = (l) => (l.min_loan == null && l.max_loan == null ? 'Any size' : `${l.min_loan != null ? short(l.min_loan) : 'Any'} to ${l.max_loan != null ? short(l.max_loan) : 'any'}`);
  const chk = (name, arr, on = []) => arr.map((a) => `<label class="check"><input type="checkbox" data-multi="1" name="${name}" value="${esc(a)}" ${on.includes(a) ? 'checked' : ''}><span>${esc(a)}</span></label>`).join('');
  main.innerHTML = `<h1>Lenders</h1><p class="muted">Lenders active in commercial and multifamily real estate. Need a loan? <a href="/dashboard?tab=loans">Post a loan request</a> and lenders can come to you.</p>
  ${!S.me ? '<p class="note info">Lenders: <a href="/signup?role=lender&next=/lenders">create an account</a> to list your lending program here and answer borrowers\' loan requests. It is free.</p>' : m && m.status === 'live' ? '<p class="note info">Your program is live. <a href="/dashboard?tab=loans">See open loan requests from borrowers</a></p>' : !m ? '<p class="note info">Lenders: <a href="#lp">add your lending program</a> at the bottom of this page.</p>' : m.status === 'pending' ? '<p class="note info"><b>Your lender profile is in review.</b> We check each new lender, usually within one business day, and alert you here and by email when it is live. Until then it is not shown in the directory.</p>' : '<p class="note info">Your lender profile is not listed. <a href="#lp">Update it</a> to send it for review again.</p>'}
  <form id="lf" class="filters"><div><label for="f1">Loan type</label><select id="f1" name="loan_type">${opts(c.loanTypes, g('loan_type'), 'Any')}</select></div><div><label for="f2">Property type</label><select id="f2" name="asset_type">${opts(c.assetTypes, g('asset_type'), 'Any')}</select></div>
  <div><label for="f3">State</label><select id="f3" name="state">${opts(c.states, g('state'), 'Any')}</select></div><div><label for="f4">Loan amount</label><input id="f4" name="amount" inputmode="numeric" value="${esc(g('amount'))}"></div><div class="row"><button class="btn" type="submit">Apply filters</button><a href="/lenders">Clear</a></div></form>
  ${lenders.length ? `<div class="scroll"><table class="list"><thead><tr><th>Lender</th><th>Loans</th><th>Property types</th><th>Where</th><th>Loan size</th><th>Contact</th></tr></thead><tbody>${lenders.map((l) => `<tr><td><b>${esc(l.name)}</b>${l.website ? `<div class="small"><a href="${esc(l.website)}" target="_blank" rel="noopener nofollow">Website</a></div>` : ''}${l.notes ? `<div class="small muted pre">${esc(l.notes)}</div>` : ''}</td><td class="small">${esc(l.loan_types.join(', '))}</td><td class="small">${esc(l.asset_types.join(', ') || 'All')}</td><td class="small">${esc(l.states.join(', ') || 'Nationwide')}</td><td>${range(l)}</td>
    <td class="small">${S.me ? `${esc(l.contact_name)}<div><a href="mailto:${esc(l.email)}">${esc(l.email)}</a></div>${esc(l.phone)}` : '<a href="/login?next=/lenders">Sign in to see contacts</a>'}</td></tr>`).join('')}</tbody></table></div>` : (p.toString() ? '<div class="empty"><h3>No lenders match those filters</h3><p class="muted">Widen the filters, or <a href="/dashboard?tab=loans">post a loan request</a>.</p></div>' : '<div class="empty"><h3>The directory is being built</h3><p class="muted">Lenders are joining now. <a href="/dashboard?tab=loans">Post a loan request</a> and lenders who fit are alerted as they join' + (S.cfg.nycData ? ', or see <a href="/lender-match">who has recorded loans on property like yours</a>' : '') + '.</p></div>')}
  ${S.me ? `${!m && S.me.role !== 'lender' ? '<details id="lpd"><summary>Are you a lender? Add your lending program</summary>' : ''}<form id="lp" class="form"><fieldset><legend>${m ? 'Your lender profile' : 'Add your lending program'}</legend>${m ? `<p class="muted">Status: ${m.status === 'live' ? 'Live in the directory' : m.status === 'pending' ? 'In review' : 'Not listed'}. ${m.status === 'live' ? 'Changes to contact details, programs and loan sizes go live at once. A new lender name or website is reviewed first, and the profile leaves the directory until it is approved.' : 'Saving sends it for review.'}</p>` : '<p class="muted">Profiles are reviewed before they appear. Approved lenders can see and answer loan requests.</p>'}<div class="grid">
    <div><label for="p1">Lender name</label><input id="p1" name="name" value="${esc(m?.name || '')}" required></div><div><label for="p2">Contact name</label><input id="p2" name="contact_name" value="${esc(m?.contact_name || S.me.name)}"></div>
    <div><label for="p3">Contact email</label><input id="p3" name="email" type="email" value="${esc(m?.email || S.me.email)}" required></div><div><label for="p4">Phone</label><input id="p4" name="phone" value="${esc(m?.phone || '')}"></div>
    <div class="full"><label for="p5">Website</label><input id="p5" name="website" value="${esc(m?.website || '')}" placeholder="yourfirm.com"></div>
    <div class="full"><label>Loan types (choose at least one)</label><div class="chips">${chk('loan_types', c.loanTypes, m?.loan_types)}</div></div>
    <div class="full"><label>Property types (none selected means all)</label><div class="chips">${chk('asset_types', c.assetTypes, m?.asset_types)}</div></div>
    <div class="full"><label>States</label><details><summary>Choose states (none selected means nationwide)</summary><div class="chips">${chk('states', c.states, m?.states)}</div></details></div>
    <div><label for="p6">Smallest loan</label><input id="p6" name="min_loan" inputmode="numeric" value="${esc(m?.min_loan ?? '')}"></div><div><label for="p7">Largest loan</label><input id="p7" name="max_loan" inputmode="numeric" value="${esc(m?.max_loan ?? '')}"></div>
    <div class="full"><label for="p8">Programs and terms</label><textarea id="p8" name="notes" maxlength="1500">${esc(m?.notes || '')}</textarea><p class="hint small">Up to 1,500 characters.</p></div></div><p><button class="btn" type="submit">${m ? 'Save profile' : 'Submit profile for review'}</button></p></fieldset></form>${!m && S.me.role !== 'lender' ? '</details>' : ''}` : ''}`;
  if (location.hash === '#lp' && $('#lpd')) $('#lpd').open = true;
  $('#lf').addEventListener('submit', (e) => { e.preventDefault(); const o = formData(e.target), n = new URLSearchParams(); for (const [k, v] of Object.entries(o)) { if (!v) continue; if (k === 'amount') { const f = parseFigure(v); if (Number.isNaN(f)) { toast(`We could not read "${v}". Enter a number such as 5,000,000 or 5M.`, true); return; } n.set(k, String(f)); } else n.set(k, v); } go('/lenders' + (n.toString() ? '?' + n : '')); });
  const lp = $('#lp'); if (lp) onSubmit(lp, async (o) => {
    if (m && m.status === 'live' && (o.name !== m.name || (o.website || '').replace(/^https?:\/\//i, '') !== (m.website || '').replace(/^https?:\/\//i, '')) && !confirm('Changing the lender name or website sends your profile back for review. It leaves the directory until it is approved. Continue?')) return;
    const r = await api('POST', '/api/lenders', o); toast(r.status === 'live' ? 'Profile saved. Your changes are live.' : 'Profile sent for review. We will alert you here and by email when it is live.'); render(); });
}

// ------------------------------------------------------------ deal alerts: the one place to turn on WhatsApp and email
// A strip shown on the busiest pages until the visitor has alerts on. A visitor only has to type an email.
let capN = 0;
function captureForm(source, cta = 'Get deal alerts', news = false) {
  const id = `cap${++capN}`;
  if (news) return `<form class="capture" data-source="${esc(source)}" data-news="1" novalidate><label class="sr" for="${id}">Your email</label><input id="${id}" name="email" type="email" autocomplete="email" inputmode="email" placeholder="Your email" required><button class="btn" type="submit">${cta}</button></form>`;
  const w = S.cfg.whatsappJoin;
  // Two ways in, side by side: type an email, or tap once for WhatsApp. Whichever is picked, the other is offered next.
  return `<div class="pick"><form class="capture" data-source="${esc(source)}" novalidate><label class="sr" for="${id}">Your email</label><input id="${id}" name="email" type="email" autocomplete="email" inputmode="email" placeholder="Your email" required><button class="btn" type="submit">${cta}</button></form>${w ? `<span class="or">or</span><a class="btn wa" href="${esc(w.link)}" target="_blank" rel="noopener" data-wajoin>Get them on WhatsApp</a>` : ''}</div>`;
}
// What follows the email: the one-tap WhatsApp link, a code to scan from a computer, and a contact card so the chat shows our name.
function waConnect(w) {
  const site = esc(S.cfg.siteName);
  return `<p><b>Tap the button, then press send.</b> WhatsApp opens with the message <b>JOIN ${esc(w.code)}</b> already typed to ${site}. Sending it connects you.</p>
    <p><a class="btn big wa" href="${esc(w.link)}" target="_blank" rel="noopener">Get deals on WhatsApp</a></p>
    ${w.qr ? `<div class="qrrow"><svg class="qr" viewBox="0 0 ${w.qr.size} ${w.qr.size}" width="150" height="150" role="img" aria-label="QR code that opens WhatsApp on your phone"><rect width="${w.qr.size}" height="${w.qr.size}" fill="#fff"/><path d="${w.qr.d}"/></svg><p class="muted small">On a computer? Point your phone's camera at this code. It opens WhatsApp on the phone with the same message.</p></div>` : ''}
    <p class="muted small"><a href="/contact.vcf">Save ${site} to your contacts</a> so the chat shows our name instead of a number. By connecting you agree to receive ${site} messages on WhatsApp; reply STOP there to turn them off.</p>`;
}
function captureDone(r) {
  if (r.member) return '<p><b>You already have an account with that email.</b> <a href="/login?next=%2Falerts">Sign in</a> to manage your alerts.</p>';
  if (r.news) return `<p><b>${r.confirm ? 'Check your email.' : 'You are on the list.'}</b> ${r.confirm ? `We sent a link to ${esc(r.email)}. Open it and the weekly email starts on Tuesday.` : `The weekly email will reach ${esc(r.email)} on Tuesdays.`}</p>${r.whatsapp ? `<p class="small">Want new deals the moment they are listed? <a href="${esc(r.whatsapp.link)}" target="_blank" rel="noopener">Get them on WhatsApp</a></p>` : ''}`;
  return `<p><b>${r.confirm ? 'Check your email.' : 'You are on the list.'}</b> ${r.confirm ? `We sent a link to ${esc(r.email)}. Open it and deals start arriving.` : `New deals will be emailed to ${esc(r.email)}.`}</p>
    ${r.whatsapp ? `<p><a class="btn wa" href="${esc(r.whatsapp.link)}" target="_blank" rel="noopener">Also get deals on WhatsApp</a></p><p class="small">Opens WhatsApp with a message already typed. Press send and you are connected. <a href="/alerts">On a computer? Scan a code instead.</a></p>` : ''}`;
}
document.addEventListener('submit', async (e) => {
  const f = e.target.closest ? e.target.closest('form.capture') : null; if (!f) return;
  e.preventDefault(); const btn = $('button', f), inp = f.elements.email; if (btn.disabled) return;
  btn.disabled = true; inp.removeAttribute('aria-invalid');
  try {
    const r = await api('POST', '/api/subscribe', { email: inp.value, source: f.dataset.source, news: !!f.dataset.news });
    if (!r.member) store.set(f.dataset.news ? 'newsSub' : 'subscribed', '1');
    if (location.pathname === '/alerts' && !r.member) return render();
    const box = document.createElement('div'); box.className = 'capdone'; box.setAttribute('role', 'status'); box.innerHTML = captureDone(r); (f.closest('.pick') || f).replaceWith(box);
  } catch (err) { toast(err.message, true); inp.setAttribute('aria-invalid', 'true'); inp.focus(); btn.disabled = false; }
});
document.addEventListener('click', (e) => { if (!e.target.closest) return; if (e.target.closest('[data-wajoin]')) store.set('subscribed', '1'); const off = e.target.closest('[data-bandoff]'); if (off) { store.set('bandOff', String(Date.now())); off.closest('.cta-band').remove(); } });
// The News pages offer what they are about: the week's sales and filed plans in one email.
const setNews = async (on) => { const u = S.me; S.me = (await api('PATCH', '/api/me', { name: u.name, company: u.company, phone: u.phone, all_cash: u.all_cash, buyer_profile: u.buyer_profile, news_emails: on })).user; };
function newsLine(source) {
  const pitch = "<span><b>New York building news by email.</b> Filed plans every Tuesday, and sales and financing as soon as the city releases them. Free.</span>";
  if (S.me) return S.me.news_emails ? '' : `<div class="cta-slim news">${pitch}<button type="button" class="btn sm" data-newson>Get the news by email</button></div>`;
  return store.get('newsSub') ? '' : `<div class="cta-slim news">${pitch}${captureForm(source, 'Get the news by email', true)}</div>`;
}
document.addEventListener('click', (e) => { const b = e.target.closest ? e.target.closest('[data-newson]') : null; if (b) act(b, async () => { await setNews(true); toast(`The weekly email is on. It goes to ${S.me.email} on Tuesdays.`); b.closest('.cta-slim').remove(); }); });
function alertsBand(source = 'band', slim = false) {
  const wa = S.cfg.whatsapp;
  // Away from the home page the invitation is one quiet line, so it never competes with what the page is for.
  if (slim) {
    if (!S.me) return store.get('subscribed') ? '' : `<p class="cta-slim"><span>New off-market deals${wa ? ' by email or WhatsApp' : ' by email'}, the day they are listed.</span> <a href="/alerts">Get deal alerts</a></p>`;
    if (Date.now() - Number(store.get('bandOff') || 0) < 14 * 86400000) return '';
    if (wa && !S.me.whatsapp) return '<p class="cta-slim"><span>Get new deals on WhatsApp the moment they are listed.</span> <a href="/alerts">Connect WhatsApp</a></p>';
    if (!S.me.deal_emails) return '<p class="cta-slim"><span>New-deal emails are off.</span> <a href="/alerts">Turn them on</a></p>';
    return '';
  }
  if (!S.me) return store.get('subscribed')
    ? `<div class="cta-band"><span><b>You are on the list.</b> New deals reach your inbox the day they are listed.</span><a class="btn ghost" href="/alerts">${wa ? 'Add WhatsApp' : 'Manage alerts'}</a></div>`
    : `<div class="cta-band dark"><span><b>Get each new deal the day it is listed.</b> ${wa ? 'By email, and on WhatsApp in one tap. Free.' : 'By email. Free.'}</span>${captureForm(source)}</div>`;
  // A member can put the invitation away; it comes back after two weeks.
  if (Date.now() - Number(store.get('bandOff') || 0) < 14 * 86400000) return '';
  const later = '<button type="button" class="linkbtn small" data-bandoff>Not now</button>';
  if (wa && !S.me.whatsapp) return `<div class="cta-band dark"><span><b>Get new deals on WhatsApp.</b> One tap to connect. Deals reach your phone the moment they are listed.</span><span class="acts"><a class="btn inv" href="/alerts">Connect WhatsApp</a>${later}</span></div>`;
  if (!S.me.deal_emails) return `<div class="cta-band"><span><b>New-deal emails are off.</b> Turn them on to hear about every deal.</span><span class="acts"><a class="btn" href="/alerts">Turn on emails</a>${later}</span></div>`;
  return '';
}
let alertsPoll = null;
async function alertsPage() {
  clearInterval(alertsPoll);
  const site = esc(S.cfg.siteName), wa = S.cfg.whatsapp;
  if (!S.me) {
    const sub = await api('GET', '/api/subscribe').catch(() => ({ subscribed: false }));
    if (sub.subscribed) {
      store.set('subscribed', '1');
      let w = null; if (wa && !sub.whatsapp) { try { w = (await api('POST', '/api/subscribe/whatsapp')).whatsapp; } catch { w = null; } }
      main.innerHTML = `<div class="alerts"><h1>Your deal alerts</h1><p class="lede">${wa ? 'Two ways to hear about a new deal the day it is listed. Turn on both.' : 'You hear about each new deal the day it is listed.'}</p>
        <section class="chan"><h2>Email ${sub.confirmed ? '<span class="tag live">On</span>' : '<span class="tag hold">Confirm your email</span>'}</h2><p>${sub.confirmed ? `New deals are emailed to <b>${esc(sub.email)}</b>.` : `We sent a link to <b>${esc(sub.email)}</b>. Open it and deals start arriving. It can take a minute, and may be in spam.`}</p></section>
        ${wa ? `<section class="chan"><h2>WhatsApp ${sub.whatsapp ? '<span class="tag live">On</span>' : '<span class="tag stamp">Not connected</span>'}</h2>${sub.whatsapp ? `<p>Connected. New deals arrive in your chat with ${site}, and you can message the team there. <a href="/contact.vcf">Save ${site} to your contacts</a> so the chat shows our name.</p>` : w ? waConnect(w) : '<p class="muted">WhatsApp is not available right now. Try again in a few minutes.</p>'}</section>` : ''}
        <section class="chan"><h2>News by email ${sub.news ? '<span class="tag live">On</span>' : '<span class="tag quiet">Off</span>'}</h2><p>Filed plans every Tuesday, and sales and financing as soon as the city releases them.</p><p><button class="btn ghost" type="button" id="subnews">${sub.news ? 'Turn the weekly email off' : 'Turn the weekly email on'}</button></p></section>
        <section class="chan"><h2>Want deals that fit you first?</h2><p>Create a free account and say what you buy. Matching deals reach you ${S.cfg.earlyHours ? `${S.cfg.earlyHours} hours ` : ''}before they open to everyone, and you can sign agreements and make offers.</p><p><a class="btn ghost" href="/signup?next=%2Fdashboard%3Ftab%3Dboxes">Create my account</a> <a href="/deals">Browse deals</a></p></section></div>`;
      const sn = $('#subnews'); if (sn) sn.onclick = () => act(sn, async () => { await api('POST', '/api/subscribe/news', { on: !sub.news }); store.set('newsSub', sub.news ? '' : '1'); toast(sub.news ? 'The weekly email is off' : 'The weekly email is on'); render(); });
      if (wa && !sub.whatsapp && w) alertsPoll = setInterval(async () => {
        if (location.pathname !== '/alerts') return clearInterval(alertsPoll);
        const now = await api('GET', '/api/subscribe').catch(() => null);
        if (now && now.whatsapp) { clearInterval(alertsPoll); toast('WhatsApp connected'); render(); }
      }, 4000);
      return;
    }
    main.innerHTML = `<div class="alerts"><h1>New off-market deals, sent to you</h1><p class="lede">${site} sends each new deal the day it is listed${wa ? ', by email and on WhatsApp' : ', by email'}. Pick one, or both.</p>
      <div class="two"><div class="capbox"><h2>By email</h2><form class="capture" data-source="alerts" novalidate><label class="sr" for="capmain">Your email</label><input id="capmain" name="email" type="email" autocomplete="email" inputmode="email" placeholder="Your email" required><button class="btn" type="submit">Send me deals</button></form><p class="muted small">No password needed. We send one link to confirm the address is yours.</p></div>
      ${S.cfg.whatsappJoin ? `<div class="capbox"><h2>On WhatsApp</h2><p><a class="btn big wa" href="${esc(S.cfg.whatsappJoin.link)}" target="_blank" rel="noopener" data-wajoin>Get deals on WhatsApp</a></p><p class="muted small">Opens WhatsApp with JOIN already typed. Press send and you are in.</p>${S.cfg.whatsappJoin.qr ? `<div class="qrrow"><svg class="qr" viewBox="0 0 ${S.cfg.whatsappJoin.qr.size} ${S.cfg.whatsappJoin.qr.size}" width="120" height="120" role="img" aria-label="QR code that opens WhatsApp on your phone"><rect width="${S.cfg.whatsappJoin.qr.size}" height="${S.cfg.whatsappJoin.qr.size}" fill="#fff"/><path d="${S.cfg.whatsappJoin.qr.d}"/></svg><p class="muted small">On a computer? Point your phone's camera at this code.</p></div>` : ''}</div>` : ''}</div>
      <p class="muted small">Free. Pick either one, or both. One tap to stop: the link in any email${wa ? ', or STOP on WhatsApp' : ''}.</p>
      <ol class="steps"><li><h3>Pick email, WhatsApp or both</h3><p class="muted">That is the whole sign-up. No account and no password.</p></li><li><h3>Deals come to you</h3><p class="muted">Market, size, price and cap rate in each alert. The address and the seller open in the deal room after you sign that deal\'s confidentiality agreement.</p></li></ol>
      <p class="muted small member">Already a member? <a href="/login?next=%2Falerts">Sign in</a> to manage your alerts and buy boxes.</p></div>`;
    return;
  }
  const u = S.me, boxes = (await api('GET', '/api/criteria').catch(() => ({ criteria: [] }))).criteria || [];
  main.innerHTML = `<div class="alerts"><h1>Your deal alerts</h1><p class="lede">Two ways to hear about a new deal the moment it is listed. Turn on both.</p>
    ${wa ? `<section class="chan" id="chwa"><h2>WhatsApp ${u.whatsapp && u.whatsapp_deals ? '<span class="tag live">On</span>' : '<span class="tag stamp">Not connected</span>'}</h2><div id="wabody">${u.whatsapp ? `<p>Connected to the number ending ${esc(u.whatsapp_ending)}. ${u.whatsapp_deals ? 'New deals arrive there, and you can message the team in the same chat.' : 'Deals are paused. Send START in the chat to turn them back on.'} <a href="/contact.vcf">Save ${site} to your contacts</a> so the chat shows our name.</p>` : '<p class="muted">Setting up your one-tap link.</p>'}</div></section>` : ''}
    <section class="chan"><h2>Email ${u.deal_emails ? '<span class="tag live">On</span>' : '<span class="tag stamp">Off</span>'}</h2><p>${u.deal_emails ? `New deals are emailed to <b>${esc(u.email)}</b>.` : `New-deal emails to ${esc(u.email)} are off.`}</p>${u.deal_emails ? '' : '<p><button class="btn" type="button" id="emon">Turn on new-deal emails</button></p>'}</section>
    <section class="chan"><h2>News by email ${u.news_emails ? '<span class="tag live">On</span>' : '<span class="tag quiet">Off</span>'}</h2><p>Filed plans every Tuesday, and sales and financing as soon as the city releases them.</p><p><button class="btn ghost" type="button" id="newstog">${u.news_emails ? 'Turn the weekly email off' : 'Turn the weekly email on'}</button></p></section>
    <section class="chan"><h2>Buy box ${boxes.length ? '<span class="tag live">Set</span>' : '<span class="tag quiet">Optional</span>'}</h2><p>${boxes.length ? `You have ${plural(boxes.length, 'buy box', 'buy boxes')}. Deals that match reach you first, before they open to everyone.` : 'Say what you buy and matching deals reach you first, before they open to everyone. Without one you still hear about every deal.'}</p><p><a class="btn ghost" href="/dashboard?tab=boxes">${boxes.length ? 'Edit buy boxes' : 'Set up a buy box'}</a> <a href="/deals">Browse deals</a></p></section></div>`;
  const nt = $('#newstog'); if (nt) nt.onclick = () => act(nt, async () => { await setNews(!u.news_emails); toast(S.me.news_emails ? 'The weekly email is on' : 'The weekly email is off'); render(); });
  const emon = $('#emon'); if (emon) emon.onclick = () => act(emon, async () => { S.me = (await api('PATCH', '/api/me', { name: u.name, company: u.company, phone: u.phone, all_cash: u.all_cash, buyer_profile: u.buyer_profile, deal_emails: true })).user; toast('New-deal emails are on'); render(); });
  if (wa && !u.whatsapp) {
    try {
      $('#wabody').innerHTML = waConnect(await api('POST', '/api/me/whatsapp/code')) + '<p class="muted small" id="wawait">Waiting for your message. This page updates by itself when it arrives.</p>';
      alertsPoll = setInterval(async () => {
        if (location.pathname !== '/alerts') return clearInterval(alertsPoll);
        try { await refreshMe(); } catch { return; }
        if (S.me && S.me.whatsapp) { clearInterval(alertsPoll); toast('WhatsApp connected'); render(); }
      }, 4000);
    } catch (e) { $('#wabody').innerHTML = `<p class="note">${esc(e.message)}</p>`; }
  }
}

// ------------------------------------------------------------ router
const routes = [
  [/^\/$/, home], [/^\/deals$/, deals], [/^\/deals\/(\d+)(?:-[a-z0-9-]*)?$/, deal], [/^\/about$/, aboutPage], [/^\/transactions$/, () => tapePage('transactions')], [/^\/loans$/, () => tapePage('loans')], [/^\/building\/(\d{10})$/, buildingPage], [/^\/deals\/(\d+)\/book$/, dealBook], [/^\/list$/, () => listDeal()], [/^\/list\/(\d+)$/, listDeal],
  [/^\/dashboard$/, dashboard], [/^\/admin$/, admin], [/^\/login$/, () => authPage('login')], [/^\/signup$/, () => authPage('signup')],
  [/^\/pricing$/, pricing], [/^\/terms$/, () => { main.innerHTML = legal.terms(); }], [/^\/privacy$/, () => { main.innerHTML = legal.privacy(); }], [/^\/nda$/, () => { main.innerHTML = legal.nda(); }], [/^\/listing-terms$/, () => { main.innerHTML = legal.listing(); }],
  [/^\/property$/, propertySearch], [/^\/property\/(\d{10})$/, propertyReport], [/^\/air-rights$/, airRights], [/^\/rankings$/, rankingsPage], [/^\/company\/([a-z0-9-]{3,120})$/, companyPage], [/^\/rents\/building\/(\d{10})$/, rentBuildingPage], [/^\/loans-due$/, loansDuePage], [/^\/rents$/, rentsPage], [/^\/rents\/([a-z0-9-]{2,80})$/, rentAreaPage], [/^\/lenders$/, lendersPage], [/^\/forum$/, forum], [/^\/forum\/(\d+)$/, forumTopic], [/^\/news$/, newsPage], [/^\/news\/(\d+)$/, newsItem], [/^\/data$/, dataPage], [/^\/nyc\/([a-z-]+)$/, boroughPage], [/^\/distressed$/, distressedPage], [/^\/lender-match$/, lenderMatchPage], [/^\/map$/, mapPage],
  [/^\/forgot$/, forgot], [/^\/reset$/, reset], [/^\/two-step-reset$/, twoStepReset], [/^\/contact$/, contactPage], [/^\/alerts$/, alertsPage], [/^\/verify$/, verify], [/^\/unsubscribe$/, unsubscribePage], [/^\/markets$/, () => markets()], [/^\/markets\/([A-Za-z]{2})$/, markets],
];
function contactPage() {
  const e = esc(S.cfg.contactEmail || '');
  main.innerHTML = `<h1>Contact</h1><p>Email the ${esc(S.cfg.siteName)} team at <a href="mailto:${e}"><b>${e}</b></a>. We answer within one business day.</p><p><button class="btn ghost sm" type="button" id="cpy">Copy the address</button></p><p class="muted">For a question about a specific deal, use the messages inside that deal's room so the answer stays with the deal.</p>`;
  $('#cpy').onclick = async () => { try { await navigator.clipboard.writeText(S.cfg.contactEmail); toast('Address copied'); } catch { toast('Select the address and copy it.', true); } };
}
function twoStepReset() {
  const token = new URLSearchParams(location.search).get('token') || '';
  main.innerHTML = '<h1>Turn off two-step sign-in</h1><p>This turns two-step sign-in off for your account and signs it out everywhere. You then sign in with your password and can set two-step up again under Dashboard, Account.</p><p><button class="btn" id="tsr" type="button">Turn two-step sign-in off</button></p>';
  $('#tsr').onclick = () => act($('#tsr'), async () => { await api('POST', '/api/auth/two-step-reset', { token }); toast('Two-step sign-in is off. Sign in with your password.'); go('/login'); });
}
async function refreshMe() { const m = await api('GET', '/api/me'); S.me = m.user; S.unread = m.unread; S.referrals = m.referrals; }
// Signing in or out in another tab changes the account behind this one. Catch up when the tab is looked at again,
// so the header and the page always agree about who is signed in.
document.addEventListener('visibilitychange', async () => {
  if (document.hidden || !S.cfg) return;
  const was = S.me ? S.me.id : 0;
  try { await refreshMe(); } catch { return; }
  if ((S.me ? S.me.id : 0) !== was) render(); else nav();
});
async function render() {
  nav();
  const hit = routes.map(([re, fn]) => [location.pathname.match(re), fn]).find(([m]) => m);
  try {
    if (!hit) main.innerHTML = '<div class="empty"><h1>Page not found</h1><p class="muted">The address may be mistyped, or the deal may have come off the list.</p><a class="btn" href="/deals">Browse deals</a></div>';
    else await hit[1](...hit[0].slice(1));
  } catch (e) {
    if (e.status === 401) return go('/login?next=' + encodeURIComponent(location.pathname + location.search));
    main.innerHTML = `<div class="empty"><h1>${e.status === 404 ? 'That page is not available' : e.status === 403 ? 'You do not have access to this page' : 'Something went wrong'}</h1><p class="muted">${esc(e.message)}</p><a class="btn" href="/deals">Browse deals</a></div>`;
  }
  if (S.me && S.cfg.requireVerified && !S.me.email_verified && location.pathname !== '/verify') {
    main.insertAdjacentHTML('afterbegin', '<p class="note info">Confirm your email to sign agreements, message sellers and list deals. <button class="linkbtn" id="resend">Send the link again</button></p>');
    $('#resend').onclick = async () => { try { await api('POST', '/api/auth/resend-verification'); toast('Sent. Check your email.'); } catch (e) { toast(e.message, true); } };
  }
  document.title = ($('h1', main)?.textContent || '') + ' | ' + S.cfg.siteName;
  let target = null; try { target = location.hash ? document.getElementById(decodeURIComponent(location.hash.slice(1))) : null; } catch { target = null; }
  if (target) target.scrollIntoView(); else window.scrollTo(0, 0);
}
document.addEventListener('click', (e) => {
  const a = e.target.closest('a'); if (!a || e.defaultPrevented || e.metaKey || e.ctrlKey || a.target || a.origin !== location.origin) return;
  if (a.pathname.startsWith('/files/') || a.pathname.startsWith('/api/')) return;
  if (a.pathname === location.pathname && a.hash) { const el = document.getElementById(a.hash.slice(1)); if (el) { e.preventDefault(); el.scrollIntoView(); } return; }
  e.preventDefault(); go(a.pathname + a.search + a.hash);
});
window.addEventListener('popstate', render);
(async () => {
  S.cfg = await api('GET', '/api/config'); await refreshMe();
  const ref = new URLSearchParams(location.search).get('ref'); if (ref) store.set('ref', ref);
  if (new URLSearchParams(location.search).get('upgraded')) toast(S.me && S.me.plan === 'pro' ? 'Welcome to Pro.' : 'Thank you. Your plan will show as Pro within a minute.');
  render();
})();
