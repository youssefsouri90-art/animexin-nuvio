/**
 * Miruro (miruro.to) - Nuvio Provider v1.3.3
 */
const SITE = 'https://' + 'www.' + 'miruro' + '.to';
const TMDB_API = 'https://' + 'api.' + 'themoviedb' + '.org/3';
const ANILIST_API = 'https://' + 'graphql.' + 'anilist' + '.co';
const PROXY_A = 'https://' + 's1.' + 'keeply' + '.top/';
const PROXY_B = 'https://' + 's2.' + 'keeply' + '.top/';
const TMDB_KEY = '4d15cca3b68f75e9a08080dbe6a0568b';
const PROXY_OBF_KEY = 'a54d389c18527d9fd3e7f0643e27edbe';
const CATALOG_KEY = 'miruro/catalog';
const INCLUDE_PROXY = true;
const SHOW_ERRORS = true;

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CH = {
  'sec-ch-ua': '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"'
};

let LAST_ERR = '', JAR = {};
function fail(m) { LAST_ERR = String(m || 'Unknown error').slice(0, 95); }

function absorbCookies(res) {
  try {
    const raw = res && res.headers && res.headers.get && res.headers.get('set-cookie');
    if (!raw) return;
    raw.split(/,(?=\s*[a-zA-Z0-9_-]+=)/).forEach(p => {
      const kv = String(p.split(';')[0] || '').trim();
      const eq = kv.indexOf('=');
      if (eq > 0) JAR[kv.slice(0, eq).trim()] = kv.slice(eq + 1).trim();
    });
  } catch (e) {}
}

async function miruroFetch(url, headers) {
  const h = Object.assign({}, headers || {});
  const ck = Object.keys(JAR).map(k => `${k}=${JAR[k]}`).join('; ');
  if (ck) h['Cookie'] = ck;
  const res = await fetch(url, { headers: h, credentials: 'include' });
  absorbCookies(res);
  return res;
}

const OBF_BYTES = (() => {
  const arr = new Uint8Array(PROXY_OBF_KEY.length / 2);
  for (let i = 0; i < PROXY_OBF_KEY.length; i += 2) arr[i / 2] = parseInt(PROXY_OBF_KEY.slice(i, i + 2), 16);
  return arr;
})();

function base64UrlEncode(bytes) {
  const c = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let out = '', i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out += c[(n >> 18) & 63] + c[(n >> 12) & 63] + c[(n >> 6) & 63] + c[n & 63];
  }
  if (i < bytes.length) {
    const rem = bytes.length - i, n = (bytes[i] << 16) | (rem === 2 ? (bytes[i + 1] << 8) : 0);
    out += c[(n >> 18) & 63] + c[(n >> 12) & 63] + (rem === 2 ? c[(n >> 6) & 63] : '');
  }
  return out;
}

function obfuscateProxyUrl(targetUrl, id, ep) {
  if (!targetUrl || targetUrl.startsWith(PROXY_A) || targetUrl.startsWith(PROXY_B)) return targetUrl;
  const enc = new TextEncoder().encode(targetUrl);
  for (let i = 0; i < enc.length; i++) enc[i] ^= OBF_BYTES[i % OBF_BYTES.length];
  let h = 2166136261, s = `${id}|${ep}`;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return ((h >>> 0) % 2 === 0 ? PROXY_A : PROXY_B) + base64UrlEncode(enc);
}

