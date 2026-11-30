/**
 * Miruro (miruro.to) - Nuvio Provider v1.1.0 (Arabic Subtitles Only)
 * Flow: TMDB/IMDb -> AniList ID -> GET /api/v1/anime?anilist_id_in=<id>&limit=100
 *       -> GET /api/v1/anime/<internalId>/episodes/<ep>/play
 *       -> Filter: Subbed tracks only + Arabic subtitles only
 */
const SITE = 'https://' + 'www.' + 'miruro' + '.to';
const TMDB_API = 'https://' + 'api.' + 'themoviedb' + '.org/3';
const ANILIST_API = 'https://' + 'graphql.' + 'anilist' + '.co';
const PROXY_A = 'https://' + 's1.' + 'keeply' + '.top/';
const PROXY_B = 'https://' + 's2.' + 'keeply' + '.top/';

const TMDB_KEY = '4d15cca3b68f75e9a08080dbe6a0568b';
const PROXY_OBF_KEY = 'a54d389c18527d9fd3e7f0643e27edbe';
const CATALOG_KEY = 'miruro/catalog';

const REQUIRE_ARABIC = true; // عرض السيرفرات التي تتوفر بها ترجمة عربية فقط
const INCLUDE_PROXY = true;  // إضافة رابط بروكسي keeply.top كخيار احتياطي
const SHOW_ERRORS = true;    // اجعلها false بعد التأكد من عمل الإضافة

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CH = {
  'sec-ch-ua': '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"'
};

let LAST_ERR = '';
function fail(m) { LAST_ERR = String(m || 'Unknown error').slice(0, 95); }

/* ---------- Proxy Obfuscation ---------- */
function hexToBytes(hex) {
  const arr = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    arr[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  }
  return arr;
}
const OBF_BYTES = hexToBytes(PROXY_OBF_KEY);

function base64UrlEncode(bytes) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let out = '', i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += chars[(n >> 18) & 63] + chars[(n >> 12) & 63] + chars[(n >> 6) & 63] + chars[n & 63];
  }
  if (i < bytes.length) {
    const rem = bytes.length - i;
    const n = (bytes[i] << 16) | (rem === 2 ? (bytes[i + 1] << 8) : 0);
    out += chars[(n >> 18) & 63] + chars[(n >> 12) & 63];
    if (rem === 2) out += chars[(n >> 6) & 63];
  }
  return out;
}

function fnv1a(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function obfuscateProxyUrl(targetUrl, id, ep) {
  if (!targetUrl || targetUrl.startsWith(PROXY_A) || targetUrl.startsWith(PROXY_B)) return targetUrl;
  const enc = new TextEncoder().encode(targetUrl);
  for (let i = 0; i < enc.length; i++) {
    enc[i] ^= OBF_BYTES[i % OBF_BYTES.length];
  }
  const base = fnv1a(`${id}|${ep}`) % 2 === 0 ? PROXY_A : PROXY_B;
  return base + base64UrlEncode(enc);
}

/* ---------- Response Decoder (XOR "miruro/catalog" + Gzip) ---------- */
async function decodeCatalogResponse(res) {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('octet-stream')) {
    const buf = new Uint8Array(await res.arrayBuffer());
    const key = new TextEncoder().encode(CATALOG_KEY);
    for (let i = 0; i < buf.length; i++) {
      buf[i] ^= key[i % key.length];
    }
    if (typeof DecompressionStream === 'function') {
      const ds = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
      const text = await new Response(ds).text();
      return JSON.parse(text);
    }
    throw new Error('DecompressionStream not supported');
  }
  const txt = await res.text();
  if (txt.trim().startsWith('<!doctype') || txt.trim().startsWith('<html')) {
    throw new Error('Received HTML instead of API JSON');
  }
  return JSON.parse(txt);
}

