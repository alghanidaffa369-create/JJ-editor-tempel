import React, { useRef, useState, useEffect, useReducer } from 'react';
import JSZip from 'jszip';
import TEMPLATES from './templates.json';

/* ================= State ================= */
const S = { bpm: 128, slots: [], texts: [], audio: null, an: null, hits: null, cuts: [], total: 0, int: 1, fx: 'mix', ratio: '9:16', locked: false };
const R = { playing: false, t0: 0, raf: 0, rec: null, last: -1, acx: null, dest: null, src: null, chunks: [], mime: '', cv: null, pg: null, ui: {} };
const newSlot = (dur = 2) => ({ dur, sec: null, fx: null, kf: null, url: null, type: null, el: null, name: '' });
const newText = (t = 'TEKS BARU', y = 50) => ({ t, font: 'Impact', color: '#ffffff', size: 64, x: 50, y, span: null, kf: null });
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const sizeOf = (ratio, h) => { const W = h === 1080 ? 1080 : 720; return [W, ratio === '1:1' ? W : Math.round(W * 16 / 9)]; };
function applySize(h = 720) { const [W, H] = sizeOf(S.ratio, h); R.cv.width = W; R.cv.height = H; }

/* ================= Auto-beat (Web Audio) ================= */
async function analyze(arrayBuf) {
  const ac = new (window.AudioContext || window.webkitAudioContext)();
  const ab = await ac.decodeAudioData(arrayBuf.slice(0)); ac.close();
  const sr = 22050, dur = Math.min(ab.duration, 60);
  const off = new OfflineAudioContext(1, Math.ceil(dur * sr), sr);
  const src = off.createBufferSource(); src.buffer = ab;
  const lp = off.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 150; // fokus pada bass/kick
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
    if (S.an && S.an.onsets.length) { // tempel potongan ke hentakan bass terdekat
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
function detect(v) {
  v = v.trim();
  if (/^<|^[\[{]/.test(v)) return 'raw';
  if (/tiktok\.com/i.test(v)) return 'tiktok';
  if (/capcut/i.test(v)) return 'capcut';
  if (/alight/i.test(v)) return 'alight';
  if (/^https?:\/\//i.test(v)) return 'link';
  return 'unknown';
}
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
/* Keyframe scale/rotation/alpha -> waktu dinormalisasi 0..1 sepanjang layer */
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
  raw = raw.trim();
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
async function extractProject(file) {
  const buf = await file.arrayBuffer(), u = new Uint8Array(buf);
  if (u[0] === 0x50 && u[1] === 0x4b) {
    const z = await JSZip.loadAsync(buf);
    const names = Object.keys(z.files).filter((n) => !z.files[n].dir);
    const pick = names.find((n) => /\.xml$/i.test(n)) || names.find((n) => /project|\.json$/i.test(n));
    if (!pick) throw new Error('arsip tidak berisi file proyek');
    return z.file(pick).async('string');
  }
  return new TextDecoder().decode(u);
}
function build(items, texts, bpm, locked) {
  S.slots = items.map((m) => Object.assign(newSlot(m.dur || 2), { sec: m.sec ?? null, kf: m.kf || null }));
  S.texts = texts.slice(0, 20).map((x, i) => Object.assign(newText(x.t, 20 + i * 12), { span: x.span || null, kf: x.kf || null }));
  if (bpm && !S.an) S.bpm = bpm;
  S.locked = locked; plan();
}

/* ================= Render ================= */
const ease = (x) => 1 - Math.pow(1 - clamp(x), 3);
const evalT = (a, u, def) => {
  if (!a || !a.length) return def;
  if (u <= a[0].t) return a[0].v;
  for (let i = 1; i < a.length; i++) if (u <= a[i].t) { const p = a[i - 1], q = a[i], k = (u - p.t) / Math.max(1e-6, q.t - p.t); return p.v + (q.v - p.v) * k; }
  return a[a.length - 1].v;
};
function cover(cx, el, w, h, W, H) { const r = Math.max(W / w, H / h), dw = w * r, dh = h * r; cx.drawImage(el, (W - dw) / 2, (H - dh) / 2, dw, dh); }
function drawMedia(cx, s, W, H, idx, play) {
  if (s.el) {
    if (s.type === 'v') {
      if (play && idx !== R.last) { S.slots.forEach((o) => o.type === 'v' && o.el && o.el.pause()); try { s.el.currentTime = 0; s.el.play(); } catch (e) {} }
      if (s.el.videoWidth) cover(cx, s.el, s.el.videoWidth, s.el.videoHeight, W, H);
    } else if (s.el.naturalWidth) cover(cx, s.el, s.el.naturalWidth, s.el.naturalHeight, W, H);
    return;
  }
  const g = cx.createLinearGradient(0, 0, W, H), h = (idx * 57) % 360;
  g.addColorStop(0, `hsl(${h},70%,40%)`); g.addColorStop(1, `hsl(${h + 60},70%,20%)`);
  cx.fillStyle = g; cx.fillRect(0, 0, W, H);
  cx.fillStyle = 'rgba(255,255,255,.55)'; cx.font = `${W / 9}px system-ui`; cx.textAlign = 'center'; cx.textBaseline = 'middle'; cx.fillText('Foto ' + (idx + 1), W / 2, H / 2);
}
function frame(t) {
  const cv = R.cv; if (!cv) return;
  const cx = cv.getContext('2d'), W = cv.width, H = cv.height, sc = W / 720;
  cx.setTransform(1, 0, 0, 1, 0, 0); cx.globalAlpha = 1; cx.fillStyle = '#000'; cx.fillRect(0, 0, W, H);
  const n = S.slots.length;
  if (!n) { cx.fillStyle = 'rgba(255,255,255,.5)'; cx.font = `${34 * sc}px system-ui`; cx.textAlign = 'center'; cx.textBaseline = 'middle'; cx.fillText('Pilih template atau tempel link', W / 2, H / 2); return; }
  let idx = 0; for (let i = 0; i < n; i++) if (S.cuts[i] <= t) idx = i;
  const s = S.slots[idx], end = idx < n - 1 ? S.cuts[idx + 1] : S.total, lt = t - S.cuts[idx], u = clamp(lt / Math.max(0.01, end - S.cuts[idx]));
  const { dt, i: hi } = hitInfo(t), pulse = Math.exp(-dt * 9) * S.int;
  const fx = s.fx || S.fx, kf = s.kf;
  const uz = !kf && (fx === 'mix' || fx === 'zoom'), us = !kf && (fx === 'mix' || fx === 'shake'), uf = fx === 'mix' || fx === 'flash';
  const z = evalT(kf && kf.scale, u, 1) * (1 + (uz ? 0.12 * pulse : 0));
  const rot = evalT(kf && kf.rotation, u, 0) * Math.PI / 180 + (us ? (Math.random() - 0.5) * 0.02 * pulse : 0);
  const al = clamp(evalT(kf && kf.alpha, u, 1));
  const sx = us ? (Math.random() - 0.5) * 28 * pulse * sc : 0, sy = us ? (Math.random() - 0.5) * 28 * pulse * sc : 0;
  const slide = idx > 0 && lt < 0.2 ? 1 - ease(lt / 0.2) : 0; // transisi slide di tiap pergantian foto
  if (slide > 0) drawMedia(cx, S.slots[idx - 1], W, H, idx - 1, false);
  cx.save(); cx.globalAlpha = al; cx.translate(W / 2 + sx + slide * W * 0.6, H / 2 + sy); cx.scale(z, z); cx.rotate(rot); cx.translate(-W / 2, -H / 2);
  drawMedia(cx, s, W, H, idx, true); cx.restore(); R.last = idx;
  if (uf) {
    let a = lt < 0.12 ? 0.5 * (1 - lt / 0.12) : 0;
    if (hi >= 0 && hi % 4 === 0) a = Math.max(a, 0.35 * pulse);
    if (a > 0.01) { cx.fillStyle = `rgba(255,255,255,${Math.min(a, 0.7)})`; cx.fillRect(0, 0, W, H); }
  }
  const fr = t / S.total;
  S.texts.forEach((x) => {
    if (x.span && (fr < x.span[0] || fr > x.span[1])) return;
    const uu = x.span ? (fr - x.span[0]) / Math.max(1e-6, x.span[1] - x.span[0]) : 0;
    cx.save(); cx.globalAlpha = clamp(evalT(x.kf && x.kf.alpha, uu, 1));
    cx.translate(x.x / 100 * W, x.y / 100 * H); cx.rotate(evalT(x.kf && x.kf.rotation, uu, 0) * Math.PI / 180);
    const ts = evalT(x.kf && x.kf.scale, uu, 1); cx.scale(ts, ts);
    cx.font = `${x.size * sc}px "${x.font}",Impact,sans-serif`; cx.textAlign = 'center'; cx.textBaseline = 'middle';
    cx.lineWidth = 6 * sc; cx.strokeStyle = 'rgba(0,0,0,.85)'; cx.lineJoin = 'round';
    cx.strokeText(x.t, 0, 0, W * 0.95); cx.fillStyle = x.color; cx.fillText(x.t, 0, 0, W * 0.95); cx.restore();
  });
  if (R.pg) R.pg.style.width = clamp(t / S.total) * 100 + '%';
}
function loop() {
  if (!R.playing) return;
  const t = (performance.now() - R.t0) / 1000;
  if (t >= S.total) { const wasRec = !!R.rec; stopPlay(); if (wasRec) finishRec(); return; }
  frame(t); R.raf = requestAnimationFrame(loop);
}
function startPlay() {
  if (!S.slots.length) { R.ui.setEm('Pilih template atau tempel link dulu.'); return; }
  stopPlay(); R.last = -1; R.playing = true; R.t0 = performance.now(); R.ui.setPlaying(true);
  if (S.audio) { S.audio.currentTime = 0; S.audio.play().catch(() => {}); }
  loop();
}
function stopPlay() {
  R.playing = false; cancelAnimationFrame(R.raf); if (S.audio) S.audio.pause();
  S.slots.forEach((o) => o.type === 'v' && o.el && o.el.pause()); R.ui.setPlaying && R.ui.setPlaying(false);
}

/* ================= Export MP4 ================= */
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
function startExport(h) {
  if (!S.slots.length) { R.ui.setEm('Pilih template atau tempel link dulu.'); return; }
  if (!window.MediaRecorder) { R.ui.setEm('Browser tidak mendukung perekaman. Gunakan Chrome/Edge/Firefox terbaru.'); return; }
  applySize(h);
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
  R.rec = new MediaRecorder(st, { mimeType: R.mime || undefined, videoBitsPerSecond: h === 1080 ? 10e6 : 6e6 });
  R.rec.ondataavailable = (e) => e.data.size && R.chunks.push(e.data);
  R.rec.start(250); R.ui.setEm('Merender real-time… jangan tutup atau pindah tab.');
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

/* ================= UI ================= */
const card = 'rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-3 mb-3';
const inp = 'w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-2 py-2';
const btn = 'rounded-xl bg-violet-600 hover:bg-violet-500 disabled:opacity-50 text-white font-semibold px-4 py-2';
const btn2 = 'rounded-xl bg-zinc-200 dark:bg-zinc-800 font-semibold px-3 py-2';
const H2 = ({ children }) => <h2 className="text-xs uppercase tracking-wider text-zinc-500 mb-2">{children}</h2>;
const FONTS = ['Impact', 'Arial Black', 'Georgia', 'Courier New', 'Comic Sans MS', 'system-ui'];

export default function App() {
  const [, up] = useReducer((x) => x + 1, 0);
  const cvRef = useRef(), pgRef = useRef();
  const [text, setText] = useState('');
  const [msg, setMsg] = useState('Pilih template di bawah, atau tempel link/preset.');
  const [em, setEm] = useState('');
  const [playing, setPlaying] = useState(false);
  const [res, setRes] = useState('720');
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState(false);
  const [count, setCount] = useState(6);
  const [refUrl, setRefUrl] = useState('');
  const [adv, setAdv] = useState(false);

  useEffect(() => { R.cv = cvRef.current; R.pg = pgRef.current; R.ui = { setPlaying, setEm }; applySize(720); frame(0); return () => stopPlay(); }, []);

  const redraw = () => { applySize(720); frame(0); up(); };
  const setP = (o, k, v) => { o[k] = v; plan(); redraw(); }; // ubah lalu hitung ulang timeline
  const setAudioSrc = (src) => { if (S.audio) S.audio.pause(); const a = new Audio(src); a.preload = 'auto'; S.audio = a; R.src = null; };
  const beatSync = async (ab, label) => {
    try {
      const a = await analyze(ab); S.an = a; if (a.bpm) S.bpm = a.bpm; plan(); redraw();
      setMsg((m) => `${m}\nAuto-beat (${label}): ${a.bpm ? '~' + a.bpm + ' BPM, ' : ''}${a.onsets.length} hentakan bass terdeteksi. Durasi tiap foto dan efek mengikuti ketukan.`);
    } catch (e) { S.an = null; plan(); redraw(); setMsg((m) => `${m}\nAuto-beat gagal (${e.message}); memakai ritme standar.`); }
  };
  const setSlotCount = (n) => {
    n = Math.max(1, Math.min(20, Math.round(+n) || 1));
    while (S.slots.length < n) S.slots.push(newSlot());
    while (S.slots.length > n) { const s = S.slots.pop(); if (s.url) URL.revokeObjectURL(s.url); }
    setCount(n); setPicker(false); plan(); redraw();
  };
  const applyTemplate = (t) => {
    build(t.slots.map((d) => ({ dur: d })), [], t.bpm, true); S.fx = 'mix'; S.ratio = t.ratio; setPicker(false); setRefUrl('');
    setMsg(`Template "${t.title}": ${t.slots.length} slot (terkunci), rasio ${t.ratio}. Tinggal pilih foto dari galeri.${S.an ? '' : ' Tambahkan musik agar durasi & efek mengikuti ketukan lagu.'}`);
    redraw();
  };
  const fail = (why) => { setMsg(`${why}\nTidak masalah: pilih template dari katalog, atau tentukan sendiri jumlah foto lalu pakai musik dari link TikTok atau file MP3.`); setPicker(true); up(); };

  function applyAM(raw, from) {
    try {
      const p = parseAM(raw);
      build(p.media.map((m) => ({ dur: 2, sec: m.sec, kf: m.kf })), p.texts, p.bpm, p.media.length > 0);
      setCount(p.media.length || 6); setPicker(!p.media.length); setRefUrl('');
      const nk = S.slots.filter((s) => s.kf).length;
      setMsg(p.media.length
        ? `Dibaca dari ${from}: ${p.media.length} slot media (terkunci), ${p.texts.length} teks. Durasi dari inTime/outTime; keyframe scale/rotation/alpha terbaca pada ${nk} slot.${nk ? '' : ' Tidak ada keyframe terbaca, jadi efek beat otomatis dipakai.'}`
        : `Dibaca dari ${from}: tidak ada layer media dengan sumber asli. Tentukan sendiri jumlah foto di bawah.`);
      redraw();
    } catch (e) { fail(`Preset tidak bisa dibaca (${e.message}).`); }
  }
  async function loadLink(link) {
    const r = await fetch('/api/fetch-preset?url=' + encodeURIComponent(link));
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.message || j.error || 'server error ' + r.status);
    return j;
  }
  async function load() {
    const v = text.trim(); if (!v) { setMsg('Tempel link atau preset dulu.'); return; }
    const k = detect(v);
    if (k === 'raw') return applyAM(v, 'teks yang ditempel');
    if (k === 'unknown') return fail('Format tidak dikenali.');
    setBusy(true); setMsg('Memproses link…');
    try {
      const j = await loadLink(v);
      if (j.kind === 'alight') applyAM(j.text, 'link Alight Motion');
      else if (j.kind === 'tiktok') {
        build([], [], null, false); setCount(6); setRefUrl(j.video || ''); setPicker(true);
        setMsg(`TikTok berhasil dibaca${j.title ? ': "' + j.title.slice(0, 60) + '"' : ''}. Link ini hanya satu video jadi, bukan proyek berlapis: pilih jumlah foto (atau langsung pilih banyak foto dari galeri).`);
        if (j.music) {
          try {
            const b = await (await fetch('/api/fetch-preset?proxy=' + encodeURIComponent(j.music))).blob();
            if (!b.size || b.type.includes('json')) throw new Error('proxy');
            setAudioSrc(URL.createObjectURL(b)); redraw(); await beatSync(await b.arrayBuffer(), 'musik TikTok');
          } catch (e) { setAudioSrc(j.music); S.an = null; setMsg((m) => `${m}\nMusik dimuat untuk preview, tetapi tidak bisa dianalisis/direkam. Unggah MP3 manual untuk auto-beat.`); }
        } else setMsg((m) => `${m}\nMusik tidak tersedia; pilih lagu dari perangkat.`);
        redraw();
      } else fail('Respons server tidak dikenali.');
    } catch (e) { fail(`Link tidak bisa dibaca otomatis: ${e.message}`); }
    setBusy(false);
  }
  const onFile = async (f) => { if (!f) return; try { applyAM(await extractProject(f), `file ${f.name}`); } catch (e) { fail(`File tidak bisa dibaca (${e.message}).`); } };
  const onMusic = async (f) => { if (!f) return; setAudioSrc(URL.createObjectURL(f)); setMsg(`Musik: ${f.name}`); up(); await beatSync(await f.arrayBuffer(), f.name); };
  const setMedia = (s, f) => {
    if (!f) return;
    if (s.url) URL.revokeObjectURL(s.url);
    s.url = URL.createObjectURL(f); s.name = f.name; s.type = f.type.startsWith('video') ? 'v' : 'i';
    const el = s.type === 'v' ? document.createElement('video') : new Image();
    if (s.type === 'v') { el.muted = true; el.loop = true; el.playsInline = true; el.preload = 'auto'; }
    el.src = s.url; s.el = el; frame(0); up();
  };
  const fillMany = (files) => {
    files = [...files]; if (!files.length) return;
    if (!S.locked && files.length !== S.slots.length) setSlotCount(files.length);
    files.slice(0, S.slots.length).forEach((f, i) => setMedia(S.slots[i], f));
    if (files.length > S.slots.length) setMsg(`Preset punya ${S.slots.length} slot, jadi hanya ${S.slots.length} file pertama dipakai.`);
  };
  const removeSlot = (i) => { const [s] = S.slots.splice(i, 1); if (s.url) URL.revokeObjectURL(s.url); setCount(S.slots.length || 1); plan(); redraw(); };

  return (
    <div className="max-w-4xl mx-auto p-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold">🎬 JJ Editor</h1>
          <p className="text-sm text-zinc-500 mb-3">Gratis · tanpa watermark · tanpa login · serba otomatis</p>
        </div>
        <button className={btn2 + ' !py-1 text-sm'} onClick={() => setAdv((a) => !a)}>{adv ? 'Tutup Mode Lanjutan' : 'Mode Lanjutan'}</button>
      </div>

      <div className={card}>
        <H2>1. Pilih template</H2>
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2">
          {TEMPLATES.map((t) => (
            <button key={t.id} onClick={() => applyTemplate(t)} title={t.desc} className="text-left rounded-xl border border-zinc-200 dark:border-zinc-800 p-2 hover:border-violet-500">
              <div className="mx-auto rounded-lg mb-2 flex items-end gap-0.5 p-1" style={{ aspectRatio: t.ratio === '1:1' ? '1/1' : '9/16', width: t.ratio === '1:1' ? '100%' : '56%', background: `linear-gradient(135deg,hsl(${t.hue},70%,45%),hsl(${t.hue + 50},70%,22%))` }}>
                {t.slots.map((d, i) => <i key={i} className="flex-1 bg-white/70 rounded-sm" style={{ height: `${15 + d * 12}%` }} />)}
              </div>
              <b className="text-sm block leading-tight">{t.title}</b>
              <span className="text-xs text-zinc-500">{t.ratio} · {t.slots.length} foto</span>
            </button>
          ))}
        </div>
        <p className="text-xs text-zinc-500 mt-3 mb-1">Atau tempel link / preset:</p>
        <textarea className={inp} rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="Link alight.link / TikTok, atau isi XML preset Alight Motion…" />
        <div className="flex flex-wrap gap-2 mt-2">
          <button className={btn + ' flex-1'} disabled={busy} onClick={load}>{busy ? 'Memproses…' : 'Proses / Muat'}</button>
          <label className={btn2 + ' cursor-pointer'}>Upload .XML / .alightmotion
            <input className="hidden" type="file" accept=".xml,.alightmotion,text/xml,application/xml,application/zip" onChange={(e) => { onFile(e.target.files[0]); e.target.value = ''; }} /></label>
        </div>
        {msg && <p className="text-sm text-zinc-500 mt-2 whitespace-pre-wrap">{msg}</p>}
        {picker && !S.locked && (
          <div className="mt-2 rounded-xl border border-violet-300 dark:border-violet-800 p-2">
            <p className="text-sm mb-2">Berapa foto/video yang ingin dipakai? (1–20)</p>
            <div className="flex gap-2">
              <input className={inp} type="number" min={1} max={20} value={count} onChange={(e) => setCount(e.target.value)} />
              <button className={btn} onClick={() => setSlotCount(count)}>Terapkan</button>
            </div>
          </div>
        )}
      </div>

      <div className="grid gap-3 md:grid-cols-[340px_1fr]">
        <div className={card}>
          <H2>Preview</H2>
          <canvas ref={cvRef} width={720} height={1280} className="w-full max-w-[340px] mx-auto block bg-black rounded-xl" style={{ aspectRatio: S.ratio === '1:1' ? '1/1' : '9/16' }} />
          <div className="flex gap-2 mt-3">
            <button className={btn + ' flex-1'} onClick={() => (R.playing ? stopPlay() : startPlay())}>{playing ? '⏸ Jeda' : '▶ Putar'}</button>
            <button className={btn2} onClick={() => { stopPlay(); frame(0); if (R.pg) R.pg.style.width = '0'; }}>⏹</button>
          </div>
          <div className="h-1.5 bg-zinc-200 dark:bg-zinc-800 rounded mt-3 overflow-hidden"><i ref={pgRef} className="block h-full w-0 bg-violet-500" /></div>
          <div className="flex gap-2 mt-3">
            <select className={inp} value={res} onChange={(e) => setRes(e.target.value)}><option value="720">720p</option><option value="1080">1080p HD</option></select>
            <button className={btn + ' whitespace-nowrap'} onClick={() => startExport(+res)}>⬇ Export MP4</button>
          </div>
          {em && <p className="text-xs text-zinc-500 mt-2">{em}</p>}
          {refUrl && (
            <div className="mt-3">
              <p className="text-xs text-zinc-500 mb-1">Video referensi (tanpa watermark)</p>
              <video src={refUrl} controls playsInline className="w-full max-w-[340px] mx-auto rounded-xl bg-black" />
            </div>
          )}
        </div>

        <div>
          <div className={card}>
            <H2>2. Musik</H2>
            <label className="block text-sm">Pilih lagu (beat dideteksi otomatis)
              <input className={inp} type="file" accept="audio/*,video/*" onChange={(e) => onMusic(e.target.files[0])} /></label>
            <p className="text-xs text-zinc-500 mt-1">{S.an ? `Terdeteksi${S.an.bpm ? ' ~' + S.an.bpm + ' BPM' : ''}, ${S.an.onsets.length} hentakan.` : 'Tanpa lagu, ritme standar dipakai.'}</p>
          </div>

          <div className={card}>
            <H2>3. Foto / video ({S.slots.length}{S.locked ? ' · terkunci sesuai preset' : ''})</H2>
            {!S.slots.length && <p className="text-sm text-zinc-500 mb-2">Pilih template atau tempel link dulu.</p>}
            {S.slots.length > 0 && (
              <label className={btn + ' block text-center cursor-pointer mb-2'}>Pilih semua dari galeri sekaligus
                <input className="hidden" type="file" multiple accept="image/*,video/*" onChange={(e) => { fillMany(e.target.files); e.target.value = ''; }} /></label>
            )}
            {S.slots.map((s, i) => (
              <div key={i} className="flex items-center gap-2 border border-zinc-200 dark:border-zinc-800 rounded-xl p-1.5 mb-1.5">
                <b className="w-6 text-center">{i + 1}</b>
                <span className="flex-1 truncate text-sm text-zinc-500">{s.name || '(kosong)'}</span>
                {adv && <>
                  <input className="w-16 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-1 py-1" type="number" min={0.5} max={16} step={0.5} value={s.dur} title="Durasi (beat)" onChange={(e) => { s.sec = null; setP(s, 'dur', Math.max(0.5, +e.target.value || 1)); }} />
                  <select className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-1 py-1 text-sm" value={s.fx || ''} onChange={(e) => setP(s, 'fx', e.target.value || null)}>
                    <option value="">auto</option><option value="zoom">zoom</option><option value="shake">shake</option><option value="flash">flash</option>
                  </select></>}
                <label className="bg-violet-600 text-white text-sm rounded-lg px-3 py-1.5 cursor-pointer">Pilih
                  <input className="hidden" type="file" accept="image/*,video/*" onChange={(e) => setMedia(s, e.target.files[0])} /></label>
                {adv && !S.locked && <button className={btn2 + ' !px-2 !py-1 text-sm'} onClick={() => removeSlot(i)}>Hapus</button>}
              </div>
            ))}
            {adv && !S.locked && <button className={btn2} disabled={S.slots.length >= 20} onClick={() => { S.slots.push(newSlot()); setCount(S.slots.length); plan(); redraw(); }}>+ Tambah Slot</button>}
          </div>

          {adv && (
            <div className={card}>
              <H2>Mode Lanjutan</H2>
              <div className="grid grid-cols-2 gap-2">
                <label className="text-sm">BPM<input className={inp} type="number" min={60} max={220} value={S.bpm} onChange={(e) => setP(S, 'bpm', Math.max(60, +e.target.value || 128))} /></label>
                <label className="text-sm">Efek dasar
                  <select className={inp} value={S.fx} onChange={(e) => setP(S, 'fx', e.target.value)}>
                    <option value="mix">Mix (otomatis)</option><option value="zoom">Zoom</option><option value="shake">Shake</option><option value="flash">Flash</option>
                  </select></label>
                <label className="text-sm">Rasio
                  <select className={inp} value={S.ratio} onChange={(e) => setP(S, 'ratio', e.target.value)}><option value="9:16">9:16</option><option value="1:1">1:1</option></select></label>
                <label className="text-sm">Intensitas<input className="w-full mt-3" type="range" min={0} max={2} step={0.1} value={S.int} onChange={(e) => setP(S, 'int', +e.target.value)} /></label>
              </div>
              <h3 className="text-xs uppercase tracking-wider text-zinc-500 mt-4 mb-2">Teks ({S.texts.length})</h3>
              {S.texts.map((x, i) => (
                <div key={i} className="border border-zinc-200 dark:border-zinc-800 rounded-xl p-2 mb-2 grid gap-2">
                  <input className={inp} value={x.t} onChange={(e) => setP(x, 't', e.target.value)} />
                  <div className="flex gap-2">
                    <select className={inp} value={x.font} onChange={(e) => setP(x, 'font', e.target.value)}>{FONTS.map((f) => <option key={f}>{f}</option>)}</select>
                    <input className="h-10 w-14 rounded-lg" type="color" value={x.color} onChange={(e) => setP(x, 'color', e.target.value)} />
                    <input className={inp + ' !w-20'} type="number" min={16} max={200} value={x.size} onChange={(e) => setP(x, 'size', +e.target.value)} />
                  </div>
                  <div className="flex gap-2 items-center text-sm">
                    X<input className="flex-1" type="range" min={0} max={100} value={x.x} onChange={(e) => setP(x, 'x', +e.target.value)} />
                    Y<input className="flex-1" type="range" min={0} max={100} value={x.y} onChange={(e) => setP(x, 'y', +e.target.value)} />
                    <button className={btn2 + ' !px-2 !py-1'} onClick={() => { S.texts.splice(i, 1); redraw(); }}>✕</button>
                  </div>
                </div>
              ))}
              <button className={btn2} onClick={() => { S.texts.push(newText()); redraw(); }}>+ Tambah Teks</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
