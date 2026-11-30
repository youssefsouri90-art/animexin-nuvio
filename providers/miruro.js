/**
 * Miruro - Nuvio Provider v0.1.0
 * Flow: Resolve TMDB/IMDb -> Map to AniList/Catalog ID -> Fetch Episode Play Data
 *       -> Decode catalog stream if octet-stream (XOR 'miruro/catalog' + gzip)
 *       -> Extract HLS/MP4 streams + subtitles + required headers
 */
const SITE = 'https://www.miruro.to';
const TMDB_KEY = '4d15cca3b68f75e9a08080dbe6a0568b';
const VER = '0.1.0';
const DEBUG = false;
const SHOW_ERRORS = true;

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const AL = 'ar,en-US;q=0.9,en;q=0.8';

let LAST_ERR = '';
let ERRS = [];

function log() {
  if (DEBUG) console.log.apply(console, ['[Miruro]'].concat([].slice.call(arguments)));
}

function fail(msg) {
  const clean = String(msg || 'unknown error').slice(0, 90);
  LAST_ERR = clean;
  ERRS.push(clean);
  log('fail:', clean);
}

function errEntry(extra) {
  const msg = 'Miruro \u2716 ' + (extra ? extra + ' | ' : '') + ERRS.slice(-3).join(' ; ');
  return [{
    name: msg,
    title: msg,
    url: SITE + '/',
    quality: 'Unknown',
    headers: {},
    subtitles: []
  }];
}

function norm(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/['\u2019]/g, '')
    .replace(/&amp;/g, 'and')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function compact(s) {
  return norm(s).replace(/ /g, '');
}

function uniq(arr) {
  const seen = {};
  return (arr || []).filter(function (item) {
    const val = String(item || '').trim();
    const key = norm(val) || val;
    if (!val || seen[key]) return false;
    seen[key] = 1;
    return true;
  });
}

/* ---------- TMDB + AniList Resolution ---------- */
async function resolveTmdb(rawId, mediaType) {
  let id = String(rawId == null ? '' : rawId).trim();
  const kind = mediaType === 'movie' ? 'movie' : 'tv';

  const imdb = /tt\d{5,}/.exec(id);
  if (imdb) {
    const findRes = await fetch(
      'https://api.themoviedb.org/3/find/' + imdb[0] + '?api_key=' + TMDB_KEY + '&external_source=imdb_id'
    );
    if (!findRes.ok) throw new Error('TMDB find HTTP ' + findRes.status);
    const findJson = await findRes.json();
    const list = (kind === 'movie' ? findJson.movie_results : findJson.tv_results) || [];
    if (!list.length) throw new Error('IMDb ID not found on TMDB');
    id = String(list[0].id);
  } else {
    const num = /(\d+)\s*$/.exec(id.replace(/^tmdb[:\-]?/i, ''));
    if (!num) throw new Error('Invalid ID: ' + id);
    id = num[1];
  }

  const res = await fetch(
    'https://api.themoviedb.org/3/' + kind + '/' + id + '?api_key=' + TMDB_KEY + '&language=en-US&append_to_response=alternative_titles'
  );
  if (!res.ok) throw new Error('TMDB HTTP ' + res.status);
  const j = await res.json();

  const alt = (j.alternative_titles && (j.alternative_titles.results || j.alternative_titles.titles)) || [];
  const titles = [j.name || j.title, j.original_name || j.original_title];
  alt.forEach(function (a) {
    if (a && a.title && /^(US|GB|JP)$/.test(a.iso_3166_1 || '')) {
      titles.push(a.title);
    }
  });

  return {
    tmdbId: id,
    titles: uniq(titles),
    year: String(j.release_date || j.first_air_date || '').slice(0, 4),
    seasons: (j.seasons || []).map(function (s) {
      return { n: s.season_number, count: s.episode_count };
    })
  };
}

async function searchAniListByTitles(titles) {
  const query = `
    query ($search: String) {
      Page(perPage: 8) {
        media(search: $search, type: ANIME) {
          id
          seasonYear
          title { romaji english native }
        }
      }
    }
  `;

  for (let i = 0; i < titles.length; i++) {
    const q = titles[i];
    try {
      const res = await fetch('https://graphql.anilist.co', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        },
        body: JSON.stringify({ query: query, variables: { search: q } })
      });
      if (!res.ok) continue;
      const json = await res.json();
      const list = (json && json.data && json.data.Page && json.data.Page.media) || [];
      for (let k = 0; k < list.length; k++) {
        const item = list[k];
        const candTitles = [item.title && item.title.english, item.title && item.title.romaji, item.title && item.title.native];
        const matched = candTitles.some(function (ct) {
          if (!ct) return false;
          return norm(ct) === norm(q) || compact(ct) === compact(q);
        });
        if (matched && item.id) return String(item.id);
      }
      if (list[0] && list[0].id) return String(list[0].id);
    } catch (e) {}
  }
  return null;
}

