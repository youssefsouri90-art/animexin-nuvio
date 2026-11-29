/**
 * WitAnime (witanime.site) - Nuvio provider  v0.3.0
 * Flow: search -> /watch/<slug>/<ep> (csrf+cookies) -> POST .../sources -> POST /watch/stream-source/<token>
 *   -> GET /watch/stream-gate/<token> (302 to the host) -> host extractor (mp4upload, mediafire)
 * v0.3.0: compact title match (Mushishi vs Mushi-Shi), quality-first unlock order,
 *         retry on 429, SHOW_ERRORS entry so you can see the reason inside Nuvio.
 */
const SITE = 'https://witanime.site';
const TMDB_KEY = '4d15cca3b68f75e9a08080dbe6a0568b';
const VER = '0.3.0';
const DEBUG = false;
const SHOW_ERRORS = true;   // when nothing is found, return one fake entry whose name explains why (set false when done)
const MAX_UNLOCKS = 6;      // site limit is ~20 requests/minute (each unlock = 2 requests)
const FAST_VIDEA = true;    // videa first; if it returns streams, skip every other host (fastest)
const MAX_GENERIC = 2;      // unlock budget for hosts without a dedicated extractor

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CH = {
  'sec-ch-ua': '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"'
};
const AL = 'ar,en-US;q=0.9,en;q=0.8';
const QUALITY = { '4K': '2160p', FHD: '1080p', HD: '720p', SD: '480p' };
const LANG = { jp: 'JP', kr: 'KR', en: 'EN', es: 'ES', cn: 'CN', ar: 'AR' };

let LAST_ERR = '';
let ERRS = [];
function log() { if (DEBUG) console.log.apply(console, ['[WitAnime]'].concat([].slice.call(arguments))); }
function fail(m) { m = String(m).slice(0, 80); LAST_ERR = m; ERRS.push(m); log('fail', m); }
function sleep(ms) { return new Promise(function (r) { if (typeof setTimeout === 'function') setTimeout(r, ms); else r(); }); }

/* ---------- cookies ---------- */
let JAR = {};
function absorb(res) {
  try {
    const sc = res && res.headers && res.headers.get && res.headers.get('set-cookie');
    if (!sc) return;
    const re = /(XSRF-TOKEN|witanime-session)=([^;,\s]+)/g; let m;
    while ((m = re.exec(sc))) JAR[m[1]] = m[2];
  } catch (e) {}
}
function cookieHeader() {
  const k = Object.keys(JAR);
  return k.length ? k.map(function (n) { return n + '=' + JAR[n]; }).join('; ') : '';
}
async function req(url, opts) {
  opts = opts || {};
  const h = Object.assign({}, opts.headers || {});
  const c = cookieHeader();
  const own = String(url).indexOf(SITE) === 0;
  if (c && own) h['Cookie'] = c;
  let res = await fetch(url, Object.assign({}, opts, { headers: h }));
  if (own) absorb(res);
  if (own && res.status === 429) {            // rate limited: wait once and retry
    await sleep(4000);
    res = await fetch(url, Object.assign({}, opts, { headers: h }));
    absorb(res);
  }
  return res;
}

