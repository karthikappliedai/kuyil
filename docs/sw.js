// Keeps a whole copy of one version of the app on the phone, so it opens with no internet and never mixes
// files from two versions. After changing any file, run `python -m kuyil stamp` to give the copy a new version.
const VERSION = 'ad538f21e33f';
const FILES = ['./', 'air.js', 'fonts.css', 'fonts/arima-400-latin.woff2', 'fonts/arima-400-tamil.woff2', 'fonts/muktamalar-400-latin-ext.woff2', 'fonts/muktamalar-400-latin.woff2', 'fonts/muktamalar-400-tamil.woff2', 'fonts/muktamalar-600-latin-ext.woff2', 'fonts/muktamalar-600-latin.woff2', 'fonts/muktamalar-600-tamil.woff2', 'icon.svg', 'index.html', 'manifest.webmanifest', 'modem.js', 'phone.html', 'phone.js', 'reed-solomon.js', 'score.js', 'show.js', 'store.js', 'style.css', 'wallet.js'];
const NAME = `kuyil-${VERSION}`;

addEventListener('install', (e) => e.waitUntil(
  caches.open(NAME).then((copy) => copy.addAll(FILES.map((file) => new Request(file, { cache: 'reload' })))).then(() => skipWaiting()),
));
addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((names) => Promise.all(names.filter((n) => n.startsWith('kuyil-') && n !== NAME).map((n) => caches.delete(n)))).then(() => clients.claim()),
));
// Answer from the copy on the phone, without waiting for a network that may be weak or gone.
addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/api/')) return;
  e.respondWith(caches.open(NAME).then((copy) => copy.match(e.request, { ignoreSearch: true })).then((kept) => kept || fetch(e.request)));
});
