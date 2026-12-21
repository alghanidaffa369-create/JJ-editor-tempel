import React, { useRef, useState, useEffect, useReducer } from 'react';

/* ---------- State & engine (di luar React agar render canvas cepat) ---------- */
const S = { bpm: 128, slots: [], texts: [], audio: null, int: 1, fx: 'mix' };
const R = { playing: false, t0: 0, raf: 0, rec: null, last: -1, acx: null, dest: null, src: null, chunks: [], mime: '', cv: null, pg: null, ui: {} };
const newSlot = () => ({ dur: 2, url: null, type: null, el: null, name: '' });
const newText = (t = 'TEKS BARU', y = 50) => ({ t, font: 'Impact', color: '#ffffff', size: 64, x: 50, y });

function detect(v) {
  v = v.trim();
  if (/tiktok\.com|vt\.tiktok|vm\.tiktok/i.test(v)) return 'tiktok';
  if (/capcut\.com|capcut/i.test(v)) return 'capcut';
  if (/^</.test(v) || /^[\[{]/.test(v) || /layer|alight|motion/i.test(v)) return 'am';
  return 'unknown';
}
function walk(o, f, k) { f(o, k); if (o && typeof o === 'object') for (const x in o) walk(o[x], f, x); }
function parseAM(raw) {
  const r = { slots: 0, texts: [], bpm: null };
  try {
    const j = JSON.parse(raw);
    walk(j, (v, k) => {
      if (typeof v === 'string' && /^(text|string|content)$/i.test(k) && v.length < 80) r.texts.push(v);
      if (/bpm/i.test(k) && +v) r.bpm = +v;
      if (typeof v === 'string' && /image|video|media/i.test(k + v) && /type/i.test(k)) r.slots++;
    });
    return r;
  } catch (e) {}
  try {
    const d = new DOMParser().parseFromString(raw, 'text/xml');
    d.querySelectorAll('*').forEach((el) => {
      const n = el.tagName.toLowerCase();
      if (/image|video|media|bitmap/.test(n)) r.slots++;
      for (const a of el.attributes) {
        const an = a.name.toLowerCase();
        if (/^(text|string|content)$/.test(an) && a.value && a.value.length < 80) r.texts.push(a.value);
        if (an === 'bpm' && +a.value) r.bpm = +a.value;
      }
      const tc = el.textContent.trim();
      if (/^(text|string)$/.test(n) && el.children.length === 0 && tc && tc.length < 80) r.texts.push(tc);
    });
  } catch (e) {}
  return r;
}
function build(n, texts, bpm) {
  S.slots = Array.from({ length: Math.max(2, Math.min(n || 6, 20)) }, newSlot);
  S.texts = (texts.length ? texts.slice(0, 6) : ['JUDUL KAMU']).map((t, i) => newText(t, 20 + i * 14));
  if (bpm) S.bpm = bpm;
}
const total = () => S.slots.reduce((a, s) => a + s.dur, 0) * 60 / S.bpm;

function cover(cx, el, w, h, W, H) {
  const r = Math.max(W / w, H / h), dw = w * r, dh = h * r;
  cx.drawImage(el, (W - dw) / 2, (H - dh) / 2, dw, dh);
}
function frame(t) {
  const cv = R.cv; if (!cv) return;
  const cx = cv.getContext('2d'), W = cv.width, H = cv.height, sc = W / 720, beat = 60 / S.bpm;
  cx.setTransform(1, 0, 0, 1, 0, 0); cx.fillStyle = '#000'; cx.fillRect(0, 0, W, H);
  let acc = 0, idx = 0, lt = 0;
  for (let i = 0; i < S.slots.length; i++) {
    const d = S.slots[i].dur * beat;
    if (t < acc + d || i === S.slots.length - 1) { idx = i; lt = t - acc; break; }
    acc += d;
  }
  const s = S.slots[idx];
  const ph = (t % beat) / beat, pulse = Math.exp(-ph * 5) * S.int;
  const uz = S.fx === 'mix' || S.fx === 'zoom', us = S.fx === 'mix' || S.fx === 'shake', uf = S.fx === 'mix' || S.fx === 'flash';
  const z = 1 + (uz ? 0.14 * pulse : 0) + (lt < 0.15 ? 0.08 * (1 - lt / 0.15) * S.int : 0);
  const sx = us ? (Math.random() - 0.5) * 26 * pulse * sc : 0, sy = us ? (Math.random() - 0.5) * 26 * pulse * sc : 0;
  cx.save(); cx.translate(W / 2 + sx, H / 2 + sy); cx.scale(z, z); cx.rotate(us ? (Math.random() - 0.5) * 0.02 * pulse : 0); cx.translate(-W / 2, -H / 2);
  if (s && s.el) {
    if (s.type === 'v') {
      if (idx !== R.last) {
        S.slots.forEach((o) => o.type === 'v' && o.el && o.el.pause());
        try { s.el.currentTime = 0; s.el.play(); } catch (e) {}
      }
      if (s.el.videoWidth) cover(cx, s.el, s.el.videoWidth, s.el.videoHeight, W, H);
    } else if (s.el.naturalWidth) cover(cx, s.el, s.el.naturalWidth, s.el.naturalHeight, W, H);
  } else {
    const g = cx.createLinearGradient(0, 0, W, H), h = (idx * 57) % 360;
    g.addColorStop(0, `hsl(${h},70%,40%)`); g.addColorStop(1, `hsl(${h + 60},70%,20%)`);
    cx.fillStyle = g; cx.fillRect(0, 0, W, H);
    cx.fillStyle = 'rgba(255,255,255,.5)'; cx.font = `${80 * sc}px system-ui`; cx.textAlign = 'center'; cx.fillText('Slot ' + (idx + 1), W / 2, H / 2);
  }
  cx.restore(); R.last = idx;
  if (uf && lt < 0.12) { cx.fillStyle = `rgba(255,255,255,${0.5 * (1 - lt / 0.12) * Math.min(S.int, 1.5)})`; cx.fillRect(0, 0, W, H); }
  S.texts.forEach((x) => {
    cx.font = `${x.size * sc}px "${x.font}",Impact,sans-serif`; cx.textAlign = 'center'; cx.textBaseline = 'middle';
    cx.lineWidth = 6 * sc; cx.strokeStyle = 'rgba(0,0,0,.85)'; cx.lineJoin = 'round';
    const px = x.x / 100 * W, py = x.y / 100 * H;
    cx.strokeText(x.t, px, py, W * 0.95); cx.fillStyle = x.color; cx.fillText(x.t, px, py, W * 0.95);
  });
  if (R.pg) R.pg.style.width = Math.min(100, t / total() * 100) + '%';
}
function loop() {
  if (!R.playing) return;
  const t = (performance.now() - R.t0) / 1000;
  if (t >= total()) { const wasRec = !!R.rec; stopPlay(); if (wasRec) finishRec(); return; }
  frame(t); R.raf = requestAnimationFrame(loop);
}
function startPlay() {
  stopPlay(); R.last = -1; R.playing = true; R.t0 = performance.now(); R.ui.setPlaying(true);
  if (S.audio) { S.audio.currentTime = 0; S.audio.play().catch(() => {}); }
  loop();
}
function stopPlay() {
  R.playing = false; cancelAnimationFrame(R.raf); if (S.audio) S.audio.pause();
  S.slots.forEach((o) => o.type === 'v' && o.el && o.el.pause()); R.ui.setPlaying && R.ui.setPlaying(false);
}
function startExport(h) {
  if (!window.MediaRecorder) { R.ui.setEm('Browser tidak mendukung perekaman. Gunakan Chrome/Edge/Firefox terbaru.'); return; }
  R.cv.width = h === 1080 ? 1080 : 720; R.cv.height = h === 1080 ? 1920 : 1280;
  const st = R.cv.captureStream(30);
  if (S.audio) {
    try {
      R.acx = R.acx || new (window.AudioContext || window.webkitAudioContext)();
      if (!R.src) { R.src = R.acx.createMediaElementSource(S.audio); R.dest = R.acx.createMediaStreamDestination(); R.src.connect(R.dest); R.src.connect(R.acx.destination); }
      R.acx.resume(); R.dest.stream.getAudioTracks().forEach((tr) => st.addTrack(tr));
    } catch (e) {}
  }
  R.mime = ['video/mp4;codecs=avc1', 'video/webm;codecs=vp9,opus', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m)) || '';
  R.chunks = [];
  R.rec = new MediaRecorder(st, { mimeType: R.mime || undefined, videoBitsPerSecond: h === 1080 ? 10e6 : 6e6 });
  R.rec.ondataavailable = (e) => e.data.size && R.chunks.push(e.data);
  R.rec.start(250); R.ui.setEm('Merender real-time… jangan tutup atau pindah tab.');
  startPlay();
}
function finishRec() {
  const r = R.rec; R.rec = null;
  r.onstop = () => {
    const ext = /mp4/.test(R.mime) ? 'mp4' : 'webm';
    const b = new Blob(R.chunks, { type: R.mime || 'video/webm' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'jj-video.' + ext;
    document.body.append(a); a.click(); a.remove();
    R.ui.setEm('Selesai! File tersimpan sebagai .' + ext);
    R.cv.width = 720; R.cv.height = 1280; frame(0);
  };
  r.stop();
}

/* ---------- UI ---------- */
const card = 'rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-3 mb-3';
const inp = 'w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-2 py-2';
const btn = 'rounded-xl bg-violet-600 hover:bg-violet-500 text-white font-semibold px-4 py-2';
const btn2 = 'rounded-xl bg-zinc-200 dark:bg-zinc-800 font-semibold px-3 py-2';
const H2 = ({ children }) => <h2 className="text-xs uppercase tracking-wider text-zinc-500 mb-2">{children}</h2>;
const FONTS = ['Impact', 'Arial Black', 'Georgia', 'Courier New', 'Comic Sans MS', 'system-ui'];

export default function App() {
  const [, up] = useReducer((x) => x + 1, 0);
  const cvRef = useRef(), pgRef = useRef();
  const [text, setText] = useState('');
  const [msg, setMsg] = useState('');
  const [em, setEm] = useState('');
  const [playing, setPlaying] = useState(false);
  const [res, setRes] = useState('720');

  useEffect(() => {
    R.cv = cvRef.current; R.pg = pgRef.current; R.ui = { setPlaying, setEm };
    build(6, ['JEDAG JEDUG', 'NAMA KAMU'], 128); up(); frame(0);
    return () => stopPlay();
  }, []);

  const load = () => {
    const v = text.trim(); if (!v) { setMsg('Tempel link atau preset dulu.'); return; }
    const k = detect(v);
    if (k === 'am') {
      const p = parseAM(v); build(p.slots || 6, [...new Set(p.texts)], p.bpm);
      setMsg(`Preset Alight Motion terbaca: ~${S.slots.length} slot, ${S.texts.length} teks${p.bpm ? `, ${p.bpm} BPM` : ''}.\nParser bersifat heuristik; sesuaikan bila ada yang meleset.`);
    } else if (k === 'tiktok') {
      build(8, ['TEKS KAMU'], 130);
      setMsg('Link TikTok dikenali. Browser tidak bisa mengunduh video TikTok langsung (CORS & hak cipta), jadi dibuat kerangka JJ standar (8 slot, 130 BPM). Simpan audio aslinya lalu unggah lewat kolom Audio.');
    } else if (k === 'capcut') {
      build(8, ['TEKS KAMU'], 120);
      setMsg('Link CapCut dikenali. Format template CapCut tertutup, jadi dibuat kerangka 8 slot. Atur slot, BPM, dan musik secara manual.');
    } else { build(6, [], 128); setMsg('Format tidak dikenali. Kerangka standar dibuat.'); }
    up();
  };
  const setMedia = (s, f) => {
    if (!f) return;
    if (s.url) URL.revokeObjectURL(s.url);
    s.url = URL.createObjectURL(f); s.name = f.name; s.type = f.type.startsWith('video') ? 'v' : 'i';
    const el = s.type === 'v' ? document.createElement('video') : new Image();
    if (s.type === 'v') { el.muted = true; el.loop = true; el.playsInline = true; el.preload = 'auto'; }
    el.src = s.url; s.el = el; up();
  };
  const setAudio = (f) => {
    if (!f) return; if (S.audio) S.audio.pause();
    const a = new Audio(URL.createObjectURL(f)); a.preload = 'auto'; S.audio = a; R.src = null; up();
  };
  const set = (o, k, v) => { o[k] = v; up(); };

  return (
    <div className="max-w-4xl mx-auto p-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <h1 className="text-xl font-bold">🎬 JJ Editor</h1>
      <p className="text-sm text-zinc-500 mb-3">Template video jedag-jedug gratis · tanpa watermark · tanpa login · diproses di perangkatmu</p>

      <div className={card}>
        <H2>1. Muat template</H2>
        <textarea className={inp} rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="Tempel link TikTok / CapCut, atau XML/JSON preset Alight Motion…" />
        <div className="flex gap-2 mt-2">
          <button className={btn + ' flex-1'} onClick={load}>Proses / Muat Template</button>
          <button className={btn2} onClick={() => { build(6, ['JEDAG JEDUG', 'NAMA KAMU'], 128); setMsg('Template contoh dimuat.'); up(); }}>Contoh</button>
        </div>
        {msg && <p className="text-sm text-zinc-500 mt-2 whitespace-pre-wrap">{msg}</p>}
      </div>

      <div className="grid gap-3 md:grid-cols-[340px_1fr]">
        <div className={card}>
          <H2>Preview</H2>
          <canvas ref={cvRef} width={720} height={1280} className="w-full max-w-[340px] mx-auto block bg-black rounded-xl" style={{ aspectRatio: '9/16' }} />
          <div className="flex gap-2 mt-3">
            <button className={btn + ' flex-1'} onClick={() => (R.playing ? stopPlay() : startPlay())}>{playing ? '⏸ Jeda' : '▶ Putar'}</button>
            <button className={btn2} onClick={() => { stopPlay(); frame(0); if (R.pg) R.pg.style.width = '0'; }}>⏹</button>
          </div>
          <div className="h-1.5 bg-zinc-200 dark:bg-zinc-800 rounded mt-3 overflow-hidden"><i ref={pgRef} className="block h-full w-0 bg-violet-500" /></div>
          <div className="flex gap-2 mt-3">
            <select className={inp} value={res} onChange={(e) => setRes(e.target.value)}><option value="720">720p</option><option value="1080">1080p HD</option></select>
            <button className={btn + ' whitespace-nowrap'} onClick={() => startExport(+res)}>⬇ Export</button>
          </div>
          {em && <p className="text-xs text-zinc-500 mt-2">{em}</p>}
        </div>

        <div>
          <div className={card}>
            <H2>2. Musik & ritme</H2>
            <div className="grid grid-cols-2 gap-2">
              <label className="text-sm">BPM<input className={inp} type="number" min={60} max={220} value={S.bpm} onChange={(e) => set(S, 'bpm', Math.max(60, +e.target.value || 128))} /></label>
              <label className="text-sm">Efek
                <select className={inp} value={S.fx} onChange={(e) => set(S, 'fx', e.target.value)}>
                  <option value="mix">Mix</option><option value="zoom">Zoom</option><option value="shake">Shake</option><option value="flash">Flash</option>
                </select></label>
              <label className="text-sm">Audio (mp3/m4a/video)<input className={inp} type="file" accept="audio/*,video/*" onChange={(e) => setAudio(e.target.files[0])} /></label>
              <label className="text-sm">Intensitas<input className="w-full mt-3" type="range" min={0} max={2} step={0.1} value={S.int} onChange={(e) => set(S, 'int', +e.target.value)} /></label>
            </div>
          </div>

          <div className={card}>
            <H2>3. Slot foto / video</H2>
            {S.slots.map((s, i) => (
              <div key={i} className="flex items-center gap-2 border border-zinc-200 dark:border-zinc-800 rounded-xl p-1.5 mb-1.5">
                <b className="w-6 text-center">{i + 1}</b>
                <span className="flex-1 truncate text-sm text-zinc-500">{s.name || '(kosong)'}</span>
                <input className="w-16 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-1 py-1" type="number" min={0.5} max={16} step={0.5} value={s.dur} title="Durasi (beat)" onChange={(e) => set(s, 'dur', Math.max(0.5, +e.target.value || 1))} />
                <label className="bg-violet-600 text-white text-sm rounded-lg px-3 py-1.5 cursor-pointer">Ganti
                  <input className="hidden" type="file" accept="image/*,video/*" onChange={(e) => setMedia(s, e.target.files[0])} /></label>
                <button className={btn2 + ' !px-2 !py-1'} onClick={() => { if (S.slots.length > 1) { S.slots.splice(i, 1); up(); } }}>✕</button>
              </div>
            ))}
            <button className={btn2} onClick={() => { S.slots.push(newSlot()); up(); }}>+ Tambah slot</button>
          </div>

          <div className={card}>
            <H2>4. Teks</H2>
            {S.texts.map((x, i) => (
              <div key={i} className="border border-zinc-200 dark:border-zinc-800 rounded-xl p-2 mb-2 grid gap-2">
                <input className={inp} value={x.t} onChange={(e) => set(x, 't', e.target.value)} />
                <div className="flex gap-2">
                  <select className={inp} value={x.font} onChange={(e) => set(x, 'font', e.target.value)}>{FONTS.map((f) => <option key={f}>{f}</option>)}</select>
                  <input className="h-10 w-14 rounded-lg" type="color" value={x.color} onChange={(e) => set(x, 'color', e.target.value)} />
                  <input className={inp + ' !w-20'} type="number" min={16} max={200} value={x.size} onChange={(e) => set(x, 'size', +e.target.value)} />
                </div>
                <div className="flex gap-2 items-center text-sm">
                  X<input className="flex-1" type="range" min={0} max={100} value={x.x} onChange={(e) => set(x, 'x', +e.target.value)} />
                  Y<input className="flex-1" type="range" min={0} max={100} value={x.y} onChange={(e) => set(x, 'y', +e.target.value)} />
                  <button className={btn2 + ' !px-2 !py-1'} onClick={() => { S.texts.splice(i, 1); up(); }}>✕</button>
                </div>
              </div>
            ))}
            <button className={btn2} onClick={() => { S.texts.push(newText()); up(); }}>+ Tambah teks</button>
          </div>
        </div>
      </div>
    </div>
  );
}