/* ---------- Pure JS Deflate/Gzip Inflater (No Blob / DecompressionStream needed) ---------- */
function inflateRawDeflate(data, pos) {
  const out = [];
  let bitBuf = 0, bitCnt = 0;
  function readBits(n) {
    while (bitCnt < n) {
      if (pos >= data.length) throw new Error('Unexpected EOF in deflate');
      bitBuf |= data[pos++] << bitCnt;
      bitCnt += 8;
    }
    const val = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCnt -= n;
    return val;
  }
  function alignByte() { bitBuf = 0; bitCnt = 0; }

  const CLEN_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
  const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const LEN_EXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const DIST_EXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

  function buildTree(lengths) {
    let maxLen = 0;
    for (let i = 0; i < lengths.length; i++) if (lengths[i] > maxLen) maxLen = lengths[i];
    const counts = new Int32Array(maxLen + 1);
    for (let i = 0; i < lengths.length; i++) if (lengths[i] > 0) counts[lengths[i]]++;
    const offsets = new Int32Array(maxLen + 1);
    let code = 0;
    for (let bits = 1; bits <= maxLen; bits++) {
      code = (code + counts[bits - 1]) << 1;
      offsets[bits] = code;
    }
    const table = new Int32Array(1 << maxLen).fill(-1);
    for (let sym = 0; sym < lengths.length; sym++) {
      const len = lengths[sym];
      if (len === 0) continue;
      let c = offsets[len]++;
      let rev = 0;
      for (let b = 0; b < len; b++) rev = (rev << 1) | ((c >>> b) & 1);
      const fill = 1 << (maxLen - len);
      for (let pad = 0; pad < fill; pad++) {
        table[(pad << len) | rev] = (len << 16) | sym;
      }
    }
    return { table, maxLen };
  }

  function decodeSym(tree) {
    while (bitCnt < tree.maxLen && pos < data.length) {
      bitBuf |= data[pos++] << bitCnt;
      bitCnt += 8;
    }
    const mask = (1 << tree.maxLen) - 1;
    const entry = tree.table[bitBuf & mask];
    if (entry < 0) throw new Error('Invalid Huffman symbol');
    const len = entry >>> 16;
    const sym = entry & 0xffff;
    bitBuf >>>= len;
    bitCnt -= len;
    return sym;
  }

  let bfinal = 0;
  while (!bfinal) {
    bfinal = readBits(1);
    const btype = readBits(2);
    if (btype === 0) {
      alignByte();
      if (pos + 4 > data.length) throw new Error('Invalid stored block');
      const len = data[pos] | (data[pos + 1] << 8);
      pos += 4;
      for (let i = 0; i < len; i++) out.push(data[pos++]);
    } else if (btype === 1 || btype === 2) {
      let litTree, distTree;
      if (btype === 1) {
        const litLens = new Array(288);
        for (let i = 0; i <= 143; i++) litLens[i] = 8;
        for (let i = 144; i <= 255; i++) litLens[i] = 9;
        for (let i = 256; i <= 279; i++) litLens[i] = 7;
        for (let i = 280; i <= 287; i++) litLens[i] = 8;
        litTree = buildTree(litLens);
        distTree = buildTree(new Array(32).fill(5));
      } else {
        const hlit = readBits(5) + 257;
        const hdist = readBits(5) + 1;
        const hclen = readBits(4) + 4;
        const clLens = new Array(19).fill(0);
        for (let i = 0; i < hclen; i++) clLens[CLEN_ORDER[i]] = readBits(3);
        const clTree = buildTree(clLens);
        const total = hlit + hdist;
        const allLens = [];
        while (allLens.length < total) {
          const sym = decodeSym(clTree);
          if (sym < 16) {
            allLens.push(sym);
          } else if (sym === 16) {
            const rep = readBits(2) + 3;
            const prev = allLens[allLens.length - 1] || 0;
            for (let r = 0; r < rep; r++) allLens.push(prev);
          } else if (sym === 17) {
            const rep = readBits(3) + 3;
            for (let r = 0; r < rep; r++) allLens.push(0);
          } else if (sym === 18) {
            const rep = readBits(7) + 11;
            for (let r = 0; r < rep; r++) allLens.push(0);
          }
        }
        litTree = buildTree(allLens.slice(0, hlit));
        distTree = buildTree(allLens.slice(hlit));
      }

      while (true) {
        const sym = decodeSym(litTree);
        if (sym < 256) {
          out.push(sym);
        } else if (sym === 256) {
          break;
        } else {
          const lIdx = sym - 257;
          const length = LEN_BASE[lIdx] + readBits(LEN_EXT[lIdx]);
          const dIdx = decodeSym(distTree);
          const dist = DIST_BASE[dIdx] + readBits(DIST_EXT[dIdx]);
          for (let k = 0; k < length; k++) out.push(out[out.length - dist]);
        }
      }
    } else {
      throw new Error('Reserved deflate block type');
    }
  }
  return new Uint8Array(out);
}

