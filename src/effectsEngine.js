/* Mesin efek Canvas 2D: gaya Alight Motion + CapCut */
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const easeOut = (x) => 1 - Math.pow(1 - clamp(x), 3);
export const spring = (x) => (x <= 0 ? 0 : 1 - Math.exp(-6 * x) * Math.cos(11 * x)); // mantul pegas (overshoot)
const jit = (t, s) => { const v = Math.sin(Math.floor(t * 30) * 12.9898 + s * 78.233) * 43758.5453; return (v - Math.floor(v)) * 2 - 1; };

/* Nilai 0..1 = tingkat efek (0 = mati) */
export const EFFECT_PRESETS = {
  am:     { mirror: 1, oscillate: 1,   zoom: 1,   swing: 0.7, wave: 0.6, blur: 1,   shake: 0.25, flash: 0.5, rgb: 0, vignette: 0,   whip: 0, grade: 0 },
  capcut: { mirror: 1, oscillate: 0.3, zoom: 0.5, swing: 0,   wave: 0,   blur: 0.5, shake: 1,    flash: 1,   rgb: 1, vignette: 1,   whip: 1, grade: 1 },
  mix:    { mirror: 1, oscillate: 0.6, zoom: 0.8, swing: 0.3, wave: 0.3, blur: 0.8, shake: 0.7,  flash: 0.8, rgb: 0.6, vignette: 0.6, whip: 0.6, grade: 0.7 },
};
/* Variasi otomatis antar klip */
export const autoPreset = (idx) => ['mix', 'am', 'capcut'][idx % 3];
const resolve = (p) => (typeof p === 'string' ? EFFECT_PRESETS[p] || EFFECT_PRESETS.mix : Object.assign({}, EFFECT_PRESETS.mix, p || {}));

/* Interpolasi keyframe (t dinormalisasi 0..1) */
export function evalKf(a, u, def) {
  if (!a || !a.length) return def;
  if (u <= a[0].t) return a[0].v;
  for (let i = 1; i < a.length; i++) if (u <= a[i].t) { const p = a[i - 1], q = a[i], k = (u - p.t) / Math.max(1e-6, q.t - p.t); return p.v + (q.v - p.v) * k; }
  return a[a.length - 1].v;
}

/* Buffer offscreen */
let BUF = null;
function bufs(W, H) {
  if (!BUF || BUF.W !== W || BUF.H !== H) {
    const mk = () => { const c = document.createElement('canvas'); c.width = W; c.height = H; return c; };
    const A = mk(), B = mk(), C = mk();
    BUF = { W, H, A, B, C, a: A.getContext('2d'), b: B.getContext('2d'), c: C.getContext('2d') };
  }
  return BUF;
}

function mediaSize(m) {
  if (!m || !m.el) return null;
  const w = m.type === 'v' ? m.el.videoWidth : m.el.naturalWidth, h = m.type === 'v' ? m.el.videoHeight : m.el.naturalHeight;
  return w && h ? [w, h] : null;
}
/* Gambar satu "ubin" cover di rect (-W/2,-H/2,W,H) */
function tile(c, m, W, H, idx) {
  const sz = mediaSize(m);
  if (!sz) {
    const g = c.createLinearGradient(-W / 2, -H / 2, W / 2, H / 2), h = (idx * 57) % 360;
    g.addColorStop(0, `hsl(${h},70%,40%)`); g.addColorStop(1, `hsl(${h + 60},70%,20%)`);
    c.fillStyle = g; c.fillRect(-W / 2, -H / 2, W, H);
    c.fillStyle = 'rgba(255,255,255,.55)'; c.font = `${W / 9}px system-ui`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText('Foto ' + (idx + 1), 0, 0);
    return;
  }
  const [w, h] = sz, r = Math.max(W / w, H / h), sw = W / r, sh = H / r;
  c.drawImage(m.el, (w - sw) / 2, (h - sh) / 2, sw, sh, -W / 2, -H / 2, W, H);
}
/* Satu layer dengan transformasi; mirror = tiles cermin 3x3 agar tak ada bingkai hitam */
function layer(c, m, W, H, st, idx, mirror) {
  c.save(); c.globalAlpha *= st.a; c.translate(W / 2 + st.ox, H / 2 + st.oy); c.rotate(st.rot); c.scale(st.z, st.z);
  const need = mirror && (st.z < 1.04 || Math.abs(st.ox) + Math.abs(st.oy) > 1 || Math.abs(st.rot) > 0.002);
  if (need) {
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      c.save(); c.translate(dx * W, dy * H); c.scale(dx ? -1 : 1, dy ? -1 : 1); tile(c, m, W, H, idx); c.restore();
    }
  } else tile(c, m, W, H, idx);
  c.restore();
}

