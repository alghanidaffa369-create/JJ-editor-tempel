const UA = 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';
const MAX = 8 * 1024 * 1024;

/* ---------- util ---------- */
const isBad = (h) => /^(localhost|0\.0\.0\.0)$/.test(h) || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(':') || /\.(internal|local)$/.test(h);
const okUrl = (u) => { try { const x = new URL(u); return x.protocol === 'https:' && !isBad(x.hostname) ? x : null; } catch { return null; } };
const hostIn = (x, list) => list.some((d) => x.hostname === d || x.hostname.endsWith('.' + d));
const isZip = (b) => b.length > 3 && b[0] === 0x50 && b[1] === 0x4b;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* Ambil URL pertama dari teks bebas (mis. "lihat ini https://vt.tiktok.com/xxx #fyp") */
function pickUrl(s) {
  s = String(s || '');
  let m = s.match(/https?:\/\/[^\s"'<>]+/i);
  if (m) return m[0].replace(/^http:\/\//i, 'https://').replace(/[)\].,;!]+$/, '');
  m = s.match(/(?:[\w-]+\.)*(?:tiktok\.com|alight\.link|alightcreative\.com|alightmotion\.com|capcut\.com)\/?[^\s"'<>]*/i);
  return m ? 'https://' + m[0].replace(/[)\].,;!]+$/, '') : null;
}

async function follow(u, max = 6) {
  let cur = u;
  for (let i = 0; i < max; i++) {
    const x = okUrl(cur);
    if (!x) throw new Error('URL tidak diizinkan');
    const r = await fetch(x, { redirect: 'manual', headers: { 'user-agent': UA, accept: '*/*' } });
    const loc = r.headers.get('location');
    if (r.status >= 300 && r.status < 400 && loc) { cur = new URL(loc, x).toString(); continue; }
    return { r, url: cur };
  }
  throw new Error('Terlalu banyak redirect');
}
async function readBuf(r, limit) {
  const b = Buffer.from(await r.arrayBuffer());
  if (b.length > limit) throw new Error('File terlalu besar');
  return b;
}

/* ---------- TikTok (tikwm) ---------- */
async function handleTikTok(u) {
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch('https://www.tikwm.com/api/?url=' + encodeURIComponent(u.toString()), { headers: { 'user-agent': UA } });
      const j = await r.json();
      if (j && j.code === 0 && j.data) {
        const abs = (p) => (!p ? '' : p.startsWith('/') ? 'https://www.tikwm.com' + p : p);
        return { ok: true, type: 'tiktok', audioUrl: abs(j.data.music || (j.data.music_info && j.data.music_info.play)), videoUrl: abs(j.data.play), title: j.data.title || '' };
      }
    } catch (e) { /* coba lagi */ }
    await sleep(1300); // tikwm membatasi 1 permintaan/detik
  }
  return { ok: false, fallback: false, reason: 'tikwm_failed' };
}

/* ---------- Alight Motion ---------- */
async function toText(buf) {
  let text = null;
  if (isZip(buf)) {
    try {
      const { default: JSZip } = await import('jszip'); // dimuat hanya saat perlu
      const z = await JSZip.loadAsync(buf);
      const names = Object.keys(z.files).filter((n) => !z.files[n].dir);
      const pick = names.find((n) => /\.xml$/i.test(n)) || names.find((n) => /project|\.json$/i.test(n));
      if (pick) text = await z.file(pick).async('string');
    } catch (e) { return null; }
  } else text = buf.toString('utf8');
  if (!text) return null;
  text = text.replace(/^\uFEFF/, '');
  return /^\s*[<{]/.test(text) && text.length <= 4_000_000 ? text : null;
}
async function handleAlight(u) {
  try {
    const { r } = await follow(u.toString());
    const buf = await readBuf(r, MAX);
    const ct = r.headers.get('content-type') || '';
    const html = !isZip(buf) && (/text\/html/.test(ct) || /^\s*<(!doctype|html)/i.test(buf.toString('utf8', 0, 200)));
    const cands = [];
    if (!html) cands.push(buf);
    else {
      const page = buf.toString('utf8').replace(/\\u0026/g, '&').replace(/\\\//g, '/').replace(/&amp;/g, '&');
      const re = /https?:\/\/[^\s"'<>\\]+?\.(?:alightmotion|xml)(?:\?[^\s"'<>\\]*)?|https?:\/\/firebasestorage\.googleapis\.com[^\s"'<>\\]+/gi;
      for (const x of [...new Set(page.match(re) || [])].slice(0, 4)) {
        try { const d = await follow(x); cands.push(await readBuf(d.r, MAX)); } catch (e) { /* lewati */ }
      }
    }
    for (const c of cands) { const xml = await toText(c); if (xml) return { ok: true, type: 'am', xmlText: xml }; }
  } catch (e) { /* jatuh ke fallback */ }
  return { ok: false, fallback: true, reason: 'am_protected' };
}

/* ---------- Handler ---------- */
export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    const q = req.query || {};
    let body = req.body; if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
    body = body && typeof body === 'object' ? body : {};

    /* Proxy audio/video kecil agar bisa direkam tanpa blokir CORS */
    if (q.proxy) {
      try {
        const { r } = await follow(String(q.proxy));
        const ct = r.headers.get('content-type') || '';
        if (!/^(audio|video)\//.test(ct) && !/octet-stream/.test(ct)) return res.status(415).json({ ok: false, reason: 'bukan_media' });
        const b = await readBuf(r, 4 * 1024 * 1024);
        res.setHeader('Content-Type', ct);
        return res.status(200).send(b);
      } catch (e) { return res.status(502).json({ ok: false, reason: 'proxy_failed', detail: e.message }); }
    }

    const link = pickUrl(q.url || body.url);
    const u = link && okUrl(link);
    if (!u) return res.status(200).json({ ok: false, fallback: true, reason: 'bad_url' });

    if (hostIn(u, ['tiktok.com'])) return res.status(200).json(await handleTikTok(u));
    if (hostIn(u, ['capcut.com'])) return res.status(200).json({ ok: false, fallback: true, reason: 'capcut_protected' });
    if (hostIn(u, ['alightcreative.com', 'alight.link', 'alightmotion.com'])) return res.status(200).json(await handleAlight(u));
    return res.status(200).json({ ok: false, fallback: true, reason: 'unsupported' });
  } catch (e) {
    return res.status(200).json({ ok: false, fallback: true, reason: 'server_error', detail: e.message });
  }
}
