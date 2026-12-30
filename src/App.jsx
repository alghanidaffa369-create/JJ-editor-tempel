import React, { useRef, useState, useEffect, useReducer } from 'react';
import JSZip from 'jszip';
import TEMPLATES from './templates.json';
import { renderFrameWithEffects, autoPreset, evalKf } from './effectsEngine.js';

/* ================= State ================= */
const S = { bpm: 128, slots: [], texts: [], audio: null, an: null, hits: null, cuts: [], total: 0, int: 1, style: 'auto', ratio: '9:16', locked: false, meta: null };
const R = { playing: false, t0: 0, raf: 0, rec: null, last: -1, acx: null, dest: null, src: null, chunks: [], mime: '', cv: null, pg: null, ui: {}, err: false };
const newSlot = (dur = 2) => ({ dur, sec: null, kf: null, url: null, type: null, el: null, name: '' });
const newText = (t = 'TEKS', y = 50) => ({ t, font: 'Impact', color: '#ffffff', size: 64, x: 50, y, span: null, kf: null });
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const tmo = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('waktu habis')), ms))]);
const sizeOf = (ratio, h) => { const W = h === 1080 ? 1080 : 720; return [W, ratio === '1:1' ? W : Math.round(W * 16 / 9)]; };
/* "Ukuran Asli": mengikuti resolusi foto/video pertama yang dipilih (maks 1920, genap) */
function origSize() {
  let mw = 0, mh = 0;
  for (const s of S.slots) {
    if (!s.el) continue;
    const w = s.type === 'v' ? s.el.videoWidth : s.el.naturalWidth, h = s.type === 'v' ? s.el.videoHeight : s.el.naturalHeight;
    if (w && h) { mw = w; mh = h; break; }
  }
  if (!mw) return sizeOf(S.ratio, 1080);
  const ev = (x) => Math.max(2, Math.round(x / 2) * 2);
  if (S.ratio === '1:1') { const s = ev(clamp(Math.min(mw, mh), 480, 1920)); return [s, s]; }
  const H = ev(clamp(Math.max(mw, mh), 640, 1920)); return [ev(H * 9 / 16), H];
}
function applySize(mode = 720) { if (!R.cv) return; const [W, H] = mode === 'orig' ? origSize() : sizeOf(S.ratio, mode); R.cv.width = W; R.cv.height = H; }

/* ================= Penyimpanan lokal ================= */
const LS = 'jj_saved_v1', LL = 'jj_liked_v1';
const lsGet = (k) => { try { const a = JSON.parse(localStorage.getItem(k) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } };
const lsSet = (k, a) => { try { localStorage.setItem(k, JSON.stringify(a)); return true; } catch (e) { return false; } };
const catOf = (t) => t.cat || (t.fx === 'shake' || t.fx === 'flash' ? 'CapCut' : 'Alight Motion'); // tanpa field "cat": ditebak dari efek utama
const durOf = (t) => t.slots.reduce((a, x) => a + (typeof x === 'number' ? x * 60 / t.bpm : (x.sec || 2)), 0);
const fmt = (s) => { const r = Math.round(s); return `${Math.floor(r / 60)}:${String(r % 60).padStart(2, '0')}`; };
function makePreset(title) {
  const r3 = (x) => Math.round(x * 1000) / 1000;
  const rk = (kf) => (kf ? Object.fromEntries(Object.entries(kf).map(([k, a]) => [k, a.map((p) => ({ t: r3(p.t), v: r3(p.v) }))])) : null);
  return {
    id: 'u-' + Date.now().toString(36), title: title || 'Preset Saya', ratio: S.ratio, bpm: Math.round(S.bpm), hue: Math.floor(Math.random() * 360),
    cat: 'Alight Motion', desc: 'Diimpor dari XML Alight Motion.',
    slots: S.slots.map((s) => { const o = { sec: r3(s.sec ?? s.dur * 60 / S.bpm) }; if (s.kf) o.kf = rk(s.kf); return o; }),
    texts: S.texts.map((x) => ({ t: x.t, font: x.font, color: x.color, size: x.size, x: x.x, y: x.y, span: x.span ? x.span.map(r3) : null, kf: rk(x.kf) })),
  };
}

/* ================= Auto-beat (Web Audio) ================= */
async function analyze(arrayBuf) {
  const ac = new (window.AudioContext || window.webkitAudioContext)();
  const ab = await ac.decodeAudioData(arrayBuf.slice(0)); ac.close();
  const sr = 22050, dur = Math.min(ab.duration, 60);
  const off = new OfflineAudioContext(1, Math.ceil(dur * sr), sr);
  const src = off.createBufferSource(); src.buffer = ab;
  const lp = off.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 150;
  src.connect(lp); lp.connect(off.destination); src.start(0, 0, dur);
  const d = (await off.startRendering()).getChannelData(0);
  const hop = 512, win = 1024, n = Math.floor((d.length - win) / hop);
  const env = new Float32Array(Math.max(n, 0));
  for (let i = 0; i < n; i++) { let e = 0; for (let j = 0; j < win; j += 2) { const x = d[i * hop + j]; e += x * x; } env[i] = Math.sqrt(e / (win / 2)); }
  const flux = new Float32Array(env.length);
  for (let i = 1; i < env.length; i++) flux[i] = Math.max(0, env[i] - env[i - 1]);
  const on = [], gap = Math.round(0.25 * sr / hop); let last = -gap;
  for (let i = 1; i < env.length - 1; i++) {
    let m = 0, c = 0;
    for (let j = Math.max(0, i - 22); j < Math.min(env.length, i + 22); j++) { m += flux[j]; c++; }
    m /= c;
    if (flux[i] > m * 1.8 + 1e-4 && flux[i] >= flux[i - 1] && flux[i] >= flux[i + 1] && i - last >= gap) { on.push(i * hop / sr); last = i; }
  }
  return { onsets: on, bpm: estBpm(on), duration: ab.duration };
}
function estBpm(on) {
  if (on.length < 4) return null;
  const bins = new Array(162).fill(0);
  for (let i = 0; i < on.length; i++) for (let j = i + 1; j < Math.min(i + 5, on.length); j++) {
    let b = 60 / (on[j] - on[i]); while (b < 80) b *= 2; while (b >= 160) b /= 2;
    const k = Math.round(b); if (k >= 80 && k < 160) bins[k]++;
  }
  let best = 0, bk = 0;
  for (let k = 80; k < 160; k++) { const v = bins[k - 1] + bins[k] * 2 + bins[k + 1]; if (v > best) { best = v; bk = k; } }
  return bk || null;
}

/* ================= Timeline otomatis ================= */
function plan() {
  const n = S.slots.length; if (!n) { S.cuts = []; S.total = 0; return; }
  const beat = 60 / S.bpm, w = S.slots.map((s) => s.sec ?? s.dur * beat);
  const ws = w.reduce((a, b) => a + b, 0);
  let total = ws; if (S.an) total = Math.min(total, S.an.duration);
  const cuts = [0]; let acc = 0;
  for (let i = 0; i < n - 1; i++) {
    acc += w[i]; let t = acc / ws * total;
    if (S.an && S.an.onsets.length) {
      let best = null, bd = 1e9;
      for (const x of S.an.onsets) { const dd = Math.abs(x - t); if (dd < bd) { bd = dd; best = x; } }
      if (best != null && bd < Math.max(0.15, 0.4 * w[i])) t = best;
    }
    cuts.push(Math.max(t, cuts[i] + 0.25));
  }
  S.cuts = cuts; S.total = Math.max(total, cuts[n - 1] + 0.25); S.hits = S.an ? S.an.onsets : null;
}
function hitInfo(t) {
  const h = S.hits;
  if (!h || !h.length) { const b = 60 / S.bpm, i = Math.floor(t / b); return { dt: t - i * b, i }; }
  let lo = 0, hi = h.length - 1, k = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (h[m] <= t) { k = m; lo = m + 1; } else hi = m - 1; }
  return k < 0 ? { dt: 9, i: -1 } : { dt: t - h[k], i: k };
}