/* Keadaan transformasi pada waktu lokal l */
function stateAt(l, progress, P, kf, beat, W, H) {
  let z = 1, ox = 0, oy = 0, rot = 0, a = 1;
  const auto = !kf, lt = Math.max(0, l);
  if (auto) {
    if (P.zoom) { z *= 1 + 0.26 * P.zoom * (1 - spring(lt / 0.5)); z *= 1 + 0.05 * P.zoom * progress; }       // zoom overshoot/spring
    if (P.oscillate) { ox += Math.sin(lt * 5.6) * W * 0.012 * P.oscillate; oy += Math.cos(lt * 4.4) * H * 0.008 * P.oscillate; rot += Math.sin(lt * 3.8) * 0.012 * P.oscillate; }
    z *= 1 + 0.06 * beat * Math.max(P.zoom, 0.4);                                                                // denyut beat
  } else {
    z *= evalKf(kf.scale, progress, 1); rot += evalKf(kf.rotation, progress, 0) * Math.PI / 180; a = clamp(evalKf(kf.alpha, progress, 1));
  }
  if (P.shake) { const k = beat * P.shake * (auto ? 1 : 0.4); ox += jit(l, 1) * W * 0.03 * k; oy += jit(l, 2) * H * 0.02 * k; rot += jit(l, 3) * 0.025 * k; } // beat shake
  return { z, ox, oy, rot, a };
}