function absoluteEpisode(info, season, episode) {
  let sum = 0;
  (info.seasons || []).forEach(function (s) {
    if (s.n > 0 && s.n < season) sum += s.count || 0;
  });
  return sum + episode;
}

/* ---------- Catalog Decoding Helper (miruro/catalog) ---------- */
async function decodeCatalogBody(res) {
  const ct = (res && res.headers && res.headers.get && res.headers.get('content-type')) || '';
  if (ct.toLowerCase().indexOf('application/octet-stream') === 0 && typeof res.arrayBuffer === 'function') {
    const key = new TextEncoder().encode('miruro/catalog');
    const bytes = new Uint8Array(await res.arrayBuffer());
    const xored = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) {
      xored[i] = bytes[i] ^ key[i % key.length];
    }
    if (typeof DecompressionStream === 'function' && typeof Response === 'function') {
      const stream = new Blob([xored]).stream().pipeThrough(new DecompressionStream('gzip'));
      const text = await new Response(stream).text();
      return JSON.parse(text);
    }
  }
  return await res.json();
}

/* ---------- Playback Extraction ---------- */
function apiHeaders(ref) {
  return {
    'User-Agent': UA,
    'Accept': 'application/json, application/octet-stream, */*',
    'Accept-Language': AL,
    'Referer': ref || (SITE + '/'),
    'Origin': SITE
  };
}

function normalizeSubtitles(rawSubs) {
  if (!Array.isArray(rawSubs)) return [];
  return rawSubs
    .filter(function (s) { return s && s.file; })
    .map(function (s) {
      return {
        url: s.file,
        lang: s.label || s.language || 'Subtitle',
        format: s.format || 'vtt'
      };
    });
}

function parsePlayPayload(payload, animeId, epNum) {
  const out = [];
  const seen = {};
  const tracks = (payload && Array.isArray(payload.tracks)) ? payload.tracks : [];

  tracks.forEach(function (tr) {
    const trackName = String(tr.track || 'sub').toUpperCase();
    const subs = normalizeSubtitles(tr.subtitles);
    const providers = Array.isArray(tr.providers) ? tr.providers : [];

    providers.forEach(function (prov) {
      const provName = prov.provider || 'provider';
      const provSubs = prov.subtitles && prov.subtitles.length ? normalizeSubtitles(prov.subtitles) : subs;
      const servers = Array.isArray(prov.servers) ? prov.servers : [];

      servers.forEach(function (srv) {
        const srvName = srv.server || 'Server';
        const srvHeaders = Object.assign(
          { 'User-Agent': UA, 'Referer': SITE + '/' },
          srv.headers || {}
        );
        const streams = Array.isArray(srv.streams) ? srv.streams : [];

        streams.forEach(function (st) {
          if (!st || !st.url || seen[st.url]) return;
          seen[st.url] = 1;
          const quality = st.quality || st.resolution || (st.format === 'hls' ? 'HLS' : 'Auto');
          const label = 'Miruro \u2022 ' + provName + ' (' + srvName + ') \u2022 ' + trackName;
          out.push({
            name: label,
            title: label,
            url: st.url,
            quality: String(quality),
            headers: srvHeaders,
            subtitles: provSubs
          });
        });
      });
    });
  });

  return out;
}

async function getStreams(tmdbId, mediaType, season, episode) {
  LAST_ERR = '';
  ERRS = [];

  const type = mediaType === 'movie' ? 'movie' : 'tv';
  const sNum = parseInt(season, 10) || 1;
  const eNum = parseInt(episode, 10) || 1;

  try {
    const info = await resolveTmdb(tmdbId, type);
    const anilistId = await searchAniListByTitles(info.titles);
    if (!anilistId) {
      fail('no AniList match for ' + (info.titles[0] || tmdbId));
      return SHOW_ERRORS ? errEntry(info.titles[0]) : [];
    }

    const epTarget = type === 'tv' ? absoluteEpisode(info, sNum, eNum) : 1;
    const candidates = type === 'tv' && epTarget !== eNum ? [epTarget, eNum] : [epTarget];

    for (let i = 0; i < candidates.length; i++) {
      const ep = candidates[i];
      const ref = SITE + '/watch?id=' + encodeURIComponent(anilistId) + '&ep=' + ep;
      const playUrl = SITE + '/api/v1/anime/' + encodeURIComponent(anilistId) + '/episodes/' + ep + '/play';

      const res = await fetch(playUrl, { headers: apiHeaders(ref) });
      if (!res.ok) {
        fail('play HTTP ' + res.status + ' ep ' + ep);
        continue;
      }

      const payload = await decodeCatalogBody(res);
      const streams = parsePlayPayload(payload, anilistId, ep);
      if (streams.length) return streams;
      fail('no direct streams in ep ' + ep);
    }

    return SHOW_ERRORS ? errEntry(info.titles[0]) : [];
  } catch (e) {
    fail(e && e.message ? e.message : String(e));
    return SHOW_ERRORS ? errEntry('') : [];
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { getStreams: getStreams };
}
if (typeof globalThis !== 'undefined') {
  globalThis.getStreams = getStreams;
}