/* ================= Parser Alight Motion (+ keyframe) ================= */
function pickUrl(s) {
  s = String(s || '');
  let m = s.match(/https?:\/\/[^\s"'<>]+/i);
  if (m) return m[0].replace(/[)\].,;!]+$/, '');
  m = s.match(/(?:[\w-]+\.)*(?:tiktok\.com|alight\.link|alightcreative\.com|alightmotion\.com|capcut\.com)\/?[^\s"'<>]*/i);
  return m ? 'https://' + m[0].replace(/[)\].,;!]+$/, '') : null;
}
const kindOf = (l) => (/tiktok\.com/i.test(l) ? 'tiktok' : /capcut/i.test(l) ? 'capcut' : /alight/i.test(l) ? 'alight' : 'other');
function walk(o, f) { f(o); if (o && typeof o === 'object') for (const x in o) walk(o[x], f); }
const SRC = ['src', 'uri', 'url', 'path', 'file', 'source', 'href', 'mediaid', 'resource'];
const MEDIA = /^(media|image|video)$/;
const attr = (el, names) => { for (const a of el.attributes) if (names.includes(a.name.toLowerCase()) && a.value.trim()) return a.value.trim(); return null; };
const hasSrc = (el) => !!attr(el, SRC) || [...el.querySelectorAll('*')].some((c) => !!attr(c, SRC));
const isMediaEl = (el) => {
  const n = el.localName.toLowerCase(), ty = (attr(el, ['type', 'kind']) || '').toLowerCase(), ft = (attr(el, ['filltype']) || '').toLowerCase();
  return MEDIA.test(n) || MEDIA.test(ty) || ft === 'media';
};
const timeNode = (el) => {
  for (let e = el, i = 0; e && i < 3; e = e.parentElement, i++) {
    const a = attr(e, ['intime']), b = attr(e, ['outtime']);
    if (a != null && b != null && !isNaN(a) && !isNaN(b)) return { node: e, in: +a, out: +b };
  }
  return null;
};
const unitOf = (ti) => (Math.max(ti.in, ti.out) > 600 ? 1000 : 1);
const num = (v) => { const n = parseFloat(String(v).split(/[ ,]/)[0]); return isNaN(n) ? null : n; };
function tracksOf(root, t0, len, unit) {
  const tr = { scale: [], rotation: [], alpha: [] };
  root.querySelectorAll('*').forEach((k) => {
    const t = attr(k, ['time', 't', 'at']), v = attr(k, ['value', 'v', 'val']);
    if (t == null || v == null || isNaN(t)) return;
    const ctx = [k.localName, attr(k, ['property', 'name', 'prop', 'type']) || '', k.parentElement ? k.parentElement.localName : ''].join(' ').toLowerCase();
    const key = /scale|zoom/.test(ctx) ? 'scale' : /rot/.test(ctx) ? 'rotation' : /alpha|opacity/.test(ctx) ? 'alpha' : null;
    let n = num(v); if (!key || n == null) return;
    if (key === 'scale' && n > 10) n /= 100; if (key === 'alpha' && n > 1) n /= 100;
    let tt = +t / unit; if (tt >= t0 - 1e-6) tt -= t0;
    tr[key].push({ t: len > 0 ? clamp(tt / len) : 0, v: n });
  });
  let any = false; for (const k in tr) { tr[k].sort((a, b) => a.t - b.t); if (tr[k].length) any = true; }
  return any ? tr : null;
}
function parseAM(raw) {
  const r = { media: [], texts: [], bpm: null };
  raw = raw.replace(/^\uFEFF/, '').trim();
  if (/^[\[{]/.test(raw)) {
    walk(JSON.parse(raw), (v) => {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return;
      const k = {}; for (const x in v) k[x.toLowerCase()] = v[x];
      if (+k.bpm) r.bpm = +k.bpm;
      const ty = String(k.type || k.filltype || '').toLowerCase();
      if (MEDIA.test(ty) && SRC.some((s) => typeof k[s] === 'string' && k[s])) {
        const sec = k.intime != null && k.outtime != null ? (k.outtime - k.intime) / (Math.max(k.intime, k.outtime) > 600 ? 1000 : 1) : null;
        r.media.push({ sec: sec > 0 ? sec : null, kf: null, t0: +k.intime || 0, has: sec != null });
      }
      const tx = k.text || k.string;
      if (ty === 'text' && typeof tx === 'string' && tx.trim()) r.texts.push({ t: tx.trim(), span: null, kf: null });
    });
  } else {
    const d = new DOMParser().parseFromString(raw, 'text/xml');
    if (d.querySelector('parsererror')) throw new Error('XML tidak valid');
    const med = [], txt = [];
    d.querySelectorAll('*').forEach((el) => {
      const bpm = attr(el, ['bpm']); if (bpm && +bpm) r.bpm = +bpm;
      if (/^text(layer)?$/.test(el.localName.toLowerCase())) {
        const v = attr(el, ['text', 'string', 'content', 'value']) || (el.children.length === 0 ? el.textContent.trim() : '');
        if (v && v.length < 120) txt.push({ t: v, ti: timeNode(el) });
        return;
      }
      if (isMediaEl(el) && hasSrc(el) && !med.some((m) => m.el.contains(el))) med.push({ el, ti: timeNode(el) });
    });
    const times = med.map((m) => m.ti).filter(Boolean);
    let p0 = 0, pd = 0;
    if (times.length) { p0 = Math.min(...times.map((ti) => ti.in / unitOf(ti))); pd = Math.max(...times.map((ti) => ti.out / unitOf(ti))) - p0; }
    r.media = med.map((m) => {
      const ti = m.ti; if (!ti) return { sec: null, kf: null, t0: 0, has: false };
      const u = unitOf(ti), sec = (ti.out - ti.in) / u;
      return { sec: sec > 0 ? sec : null, kf: tracksOf(ti.node, ti.in / u, sec, u), t0: ti.in / u, has: true };
    });
    r.texts = txt.map((x) => {
      if (!x.ti || pd <= 0) return { t: x.t, span: null, kf: null };
      const u = unitOf(x.ti), a = x.ti.in / u, b = x.ti.out / u;
      return { t: x.t, span: [clamp((a - p0) / pd), clamp((b - p0) / pd)], kf: tracksOf(x.ti.node, a, b - a, u) };
    });
  }
  if (r.media.length > 1 && r.media.every((m) => m.has)) r.media.sort((a, b) => a.t0 - b.t0);
  return r;
}
async function extractProject(file) { // dibaca penuh di browser, tanpa server
  const buf = await file.arrayBuffer(), u = new Uint8Array(buf);
  if (u[0] === 0x50 && u[1] === 0x4b) {
    const z = await JSZip.loadAsync(buf);
    const names = Object.keys(z.files).filter((n) => !z.files[n].dir);
    const pick = names.find((n) => /\.xml$/i.test(n)) || names.find((n) => /project|\.json$/i.test(n));
    if (!pick) throw new Error('arsip tidak berisi file proyek');
    return z.file(pick).async('string');
  }
  const text = new TextDecoder().decode(u);
  if (!/^\s*[\uFEFF]?\s*[<{]/.test(text)) throw new Error('isi file bukan XML/JSON');
  return text;
}
function build(items, texts, bpm, locked) {
  S.slots = items.map((m) => Object.assign(newSlot(m.dur || 2), { sec: m.sec ?? null, kf: m.kf || null }));
  S.texts = texts.slice(0, 20).map((x, i) => Object.assign(newText(x.t, 20 + i * 12), { span: x.span || null, kf: x.kf || null },
    x.font ? { font: x.font } : {}, x.color ? { color: x.color } : {}, x.size ? { size: x.size } : {}, x.x != null ? { x: x.x } : {}, x.y != null ? { y: x.y } : {}));
  if (bpm && !S.an) S.bpm = bpm;
  S.locked = locked; S.meta = null; plan();
}

/* ================= Render ================= */
function cover(cx, el, w, h, W, H) { const r = Math.max(W / w, H / h), dw = w * r, dh = h * r; cx.drawImage(el, (W - dw) / 2, (H - dh) / 2, dw, dh); }
function simpleDraw(cx, s, W, H) {
  cx.setTransform(1, 0, 0, 1, 0, 0); cx.globalAlpha = 1; cx.globalCompositeOperation = 'source-over'; cx.fillStyle = '#000'; cx.fillRect(0, 0, W, H);
  if (!s.el) return;
  const w = s.type === 'v' ? s.el.videoWidth : s.el.naturalWidth, h = s.type === 'v' ? s.el.videoHeight : s.el.naturalHeight;
  if (w && h) cover(cx, s.el, w, h, W, H);
}
function frame(t) {
  const cv = R.cv; if (!cv) return;
  const cx = cv.getContext('2d'), W = cv.width, H = cv.height, n = S.slots.length;
  if (!n) {
    cx.setTransform(1, 0, 0, 1, 0, 0); cx.globalAlpha = 1; cx.fillStyle = '#000'; cx.fillRect(0, 0, W, H);
    cx.fillStyle = 'rgba(255,255,255,.5)'; cx.font = `${34 * W / 720}px system-ui`; cx.textAlign = 'center'; cx.textBaseline = 'middle'; cx.fillText('Belum ada slot', W / 2, H / 2); return;
  }
  let idx = 0; for (let i = 0; i < n; i++) if (S.cuts[i] <= t) idx = i;
  const s = S.slots[idx], end = idx < n - 1 ? S.cuts[idx + 1] : S.total, lt = t - S.cuts[idx], u = clamp(lt / Math.max(0.01, end - S.cuts[idx]));
  if (s.type === 'v' && idx !== R.last) { S.slots.forEach((o) => o.type === 'v' && o.el && o.el.pause()); try { s.el.currentTime = 0; s.el.play(); } catch (e) {} }
  const { dt, i: hi } = hitInfo(t), beat = clamp(Math.exp(-dt * 9) * S.int);
  const fr = t / S.total;
  const texts = S.texts.filter((x) => !x.span || (fr >= x.span[0] && fr <= x.span[1])).map((x) => {
    const uu = x.span ? (fr - x.span[0]) / Math.max(1e-6, x.span[1] - x.span[0]) : 0;
    return { t: x.t, font: x.font, color: x.color, size: x.size, x: x.x, y: x.y, alpha: evalKf(x.kf && x.kf.alpha, uu, 1), scale: evalKf(x.kf && x.kf.scale, uu, 1), rot: evalKf(x.kf && x.kf.rotation, uu, 0) };
  });
  const p = idx > 0 ? S.slots[idx - 1] : null;
  try {
    renderFrameWithEffects(cx, s.el ? { el: s.el, type: s.type } : null, u, beat, S.style === 'auto' ? autoPreset(idx) : S.style, texts,
      { lt, idx, prev: p && p.el ? { el: p.el, type: p.type } : null, kf: s.kf, strong: hi >= 0 && hi % 4 === 0 });
  } catch (e) {
    if (!R.err) { R.err = true; R.ui.setEm && R.ui.setEm('Mesin efek bermasalah (' + e.message + '); memakai tampilan sederhana.'); }
    simpleDraw(cx, s, W, H);
  }
  R.last = idx;
  if (R.pg) R.pg.style.width = clamp(t / S.total) * 100 + '%';
}
function loop() {
  if (!R.playing) return;
  const t = (performance.now() - R.t0) / 1000;
  if (t >= S.total) { const wasRec = !!R.rec; stopPlay(); if (wasRec) finishRec(); return; }
  frame(t); R.raf = requestAnimationFrame(loop);
}
function startPlay() {
  if (!S.slots.length || !R.cv) { R.ui.setEm('Pilih template dulu.'); return; }
  stopPlay(); R.last = -1; R.playing = true; R.t0 = performance.now(); R.ui.setPlaying(true);
  if (S.audio) { S.audio.currentTime = 0; S.audio.play().catch(() => {}); }
  loop();
}
function stopPlay() {
  R.playing = false; cancelAnimationFrame(R.raf); if (S.audio) S.audio.pause();
  S.slots.forEach((o) => o.type === 'v' && o.el && o.el.pause()); R.ui.setPlaying && R.ui.setPlaying(false);
}

/* ================= Ekspor MP4 ================= */
function download(blob, ext) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'jj-video.' + ext; document.body.append(a); a.click(); a.remove(); }
async function toMp4(blob) {
  const { FFmpeg } = await import('@ffmpeg/ffmpeg');
  const { fetchFile, toBlobURL } = await import('@ffmpeg/util');
  const ff = new FFmpeg(), base = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm';
  ff.on('progress', ({ progress }) => R.ui.setEm(`Mengonversi ke MP4… ${Math.round(clamp(progress) * 100)}%`));
  await ff.load({ coreURL: await toBlobURL(`${base}/ffmpeg-core.js`, 'text/javascript'), wasmURL: await toBlobURL(`${base}/ffmpeg-core.wasm`, 'application/wasm') });
  await ff.writeFile('in.webm', await fetchFile(blob));
  await ff.exec(['-i', 'in.webm', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-r', '30', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', 'out.mp4']);
  const d = await ff.readFile('out.mp4'); return new Blob([d.buffer], { type: 'video/mp4' });
}
function startExport(mode) {
  if (!S.slots.length || !R.cv) { R.ui.setEm('Pilih template dulu.'); return; }
  if (!window.MediaRecorder) { R.ui.setEm('Browser tidak mendukung perekaman. Gunakan Chrome/Edge/Firefox terbaru.'); return; }
  applySize(mode);
  let st;
  try { st = R.cv.captureStream(30); } catch (e) { R.ui.setEm('Canvas terkunci oleh media lintas-domain. Pilih ulang media dari galeri.'); applySize(720); return; }
  if (S.audio) {
    try {
      R.acx = R.acx || new (window.AudioContext || window.webkitAudioContext)();
      if (!R.src) { R.src = R.acx.createMediaElementSource(S.audio); R.dest = R.acx.createMediaStreamDestination(); R.src.connect(R.dest); R.src.connect(R.acx.destination); }
      R.acx.resume(); R.dest.stream.getAudioTracks().forEach((tr) => st.addTrack(tr));
    } catch (e) {}
  }
  R.mime = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m)) || '';
  R.chunks = [];
  R.rec = new MediaRecorder(st, { mimeType: R.mime || undefined, videoBitsPerSecond: R.cv.height > 1300 ? 10e6 : 6e6 });
  R.rec.ondataavailable = (e) => e.data.size && R.chunks.push(e.data);
  R.rec.start(250); R.ui.setEm(`Merender real-time (${R.cv.width}×${R.cv.height})… jangan tutup atau pindah tab.`);
  startPlay();
}
function finishRec() {
  const r = R.rec; R.rec = null;
  r.onstop = async () => {
    const raw = new Blob(R.chunks, { type: R.mime || 'video/webm' });
    applySize(720); frame(0);
    if (/mp4/.test(R.mime)) { download(raw, 'mp4'); R.ui.setEm('Selesai! File MP4 tersimpan.'); return; }
    try { R.ui.setEm('Mengonversi ke MP4… (engine ~30 MB diunduh sekali)'); download(await toMp4(raw), 'mp4'); R.ui.setEm('Selesai! File MP4 tersimpan.'); }
    catch (e) { download(raw, 'webm'); R.ui.setEm('Konversi MP4 gagal (' + e.message + '). Disimpan sebagai .webm.'); }
  };
  r.stop();
}