function gunzipBytes(buf) {
  if (buf.length < 18 || buf[0] !== 0x1f || buf[1] !== 0x8b || buf[2] !== 8) {
    throw new Error('Invalid gzip header');
  }
  const flg = buf[3];
  let idx = 10;
  if (flg & 4) {
    const xlen = buf[idx] | (buf[idx + 1] << 8);
    idx += 2 + xlen;
  }
  if (flg & 8) { while (idx < buf.length && buf[idx] !== 0) idx++; idx++; }
  if (flg & 16) { while (idx < buf.length && buf[idx] !== 0) idx++; idx++; }
  if (flg & 2) idx += 2;
  const raw = inflateRawDeflate(buf, idx);
  return new TextDecoder('utf-8').decode(raw);
}

async function decodeCatalogResponse(res) {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('octet-stream')) {
    const buf = new Uint8Array(await res.arrayBuffer());
    const key = new TextEncoder().encode(CATALOG_KEY);
    for (let i = 0; i < buf.length; i++) buf[i] ^= key[i % key.length];
    return JSON.parse(gunzipBytes(buf));
  }
  const txt = await res.text();
  if (txt.trim().startsWith('<')) throw new Error('Received HTML instead of API JSON');
  return JSON.parse(txt);
}

function norm(s) {
  return String(s || '').toLowerCase().replace(/['\u2019]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

async function resolveMetadata(rawId, type) {
  let id = String(rawId || '').trim();
  const kind = type === 'movie' ? 'movie' : 'tv', imdb = /tt\d{5,}/.exec(id);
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
  return { title: j.name || j.title || j.original_name || j.original_title };
}

async function queryAniList(searchTerm) {
  const res = await fetch(ANILIST_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({
      query: 'query($s:String){Page(page:1,perPage:8){media(search:$s,type:ANIME){id title{romaji english}}}}',
      variables: { s: searchTerm }
    })
  });
  if (!res.ok) throw new Error('AniList HTTP ' + res.status);
  return (await res.json())?.data?.Page?.media || [];
}

async function findAniListId(meta, season) {
  const candidates = season > 1 ? [`${meta.title} Season ${season}`, meta.title] : [meta.title];
  for (const q of candidates) {
    if (!q) continue;
    const list = await queryAniList(q);
    if (list.length) {
      const tNorm = norm(q);
      const best = list.find(it => [it.title?.english, it.title?.romaji].map(norm).includes(tNorm)) || list[0];
      if (best && best.id) return best.id;
    }
  }
  throw new Error('No AniList match for: ' + meta.title);
}

function isArabicSub(sub) {
  if (!sub || !sub.file) return false;
  const l = String(sub.language || '').toLowerCase().trim(), b = String(sub.label || '').toLowerCase().trim();
  return l === 'ar' || l === 'ara' || l.startsWith('ar-') || b.includes('arabic') || b.includes('عرب');
}

function apiHeaders(ref) {
  return Object.assign({
    'User-Agent': UA, 'Accept': 'application/json, application/octet-stream, */*',
    'Accept-Language': 'ar,en-US;q=0.9,en;q=0.8', 'Origin': SITE, 'Referer': ref,
    'X-Miruro-Content-Filter': 'all', 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty'
  }, CH);
}

async function getMiruroInternalId(anilistId) {
  const res = await miruroFetch(`${SITE}/api/v1/anime?anilist_id_in=${encodeURIComponent(anilistId)}&limit=100`, apiHeaders(`${SITE}/`));
  if (!res.ok) throw new Error(`Lookup HTTP ${res.status}`);
  const rawData = (await decodeCatalogResponse(res))?.data;
  const item = Array.isArray(rawData) ? rawData[0] : rawData;
  if (!item || !item.id) throw new Error(`Not on Miruro (AL:${anilistId})`);
  return item.id;
}

async function fetchMiruroPlayback(internalId, anilistId, episode) {
  const res = await miruroFetch(
    `${SITE}/api/v1/anime/${encodeURIComponent(internalId)}/episodes/${episode}/play`,
    apiHeaders(`${SITE}/watch?id=${anilistId}&ep=${episode}`)
  );
  if (!res.ok) throw new Error(`play HTTP ${res.status} ep ${episode}`);
  const data = await decodeCatalogResponse(res);
  const arStreams = [], otherSubStreams = [];

  for (const trackObj of (data?.tracks || [])) {
    const trackType = String(trackObj.track || '').toLowerCase();
    if (trackType === 'dub') continue;
    for (const prov of (trackObj.providers || [])) {
      const provName = prov.provider || 'Miruro', allSubs = prov.subtitles || [];
      const arSubs = allSubs.filter(isArabicSub).map((s, i) => ({ url: s.file, lang: i === 0 ? 'العربية' : `العربية (${i + 1})` }));
      const hasAr = arSubs.length > 0;
      const finalSubs = hasAr ? arSubs : allSubs.filter(s => s && s.file).map(s => ({ url: s.file, lang: s.label || s.language || 'English' }));
      const target = hasAr ? arStreams : otherSubStreams;
      const badge = hasAr ? 'AR' : (trackType === 'ssub' ? 'Soft-Sub' : 'Hard-Sub');
      const note = hasAr ? 'ترجمة عربية' : 'ترجمة أجنبية';

      for (const srv of (prov.servers || [])) {
        const srvName = srv.server || 'Server', srvHeaders = Object.assign({ 'User-Agent': UA }, srv.headers || {});
        for (const st of (srv.streams || [])) {
          if (!st.url) continue;
          const qual = st.quality || (st.resolution ? `${st.resolution}p` : 'Auto');
          target.push({ name: `Miruro [${badge}] - ${provName}`, title: `${srvName} [${qual}] • ${note}`, url: st.url, quality: qual, headers: srvHeaders, subtitles: finalSubs });
          if (INCLUDE_PROXY) {
            target.push({ name: `Miruro [${badge} Proxy] - ${provName}`, title: `${srvName} Proxy [${qual}] • ${note}`, url: obfuscateProxyUrl(st.url, internalId, episode), quality: qual, headers: { 'Referer': `${SITE}/`, 'Origin': SITE, 'User-Agent': UA }, subtitles: finalSubs });
          }
        }
      }
    }
  }
  return arStreams.concat(otherSubStreams);
}

async function getStreams(tmdbId, mediaType, season, episode) {
  LAST_ERR = ''; JAR = {};
  try {
    const s = parseInt(season, 10) || 1, ep = parseInt(episode, 10) || 1;
    await miruroFetch(`${SITE}/`, Object.assign({ 'User-Agent': UA, 'Accept': 'text/html,*/*;q=0.8', 'Upgrade-Insecure-Requests': '1' }, CH)).catch(() => {});
    const meta = await resolveMetadata(tmdbId, mediaType);
    const anilistId = await findAniListId(meta, s);
    const internalId = await getMiruroInternalId(anilistId);
    const streams = await fetchMiruroPlayback(internalId, anilistId, ep);
    if (!streams.length && SHOW_ERRORS) {
      const msg = LAST_ERR || `No subbed streams (ep ${ep})`;
      return [{ name: `Miruro [Empty]: ${msg}`, title: msg, url: `${SITE}/` }];
    }
    return streams;
  } catch (err) {
    fail(err && err.message ? err.message : String(err));
    return SHOW_ERRORS
      ? [{ name: `Miruro [Error]: ${LAST_ERR}`, title: LAST_ERR, url: `${SITE}/` }]
      : [];
  }
}

if (typeof module !== 'undefined') module.exports = { getStreams };
