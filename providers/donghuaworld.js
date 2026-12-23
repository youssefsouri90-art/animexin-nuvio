// DonghuaWorld provider for Nuvio (QuickJS: no DOM / Node APIs).
// Flow: TMDB title -> search donghuaworld.com -> series page (/anime/slug/)
//       -> episode pages (4K pages first) -> playi.donghuaworld.com relay / Dailymotion / Rumble
//       -> HLS master or direct files -> quality list.
// + WeTV subtitles: fetched from a local Termux server (yt-dlp) and attached
//   to every stream as `subtitles`.

const BASE = "https://donghuaworld.com";
const PLAYI_BASE = "https://playi.donghuaworld.com";
const RELAY_BASE = "https://playing.donghuaworld.com/";
const TMDB_KEY = "4d15cca3b68f75e9a08080dbe6a0568b";

// Local Termux server that returns WeTV subtitles (see wetv_server.py).
const SUBS_API = "http://127.0.0.1:8787";

// Site / TMDB / generic players: the original mobile UA (known to work with donghuaworld.com).
const UA = {
  "User-Agent":
    "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36",
};
// Desktop UA for Dark Server relay/HLS and Dailymotion metadata.
const UA_DESKTOP = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
};
const UA_DM = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
};

const DIAG = [];

// ---------- helpers ----------
function b64decode(str) {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  str = String(str).replace(/[^A-Za-z0-9+/]/g, "");
  let out = "", bits = 0, val = 0;
  for (let i = 0; i < str.length; i++) {
    val = (val << 6) | chars.indexOf(str[i]);
    bits += 6;
    if (bits >= 8) { bits -= 8; out += String.fromCharCode((val >> bits) & 0xff); }
  }
  return out;
}

const norm = (s) =>
  String(s || "").toLowerCase().replace(/&#8217;|&#039;|&amp;|’|'/g, "")
    .replace(/[^a-z0-9]+/g, " ").trim();

function similarity(a, b) {
  const A = new Set(norm(a).split(" ")), B = new Set(norm(b).split(" "));
  let hit = 0;
  A.forEach((w) => B.has(w) && hit++);
  return hit / Math.max(A.size, B.size, 1);
}

async function getText(url, headers) {
  const r = await fetch(url, { headers: Object.assign({}, UA, headers || {}) });
  return await r.text();
}

// ---------- TMDB ----------
async function getTitles(tmdbId, mediaType) {
  const type = mediaType === "movie" ? "movie" : "tv";
  const j = await (await fetch(
    `https://api.themoviedb.org/3/${type}/${tmdbId}?api_key=${TMDB_KEY}`
  )).json();
  return [j.name || j.title, j.original_name || j.original_title].filter(Boolean);
}

// ---------- WeTV subtitles (local Termux server) ----------
// Never throws: on any failure returns [] so playback is not affected.
async function getSubtitles(tmdbId, episode) {
  try {
    const r = await fetch(
      `${SUBS_API}/subs?tmdb=${encodeURIComponent(tmdbId)}&ep=${encodeURIComponent(episode || 1)}`
    );
    const j = await r.json();
    if (!Array.isArray(j)) { DIAG.push("subs:bad"); return []; }
    DIAG.push("subs:" + j.length);
    return j.map((s) => ({
      url: s.url,
      lang: s.lang,
      language: s.lang,
      label: s.label,
      name: s.label,
    }));
  } catch (e) {
    DIAG.push("subs:err");
    return [];
  }
}

// ---------- site ----------
async function search(query) {
  const html = await getText(`${BASE}/?s=${encodeURIComponent(query)}`);
  const results = [], seen = {};
  const re = /<a[^>]+href="(https:\/\/donghuaworld\.com\/anime\/[^"#?]+\/)"[^>]*(?:title="([^"]*)")?/g;
  let m;
  while ((m = re.exec(html))) {
    if (seen[m[1]]) continue;
    seen[m[1]] = 1;
    const slugTitle = m[1].replace(/.*\/anime\/|\/$/g, "").replace(/-/g, " ");
    results.push({ url: m[1], title: m[2] || slugTitle, slugTitle });
  }
  return results;
}

async function findSeries(titles, mediaType, season) {
  const queries = [];
  titles.forEach((t) => {
    if (mediaType === "tv" && season > 1) queries.push(`${t} season ${season}`);
    queries.push(t);
  });
  let best = null;
  for (const q of queries) {
    for (const r of await search(q)) {
      let score = Math.max(similarity(q, r.title), similarity(q, r.slugTitle));
      if (mediaType === "tv" && season > 1 && new RegExp(`season ${season}\\b`, "i").test(r.title + " " + r.slugTitle)) score += 0.3;
      if (!best || score > best.score) best = Object.assign({ score }, r);
    }
    if (best && best.score >= 0.8) break;
  }
  return best && best.score >= 0.5 ? best : null;
}

async function findEpisodeUrls(seriesUrl, episode) {
  const html = await getText(seriesUrl);
  const re = /href="(https:\/\/donghuaworld\.com\/[^"\/]*-episode-(\d+)(?:-(\d+))?(?:-4k)?-multi-subtitles\/)"/g;
  const ep = Number(episode);
  let m;
  const exact = [], ranged = [];
  while ((m = re.exec(html))) {
    const a = parseInt(m[2], 10), b = m[3] ? parseInt(m[3], 10) : a;
    if (a === ep && !m[3]) exact.push(m[1]);
    else if (ep >= a && ep <= b) ranged.push(m[1]);
  }
  const uniq = (arr) => arr.filter((u, i) => arr.indexOf(u) === i);
  const k4 = (u) => (/-4k-/.test(u) ? 0 : 1);
  const e = uniq(exact).sort((x, y) => k4(x) - k4(y));
  const r = uniq(ranged).sort((x, y) => k4(x) - k4(y));
  return e.concat(r);
}