/* ================= Pengambilan link ================= */
async function callApi(link) {
  const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch('/api/fetch-preset?url=' + encodeURIComponent(link), { signal: ctl.signal });
    const ct = r.headers.get('content-type') || '', raw = await r.text();
    let json = null; try { json = JSON.parse(raw); } catch (e) {}
    return { status: r.status, ct, json, raw: raw.slice(0, 300), err: null };
  } catch (e) { return { status: 0, ct: '', json: null, raw: '', err: e.name === 'AbortError' ? 'waktu habis' : e.message }; }
  finally { clearTimeout(to); }
}
const serverWhy = (r) => (!r.json
  ? `tidak ada balasan JSON (status ${r.status || '-'}${r.err ? ', ' + r.err : ''}). Cek apakah folder api/ ikut ter-deploy di Vercel.`
  : r.json.ok ? 'ok' : `${r.json.reason || 'gagal'}${r.json.detail ? ' (' + r.json.detail + ')' : ''}`);
async function tikwmBrowser(link) {
  for (let i = 0; i < 2; i++) {
    const j = await (await fetch('https://www.tikwm.com/api/?url=' + encodeURIComponent(link) + '&hd=1')).json();
    if (j && j.code === 0 && j.data) {
      const ab = (p) => (!p ? '' : p.startsWith('/') ? 'https://www.tikwm.com' + p : p);
      return { audioUrl: ab(j.data.music || (j.data.music_info && j.data.music_info.play)), videoUrl: ab(j.data.play), title: j.data.title || '' };
    }
    await new Promise((r) => setTimeout(r, 1300));
  }
  throw new Error('layanan TikTok tidak merespons');
}

