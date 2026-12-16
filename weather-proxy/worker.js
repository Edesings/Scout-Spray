/**
 * Scout & Spray weather-API cache proxy.
 *
 * Problem this solves: every visitor's own browser used to call api.open-meteo.com directly,
 * and Open-Meteo's free tier counts a weighted cost per request (locations x variables x days),
 * not a flat "1 request = 1 call". A handful of page reloads could burn the whole hourly quota,
 * leaving the map silently (or, after the 2026-12-16 fix in js/map-engine.js's
 * proceedWithLocation, visibly) blank for every visitor until the quota resets. This Worker sits
 * in front of Open-Meteo: many visitors asking for the same grid/place within a short window now
 * share ONE real upstream call via Cloudflare's edge cache, instead of each visitor spending
 * their own.
 *
 * How the site uses this: js/map-engine.js's own om(openMeteoUrl) helper wraps every Open-Meteo
 * URL it builds as  WEATHER_PROXY_BASE + encodeURIComponent(openMeteoUrl)  instead of fetching
 * it directly. This Worker fetches that target URL on a cache miss, caches the response for a
 * while, and serves the cached copy on a hit -- the site's own request-building code otherwise
 * didn't change at all.
 *
 * Deployed at: https://scout-spray-weather.eramuseloise.workers.dev (Cloudflare account
 * eramuseloise@gmail.com -- Workers & Pages -> scout-spray-weather -> Edit code, to update this
 * in place; this file is kept here too so the logic lives in the repo, not only the dashboard).
 *
 * Upgrading to a paid Open-Meteo plan later: set the OPEN_METEO_API_KEY secret on this Worker
 * (dashboard -> scout-spray-weather -> Settings -> Variables and Secrets -> Add). This code then
 * automatically switches the target host to Open-Meteo's "customer-" prefix and attaches the key
 * -- no change needed on the Scout & Spray site itself, and no change needed here either.
 */

const ALLOWED_HOSTS = new Set([
  'api.open-meteo.com',
  'archive-api.open-meteo.com',
  'geocoding-api.open-meteo.com',
  'customer-api.open-meteo.com',
  'customer-archive-api.open-meteo.com',
  'customer-geocoding-api.open-meteo.com'
]);

function corsHeaders(extra) {
  const h = new Headers(extra || {});
  h.set('Access-Control-Allow-Origin', '*');
  h.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
  h.set('Access-Control-Allow-Headers', 'Content-Type');
  return h;
}

export default {
  async fetch(request, env, ctx) {
    const incoming = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    if (incoming.pathname !== '/proxy') {
      return new Response('Scout and Spray weather proxy is up. Use /proxy?url=OPEN_METEO_URL', {
        status: 200,
        headers: corsHeaders({ 'Content-Type': 'text/plain' })
      });
    }

    const targetParam = incoming.searchParams.get('url');
    if (!targetParam) {
      return new Response('Missing url query parameter', { status: 400, headers: corsHeaders() });
    }

    let targetUrl;
    try {
      targetUrl = new URL(targetParam);
    } catch (e) {
      return new Response('Malformed url parameter', { status: 400, headers: corsHeaders() });
    }

    if (!ALLOWED_HOSTS.has(targetUrl.hostname)) {
      return new Response('Target host not allowed: ' + targetUrl.hostname, { status: 403, headers: corsHeaders() });
    }

    if (env.OPEN_METEO_API_KEY) {
      if (!targetUrl.hostname.startsWith('customer-')) {
        targetUrl.hostname = 'customer-' + targetUrl.hostname;
      }
      targetUrl.searchParams.set('apikey', env.OPEN_METEO_API_KEY);
    }

    const cache = caches.default;
    const cacheKey = new Request(targetUrl.toString(), { method: 'GET' });

    const cached = await cache.match(cacheKey);
    if (cached) {
      const hit = new Response(cached.body, cached);
      hit.headers.set('X-Proxy-Cache', 'HIT');
      Object.entries(Object.fromEntries(corsHeaders())).forEach(function (pair) {
        hit.headers.set(pair[0], pair[1]);
      });
      return hit;
    }

    let upstream;
    try {
      upstream = await fetch(targetUrl.toString());
    } catch (e) {
      return new Response('Upstream fetch failed: ' + (e && e.message), { status: 502, headers: corsHeaders() });
    }

    const bodyText = await upstream.text();

    const isGeocode = targetUrl.hostname.includes('geocoding');
    const ttlSeconds = isGeocode ? 600 : 1800;

    const respHeaders = corsHeaders({
      'Content-Type': upstream.headers.get('Content-Type') || 'application/json'
    });

    if (upstream.ok) {
      const cacheableHeaders = new Headers(respHeaders);
      cacheableHeaders.set('Cache-Control', 'public, max-age=' + ttlSeconds);
      const toCache = new Response(bodyText, { status: upstream.status, headers: cacheableHeaders });
      ctx.waitUntil(cache.put(cacheKey, toCache));
    }

    const out = new Response(bodyText, { status: upstream.status, headers: respHeaders });
    out.headers.set('X-Proxy-Cache', 'MISS');
    return out;
  }
};
