// Descarga pósters, fotos de actores e imágenes de cómic desde Wikipedia y genera images.js.
// Uso: node tools/fetch-images.mjs   (solo descarga lo que falta; re-ejecútalo tras editar data.js)
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const window = {};
eval(fs.readFileSync(path.join(root, 'data.js'), 'utf8'));
const D = window.DATA;

const API = 'https://en.wikipedia.org/w/api.php';
const HEADERS = { 'User-Agent': 'LineaMarvel/1.0 (fan timeline image fetcher)' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const slug = s => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

async function get(url) {
  for (let i = 0; ; i++) {
    const res = await fetch(url, { headers: HEADERS });
    if (res.ok) return res;
    if (i === 10 || (res.status !== 429 && res.status < 500)) throw new Error(`${res.status} ${url}`);
    await sleep(1000 * (Number(res.headers.get('retry-after')) || 5 * (i + 1)));
  }
}
const api = async params => (await get(`${API}?${new URLSearchParams({ format: 'json', formatversion: 2, ...params })}`)).json();

// requested title -> search query to try if the title is missing or a disambiguation page
const wanted = new Map();
for (const list of [D.mcu, D.earth, D.multi, D.end, ...[...D.groups.flatMap(g => g.lines), ...D.semi].map(l => l.items)])
  for (const i of list) wanted.set(i.w || i.t, `${i.t} Marvel`);
for (const e of D.comics.items.flatMap(r => [r, ...(r.b?.items || [])]).filter(e => e.t)) {
  wanted.set(e.w, `${e.t} Marvel Comics`);
  for (const [, w] of e.cc || []) wanted.set(w, `${w} Marvel Comics character`);
}
for (const [, w] of D.concepts.flatMap(c => c.ex)) wanted.set(w, `${w} Marvel Comics`);
for (const [, actor, comic, actorWiki] of Object.values(D.chars)) {
  if (actorWiki ?? actor) wanted.set(actorWiki ?? actor, `${actor} actor`);
  if (comic) wanted.set(comic, `${comic} Marvel Comics character`);
}

// pageimages skips some infobox images; read the infobox "image =" field directly instead
const SIZE = 960; // Wikimedia standard thumb step, sharp up to 3x zoom
async function infoboxThumb(title) {
  const wt = (await api({ action: 'parse', page: title, prop: 'wikitext', section: 0 })).parse?.wikitext ?? '';
  const name = wt.match(/\|\s*image\s*=\s*(?:\[\[)?(?:File:|Image:)?([^\n|\]<{]+\.(?:jpe?g|png|gif|webp))/i)?.[1]?.trim();
  if (!name) return;
  const pg = (await api({ action: 'query', titles: `File:${name}`, prop: 'imageinfo', iiprop: 'url', iiurlwidth: SIZE })).query.pages[0];
  return pg.imageinfo?.[0]?.thumburl;
}

async function lookup(titles) {
  const j = await api({ action: 'query', redirects: 1, prop: 'pageimages|pageprops', piprop: 'thumbnail',
    pithumbsize: SIZE, pilicense: 'any', pilimit: 50, ppprop: 'disambiguation', titles: titles.join('|') });
  const alias = {};
  for (const n of [...(j.query.normalized || []), ...(j.query.redirects || [])]) alias[n.from] = n.to;
  const pages = Object.fromEntries(j.query.pages.map(p => [p.title, p]));
  return titles.map(t => { let x = t; for (let n = 0; alias[x] && n < 5; n++) x = alias[x]; return [t, pages[x]]; });
}
const ok = p => p && !p.missing && !p.invalid && !p.pageprops?.disambiguation;

const found = {};
const keys = [...wanted.keys()];
for (let i = 0; i < keys.length; i += 50)
  for (const [t, p] of await lookup(keys.slice(i, i + 50))) found[t] = { p };

for (const [t, f] of Object.entries(found)) {
  if (ok(f.p)) continue;
  const hit = (await api({ action: 'query', list: 'search', srsearch: wanted.get(t), srlimit: 1, srnamespace: 0 })).query.search[0];
  if (hit) found[t] = { p: (await lookup([hit.title]))[0][1], searched: true };
}

fs.mkdirSync(path.join(root, 'img', 'hd'), { recursive: true });
const IMG = {};
const report = [];
for (const [t, { p, searched }] of Object.entries(found)) {
  const src = ok(p) && (p.thumbnail?.source || await infoboxThumb(p.title));
  report.push(`${src ? '  ' : '!!'} ${t} -> ${p?.title ?? '(no encontrado)'}${searched ? ' [búsqueda]' : ''}${src ? '' : ' [sin imagen]'}`);
  if (!src) continue;
  const file = `img/hd/${slug(p.title)}${path.extname(new URL(src).pathname).toLowerCase() || '.jpg'}`;
  if (!fs.existsSync(path.join(root, file))) {
    fs.writeFileSync(path.join(root, file), Buffer.from(await (await get(src)).arrayBuffer()));
    await sleep(1000); // ponytail: upload.wikimedia.org throttles bursts with 429
  }
  IMG[t] = file;
}

const keep = new Set(Object.values(IMG).map(f => path.basename(f)));
for (const f of fs.readdirSync(path.join(root, 'img', 'hd'))) if (!keep.has(f)) fs.rmSync(path.join(root, 'img', 'hd', f));

fs.writeFileSync(path.join(root, 'images.js'), `// Generado por tools/fetch-images.mjs. No editar a mano.\nwindow.IMG = ${JSON.stringify(IMG, null, 1)};\n`);
fs.writeFileSync(path.join(root, 'tools', 'report.txt'), report.sort().join('\n') + '\n');
console.log(`${Object.keys(IMG).length}/${keys.length} imágenes. Revisa tools/report.txt (!! = falta, [búsqueda] = verificar).`);