async function findMovieUrl(seriesUrl) {
  const html = await getText(seriesUrl);
  const m = /href="(https:\/\/donghuaworld\.com\/[^"\/]+-multi-subtitles\/)"/.exec(html);
  return m ? m[1] : seriesUrl;
}

function extractEmbeds(html) {
  const found = {}, out = [];
  const add = (u) => {
    u = String(u).replace(/&amp;/g, "&").replace(/\\\//g, "/").replace(/^\/\//, "https://");
    if (!/^https?:\/\//i.test(u)) return;
    if (/(histats|google|facebook|twitter|t\.me|whatsapp|gravatar|wp-content|wp-json|disqus)/i.test(u)) return;
    if (!found[u]) { found[u] = 1; out.push(u); }
  };
  let m;
  const playi = /https?:\/\/playi\.donghuaworld\.com\/[^\s"'<>?&]+/g;
  while ((m = playi.exec(html))) add(m[0]);
  const dm = /https?:\/\/geo\.dailymotion\.com\/player\/\w+\.html\?video=[\w]+/g;
  while ((m = dm.exec(html))) add(m[0]);
  const dm2 = /https?:\/\/(?:www\.)?dailymotion\.com\/(?:embed\/)?video\/[\w]+/g;
  while ((m = dm2.exec(html))) add(m[0]);
  const rb = /https?:\/\/rumble\.com\/embed\/[\w]+\/?/g;
  while ((m = rb.exec(html))) add(m[0]);

  const ifr = /<iframe[^>]+(?:src|data-src|data-lazy-src)=["']([^"']+)["']/gi;
  while ((m = ifr.exec(html))) add(m[1]);

  const attr = /(?:value|data-[\w-]+)=["']([A-Za-z0-9+/=]{24,})["']/g;
  while ((m = attr.exec(html))) {
    const d = b64decode(m[1]);
    const f = /<iframe[^>]+src=["']([^"']+)["']/i.exec(d);
    if (f) add(f[1]);
    else if (/^https?:\/\//i.test(d.trim())) add(d.trim());
  }
  const du = /data-(?:src|url|embed|link|video|server)[\w-]*=["'](https?:\/\/[^"']+)["']/gi;
  while ((m = du.exec(html))) add(m[1]);
  const pl = /https?:\\?\/\\?\/[^"'\s<>\\]+?\.m3u8[^"'\s<>\\]*/g;
  while ((m = pl.exec(html))) add(m[0]);
  return out;
}

// ---------- quality handling ----------
function qualityLabel(h) {
  if (h >= 2000) return "2160p (4K)";
  if (h >= 1400) return "1440p";
  if (h >= 1000) return "1080p";
  if (h >= 700) return "720p";
  if (h >= 460) return "480p";
  if (h >= 340) return "360p";
  return h + "p";
}

function absUrl(base, rel) {
  if (/^https?:/i.test(rel)) return rel;
  if (rel[0] === "/") return base.replace(/^(https?:\/\/[^\/]+).*/, "$1") + rel;
  return base.replace(/[^\/]*$/, "") + rel;
}

async function expandHls(masterUrl, hdrs) {
  const out = [{ url: masterUrl, quality: "Auto", height: 0, master: true }];
  try {
    const txt = await getText(masterUrl, hdrs);
    if (txt.indexOf("#EXTM3U") !== 0) DIAG.push("master?" + txt.length + ":" + txt.slice(0, 30).replace(/\s+/g, " "));
    const lines = txt.split(/\r?\n/);
    const byHeight = {};
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.indexOf("#EXT-X-STREAM-INF") !== 0) continue;
      let next = "";
      for (let k = i + 1; k < lines.length; k++) {
        const t = lines[k].trim();
        if (t && t[0] !== "#") { next = t; break; }
      }
      if (!next) continue;
      const res = /RESOLUTION=(\d+)x(\d+)/.exec(line);
      const nm = /NAME="?(\d{3,4})p?"?/.exec(line);
      const hRaw = res ? parseInt(res[2], 10) : nm ? parseInt(nm[1], 10) : 0;
      const wRaw = res ? parseInt(res[1], 10) : 0;
      const h = Math.max(hRaw, Math.round((wRaw * 9) / 16));
      if (!h) continue;
      const bw = parseInt((/(?:^|[,:])BANDWIDTH=(\d+)/.exec(line) || [0, 0])[1], 10);
      const avc = /avc1/i.test(line);
      const cur = byHeight[h];
      if (!cur || (avc && !cur.avc) || (avc === cur.avc && bw > cur.bw)) {
        byHeight[h] = { url: absUrl(masterUrl, next), height: h, bw: bw, avc: avc };
      }
    }
    const hs = Object.keys(byHeight).map(Number).sort((x, y) => y - x);
    if (hs.length) {
      out[0].quality = "Auto (up to " + qualityLabel(hs[0]) + ")";
      out[0].height = hs[0];
      hs.forEach((h) => out.push({ url: byHeight[h].url, quality: qualityLabel(h), height: h }));
    }
  } catch (e) {}
  return out;
}

async function fetchJsonSafe(u, h) {
  try {
    const r = await fetch(u, { headers: h });
    const t = await r.text();
    const j = JSON.parse(t);
    return j || null;
  } catch (e) { return null; }
}

function randHex(n) {
  let s = "";
  while (s.length < n) s += Math.floor(Math.random() * 16).toString(16);
  return s.toUpperCase();
}

async function linksFromMeta(j, H) {
  const q = j && j.qualities, out = [], seenH = {};
  if (!q) return out;
  try {
    Object.keys(q).forEach((k) => {
      if (!/^\d+$/.test(k)) return;
      (q[k] || []).forEach((it) => {
        if (!it || !it.url || it.type === "application/x-mpegURL") return;
        const h = parseInt(k, 10);
        if (seenH[h]) return;
        seenH[h] = 1;
        out.push({ url: it.url, quality: qualityLabel(h), height: h });
      });
    });
  } catch (e) {}
  const auto = q.auto && q.auto[0];
  if (auto && auto.url) {
    let hls = await expandHls(auto.url, UA_DM);
    if (hls.length === 1) hls = await expandHls(auto.url, H);
    hls.forEach((l) => { if (l.master || !seenH[l.height]) out.push(l); });
  }
  return out;
}

const maxH = (links) => links.reduce((m, l) => Math.max(m, l.height || 0), 0);

async function resolveDailymotion(url, pageUrl) {
  const id = (/[?&]video=([^&]+)/.exec(url) || /\/video\/([^?_\/]+)/.exec(url) || [])[1];
  if (!id) return [];
  const playerId = (/\/player\/(\w+)\.html/.exec(url) || [])[1];
  const ref = pageUrl || BASE + "/";
  const v1 = randHex(32), ts = String(Math.floor(Math.random() * 90000) + 10000);
  const H = Object.assign({}, UA_DM, { Referer: ref, Origin: BASE, Cookie: "v1st=" + v1 + "; ts=" + ts });
  const plain = `https://www.dailymotion.com/player/metadata/video/${id}`;

  const full = plain + "?" + [
    "embedder=" + encodeURIComponent(ref),
    "geo=1",
    playerId ? "player-id=" + playerId : "",
    "locale=en-US",
    "dmV1st=" + v1,
    "dmTs=" + ts,
    "is_native_app=0",
  ].filter(Boolean).join("&");

  const attempts = [
    { name: "full", url: full, h: H },
    { name: "embedder", url: `${plain}?embedder=${encodeURIComponent(ref)}`, h: H },
    { name: "plain", url: plain, h: UA_DM },
  ];
  let best = [], bestName = "";
  for (const at of attempts) {
    const j = await fetchJsonSafe(at.url, at.h);
    if (!j || !j.qualities) { DIAG.push(at.name + ":fail"); continue; }
    const links = await linksFromMeta(j, at.h);
    const hs = links.map((l) => l.height).filter(Boolean).sort((x, y) => x - y);
    DIAG.push(at.name + ":" + (hs.join("/") || "auto"));
    if (maxH(links) > maxH(best) || (!best.length && links.length)) { best = links; bestName = at.name; }
    if (maxH(best) >= 2000) break;
  }
  if (maxH(best) < 1000) {
    try {
      const j0 = await fetchJsonSafe(full, H);
      const xid = j0 && (j0.id || j0.video_id);
      if (xid && xid !== id) {
        const j = await fetchJsonSafe(`https://www.dailymotion.com/player/metadata/video/${xid}?embedder=${encodeURIComponent(ref)}&dmV1st=${v1}&dmTs=${ts}`, H);
        if (j && j.qualities) {
          const links = await linksFromMeta(j, H);
          DIAG.push("xid:" + (links.map((l) => l.height).filter(Boolean).sort((x, y) => x - y).join("/") || "auto"));
          if (maxH(links) > maxH(best)) { best = links; bestName = "xid"; }
        }
      }
    } catch (e) {}
  }
  best.forEach((o) => { o.info = bestName; });
  return best;
}

function hostOf(u) {
  const m = /^https?:\/\/([^\/?#]+)/i.exec(u);
  return m ? m[1] : u;
}

async function resolveRumble(embed, pageUrl) {
  const id = (/\/embed\/([\w]+)/.exec(embed) || [])[1];
  if (!id) return [];
  const H = Object.assign({}, UA, { Referer: pageUrl || BASE + "/" });
  const txt = await getText(`https://rumble.com/embedJS/u3/?request=video&ver=2&v=${id}`, H);
  let j;
  try { j = JSON.parse(txt); } catch (e) { DIAG.push("rumble:badjson"); return []; }
  const PH = Object.assign({}, UA, { Referer: "https://rumble.com/" });
  const out = [], seen = {};
  const add = (url, h) => {
    if (!url || seen[url]) return;
    seen[url] = 1;
    out.push({ url: url, quality: qualityLabel(h), height: h, host: "Rumble", hdrs: PH });
  };
  ["mp4", "webm"].forEach((fmt) => {
    const grp = j.ua && j.ua[fmt];
    if (!grp) return;
    Object.keys(grp).forEach((k) => {
      const it = grp[k];
      const h = (it && it.meta && it.meta.h) || parseInt(k, 10);
      if (h && it && it.url) add(it.url, h);
    });
  });
  const hls = j.u && j.u.hls && j.u.hls.auto && j.u.hls.auto.url;
  if (hls) {
    const list = await expandHls(hls, PH);
    list.forEach((l) => { if (!seen[l.url]) { seen[l.url] = 1; l.host = "Rumble"; l.hdrs = PH; out.push(l); } });
  }
  DIAG.push("rumble:" + (out.map((l) => l.height).filter(Boolean).sort((x, y) => x - y).join("/") || "none"));
  return out;
}

function collectHlsUrls(node, out, seen) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) collectHlsUrls(node[i], out, seen);
    return;
  }
  if (typeof node.url === "string" && node.url && !seen[node.url]) {
    seen[node.url] = 1;
    out.push(node.url);
  }
  Object.keys(node).forEach((k) => collectHlsUrls(node[k], out, seen));
}

// Dark Server ("playi.donghuaworld.com"): fetch relay JSON from playing.donghuaworld.com,
// extract ua.hls (or u.hls), expand master playlist, and fall back to Rumble embed if needed.
async function resolveDarkServer(embed, pageUrl) {
  const clean = String(embed || "").split("?")[0].replace(/\/+$/, "");
  const id = (clean.split("/").pop() || "").trim();
  const PH = Object.assign({}, UA_DESKTOP, {
    Referer: PLAYI_BASE + "/",
    Origin: PLAYI_BASE,
  });
  const out = [], seen = {};

  if (id) {
    const relayUrl = `${RELAY_BASE}?json=1&id=${encodeURIComponent(id)}`;
    const j = await fetchJsonSafe(relayUrl, PH);
    if (j && j.ok && j.data) {
      const d = j.data;
      const uaObj = (d.ua && Object.keys(d.ua).length) ? d.ua : (d.u || {});
      const hlsUrls = [], hlsSeen = {};
      collectHlsUrls(uaObj && uaObj.hls, hlsUrls, hlsSeen);
      if (!hlsUrls.length && d.u && d.u.hls) {
        collectHlsUrls(d.u.hls, hlsUrls, hlsSeen);
      }
      for (const hlsUrl of hlsUrls) {
        const list = await expandHls(hlsUrl, PH);
        list.forEach((l) => {
          if (!seen[l.url]) {
            seen[l.url] = 1;
            l.host = "Dark Server";
            l.hdrs = PH;
            l.info = "relay";
            out.push(l);
          }
        });
      }
      DIAG.push("dark:" + (out.map((l) => l.height).filter(Boolean).sort((x, y) => x - y).join("/") || (hlsUrls.length ? "hls" : "empty")));
    } else {
      DIAG.push("dark:relay_fail");
    }
  }

  if (!out.length && id) {
    const fallbackLinks = await resolveRumble(`https://rumble.com/embed/${id}/`, PLAYI_BASE + "/");
    fallbackLinks.forEach((l) => {
      if (!seen[l.url]) {
        seen[l.url] = 1;
        l.host = "Dark Server";
        l.info = "rumble-fallback";
        out.push(l);
      }
    });
  }
  return out;
}

async function resolveGeneric(embed, pageUrl) {
  if (/playi\.donghuaworld\.com/i.test(embed)) {
    return await resolveDarkServer(embed, pageUrl);
  }
  const origin = "https://" + hostOf(embed);
  const H = Object.assign({}, UA, { Referer: pageUrl || BASE + "/" });
  const raw = await getText(embed, H);
  const html = raw.replace(/\\\//g, "/").replace(/&amp;/g, "&");
  const PH = Object.assign({}, UA, { Referer: embed, Origin: origin });
  const out = [], seen = {};
  const push = (l) => { if (!seen[l.url]) { seen[l.url] = 1; l.hdrs = PH; l.host = hostOf(embed); out.push(l); } };
  let m;

  const re = /https?:\/\/[^"'\s<>\\]+?\.m3u8[^"'\s<>\\]*/g;
  const hls = [];
  while ((m = re.exec(html))) if (hls.indexOf(m[0]) < 0) hls.push(m[0]);
  for (const u of hls.slice(0, 3)) {
    const list = await expandHls(u, PH);
    list.forEach(push);
  }

  const lab = (v) => { const n = parseInt(v, 10); return n ? qualityLabel(n) : String(v); };
  const pat = [
    /["']?(?:file|src|url)["']?\s*:\s*["'](https?:[^"']+\.(?:mp4|webm|m3u8)[^"']*)["']\s*,\s*["']?(?:label|res|quality|size|title)["']?\s*:\s*["']?(\d{3,4})p?["']?/gi,
    /["']?(?:label|res|quality|size)["']?\s*:\s*["']?(\d{3,4})p?["']?\s*,\s*["']?(?:file|src|url)["']?\s*:\s*["'](https?:[^"']+)["']/gi,
    /<source[^>]+src=["'](https?:[^"']+)["'][^>]*(?:size|res|label|title|data-res)=["'](\d{3,4})p?["']/gi,
    /<source[^>]+(?:size|res|label|title|data-res)=["'](\d{3,4})p?["'][^>]*src=["'](https?:[^"']+)["']/gi,
  ];
  pat.forEach((r, idx) => {
    while ((m = r.exec(html))) {
      const swap = idx === 1 || idx === 3;
      const url = swap ? m[2] : m[1], q = swap ? m[1] : m[2];
      push({ url: url, quality: lab(q), height: parseInt(q, 10) || 0 });
    }
  });

  const mp = /https?:\/\/[^"'\s<>\\]+?\.(?:mp4|webm)(?:\?[^"'\s<>\\]*)?/g;
  while ((m = mp.exec(html))) push({ url: m[0], quality: "Direct", height: 0 });

  const scripts = [];
  const sr = /<script[^>]+src=["']([^"']+)["']/gi;
  while ((m = sr.exec(raw)) && scripts.length < 3) scripts.push(hostOf(m[1]) + m[1].replace(/^https?:\/\/[^\/]+/, "").slice(0, 40));
  DIAG.push("gen " + embed.slice(0, 110) + " len=" + raw.length + " found=" + out.length);
  DIAG.push("page[" + raw.replace(/\s+/g, " ").slice(0, 260) + "]");
  if (scripts.length) DIAG.push("js:" + scripts.join(","));
  return out;
}

async function resolve(embed, pageUrl) {
  try {
    if (/playi\.donghuaworld\.com/i.test(embed)) return await resolveDarkServer(embed, pageUrl);
    if (/dailymotion\.com/.test(embed)) return await resolveDailymotion(embed, pageUrl);
    if (/rumble\.com/.test(embed)) return await resolveRumble(embed, pageUrl);
    return await resolveGeneric(embed, pageUrl);
  } catch (e) { DIAG.push("resolve err " + (e && e.message)); }
  return [];
}

// ---------- entry point ----------
async function getStreams(tmdbId, mediaType, season, episode) {
  const dbg = [];
  DIAG.length = 0;
  const fail = (m) => [{ name: "DonghuaWorld DEBUG", title: dbg.concat(m).join(" > "), url: "https://debug.invalid/", quality: "debug" }];
  try {
    dbg.push("tmdb=" + tmdbId + " s=" + season + " e=" + episode);

    const subsP = mediaType === "tv" ? getSubtitles(tmdbId, episode) : Promise.resolve([]);

    const titles = await getTitles(tmdbId, mediaType);
    dbg.push("titles=" + titles.join("|"));
    if (!titles.length) return fail("no titles");
    const series = await findSeries(titles, mediaType, Number(season) || 1);
    dbg.push("series=" + (series ? series.url : "none"));
    if (!series) return fail("series not found");

    const pages = mediaType === "tv"
      ? await findEpisodeUrls(series.url, episode || 1)
      : [await findMovieUrl(series.url)];
    dbg.push("pages=" + pages.length);
    if (!pages.length) return fail("episode not found");

    const streams = [];
    let top = 0;
    let subs = null;
    for (const pageUrl of pages) {
      const embeds = extractEmbeds(await getText(pageUrl));
      DIAG.push("page " + pageUrl.replace(BASE, "") + " embeds[" + embeds.map(hostOf).join(",") + "]");
      const is4kPage = /-4k-/.test(pageUrl);
      for (const e of embeds) {
        const links = await resolve(e, pageUrl);
        links.sort((a, b) => b.height - a.height);
        if (links.length && subs === null) subs = await subsP;
        links.forEach((l) => {
          top = Math.max(top, l.height || 0);
          streams.push({
            name: "DonghuaWorld",
            title: (l.host || "Dailymotion") + (is4kPage ? " [4K page]" : "") + (l.info ? " (" + l.info + ")" : ""),
            url: l.url,
            quality: l.quality,
            headers: l.hdrs || UA,
            provider: "donghuaworld",
            subtitles: subs || [],
          });
        });
      }
      if (top >= 1400) break;
    }
    if (subs === null) subs = await subsP;
    if (!streams.length) return [{ name: "DEBUG " + DIAG.join(" | ").slice(0, 1200), title: dbg.concat("no playable streams").join(" > "), url: "https://debug.invalid/", quality: "debug" }];
    streams.push({ name: "INFO " + DIAG.join(" | ").slice(0, 1200), title: DIAG.join(" | ").slice(0, 1200), url: "https://debug.invalid/", quality: "info" });
    return streams;
  } catch (err) {
    return fail("ERROR " + (err && err.message));
  }
}

module.exports = { getStreams };
