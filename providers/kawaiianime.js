/**
 * KawaiiAnime (kawaiianime.cc) - Nuvio provider  v0.1.0
 * Flow: TMDB -> titles -> AniList (id, season chain) -> GET /api/miruro?anilistId&ep&category=sub
 *   -> direct mp4 (Referer kawaiianime.cc) + Arabic/English .vtt subtitles
 */
const SITE = 'https://kawaiianime.cc';
const TMDB_KEY = '4d15cca3b68f75e9a08080dbe6a0568b';
const VER = '0.1.0';
const DEBUG = false;
const SHOW_ERRORS = true;   // when nothing is found, return one entry whose name explains why (set false when done)

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
let ERRS = [];
function log() { if (DEBUG) console.log.apply(console, ['[KawaiiAnime]'].concat([].slice.call(arguments))); }
function fail(m) { m = String(m).slice(0, 80); ERRS.push(m); log('fail', m); }

/* ---------- helpers ---------- */
function norm(s) {
  return String(s || '').toLowerCase().replace(/['\u2019]/g, '').replace(/&amp;/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();
}
function compact(s) { return norm(s).replace(/ /g, ''); }
function uniq(a) { const s = {}; return a.filter(function (x) { x = String(x || '').trim(); const k = norm(x) || x; if (!x || s[k]) return false; s[k] = 1; return true; }); }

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

/* ---------- AniList (direct, then through the site's own proxy) ---------- */
const MEDIA = 'id format episodes startDate{year} title{romaji english native} synonyms ' +
  'relations{edges{relationType node{id format episodes startDate{year} title{romaji english}}}}';

async function gql(query, variables) {
  const body = JSON.stringify({ query: query, variables: variables });
  const targets = [
    ['https://graphql.anilist.co', { 'Content-Type': 'application/json', 'Accept': 'application/json' }],
    [SITE + '/api/anilist', { 'Content-Type': 'application/json', 'x-subtitle-lang': 'arabic', 'Referer': SITE + '/', 'User-Agent': UA }]
  ];
  let last = '';
  for (let i = 0; i < targets.length; i++) {
    try {
      const res = await fetch(targets[i][0], { method: 'POST', headers: targets[i][1], body: body });
      if (!res.ok) { last = 'anilist HTTP ' + res.status; continue; }
      const j = await res.json();
      if (j && j.data) return j.data;
      last = 'anilist: no data';
    } catch (e) { last = 'anilist: ' + e.message; }
  }
  throw new Error(last || 'anilist failed');
}

function scoreMedia(m, titles, year, type) {
  const names = [m.title.romaji, m.title.english, m.title.native].concat(m.synonyms || []);
  let best = 0;
  titles.forEach(function (t, i) {
    const nt = norm(t), ct = compact(t); if (!nt) return;
    const w = i === 0 ? 1.05 : 1;
    names.forEach(function (n) {
      const nn = norm(n), cn = compact(n); if (!nn) return;
      if (nn === nt || (ct.length > 3 && cn === ct)) best = Math.max(best, 1 * w);
      else if (nn.indexOf(nt) === 0 || nt.indexOf(nn) === 0) best = Math.max(best, 0.85 * w);
      else if (nn.indexOf(nt) >= 0 || nt.indexOf(nn) >= 0) best = Math.max(best, 0.7 * w);
    });
  });
  if (best <= 0) return -1;
  const f = m.format;
  if (type === 'movie') best += f === 'MOVIE' ? 0.15 : -0.1;
  else best += (f === 'TV' || f === 'ONA') ? 0.1 : -0.3;
  const y = m.startDate && m.startDate.year;
  if (year && y) { const d = Math.abs(parseInt(year, 10) - y); best += d === 0 ? 0.12 : d <= 1 ? 0.04 : -0.08; }
  return best;
}
function edgeOf(m, rel) {
  const e = ((m.relations && m.relations.edges) || []).filter(function (x) {
    return x.relationType === rel && x.node && (x.node.format === 'TV' || x.node.format === 'ONA');
  });
  return e.length ? e[0].node : null;
}
async function mediaById(id) {
  const d = await gql('query($id:Int){Media(id:$id,type:ANIME){' + MEDIA + '}}', { id: id });
  return d.Media;
}
async function findAniList(info, type, season) {
  const queries = [info.titles[0]]; if (info.titles[1]) queries.push(info.titles[1]);
  let best = null, bs = 0.45;
  for (let q = 0; q < queries.length && !best; q++) {
    let d; try { d = await gql('query($s:String){Page(perPage:10){media(search:$s,type:ANIME,sort:SEARCH_MATCH){' + MEDIA + '}}}', { s: queries[q] }); }
    catch (e) { fail(e.message); continue; }
    ((d.Page && d.Page.media) || []).forEach(function (m) {
      const s = scoreMedia(m, info.titles, info.year, type);
      if (s > bs) { best = m; bs = s; }
    });
  }
  if (!best) { fail('no AniList match for "' + (info.titles[0] || '') + '"'); return null; }
  log('anilist', best.id, best.title.romaji, bs.toFixed(2));
  if (type === 'movie') return best;
  // walk back to season 1, then forward (season-1) sequels
  let cur = best;
  for (let i = 0; i < 8; i++) {
    const p = edgeOf(cur, 'PREQUEL'); if (!p) break;
    cur = await mediaById(p.id); if (!cur) return null;
  }
  for (let s = 1; s < season; s++) {
    const n = edgeOf(cur, 'SEQUEL');
    if (!n) { fail('no sequel for season ' + (s + 1)); return null; }
    cur = await mediaById(n.id); if (!cur) return null;
  }
  return cur;
}

/* ---------- site API ---------- */
async function getEpisode(anilistId, ep) {
  const url = SITE + '/api/miruro?anilistId=' + anilistId + '&ep=' + ep + '&category=sub';
  const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept': 'application/json', 'Referer': SITE + '/watch/' + anilistId + '?ep=&num=' + ep } });
  if (!res.ok) throw new Error('miruro HTTP ' + res.status);
  const j = await res.json();
  const d = (j && j.data) || j;
  if (!d || !d.sources || !d.sources.length) throw new Error('miruro: ' + String((j && j.error) || 'no sources').slice(0, 40));
  return d;
}

function errEntry() {
  const msg = 'KawaiiAnime \u2716 ' + ERRS.slice(-3).join(' ; ');
  return [{ name: msg, title: msg, url: SITE + '/', quality: 'Unknown', headers: {}, subtitles: [] }];
}

async function getStreams(tmdbId, mediaType, season, episode) {
  ERRS = [];
  const type = mediaType === 'movie' ? 'movie' : 'tv';
  const sNum = parseInt(season, 10) || 1, eNum = parseInt(episode, 10) || 1;
  try {
    const info = await tmdbInfo(tmdbId, type);
    const media = await findAniList(info, type, sNum);
    if (!media) return SHOW_ERRORS ? errEntry() : [];
    const attempts = type === 'movie' ? [1] : [eNum];
    if (type === 'tv' && sNum > 1) attempts.push(absoluteEpisode(info, sNum, eNum));
    let data = null;
    for (let i = 0; i < attempts.length && !data; i++) {
      try { data = await getEpisode(media.id, attempts[i]); } catch (e) { fail(e.message); }
    }
    if (!data) return SHOW_ERRORS ? errEntry() : [];
    const subs = (data.subtitles || []).filter(function (s) { return s && s.url; })
      .map(function (s) { return { url: s.url, lang: s.lang || 'Arabic' }; })
      .sort(function (a, b) { return (/arab/i.test(b.lang) ? 1 : 0) - (/arab/i.test(a.lang) ? 1 : 0); });
    const headers = Object.assign({ 'User-Agent': UA, 'Referer': SITE + '/' }, data.headers || {});
    return data.sources.map(function (s) {
      const q = s.quality || 'Unknown';
      const label = 'KawaiiAnime' + (subs.length ? ' \u2022 AR' : '') + ' - ' + q;
      return { name: label, title: label, url: s.url, quality: q, headers: headers, subtitles: subs };
    });
  } catch (e) {
    fail(e.message);
    return SHOW_ERRORS ? errEntry() : [];
  }
}

if (typeof module !== 'undefined' && module.exports) module.exports = { getStreams: getStreams };
else if (typeof global !== 'undefined') global.getStreams = getStreams;
