// Offline cache. Bump CACHE whenever any file below changes so phones pick up the update.
const CACHE = 'hebrew-a1-v10'; // keep the 'hebrew-a1-' prefix: other apps share this origin
const FILES = ['./', 'index.html', 'app.css', 'app.js', 'apkg.js', 'manifest.webmanifest', 'attribution.html',
  'vendor/jszip.min.js', 'vendor/sql-wasm.js', 'vendor/sql-wasm.wasm', 'decks/hebrew-a1.apkg', 'anim/index.json',
  'audio/index.json', 'icons/apple-touch-icon.png', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png'];
const list = async url => { const x = await (await fetch(url)).json(); return Array.isArray(x) ? x : Object.values(x); };
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(async c => {
  await c.addAll(FILES);
  const words = await list('anim/index.json'); // card animations listed there
  await c.addAll(words.map(w => `anim/${encodeURIComponent(w)}.svg`));
  const clips = await list('audio/index.json'); // {spoken text: clip file}
  await c.addAll([...new Set(clips)].map(f => `audio/${encodeURIComponent(f)}`));
}).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('hebrew-a1-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
// Safari asks for audio in byte ranges and won't play a full 200 reply from the worker, so slice it.
async function ranged(req, res) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
  if (!m || (!m[1] && !m[2])) return res;
  const buf = await res.arrayBuffer(), size = buf.byteLength;
  const start = m[1] ? +m[1] : Math.max(0, size - +m[2]), end = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
  if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  return new Response(buf.slice(start, end + 1), { status: 206, headers: {
    'Content-Type': res.headers.get('Content-Type') || 'audio/mp4', 'Content-Range': `bytes ${start}-${end}/${size}`,
    'Content-Length': String(end - start + 1), 'Accept-Ranges': 'bytes' } });
}
self.addEventListener('fetch', e => e.respondWith(caches.match(e.request, { ignoreSearch: true })
  .then(r => r ? (e.request.headers.has('range') ? ranged(e.request, r) : r) : fetch(e.request))));
