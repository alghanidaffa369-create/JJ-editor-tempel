import React, { useRef, useState, useEffect, useReducer } from 'react';

/* ---------- State & engine ---------- */
const S = { bpm: 128, slots: [], texts: [], audio: null, int: 1, fx: 'mix' };
const R = { playing: false, t0: 0, raf: 0, rec: null, last: -1, acx: null, dest: null, src: null, chunks: [], mime: '', cv: null, pg: null, ui: {} };
const newSlot = (dur = 2) => ({ dur, url: null, type: null, el: null, name: '' });
const newText = (t = 'TEKS BARU', y = 50) => ({ t, font: 'Impact', color: '#ffffff', size: 64, x: 50, y });

function detect(v) {
  v = v.trim();
  if (/tiktok\.com/i.test(v)) return 'tiktok';
  if (/capcut/i.test(v)) return 'capcut';
  if (/^<|^[\[{]/.test(v) || /alight/i.test(v)) return 'am';
  if (/^https?:\/\//i.test(v)) return 'link';
  return 'unknown';
}
function walk(o, f) { f(o); if (o && typeof o === 'object') for (const x in o) walk(o[x], f); }

/* ---------- Parser Alight Motion (hanya layer media asli & teks asli) ---------- */
const SRC = ['src', 'uri', 'url', 'path', 'file', 'source', 'href', 'mediaid', 'resource'];
const MEDIA = /^(media|image|video)$/;
const attr = (el, names) => {
  for (const a of el.attributes) if (names.includes(a.name.toLowerCase()) && a.value.trim()) return a.value.trim();
  return null;
};
const hasSrc = (el) => !!attr(el, SRC) || [...el.querySelectorAll('*')].some((c) => !!attr(c, SRC));
const isMediaEl = (el) => {
  const n = el.localName.toLowerCase();
  const ty = (attr(el, ['type', 'kind']) || '').toLowerCase();
  const ft = (attr(el, ['filltype']) || '').toLowerCase();
  return MEDIA.test(n) || MEDIA.test(ty) || ft === 'media';
};
const timeOf = (el) => {
  for (let e = el, i = 0; e && i < 3; e = e.parentElement, i++) {
    const a = attr(e, ['intime']), b = attr(e, ['outtime']);
    if (a != null && b != null && !isNaN(a) && !isNaN(b)) return { in: +a, out: +b };
  }
  return null;
};
function parseAM(raw) {
  const r = { media: [], texts: [], bpm: null };
  raw = raw.trim();
  if (/^[\[{]/.test(raw)) {
    walk(JSON.parse(raw), (v) => {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return;
      const k = {}; for (const x in v) k[x.toLowerCase()] = v[x];
      if (+k.bpm) r.bpm = +k.bpm;
      const ty = String(k.type || k.filltype || '').toLowerCase();
      if (MEDIA.test(ty) && SRC.some((s) => typeof k[s] === 'string' && k[s])) r.media.push(k.intime != null && k.outtime != null ? { in: +k.intime, out: +k.outtime } : null);
      const tx = k.text || k.string;
      if (ty === 'text' && typeof tx === 'string' && tx.trim()) r.texts.push(tx.trim());
    });
  } else {
    const d = new DOMParser().parseFromString(raw, 'text/xml');
    if (d.querySelector('parsererror')) throw new Error('XML tidak valid');
    const counted = [];
    d.querySelectorAll('*').forEach((el) => {
      const bpm = attr(el, ['bpm']); if (bpm && +bpm) r.bpm = +bpm;
      const n = el.localName.toLowerCase();
      if (/^text(layer)?$/.test(n)) {
        const v = attr(el, ['text', 'string', 'content', 'value']) || (el.children.length === 0 ? el.textContent.trim() : '');
        if (v && v.length < 120) r.texts.push(v);
        return;
      }
      if (isMediaEl(el) && hasSrc(el) && !counted.some((c) => c.contains(el))) { counted.push(el); r.media.push(timeOf(el)); }
    });
  }
  const t = r.media.filter(Boolean);
  if (t.length === r.media.length && t.length > 1) r.media.sort((a, b) => a.in - b.in);
  return r;
}
function build(durs, texts, bpm) {
  S.slots = durs.map((d) => newSlot(d));
  S.texts = texts.slice(0, 20).map((t, i) => newText(t, 20 + i * 12));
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
  if (!S.slots.length) {
    cx.fillStyle = 'rgba(255,255,255,.5)'; cx.font = `${40 * sc}px system-ui`; cx.textAlign = 'center';
    cx.fillText('Belum ada slot', W / 2, H / 2); return;
  }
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
  if (s.el) {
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
  if (!S.slots.length) { R.ui.setEm('Tambahkan minimal 1 slot dulu.'); return; }
  stopPlay(); R.last = -1; R.playing = true; R.t0 = performance.now(); R.ui.setPlaying(true);
  if (S.audio) { S.audio.currentTime = 0; S.audio.play().catch(() => {}); }
  loop();
}
function stopPlay() {
  R.playing = false; cancelAnimationFrame(R.raf); if (S.audio) S.audio.pause();
  S.slots.forEach((o) => o.type === 'v' && o.el && o.el.pause()); R.ui.setPlaying && R.ui.setPlaying(false);
}
function startExport(h) {
  if (!S.slots.length) { R.ui.setEm('Tambahkan minimal 1 slot dulu.'); return; }
  if (!window.MediaRecorder) { R.ui.setEm('Browser tidak mendukung perekaman. Gunakan Chrome/Edge/Firefox terbaru.'); return; }
  R.cv.width = h === 1080 ? 1080 : 720; R.cv.height = h === 1080 ? 1920 : 1280;
  let st;
  try { st = R.cv.captureStream(30); } catch (e) { R.ui.setEm('Canvas terkunci oleh media lintas-domain. Unggah ulang media dari galeri.'); return; }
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
const btn = 'rounded-xl bg-violet-600 hover:bg-violet-500 disabled:opacity-50 text-white font-semibold px-4 py-2';
const btn2 = 'rounded-xl bg-zinc-200 dark:bg-zinc-800 font-semibold px-3 py-2';
const H2 = ({ children }) => <h2 className="text-xs uppercase tracking-wider text-zinc-500 mb-2">{children}</h2>;
const FONTS = ['Impact', 'Arial Black', 'Georgia', 'Courier New', 'Comic Sans MS', 'system-ui'];
const absUrl = (u) => (!u ? '' : u.startsWith('/') ? 'https://www.tikwm.com' + u : u);

export default function App() {
  const [, up] = useReducer((x) => x + 1, 0);
  const cvRef = useRef(), pgRef = useRef();
  const [text, setText] = useState('');
  const [msg, setMsg] = useState('Mulai dengan menempel link/preset, atau pilih sendiri jumlah slot foto/video.');
  const [em, setEm] = useState('');
  const [playing, setPlaying] = useState(false);
  const [res, setRes] = useState('720');
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState(true);
  const [count, setCount] = useState(6);
  const [refUrl, setRefUrl] = useState('');

  useEffect(() => {
    R.cv = cvRef.current; R.pg = pgRef.current; R.ui = { setPlaying, setEm };
    frame(0);
    return () => stopPlay();
  }, []);

  const set = (o, k, v) => { o[k] = v; up(); };
  const setAudioSrc = (src) => {
    if (S.audio) S.audio.pause();
    const a = new Audio(src); a.preload = 'auto'; S.audio = a; R.src = null;
  };
  const setSlotCount = (n) => {
    n = Math.max(1, Math.min(20, Math.round(+n) || 1));
    while (S.slots.length < n) S.slots.push(newSlot());
    while (S.slots.length > n) { const s = S.slots.pop(); if (s.url) URL.revokeObjectURL(s.url); }
    setCount(n); setPicker(false); frame(0); up();
  };
  const fail = (why) => {
    setMsg(`${why}\nTidak masalah, kamu tetap bisa lanjut: pilih sendiri jumlah foto/video di bawah, lalu pakai musik dari link TikTok atau file MP3 dari galeri.`);
    setPicker(true);
  };

  async function loadTikTok(link) {
    setBusy(true); setRefUrl(''); setMsg('Mengambil data dari TikTok…');
    try {
      const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 15000);
      const r = await fetch('https://www.tikwm.com/api/?url=' + encodeURIComponent(link), { signal: ctl.signal });
      clearTimeout(to);
      const j = await r.json();
      if (!j || j.code !== 0 || !j.data) throw new Error((j && j.msg) || 'respons kosong');
      const play = absUrl(j.data.play), music = absUrl(j.data.music || (j.data.music_info && j.data.music_info.play));
      if (!play && !music) throw new Error('video dan musik tidak ditemukan');
      build([], [], null);
      let note = '';
      if (music) {
        try {
          const b = await (await fetch(music)).blob();
          setAudioSrc(URL.createObjectURL(b)); note = 'Musik asli dimuat sebagai audio latar.';
        } catch (e) {
          setAudioSrc(music); note = 'Musik dimuat untuk preview, tetapi server memblokir salinan sehingga hasil export bisa tanpa suara. Unduh MP3-nya lalu unggah manual bila perlu.';
        }
      } else note = 'Musik tidak tersedia di link ini; unggah MP3 manual.';
      if (play) setRefUrl(play);
      setPicker(true);
      setMsg(`Berhasil${j.data.title ? ': "' + String(j.data.title).slice(0, 60) + '"' : ''}. ${note}\nLink TikTok hanya berisi satu video jadi, bukan file proyek. Pilih sendiri jumlah foto/video (1–20) di bawah. Teks bersifat opsional.`);
    } catch (e) {
      fail(`Gagal membaca link TikTok (${e.name === 'AbortError' ? 'waktu habis' : e.message}). Layanan gratis ini kadang sibuk atau membatasi permintaan.`);
    }
    setBusy(false); up();
  }
  function applyAM(raw, from) {
    try {
      const p = parseAM(raw);
      if (p.bpm) S.bpm = p.bpm;
      const bpm = S.bpm;
      const durs = p.media.map((m) => {
        if (!m) return 2;
        let sec = m.out - m.in; if (Math.max(m.in, m.out) > 600) sec /= 1000;
        return sec > 0 ? Math.max(0.5, Math.min(16, Math.round(sec * bpm / 60 * 2) / 2)) : 2;
      });
      build(durs, p.texts, p.bpm);
      setCount(durs.length || 6);
      if (!durs.length) {
        setPicker(true);
        setMsg(`Dibaca dari ${from}: tidak ada layer media (gambar/video dengan sumber asli) yang ditemukan, dan ${p.texts.length} teks. Pilih sendiri jumlah slot di bawah.`);
      } else {
        setPicker(false);
        setMsg(`Dibaca dari ${from}: ${durs.length} slot media dan ${p.texts.length} teks${p.bpm ? `, ${p.bpm} BPM` : ''}. Durasi slot diambil dari inTime/outTime.\nParser bersifat heuristik; cek hasilnya.`);
      }
      frame(0);
    } catch (e) { fail(`Preset tidak bisa dibaca (${e.message}).`); }
    up();
  }
  const load = () => {
    const v = text.trim(); if (!v) { setMsg('Tempel link atau preset dulu.'); return; }
    const k = detect(v);
    if (k === 'tiktok') loadTikTok(v);
    else if (k === 'am') applyAM(v, 'teks yang ditempel');
    else if (k === 'capcut') fail('Link CapCut itu tertutup, jadi tidak bisa dibaca otomatis.');
    else fail(k === 'link' ? 'Link ini dilindungi server dan tidak bisa dibaca otomatis dari browser.' : 'Format tidak dikenali.');
  };
  const onXml = async (f) => { if (f) applyAM(await f.text(), `file ${f.name}`); };
  const setMedia = (s, f) => {
    if (!f) return;
    if (s.url) URL.revokeObjectURL(s.url);
    s.url = URL.createObjectURL(f); s.name = f.name; s.type = f.type.startsWith('video') ? 'v' : 'i';
    const el = s.type === 'v' ? document.createElement('video') : new Image();
    if (s.type === 'v') { el.muted = true; el.loop = true; el.playsInline = true; el.preload = 'auto'; }
    el.src = s.url; s.el = el; up();
  };
  const removeSlot = (i) => { const [s] = S.slots.splice(i, 1); if (s.url) URL.revokeObjectURL(s.url); setCount(S.slots.length || 1); frame(0); up(); };

  return (
    <div className="max-w-4xl mx-auto p-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <h1 className="text-xl font-bold">🎬 JJ Editor</h1>
      <p className="text-sm text-zinc-500 mb-3">Template video jedag-jedug gratis · tanpa watermark · tanpa login · diproses di perangkatmu</p>

      <div className={card}>
        <H2>1. Muat template</H2>
        <textarea className={inp} rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="Tempel link TikTok / CapCut, atau isi XML preset Alight Motion…" />
        <div className="flex flex-wrap gap-2 mt-2">
          <button className={btn + ' flex-1'} disabled={busy} onClick={load}>{busy ? 'Memproses…' : 'Proses / Muat Template'}</button>
          <label className={btn2 + ' cursor-pointer'}>Upload File .XML Alight Motion
            <input className="hidden" type="file" accept=".xml,text/xml,application/xml" onChange={(e) => { onXml(e.target.files[0]); e.target.value = ''; }} /></label>
          <button className={btn2} onClick={() => setPicker((p) => !p)}>Atur Jumlah Slot</button>
        </div>
        {msg && <p className="text-sm text-zinc-500 mt-2 whitespace-pre-wrap">{msg}</p>}
        {picker && (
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
          {refUrl && (
            <div className="mt-3">
              <p className="text-xs text-zinc-500 mb-1">Video referensi beat JJ (tanpa watermark)</p>
              <video src={refUrl} controls playsInline className="w-full max-w-[340px] mx-auto rounded-xl bg-black" />
            </div>
          )}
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
              <label className="text-sm">Audio (mp3/m4a/video)<input className={inp} type="file" accept="audio/*,video/*" onChange={(e) => { const f = e.target.files[0]; if (f) { setAudioSrc(URL.createObjectURL(f)); up(); } }} /></label>
              <label className="text-sm">Intensitas<input className="w-full mt-3" type="range" min={0} max={2} step={0.1} value={S.int} onChange={(e) => set(S, 'int', +e.target.value)} /></label>
            </div>
          </div>

          <div className={card}>
            <H2>3. Slot foto / video ({S.slots.length})</H2>
            {!S.slots.length && <p className="text-sm text-zinc-500 mb-2">Belum ada slot. Tekan "+ Tambah Slot" atau atur jumlahnya di bagian atas.</p>}
            {S.slots.map((s, i) => (
              <div key={i} className="flex items-center gap-2 border border-zinc-200 dark:border-zinc-800 rounded-xl p-1.5 mb-1.5">
                <b className="w-6 text-center">{i + 1}</b>
                <span className="flex-1 truncate text-sm text-zinc-500">{s.name || '(kosong)'}</span>
                <input className="w-16 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-950 px-1 py-1" type="number" min={0.5} max={16} step={0.5} value={s.dur} title="Durasi (beat)" onChange={(e) => set(s, 'dur', Math.max(0.5, +e.target.value || 1))} />
                <label className="bg-violet-600 text-white text-sm rounded-lg px-3 py-1.5 cursor-pointer">Ganti
                  <input className="hidden" type="file" accept="image/*,video/*" onChange={(e) => setMedia(s, e.target.files[0])} /></label>
                <button className={btn2 + ' !px-2 !py-1 text-sm'} onClick={() => removeSlot(i)}>Hapus</button>
              </div>
            ))}
            <button className={btn2} disabled={S.slots.length >= 20} onClick={() => { S.slots.push(newSlot()); setCount(S.slots.length); frame(0); up(); }}>+ Tambah Slot</button>
          </div>

          <div className={card}>
            <H2>4. Teks (opsional · {S.texts.length})</H2>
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
            <button className={btn2} onClick={() => { S.texts.push(newText()); up(); }}>+ Tambah Teks</button>
          </div>
        </div>
      </div>
    </div>
  );
}
