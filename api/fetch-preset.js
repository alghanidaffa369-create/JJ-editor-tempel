import JSZip from 'jszip';

const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/124 Mobile Safari/537.36';
const MAX = 8 * 1024 * 1024;

const isBad = (h) => /^(localhost|0\.0\.0\.0)$/.test(h) || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(':') || /\.(internal|local)$/.test(h);
const okUrl = (u) => { try { const x = new URL(u); return x.protocol === 'https:' && !isBad(x.hostname) ? x : null; } catch { return null; } };
const hostIn = (x, list) => list.some((d) => x.hostname === d || x.hostname.endsWith('.' + d));
const isZip = (b) => b.length > 3 && b[0] === 0x50 && b[1] === 0x4b;

async function follow(u, max = 6) {
  let cur = u;
  for (let i = 0; i < max; i++) {
    const x = okUrl(cur);
    if (!x) throw new Error('URL tidak diizinkan');
    const r = await fetch(x, { redirect: 'manual', headers: { 'user-agent': UA } });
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

async function sendProject(buf, res) {
  let text, file = null;
  if (isZip(buf)) {
    const z = await JSZip.loadAsync(buf);
    const names = Object.keys(z.files).filter((n) => !z.files[n].dir);
    file = names.find((n) => /\.xml$/i.test(n)) || names.find((n) => /project|\.json$/i.test(n));
    if (!file) return res.status(422).json({ error: 'zip_no_project', message: 'Arsip tidak berisi file proyek yang dikenali.', files: names.slice(0, 20) });
    text = await z.file(file).async('string');
  } else text = buf.toString('utf8');
  if (!/^\s*[<{]/.test(text)) return res.status(422).json({ error: 'format_unknown', message: 'Isi file bukan XML/JSON yang bisa dibaca.' });
  if (text.length > 4_000_000) return res.status(413).json({ error: 'too_large', message: 'Proyek terlalu besar untuk diproses.' });
  return res.status(200).json({ kind: 'alight', file, text });
}

async function alight(u, res) {
  let { r } = await follow(u.toString());
  let buf = await readBuf(r, MAX);
  const ct = r.headers.get('content-type') || '';
  const html = !isZip(buf) && (/text\/html/.test(ct) || /^\s*<(!doctype|html)/i.test(buf.toString('utf8', 0, 200)));
  if (html) {
    const m = buf.toString('utf8').match(/https?:\\?\/\\?\/[^\s"'<>\\]+?\.(?:alightmotion|xml)(?:\?[^\s"'<>\\]*)?/i);
    if (!m) return res.status(422).json({ error: 'no_download', message: 'Halaman link tidak menyediakan file proyek yang bisa diunduh langsung. Ekspor XML dari Alight Motion lalu unggah manual.' });
    ({ r } = await follow(m[0].replace(/\\\//g, '/').replace(/&amp;/g, '&')));
    buf = await readBuf(r, MAX);
  }
  return sendProject(buf, res);
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  const { url, proxy } = req.query;
  try {
    /* Proxy media kecil (audio) agar bisa direkam di browser tanpa blokir CORS */
    if (proxy) {
      const { r } = await follow(String(proxy));
      const ct = r.headers.get('content-type') || '';
      if (!/^(audio|video)\//.test(ct) && !/octet-stream/.test(ct)) return res.status(415).json({ error: 'Bukan file media' });
      const b = await readBuf(r, 4 * 1024 * 1024);
      res.setHeader('Content-Type', ct);
      return res.status(200).send(b);
    }
    const u = okUrl(String(url || ''));
    if (!u) return res.status(400).json({ error: 'bad_url', message: 'Link tidak valid (harus https).' });

    if (hostIn(u, ['tiktok.com'])) {
      const r = await fetch('https://www.tikwm.com/api/?url=' + encodeURIComponent(u.toString()), { headers: { 'user-agent': UA } });
      const j = await r.json();
      if (!j || j.code !== 0 || !j.data) return res.status(502).json({ error: 'tikwm', message: (j && j.msg) || 'Layanan TikTok tidak merespons.' });
      const abs = (p) => (!p ? '' : p.startsWith('/') ? 'https://www.tikwm.com' + p : p);
      return res.status(200).json({ kind: 'tiktok', title: j.data.title || '', video: abs(j.data.play), music: abs(j.data.music || (j.data.music_info && j.data.music_info.play)) });
    }
    if (hostIn(u, ['capcut.com'])) {
      return res.status(422).json({ error: 'capcut_closed', message: 'Template CapCut tertutup dan tidak menyediakan file proyek.' });
    }
    if (hostIn(u, ['alight.link', 'alightcreative.com', 'alightmotion.com'])) return alight(u, res);
    return res.status(400).json({ error: 'unsupported', message: 'Link ini belum didukung.' });
  } catch (e) {
    return res.status(502).json({ error: 'fetch_failed', message: e.message });
  }
}