/* ================= Tema PSS Sleman (Super Elja) ================= */
const FONT_UI = "'Space Grotesk','Inter',system-ui,sans-serif";
const FONT_HEAD = "'Plus Jakarta Sans','Space Grotesk',system-ui,sans-serif";
const panel = 'rounded-2xl border border-[#14532D] bg-[#0D2418] p-3';
const inp = 'w-full rounded-xl border border-[#14532D] bg-[#06120B] px-3 py-2.5 text-white placeholder:text-emerald-200/40 outline-none focus:border-[#10B981]';
const btnA = 'rounded-xl bg-[#008744] hover:bg-[#10B981] text-white font-bold px-5 py-2.5 disabled:opacity-50 transition-colors';
const btnO = 'rounded-xl border-2 border-[#008744] text-emerald-50 hover:bg-[#008744]/25 font-bold px-4 py-2.5 transition-colors text-center';
const btnB = 'rounded-xl border border-[#14532D] bg-[#0D2418] hover:border-[#10B981] text-emerald-50 font-semibold px-4 py-2.5 transition-colors';
const gold = 'text-[#FACC15]';
const NAV = ['Semua', 'Alight Motion', 'CapCut'];
const HEAD = { 'Semua': 'Pilih preset JJ viral', 'Alight Motion': 'Preset gaya Alight Motion', 'CapCut': 'Template gaya CapCut' };
const FOTO = ['∞', '1', '2', '3', '4', '5', '5+'];
const FAQ = [
  ['Perlu instal CapCut atau Alight Motion?', 'Tidak. Semua diproses di browser, tanpa instal aplikasi tambahan.'],
  ['Link apa saja yang bisa dipakai?', 'Link video TikTok (musik dan video referensi diambil otomatis), link share Alight Motion bila file proyeknya terbuka, serta file .xml/.alightmotion yang kamu import. Link CapCut bersifat tertutup, jadi otomatis beralih ke mode Auto-Beat JJ.'],
  ['Perlu login?', 'Tidak perlu login dan tidak ada batas ekspor.'],
  ['Ada biaya atau paket premium?', 'Tidak ada. Semua fitur gratis dan hasil ekspor tanpa watermark.'],
  ['Fotoku diunggah ke server?', 'Tidak. Foto dan video dari galeri hanya diproses di perangkatmu. Server hanya dipakai untuk membaca link TikTok atau Alight Motion yang kamu tempel.'],
  ['Boleh tutup tab waktu ekspor?', 'Sebaiknya jangan. Ekspor berjalan real-time di tab ini, jadi biarkan tab terbuka dan layar menyala sampai selesai.'],
];
const Bolt = ({ size = 22 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
    <defs><linearGradient id="ejg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#34D399" /><stop offset="1" stopColor="#FACC15" /></linearGradient></defs>
    <path d="M13.5 1.5 4 13.5h6.2L9 22.5l10-13h-6.3z" fill="url(#ejg)" />
  </svg>
);

export default function App() {
  const [, up] = useReducer((x) => x + 1, 0);
  const cvRef = useRef(), pgRef = useRef(), gridRef = useRef();
  const [view, setView] = useState('home');
  const [tab, setTab] = useState('Semua');
  const [sub, setSub] = useState('Katalog Publik');
  const [q, setQ] = useState('');
  const [foto, setFoto] = useState('∞');
  const [saved, setSaved] = useState(() => lsGet(LS));
  const [liked, setLiked] = useState(() => lsGet(LL));
  const [faq, setFaq] = useState(-1);
  const [text, setText] = useState('');
  const [msg, setMsg] = useState('');
  const [em, setEm] = useState('');
  const [diag, setDiag] = useState('');
  const [playing, setPlaying] = useState(false);
  const [res, setRes] = useState('720');
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState(false);
  const [count, setCount] = useState(6);
  const [refUrl, setRefUrl] = useState('');
  const [adv, setAdv] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [jsonBox, setJsonBox] = useState('');

  useEffect(() => {
    R.ui = { setPlaying, setEm };
    if (!document.getElementById('eljajj-fonts')) {
      const l = document.createElement('link'); l.id = 'eljajj-fonts'; l.rel = 'stylesheet';
      l.href = 'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@600;800&family=Space+Grotesk:wght@400;500;700&display=swap';
      document.head.appendChild(l);
    }
    return () => stopPlay();
  }, []);
  useEffect(() => {
    if (view === 'editor') { R.cv = cvRef.current; R.pg = pgRef.current; applySize(720); frame(0); }
    else { stopPlay(); R.cv = null; R.pg = null; }
    window.scrollTo(0, 0);
  }, [view]);

  const redraw = () => { try { applySize(720); frame(0); } catch (e) {} up(); };
  const setP = (o, k, v) => { o[k] = v; plan(); redraw(); };
  const setAudioSrc = (src) => { if (S.audio) S.audio.pause(); const a = new Audio(src); a.preload = 'auto'; S.audio = a; R.src = null; };
  const beatSync = async (ab, label) => {
    try {
      const a = await analyze(ab); S.an = a; if (a.bpm) S.bpm = a.bpm; plan(); redraw();
      setMsg((m) => `${m}\nAuto-beat (${label}): ${a.bpm ? '~' + a.bpm + ' BPM, ' : ''}${a.onsets.length} hentakan bass. Durasi tiap foto dan efek mengikuti ketukan.`);
    } catch (e) { S.an = null; plan(); redraw(); setMsg((m) => `${m}\nAuto-beat gagal (${e.message}); ritme standar dipakai.`); }
  };
  const openEditor = () => { setEm(''); setJsonBox(''); setView('editor'); };
  const goHome = (t = 'Semua') => { stopPlay(); setTab(t); setView('home'); };
  const setSlotCount = (n) => {
    n = Math.max(1, Math.min(20, Math.round(+n) || 1));
    while (S.slots.length < n) S.slots.push(newSlot());
    while (S.slots.length > n) { const s = S.slots.pop(); if (s.url) URL.revokeObjectURL(s.url); }
    setCount(n); setPicker(false); plan(); redraw();
  };
  const toggleLike = (id) => { const n = liked.includes(id) ? liked.filter((x) => x !== id) : [...liked, id]; setLiked(n); lsSet(LL, n); };

  /* --- buka preset dari katalog --- */
  const openPreset = (t) => {
    const items = t.slots.map((x) => (typeof x === 'number' ? { dur: x } : { dur: 2, sec: x.sec, kf: x.kf }));
    build(items, t.texts || [], t.bpm, true);
    S.ratio = t.ratio; const c = catOf(t); S.style = c === 'CapCut' ? 'capcut' : c === 'Alight Motion' ? 'am' : 'auto';
    S.meta = { from: 'catalog', title: t.title };
    setPicker(false); setRefUrl('');
    setMsg(`"${t.title}": ${t.slots.length} foto (terkunci), ${(t.texts || []).length ? t.texts.length + ' teks' : 'tanpa teks'}, rasio ${t.ratio}. Ketuk kotak untuk memilih foto.${S.an ? '' : ' Tambahkan lagu agar durasi & efek mengikuti ketukan.'}`);
    openEditor(); redraw();
  };
  const autoFallback = (why, protectedLink = true) => {
    build(Array.from({ length: 6 }, () => ({ dur: 2 })), [], null, false); S.style = 'auto'; S.ratio = '9:16';
    setCount(6); setPicker(true); setRefUrl('');
    setMsg(`${why}\n${protectedLink ? 'Link tertutup proteksi server, otomatis beralih ke mode Auto-Beat JJ.' : 'Otomatis beralih ke mode Auto-Beat JJ.'} Editor dibuka dengan 6 slot foto (ubah jumlahnya di bawah). Pilih lagu dan foto: durasi & efek mengikuti ketukan.`);
    openEditor(); redraw();
  };
  function applyAM(raw, from, title) {
    let p;
    try { p = parseAM(raw); } catch (e) { return autoFallback(`Preset tidak bisa dibaca (${e.message}).`, false); }
    if (!p.media.length) return autoFallback(`Dibaca dari ${from}, tetapi tidak ada layer foto/video dengan sumber asli.`, false);
    build(p.media.map((m) => ({ dur: 2, sec: m.sec, kf: m.kf })), p.texts, p.bpm, true);
    S.style = 'am'; S.meta = { from: 'xml', title };
    setSaveName(title || 'Preset Saya'); setCount(p.media.length); setPicker(false); setRefUrl('');
    const nk = S.slots.filter((s) => s.kf).length, ts = S.slots.filter((s) => s.sec).length;
    setMsg(`Dibaca dari ${from}: ${p.media.length} foto/video (terkunci), ${p.texts.length ? p.texts.length + ' teks' : 'tanpa teks'}, durasi dibaca pada ${ts} klip, keyframe pada ${nk} klip.${nk ? '' : ' Keyframe tidak terbaca, jadi racikan efek otomatis dipakai.'}`);
    openEditor(); redraw();
  }
  const onFile = async (f) => {
    if (!f) return;
    try { applyAM(await extractProject(f), `file ${f.name}`, f.name.replace(/\.[^.]+$/, '')); }
    catch (e) { autoFallback(`File tidak bisa dibaca (${e.message}).`, false); }
  };
  async function loadAudio(url, serverOk) {
    let blob = null;
    if (serverOk) { try { const b = await tmo(fetch('/api/fetch-preset?proxy=' + encodeURIComponent(url)).then((r) => r.blob()), 25000); if (b.size && !b.type.includes('json')) blob = b; } catch (e) {} }
    if (!blob) { try { const b = await tmo(fetch(url).then((r) => r.blob()), 25000); if (b.size && !b.type.includes('json') && !b.type.includes('html')) blob = b; } catch (e) {} }
    if (blob) { setAudioSrc(URL.createObjectURL(blob)); redraw(); await beatSync(await blob.arrayBuffer(), 'musik TikTok'); }
    else { setAudioSrc(url); S.an = null; plan(); redraw(); setMsg((m) => `${m}\nMusik dimuat untuk preview, tetapi tidak bisa dianalisis/direkam. Unggah MP3 manual untuk auto-beat.`); }
  }
  async function applyTikTok(d, serverOk) {
    build([], [], null, false); S.style = 'auto'; S.ratio = '9:16'; setCount(6); setRefUrl(d.videoUrl || ''); setPicker(true);
    setMsg(`TikTok terbaca${d.title ? ': "' + d.title.slice(0, 60) + '"' : ''}. Link ini hanya berisi satu video jadi, bukan proyek berlapis: pilih jumlah foto, atau langsung pilih banyak foto dari galeri.`);
    openEditor(); redraw();
    if (d.audioUrl) await loadAudio(d.audioUrl, serverOk); else setMsg((m) => `${m}\nMusik tidak tersedia; pilih lagu dari perangkat.`);
  }
  async function diagnose() {
    setDiag('Memeriksa…');
    const test = 'https://www.tiktok.com/@tiktok/video/6718335390845095173', lines = [];
    const a = await callApi(test);
    lines.push(`1) Server /api/fetch-preset: status ${a.status || '-'}${a.err ? ' · ' + a.err : ''} · ${a.ct || 'tanpa content-type'}`);
    lines.push(a.json ? `   balasan: ${JSON.stringify(a.json).slice(0, 220)}` : `   isi: ${a.raw || '(kosong)'}`);
    try {
      const j = await tmo(fetch('https://www.tikwm.com/api/?url=' + encodeURIComponent(test) + '&hd=1').then((r) => r.json()), 15000);
      lines.push(`2) TikWM langsung dari browser: code ${j.code} ${j.msg || ''}`);
    } catch (e) { lines.push(`2) TikWM langsung dari browser: GAGAL (${e.message}); kemungkinan diblokir CORS/jaringan`); }
    setDiag(lines.join('\n'));
  }
  async function load() {
    const raw = text.trim(); if (!raw) { setMsg('Tempel link atau preset dulu.'); return; }
    if (/^\s*[<{]/.test(raw)) { applyAM(raw, 'teks yang ditempel', 'Preset Tempelan'); return; }
    const link = pickUrl(raw); if (!link) return autoFallback('Format tidak dikenali.', false);
    const kind = kindOf(link);
    setBusy(true); setMsg('Memproses link…');
    try {
      if (kind === 'capcut') { autoFallback('Link CapCut tertutup, tidak menyediakan file proyek.'); return; }
      if (kind === 'other') { autoFallback('Link ini tidak didukung (hanya TikTok, Alight Motion, atau CapCut).', false); return; }
      const resp = await callApi(link), j = resp.json, why = serverWhy(resp);
      if (kind === 'tiktok') {
        let d = j && j.ok && j.type === 'tiktok' ? j : null, browserErr = '';
        if (!d) { try { d = await tmo(tikwmBrowser(link), 20000); } catch (e) { browserErr = e.message; } }
        if (!d) { autoFallback(`TikTok gagal dibaca.\nServer: ${why}\nBrowser langsung: ${browserErr}`, false); return; }
        await applyTikTok(d, !!j);
      } else if (j && j.ok && j.type === 'am') applyAM(j.xmlText, 'link Alight Motion', 'Preset Alight Motion');
      else autoFallback(`Preset Alight Motion tidak bisa diunduh otomatis.\nServer: ${why}`);
    } catch (e) { autoFallback(`Terjadi kesalahan (${e.message}).`, false); }
    finally { setBusy(false); }
  }
  const onMusic = async (f) => { if (!f) return; setAudioSrc(URL.createObjectURL(f)); setMsg(`Musik: ${f.name}`); up(); await beatSync(await f.arrayBuffer(), f.name); };
  const setMedia = (s, f) => {
    if (!f) return;
    if (s.url) URL.revokeObjectURL(s.url);
    s.url = URL.createObjectURL(f); s.name = f.name; s.type = f.type.startsWith('video') ? 'v' : 'i';
    const el = s.type === 'v' ? document.createElement('video') : new Image();
    if (s.type === 'v') { el.muted = true; el.loop = true; el.playsInline = true; el.preload = 'auto'; }
    el.src = s.url; s.el = el; el.onload = el.onloadeddata = () => frame(0); up();
  };
  const fillMany = (files) => {
    files = [...files]; if (!files.length) return;
    if (!S.locked && files.length !== S.slots.length) setSlotCount(files.length);
    files.slice(0, S.slots.length).forEach((f, i) => setMedia(S.slots[i], f));
    if (files.length > S.slots.length) setMsg(`Preset punya ${S.slots.length} slot, jadi hanya ${S.slots.length} file pertama dipakai.`);
  };
  const dur = (i) => ((i < S.slots.length - 1 ? S.cuts[i + 1] : S.total) - S.cuts[i]).toFixed(1);

  /* --- preset saya --- */
  const copyJson = async (obj, note) => {
    const json = JSON.stringify(obj, null, 2); setJsonBox(json);
    try { await navigator.clipboard.writeText(json); setEm(`JSON tersalin. ${note}`); } catch (e) { setEm(`Salin manual dari kotak di bawah. ${note}`); }
  };
  const saveToCatalog = () => {
    const p = makePreset(saveName.trim());
    const next = [p, ...saved]; setSaved(next);
    setEm(lsSet(LS, next) ? `"${p.title}" tersimpan ke Preset Saya (di HP ini).` : 'Penyimpanan penuh/diblokir browser; gunakan "Salin JSON Katalog".');
    S.meta = { from: 'saved', title: p.title }; up();
  };
  const delSaved = (id) => { const next = saved.filter((x) => x.id !== id); setSaved(next); lsSet(LS, next); };

  /* ================= Navbar ================= */
  const Nav = (
    <header className="sticky top-0 z-30 border-b border-[#14532D] bg-[#06120B]/90 backdrop-blur pt-[env(safe-area-inset-top)]">
      <div className="max-w-6xl mx-auto px-4 py-2.5 flex flex-wrap items-center gap-x-4 gap-y-2 sm:flex-nowrap">
        <button className="flex items-center gap-2 text-white" style={{ fontFamily: FONT_HEAD }} onClick={() => goHome('Semua')}>
          <span className="grid place-items-center h-9 w-9 rounded-xl border border-[#14532D] bg-[#0D2418]"><Bolt /></span>
          <span className="font-extrabold text-lg leading-none">Elja<span className={gold}>JJ</span> Studio</span>
        </button>
        <nav className="order-last sm:order-none w-full sm:w-auto sm:flex-1 flex justify-center">
          <div className="flex gap-1 rounded-full border border-[#14532D] bg-[#0D2418] p-1 overflow-x-auto max-w-full">
            {[...NAV, 'Cara Pakai'].map((n) => {
              const active = n === 'Cara Pakai' ? view === 'howto' : view === 'home' && tab === n;
              return (
                <button key={n} onClick={() => (n === 'Cara Pakai' ? (stopPlay(), setView('howto')) : goHome(n))}
                  className={'whitespace-nowrap rounded-full px-4 py-1.5 text-sm font-semibold transition-colors ' + (active ? 'bg-[#008744] text-white' : 'text-emerald-100/70 hover:text-white')}>{n}</button>
              );
            })}
          </div>
        </nav>
        <span className="hidden sm:block w-[148px]" aria-hidden="true" />
      </div>
    </header>
  );
  const shell = (children) => (
    <div className="min-h-screen bg-[#06120B] text-emerald-50 pb-[env(safe-area-inset-bottom)]" style={{ fontFamily: FONT_UI, colorScheme: 'dark' }}>{Nav}{children}</div>
  );

  /* ================= Cara Pakai ================= */
  if (view === 'howto') {
    const steps = [
      ['Pilih atau Import Preset', 'Ketuk kartu di katalog, tempel link TikTok / Alight Motion, atau import file .xml / .alightmotion. Jumlah foto dan teks mengikuti isi preset.'],
      ['Masukkan Fotomu', 'Ketuk kotak slot untuk memilih foto/video, atau pilih banyak sekaligus dari galeri. Tambahkan lagu agar potongan dan efek mengikuti ketukan bass.'],
      ['Ekspor MP4 Gratis Tanpa Watermark', 'Ketuk Ekspor MP4, pilih 720p, 1080p, atau Ukuran Asli, lalu tunggu sampai selesai. Hasilnya tersimpan di perangkatmu.'],
    ];
    return shell(
      <main className="max-w-5xl mx-auto px-4 py-10">
        <h1 className="text-4xl font-extrabold" style={{ fontFamily: FONT_HEAD }}>Cara <span className={gold}>Pakai</span></h1>
        <p className="text-emerald-100/60 mt-2 mb-8">Tiga langkah, tanpa instal aplikasi.</p>
        <div className="grid md:grid-cols-3 gap-3 mb-10">
          {steps.map(([t, d], i) => (
            <div key={t} className={panel + ' !p-5'}>
              <span className="grid place-items-center h-9 w-9 rounded-full bg-[#008744] text-white font-bold mb-3">{i + 1}</span>
              <h3 className="font-bold text-lg" style={{ fontFamily: FONT_HEAD }}>{t}</h3>
              <p className="text-sm text-emerald-100/65 mt-1.5">{d}</p>
            </div>
          ))}
        </div>
        <h2 className="text-3xl font-extrabold mb-3" style={{ fontFamily: FONT_HEAD }}>Pertanyaan Umum</h2>
        <div className={panel + ' !p-0 overflow-hidden'}>
          {FAQ.map(([qq, a], i) => (
            <div key={qq} className={i ? 'border-t border-[#14532D]' : ''}>
              <button className="w-full flex justify-between items-center gap-3 px-4 py-4 text-left font-bold" onClick={() => setFaq(faq === i ? -1 : i)}>{qq}<span className={'text-xl ' + gold}>{faq === i ? '−' : '+'}</span></button>
              {faq === i && <p className="px-4 pb-4 text-sm text-emerald-100/65">{a}</p>}
            </div>
          ))}
        </div>
        <div className="text-center mt-10"><button className={btnA + ' !px-8 !py-3'} onClick={() => goHome('Semua')}>Cari Template</button></div>
      </main>
    );
  }

  /* ================= Beranda ================= */
  if (view === 'home') {
    const all = [...saved.map((s) => ({ ...s, saved: true })), ...TEMPLATES.map((t) => ({ ...t, saved: false }))];
    const base = sub === 'Preset Saya' ? all.filter((t) => t.saved) : sub === 'Favorit' ? all.filter((t) => liked.includes(t.id)) : all.filter((t) => !t.saved);
    const ql = q.trim().toLowerCase();
    const list = base.filter((t) => {
      const n = t.slots.length;
      const okFoto = foto === '∞' || (foto === '5+' ? n > 5 : n === +foto);
      return (tab === 'Semua' || catOf(t) === tab) && okFoto && (!ql || `${t.title} ${t.desc || ''} ${t.ratio}`.toLowerCase().includes(ql));
    });
    return shell(
      <main>
        <section className="text-center px-4 pt-12 pb-8" style={{ background: 'radial-gradient(ellipse at 50% 0%, rgba(16,185,129,.22), transparent 62%)' }}>
          <p className={'inline-block rounded-full border border-[#14532D] bg-[#0D2418] px-3 py-1 text-xs font-bold tracking-wide mb-4 ' + gold}>⚡ GRATIS · TANPA WATERMARK · TANPA LOGIN</p>
          <h1 className="text-4xl sm:text-6xl font-extrabold leading-[1.08] tracking-tight" style={{ fontFamily: FONT_HEAD }}>
            Bikin <span className="bg-gradient-to-r from-[#34D399] to-[#FACC15] bg-clip-text text-transparent">Video JJ Viral</span><br />dengan Fotomu Sendiri
          </h1>
          <div className="max-w-xl mx-auto mt-8 text-left">
            <input className={inp + ' !py-3.5'} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && !busy && load()} placeholder="Tempel link TikTok, CapCut, atau Alight Motion..." />
            <div className="grid grid-cols-2 gap-2 mt-2">
              <button className={btnA + ' !py-3'} disabled={busy} onClick={load}>{busy ? 'Memproses…' : 'Buat Template Sekarang'}</button>
              <label className={btnO + ' cursor-pointer !py-3 flex items-center justify-center'}>Import File .XML / .alightmotion
                <input className="hidden" type="file" accept=".xml,.alightmotion,text/xml,application/xml,application/zip" onChange={(e) => { onFile(e.target.files[0]); e.target.value = ''; }} /></label>
            </div>
            {msg && <p className="text-sm text-emerald-100/70 mt-3 whitespace-pre-wrap">{msg}</p>}
            <div className="flex items-center justify-between mt-3 text-xs text-emerald-100/50">
              <span>Bisa dari link TikTok atau Alight Motion. Link CapCut yang tertutup memakai mode Auto-Beat.</span>
              <button className="underline underline-offset-2 hover:text-white ml-3 shrink-0" onClick={diagnose}>Cek koneksi</button>
            </div>
            {diag && <pre className="mt-3 whitespace-pre-wrap rounded-xl border border-[#14532D] bg-[#0D2418] p-3 text-xs text-emerald-100/80">{diag}</pre>}
          </div>
          <button className="mt-6 text-sm text-emerald-100/70 hover:text-white" onClick={() => gridRef.current && gridRef.current.scrollIntoView({ behavior: 'smooth' })}>Belum punya link? Pilih preset yang sudah ada ↓</button>
        </section>

        <section className="max-w-6xl mx-auto px-4 pt-4" ref={gridRef}>
          <h2 className="text-2xl font-extrabold" style={{ fontFamily: FONT_HEAD }}>{HEAD[tab]}</h2>
          <p className="text-emerald-100/60 text-sm mt-1 mb-4">Pilih kartu, ganti dengan fotomu sendiri, lalu simpan jadi MP4.</p>
          <div className="flex gap-5 text-sm font-bold mb-3 border-b border-[#14532D]">
            {['Katalog Publik', 'Preset Saya', 'Favorit'].map((s) => (
              <button key={s} onClick={() => setSub(s)} className={'pb-2.5 -mb-px border-b-2 ' + (sub === s ? 'text-white border-[#FACC15]' : 'text-emerald-100/60 border-transparent hover:text-white')}>
                {s}{s === 'Preset Saya' && saved.length ? ` (${saved.length})` : ''}{s === 'Favorit' && liked.length ? ` (${liked.length})` : ''}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2 mb-4">
            <input className={inp + ' !w-full sm:!w-64'} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cari preset…" />
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-emerald-100/50 mr-1">🖼 Jumlah foto</span>
              {FOTO.map((f) => (
                <button key={f} onClick={() => setFoto(f)} className={'rounded-lg px-2.5 py-1.5 text-sm font-bold min-w-[2.25rem] transition-colors ' + (foto === f ? 'bg-[#FACC15] text-black' : 'border border-[#14532D] bg-[#0D2418] text-emerald-100/80 hover:border-[#10B981]')}>{f === '∞' ? 'Semua (∞)' : f}</button>
              ))}
            </div>
          </div>

          {!list.length && (
            <p className="text-sm text-emerald-100/50 py-10 text-center">
              {sub === 'Preset Saya' && !saved.length ? 'Belum ada preset tersimpan. Import file XML/.alightmotion lalu ketuk "Simpan ke Preset Saya".' : sub === 'Favorit' && !liked.length ? 'Belum ada favorit. Ketuk ♡ pada kartu.' : 'Tidak ada preset yang cocok.'}
            </p>
          )}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 pb-6">
            {list.map((t) => (
              <div key={t.id}>
                <div className="relative rounded-2xl overflow-hidden border-2 border-[#14532D] hover:border-[#10B981] transition-colors" style={{ aspectRatio: '9/16', background: `linear-gradient(160deg,hsl(${t.hue},55%,30%),#06120B 85%)` }}>
                  <button className="absolute inset-0 w-full" onClick={() => openPreset(t)} aria-label={`Buka ${t.title}`}>
                    <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 mx-auto flex items-end gap-0.5 p-1 rounded-lg bg-black/25" style={{ width: t.ratio === '1:1' ? '92%' : '70%', aspectRatio: t.ratio === '1:1' ? '1/1' : '9/16' }}>
                      {t.slots.map((x, i) => { const w = typeof x === 'number' ? x : (x.sec || 2) * (t.bpm / 60); return <i key={i} className="flex-1 bg-white/70 rounded-sm" style={{ height: `${15 + Math.min(w, 6) * 12}%` }} />; })}
                    </div>
                  </button>
                  <span className="pointer-events-none absolute top-2 left-2 rounded-lg bg-black/70 px-2 py-1 text-xs font-bold">🖼 {t.slots.length}</span>
                  <span className={'pointer-events-none absolute top-2 right-2 rounded-lg bg-black/70 px-2 py-1 text-xs font-bold ' + gold}>{fmt(durOf(t))}</span>
                  <span className="pointer-events-none absolute bottom-2 left-2 rounded-md bg-black/60 px-1.5 py-0.5 text-[10px] font-bold">{t.ratio} · {(t.texts || []).length ? 'ada teks' : 'tanpa teks'}</span>
                  <button className={'absolute bottom-1.5 right-2 text-2xl leading-none drop-shadow ' + (liked.includes(t.id) ? gold : 'text-white/80')} onClick={() => toggleLike(t.id)} aria-label="Suka">{liked.includes(t.id) ? '♥' : '♡'}</button>
                </div>
                <div className="flex items-center justify-between gap-2 mt-2 px-0.5">
                  <b className="text-sm truncate">{t.title}</b>
                  {t.saved && <button className="text-xs text-emerald-100/50 hover:text-white shrink-0" onClick={() => delSaved(t.id)}>Hapus</button>}
                </div>
              </div>
            ))}
          </div>
          {sub === 'Preset Saya' && saved.length > 0 && (
            <div className="pb-10">
              <button className={btnB + ' text-sm'} onClick={() => copyJson(saved.map(({ saved: _s, ...r }) => r), 'Tempel sebagai isi array di src/templates.json.')}>Salin JSON semua preset saya</button>
              {em && <p className="text-xs text-emerald-100/60 mt-2">{em}</p>}
              {jsonBox && <textarea readOnly className={inp + ' mt-2 font-mono text-xs'} rows={6} value={jsonBox} onFocus={(e) => e.target.select()} />}
            </div>
          )}
        </section>
      </main>
    );
  }

  /* ================= Editor ================= */
  return shell(
    <main className="max-w-5xl mx-auto px-4 py-4">
      <div className="flex items-center justify-between gap-2 mb-3">
        <button className={btnB + ' !py-2'} onClick={() => goHome(tab)}>← Beranda</button>
        <b className="truncate" style={{ fontFamily: FONT_HEAD }}>{(S.meta && S.meta.title) || 'Editor'}</b>
        <button className={btnB + ' !py-2 text-sm'} onClick={() => setAdv((a) => !a)}>{adv ? 'Tutup' : 'Lanjutan'}</button>
      </div>
      {msg && <p className="text-sm text-emerald-100/70 mb-3 whitespace-pre-wrap">{msg}</p>}
      {picker && !S.locked && (
        <div className={panel + ' mb-3'}>
          <p className="text-sm mb-2">Berapa foto/video yang ingin dipakai? (1–20)</p>
          <div className="flex gap-2">
            <input className={inp} type="number" min={1} max={20} value={count} onChange={(e) => setCount(e.target.value)} />
            <button className={btnA} onClick={() => setSlotCount(count)}>Terapkan</button>
          </div>
        </div>
      )}

      <div className="grid gap-3 md:grid-cols-[340px_1fr]">
        <div className={panel}>
          <canvas ref={cvRef} width={720} height={1280} className="w-full max-w-[340px] mx-auto block bg-black rounded-xl" style={{ aspectRatio: S.ratio === '1:1' ? '1/1' : '9/16' }} />
          <div className="flex gap-2 mt-3">
            <button className={btnA + ' flex-1'} onClick={() => (R.playing ? stopPlay() : startPlay())}>{playing ? '⏸ Jeda' : '▶ Putar'}</button>
            <button className={btnB} onClick={() => { stopPlay(); frame(0); if (R.pg) R.pg.style.width = '0'; }}>⏹</button>
          </div>
          <div className="h-1.5 bg-[#06120B] rounded mt-3 overflow-hidden"><i ref={pgRef} className="block h-full w-0 bg-[#FACC15]" /></div>
          <div className="flex gap-2 mt-3">
            <select className={inp} value={res} onChange={(e) => setRes(e.target.value)}>
              <option value="720">720p</option><option value="1080">1080p</option><option value="orig">Ukuran Asli</option>
            </select>
            <button className={btnA + ' whitespace-nowrap'} onClick={() => startExport(res === 'orig' ? 'orig' : +res)}>⬇ Ekspor MP4</button>
          </div>
          {em && <p className="text-xs text-emerald-100/60 mt-2">{em}</p>}
          {refUrl && (
            <div className="mt-3">
              <p className="text-xs text-emerald-100/50 mb-1">Video referensi (tanpa watermark)</p>
              <video src={refUrl} controls playsInline className="w-full max-w-[340px] mx-auto rounded-xl bg-black" />
            </div>
          )}
        </div>

        <div className="grid gap-3 content-start">
          <div className={panel}>
            <h2 className="text-xs uppercase tracking-wider text-emerald-100/50 mb-2">Lagu</h2>
            <label className="block text-sm">Pilih lagu dari galeri (beat dideteksi otomatis)
              <input className={inp + ' mt-1'} type="file" accept="audio/*,video/*" onChange={(e) => onMusic(e.target.files[0])} /></label>
            <p className="text-xs text-emerald-100/50 mt-1">{S.an ? `Terdeteksi${S.an.bpm ? ' ~' + S.an.bpm + ' BPM' : ''}, ${S.an.onsets.length} hentakan bass.` : 'Tanpa lagu, ritme standar dipakai.'}</p>
          </div>

          <div className={panel}>
            <h2 className="text-xs uppercase tracking-wider text-emerald-100/50 mb-2">Ketuk kotak untuk memilih foto ({S.slots.length}{S.locked ? ' · terkunci sesuai preset' : ''}{S.texts.length ? ` · ${S.texts.length} teks` : ' · tanpa teks'})</h2>
            {S.slots.length > 0 && (
              <label className={btnA + ' block text-center cursor-pointer mb-2'}>Pilih banyak foto sekaligus
                <input className="hidden" type="file" multiple accept="image/*,video/*" onChange={(e) => { fillMany(e.target.files); e.target.value = ''; }} /></label>
            )}
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
              {S.slots.map((s, i) => (
                <label key={i} className="relative block rounded-xl overflow-hidden border-2 border-dashed border-[#14532D] hover:border-[#10B981] cursor-pointer bg-[#06120B]" style={{ aspectRatio: S.ratio === '1:1' ? '1/1' : '9/16' }}>
                  {s.url && (s.type === 'v' ? <video src={s.url} muted playsInline preload="metadata" className="absolute inset-0 w-full h-full object-cover" /> : <img src={s.url} alt="" className="absolute inset-0 w-full h-full object-cover" />)}
                  <span className="absolute top-1 left-1 text-xs font-bold bg-black/70 text-white rounded px-1.5">{i + 1}</span>
                  <span className={'absolute bottom-1 right-1 text-xs bg-black/70 rounded px-1.5 ' + gold}>{dur(i)} dtk</span>
                  {!s.url && <span className="absolute inset-0 flex items-center justify-center text-2xl text-emerald-200/40">＋</span>}
                  <input className="hidden" type="file" accept="image/*,video/*" onChange={(e) => setMedia(s, e.target.files[0])} />
                </label>
              ))}
            </div>
          </div>

          {S.meta && S.meta.from === 'xml' && (
            <div className={panel}>
              <h2 className="text-xs uppercase tracking-wider text-emerald-100/50 mb-2">Preset Saya</h2>
              <input className={inp} value={saveName} onChange={(e) => setSaveName(e.target.value)} placeholder="Nama preset" />
              <div className="flex flex-wrap gap-2 mt-2">
                <button className={btnA + ' flex-1'} onClick={saveToCatalog}>Simpan ke Preset Saya</button>
                <button className={btnO} onClick={() => copyJson(makePreset(saveName.trim()), 'Tambahkan objek ini ke array di src/templates.json (GitHub) agar muncul untuk semua pengguna.')}>Salin JSON Katalog</button>
              </div>
              {jsonBox && <textarea readOnly className={inp + ' mt-2 font-mono text-xs'} rows={6} value={jsonBox} onFocus={(e) => e.target.select()} />}
            </div>
          )}

          {adv && (
            <div className={panel}>
              <h2 className="text-xs uppercase tracking-wider text-emerald-100/50 mb-2">Mode Lanjutan</h2>
              <div className="grid grid-cols-2 gap-2">
                <label className="text-sm">Gaya efek
                  <select className={inp} value={S.style} onChange={(e) => setP(S, 'style', e.target.value)}>
                    <option value="auto">Otomatis (variasi)</option><option value="am">Alight Motion</option><option value="capcut">CapCut</option><option value="mix">Campuran</option>
                  </select></label>
                <label className="text-sm">BPM<input className={inp} type="number" min={60} max={220} value={S.bpm} onChange={(e) => setP(S, 'bpm', Math.max(60, +e.target.value || 128))} /></label>
                <label className="text-sm">Rasio
                  <select className={inp} value={S.ratio} onChange={(e) => setP(S, 'ratio', e.target.value)}><option value="9:16">9:16</option><option value="1:1">1:1</option></select></label>
                <label className="text-sm">Intensitas<input className="w-full mt-3 accent-[#10B981]" type="range" min={0} max={1.2} step={0.1} value={S.int} onChange={(e) => setP(S, 'int', +e.target.value)} /></label>
              </div>
              {S.texts.length > 0 && <h3 className="text-xs uppercase tracking-wider text-emerald-100/50 mt-4 mb-2">Teks dari preset</h3>}
              {S.texts.map((x, i) => (
                <div key={i} className="flex gap-2 mb-2">
                  <input className={inp} value={x.t} onChange={(e) => setP(x, 't', e.target.value)} />
                  <input className="h-11 w-12 rounded-lg bg-transparent" type="color" value={x.color} onChange={(e) => setP(x, 'color', e.target.value)} />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