/* ---------- TMDB -> AniList ID Resolver ---------- */
function norm(s) {
  return String(s || '').toLowerCase().replace(/['\u2019]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

async function resolveMetadata(rawId, type) {
  let id = String(rawId || '').trim();
  const kind = type === 'movie' ? 'movie' : 'tv';
  const imdb = /tt\d{5,}/.exec(id);

  if (imdb) {
    const f = await (await fetch(`${TMDB_API}/find/${imdb[0]}?api_key=${TMDB_KEY}&external_source=imdb_id`)).json();
    const list = (kind === 'movie' ? f.movie_results : f.tv_results) || [];
    if (!list.length) throw new Error('IMDb ID not on TMDB');
    id = String(list[0].id);
  } else {
    const m = /(\d+)\s*$/.exec(id.replace(/^tmdb[:\-]?/i, ''));
    if (!m) throw new Error('Invalid ID: ' + id);
    id = m[1];
  }

  const r = await fetch(`${TMDB_API}/${kind}/${id}?api_key=${TMDB_KEY}&language=en-US`);
  if (!r.ok) throw new Error('TMDB HTTP ' + r.status);
  const j = await r.json();

  return {
    title: j.name || j.title || j.original_name || j.original_title,
    year: parseInt(String(j.first_air_date || j.release_date || '').slice(0, 4), 10) || null
  };
}

async function findAniListId(meta, season) {
  const queryTitle = season > 1 ? `${meta.title} Season ${season}` : meta.title;
  const gql = `
    query ($search: String) {
      Page(page: 1, perPage: 8) {
        media(search: $search, type: ANIME) {
          id
          title { romaji english native }
        }
      }
    }
  `;
  const res = await fetch(ANILIST_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({ query: gql, variables: { search: queryTitle } })
  });
  if (!res.ok) throw new Error('AniList HTTP ' + res.status);
  const data = await res.json();
  const list = data?.data?.Page?.media || [];
  if (!list.length) throw new Error('No AniList match for: ' + queryTitle);

  const targetNorm = norm(queryTitle);
  let best = list[0];
  for (const item of list) {
    const titles = [item.title?.english, item.title?.romaji].map(norm);
    if (titles.includes(targetNorm)) { best = item; break; }
  }
  return best.id;
}

/* ---------- Arabic Subtitle Filter ---------- */
function isArabicSub(sub) {
  if (!sub || !sub.file) return false;
  const lang = String(sub.language || '').toLowerCase().trim();
  const label = String(sub.label || '').toLowerCase().trim();
  return (
    lang === 'ar' ||
    lang === 'ara' ||
    lang.startsWith('ar-') ||
    label.includes('arabic') ||
    label.includes('عرب')
  );
}

/* ---------- Miruro API Client ---------- */
function apiHeaders(ref) {
  return Object.assign({
    'User-Agent': UA,
    'Accept': 'application/json, application/octet-stream, */*',
    'Accept-Language': 'ar,en-US;q=0.9,en;q=0.8',
    'Origin': SITE,
    'Referer': ref,
    'Sec-Fetch-Site': 'same-origin',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Dest': 'empty'
  }, CH);
}

async function getMiruroInternalId(anilistId) {
  const url = `${SITE}/api/v1/anime?anilist_id_in=${encodeURIComponent(anilistId)}&limit=100`;
  const res = await fetch(url, { headers: apiHeaders(`${SITE}/`) });
  if (!res.ok) throw new Error(`Miruro Lookup HTTP ${res.status}`);
  const json = await decodeCatalogResponse(res);
  const item = (json?.data || [])[0];
  if (!item || !item.id) throw new Error(`Anime not found on Miruro (AL:${anilistId})`);
  return item.id;
}

async function fetchMiruroPlayback(internalId, episode) {
  const ref = `${SITE}/watch?id=${internalId}&ep=${episode}`;
  const url = `${SITE}/api/v1/anime/${encodeURIComponent(internalId)}/episodes/${episode}/play`;

  const res = await fetch(url, { headers: apiHeaders(ref) });
  if (!res.ok) throw new Error(`Miruro Play HTTP ${res.status}`);
  const data = await decodeCatalogResponse(res);

  const streams = [];
  const tracks = data?.tracks || [];

  for (const trackObj of tracks) {
    const trackType = String(trackObj.track || '').toLowerCase();
    if (trackType === 'dub') continue;

    const providers = trackObj.providers || [];
    for (const prov of providers) {
      const provName = prov.provider || 'Miruro';

      const arSubs = (prov.subtitles || [])
        .filter(isArabicSub)
        .map((sub, idx) => ({
          url: sub.file,
          lang: idx === 0 ? 'العربية' : `العربية (${idx + 1})`
        }));

      if (REQUIRE_ARABIC && arSubs.length === 0) continue;

      for (const srv of (prov.servers || [])) {
        const srvName = srv.server || 'Server';
        const srvHeaders = Object.assign({ 'User-Agent': UA }, srv.headers || {});

        for (const st of (srv.streams || [])) {
          if (!st.url) continue;
          const qual = st.quality || (st.resolution ? `${st.resolution}p` : 'Auto');

          streams.push({
            name: `Miruro AR - ${provName}`,
            title: `${srvName} [${qual}] • ترجمة عربية`,
            url: st.url,
            quality: qual,
            headers: srvHeaders,
            subtitles: arSubs
          });

          if (INCLUDE_PROXY) {
            streams.push({
              name: `Miruro AR Proxy - ${provName}`,
              title: `${srvName} Proxy [${qual}] • ترجمة عربية`,
              url: obfuscateProxyUrl(st.url, internalId, episode),
              quality: qual,
              headers: { 'Referer': `${SITE}/`, 'Origin': SITE, 'User-Agent': UA },
              subtitles: arSubs
            });
          }
        }
      }
    }
  }
  return streams;
}

/* ---------- Nuvio Entry Point ---------- */
async function getStreams(tmdbId, mediaType, season, episode) {
  LAST_ERR = '';
  try {
    const s = parseInt(season, 10) || 1;
    const ep = parseInt(episode, 10) || 1;

    await fetch(`${SITE}/`, { headers: { 'User-Agent': UA } }).catch(() => {});

    const meta = await resolveMetadata(tmdbId, mediaType);
    const anilistId = await findAniListId(meta, s);
    const internalId = await getMiruroInternalId(anilistId);
    const streams = await fetchMiruroPlayback(internalId, ep);

    if (!streams.length && SHOW_ERRORS) {
      return [{
        name: 'Miruro AR [لا توجد ترجمة عربية]',
        title: LAST_ERR || 'No Arabic-subbed streams found for this episode',
        url: `${SITE}/`
      }];
    }