/* ---------- headers ---------- */
function docHeaders(ref) {
  return Object.assign({
    'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': AL, 'Upgrade-Insecure-Requests': '1',
    'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': ref ? 'same-origin' : 'none', 'Sec-Fetch-User': '?1'
  }, CH, ref ? { 'Referer': ref } : {});
}
function apiHeaders(csrf, ref) {
  return Object.assign({
    'User-Agent': UA, 'Accept': 'application/json', 'Accept-Language': AL, 'X-CSRF-TOKEN': csrf,
    'Origin': SITE, 'Referer': ref, 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty'
  }, CH);
}
function hostHeaders(ref) {
  return { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': AL, 'Referer': ref };
}

/* ---------- helpers ---------- */
function norm(s) {
  return String(s || '').toLowerCase().replace(/['\u2019]/g, '').replace(/&amp;/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();
}
function compact(s) { return norm(s).replace(/ /g, ''); }
function uniq(a) { const s = {}; return a.filter(function (x) { x = String(x || '').trim(); if (!x || s[norm(x) || x]) return false; s[norm(x) || x] = 1; return true; }); }
function seasonMark(t) {
  t = ' ' + norm(t) + ' ';
  let m = /\bseason (\d+)\b/.exec(t) || /\b(\d+)(?:st|nd|rd|th) season\b/.exec(t) || /\bpart (\d+)\b/.exec(t);
  if (m) return parseInt(m[1], 10);
  if (/ iii /.test(t)) return 3; if (/ ii /.test(t)) return 2;
  return null;
}
function b64(s) {
  const c = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  s = String(s).replace(/[^A-Za-z0-9+/]/g, ''); let out = '', bits = 0, v = 0;
  for (let i = 0; i < s.length; i++) { v = (v << 6) | c.indexOf(s[i]); bits += 6; if (bits >= 8) { bits -= 8; out += String.fromCharCode((v >> bits) & 255); } }
  return out;
}
function unpack(src) {
  const m = /\}\('([\s\S]*)',\s*(\d+),\s*(\d+),\s*'([\s\S]*?)'\.split\('\|'\)/.exec(src);
  if (!m) return '';
  const p = m[1].replace(/\\'/g, "'"), a = parseInt(m[2], 10); let c = parseInt(m[3], 10); const k = m[4].split('|');
  function e(n) { return (n < a ? '' : e(parseInt(n / a, 10))) + ((n = n % a) > 35 ? String.fromCharCode(n + 29) : n.toString(36)); }
  const d = {}; while (c--) d[e(c)] = k[c] || e(c);
  return p.replace(/\b\w+\b/g, function (w) { return d[w] || w; });
}

/* ---------- TMDB ---------- */
async function tmdbInfo(rawId, type) {
  let id = String(rawId == null ? '' : rawId).trim();
  const kind = type === 'movie' ? 'movie' : 'tv';
  const imdb = /tt\d{5,}/.exec(id);
  if (imdb) {
    const f = await (await fetch('https://api.themoviedb.org/3/find/' + imdb[0] + '?api_key=' + TMDB_KEY + '&external_source=imdb_id')).json();
    const l = (kind === 'movie' ? f.movie_results : f.tv_results) || [];
    if (!l.length) throw new Error('imdb id not on TMDB');
    id = String(l[0].id);
  } else {
    const n = /(\d+)\s*$/.exec(id.replace(/^tmdb[:\-]?/i, ''));
    if (!n) throw new Error('unrecognised id: ' + id);
    id = n[1];
  }
  const r = await fetch('https://api.themoviedb.org/3/' + kind + '/' + id + '?api_key=' + TMDB_KEY + '&language=en-US&append_to_response=alternative_titles');
  if (!r.ok) throw new Error('TMDB HTTP ' + r.status);
  const j = await r.json();
  const alt = (j.alternative_titles && (j.alternative_titles.results || j.alternative_titles.titles)) || [];
  const titles = [j.name || j.title, j.original_name || j.original_title];
  alt.forEach(function (a) { if (a && a.title && /^(US|GB|JP)$/.test(a.iso_3166_1 || '')) titles.push(a.title); });
  return {
    titles: uniq(titles),
    year: String(j.release_date || j.first_air_date || '').slice(0, 4),
    seasons: (j.seasons || []).map(function (s) { return { n: s.season_number, count: s.episode_count }; })
  };
}
function absoluteEpisode(info, season, episode) {
  let sum = 0;
  info.seasons.forEach(function (s) { if (s.n > 0 && s.n < season) sum += s.count || 0; });
  return sum + episode;
}

/* ---------- site search ---------- */
function parseSearch(html) {
  const out = [], seen = {};
  const parts = String(html || '').split('data-preview-card');
  parts.shift();
  parts.forEach(function (p) {
    p = p.slice(0, 3500);
    const h = /href="https?:\/\/[^"\/]+\/(anime|movie)\/([a-z0-9\-]+)"/.exec(p); if (!h) return;
    const key = h[1] + '/' + h[2]; if (seen[key]) return; seen[key] = 1;
    const alt = /alt="([^"]*)"/.exec(p);
    const year = /\b((?:19|20)\d{2})\b/.exec(p.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replace(/https?:\S+/g, ''));
    out.push({ kind: h[1], slug: h[2], title: alt ? alt[1].replace(/&amp;/g, '&').replace(/&#039;/g, "'") : h[2].replace(/-/g, ' '), year: year ? year[1] : '' });
  });
  return out;
}
function score(c, titles, year, type) {
  const nc = norm(c.title), cc = compact(c.title) || compact(c.slug); let best = 0;
  titles.forEach(function (t, i) {
    const nt = norm(t), ct = compact(t); if (!nt) return; const w = i === 0 ? 1.05 : 1;
    if (nc === nt || (ct.length > 3 && cc === ct)) best = Math.max(best, 1 * w);          // "mushishi" == "mushi shi"
    else if (nc.indexOf(nt) === 0 || nt.indexOf(nc) === 0) best = Math.max(best, 0.85 * w);
    else if (ct.length > 3 && cc.length > 3 && (cc.indexOf(ct) === 0 || ct.indexOf(cc) === 0)) best = Math.max(best, 0.85 * w);
    else if (nc.indexOf(nt) >= 0 || nt.indexOf(nc) >= 0) best = Math.max(best, 0.7 * w);
    else if (ct.length > 3 && cc.length > 3 && (cc.indexOf(ct) >= 0 || ct.indexOf(cc) >= 0)) best = Math.max(best, 0.7 * w);
    else {
      const toks = nt.split(' ').filter(function (x) { return x.length > 2; });
      if (toks.length) { let m = 0; toks.forEach(function (x) { if ((' ' + nc + ' ').indexOf(' ' + x + ' ') >= 0) m++; }); best = Math.max(best, (m / toks.length) * 0.75 * w); }
    }
  });
  if (best <= 0) return -1;
  if (type === 'movie') best += c.kind === 'movie' ? 0.15 : -0.1; else best += c.kind === 'anime' ? 0.1 : -0.3;
  if (year && c.year) { const d = Math.abs(parseInt(year, 10) - parseInt(c.year, 10)); best += d === 0 ? 0.12 : d <= 1 ? 0.04 : -0.1; }
  return best;
}
async function searchSite(q) {
  const res = await req(SITE + '/search?q=' + encodeURIComponent(q), { headers: docHeaders(SITE + '/') });
  if (!res.ok) throw new Error('search HTTP ' + res.status);
  return parseSearch(await res.text());
}

/* ---------- watch session ---------- */
async function openSession(kind, slug, ep) {
  const url = kind === 'movie' ? SITE + '/watch/movie/' + slug : SITE + '/watch/' + slug + '/' + ep;
  const res = await req(url, { headers: docHeaders(SITE + '/') });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('watch HTTP ' + res.status);
  const html = await res.text();
  const csrf = (/name="csrf-token" content="([^"]+)"/.exec(html) || [])[1];
  if (!csrf) throw new Error('no csrf token');
  let src = (/sourcesUrl\s*:\s*'([^']+)'/.exec(html) || [])[1];
  src = src ? src.replace(/\\\//g, '/') : (new URL(url).pathname + '/sources');
  return { url: url, csrf: csrf, sourcesUrl: src.charAt(0) === '/' ? SITE + src : src };
}
async function getSources(s) {
  const res = await req(s.sourcesUrl, { method: 'POST', headers: apiHeaders(s.csrf, s.url) });
  if (!res.ok) throw new Error('sources HTTP ' + res.status);
  return res.json();
}
async function unlock(s, token, download) {
  const base = download ? 'download' : 'stream';
  const r1 = await req(SITE + '/watch/' + base + '-source/' + token, { method: 'POST', headers: apiHeaders(s.csrf, s.url) });
  let b1 = ''; try { b1 = await r1.text(); } catch (e) {}
  if (!r1.ok) throw new Error(base + '-source HTTP ' + r1.status + ' ' + b1.replace(/\s+/g, ' ').slice(0, 40));
  // some responses may already carry the final link
  let direct = null; try { const j = JSON.parse(b1); direct = j && (j.url || j.link || j.redirect); } catch (e) {}
  const gate = SITE + '/watch/' + base + '-gate/' + token;
  const variants = [
    function () { const h = docHeaders(null); h['Sec-Fetch-Dest'] = 'iframe'; h['Sec-Fetch-Site'] = 'same-origin'; delete h['Sec-Fetch-User']; return h; },
    function () { const h = docHeaders(s.url); h['Sec-Fetch-Dest'] = 'iframe'; delete h['Sec-Fetch-User']; return h; },
    function () { return docHeaders(s.url); }
  ];
  let lastStatus = 0;
  for (let v = 0; v < variants.length; v++) {
    const res = await req(gate, { redirect: 'manual', headers: variants[v]() });
    lastStatus = res.status;
    let loc = res.headers && res.headers.get && res.headers.get('location');
    let body = null;
    if (!loc) {
      try { body = await res.text(); } catch (e) { body = ''; }
      const mr = /http-equiv="refresh"[^>]*url='([^']+)'/i.exec(body || '');
      if (mr) loc = mr[1].replace(/&amp;/g, '&');
    }
    if (!loc && res.url && res.url !== gate) loc = res.url;
    if (loc) return { url: loc, body: body };
    if (res.status !== 404) break;
  }
  if (direct && /^https?:/.test(direct)) return { url: direct, body: null };
  throw new Error('gate ' + lastStatus + ' src:' + b1.replace(/\s+/g, ' ').slice(0, 40));
}

/* ---------- host extractors ---------- */
async function extractMp4Upload(url) {
  const res = await fetch(url, { headers: hostHeaders('https://www.mp4upload.com/') });
  if (!res.ok) throw new Error('mp4upload HTTP ' + res.status);
  const html = await res.text();
  const texts = [html];
  const pk = /eval\(function\(p,a,c,k,e,[\s\S]*?\.split\('\|'\)[^\n]*/.exec(html);
  if (pk) { const u = unpack(pk[0]); if (u) texts.push(u); }
  for (let i = 0; i < texts.length; i++) {
    const t = texts[i].replace(/\\\//g, '/');
    const m = /https?:\/\/[a-z0-9.\-]*mp4upload\.com(?::\d+)?\/d\/[^"'\s<>]+\.mp4/i.exec(t) || /src\s*[:(]\s*["'](https?:\/\/[^"']+\.mp4[^"']*)["']/i.exec(t);
    if (m) return { url: m[1] || m[0], headers: { 'User-Agent': UA, 'Referer': 'https://www.mp4upload.com/' } };
  }
  return null;
}
async function extractMediafire(url) {
  const res = await fetch(url, { headers: hostHeaders('https://www.mediafire.com/') });
  if (!res.ok) throw new Error('mediafire HTTP ' + res.status);
  const html = await res.text();
  const sc = /data-scrambled-url="([^"]+)"/.exec(html);
  let link = sc ? b64(sc[1]) : '';
  if (!/^https?:\/\//.test(link)) { const m = /https?:\/\/download\d*\.mediafire\.com\/[^\s"'<>]+/.exec(html); link = m ? m[0] : ''; }
  return link ? { url: link.replace(/&amp;/g, '&'), headers: { 'User-Agent': UA, 'Referer': 'https://www.mediafire.com/' } } : null;
}
/* ---------- videa.hu (same scheme as yt-dlp's VideaIE) ---------- */
const VIDEA_SECRET = 'xHb0ZvME5q8CBcoQi6AngerDu3FGO9fkUlwPmLVY_RTzj2hJIS4NasXWKy1td7p';
function rc4(bin, key) {
  const S = []; let i, j = 0, out = '';
  for (i = 0; i < 256; i++) S[i] = i;
  for (i = 0; i < 256; i++) { j = (j + S[i] + key.charCodeAt(i % key.length)) % 256; const t = S[i]; S[i] = S[j]; S[j] = t; }
  i = 0; j = 0;
  for (let m = 0; m < bin.length; m++) {
    i = (i + 1) % 256; j = (j + S[i]) % 256; const t = S[i]; S[i] = S[j]; S[j] = t;
    out += String.fromCharCode(S[(S[i] + S[j]) % 256] ^ bin.charCodeAt(m));
  }
  return out;
}
function videaId(url) {
  let m = /[?&]v=([A-Za-z0-9]+)/.exec(url) || /\/player\/v\/([A-Za-z0-9]+)/.exec(url) || /\/(?:player|embed)\/([A-Za-z0-9]{6,})/.exec(url) || /-([A-Za-z0-9]{8,})(?:[?#].*)?$/.exec(url);
  return m ? m[1] : null;
}
function xmlAttr(a, n) { const m = new RegExp(n + '="([^"]*)"').exec(a); return m ? m[1] : ''; }
async function extractVidea(url) {
  const id = videaId(url);
  if (!id) throw new Error('videa: no id in ' + url.slice(0, 50));
  const H = { 'User-Agent': UA, 'Accept-Language': AL, 'Referer': 'https://videa.hu/' };
  const pr = await fetch('https://videa.hu/player?v=' + id, { headers: H });
  if (!pr.ok) throw new Error('videa player HTTP ' + pr.status);
  const page = await pr.text();
  const nm = /_xt\s*=\s*"([^"]+)"/.exec(page);
  if (!nm) throw new Error('videa: no nonce');
  const nonce = nm[1], l = nonce.slice(0, 32), sx = nonce.slice(32); let result = '';
  for (let i = 0; i < 32; i++) {
    let k = i - (VIDEA_SECRET.indexOf(l.charAt(i)) - 31);
    k = ((k % sx.length) + sx.length) % sx.length;
    result += sx.charAt(k);
  }
  let seed = ''; const al = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  for (let i = 0; i < 8; i++) seed += al.charAt(Math.floor(Math.random() * al.length));
  const xr = await fetch('https://videa.hu/player/xml?platform=desktop&v=' + id + '&_s=' + seed + '&_t=' + result.slice(0, 16), { headers: H });
  if (!xr.ok) throw new Error('videa xml HTTP ' + xr.status);
  let body = await xr.text();
  if (body.indexOf('<?xml') !== 0) {
    const xs = xr.headers && xr.headers.get && xr.headers.get('x-videa-xs');
    if (!xs) throw new Error('videa: no x-videa-xs');
    body = rc4(b64(body.trim()), result.slice(16) + seed + xs);
  }
  const er = /<error[^>]*>([^<]*)</.exec(body); if (er && !/<video_source/.test(body)) throw new Error('videa: ' + er[1].slice(0, 40));
  const out = [], re = /<video_source\b([^>]*)>([^<]*)<\/video_source>/g; let m;
  while ((m = re.exec(body))) {
    let u = m[2].replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').trim(); if (!u) continue;
    if (u.indexOf('//') === 0) u = 'https:' + u;
    const name = xmlAttr(m[1], 'name'), exp = xmlAttr(m[1], 'exp');
    const hm = new RegExp('<hash_value_' + name + '>([^<]*)<').exec(body);
    if (hm && exp) u += (u.indexOf('?') >= 0 ? '&' : '?') + 'md5=' + hm[1].trim() + '&expires=' + exp;
    out.push({ url: u, height: parseInt(xmlAttr(m[1], 'height'), 10) || 0, headers: { 'User-Agent': UA, 'Referer': 'https://videa.hu/' } });
  }
  out.sort(function (a, b) { return b.height - a.height; });
  return out;
}

/* ---------- generic: look for a direct mp4 / m3u8 in the embed page (yonaplay, soraplay, hgcloud, rf ...) ---------- */
async function extractGeneric(url) {
  const origin = (/^(https?:\/\/[^\/]+)/.exec(url) || [])[1] || SITE;
  const res = await fetch(url, { headers: hostHeaders(SITE + '/') });
  if (!res.ok) throw new Error('generic HTTP ' + res.status + ' ' + origin.replace(/^https?:\/\//, ''));
  const html = await res.text();
  const texts = [html];
  const pk = /eval\(function\(p,a,c,k,e,[\s\S]*?\.split\('\|'\)[^\n]*/.exec(html);
  if (pk) { const u = unpack(pk[0]); if (u) texts.push(u); }
  for (let i = 0; i < texts.length; i++) {
    const t = texts[i].replace(/\\\//g, '/');
    const m = /https?:\/\/[^\s"'<>\\]+\.m3u8[^\s"'<>\\]*/i.exec(t) || /https?:\/\/[^\s"'<>\\]+\.mp4[^\s"'<>\\]*/i.exec(t);
    if (m) return { url: m[0].replace(/&amp;/g, '&'), headers: { 'User-Agent': UA, 'Referer': origin + '/' } };
  }
  throw new Error('generic: no link in ' + origin.replace(/^https?:\/\//, ''));
}
const EXTRACTORS = { videa: extractVidea, mp4upload: extractMp4Upload, mediafire: extractMediafire };
const RANK = { videa: 0, mp4upload: 1, mediafire: 2 };

/* ---------- main ---------- */
async function locate(info, type, season, episode) {
  const t0 = info.titles[0] || '', queries = [];
  if (type === 'tv' && season > 1) { queries.push(t0 + ' season ' + season); }
  queries.push(t0); if (info.titles[1]) queries.push(info.titles[1]);
  // last resort: first word of the title ("Mushi" for "Mushi-Shi"), fuzzy score decides
  const fw = norm(t0).split(' ')[0]; if (fw && fw.length >= 4 && fw !== norm(t0)) queries.push(fw);
  const tried = {};
  for (let qi = 0; qi < queries.length && qi < 4; qi++) {
    let cards; try { cards = await searchSite(queries[qi]); } catch (e) { fail(e.message); continue; }
    let best = null, bs = 0.45;
    cards.forEach(function (c) { const s = score(c, info.titles, info.year, type); if (s > bs) { best = c; bs = s; } });
    if (!best) { fail('no card for "' + queries[qi] + '" (' + cards.length + ')'); continue; }
    if (tried[best.kind + best.slug]) continue; tried[best.kind + best.slug] = 1;
    log('match', best.title, best.kind, best.slug, bs.toFixed(2));
    let ep = episode;
    if (type === 'tv') {
      const mark = seasonMark(best.title);
      if (mark && mark === season) ep = episode;
      else if (mark && mark !== season) continue;
      else ep = absoluteEpisode(info, season, episode);
    }
    const attempts = type === 'tv' && ep !== episode ? [ep, episode] : [ep];
    for (let i = 0; i < attempts.length; i++) {
      const s = await openSession(type === 'movie' && best.kind === 'movie' ? 'movie' : 'anime', best.slug, attempts[i]);
      if (s) return s;
    }
    fail('matched "' + best.slug + '" but ep ' + attempts.join('/') + ' 404');
  }
  return null;
}

function errEntry(extra) {
  const msg = 'WitAnime \u2716 ' + (extra ? extra + ' | ' : '') + ERRS.slice(-3).join(' ; ');
  return [{ name: msg, title: msg, url: 'https://witanime.site/', quality: 'Unknown', headers: {}, subtitles: [] }];
}

async function getStreams(tmdbId, mediaType, season, episode) {
  LAST_ERR = ''; ERRS = []; JAR = {};
  const type = mediaType === 'movie' ? 'movie' : 'tv';
  const sNum = parseInt(season, 10) || 1, eNum = parseInt(episode, 10) || 1;
  try {
    const info = await tmdbInfo(tmdbId, type);
    const sess = await locate(info, type, sNum, eNum);
    if (!sess) { fail('no match on site'); return SHOW_ERRORS ? errEntry(info.titles[0]) : []; }
    const data = await getSources(sess);

    // quality-first: 4K, FHD, HD, SD; players before downloads inside each quality
    const jobs = [], seenKinds = [];
    ['4K', 'FHD', 'HD', 'SD'].forEach(function (q) {
      const part = [];
      ['players', 'downloads'].forEach(function (grp) {
        ((data[grp] || {})[q] || []).forEach(function (e) {
          seenKinds.push(q + ':' + e.label);
          part.push({ grp: grp, q: q, e: e, rank: RANK[e.label] != null ? RANK[e.label] : 9 });
        });
      });
      part.sort(function (x, y) { return x.rank - y.rank; });   // stable enough: videa, mp4upload, mediafire, then the rest
      part.forEach(function (j) { jobs.push(j); });
    });
    if (FAST_VIDEA) {   // all videa jobs first, other hosts keep their order as fallback
      const vj = jobs.filter(function (j) { return j.e.label === 'videa'; });
      const oj = jobs.filter(function (j) { return j.e.label !== 'videa'; });
      jobs.length = 0; vj.concat(oj).forEach(function (j) { jobs.push(j); });
    }
    const out = [], seenUrl = {}, done = {}; let used = 0, generic = 0;
    for (let i = 0; i < jobs.length && used < MAX_UNLOCKS; i++) {
      const j = jobs[i], known = !!EXTRACTORS[j.e.label];
      if (FAST_VIDEA && out.length && j.e.label !== 'videa') break;
      if (!known && generic >= MAX_GENERIC) continue;
      // videa returns every quality from one unlock, so one token per version/lang is enough
      const dk = j.e.label === 'videa' ? ['videa', j.e.version, j.e.lang].join('|') : [j.e.label, j.e.version, j.e.lang, j.q].join('|');
      if (done[dk]) continue;
      done[dk] = 1; used++; if (!known) generic++;
      try {
        const g = await unlock(sess, j.e.token, j.grp === 'downloads');
        let res = await (EXTRACTORS[j.e.label] || extractGeneric)(g.url);
        if (!res) { fail(j.q + ' ' + j.e.label + ': no link'); continue; }
        if (!Array.isArray(res)) res = [res];
        const ver = j.e.version === 'dub' ? 'Dub' : 'Sub', lang = LANG[j.e.lang] || String(j.e.lang || '').toUpperCase();
        res.forEach(function (st) {
          if (!st || !st.url || seenUrl[st.url]) return; seenUrl[st.url] = 1;
          const label = 'WitAnime \u2022 ' + j.e.label + ' \u2022 ' + ver + ' ' + lang;
          const q = st.height ? st.height + 'p' : (QUALITY[j.q] || j.q);   // real height when the host tells us
          out.push({ name: label, title: label, url: st.url, quality: q, headers: st.headers, subtitles: [] });
        });
      } catch (e) { fail(j.q + ' ' + j.e.label + ': ' + e.message); }
    }
    if (!out.length && SHOW_ERRORS) {
      return errEntry(jobs.length ? seenKinds.join(',') : 'no hosts');
    }
    return out;
  } catch (e) { fail(e.message); return SHOW_ERRORS ? errEntry('') : []; }
}

if (typeof module !== 'undefined' && module.exports) { module.exports = { getStreams: getStreams }; }
if (typeof globalThis !== 'undefined') { globalThis.getStreams = getStreams; }