function drawTexts(ctx, texts, beat, W, H) {
  const sc = W / 720;
  texts.forEach((x) => {
    ctx.save(); ctx.globalAlpha = clamp(x.alpha ?? 1); ctx.translate(x.x / 100 * W, x.y / 100 * H); ctx.rotate((x.rot || 0) * Math.PI / 180);
    const s = (x.scale ?? 1) * (1 + 0.05 * beat); ctx.scale(s, s);
    ctx.font = `${x.size * sc}px "${x.font}",Impact,sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineWidth = 6 * sc; ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.lineJoin = 'round';
    ctx.strokeText(x.t, 0, 0, W * 0.95); ctx.fillStyle = x.color; ctx.fillText(x.t, 0, 0, W * 0.95); ctx.restore();
  });
}

/**
 * Menggambar satu frame lengkap dengan efek.
 * @param ctx            konteks canvas utama
 * @param media          { el, type:'v'|'i' } atau null (placeholder)
 * @param progress       0..1 posisi di dalam klip
 * @param beatIntensity  0..1 kekuatan hentakan bass saat ini
 * @param effectPreset   'am' | 'capcut' | 'mix' atau objek parameter
 * @param overlayTexts   [{t,font,color,size,x,y,alpha,scale,rot}]
 * @param opts           { lt (detik lokal klip), idx, prev (media klip sebelumnya), kf (keyframe XML), strong (hentakan kuat) }
 */
export function renderFrameWithEffects(ctx, media, progress, beatIntensity, effectPreset, overlayTexts = [], opts = {}) {
  const W = ctx.canvas.width, H = ctx.canvas.height, sc = W / 720;
  const P = resolve(effectPreset), beat = clamp(beatIntensity);
  const lt = opts.lt ?? progress * 2, idx = opts.idx || 0, kf = opts.kf || null, prev = opts.prev || null;
  const { A, B, C, a, b, c } = bufs(W, H);

  /* --- 1. Adegan di buffer A --- */
  a.setTransform(1, 0, 0, 1, 0, 0); a.globalAlpha = 1; a.globalCompositeOperation = 'source-over'; a.fillStyle = '#000'; a.fillRect(0, 0, W, H);
  const TR = 0.2, trans = !!prev && lt < TR, dist = W * (0.5 + 0.5 * P.whip);
  const st = (l) => { const s = stateAt(l, progress, P, kf, beat, W, H); if (prev && l < TR) s.ox += (1 - easeOut(l / TR)) * dist; return s; }; // whip pan / slide masuk
  const s0 = st(lt), s1 = st(lt - 1 / 30), s2 = st(lt - 2 / 30);
  const sp = Math.abs(s0.z - s1.z) * 8 + Math.abs(s0.ox - s1.ox) / W * 3 + Math.abs(s0.rot - s1.rot) * 8, mb = P.blur * clamp(sp);
  a.save();
  if (P.swing) { const sw = Math.sin(lt * 3.6) * 0.035 * P.swing; a.translate(W / 2, -H * 0.15); a.rotate(sw); a.translate(-W / 2, H * 0.15); } // ayunan bandul
  if (trans) layer(a, prev, W, H, { z: 1, ox: -easeOut(lt / TR) * dist, oy: 0, rot: 0, a: 1 }, idx - 1, P.mirror);
  layer(a, media, W, H, s0, idx, P.mirror);
  if (mb > 0.12) { // motion blur: bayangan transparan berlapis
    a.globalAlpha = 0.3 * mb; layer(a, media, W, H, s1, idx, false);
    a.globalAlpha = 0.18 * mb; layer(a, media, W, H, s2, idx, false); a.globalAlpha = 1;
  }
  a.restore();

  /* --- 2. Wave warp (A -> C) --- */
  let src = A;
  const amp = W * 0.02 * P.wave * beat;
  if (amp > 0.6 * sc) {
    c.setTransform(1, 0, 0, 1, 0, 0); c.globalAlpha = 1; c.drawImage(A, 0, 0);
    const sh = Math.max(6, Math.round(10 * sc));
    for (let y = 0; y < H; y += sh) c.drawImage(A, 0, y, W, sh, Math.sin(y / (90 * sc) + lt * 16) * amp, y, W, sh);
    src = C;
  }

  /* --- 3. Komposisi ke kanvas utama --- */
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  const d = Math.round(W * 0.012 * P.rgb * beat * (opts.strong ? 1.6 : 1));
  if (d >= 2) { // RGB split (chromatic aberration)
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); ctx.globalCompositeOperation = 'lighter';
    [['#ff0000', -d], ['#00ff00', 0], ['#0000ff', d]].forEach(([col, dx]) => {
      b.globalCompositeOperation = 'copy'; b.drawImage(src, 0, 0);
      b.globalCompositeOperation = 'multiply'; b.fillStyle = col; b.fillRect(0, 0, W, H); b.globalCompositeOperation = 'source-over';
      ctx.drawImage(B, dx, 0);
    });
    ctx.globalCompositeOperation = 'source-over';
  } else {
    if (P.grade && 'filter' in ctx) ctx.filter = `contrast(${1 + 0.1 * P.grade}) saturate(${1 + 0.14 * P.grade}) brightness(1.02)`; // HD (kontras) + warna
    ctx.drawImage(src, 0, 0); if ('filter' in ctx) ctx.filter = 'none';
  }
  if (P.grade) { ctx.globalCompositeOperation = 'soft-light'; ctx.fillStyle = `rgba(255,160,70,${0.16 * P.grade})`; ctx.fillRect(0, 0, W, H); ctx.globalCompositeOperation = 'source-over'; } // warm glow

  /* --- 4. Vignette pulse & exposure flash --- */
  if (P.vignette) {
    const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.75);
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, `rgba(0,0,0,${clamp((0.28 + 0.35 * beat) * P.vignette, 0, 0.8)})`);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  }
  let fl = 0;
  if (prev && lt < 0.14) fl = 0.6 * (1 - lt / 0.14) * P.flash;
  if (opts.strong) fl = Math.max(fl, 0.4 * beat * P.flash);
  if (fl > 0.01) { ctx.fillStyle = `rgba(255,255,255,${Math.min(fl, 0.75)})`; ctx.fillRect(0, 0, W, H); }

  /* --- 5. Teks --- */
  drawTexts(ctx, overlayTexts, beat, W, H);
}
