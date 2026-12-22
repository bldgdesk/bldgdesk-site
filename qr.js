'use strict';
// QR code generator (byte mode, error-correction level L, versions 1 to 10), enough for a two-step sign-in setup link.
// Returns the modules as rows of 0 and 1. No dependencies.
const SPEC = { 1: [19, 7, 1], 2: [34, 10, 1], 3: [55, 15, 1], 4: [80, 20, 1], 5: [108, 26, 1], 6: [136, 18, 2], 7: [156, 20, 2], 8: [194, 24, 2], 9: [232, 30, 2], 10: [274, 18, 4] }; // data codewords, error codewords per block, blocks
const ALIGN = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50] };
const EXP = new Array(512), LOG = new Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
function rs(data, n) {
  let gen = [1];
  for (let i = 0; i < n; i++) { const next = new Array(gen.length + 1).fill(0); for (let j = 0; j < gen.length; j++) { next[j] ^= gen[j]; next[j + 1] ^= mul(gen[j], EXP[i]); } gen = next; }
  const rem = new Array(n).fill(0);
  for (const d of data) { const f = d ^ rem.shift(); rem.push(0); for (let j = 0; j < n; j++) rem[j] ^= mul(gen[j + 1], f); }
  return rem;
}
function bch(value, poly, bits) { let v = value << bits; const top = 31 - Math.clz32(poly); for (let i = 31 - Math.clz32(v); i >= top; i = 31 - Math.clz32(v)) v ^= poly << (i - top); return (value << bits) | v; }
function matrix(text) {
  const bytes = [...Buffer.from(String(text), 'utf8')];
  let ver = 0; for (let v = 1; v <= 10; v++) if (bytes.length + (v < 10 ? 2 : 3) <= SPEC[v][0]) { ver = v; break; }
  if (!ver) throw new Error('Too long for a QR code');
  const [dataLen, ecLen, blocks] = SPEC[ver], bits = [];
  const put = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >> i) & 1); };
  put(4, 4); put(bytes.length, ver < 10 ? 8 : 16); bytes.forEach((b) => put(b, 8)); put(0, Math.min(4, dataLen * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = []; for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let i = 0; data.length < dataLen; i++) data.push(i % 2 ? 0x11 : 0xec);
  // split into blocks (the later blocks take the extra byte), add error correction, interleave
  const short = Math.floor(dataLen / blocks), longs = dataLen % blocks, parts = [], ecs = [];
  for (let b = 0, at = 0; b < blocks; b++) { const len = short + (b >= blocks - longs ? 1 : 0); parts.push(data.slice(at, at + len)); ecs.push(rs(parts[b], ecLen)); at += len; }
  const words = [];
  for (let i = 0; i <= short; i++) for (const p of parts) if (i < p.length) words.push(p[i]);
  for (let i = 0; i < ecLen; i++) for (const e of ecs) words.push(e[i]);
  const n = 17 + ver * 4, m = Array.from({ length: n }, () => new Array(n).fill(null));
  const set = (r, c, v) => { if (r >= 0 && r < n && c >= 0 && c < n) m[r][c] = v ? 1 : 0; };
  const finder = (r, c) => { for (let i = -1; i <= 7; i++) for (let j = -1; j <= 7; j++) set(r + i, c + j, i >= 0 && i <= 6 && j >= 0 && j <= 6 && (i === 0 || i === 6 || j === 0 || j === 6 || (i >= 2 && i <= 4 && j >= 2 && j <= 4))); };
  finder(0, 0); finder(0, n - 7); finder(n - 7, 0);
  for (const r of ALIGN[ver]) for (const c of ALIGN[ver]) { if (m[r][c] !== null) continue; for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) set(r + i, c + j, Math.max(Math.abs(i), Math.abs(j)) !== 1); }
  for (let i = 8; i < n - 8; i++) { if (m[6][i] === null) m[6][i] = i % 2 ? 0 : 1; if (m[i][6] === null) m[i][6] = i % 2 ? 0 : 1; }
  m[n - 8][8] = 1;
  // reserve the format and version areas so data skips them
  const fmtCells = []; for (let i = 0; i < 15; i++) { const a = i < 6 ? [i, 8] : i < 8 ? [i + 1, 8] : [8, i === 8 ? 7 : 14 - i]; const b = i < 8 ? [8, n - 1 - i] : [n - 15 + i, 8]; fmtCells.push([a, b]); }
  for (const [a, b] of fmtCells) { m[a[0]][a[1]] = 0; m[b[0]][b[1]] = 0; }
  if (ver >= 7) { const v = bch(ver, 0x1f25, 12); for (let i = 0; i < 18; i++) { const bit = (v >> i) & 1, r = Math.floor(i / 3), c = n - 11 + (i % 3); m[r][c] = bit; m[c][r] = bit; } }
  // place data, mask pattern 0
  const stream = []; for (const w of words) for (let i = 7; i >= 0; i--) stream.push((w >> i) & 1);
  let k = 0;
  for (let col = n - 1, up = true; col > 0; col -= 2, up = !up) {
    if (col === 6) col--;
    for (let i = 0; i < n; i++) { const r = up ? n - 1 - i : i; for (const c of [col, col - 1]) if (m[r][c] === null) { const bit = k < stream.length ? stream[k] : 0; k++; m[r][c] = bit ^ ((r + c) % 2 === 0 ? 1 : 0); } }
  }
  const fmt = bch(0b01000, 0x537, 10) ^ 0x5412; // level L, mask 0
  fmtCells.forEach(([a, b], i) => { const bit = (fmt >> i) & 1; m[a[0]][a[1]] = bit; m[b[0]][b[1]] = bit; });
  return m;
}
// One SVG path that draws every dark module, with a four-module quiet margin.
function path(text) { const m = matrix(text); let d = ''; m.forEach((row, r) => row.forEach((v, c) => { if (v) d += `M${c + 4} ${r + 4}h1v1h-1z`; })); return { d, size: m.length + 8 }; }
module.exports = { matrix, path };
