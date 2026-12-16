/* ============================================================================
   map-engine.js — Scout & Spray shared stress-map engine.

   Mechanically extracted (verbatim, behavior-preserving) from tracker.html's
   <script> block, 2026-10-19, as the shared half of the tracker.html /
   my-farms.html engine split. This is NOT a rewrite: every intrinsic function
   below -- Leaflet bootstrap, the national/local grid builders, color math
   (INTENSITY/RAW_STOPS/colorScale/*Color/*Score), soil fetching + caching
   (ISRIC SoilGrids + AGIS soil patterns), province-polygon clipping
   (turf.intersect via getProvincePolyPieces/turfGeomToLatLngPolys), the
   Voronoi renderer (renderVoronoiCells), geocoding/typeahead, the day
   scrubber, PDF export, and the share-button handlers -- is tracker.html's
   own code, copied line-for-line. The only changes are the ones the
   coordinator explicitly asked for, to turn page-global script into a
   closure-scoped factory:

     - Wrapped in createStressMapEngine(containerId, opts) so engine state
       (stressMap, gridData, nationalGridData, activeLayerKey, activeDayIdx,
       viewScope, lastSearchedLatLon, searchedPlaceMarker, localGeoOverlay,
       etc.) is closed over, not global -- two instances can coexist.
     - registerLayerGroup(label, entries, {premium}) / registerLayerDefinition
       (key, def) replace the hardcoded FREE_LAYERS/PREMIUM_LAYERS page
       constants and RAW_STOPS/INTENSITY/LEGENDS being the only possible
       layers; a host page supplies its own groups before its first search.
     - addOverlayLayerGroup(name) gives a host page its own L.layerGroup,
       already added to the map, instead of ever touching stressMap directly.
     - on(eventName, cb) for 'layerChanged', 'searchResolved',
       'nationalGridLoaded', 'mapClick' replaces the one spot (my-farms.html's
       extra `if(pestMap) renderPestLayer();` inline in ensureNationalGridLoaded's
       .then()) where a page-specific function used to be called by name.
     - opts.premiumPromptHtml replaces the hardcoded `<a href="my-farms.html">
       See what's in Pro &rarr;</a>` link in the premium-layer-locked prompt.
     - setSnapshotExtra(fn) replaces the page-global `lastDiagnosisResult` the
       PDF export used to read directly -- self-check itself stays out of this
       module entirely, per the coordinator's instruction.
     - computePointValue, fetchGridBatch, getProvincePolyPieces,
       turfGeomToLatLngPolys, bboxesOverlap, and bandIndex are exposed as
       read-only methods on the returned object.

   Deliberately NOT here, staying page-specific as instructed:
     - Self-check (qState/wireGroup/diagnose) and the log dashboard
       (loadLog/renderLog/renderLogTrend) -- byte-identical in both original
       files today, to be handled when my-farms.html itself is rewritten.
     - The "yr" footer copyright-year snippet -- page chrome, not map engine.
     - SAMPLE_REGIONAL / #regionalBars -- an illustrative sample-data panel,
       not map/geo code.

   DOM ids this module depends on and expects the host page to provide,
   exactly as tracker.html already does (all confirmed identical strings in
   both tracker.html and my-farms.html during the earlier analysis, so only
   the map container itself needed to become a parameter):
   #mapControls, #weatherBtn, #weatherPlace, #weatherResult, #shareStatus,
   #exportPdfBtn, #shareWhatsappBtn/#shareTwitterBtn/#shareFacebookBtn/
   #shareEmailBtn/#shareCopyBtn/#shareNativeBtn (share buttons, exact ids per
   tracker.html), #climateCompare, #dayScrubber (via buildDayScrubber), plus
   whatever CSS classes map-engine.css documents.
   The Leaflet map container id is the one exception: it is this factory's
   own `containerId` parameter, not a hardcoded 'stressMap' string.

   opts:
     - containerId (first positional arg, not opts) — the Leaflet container's DOM id.
     - opts.premiumPromptHtml — HTML string (link + text) shown when a visitor
       picks a premium-gated layer; defaults to tracker.html's own original link.
     - opts.shareFallbackText — share text used when no search has happened yet;
       defaults to tracker.html's own original string.

   ADDENDUM, added while integrating my-farms.html (2026-10-19), flagged for the
   coordinator's review -- these go beyond the originally-approved API surface:
     - getBands(layerKey) / getLegend(layerKey) / getRawStops(layerKey): read-only
       accessors needed by my-farms.html's kept, untouched layer-warnings system
       and its already-retired Pest Watch map code (see that file's own comments).
     - registerLayerDefinition now also folds a registered key's rawStops/
       intensityFn/legend into the engine's internal BANDS/LEGENDS lookups, so a
       custom key (e.g. a pest layer) colors and legends correctly, not just
       computes a value.
     - hasMap() / ensureMap(lat,lon): needed so a host page can show the (empty)
       map before any search has happened (my-farms.html's "drop a pin" flow).
     - search(loc): exposes proceedWithLocation directly, needed so a host page
       can jump straight to an already-known location (e.g. my-farms.html's
       "jump to saved farm") without re-geocoding by name through the search box.
     - The outer current-conditions fetch in proceedWithLocation now also
       requests relative_humidity_2m_mean, and lastWeatherSummary carries a
       humidityToday field — tracker.html's own UI never reads it; my-farms.html's
       kept Pest Watch pie chart does.

   ADDENDUM, added while integrating index.html (2026-10-19), flagged for the
   coordinator's review -- these also go beyond the originally-approved API surface:
     - switchToNationalView(scopeId?) / switchToLocalView(): expose the same scope-
       recenter functions the in-map ViewScopeControl already calls internally,
       so a host page's OWN page-level scope-toggle UI (index.html's topbar
       dropdown, which exists before any map does) can drive the same behavior.
       switchToNationalView() now takes an optional scopeId (2026-11-14, per-
       country split -- see VIEW_SCOPES below); omitted or unrecognized falls
       back to 'southern-africa' (the original, only, whole-region behavior),
       so every pre-existing no-arg caller keeps working unchanged. Neither
       gained a new safety guard: switchToNationalView() still calls
       stressMap.fitBounds() with no null-check if no map exists yet
       (same as before -- it was previously only reachable via a control that only
       ever got created after ensureMap()), so a host page calling it from a
       page-level button must itself check hasMap() first, same discipline as
       the existing ensureMap()/addOverlayLayerGroup() callers already use.
     - getViewScope(): read-only accessor, needed so a host page's own scope-
       toggle UI can mirror the engine's real state after calling either switch
       method above, since switchToNationalView() can fail or no-op (e.g.
       national-grid load error, already-mid-switch) without
       throwing or otherwise reporting that back to the caller.
   ============================================================================ */

// Weather-API cache proxy (added 2026-12-16). Every Open-Meteo call this module makes is routed
// through a small Cloudflare Worker (see /weather-proxy/worker.js in this repo for its source)
// that caches responses at Cloudflare's edge for a while. Why: Open-Meteo's free tier counts a
// WEIGHTED cost per request (locations x variables x days), not a flat "1 request = 1 call" --
// a handful of page reloads could burn the whole hourly quota on their own, long before "many
// real visitors" is even in play. Routing through this shared cache means many visitors asking
// for the same grid/place within a short window share ONE real upstream call instead of each
// spending their own -- this is what actually fixes the "no shading" bug at any real scale,
// rather than just explaining it better (see proceedWithLocation's own fix, same date). If the
// proxy itself is ever unreachable, om() below falls back to calling Open-Meteo directly, same
// as before this change, so a proxy outage degrades to the old (rate-limited) behavior rather
// than breaking the map outright.
const WEATHER_PROXY_BASE = 'https://scout-spray-weather.eramuseloise.workers.dev/proxy?url=';
function om(openMeteoUrl){
  return WEATHER_PROXY_BASE + encodeURIComponent(openMeteoUrl);
}

function createStressMapEngine(containerId, opts){
  opts = opts || {};
  const premiumPromptHtml = opts.premiumPromptHtml || '<a href="my-farms.html">See what\'s in Pro &rarr;</a>';
  // DEVIATION, added during the my-farms.html integration step (not part of the original approved
  // spec): tracker.html and my-farms.html each hardcoded their own fallback share text. Same
  // pattern as premiumPromptHtml above.
  const shareFallbackText = opts.shareFallbackText || 'Check crop stress conditions with Scout & Spray’s Abiotic Stress Tracker:';

  // ---- event emitter -- on('layerChanged'|'searchResolved'|'nationalGridLoaded'|'mapClick', cb) ----
  const listeners = {};
  function on(eventName, cb){
    (listeners[eventName] = listeners[eventName] || []).push(cb);
  }
  function emit(eventName, payload){
    (listeners[eventName] || []).forEach(cb=>{
      try{ cb(payload); }catch(err){ console.error('[map-engine] listener for "'+eventName+'" threw', err); }
    });
  }

  // ---- host-page overlay groups (e.g. farm markers) -- see addOverlayLayerGroup below ----
  const pendingOverlayGroups = [];
  function addOverlayLayerGroup(name){
    const group = L.layerGroup();
    group.scoutSprayGroupName = name;
    pendingOverlayGroups.push(group);
    if(stressMap && !stressMap.hasLayer(group)) group.addTo(stressMap);
    return group;
  }

  // ---------- WEATHER COMPARISON (live public API, no key, no personal data) ----------
  function weatherCodeLabel(code){
    if(code===0) return 'clear sky';
    if([1,2,3].includes(code)) return 'partly cloudy';
    if([45,48].includes(code)) return 'foggy';
    if([51,53,55,56,57].includes(code)) return 'drizzle';
    if([61,63,65,66,67].includes(code)) return 'rain';
    if([71,73,75,77].includes(code)) return 'snow';
    if([80,81,82].includes(code)) return 'rain showers';
    if([85,86].includes(code)) return 'snow showers';
    if([95,96,99].includes(code)) return 'thunderstorm';
    return 'mixed conditions';
  }
  // Hail isn't a separate variable Open-Meteo's forecast API exposes — WMO weather code IS the
  // real signal: 96/99 specifically mean "thunderstorm with hail" (slight/heavy), already present
  // in the exact same per-point daily fetch every other layer uses, at zero extra request cost.
  // This is genuinely sourced from Open-Meteo's own model output, not an invented proxy the way
  // droughtScore/fireScore below are -- it just can't say anything finer than what the model's
  // categorical code already distinguishes (slight vs heavy), and plain code 95 (thunderstorm,
  // hail not specifically flagged) still gets a non-zero "possible" reading since storms that
  // don't trip the model's own hail flag can still produce some hail in reality.
  function hailLevel(code){
    if(code===99) return 3; // thunderstorm with heavy hail
    if(code===96) return 2; // thunderstorm with slight hail
    if(code===95) return 1; // thunderstorm, hail not specifically flagged by the model
    return 0;                // no thunderstorm signal that day
  }
  function hailLevelLabel(level){
    if(level===3) return 'Heavy hail possible';
    if(level===2) return 'Hail possible';
    if(level===1) return 'Thunderstorms (hail not flagged)';
    return 'No hail signal';
  }

  // ---------- STRESS MAP (Leaflet + a sampled grid of nearby points) ----------
  let lastWeatherSummary = null; // filled after each successful search, read by PDF export + share
  let snapshotExtra = null; // DEVIATION: replaces tracker.html's page-global `lastDiagnosisResult`.
                             // Set via the public setSnapshotExtra(fn) method; fn() is called at PDF-export
                             // time and, if it returns {label,text}, that block is added to the PDF exactly
                             // where tracker.html's own self-check block used to go. Null (the default) means
                             // no such block is added, matching tracker.html's own behavior before any self-
                             // check result had been shown yet.
  let stressMap = null;
  let localGeoOverlay = null; // real roads + borders + place names, drawn ON TOP of the color layer (see ensureMap) — never blended with it

  // The color layer (local AND national, identically — see renderVoronoiCells) must sit BEHIND
  // the map's own real geography, not blended with it, and that must hold true the same way in
  // both views — no more "local gets roads on top, national handles it differently" split. This
  // transparent overlay (real roads + borders + place names, nothing else) lives in labelsPane
  // (z450) — above the default overlayPane (z400) where the colored Voronoi cells render — so
  // geography draws crisply on top, untouched by whatever color is under it, exactly the way
  // satellite mode's boundaries/places overlay already does. It's added once, permanently, in
  // ensureMap, and simply left on regardless of local/national/zoom — now that national view has
  // no more competing per-city labels of its own, there's nothing left for it to clash with.
  let gridData = [];       // one entry per sampled point: {lat, lon, daily:{...}}
  let gridTimes = [];      // 7 daily date strings, shared across the grid
  let activeLayerKey = 'temp';
  let activeDayIdx = 3;    // 0-2 past 3 days, 3 today, 4-6 next 3 days
  let viewScope = 'local'; // 'local' (searched area) | one of VIEW_SCOPES' keys below (whole region or one country/group)
  let nationalGridData = null; // fetched once, lazily, then cached for the session
  let lastSearchedLatLon = null;
  let searchedPlaceMarker = null; // the searched town's own name label — lives outside voronoiLayer
                                   // so switching Local/South Africa view or changing the stress layer
                                   // never clears it; only a fresh search moves it
  const SA_BOUNDS = [[-34.9, 11.7], [-10.3, 41.0]];

  // Per-region "national-ish" scopes, 2026-11-14: Eloise's own feedback was that one map showing
  // all 6 countries at once is too small/cluttered to read any single country's conditions
  // clearly. Rather than a separate rendering mode, each scope here is just a tighter camera
  // bounding box to fitBounds() into -- renderNationalChoropleth() already colors every real
  // province/country polygon every time regardless of current camera position (confirmed by
  // reading it: it always tessellates the FULL SA_BOUNDS box and clips to every real shape in
  // SOUTHERN_AFRICA_GEOJSON, with no viewport filtering), so "view just Namibia" has always
  // technically been available -- it just needed a camera preset, not a new data/rendering path.
  // 'south-africa' bundles Lesotho and Eswatini in with South Africa's own 9 provinces (they're
  // both landlocked entirely within SA's own bounding rectangle anyway, so including them costs
  // nothing extra in screen space) rather than giving two tiny countries their own single-country
  // presets. Bounds are each country/group's own real bbox (derived from the exact polygon data
  // above, splitting Western Cape's MultiPolygon first so the two far-flung Prince Edward Islands
  // pieces -- real SA territory, but ~1600km south of the mainland -- don't blow the box out the
  // same way SA_BOUNDS itself already had to account for), padded outward a few tenths of a
  // degree so a country's own border doesn't sit flush against the map edge. 'south-africa' reuses
  // the exact bbox this whole region's bounds used to be, pre-neighbor-expansion (2026-09-22) --
  // already real, already tuned, never needed recomputing.
  const VIEW_SCOPES = {
    'southern-africa': { label: 'Southern Africa (full region)', bounds: SA_BOUNDS },
    'south-africa':    { label: 'South Africa + Lesotho + Eswatini', bounds: [[-34.9, 16.3], [-22.0, 32.9]] },
    'namibia':         { label: 'Namibia', bounds: [[-29.3, 11.4], [-16.6, 25.6]] },
    'botswana':        { label: 'Botswana', bounds: [[-27.2, 19.7], [-17.5, 29.6]] },
    'zimbabwe':        { label: 'Zimbabwe', bounds: [[-22.7, 24.9], [-15.3, 33.3]] },
    'mozambique':      { label: 'Mozambique', bounds: [[-27.2, 29.9], [-10.2, 41.0]] },
  };

  // ISO 3166-1 alpha-2 codes for South Africa + its 6 direct neighbors (the "Southern Africa"
  // region this site now covers end to end: real national grid points, real boundary polygons,
  // and geocoding search preference all agree on this same set). Used wherever search results or
  // place lookups need to prefer "somewhere in our region" over a same-named town elsewhere in
  // the world.
  const REGION_COUNTRY_CODES = new Set(['ZA', 'NA', 'BW', 'ZW', 'MZ', 'LS', 'SZ']);

  function buildNationalGrid(){
    // Land-filtered systematic grid (~70km spacing, 248 points), generated 2026-09-22 from the
    // real SA_PROVINCES_GEOJSON polygons below using the same ray-casting point-in-polygon test
    // as pointInGeometry() (run once offline against these exact coordinates, then embedded here
    // as a fixed array — same "precomputed list" convention the original 22-city version already
    // used, just built systematically instead of by hand-picking cities).
    // Fixes the real reported bug: the old 22-city set left huge gaps (e.g. only Bloemfontein
    // anywhere near the Lesotho border, 100km+ away, so hovering right at the border showed
    // Bloemfontein's reading) — at this density nowhere in South Africa is more than ~35-50km
    // from its nearest real sample point. `name` is the nearest REAL town purely for the
    // tooltip's label text — it never affects which value is shown; the weather reading always
    // comes from this exact point's own lat/lon, not from whatever town it's labeled with.
    // Real cost confirmed live before locking in this density: Open-Meteo's batched endpoint
    // returned all 248 points in a single ~300ms request (see fetchNationalGrid below).
    return [
      { lat:-34.369, lon:19.529, name:'Worcester', province:'Western Cape' },
      { lat:-34.369, lon:20.247, name:'Worcester', province:'Western Cape' },
      { lat:-34.369, lon:21.682, name:'George', province:'Western Cape' },
      { lat:-33.739, lon:18.453, name:'Cape Town', province:'Western Cape' },
      { lat:-33.739, lon:19.17, name:'Worcester', province:'Western Cape' },
      { lat:-33.739, lon:19.888, name:'Worcester', province:'Western Cape' },
      { lat:-33.739, lon:20.606, name:'Worcester', province:'Western Cape' },
      { lat:-33.739, lon:21.323, name:'Oudtshoorn', province:'Western Cape' },
      { lat:-33.739, lon:22.041, name:'Oudtshoorn', province:'Western Cape' },
      { lat:-33.739, lon:22.758, name:'George', province:'Western Cape' },
      { lat:-33.739, lon:23.476, name:'Knysna', province:'Eastern Cape' },
      { lat:-33.739, lon:24.193, name:'Knysna', province:'Eastern Cape' },
      { lat:-33.739, lon:24.911, name:'Gqeberha', province:'Eastern Cape' },
      { lat:-33.739, lon:25.629, name:'Gqeberha', province:'Eastern Cape' },
      { lat:-33.739, lon:26.346, name:'Gqeberha', province:'Eastern Cape' },
      { lat:-33.108, lon:18.094, name:'Cape Town', province:'Western Cape' },
      { lat:-33.108, lon:18.812, name:'Cape Town', province:'Western Cape' },
      { lat:-33.108, lon:19.529, name:'Worcester', province:'Western Cape' },
      { lat:-33.108, lon:20.247, name:'Worcester', province:'Western Cape' },
      { lat:-33.108, lon:20.964, name:'Oudtshoorn', province:'Western Cape' },
      { lat:-33.108, lon:21.682, name:'Oudtshoorn', province:'Western Cape' },
      { lat:-33.108, lon:22.4, name:'Oudtshoorn', province:'Western Cape' },
      { lat:-33.108, lon:23.117, name:'Oudtshoorn', province:'Eastern Cape' },
      { lat:-33.108, lon:23.835, name:'Graaff-Reinet', province:'Eastern Cape' },
      { lat:-33.108, lon:24.552, name:'Graaff-Reinet', province:'Eastern Cape' },
      { lat:-33.108, lon:25.27, name:'Gqeberha', province:'Eastern Cape' },
      { lat:-33.108, lon:25.987, name:'Cradock', province:'Eastern Cape' },
      { lat:-33.108, lon:26.705, name:'Cradock', province:'Eastern Cape' },
      { lat:-33.108, lon:27.423, name:'East London', province:'Eastern Cape' },
      { lat:-32.477, lon:18.453, name:'Vanrhynsdorp', province:'Western Cape' },
      { lat:-32.477, lon:19.17, name:'Vanrhynsdorp', province:'Western Cape' },
      { lat:-32.477, lon:19.888, name:'Worcester', province:'Western Cape' },
      { lat:-32.477, lon:20.606, name:'Worcester', province:'Northern Cape' },
      { lat:-32.477, lon:21.323, name:'Oudtshoorn', province:'Western Cape' },
      { lat:-32.477, lon:22.041, name:'Oudtshoorn', province:'Western Cape' },
      { lat:-32.477, lon:22.758, name:'Oudtshoorn', province:'Western Cape' },
      { lat:-32.477, lon:23.476, name:'Graaff-Reinet', province:'Eastern Cape' },
      { lat:-32.477, lon:24.193, name:'Graaff-Reinet', province:'Eastern Cape' },
      { lat:-32.477, lon:24.911, name:'Graaff-Reinet', province:'Eastern Cape' },
      { lat:-32.477, lon:25.629, name:'Cradock', province:'Eastern Cape' },
      { lat:-32.477, lon:26.346, name:'Cradock', province:'Eastern Cape' },
      { lat:-32.477, lon:27.064, name:'Cradock', province:'Eastern Cape' },
      { lat:-32.477, lon:27.781, name:'East London', province:'Eastern Cape' },
      { lat:-32.477, lon:28.499, name:'East London', province:'Eastern Cape' },
      { lat:-31.847, lon:18.812, name:'Vanrhynsdorp', province:'Western Cape' },
      { lat:-31.847, lon:19.529, name:'Vanrhynsdorp', province:'Northern Cape' },
      { lat:-31.847, lon:20.247, name:'Vanrhynsdorp', province:'Northern Cape' },
      { lat:-31.847, lon:20.964, name:'Victoria West', province:'Northern Cape' },
      { lat:-31.847, lon:21.682, name:'Victoria West', province:'Northern Cape' },
      { lat:-31.847, lon:22.4, name:'Victoria West', province:'Western Cape' },
      { lat:-31.847, lon:23.117, name:'Victoria West', province:'Northern Cape' },
      { lat:-31.847, lon:23.835, name:'Graaff-Reinet', province:'Western Cape' },
      { lat:-31.847, lon:24.552, name:'Graaff-Reinet', province:'Eastern Cape' },
      { lat:-31.847, lon:25.27, name:'Graaff-Reinet', province:'Eastern Cape' },
      { lat:-31.847, lon:25.987, name:'Cradock', province:'Eastern Cape' },
      { lat:-31.847, lon:26.705, name:'Queenstown (Komani)', province:'Eastern Cape' },
      { lat:-31.847, lon:27.423, name:'Queenstown (Komani)', province:'Eastern Cape' },
      { lat:-31.847, lon:28.14, name:'Mthatha', province:'Eastern Cape' },
      { lat:-31.847, lon:28.858, name:'Mthatha', province:'Eastern Cape' },
      { lat:-31.216, lon:18.453, name:'Vanrhynsdorp', province:'Western Cape' },
      { lat:-31.216, lon:19.17, name:'Vanrhynsdorp', province:'Northern Cape' },
      { lat:-31.216, lon:19.888, name:'Vanrhynsdorp', province:'Northern Cape' },
      { lat:-31.216, lon:20.606, name:'Victoria West', province:'Northern Cape' },
      { lat:-31.216, lon:21.323, name:'Victoria West', province:'Northern Cape' },
      { lat:-31.216, lon:22.041, name:'Victoria West', province:'Northern Cape' },
      { lat:-31.216, lon:22.758, name:'Victoria West', province:'Northern Cape' },
      { lat:-31.216, lon:23.476, name:'Victoria West', province:'Northern Cape' },
      { lat:-31.216, lon:24.193, name:'Graaff-Reinet', province:'Northern Cape' },
      { lat:-31.216, lon:24.911, name:'Graaff-Reinet', province:'Northern Cape' },
      { lat:-31.216, lon:25.629, name:'Queenstown (Komani)', province:'Eastern Cape' },
      { lat:-31.216, lon:26.346, name:'Queenstown (Komani)', province:'Eastern Cape' },
      { lat:-31.216, lon:27.064, name:'Queenstown (Komani)', province:'Eastern Cape' },
      { lat:-31.216, lon:27.781, name:'Maclear', province:'Eastern Cape' },
      { lat:-31.216, lon:28.499, name:'Mthatha', province:'Eastern Cape' },
      { lat:-31.216, lon:29.217, name:'Mthatha', province:'Eastern Cape' },
      { lat:-31.216, lon:29.934, name:'Port Shepstone', province:'Eastern Cape' },
      { lat:-30.586, lon:18.094, name:'Springbok', province:'Northern Cape' },
      { lat:-30.586, lon:18.812, name:'Springbok', province:'Northern Cape' },
      { lat:-30.586, lon:19.529, name:'Vanrhynsdorp', province:'Northern Cape' },
      { lat:-30.586, lon:20.247, name:'Vanrhynsdorp', province:'Northern Cape' },
      { lat:-30.586, lon:20.964, name:'Victoria West', province:'Northern Cape' },
      { lat:-30.586, lon:21.682, name:'Victoria West', province:'Northern Cape' },
      { lat:-30.586, lon:22.4, name:'Victoria West', province:'Northern Cape' },
      { lat:-30.586, lon:23.117, name:'Victoria West', province:'Northern Cape' },
      { lat:-30.586, lon:23.835, name:'Victoria West', province:'Northern Cape' },
      { lat:-30.586, lon:24.552, name:'Graaff-Reinet', province:'Northern Cape' },
      { lat:-30.586, lon:25.27, name:'Bloemfontein', province:'Northern Cape' },
      { lat:-30.586, lon:25.987, name:'Matatiele', province:'Eastern Cape' },
      { lat:-30.586, lon:26.705, name:'Matatiele', province:'Free State' },
      { lat:-30.586, lon:27.423, name:'Matatiele', province:'Eastern Cape' },
      { lat:-30.586, lon:28.14, name:'Maclear', province:'Eastern Cape' },
      { lat:-30.586, lon:28.858, name:'Kokstad', province:'Eastern Cape' },
      { lat:-30.586, lon:29.575, name:'Port Shepstone', province:'KwaZulu-Natal' },
      { lat:-30.586, lon:30.293, name:'Port Shepstone', province:'KwaZulu-Natal' },
      { lat:-29.955, lon:17.735, name:'Springbok', province:'Northern Cape' },
      { lat:-29.955, lon:18.453, name:'Springbok', province:'Northern Cape' },
      { lat:-29.955, lon:19.17, name:'Springbok', province:'Northern Cape' },
      { lat:-29.955, lon:19.888, name:'Vanrhynsdorp', province:'Northern Cape' },
      { lat:-29.955, lon:20.606, name:'Upington', province:'Northern Cape' },
      { lat:-29.955, lon:21.323, name:'Victoria West', province:'Northern Cape' },
      { lat:-29.955, lon:22.041, name:'Victoria West', province:'Northern Cape' },
      { lat:-29.955, lon:22.758, name:'Victoria West', province:'Northern Cape' },
      { lat:-29.955, lon:23.476, name:'Victoria West', province:'Northern Cape' },
      { lat:-29.955, lon:24.193, name:'Kimberley', province:'Northern Cape' },
      { lat:-29.955, lon:24.911, name:'Kimberley', province:'Free State' },
      { lat:-29.955, lon:25.629, name:'Bloemfontein', province:'Free State' },
      { lat:-29.955, lon:26.346, name:'Bloemfontein', province:'Free State' },
      { lat:-29.955, lon:27.064, name:'Matatiele', province:'Free State' },
      { lat:-29.955, lon:29.217, name:'Kokstad', province:'KwaZulu-Natal' },
      { lat:-29.955, lon:29.934, name:'Pietermaritzburg', province:'KwaZulu-Natal' },
      { lat:-29.955, lon:30.652, name:'Durban', province:'KwaZulu-Natal' },
      { lat:-29.324, lon:17.376, name:'Springbok', province:'Northern Cape' },
      { lat:-29.324, lon:18.094, name:'Springbok', province:'Northern Cape' },
      { lat:-29.324, lon:18.812, name:'Springbok', province:'Northern Cape' },
      { lat:-29.324, lon:19.529, name:'Upington', province:'Northern Cape' },
      { lat:-29.324, lon:20.247, name:'Upington', province:'Northern Cape' },
      { lat:-29.324, lon:20.964, name:'Upington', province:'Northern Cape' },
      { lat:-29.324, lon:21.682, name:'Upington', province:'Northern Cape' },
      { lat:-29.324, lon:22.4, name:'Upington', province:'Northern Cape' },
      { lat:-29.324, lon:23.117, name:'Kimberley', province:'Northern Cape' },
      { lat:-29.324, lon:23.835, name:'Kimberley', province:'Northern Cape' },
      { lat:-29.324, lon:24.552, name:'Kimberley', province:'Free State' },
      { lat:-29.324, lon:25.27, name:'Kimberley', province:'Free State' },
      { lat:-29.324, lon:25.987, name:'Bloemfontein', province:'Free State' },
      { lat:-29.324, lon:26.705, name:'Thaba Nchu', province:'Free State' },
      { lat:-29.324, lon:27.423, name:'Thaba Nchu', province:'Free State' },
      { lat:-29.324, lon:29.575, name:'Newcastle', province:'KwaZulu-Natal' },
      { lat:-29.324, lon:30.293, name:'Pietermaritzburg', province:'KwaZulu-Natal' },
      { lat:-29.324, lon:31.011, name:'Durban', province:'KwaZulu-Natal' },
      { lat:-28.694, lon:17.018, name:'Springbok', province:'Northern Cape' },
      { lat:-28.694, lon:19.888, name:'Upington', province:'Northern Cape' },
      { lat:-28.694, lon:20.606, name:'Upington', province:'Northern Cape' },
      { lat:-28.694, lon:21.323, name:'Upington', province:'Northern Cape' },
      { lat:-28.694, lon:22.041, name:'Upington', province:'Northern Cape' },
      { lat:-28.694, lon:22.758, name:'Kuruman', province:'Northern Cape' },
      { lat:-28.694, lon:23.476, name:'Kuruman', province:'Northern Cape' },
      { lat:-28.694, lon:24.193, name:'Kimberley', province:'Northern Cape' },
      { lat:-28.694, lon:24.911, name:'Kimberley', province:'Free State' },
      { lat:-28.694, lon:25.629, name:'Bloemfontein', province:'Free State' },
      { lat:-28.694, lon:26.346, name:'Bloemfontein', province:'Free State' },
      { lat:-28.694, lon:27.064, name:'Thaba Nchu', province:'Free State' },
      { lat:-28.694, lon:27.781, name:'Harrismith', province:'Free State' },
      { lat:-28.694, lon:29.217, name:'Newcastle', province:'KwaZulu-Natal' },
      { lat:-28.694, lon:29.934, name:'Newcastle', province:'KwaZulu-Natal' },
      { lat:-28.694, lon:30.652, name:'Newcastle', province:'KwaZulu-Natal' },
      { lat:-28.694, lon:31.369, name:'Richards Bay', province:'KwaZulu-Natal' },
      { lat:-28.694, lon:32.087, name:'Richards Bay', province:'KwaZulu-Natal' },
      { lat:-28.063, lon:20.247, name:'Upington', province:'Northern Cape' },
      { lat:-28.063, lon:20.964, name:'Upington', province:'Northern Cape' },
      { lat:-28.063, lon:21.682, name:'Upington', province:'Northern Cape' },
      { lat:-28.063, lon:22.4, name:'Kuruman', province:'Northern Cape' },
      { lat:-28.063, lon:23.117, name:'Kuruman', province:'Northern Cape' },
      { lat:-28.063, lon:23.835, name:'Kuruman', province:'Northern Cape' },
      { lat:-28.063, lon:24.552, name:'Kimberley', province:'North West' },
      { lat:-28.063, lon:25.27, name:'Kimberley', province:'Free State' },
      { lat:-28.063, lon:25.987, name:'Welkom', province:'Free State' },
      { lat:-28.063, lon:26.705, name:'Welkom', province:'Free State' },
      { lat:-28.063, lon:27.423, name:'Welkom', province:'Free State' },
      { lat:-28.063, lon:28.14, name:'Harrismith', province:'Free State' },
      { lat:-28.063, lon:28.858, name:'Harrismith', province:'Free State' },
      { lat:-28.063, lon:29.575, name:'Newcastle', province:'Free State' },
      { lat:-28.063, lon:30.293, name:'Pongola', province:'KwaZulu-Natal' },
      { lat:-28.063, lon:31.011, name:'Pongola', province:'KwaZulu-Natal' },
      { lat:-28.063, lon:31.728, name:'Manguzi', province:'KwaZulu-Natal' },
      { lat:-28.063, lon:32.446, name:'Manguzi', province:'KwaZulu-Natal' },
      { lat:-27.432, lon:20.606, name:'Upington', province:'Northern Cape' },
      { lat:-27.432, lon:21.323, name:'Upington', province:'Northern Cape' },
      { lat:-27.432, lon:22.041, name:'Kuruman', province:'Northern Cape' },
      { lat:-27.432, lon:22.758, name:'Kuruman', province:'Northern Cape' },
      { lat:-27.432, lon:23.476, name:'Kuruman', province:'Northern Cape' },
      { lat:-27.432, lon:24.193, name:'Kuruman', province:'North West' },
      { lat:-27.432, lon:24.911, name:'Vryburg', province:'North West' },
      { lat:-27.432, lon:25.629, name:'Vryburg', province:'North West' },
      { lat:-27.432, lon:26.346, name:'Welkom', province:'Free State' },
      { lat:-27.432, lon:27.064, name:'Welkom', province:'Free State' },
      { lat:-27.432, lon:27.781, name:'Welkom', province:'Free State' },
      { lat:-27.432, lon:28.499, name:'Vrede', province:'Free State' },
      { lat:-27.432, lon:29.217, name:'Vrede', province:'Free State' },
      { lat:-27.432, lon:29.934, name:'Vrede', province:'KwaZulu-Natal' },
      { lat:-27.432, lon:30.652, name:'Pongola', province:'KwaZulu-Natal' },
      { lat:-27.432, lon:31.369, name:'Manguzi', province:'KwaZulu-Natal' },
      { lat:-27.432, lon:32.087, name:'Manguzi', province:'KwaZulu-Natal' },
      { lat:-26.802, lon:20.247, name:'Upington', province:'Northern Cape' },
      { lat:-26.802, lon:22.4, name:'Kuruman', province:'Northern Cape' },
      { lat:-26.802, lon:23.117, name:'Kuruman', province:'Northern Cape' },
      { lat:-26.802, lon:23.835, name:'Kuruman', province:'North West' },
      { lat:-26.802, lon:24.552, name:'Vryburg', province:'North West' },
      { lat:-26.802, lon:25.27, name:'Vryburg', province:'North West' },
      { lat:-26.802, lon:25.987, name:'Vryburg', province:'North West' },
      { lat:-26.802, lon:26.705, name:'Klerksdorp', province:'North West' },
      { lat:-26.802, lon:27.423, name:'Klerksdorp', province:'North West' },
      { lat:-26.802, lon:28.14, name:'Johannesburg', province:'Gauteng' },
      { lat:-26.802, lon:28.858, name:'Piet Retief (eMkhondo)', province:'Mpumalanga' },
      { lat:-26.802, lon:29.575, name:'Piet Retief (eMkhondo)', province:'Mpumalanga' },
      { lat:-26.802, lon:30.293, name:'Barberton', province:'Mpumalanga' },
      { lat:-26.171, lon:20.606, name:'Upington', province:'Northern Cape' },
      { lat:-26.171, lon:22.758, name:'Kuruman', province:'North West' },
      { lat:-26.171, lon:23.476, name:'Kuruman', province:'North West' },
      { lat:-26.171, lon:24.193, name:'Mahikeng', province:'North West' },
      { lat:-26.171, lon:24.911, name:'Mahikeng', province:'North West' },
      { lat:-26.171, lon:25.629, name:'Mahikeng', province:'North West' },
      { lat:-26.171, lon:26.346, name:'Mahikeng', province:'North West' },
      { lat:-26.171, lon:27.064, name:'Rustenburg', province:'North West' },
      { lat:-26.171, lon:27.781, name:'Johannesburg', province:'Gauteng' },
      { lat:-26.171, lon:28.499, name:'Johannesburg', province:'Gauteng' },
      { lat:-26.171, lon:29.217, name:'Middelburg', province:'Mpumalanga' },
      { lat:-26.171, lon:29.934, name:'Middelburg', province:'Mpumalanga' },
      { lat:-26.171, lon:30.652, name:'Barberton', province:'Mpumalanga' },
      { lat:-25.541, lon:20.247, name:'Upington', province:'Northern Cape' },
      { lat:-25.541, lon:23.117, name:'Kuruman', province:'North West' },
      { lat:-25.541, lon:25.987, name:'Mahikeng', province:'North West' },
      { lat:-25.541, lon:26.705, name:'Rustenburg', province:'North West' },
      { lat:-25.541, lon:27.423, name:'Rustenburg', province:'North West' },
      { lat:-25.541, lon:28.14, name:'Pretoria', province:'Gauteng' },
      { lat:-25.541, lon:28.858, name:'Middelburg', province:'Gauteng' },
      { lat:-25.541, lon:29.575, name:'Middelburg', province:'Mpumalanga' },
      { lat:-25.541, lon:30.293, name:'Mbombela', province:'Mpumalanga' },
      { lat:-25.541, lon:31.011, name:'Mbombela', province:'Mpumalanga' },
      { lat:-25.541, lon:31.728, name:'Komatipoort', province:'Mpumalanga' },
      { lat:-24.91, lon:26.346, name:'Zeerust', province:'North West' },
      { lat:-24.91, lon:27.064, name:'Rustenburg', province:'North West' },
      { lat:-24.91, lon:27.781, name:'Rustenburg', province:'Limpopo' },
      { lat:-24.91, lon:28.499, name:'Mokopane', province:'Limpopo' },
      { lat:-24.91, lon:29.217, name:'Mokopane', province:'Limpopo' },
      { lat:-24.91, lon:29.934, name:'Middelburg', province:'Limpopo' },
      { lat:-24.91, lon:30.652, name:'Mbombela', province:'Mpumalanga' },
      { lat:-24.91, lon:31.369, name:'Mbombela', province:'Mpumalanga' },
      { lat:-24.279, lon:27.423, name:'Lephalale', province:'Limpopo' },
      { lat:-24.279, lon:28.14, name:'Mokopane', province:'Limpopo' },
      { lat:-24.279, lon:28.858, name:'Mokopane', province:'Limpopo' },
      { lat:-24.279, lon:29.575, name:'Polokwane', province:'Limpopo' },
      { lat:-24.279, lon:30.293, name:'Tzaneen', province:'Limpopo' },
      { lat:-24.279, lon:31.011, name:'Tzaneen', province:'Limpopo' },
      { lat:-24.279, lon:31.728, name:'Komatipoort', province:'Mpumalanga' },
      { lat:-23.649, lon:27.781, name:'Lephalale', province:'Limpopo' },
      { lat:-23.649, lon:28.499, name:'Thabazimbi', province:'Limpopo' },
      { lat:-23.649, lon:29.217, name:'Polokwane', province:'Limpopo' },
      { lat:-23.649, lon:29.934, name:'Tzaneen', province:'Limpopo' },
      { lat:-23.649, lon:30.652, name:'Tzaneen', province:'Limpopo' },
      { lat:-23.649, lon:31.369, name:'Tzaneen', province:'Limpopo' },
      { lat:-23.018, lon:28.14, name:'Thabazimbi', province:'Limpopo' },
      { lat:-23.018, lon:28.858, name:'Thabazimbi', province:'Limpopo' },
      { lat:-23.018, lon:29.575, name:'Musina', province:'Limpopo' },
      { lat:-23.018, lon:30.293, name:'Giyani', province:'Limpopo' },
      { lat:-23.018, lon:31.011, name:'Giyani', province:'Limpopo' },
      { lat:-22.387, lon:29.217, name:'Musina', province:'Limpopo' },
      { lat:-22.387, lon:29.934, name:'Musina', province:'Limpopo' },
      { lat:-22.387, lon:30.652, name:'Giyani', province:'Limpopo' },
      // --- Neighboring countries (Namibia, Botswana, Zimbabwe, Mozambique, Lesotho, Eswatini) ---
      // Same systematic grid methodology as South Africa above: 70km spacing (20km for Lesotho
      // and Eswatini, since they're small enough that 70km spacing would only drop 6 and 2 points
      // in them respectively -- out of proportion with how much real screen space they occupy on
      // this map). Generated 2026-10-22 from each country's real boundary polygon (see
      // NEIGHBOR_COUNTRIES_GEOJSON above) using the same ray-casting point-in-polygon test.
      // `name` is the nearest real town for the tooltip label only, same convention as above.
      // NOTE: this weather grid is the ONLY one extended to the neighbor countries -- the soil
      // grid below (buildNationalSoilGrid) deliberately stays South-Africa-only; see its own
      // function for why.
      { lat:-28.328, lon:16.496, name:"Lüderitz", province:'Namibia' },
      { lat:-28.328, lon:17.862, name:"Keetmanshoop", province:'Namibia' },
      { lat:-28.328, lon:18.545, name:"Keetmanshoop", province:'Namibia' },
      { lat:-28.328, lon:19.228, name:"Keetmanshoop", province:'Namibia' },
      { lat:-28.328, lon:19.911, name:"Keetmanshoop", province:'Namibia' },
      { lat:-27.697, lon:15.813, name:"Lüderitz", province:'Namibia' },
      { lat:-27.697, lon:16.496, name:"Lüderitz", province:'Namibia' },
      { lat:-27.697, lon:17.179, name:"Keetmanshoop", province:'Namibia' },
      { lat:-27.697, lon:17.862, name:"Keetmanshoop", province:'Namibia' },
      { lat:-27.697, lon:18.545, name:"Keetmanshoop", province:'Namibia' },
      { lat:-27.697, lon:19.228, name:"Keetmanshoop", province:'Namibia' },
      { lat:-27.697, lon:19.911, name:"Keetmanshoop", province:'Namibia' },
      { lat:-27.066, lon:15.813, name:"Lüderitz", province:'Namibia' },
      { lat:-27.066, lon:16.496, name:"Lüderitz", province:'Namibia' },
      { lat:-27.066, lon:17.179, name:"Keetmanshoop", province:'Namibia' },
      { lat:-27.066, lon:17.862, name:"Keetmanshoop", province:'Namibia' },
      { lat:-27.066, lon:18.545, name:"Keetmanshoop", province:'Namibia' },
      { lat:-27.066, lon:19.228, name:"Keetmanshoop", province:'Namibia' },
      { lat:-27.066, lon:19.911, name:"Keetmanshoop", province:'Namibia' },
      { lat:-26.435, lon:15.13, name:"Lüderitz", province:'Namibia' },
      { lat:-26.435, lon:15.813, name:"Lüderitz", province:'Namibia' },
      { lat:-26.435, lon:16.496, name:"Lüderitz", province:'Namibia' },
      { lat:-26.435, lon:17.179, name:"Keetmanshoop", province:'Namibia' },
      { lat:-26.435, lon:17.862, name:"Keetmanshoop", province:'Namibia' },
      { lat:-26.435, lon:18.545, name:"Keetmanshoop", province:'Namibia' },
      { lat:-26.435, lon:19.228, name:"Keetmanshoop", province:'Namibia' },
      { lat:-26.435, lon:19.911, name:"Keetmanshoop", province:'Namibia' },
      { lat:-25.804, lon:15.13, name:"Lüderitz", province:'Namibia' },
      { lat:-25.804, lon:15.813, name:"Lüderitz", province:'Namibia' },
      { lat:-25.804, lon:16.496, name:"Lüderitz", province:'Namibia' },
      { lat:-25.804, lon:17.179, name:"Keetmanshoop", province:'Namibia' },
      { lat:-25.804, lon:17.862, name:"Keetmanshoop", province:'Namibia' },
      { lat:-25.804, lon:18.545, name:"Keetmanshoop", province:'Namibia' },
      { lat:-25.804, lon:19.228, name:"Keetmanshoop", province:'Namibia' },
      { lat:-25.804, lon:19.911, name:"Keetmanshoop", province:'Namibia' },
      { lat:-25.174, lon:15.13, name:"Lüderitz", province:'Namibia' },
      { lat:-25.174, lon:15.813, name:"Lüderitz", province:'Namibia' },
      { lat:-25.174, lon:16.496, name:"Rehoboth", province:'Namibia' },
      { lat:-25.174, lon:17.179, name:"Keetmanshoop", province:'Namibia' },
      { lat:-25.174, lon:17.862, name:"Keetmanshoop", province:'Namibia' },
      { lat:-25.174, lon:18.545, name:"Keetmanshoop", province:'Namibia' },
      { lat:-25.174, lon:19.228, name:"Keetmanshoop", province:'Namibia' },
      { lat:-25.174, lon:19.911, name:"Keetmanshoop", province:'Namibia' },
      { lat:-24.543, lon:15.13, name:"Walvis Bay", province:'Namibia' },
      { lat:-24.543, lon:15.813, name:"Rehoboth", province:'Namibia' },
      { lat:-24.543, lon:16.496, name:"Rehoboth", province:'Namibia' },
      { lat:-24.543, lon:17.179, name:"Rehoboth", province:'Namibia' },
      { lat:-24.543, lon:17.862, name:"Rehoboth", province:'Namibia' },
      { lat:-24.543, lon:18.545, name:"Rehoboth", province:'Namibia' },
      { lat:-24.543, lon:19.228, name:"Gobabis", province:'Namibia' },
      { lat:-24.543, lon:19.911, name:"Gobabis", province:'Namibia' },
      { lat:-23.912, lon:15.13, name:"Walvis Bay", province:'Namibia' },
      { lat:-23.912, lon:15.813, name:"Rehoboth", province:'Namibia' },
      { lat:-23.912, lon:16.496, name:"Rehoboth", province:'Namibia' },
      { lat:-23.912, lon:17.179, name:"Rehoboth", province:'Namibia' },
      { lat:-23.912, lon:17.862, name:"Rehoboth", province:'Namibia' },
      { lat:-23.912, lon:18.545, name:"Gobabis", province:'Namibia' },
      { lat:-23.912, lon:19.228, name:"Gobabis", province:'Namibia' },
      { lat:-23.912, lon:19.911, name:"Gobabis", province:'Namibia' },
      { lat:-23.281, lon:15.13, name:"Walvis Bay", province:'Namibia' },
      { lat:-23.281, lon:15.813, name:"Rehoboth", province:'Namibia' },
      { lat:-23.281, lon:16.496, name:"Rehoboth", province:'Namibia' },
      { lat:-23.281, lon:17.179, name:"Rehoboth", province:'Namibia' },
      { lat:-23.281, lon:17.862, name:"Rehoboth", province:'Namibia' },
      { lat:-23.281, lon:18.545, name:"Gobabis", province:'Namibia' },
      { lat:-23.281, lon:19.228, name:"Gobabis", province:'Namibia' },
      { lat:-23.281, lon:19.911, name:"Gobabis", province:'Namibia' },
      { lat:-22.65, lon:15.13, name:"Swakopmund", province:'Namibia' },
      { lat:-22.65, lon:15.813, name:"Katutura", province:'Namibia' },
      { lat:-22.65, lon:16.496, name:"Katutura", province:'Namibia' },
      { lat:-22.65, lon:17.179, name:"Windhoek", province:'Namibia' },
      { lat:-22.65, lon:17.862, name:"Windhoek", province:'Namibia' },
      { lat:-22.65, lon:18.545, name:"Gobabis", province:'Namibia' },
      { lat:-22.65, lon:19.228, name:"Gobabis", province:'Namibia' },
      { lat:-22.65, lon:19.911, name:"Gobabis", province:'Namibia' },
      { lat:-22.019, lon:14.448, name:"Swakopmund", province:'Namibia' },
      { lat:-22.019, lon:15.13, name:"Swakopmund", province:'Namibia' },
      { lat:-22.019, lon:15.813, name:"Okahandja", province:'Namibia' },
      { lat:-22.019, lon:16.496, name:"Okahandja", province:'Namibia' },
      { lat:-22.019, lon:17.179, name:"Okahandja", province:'Namibia' },
      { lat:-22.019, lon:17.862, name:"Katutura", province:'Namibia' },
      { lat:-22.019, lon:18.545, name:"Gobabis", province:'Namibia' },
      { lat:-22.019, lon:19.228, name:"Gobabis", province:'Namibia' },
      { lat:-22.019, lon:19.911, name:"Gobabis", province:'Namibia' },
      { lat:-21.388, lon:14.448, name:"Swakopmund", province:'Namibia' },
      { lat:-21.388, lon:15.13, name:"Swakopmund", province:'Namibia' },
      { lat:-21.388, lon:15.813, name:"Okahandja", province:'Namibia' },
      { lat:-21.388, lon:16.496, name:"Okahandja", province:'Namibia' },
      { lat:-21.388, lon:17.179, name:"Okahandja", province:'Namibia' },
      { lat:-21.388, lon:17.862, name:"Okahandja", province:'Namibia' },
      { lat:-21.388, lon:18.545, name:"Gobabis", province:'Namibia' },
      { lat:-21.388, lon:19.228, name:"Gobabis", province:'Namibia' },
      { lat:-21.388, lon:19.911, name:"Gobabis", province:'Namibia' },
      { lat:-21.388, lon:20.594, name:"Gobabis", province:'Namibia' },
      { lat:-20.757, lon:13.765, name:"Swakopmund", province:'Namibia' },
      { lat:-20.757, lon:14.448, name:"Swakopmund", province:'Namibia' },
      { lat:-20.757, lon:15.13, name:"Otjiwarongo", province:'Namibia' },
      { lat:-20.757, lon:15.813, name:"Otjiwarongo", province:'Namibia' },
      { lat:-20.757, lon:16.496, name:"Otjiwarongo", province:'Namibia' },
      { lat:-20.757, lon:17.179, name:"Otjiwarongo", province:'Namibia' },
      { lat:-20.757, lon:17.862, name:"Grootfontein", province:'Namibia' },
      { lat:-20.757, lon:18.545, name:"Grootfontein", province:'Namibia' },
      { lat:-20.757, lon:19.228, name:"Grootfontein", province:'Namibia' },
      { lat:-20.757, lon:19.911, name:"Gobabis", province:'Namibia' },
      { lat:-20.757, lon:20.594, name:"Gobabis", province:'Namibia' },
      { lat:-20.126, lon:13.765, name:"Swakopmund", province:'Namibia' },
      { lat:-20.126, lon:14.448, name:"Otjiwarongo", province:'Namibia' },
      { lat:-20.126, lon:15.13, name:"Otjiwarongo", province:'Namibia' },
      { lat:-20.126, lon:15.813, name:"Otjiwarongo", province:'Namibia' },
      { lat:-20.126, lon:16.496, name:"Otjiwarongo", province:'Namibia' },
      { lat:-20.126, lon:17.179, name:"Otjiwarongo", province:'Namibia' },
      { lat:-20.126, lon:17.862, name:"Grootfontein", province:'Namibia' },
      { lat:-20.126, lon:18.545, name:"Grootfontein", province:'Namibia' },
      { lat:-20.126, lon:19.228, name:"Grootfontein", province:'Namibia' },
      { lat:-20.126, lon:19.911, name:"Grootfontein", province:'Namibia' },
      { lat:-20.126, lon:20.594, name:"Ndiyona", province:'Namibia' },
      { lat:-19.495, lon:13.082, name:"Oshakati", province:'Namibia' },
      { lat:-19.495, lon:13.765, name:"Oshakati", province:'Namibia' },
      { lat:-19.495, lon:14.448, name:"Oshakati", province:'Namibia' },
      { lat:-19.495, lon:15.13, name:"Otjiwarongo", province:'Namibia' },
      { lat:-19.495, lon:15.813, name:"Otjiwarongo", province:'Namibia' },
      { lat:-19.495, lon:16.496, name:"Otjiwarongo", province:'Namibia' },
      { lat:-19.495, lon:17.179, name:"Tsumeb", province:'Namibia' },
      { lat:-19.495, lon:17.862, name:"Grootfontein", province:'Namibia' },
      { lat:-19.495, lon:18.545, name:"Grootfontein", province:'Namibia' },
      { lat:-19.495, lon:19.228, name:"Grootfontein", province:'Namibia' },
      { lat:-19.495, lon:19.911, name:"Rundu", province:'Namibia' },
      { lat:-19.495, lon:20.594, name:"Ndiyona", province:'Namibia' },
      { lat:-18.864, lon:13.082, name:"Oshakati", province:'Namibia' },
      { lat:-18.864, lon:13.765, name:"Oshakati", province:'Namibia' },
      { lat:-18.864, lon:14.448, name:"Oshakati", province:'Namibia' },
      { lat:-18.864, lon:15.13, name:"Oshakati", province:'Namibia' },
      { lat:-18.864, lon:15.813, name:"Ondangwa", province:'Namibia' },
      { lat:-18.864, lon:16.496, name:"Ondangwa", province:'Namibia' },
      { lat:-18.864, lon:17.179, name:"Tsumeb", province:'Namibia' },
      { lat:-18.864, lon:17.862, name:"Tsumeb", province:'Namibia' },
      { lat:-18.864, lon:18.545, name:"Grootfontein", province:'Namibia' },
      { lat:-18.864, lon:19.228, name:"Rundu", province:'Namibia' },
      { lat:-18.864, lon:19.911, name:"Rundu", province:'Namibia' },
      { lat:-18.864, lon:20.594, name:"Ndiyona", province:'Namibia' },
      { lat:-18.233, lon:12.399, name:"Oshakati", province:'Namibia' },
      { lat:-18.233, lon:13.082, name:"Oshakati", province:'Namibia' },
      { lat:-18.233, lon:13.765, name:"Oshakati", province:'Namibia' },
      { lat:-18.233, lon:14.448, name:"Oshakati", province:'Namibia' },
      { lat:-18.233, lon:15.13, name:"Oshakati", province:'Namibia' },
      { lat:-18.233, lon:15.813, name:"Ondangwa", province:'Namibia' },
      { lat:-18.233, lon:16.496, name:"Ondangwa", province:'Namibia' },
      { lat:-18.233, lon:17.179, name:"Tsumeb", province:'Namibia' },
      { lat:-18.233, lon:17.862, name:"Tsumeb", province:'Namibia' },
      { lat:-18.233, lon:18.545, name:"Rundu", province:'Namibia' },
      { lat:-18.233, lon:19.228, name:"Rundu", province:'Namibia' },
      { lat:-18.233, lon:19.911, name:"Rundu", province:'Namibia' },
      { lat:-18.233, lon:20.594, name:"Ndiyona", province:'Namibia' },
      { lat:-18.233, lon:21.277, name:"Ndiyona", province:'Namibia' },
      { lat:-17.603, lon:12.399, name:"Oshakati", province:'Namibia' },
      { lat:-17.603, lon:13.082, name:"Oshakati", province:'Namibia' },
      { lat:-17.603, lon:13.765, name:"Oshakati", province:'Namibia' },
      { lat:-17.603, lon:14.448, name:"Oshakati", province:'Namibia' },
      { lat:-17.603, lon:15.13, name:"Oshakati", province:'Namibia' },
      { lat:-17.603, lon:15.813, name:"Ongwediva", province:'Namibia' },
      { lat:-17.603, lon:16.496, name:"Ondangwa", province:'Namibia' },
      { lat:-17.603, lon:17.179, name:"Ondangwa", province:'Namibia' },
      { lat:-17.603, lon:17.862, name:"Tsumeb", province:'Namibia' },
      { lat:-17.603, lon:18.545, name:"Rundu", province:'Namibia' },
      { lat:-17.603, lon:24.008, name:"Katima Mulilo", province:'Namibia' },
      { lat:-17.603, lon:24.691, name:"Katima Mulilo", province:'Namibia' },
      { lat:-16.972, lon:13.082, name:"Oshakati", province:'Namibia' },
      { lat:-26.261, lon:21.338, name:"Jwaneng", province:'Botswana' },
      { lat:-26.261, lon:22.017, name:"Jwaneng", province:'Botswana' },
      { lat:-25.63, lon:20.658, name:"Ghanzi", province:'Botswana' },
      { lat:-25.63, lon:21.338, name:"Jwaneng", province:'Botswana' },
      { lat:-25.63, lon:22.017, name:"Jwaneng", province:'Botswana' },
      { lat:-25.63, lon:22.697, name:"Jwaneng", province:'Botswana' },
      { lat:-25.63, lon:24.057, name:"Jwaneng", province:'Botswana' },
      { lat:-25.63, lon:24.737, name:"Janeng", province:'Botswana' },
      { lat:-25.63, lon:25.417, name:"Janeng", province:'Botswana' },
      { lat:-24.999, lon:20.658, name:"Ghanzi", province:'Botswana' },
      { lat:-24.999, lon:21.338, name:"Ghanzi", province:'Botswana' },
      { lat:-24.999, lon:22.017, name:"Jwaneng", province:'Botswana' },
      { lat:-24.999, lon:22.697, name:"Jwaneng", province:'Botswana' },
      { lat:-24.999, lon:23.377, name:"Jwaneng", province:'Botswana' },
      { lat:-24.999, lon:24.057, name:"Jwaneng", province:'Botswana' },
      { lat:-24.999, lon:24.737, name:"Jwaneng", province:'Botswana' },
      { lat:-24.999, lon:25.417, name:"Kanye", province:'Botswana' },
      { lat:-24.368, lon:20.658, name:"Ghanzi", province:'Botswana' },
      { lat:-24.368, lon:21.338, name:"Ghanzi", province:'Botswana' },
      { lat:-24.368, lon:22.017, name:"Ghanzi", province:'Botswana' },
      { lat:-24.368, lon:22.697, name:"Jwaneng", province:'Botswana' },
      { lat:-24.368, lon:23.377, name:"Jwaneng", province:'Botswana' },
      { lat:-24.368, lon:24.057, name:"Jwaneng", province:'Botswana' },
      { lat:-24.368, lon:24.737, name:"Jwaneng", province:'Botswana' },
      { lat:-24.368, lon:25.417, name:"Molepolole", province:'Botswana' },
      { lat:-24.368, lon:26.096, name:"Mochudi", province:'Botswana' },
      { lat:-23.737, lon:20.658, name:"Ghanzi", province:'Botswana' },
      { lat:-23.737, lon:21.338, name:"Ghanzi", province:'Botswana' },
      { lat:-23.737, lon:22.017, name:"Ghanzi", province:'Botswana' },
      { lat:-23.737, lon:22.697, name:"Jwaneng", province:'Botswana' },
      { lat:-23.737, lon:23.377, name:"Jwaneng", province:'Botswana' },
      { lat:-23.737, lon:24.057, name:"Jwaneng", province:'Botswana' },
      { lat:-23.737, lon:24.737, name:"Jwaneng", province:'Botswana' },
      { lat:-23.737, lon:25.417, name:"Molepolole", province:'Botswana' },
      { lat:-23.737, lon:26.096, name:"Mochudi", province:'Botswana' },
      { lat:-23.737, lon:26.776, name:"Mahalapye", province:'Botswana' },
      { lat:-23.107, lon:19.978, name:"Ghanzi", province:'Botswana' },
      { lat:-23.107, lon:20.658, name:"Ghanzi", province:'Botswana' },
      { lat:-23.107, lon:21.338, name:"Ghanzi", province:'Botswana' },
      { lat:-23.107, lon:22.017, name:"Ghanzi", province:'Botswana' },
      { lat:-23.107, lon:22.697, name:"Ghanzi", province:'Botswana' },
      { lat:-23.107, lon:23.377, name:"Jwaneng", province:'Botswana' },
      { lat:-23.107, lon:24.057, name:"Jwaneng", province:'Botswana' },
      { lat:-23.107, lon:24.737, name:"Jwaneng", province:'Botswana' },
      { lat:-23.107, lon:25.417, name:"Molepolole", province:'Botswana' },
      { lat:-23.107, lon:26.096, name:"Mahalapye", province:'Botswana' },
      { lat:-23.107, lon:26.776, name:"Mahalapye", province:'Botswana' },
      { lat:-23.107, lon:27.456, name:"Mahalapye", province:'Botswana' },
      { lat:-22.476, lon:19.978, name:"Ghanzi", province:'Botswana' },
      { lat:-22.476, lon:20.658, name:"Ghanzi", province:'Botswana' },
      { lat:-22.476, lon:21.338, name:"Ghanzi", province:'Botswana' },
      { lat:-22.476, lon:22.017, name:"Ghanzi", province:'Botswana' },
      { lat:-22.476, lon:22.697, name:"Ghanzi", province:'Botswana' },
      { lat:-22.476, lon:23.377, name:"Ghanzi", province:'Botswana' },
      { lat:-22.476, lon:24.057, name:"Letlhakane", province:'Botswana' },
      { lat:-22.476, lon:24.737, name:"Letlhakane", province:'Botswana' },
      { lat:-22.476, lon:25.417, name:"Letlhakane", province:'Botswana' },
      { lat:-22.476, lon:26.096, name:"Serowe", province:'Botswana' },
      { lat:-22.476, lon:26.776, name:"Serowe", province:'Botswana' },
      { lat:-22.476, lon:27.456, name:"Palapye", province:'Botswana' },
      { lat:-22.476, lon:28.136, name:"Selebi-Phikwe", province:'Botswana' },
      { lat:-22.476, lon:28.816, name:"Bobonong", province:'Botswana' },
      { lat:-21.845, lon:21.338, name:"Ghanzi", province:'Botswana' },
      { lat:-21.845, lon:22.017, name:"Ghanzi", province:'Botswana' },
      { lat:-21.845, lon:22.697, name:"Ghanzi", province:'Botswana' },
      { lat:-21.845, lon:23.377, name:"Ghanzi", province:'Botswana' },
      { lat:-21.845, lon:24.057, name:"Letlhakane", province:'Botswana' },
      { lat:-21.845, lon:24.737, name:"Letlhakane", province:'Botswana' },
      { lat:-21.845, lon:25.417, name:"Letlhakane", province:'Botswana' },
      { lat:-21.845, lon:26.096, name:"Letlhakane", province:'Botswana' },
      { lat:-21.845, lon:26.776, name:"Serowe", province:'Botswana' },
      { lat:-21.845, lon:27.456, name:"Tonota", province:'Botswana' },
      { lat:-21.845, lon:28.136, name:"Selebi-Phikwe", province:'Botswana' },
      { lat:-21.845, lon:28.816, name:"Bobonong", province:'Botswana' },
      { lat:-21.214, lon:21.338, name:"Ghanzi", province:'Botswana' },
      { lat:-21.214, lon:22.017, name:"Ghanzi", province:'Botswana' },
      { lat:-21.214, lon:22.697, name:"Ghanzi", province:'Botswana' },
      { lat:-21.214, lon:23.377, name:"Maun", province:'Botswana' },
      { lat:-21.214, lon:24.057, name:"Maun", province:'Botswana' },
      { lat:-21.214, lon:24.737, name:"Letlhakane", province:'Botswana' },
      { lat:-21.214, lon:25.417, name:"Letlhakane", province:'Botswana' },
      { lat:-21.214, lon:26.096, name:"Letlhakane", province:'Botswana' },
      { lat:-21.214, lon:26.776, name:"Tonota", province:'Botswana' },
      { lat:-21.214, lon:27.456, name:"Francistown", province:'Botswana' },
      { lat:-20.583, lon:21.338, name:"Ghanzi", province:'Botswana' },
      { lat:-20.583, lon:22.017, name:"Ghanzi", province:'Botswana' },
      { lat:-20.583, lon:22.697, name:"Maun", province:'Botswana' },
      { lat:-20.583, lon:23.377, name:"Maun", province:'Botswana' },
      { lat:-20.583, lon:24.057, name:"Maun", province:'Botswana' },
      { lat:-20.583, lon:24.737, name:"Letlhakane", province:'Botswana' },
      { lat:-20.583, lon:25.417, name:"Letlhakane", province:'Botswana' },
      { lat:-20.583, lon:26.096, name:"Tutume", province:'Botswana' },
      { lat:-20.583, lon:26.776, name:"Tutume", province:'Botswana' },
      { lat:-20.583, lon:27.456, name:"Tutume", province:'Botswana' },
      { lat:-19.952, lon:21.338, name:"Ghanzi", province:'Botswana' },
      { lat:-19.952, lon:22.017, name:"Maun", province:'Botswana' },
      { lat:-19.952, lon:22.697, name:"Maun", province:'Botswana' },
      { lat:-19.952, lon:23.377, name:"Maun", province:'Botswana' },
      { lat:-19.952, lon:24.057, name:"Maun", province:'Botswana' },
      { lat:-19.952, lon:24.737, name:"Maun", province:'Botswana' },
      { lat:-19.952, lon:25.417, name:"Letlhakane", province:'Botswana' },
      { lat:-19.952, lon:26.096, name:"Tutume", province:'Botswana' },
      { lat:-19.952, lon:26.776, name:"Tutume", province:'Botswana' },
      { lat:-19.321, lon:21.338, name:"Maun", province:'Botswana' },
      { lat:-19.321, lon:22.017, name:"Maun", province:'Botswana' },
      { lat:-19.321, lon:22.697, name:"Maun", province:'Botswana' },
      { lat:-19.321, lon:23.377, name:"Maun", province:'Botswana' },
      { lat:-19.321, lon:24.057, name:"Maun", province:'Botswana' },
      { lat:-19.321, lon:24.737, name:"Maun", province:'Botswana' },
      { lat:-19.321, lon:25.417, name:"Tutume", province:'Botswana' },
      { lat:-18.69, lon:21.338, name:"Maun", province:'Botswana' },
      { lat:-18.69, lon:22.017, name:"Maun", province:'Botswana' },
      { lat:-18.69, lon:22.697, name:"Maun", province:'Botswana' },
      { lat:-18.69, lon:23.377, name:"Maun", province:'Botswana' },
      { lat:-18.69, lon:24.057, name:"Maun", province:'Botswana' },
      { lat:-18.69, lon:24.737, name:"Maun", province:'Botswana' },
      { lat:-18.69, lon:25.417, name:"Maun", province:'Botswana' },
      { lat:-18.059, lon:24.737, name:"Maun", province:'Botswana' },
      { lat:-21.766, lon:29.21, name:"Gwanda", province:'Zimbabwe' },
      { lat:-21.766, lon:29.876, name:"Beitbridge", province:'Zimbabwe' },
      { lat:-21.766, lon:30.541, name:"Beitbridge", province:'Zimbabwe' },
      { lat:-21.766, lon:31.206, name:"Chiredzi", province:'Zimbabwe' },
      { lat:-21.766, lon:31.871, name:"Chiredzi", province:'Zimbabwe' },
      { lat:-21.135, lon:27.88, name:"Gwanda", province:'Zimbabwe' },
      { lat:-21.135, lon:28.545, name:"Gwanda", province:'Zimbabwe' },
      { lat:-21.135, lon:29.21, name:"Gwanda", province:'Zimbabwe' },
      { lat:-21.135, lon:29.876, name:"Zvishavane", province:'Zimbabwe' },
      { lat:-21.135, lon:30.541, name:"Zvishavane", province:'Zimbabwe' },
      { lat:-21.135, lon:31.206, name:"Chiredzi", province:'Zimbabwe' },
      { lat:-21.135, lon:31.871, name:"Chiredzi", province:'Zimbabwe' },
      { lat:-20.504, lon:27.88, name:"Bulawayo", province:'Zimbabwe' },
      { lat:-20.504, lon:28.545, name:"Bulawayo", province:'Zimbabwe' },
      { lat:-20.504, lon:29.21, name:"Gwanda", province:'Zimbabwe' },
      { lat:-20.504, lon:29.876, name:"Zvishavane", province:'Zimbabwe' },
      { lat:-20.504, lon:30.541, name:"Zvishavane", province:'Zimbabwe' },
      { lat:-20.504, lon:31.206, name:"Masvingo", province:'Zimbabwe' },
      { lat:-20.504, lon:31.871, name:"Chiredzi", province:'Zimbabwe' },
      { lat:-20.504, lon:32.536, name:"Chipinge", province:'Zimbabwe' },
      { lat:-19.873, lon:27.215, name:"Bulawayo", province:'Zimbabwe' },
      { lat:-19.873, lon:27.88, name:"Bulawayo", province:'Zimbabwe' },
      { lat:-19.873, lon:28.545, name:"Bulawayo", province:'Zimbabwe' },
      { lat:-19.873, lon:29.21, name:"Bulawayo", province:'Zimbabwe' },
      { lat:-19.873, lon:29.876, name:"Shurugwi", province:'Zimbabwe' },
      { lat:-19.873, lon:30.541, name:"Masvingo", province:'Zimbabwe' },
      { lat:-19.873, lon:31.206, name:"Masvingo", province:'Zimbabwe' },
      { lat:-19.873, lon:31.871, name:"Chipinge", province:'Zimbabwe' },
      { lat:-19.873, lon:32.536, name:"Chipinge", province:'Zimbabwe' },
      { lat:-19.242, lon:26.55, name:"Hwange", province:'Zimbabwe' },
      { lat:-19.242, lon:27.215, name:"Hwange", province:'Zimbabwe' },
      { lat:-19.242, lon:27.88, name:"Bulawayo", province:'Zimbabwe' },
      { lat:-19.242, lon:28.545, name:"Bulawayo", province:'Zimbabwe' },
      { lat:-19.242, lon:29.21, name:"Redcliff", province:'Zimbabwe' },
      { lat:-19.242, lon:29.876, name:"Gweru", province:'Zimbabwe' },
      { lat:-19.242, lon:30.541, name:"Shurugwi", province:'Zimbabwe' },
      { lat:-19.242, lon:31.206, name:"Masvingo", province:'Zimbabwe' },
      { lat:-19.242, lon:31.871, name:"Rusape", province:'Zimbabwe' },
      { lat:-19.242, lon:32.536, name:"Mutare", province:'Zimbabwe' },
      { lat:-18.612, lon:25.885, name:"Hwange", province:'Zimbabwe' },
      { lat:-18.612, lon:26.55, name:"Hwange", province:'Zimbabwe' },
      { lat:-18.612, lon:27.215, name:"Hwange", province:'Zimbabwe' },
      { lat:-18.612, lon:27.88, name:"Gokwe", province:'Zimbabwe' },
      { lat:-18.612, lon:28.545, name:"Gokwe", province:'Zimbabwe' },
      { lat:-18.612, lon:29.21, name:"Gokwe", province:'Zimbabwe' },
      { lat:-18.612, lon:29.876, name:"Kadoma", province:'Zimbabwe' },
      { lat:-18.612, lon:30.541, name:"Chegutu", province:'Zimbabwe' },
      { lat:-18.612, lon:31.206, name:"Marondera", province:'Zimbabwe' },
      { lat:-18.612, lon:31.871, name:"Rusape", province:'Zimbabwe' },
      { lat:-18.612, lon:32.536, name:"Mutare", province:'Zimbabwe' },
      { lat:-17.981, lon:27.215, name:"Hwange", province:'Zimbabwe' },
      { lat:-17.981, lon:27.88, name:"Gokwe", province:'Zimbabwe' },
      { lat:-17.981, lon:28.545, name:"Gokwe", province:'Zimbabwe' },
      { lat:-17.981, lon:29.21, name:"Gokwe", province:'Zimbabwe' },
      { lat:-17.981, lon:29.876, name:"Chegutu", province:'Zimbabwe' },
      { lat:-17.981, lon:30.541, name:"Norton", province:'Zimbabwe' },
      { lat:-17.981, lon:31.206, name:"Ruwa", province:'Zimbabwe' },
      { lat:-17.981, lon:31.871, name:"Marondera", province:'Zimbabwe' },
      { lat:-17.981, lon:32.536, name:"Rusape", province:'Zimbabwe' },
      { lat:-17.35, lon:27.88, name:"Kariba", province:'Zimbabwe' },
      { lat:-17.35, lon:28.545, name:"Kariba", province:'Zimbabwe' },
      { lat:-17.35, lon:29.21, name:"Karoi", province:'Zimbabwe' },
      { lat:-17.35, lon:29.876, name:"Chinhoyi", province:'Zimbabwe' },
      { lat:-17.35, lon:30.541, name:"Chinhoyi", province:'Zimbabwe' },
      { lat:-17.35, lon:31.206, name:"Bindura", province:'Zimbabwe' },
      { lat:-17.35, lon:31.871, name:"Bindura", province:'Zimbabwe' },
      { lat:-17.35, lon:32.536, name:"Bindura", province:'Zimbabwe' },
      { lat:-16.719, lon:28.545, name:"Kariba", province:'Zimbabwe' },
      { lat:-16.719, lon:29.21, name:"Kariba", province:'Zimbabwe' },
      { lat:-16.719, lon:29.876, name:"Karoi", province:'Zimbabwe' },
      { lat:-16.719, lon:30.541, name:"Mvurwi", province:'Zimbabwe' },
      { lat:-16.719, lon:31.206, name:"Mvurwi", province:'Zimbabwe' },
      { lat:-16.719, lon:31.871, name:"Bindura", province:'Zimbabwe' },
      { lat:-16.719, lon:32.536, name:"Bindura", province:'Zimbabwe' },
      { lat:-16.088, lon:29.21, name:"Kariba", province:'Zimbabwe' },
      { lat:-16.088, lon:29.876, name:"Karoi", province:'Zimbabwe' },
      { lat:-16.088, lon:30.541, name:"Mvurwi", province:'Zimbabwe' },
      { lat:-16.088, lon:31.206, name:"Mvurwi", province:'Zimbabwe' },
      { lat:-26.229, lon:32.204, name:"Boane", province:'Mozambique' },
      { lat:-25.598, lon:32.204, name:"Ressano Garcia", province:'Mozambique' },
      { lat:-24.967, lon:32.204, name:"Ressano Garcia", province:'Mozambique' },
      { lat:-24.967, lon:32.868, name:"Macia", province:'Mozambique' },
      { lat:-24.967, lon:33.532, name:"Xai-Xai", province:'Mozambique' },
      { lat:-24.336, lon:32.204, name:"Chokwé", province:'Mozambique' },
      { lat:-24.336, lon:32.868, name:"Chokwé", province:'Mozambique' },
      { lat:-24.336, lon:33.532, name:"Chibuto", province:'Mozambique' },
      { lat:-24.336, lon:34.195, name:"Chibuto", province:'Mozambique' },
      { lat:-24.336, lon:34.859, name:"Maxixe", province:'Mozambique' },
      { lat:-23.705, lon:32.204, name:"Chokwé", province:'Mozambique' },
      { lat:-23.705, lon:32.868, name:"Chokwé", province:'Mozambique' },
      { lat:-23.705, lon:33.532, name:"Chibuto", province:'Mozambique' },
      { lat:-23.705, lon:34.195, name:"Maxixe", province:'Mozambique' },
      { lat:-23.705, lon:34.859, name:"Maxixe", province:'Mozambique' },
      { lat:-23.075, lon:31.54, name:"Chokwé", province:'Mozambique' },
      { lat:-23.075, lon:32.204, name:"Chokwé", province:'Mozambique' },
      { lat:-23.075, lon:32.868, name:"Chokwé", province:'Mozambique' },
      { lat:-23.075, lon:33.532, name:"Chokwé", province:'Mozambique' },
      { lat:-23.075, lon:34.195, name:"Massinga", province:'Mozambique' },
      { lat:-23.075, lon:34.859, name:"Massinga", province:'Mozambique' },
      { lat:-23.075, lon:35.523, name:"Massinga", province:'Mozambique' },
      { lat:-22.444, lon:31.54, name:"Chokwé", province:'Mozambique' },
      { lat:-22.444, lon:32.204, name:"Chokwé", province:'Mozambique' },
      { lat:-22.444, lon:32.868, name:"Chokwé", province:'Mozambique' },
      { lat:-22.444, lon:33.532, name:"Vilankulo", province:'Mozambique' },
      { lat:-22.444, lon:34.195, name:"Vilankulo", province:'Mozambique' },
      { lat:-22.444, lon:34.859, name:"Vilankulo", province:'Mozambique' },
      { lat:-22.444, lon:35.523, name:"Vilankulo", province:'Mozambique' },
      { lat:-21.813, lon:32.204, name:"Chokwé", province:'Mozambique' },
      { lat:-21.813, lon:32.868, name:"Vilankulo", province:'Mozambique' },
      { lat:-21.813, lon:33.532, name:"Vilankulo", province:'Mozambique' },
      { lat:-21.813, lon:34.195, name:"Vilankulo", province:'Mozambique' },
      { lat:-21.813, lon:34.859, name:"Vilankulo", province:'Mozambique' },
      { lat:-21.182, lon:32.868, name:"Búzi", province:'Mozambique' },
      { lat:-21.182, lon:33.532, name:"Búzi", province:'Mozambique' },
      { lat:-21.182, lon:34.195, name:"Búzi", province:'Mozambique' },
      { lat:-21.182, lon:34.859, name:"Vilankulo", province:'Mozambique' },
      { lat:-20.551, lon:32.868, name:"Chimoio", province:'Mozambique' },
      { lat:-20.551, lon:33.532, name:"Búzi", province:'Mozambique' },
      { lat:-20.551, lon:34.195, name:"Búzi", province:'Mozambique' },
      { lat:-19.92, lon:33.532, name:"Chimoio", province:'Mozambique' },
      { lat:-19.92, lon:34.195, name:"Búzi", province:'Mozambique' },
      { lat:-19.289, lon:32.868, name:"Machipanda", province:'Mozambique' },
      { lat:-19.289, lon:33.532, name:"Chimoio", province:'Mozambique' },
      { lat:-19.289, lon:34.195, name:"Nhamatanda", province:'Mozambique' },
      { lat:-19.289, lon:34.859, name:"Dondo", province:'Mozambique' },
      { lat:-19.289, lon:35.523, name:"Dondo", province:'Mozambique' },
      { lat:-18.658, lon:33.532, name:"Gondola", province:'Mozambique' },
      { lat:-18.658, lon:34.195, name:"Gorongosa", province:'Mozambique' },
      { lat:-18.658, lon:34.859, name:"Gorongosa", province:'Mozambique' },
      { lat:-18.658, lon:35.523, name:"Marromeu", province:'Mozambique' },
      { lat:-18.658, lon:36.187, name:"Chinde", province:'Mozambique' },
      { lat:-18.027, lon:33.532, name:"Catandica", province:'Mozambique' },
      { lat:-18.027, lon:34.195, name:"Gorongosa", province:'Mozambique' },
      { lat:-18.027, lon:34.859, name:"Caia", province:'Mozambique' },
      { lat:-18.027, lon:35.523, name:"Caia", province:'Mozambique' },
      { lat:-18.027, lon:36.187, name:"Marromeu", province:'Mozambique' },
      { lat:-18.027, lon:36.85, name:"Quelimane", province:'Mozambique' },
      { lat:-17.396, lon:33.532, name:"Catandica", province:'Mozambique' },
      { lat:-17.396, lon:34.195, name:"Catandica", province:'Mozambique' },
      { lat:-17.396, lon:34.859, name:"Caia", province:'Mozambique' },
      { lat:-17.396, lon:35.523, name:"Morrumbala", province:'Mozambique' },
      { lat:-17.396, lon:36.187, name:"Morrumbala", province:'Mozambique' },
      { lat:-17.396, lon:36.85, name:"Namacurra", province:'Mozambique' },
      { lat:-17.396, lon:37.514, name:"Maganja", province:'Mozambique' },
      { lat:-16.765, lon:33.532, name:"Tete", province:'Mozambique' },
      { lat:-16.765, lon:34.195, name:"Moatize", province:'Mozambique' },
      { lat:-16.765, lon:34.859, name:"Morrumbala", province:'Mozambique' },
      { lat:-16.765, lon:35.523, name:"Morrumbala", province:'Mozambique' },
      { lat:-16.765, lon:36.187, name:"Milange", province:'Mozambique' },
      { lat:-16.765, lon:36.85, name:"Mocuba", province:'Mozambique' },
      { lat:-16.765, lon:37.514, name:"Mocuba", province:'Mozambique' },
      { lat:-16.765, lon:38.178, name:"Pebane", province:'Mozambique' },
      { lat:-16.765, lon:38.841, name:"Micolene", province:'Mozambique' },
      { lat:-16.134, lon:31.54, name:"Songo", province:'Mozambique' },
      { lat:-16.134, lon:32.204, name:"Songo", province:'Mozambique' },
      { lat:-16.134, lon:32.868, name:"Songo", province:'Mozambique' },
      { lat:-16.134, lon:33.532, name:"Tete", province:'Mozambique' },
      { lat:-16.134, lon:34.195, name:"Moatize", province:'Mozambique' },
      { lat:-16.134, lon:36.187, name:"Milange", province:'Mozambique' },
      { lat:-16.134, lon:36.85, name:"Gurúè", province:'Mozambique' },
      { lat:-16.134, lon:37.514, name:"Alto Molocue", province:'Mozambique' },
      { lat:-16.134, lon:38.178, name:"Alto Molocue", province:'Mozambique' },
      { lat:-16.134, lon:38.841, name:"Nametil", province:'Mozambique' },
      { lat:-16.134, lon:39.505, name:"Angoche", province:'Mozambique' },
      { lat:-15.504, lon:30.877, name:"Songo", province:'Mozambique' },
      { lat:-15.504, lon:31.54, name:"Songo", province:'Mozambique' },
      { lat:-15.504, lon:32.204, name:"Songo", province:'Mozambique' },
      { lat:-15.504, lon:32.868, name:"Songo", province:'Mozambique' },
      { lat:-15.504, lon:33.532, name:"Moatize", province:'Mozambique' },
      { lat:-15.504, lon:34.195, name:"Moatize", province:'Mozambique' },
      { lat:-15.504, lon:36.187, name:"Milange", province:'Mozambique' },
      { lat:-15.504, lon:36.85, name:"Gurúè", province:'Mozambique' },
      { lat:-15.504, lon:37.514, name:"Alto Molocue", province:'Mozambique' },
      { lat:-15.504, lon:38.178, name:"Iapala", province:'Mozambique' },
      { lat:-15.504, lon:38.841, name:"Murrupula", province:'Mozambique' },
      { lat:-15.504, lon:39.505, name:"Nametil", province:'Mozambique' },
      { lat:-15.504, lon:40.169, name:"Monapo", province:'Mozambique' },
      { lat:-14.873, lon:30.877, name:"Songo", province:'Mozambique' },
      { lat:-14.873, lon:31.54, name:"Songo", province:'Mozambique' },
      { lat:-14.873, lon:32.204, name:"Songo", province:'Mozambique' },
      { lat:-14.873, lon:32.868, name:"Songo", province:'Mozambique' },
      { lat:-14.873, lon:33.532, name:"Ulongué", province:'Mozambique' },
      { lat:-14.873, lon:34.195, name:"Ulongué", province:'Mozambique' },
      { lat:-14.873, lon:36.187, name:"Cuamba", province:'Mozambique' },
      { lat:-14.873, lon:36.85, name:"Mutuáli", province:'Mozambique' },
      { lat:-14.873, lon:37.514, name:"Malema", province:'Mozambique' },
      { lat:-14.873, lon:38.178, name:"Ribáuè", province:'Mozambique' },
      { lat:-14.873, lon:38.841, name:"Nampula", province:'Mozambique' },
      { lat:-14.873, lon:39.505, name:"Nampula", province:'Mozambique' },
      { lat:-14.873, lon:40.169, name:"Monapo", province:'Mozambique' },
      { lat:-14.242, lon:32.868, name:"Songo", province:'Mozambique' },
      { lat:-14.242, lon:35.523, name:"Mandimba", province:'Mozambique' },
      { lat:-14.242, lon:36.187, name:"Mandimba", province:'Mozambique' },
      { lat:-14.242, lon:36.85, name:"Cuamba", province:'Mozambique' },
      { lat:-14.242, lon:37.514, name:"Malema", province:'Mozambique' },
      { lat:-14.242, lon:38.178, name:"Ribáuè", province:'Mozambique' },
      { lat:-14.242, lon:38.841, name:"Ribáuè", province:'Mozambique' },
      { lat:-14.242, lon:39.505, name:"Namapa-erati", province:'Mozambique' },
      { lat:-14.242, lon:40.169, name:"Nacala", province:'Mozambique' },
      { lat:-13.611, lon:35.523, name:"Lichinga", province:'Mozambique' },
      { lat:-13.611, lon:36.187, name:"Mandimba", province:'Mozambique' },
      { lat:-13.611, lon:36.85, name:"Cuamba", province:'Mozambique' },
      { lat:-13.611, lon:37.514, name:"Malema", province:'Mozambique' },
      { lat:-13.611, lon:38.178, name:"Montepuez", province:'Mozambique' },
      { lat:-13.611, lon:38.841, name:"Montepuez", province:'Mozambique' },
      { lat:-13.611, lon:39.505, name:"Namapa-erati", province:'Mozambique' },
      { lat:-13.611, lon:40.169, name:"Namapa-erati", province:'Mozambique' },
      { lat:-12.98, lon:34.859, name:"Lichinga", province:'Mozambique' },
      { lat:-12.98, lon:35.523, name:"Lichinga", province:'Mozambique' },
      { lat:-12.98, lon:36.187, name:"Lichinga", province:'Mozambique' },
      { lat:-12.98, lon:36.85, name:"Lichinga", province:'Mozambique' },
      { lat:-12.98, lon:37.514, name:"Montepuez", province:'Mozambique' },
      { lat:-12.98, lon:38.178, name:"Montepuez", province:'Mozambique' },
      { lat:-12.98, lon:38.841, name:"Montepuez", province:'Mozambique' },
      { lat:-12.98, lon:39.505, name:"Chiúre", province:'Mozambique' },
      { lat:-12.98, lon:40.169, name:"Pemba", province:'Mozambique' },
      { lat:-12.349, lon:34.859, name:"Lichinga", province:'Mozambique' },
      { lat:-12.349, lon:35.523, name:"Lichinga", province:'Mozambique' },
      { lat:-12.349, lon:36.187, name:"Lichinga", province:'Mozambique' },
      { lat:-12.349, lon:36.85, name:"Lichinga", province:'Mozambique' },
      { lat:-12.349, lon:37.514, name:"Montepuez", province:'Mozambique' },
      { lat:-12.349, lon:38.178, name:"Montepuez", province:'Mozambique' },
      { lat:-12.349, lon:38.841, name:"Montepuez", province:'Mozambique' },
      { lat:-12.349, lon:39.505, name:"Macomia", province:'Mozambique' },
      { lat:-12.349, lon:40.169, name:"Macomia", province:'Mozambique' },
      { lat:-11.718, lon:34.859, name:"Lichinga", province:'Mozambique' },
      { lat:-11.718, lon:35.523, name:"Lichinga", province:'Mozambique' },
      { lat:-11.718, lon:36.187, name:"Lichinga", province:'Mozambique' },
      { lat:-11.718, lon:36.85, name:"Lichinga", province:'Mozambique' },
      { lat:-11.718, lon:37.514, name:"Mueda", province:'Mozambique' },
      { lat:-11.718, lon:38.178, name:"Mueda", province:'Mozambique' },
      { lat:-11.718, lon:38.841, name:"Mueda", province:'Mozambique' },
      { lat:-11.718, lon:39.505, name:"Mueda", province:'Mozambique' },
      { lat:-11.718, lon:40.169, name:"Mocímboa da Praia", province:'Mozambique' },
      { lat:-11.087, lon:39.505, name:"Mueda", province:'Mozambique' },
      { lat:-11.087, lon:40.169, name:"Mocímboa", province:'Mozambique' },
      { lat:-27.136, lon:31.184, name:"Manzini", province:'Eswatini' },
      { lat:-27.136, lon:31.384, name:"Manzini", province:'Eswatini' },
      { lat:-27.136, lon:31.585, name:"Manzini", province:'Eswatini' },
      { lat:-27.136, lon:31.786, name:"Manzini", province:'Eswatini' },
      { lat:-26.955, lon:30.983, name:"Lobamba", province:'Eswatini' },
      { lat:-26.955, lon:31.184, name:"Lobamba", province:'Eswatini' },
      { lat:-26.955, lon:31.384, name:"Manzini", province:'Eswatini' },
      { lat:-26.955, lon:31.585, name:"Manzini", province:'Eswatini' },
      { lat:-26.955, lon:31.786, name:"Manzini", province:'Eswatini' },
      { lat:-26.775, lon:30.983, name:"Lobamba", province:'Eswatini' },
      { lat:-26.775, lon:31.184, name:"Lobamba", province:'Eswatini' },
      { lat:-26.775, lon:31.384, name:"Manzini", province:'Eswatini' },
      { lat:-26.775, lon:31.585, name:"Manzini", province:'Eswatini' },
      { lat:-26.775, lon:31.786, name:"Manzini", province:'Eswatini' },
      { lat:-26.775, lon:31.987, name:"Manzini", province:'Eswatini' },
      { lat:-26.595, lon:30.983, name:"Lobamba", province:'Eswatini' },
      { lat:-26.595, lon:31.184, name:"Lobamba", province:'Eswatini' },
      { lat:-26.595, lon:31.384, name:"Manzini", province:'Eswatini' },
      { lat:-26.595, lon:31.585, name:"Manzini", province:'Eswatini' },
      { lat:-26.595, lon:31.786, name:"Manzini", province:'Eswatini' },
      { lat:-26.595, lon:31.987, name:"Manzini", province:'Eswatini' },
      { lat:-26.415, lon:30.983, name:"Mbabane", province:'Eswatini' },
      { lat:-26.415, lon:31.184, name:"Lobamba", province:'Eswatini' },
      { lat:-26.415, lon:31.384, name:"Manzini", province:'Eswatini' },
      { lat:-26.415, lon:31.585, name:"Manzini", province:'Eswatini' },
      { lat:-26.415, lon:31.786, name:"Manzini", province:'Eswatini' },
      { lat:-26.415, lon:31.987, name:"Manzini", province:'Eswatini' },
      { lat:-26.234, lon:30.983, name:"Mbabane", province:'Eswatini' },
      { lat:-26.234, lon:31.184, name:"Mbabane", province:'Eswatini' },
      { lat:-26.234, lon:31.384, name:"Mbabane", province:'Eswatini' },
      { lat:-26.234, lon:31.585, name:"Manzini", province:'Eswatini' },
      { lat:-26.234, lon:31.786, name:"Manzini", province:'Eswatini' },
      { lat:-26.234, lon:31.987, name:"Manzini", province:'Eswatini' },
      { lat:-26.054, lon:31.184, name:"Mbabane", province:'Eswatini' },
      { lat:-26.054, lon:31.384, name:"Mbabane", province:'Eswatini' },
      { lat:-26.054, lon:31.585, name:"Manzini", province:'Eswatini' },
      { lat:-26.054, lon:31.786, name:"Manzini", province:'Eswatini' },
      { lat:-26.054, lon:31.987, name:"Manzini", province:'Eswatini' },
      { lat:-25.874, lon:31.184, name:"Mbabane", province:'Eswatini' },
      { lat:-25.874, lon:31.384, name:"Mbabane", province:'Eswatini' },
      { lat:-25.874, lon:31.585, name:"Mbabane", province:'Eswatini' },
      { lat:-30.479, lon:27.622, name:"Quthing", province:'Lesotho' },
      { lat:-30.479, lon:27.829, name:"Quthing", province:'Lesotho' },
      { lat:-30.479, lon:28.035, name:"Quthing", province:'Lesotho' },
      { lat:-30.298, lon:27.415, name:"Mohale's Hoek", province:'Lesotho' },
      { lat:-30.298, lon:27.622, name:"Quthing", province:'Lesotho' },
      { lat:-30.298, lon:27.829, name:"Quthing", province:'Lesotho' },
      { lat:-30.298, lon:28.035, name:"Quthing", province:'Lesotho' },
      { lat:-30.118, lon:27.415, name:"Mohale's Hoek", province:'Lesotho' },
      { lat:-30.118, lon:27.622, name:"Mohale's Hoek", province:'Lesotho' },
      { lat:-30.118, lon:27.829, name:"Quthing", province:'Lesotho' },
      { lat:-30.118, lon:28.035, name:"Quthing", province:'Lesotho' },
      { lat:-30.118, lon:28.242, name:"Qacha’s Nek", province:'Lesotho' },
      { lat:-30.118, lon:28.449, name:"Qacha’s Nek", province:'Lesotho' },
      { lat:-30.118, lon:28.655, name:"Qacha’s Nek", province:'Lesotho' },
      { lat:-29.938, lon:27.209, name:"Mafeteng", province:'Lesotho' },
      { lat:-29.938, lon:27.415, name:"Mafeteng", province:'Lesotho' },
      { lat:-29.938, lon:27.622, name:"Mohale's Hoek", province:'Lesotho' },
      { lat:-29.938, lon:27.829, name:"Mohale's Hoek", province:'Lesotho' },
      { lat:-29.938, lon:28.035, name:"Quthing", province:'Lesotho' },
      { lat:-29.938, lon:28.242, name:"Qacha’s Nek", province:'Lesotho' },
      { lat:-29.938, lon:28.449, name:"Qacha’s Nek", province:'Lesotho' },
      { lat:-29.938, lon:28.655, name:"Qacha’s Nek", province:'Lesotho' },
      { lat:-29.938, lon:28.862, name:"Qacha’s Nek", province:'Lesotho' },
      { lat:-29.938, lon:29.069, name:"Qacha’s Nek", province:'Lesotho' },
      { lat:-29.758, lon:27.209, name:"Mafeteng", province:'Lesotho' },
      { lat:-29.758, lon:27.415, name:"Mafeteng", province:'Lesotho' },
      { lat:-29.758, lon:27.622, name:"Mafeteng", province:'Lesotho' },
      { lat:-29.758, lon:27.829, name:"Mohale's Hoek", province:'Lesotho' },
      { lat:-29.758, lon:28.035, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-29.758, lon:28.242, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-29.758, lon:28.449, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-29.758, lon:28.655, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-29.758, lon:28.862, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-29.758, lon:29.069, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-29.577, lon:27.209, name:"Mafeteng", province:'Lesotho' },
      { lat:-29.577, lon:27.415, name:"Maseru", province:'Lesotho' },
      { lat:-29.577, lon:27.622, name:"Maseru", province:'Lesotho' },
      { lat:-29.577, lon:27.829, name:"Mabote", province:'Lesotho' },
      { lat:-29.577, lon:28.035, name:"Teyateyaneng", province:'Lesotho' },
      { lat:-29.577, lon:28.242, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-29.577, lon:28.449, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-29.577, lon:28.655, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-29.577, lon:28.862, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-29.577, lon:29.069, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-29.577, lon:29.275, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-29.397, lon:27.415, name:"Maseru", province:'Lesotho' },
      { lat:-29.397, lon:27.622, name:"Mabote", province:'Lesotho' },
      { lat:-29.397, lon:27.829, name:"Teyateyaneng", province:'Lesotho' },
      { lat:-29.397, lon:28.035, name:"Teyateyaneng", province:'Lesotho' },
      { lat:-29.397, lon:28.242, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-29.397, lon:28.449, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-29.397, lon:28.655, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-29.397, lon:28.862, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-29.397, lon:29.069, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-29.397, lon:29.275, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-29.217, lon:27.622, name:"Mabote", province:'Lesotho' },
      { lat:-29.217, lon:27.829, name:"Teyateyaneng", province:'Lesotho' },
      { lat:-29.217, lon:28.035, name:"Teyateyaneng", province:'Lesotho' },
      { lat:-29.217, lon:28.242, name:"Hlotse", province:'Lesotho' },
      { lat:-29.217, lon:28.449, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-29.217, lon:28.655, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-29.217, lon:28.862, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-29.217, lon:29.069, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-29.217, lon:29.275, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-29.037, lon:27.829, name:"Teyateyaneng", province:'Lesotho' },
      { lat:-29.037, lon:28.035, name:"Hlotse", province:'Lesotho' },
      { lat:-29.037, lon:28.242, name:"Hlotse", province:'Lesotho' },
      { lat:-29.037, lon:28.449, name:"Butha-Buthe", province:'Lesotho' },
      { lat:-29.037, lon:28.655, name:"Butha-Buthe", province:'Lesotho' },
      { lat:-29.037, lon:28.862, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-29.037, lon:29.069, name:"Thaba-Tseka", province:'Lesotho' },
      { lat:-28.856, lon:28.035, name:"Hlotse", province:'Lesotho' },
      { lat:-28.856, lon:28.242, name:"Butha-Buthe", province:'Lesotho' },
      { lat:-28.856, lon:28.449, name:"Butha-Buthe", province:'Lesotho' },
      { lat:-28.856, lon:28.655, name:"Butha-Buthe", province:'Lesotho' },
      { lat:-28.856, lon:28.862, name:"Butha-Buthe", province:'Lesotho' },
      { lat:-28.676, lon:28.449, name:"Butha-Buthe", province:'Lesotho' },
      { lat:-28.676, lon:28.655, name:"Butha-Buthe", province:'Lesotho' }
    ];
  }

  // Coarser land-filtered grid (~140km spacing, 64 points), built the same way as the weather
  // grid above but used ONLY for the two soil layers. Kept deliberately separate rather than
  // reusing the dense 248-point weather grid: ISRIC SoilGrids is single-point-per-request and
  // does NOT parallelize server-side (confirmed live — see fetchSoilPoint's own comment), so
  // fetching 248 points sequentially would mean several real minutes of wait on every farmer's
  // very first national soil view. 64 points is still a real ~3x resolution improvement over the
  // original 22 named cities (and land-filtered, not just clustered around big towns), while
  // keeping that one-time first-load wait reasonable — permanently cached in localStorage
  // afterward either way, exactly as before.
  //
  // DELIBERATELY NOT extended to the 6 neighbor countries (unlike buildNationalGrid above): scaling
  // this grid's density proportionally across the full Southern Africa region would mean roughly
  // another 139 sequential single-point ISRIC fetches on top of these 64 (ISRIC has no batch
  // endpoint) -- potentially 20-30+ minutes on a farmer's first national soil view. The two soil
  // layers (soil moisture / soil type) stay South-Africa-only for now; every other national-view
  // layer (temp/humidity/rain/drought/fire/pest-risk, all Open-Meteo-derived) covers the full region.
  function buildNationalSoilGrid(){
    return [
      { lat:-33.739, lon:18.453, name:'Cape Town', province:'Western Cape' },
      { lat:-33.739, lon:19.888, name:'Worcester', province:'Western Cape' },
      { lat:-33.739, lon:21.323, name:'Oudtshoorn', province:'Western Cape' },
      { lat:-33.739, lon:22.758, name:'George', province:'Western Cape' },
      { lat:-33.739, lon:24.193, name:'Knysna', province:'Eastern Cape' },
      { lat:-33.739, lon:25.629, name:'Gqeberha', province:'Eastern Cape' },
      { lat:-32.477, lon:19.17, name:'Vanrhynsdorp', province:'Western Cape' },
      { lat:-32.477, lon:20.606, name:'Worcester', province:'Northern Cape' },
      { lat:-32.477, lon:22.041, name:'Oudtshoorn', province:'Western Cape' },
      { lat:-32.477, lon:23.476, name:'Graaff-Reinet', province:'Eastern Cape' },
      { lat:-32.477, lon:24.911, name:'Graaff-Reinet', province:'Eastern Cape' },
      { lat:-32.477, lon:26.346, name:'Cradock', province:'Eastern Cape' },
      { lat:-32.477, lon:27.781, name:'East London', province:'Eastern Cape' },
      { lat:-31.216, lon:18.453, name:'Vanrhynsdorp', province:'Western Cape' },
      { lat:-31.216, lon:19.888, name:'Vanrhynsdorp', province:'Northern Cape' },
      { lat:-31.216, lon:21.323, name:'Victoria West', province:'Northern Cape' },
      { lat:-31.216, lon:22.758, name:'Victoria West', province:'Northern Cape' },
      { lat:-31.216, lon:24.193, name:'Graaff-Reinet', province:'Northern Cape' },
      { lat:-31.216, lon:25.629, name:'Queenstown (Komani)', province:'Eastern Cape' },
      { lat:-31.216, lon:27.064, name:'Queenstown (Komani)', province:'Eastern Cape' },
      { lat:-31.216, lon:28.499, name:'Mthatha', province:'Eastern Cape' },
      { lat:-31.216, lon:29.934, name:'Port Shepstone', province:'Eastern Cape' },
      { lat:-29.955, lon:17.735, name:'Springbok', province:'Northern Cape' },
      { lat:-29.955, lon:19.17, name:'Springbok', province:'Northern Cape' },
      { lat:-29.955, lon:20.606, name:'Upington', province:'Northern Cape' },
      { lat:-29.955, lon:22.041, name:'Victoria West', province:'Northern Cape' },
      { lat:-29.955, lon:23.476, name:'Victoria West', province:'Northern Cape' },
      { lat:-29.955, lon:24.911, name:'Kimberley', province:'Free State' },
      { lat:-29.955, lon:26.346, name:'Bloemfontein', province:'Free State' },
      { lat:-29.955, lon:29.217, name:'Kokstad', province:'KwaZulu-Natal' },
      { lat:-29.955, lon:30.652, name:'Durban', province:'KwaZulu-Natal' },
      { lat:-28.694, lon:17.018, name:'Springbok', province:'Northern Cape' },
      { lat:-28.694, lon:19.888, name:'Upington', province:'Northern Cape' },
      { lat:-28.694, lon:21.323, name:'Upington', province:'Northern Cape' },
      { lat:-28.694, lon:22.758, name:'Kuruman', province:'Northern Cape' },
      { lat:-28.694, lon:24.193, name:'Kimberley', province:'Northern Cape' },
      { lat:-28.694, lon:25.629, name:'Bloemfontein', province:'Free State' },
      { lat:-28.694, lon:27.064, name:'Thaba Nchu', province:'Free State' },
      { lat:-28.694, lon:29.934, name:'Newcastle', province:'KwaZulu-Natal' },
      { lat:-28.694, lon:31.369, name:'Richards Bay', province:'KwaZulu-Natal' },
      { lat:-27.432, lon:20.606, name:'Upington', province:'Northern Cape' },
      { lat:-27.432, lon:22.041, name:'Kuruman', province:'Northern Cape' },
      { lat:-27.432, lon:23.476, name:'Kuruman', province:'Northern Cape' },
      { lat:-27.432, lon:24.911, name:'Vryburg', province:'North West' },
      { lat:-27.432, lon:26.346, name:'Welkom', province:'Free State' },
      { lat:-27.432, lon:27.781, name:'Welkom', province:'Free State' },
      { lat:-27.432, lon:29.217, name:'Vrede', province:'Free State' },
      { lat:-27.432, lon:30.652, name:'Pongola', province:'KwaZulu-Natal' },
      { lat:-27.432, lon:32.087, name:'Manguzi', province:'KwaZulu-Natal' },
      { lat:-26.171, lon:22.758, name:'Kuruman', province:'North West' },
      { lat:-26.171, lon:24.193, name:'Mahikeng', province:'North West' },
      { lat:-26.171, lon:25.629, name:'Mahikeng', province:'North West' },
      { lat:-26.171, lon:27.064, name:'Rustenburg', province:'North West' },
      { lat:-26.171, lon:28.499, name:'Johannesburg', province:'Gauteng' },
      { lat:-26.171, lon:29.934, name:'Middelburg', province:'Mpumalanga' },
      { lat:-24.91, lon:26.346, name:'Zeerust', province:'North West' },
      { lat:-24.91, lon:27.781, name:'Rustenburg', province:'Limpopo' },
      { lat:-24.91, lon:29.217, name:'Mokopane', province:'Limpopo' },
      { lat:-24.91, lon:30.652, name:'Mbombela', province:'Mpumalanga' },
      { lat:-23.649, lon:28.499, name:'Thabazimbi', province:'Limpopo' },
      { lat:-23.649, lon:29.934, name:'Tzaneen', province:'Limpopo' },
      { lat:-23.649, lon:31.369, name:'Tzaneen', province:'Limpopo' },
      { lat:-22.387, lon:29.217, name:'Musina', province:'Limpopo' },
      { lat:-22.387, lon:30.652, name:'Giyani', province:'Limpopo' }
    ];
  }
  let nationalSoilGridData = null; // built once, lazily — no network fetch needed to build this
                                    // list itself (unlike nationalGridData), only to fill in each
                                    // point's `.soil` via ensureSoilLoaded once a soil layer is
                                    // actually selected (see renderLayer below).
  function ensureNationalSoilGrid(){
    if(!nationalSoilGridData) nationalSoilGridData = buildNationalSoilGrid();
    return nationalSoilGridData;
  }

  // Fetches one batch of points in a single Open-Meteo multi-location call, with real error
  // surfacing — the previous version silently trusted the response shape, so a rejected request
  // (too many locations, a malformed reply, etc.) had no way to explain itself.
  async function fetchGridBatch(points){
    const latList = points.map(p=>p.lat).join(',');
    const lonList = points.map(p=>p.lon).join(',');
    // relative_humidity_2m_mean added 2026-09-25 — same free Open-Meteo call already fetching
    // temp/rain/wind, just one more field on the same request. Confirmed live (against a real
    // running site, not assumed) that Open-Meteo genuinely supports this as a daily aggregate,
    // including in this exact multi-point batch shape.
    // 25s timeout added 2026-10-13: this single batched request has no retry/abort guard of its
    // own, unlike the soil fetches below which already use fetchWithTimeout -- confirmed as a real
    // gap after a farmer report of national view hanging on "Loading national data..." forever with
    // no error, traced to this exact call never rejecting on a stalled connection.
    const res = await fetchWithTimeout(om(`https://api.open-meteo.com/v1/forecast?latitude=${latList}&longitude=${lonList}&daily=precipitation_sum,temperature_2m_max,temperature_2m_min,windspeed_10m_max,weathercode,relative_humidity_2m_mean&past_days=3&forecast_days=4&timezone=auto`), 25000, 'weather service');
    const json = await res.json();
    if(!res.ok || json.error){
      throw new Error(json.reason || `weather service returned status ${res.status}`);
    }
    const arr = Array.isArray(json) ? json : [json];
    if(arr.length !== points.length){
      throw new Error(`expected ${points.length} results, got ${arr.length}`);
    }
    return points.map((p,i)=>({ ...p, daily: arr[i].daily || {} }));
  }

  async function fetchNationalGrid(){
    const points = buildNationalGrid();
    // Confirmed live 2026-09-22: Open-Meteo's multi-location endpoint happily accepts a single
    // request of 250 locations and returns in ~300ms — no need for the dozens of 12-point
    // batches the original hand-picked 22-city version used. batchSize is kept (rather than one
    // hardcoded call) purely as a safety ceiling in case this grid ever grows past it later.
    const batchSize = 260;
    const batches = [];
    for(let i=0; i<points.length; i+=batchSize){ batches.push(points.slice(i, i+batchSize)); }
    const results = await Promise.all(batches.map(fetchGridBatch));
    nationalGridData = results.flat();
  }

  function buildGrid(centerLat, centerLon){
    // 3x3 grid of sample points around the searched location, for illustration only —
    // not real weather stations. Offsets are in degrees (~30km spacing near the equator).
    const offsets = [-0.3, 0, 0.3];
    const points = [];
    offsets.forEach(dLat=>{
      offsets.forEach(dLon=>{
        points.push({ lat: +(centerLat+dLat).toFixed(4), lon: +(centerLon+dLon).toFixed(4) });
      });
    });
    return points;
  }

  // Normalizes a raw value to 0-1 intensity for the heat layer, using roughly the same
  // real-world range each layer's discrete color stops already covered (see tempColor etc.
  // below) so the heatmap's color identity matches the legend/values farmers already saw
  // with the dots. Clamped to [0,1] since heat-layer intensity outside that range is undefined.
  function clamp01(v){ return Math.max(0, Math.min(1, v)); }
  const INTENSITY = {
    temp: t => clamp01((t - 5) / (38 - 5)),
    wind: w => clamp01(w / 55),
    rain: r => clamp01(r / 30),
    humidity: h => clamp01(h / 100),
    drought: s => clamp01(s),
    fire: s => clamp01(s),
    // hailLevel() is already 0-3 ordinal (see its own comment above) -- just rescale to 0-1 like
    // every other risk layer here, same monotonic-only requirement.
    hail: lvl => clamp01(lvl / 3),
    fungalRisk: s => clamp01(s),
    bacterialRisk: s => clamp01(s),
    // Soil layers don't have a "worse as it rises" meaning the way weather layers do — pH in
    // particular is best in the MIDDLE of its range, not at either end. These normalizers only
    // need to be monotonic in the raw value (so BANDS below preserves RAW_STOPS' own threshold
    // order); the actual "good vs. bad" pattern lives entirely in which color sits at which
    // RAW_STOPS threshold, same as any other layer.
    soilTexture: c => clamp01(c / 60),
    soilPh: p => clamp01((p - 3.5) / (9 - 3.5)),
    // Added 2026-09-22 -- same monotonic-only requirement as above, direction of "good vs bad"
    // lives entirely in RAW_STOPS' own color order, not here.
    organicCarbon: c => clamp01(c / 40),
    nitrogen: n => clamp01(n / 3),
    cec: c => clamp01(c / 30),
    bulkDensity: b => clamp01((b - 1.0) / (1.8 - 1.0)),
    coarseFragments: c => clamp01(c / 40)
  };
  function hexToRgb(hex){ hex = hex.replace('#',''); return [parseInt(hex.slice(0,2),16), parseInt(hex.slice(2,4),16), parseInt(hex.slice(4,6),16)]; }

  function colorScale(value, stops){
    // stops: array of [threshold, color], ascending. Returns color for first threshold value <= applies to.
    for(const [t,c] of stops){ if(value <= t) return c; }
    return stops[stops.length-1][1];
  }
  // Single source of truth for each layer's raw-value color breakpoints — used both by the
  // small marker dots (tempColor etc. below) AND by the map's contour-band shading (BANDS,
  // right after this) so the two always agree with each other and with the legend.
  const RAW_STOPS = {
    temp:    [[10,'#4C7FB0'],[18,'#5B9E6B'],[26,'#E0A030'],[32,'#D9731C'],[Infinity,'#B0392B']],
    rain:    [[1,'#DCEEF7'],[5,'#B9D3E0'],[12,'#6FA3C4'],[25,'#2C6C93'],[Infinity,'#123258']],
    wind:    [[15,'#5B9E6B'],[30,'#E0A030'],[45,'#D9731C'],[Infinity,'#B0392B']],
    // Just an intensity gradient (dry -> very humid) with no good/bad judgment baked in, same
    // treatment as rain/wind above -- humidity on its own isn't a stress condition the way
    // drought/fire are, that's what fungalRisk (Pro, below) is for.
    humidity: [[30,'#E0A030'],[50,'#D4C87A'],[70,'#8FBF7A'],[85,'#5B9AA0'],[Infinity,'#2C6C93']],
    drought: [[0.25,'#5B9E6B'],[0.5,'#E0A030'],[0.75,'#D9731C'],[Infinity,'#8B4A2B']],
    fire:    [[0.25,'#5B9E6B'],[0.5,'#E0A030'],[0.75,'#D9731C'],[Infinity,'#7A1F1F']],
    // hailLevel() only ever produces exactly 4 distinct values (0/1/2/3), so these thresholds
    // just need to land strictly between each integer -- not a continuous gradient like the
    // others above. Own color family (green -> gold -> rose -> deep magenta) so it stays visually
    // distinct from fire's reds, drought's browns, fungal's purples and bacterial's teals.
    hail:    [[0.5,'#5B9E6B'],[1.5,'#E0A030'],[2.5,'#C74375'],[Infinity,'#7A1B45']],
    // Deliberately a different color family (green -> gold -> mauve -> deep purple) from
    // drought (browns) and fire (reds) so the three risk-proxy layers stay visually
    // distinguishable from each other, e.g. side-by-side in screenshots or docs.
    fungalRisk: [[0.25,'#5B9E6B'],[0.5,'#E0A030'],[0.75,'#9B5FA0'],[Infinity,'#5C2D6B']],
    // Added 2026-09-25, a fourth distinct color family (green -> gold -> teal -> deep navy) so
    // fungal (purples) and bacterial (teals) risk read as visually different at a glance too.
    bacterialRisk: [[0.25,'#5B9E6B'],[0.5,'#E0A030'],[0.75,'#3E8E96'],[Infinity,'#1B4F63']],
    // Clay % (0-5cm), light sandy tan through to dark heavy-clay brown — ascending thresholds,
    // colors just get darker/heavier as clay content rises, no U-shape needed here.
    soilTexture: [[10,'#E8D9B5'],[20,'#D4B483'],[35,'#B08954'],[50,'#8B6239'],[Infinity,'#5C3A1E']],
    // pH (0-5cm, water) — deliberately U-shaped: colorScale() only requires ascending thresholds,
    // not ascending "badness", so red at both the acidic AND alkaline ends with green in the
    // middle (near-neutral, optimal for most crops) works correctly here.
    soilPh: [[5.0,'#B0392B'],[5.8,'#D9731C'],[6.8,'#5B9E6B'],[7.5,'#D9731C'],[Infinity,'#B0392B']],
    // Added 2026-09-22, all 0-5cm. Organic carbon/nitrogen/CEC: higher is genuinely better for
    // fertility, so color gets GREENER as the number rises. Bulk density/coarse fragments: the
    // opposite -- higher means more compacted/stonier, so color gets worse/redder as it rises.
    organicCarbon: [[10,'#8B6239'],[20,'#D4B483'],[30,'#8FBF7A'],[Infinity,'#3F7D4A']],
    nitrogen: [[0.5,'#8B6239'],[1.0,'#D4B483'],[2.0,'#8FBF7A'],[Infinity,'#3F7D4A']],
    cec: [[5,'#D4B483'],[15,'#B9CE9E'],[25,'#8FBF7A'],[Infinity,'#3F7D4A']],
    bulkDensity: [[1.2,'#5B9E6B'],[1.4,'#E0A030'],[1.6,'#D9731C'],[Infinity,'#B0392B']],
    coarseFragments: [[5,'#5B9E6B'],[15,'#E0A030'],[30,'#D9731C'],[Infinity,'#8B4A2B']]
  };
  function tempColor(t){ return colorScale(t, RAW_STOPS.temp); }
  function rainColor(mm){ return colorScale(mm, RAW_STOPS.rain); }
  function windColor(kmh){ return colorScale(kmh, RAW_STOPS.wind); }
  function droughtScore(rain, tMax){
    const rainFactor = Math.max(0, 1 - ((rain||0)/8));
    const heatFactor = Math.max(0, Math.min(1, ((typeof tMax==='number'?tMax:22)-22)/18));
    return Math.min(1, rainFactor*0.7 + heatFactor*0.3);
  }
  function droughtColor(score){ return colorScale(score, RAW_STOPS.drought); }
  // A clearly-labeled COMPUTED PROXY, not any official fire-danger index (FFDI/FWI/NFDRS all
  // require relative humidity, which this app's weather source doesn't provide) — built the same
  // honest way droughtScore() is: real numbers already on hand (that day's rain, max temp, max
  // wind) combined with fixed, disclosed weights. Dryness matters most (fire needs fuel to be dry
  // to catch at all), heat next (dry fuel ignites/burns faster hot), wind least alone but still
  // real (spreads an existing fire) — never presented as an official rating anywhere in the UI.
  function fireScore(rain, tMax, wind){
    const drynessFactor = Math.max(0, 1 - ((rain||0)/8));
    const heatFactor = Math.max(0, Math.min(1, ((typeof tMax==='number'?tMax:22)-18)/22));
    const windFactor = Math.max(0, Math.min(1, (typeof wind==='number'?wind:0)/45));
    return Math.min(1, drynessFactor*0.45 + heatFactor*0.35 + windFactor*0.20);
  }
  function fireColor(score){ return colorScale(score, RAW_STOPS.fire); }
  function hailColor(level){ return colorScale(level, RAW_STOPS.hail); }
  // A clearly-labeled COMPUTED PROXY (same honesty convention as droughtScore/fireScore above),
  // not any official fungal/disease-pressure model -- a real one needs leaf wetness duration, dew
  // point, and pathogen-specific temperature curves this app's weather source doesn't provide.
  // Built from real numbers already on hand: that day's mean relative humidity (added 2026-09-25,
  // per Eloise asking whether a humidity layer was possible) matters most, since most fungal
  // pathogens need sustained high humidity to infect at all; a moderate-warm temperature band
  // (fungal growth is generally fastest roughly 18-28C) adds to that risk on top -- unlike
  // drought/fire, this ISN'T a simple "hotter is worse" curve: both colder AND hotter than that
  // band bring risk back down, since fungal activity slows at either extreme.
  function fungalRiskScore(humidity, tMax){
    const h = typeof humidity === 'number' ? humidity : 50;
    const humidityFactor = clamp01((h - 50) / 40); // ~50% -> 0, ~90%+ -> 1
    const t = typeof tMax === 'number' ? tMax : 22;
    const tempFactor = Math.max(0, 1 - Math.abs(t - 23) / 13); // peaks at 23C, fades by +-13C
    return Math.min(1, humidityFactor*0.7 + tempFactor*0.3);
  }
  function fungalRiskColor(score){ return colorScale(score, RAW_STOPS.fungalRisk); }
  // A separate COMPUTED PROXY (added 2026-09-25, same honesty convention as the others above),
  // not fungalRisk with different numbers -- bacterial plant pathogens spread mainly by rain
  // splash onto wet leaf surfaces (so that day's actual RAINFALL matters more here than ambient
  // humidity does for fungalRisk above) and many common bacterial pathogens favor warmer
  // temperatures than fungi do, so the temperature sweet spot here is shifted warmer too. Still
  // not any official model -- a real one needs actual leaf-wetness duration and pathogen-specific
  // data this app's weather source doesn't provide.
  function bacterialRiskScore(rain, tMax){
    const r = typeof rain === 'number' ? rain : 0;
    const rainFactor = clamp01(r / 15); // meaningful rain that day drives splash-dispersal risk up
    const t = typeof tMax === 'number' ? tMax : 22;
    const tempFactor = Math.max(0, 1 - Math.abs(t - 29) / 14); // peaks ~29C (warmer than fungal's 23C)
    return Math.min(1, rainFactor*0.6 + tempFactor*0.4);
  }
  function bacterialRiskColor(score){ return colorScale(score, RAW_STOPS.bacterialRisk); }

  // Added 2026-09-22 after a live, isolated timing test caught ISRIC completely unresponsive --
  // not slow, not returning null values like the earlier outage this round, but never answering
  // at all (confirmed via a clean fresh-page AbortController test: an 8s abort fired with zero
  // response, for a single-property request in total isolation, while a plain fetch to a totally
  // different host over the same connection completed in 435ms -- so this is ISRIC-side, not a
  // network or app-request-shape problem). Without a timeout, fetch() has no built-in limit, so a
  // point stuck behind a hung ISRIC request would sit on "Loading soil data..." forever with no
  // way for the farmer to know it had actually failed. Shared by both external soil services
  // below (ISRIC and AGIS) so a hang on either fails the same honest way after a bounded wait
  // instead of hanging the UI.
  async function fetchWithTimeout(url, ms, label){
    const controller = new AbortController();
    const timer = setTimeout(()=>controller.abort(), ms);
    try{ return await fetch(url, { signal: controller.signal }); }
    catch(e){
      if(e && e.name === 'AbortError') throw new Error((label || 'soil service') + ' did not respond in time (it may be temporarily down) -- will retry next time this area loads');
      throw e;
    }
    finally{ clearTimeout(timer); }
  }

  // --- Soil (ISRIC SoilGrids v2.0, verified live 2026-09-17) ---------------------------------
  // Unlike weather, soil doesn't change day to day, so every result is cached FOREVER in
  // localStorage (never re-fetched once known) rather than re-pulled per session like gridData.
  // Verified live shape: GET .../properties/query?lon=..&lat=..&property=phh2o&property=clay&
  // property=sand&property=silt&depth=0-5cm&value=mean returns
  // { properties: { layers: [ { name, unit_measure:{d_factor,...}, depths:[{values:{mean}}] } ] } }
  // — mean values need dividing by unit_measure.d_factor (confirmed 10 for all four properties
  // tested: e.g. raw phh2o mean 59 -> pH 5.9; raw clay mean 216 -> 21.6%). Also confirmed live:
  // the API is single-point-per-request only (extra lon/lat params are ignored, not batched) and
  // does NOT parallelize on its end — 9 points fired concurrently still took ~33s total (~3.5s
  // each, same as one alone), so a full grid's first-ever fetch is a real one-time wait, not
  // something Promise.all can shortcut. The permanent cache is what makes every fetch after the
  // first one instant.
  const SOIL_CACHE_KEY = 'scoutSpraySoilCache';
  let soilCache = {};
  try{ soilCache = JSON.parse(localStorage.getItem(SOIL_CACHE_KEY) || '{}') || {}; }catch(e){ soilCache = {}; }
  function saveSoilCache(){ try{ localStorage.setItem(SOIL_CACHE_KEY, JSON.stringify(soilCache)); }catch(e){} }
  // Rounded to ~0.01 degrees (~1km near South Africa's latitudes) — coarser than that would blur
  // real local variation; finer than that is false precision anyway, since SoilGrids' own native
  // resolution is ~250m and two nearby cache entries would just re-fetch near-identical numbers.
  function soilCacheKey(lat, lon){ return `${(+lat).toFixed(2)},${(+lon).toFixed(2)}`; }

  async function fetchSoilPoint(lat, lon){
    const key = soilCacheKey(lat, lon);
    // 'organicCarbon' in ... (not just truthy) deliberately distinguishes a cache entry that HAS
    // the field (even set to null, a real "no data" result) from an entry cached before 2026-09-22
    // under the old 4-property shape (ph/clay/sand/silt only) -- found live: without this check,
    // any point already cached from an earlier session would silently keep returning the old
    // shape forever and never pick up organicCarbon/nitrogen/cec/bulkDensity/coarseFragments,
    // even after this exact fix shipped, since the cache short-circuits before any new fetch.
    if(soilCache[key] && 'organicCarbon' in soilCache[key]) return soilCache[key];
    // Extended 2026-09-22 to also pull organic carbon (soc), nitrogen, CEC, bulk density (bdod)
    // and coarse fragments (cfvo) -- same single call, same generic get() scaling helper below
    // (each property's real d_factor is read straight from the response, never hardcoded), so
    // no new request shape or caching logic was needed for the extra properties.
    const url = `https://rest.isric.org/soilgrids/v2.0/properties/query?lon=${lon}&lat=${lat}&property=phh2o&property=clay&property=sand&property=silt&property=soc&property=nitrogen&property=cec&property=bdod&property=cfvo&depth=0-5cm&value=mean`;
    // 25s: generous enough for ISRIC's normal real-data timing (documented ~3.5s/point when it's
    // up), but bounded -- added 2026-09-22 after confirming live that ISRIC can go fully
    // unresponsive rather than just slow (see fetchWithTimeout's comment above).
    const res = await fetchWithTimeout(url, 25000);
    if(!res.ok) throw new Error(`soil service returned status ${res.status}`);
    const json = await res.json();
    const layers = (json.properties && json.properties.layers) || [];
    const get = name => {
      const l = layers.find(l=>l.name===name);
      const v = l && l.depths && l.depths[0] && l.depths[0].values;
      if(!v || typeof v.mean !== 'number') return null;
      const factor = (l.unit_measure && l.unit_measure.d_factor) || 10;
      return v.mean / factor;
    };
    const result = {
      ph: get('phh2o'), clay: get('clay'), sand: get('sand'), silt: get('silt'),
      organicCarbon: get('soc'), nitrogen: get('nitrogen'), cec: get('cec'),
      bulkDensity: get('bdod'), coarseFragments: get('cfvo')
    };
    // Fixed 2026-09-22: previously cached ANY response forever, even a 200 where every value came
    // back null (confirmed live -- ISRIC's own mean values went null sitewide during this round's
    // research, a real service-side outage, not a request-format bug). A null-filled result used
    // to get written to soilCache as if it were real data, permanently -- once ISRIC recovers, any
    // point already "fetched" during an outage would never be retried. Now treated as a real
    // failure instead: thrown before caching, so ensureSoilLoaded's existing catch sets
    // p.soilError and the point stays eligible to retry on a future fetch.
    const allNull = Object.values(result).every(v => v === null);
    if(allNull) throw new Error('soil service returned no data for this location (may be temporarily down)');
    soilCache[key] = result;
    saveSoilCache();
    return result;
  }

  // --- Soil pattern / classification (South Africa's own AGIS "Generalized Soil Patterns"
  // government layer, verified live 2026-09-22) --------------------------------------------
  // A genuinely different data source from ISRIC above: South Africa's Department of Agriculture
  // publishes this as a free, no-key ArcGIS REST service with real polygon boundaries (not a
  // point-computed model like SoilGrids), classifying the whole country into 19 real soil-pattern
  // groups plus water. This is NOT the full South African binomial soil-form system (Hutton,
  // Clovelly, etc. with diagnostic horizons like "apedal B") that a real agronomist would
  // ultimately want -- that level of detail needs the separate Land Type Survey profile data,
  // cross-referenced against per-land-type memoirs, a much bigger dedicated research effort. This
  // layer is the honest, real, freely-available starting point Eloise asked for, labeled plainly
  // as a general classification rather than the final word -- with farmer-entered soil profiles
  // (once that feature exists) meant to build out real per-farm accuracy over time. Cached
  // forever in localStorage, same rationale as the ISRIC soil cache above: real soil
  // classification doesn't change day to day.
  const SOIL_PATTERN_CACHE_KEY = 'scoutSpraySoilPatternCache';
  let soilPatternCache = {};
  try{ soilPatternCache = JSON.parse(localStorage.getItem(SOIL_PATTERN_CACHE_KEY) || '{}') || {}; }catch(e){ soilPatternCache = {}; }
  function saveSoilPatternCache(){ try{ localStorage.setItem(SOIL_PATTERN_CACHE_KEY, JSON.stringify(soilPatternCache)); }catch(e){} }

  // Verified live 2026-09-22 against ndagis.nda.agric.za: each of the 19 real category codes,
  // plus "W" (water), copied verbatim from the service's own real descriptio field for a
  // representative polygon of each (queried directly, not paraphrased from memory) -- full
  // verification log in claude/site-progress-tracker.md. `color` values are this app's own
  // choice (the government service doesn't publish a color scheme), picked to be visually
  // distinct from each other and from this site's own palette.
  const SOIL_PATTERN_INFO = {
    FR:  { label:'Red/yellow, low fertility (humic)', color:'#A85C3B', desc:'Red and yellow soils with a low base status and a humic topsoil horizon.' },
    AC:  { label:'Red/yellow, low-medium fertility', color:'#C17A4E', desc:'Red and yellow soils with low to medium base status.' },
    CM:  { label:'Red, high fertility', color:'#B5451F', desc:'Red soils with high base status.' },
    PT1: { label:'Red/yellow/grey, low-medium fertility', color:'#C99B6A', desc:'Red, yellow and / or greyish soils with low to medium base status.' },
    PT2: { label:'Red/yellow/grey, high fertility', color:'#D4B483', desc:'Red, yellow and /or greyish soils with high base status.' },
    VR:  { label:'Dark cracking clay (vertic)', color:'#4A4A3A', desc:'Strongly structured cracking soils, mainly dark coloured, dominated by swelling clays (vertic soils). They may occur associated with one or more of melanic and red structured soils.' },
    PH:  { label:'Dark, fertile (melanic)', color:'#3D2E22', desc:'Soils with dark coloured, well structured topsoil and high base status (melanic soils). In addition, one or more of vertic and red structured soils may be present.' },
    NT:  { label:'Red, well-structured (nutty)', color:'#8B3A2B', desc:'Well drained, dark reddish soils having a pronounced shiny, strong blocky structure (nutty), usually fine (red structured soils). In addition, one or more of vertic and melanic soils may be present.' },
    LP1: { label:'Shallow/rocky, lime rare', color:'#9B9B8C', desc:'Soils with minimal development, usually shallow, on hard or weathering rock, with or without intermittent diverse soils. Lime rare or absent in the landscape.' },
    LP2: { label:'Shallow/rocky, lime present', color:'#A8A895', desc:'Soils with minimal development, usually shallow, on hard or weathering rock, with or without intermittent diverse soils. Lime generally present in part or most of the landscape.' },
    FL:  { label:'Alluvial (riverbank)', color:'#C4B896', desc:'Soils with negligible to weak profile development, usually occurring on deep alluvial deposits.' },
    AR1: { label:'Red sandy, excessively drained (dunes)', color:'#D98C5F', desc:'Red, excessively drained sandy soils with high base status, mainly dunes.' },
    AR2: { label:'Red/yellow sandy, well-drained', color:'#E0A874', desc:'Red and yellow, well drained sandy soils with high base status.' },
    AR3: { label:'Greyish sandy', color:'#BFAF95', desc:'Greyish, sandy soils.' },
    SC:  { label:'Strongly saline', color:'#8FA3A8', desc:'Strongly saline soils generally occurring in relatively deep deposits in low lying arid areas.' },
    PZ:  { label:'Sandy, leached (podzol-like)', color:'#6B5B4A', desc:'Soils with a sandy texture, leached and with subsurface accumulation of organic matter and aluminium, with or without iron oxides, either deep or on hard or weathering rock.' },
    R:   { label:'Rock, limited soil', color:'#8C8C8C', desc:'Rock with limited soils.' },
    PL1: { label:'Clay accumulation, reddish', color:'#A8442E', desc:'Soils with a marked clay accumulation, strongly structured and a reddish colour.' },
    PL2: { label:'Clay accumulation, non-reddish', color:'#6E6E52', desc:'Soils with a marked clay accumulation, strongly structured and a non-reddish colour. They may occur associated with one or more of vertic, melanic and plinthic soils.' },
    W:   { label:'Water', color:'#4C7FB0', desc:'Water' }
  };

  // Point-in-polygon identify against the real government polygons, one call per point -- unlike
  // ISRIC this is a fast vector lookup (verified live: ~90ms), not a slow per-point model
  // computation, so no chunked-with-a-visible-wait UX was needed for this layer specifically.
  async function fetchSoilPattern(lat, lon){
    const key = soilCacheKey(lat, lon); // same ~1km rounding as the ISRIC soil cache above
    if(soilPatternCache[key]) return soilPatternCache[key];
    const geom = encodeURIComponent(JSON.stringify({x:lon, y:lat}));
    const extent = `${lon-1},${lat-1},${lon+1},${lat+1}`;
    const url = `https://ndagis.nda.agric.za/arcgis/rest/services/AGIS/Soil/MapServer/identify?geometry=${geom}&geometryType=esriGeometryPoint&sr=4326&layers=visible:2&tolerance=2&mapExtent=${extent}&imageDisplay=800,400,96&returnGeometry=false&f=json`;
    // 15s: this AGIS lookup is normally fast (~90ms, verified live), so this is purely a safety
    // bound against a hung government-server connection, not a tuned "normal" wait.
    const res = await fetchWithTimeout(url, 15000);
    if(!res.ok) throw new Error(`soil pattern service returned status ${res.status}`);
    const json = await res.json();
    const feature = json.results && json.results[0];
    const code = feature && feature.attributes && feature.attributes.gs_b;
    if(!code || !SOIL_PATTERN_INFO[code]) throw new Error('no soil pattern data for this location');
    const result = { code, ...SOIL_PATTERN_INFO[code] };
    soilPatternCache[key] = result;
    saveSoilPatternCache();
    return result;
  }

  let soilPatternLoadPromise = null; // same single-flight/chunked pattern as soilLoadPromise below
  function ensureSoilPatternLoaded(points){
    const pending = (points || []).filter(p => !p.soilPattern && !p.soilPatternError);
    if(pending.length === 0 || soilPatternLoadPromise) return soilPatternLoadPromise;
    const CHUNK = 8;
    async function runChunks(){
      for(let i=0; i<pending.length; i+=CHUNK){
        const chunk = pending.slice(i, i+CHUNK);
        await Promise.all(chunk.map(async p=>{
          try{ p.soilPattern = await fetchSoilPattern(p.lat, p.lon); }
          catch(e){ p.soilPatternError = (e && e.message) || 'soil pattern lookup failed'; }
        }));
        renderLayer();
      }
    }
    soilPatternLoadPromise = runChunks().then(()=>{ soilPatternLoadPromise = null; });
    return soilPatternLoadPromise;
  }

  // Every layer that reads from `.soil` (set by ensureSoilLoaded/fetchSoilPoint above) -- used
  // by renderLayer() and renderNationalChoropleth() below to decide when to kick off the slow
  // ISRIC fetch and which grid (weather's dense one vs. soil's coarser one) to draw from. Kept
  // as one shared list so a future new ISRIC-sourced layer only needs adding here once.
  const ISRIC_SOIL_LAYERS = ['soilTexture','soilPh','organicCarbon','nitrogen','cec','bulkDensity','coarseFragments'];

  let soilLoadPromise = null; // one fetch batch in flight at a time, same single-flight pattern
                               // as nationalGridLoadPromise below
  // Fetches soil for whichever points in the CURRENTLY VISIBLE grid don't have it yet (points
  // that already errored are left alone too, rather than retried on every render). Mutates
  // `.soil`/`.soilError` directly onto each point object, matching how `.daily` already gets
  // attached to grid points elsewhere in this file.
  function ensureSoilLoaded(points){
    const pending = (points || []).filter(p => !p.soil && !p.soilError);
    if(pending.length === 0 || soilLoadPromise) return soilLoadPromise;
    // Fetched in small chunks rather than one giant Promise.all so results paint onto the map
    // progressively as they arrive — ISRIC doesn't parallelize on its own end regardless (see
    // fetchSoilPoint's comment above), so this doesn't make the total wait any shorter, it just
    // stops the national soil view from staying blank for the ENTIRE wait and then popping in all
    // at once, which matters a lot more now that the national soil grid (64 points) takes real
    // minutes on its very first load.
    const CHUNK = 8;
    async function runChunks(){
      for(let i=0; i<pending.length; i+=CHUNK){
        const chunk = pending.slice(i, i+CHUNK);
        await Promise.all(chunk.map(async p=>{
          try{ p.soil = await fetchSoilPoint(p.lat, p.lon); }
          catch(e){ p.soilError = (e && e.message) || 'soil lookup failed'; }
        }));
        renderLayer();
      }
    }
    soilLoadPromise = runChunks().then(()=>{ soilLoadPromise = null; });
    return soilLoadPromise;
  }

  // Simplified clay-based texture bucket (not the full 12-class USDA triangle — this app only
  // ever asked for "texture + pH", not a full soil profile) — thresholds match RAW_STOPS.soilTexture
  // exactly so the plain-language label always agrees with the color the farmer is looking at.
  function soilTextureLabel(clay){
    if(clay <= 10) return 'Sandy';
    if(clay <= 20) return 'Sandy loam';
    if(clay <= 35) return 'Loam';
    if(clay <= 50) return 'Clay loam';
    return 'Heavy clay';
  }

  // Single source of truth for turning one sample point's raw daily API fields into a
  // (rounded) display label and a normalized 0-1 intensity for the current stress layer —
  // used by the local field, the national per-city hover markers, AND the province choropleth's
  // averaging below, so all three always agree on what a given point's number means. Rounds
  // FIRST, then derives both the label and the color-driving value from that identical rounded
  // number (never a rounded vs a raw version of it — the two could otherwise visibly disagree).
  // Temp and wind can legitimately come back missing from the real API for a given point/day
  // (e.g. no wind reading that day) — those return value:null/raw:null so callers can exclude
  // that point rather than silently treating a missing reading as zero.
  function computePointValue(pt, layerKey, dayIdx){
    const d = pt.daily || {};
    const rain = (d.precipitation_sum || [])[dayIdx];
    const tMax = (d.temperature_2m_max || [])[dayIdx];
    const wind = (d.windspeed_10m_max || [])[dayIdx];
    const humidity = (d.relative_humidity_2m_mean || [])[dayIdx];
    if(layerKey==='temp'){
      if(typeof tMax !== 'number') return { value:null, raw:null, label:'no data' };
      const t = Math.round(tMax);
      return { value: INTENSITY.temp(t), raw:t, label: `${t}&deg;C max` };
    }
    if(layerKey==='rain'){
      const r = Math.round((rain||0)*10)/10;
      return { value: INTENSITY.rain(r), raw:r, label: `${r.toFixed(1)}mm` };
    }
    if(layerKey==='wind'){
      if(typeof wind !== 'number') return { value:null, raw:null, label:'no data' };
      const w = Math.round(wind);
      return { value: INTENSITY.wind(w), raw:w, label: `${w}km/h max` };
    }
    // Free layer, added 2026-09-25 alongside temp/wind/rain -- same weather fetch, no extra
    // request. Plain humidity %, no risk framing here (see fungalRisk, Pro-tier, below for that).
    if(layerKey==='humidity'){
      if(typeof humidity !== 'number') return { value:null, raw:null, label:'no data' };
      const h = Math.round(humidity);
      return { value: INTENSITY.humidity(h), raw:h, label: `${h}% humidity (daily mean)` };
    }
    if(layerKey==='drought'){
      const s = Math.round(droughtScore(rain, tMax)*100)/100;
      return { value: INTENSITY.drought(s), raw:s, label: `${Math.round(s*100)}/100` };
    }
    if(layerKey==='fire'){
      const s = Math.round(fireScore(rain, tMax, wind)*100)/100;
      return { value: INTENSITY.fire(s), raw:s, label: `${Math.round(s*100)}/100 fire risk` };
    }
    // Free layer -- grounded directly in Open-Meteo's own weather code for that day (see
    // hailLevel()'s comment above), not a derived proxy like drought/fire just above. No new
    // fetch: weathercode is already part of the same batched daily request every layer reads.
    if(layerKey==='hail'){
      const code = (d.weathercode || [])[dayIdx];
      const lvl = hailLevel(typeof code === 'number' ? code : null);
      return { value: INTENSITY.hail(lvl), raw:lvl, label: hailLevelLabel(lvl) };
    }
    // Pro-tier layer, added 2026-09-25 -- combines humidity + temp into a disease-pressure proxy,
    // same idea as drought/fire above but gated like the soil layers since it's a richer, derived
    // view on top of the free humidity layer.
    if(layerKey==='fungalRisk'){
      const s = Math.round(fungalRiskScore(humidity, tMax)*100)/100;
      return { value: INTENSITY.fungalRisk(s), raw:s, label: `${Math.round(s*100)}/100 fungal disease risk` };
    }
    // Pro-tier layer, added 2026-09-25 alongside fungalRisk -- same honest-proxy idea, different
    // drivers: rain-driven leaf wetness matters more than ambient humidity for bacterial spread,
    // and bacterial pathogens generally favor warmer temperatures than fungal ones.
    if(layerKey==='bacterialRisk'){
      const s = Math.round(bacterialRiskScore(rain, tMax)*100)/100;
      return { value: INTENSITY.bacterialRisk(s), raw:s, label: `${Math.round(s*100)}/100 bacterial disease risk` };
    }
    // Soil layers ignore dayIdx entirely (topsoil composition doesn't change day to day) and read
    // from `.soil`/`.soilError`, set asynchronously by ensureSoilLoaded — a point with neither yet
    // just returns null the same way a missing weather reading does, so it's excluded from the
    // Voronoi tessellation until its fetch resolves rather than showing a wrong/blank color.
    if(layerKey==='soilTexture'){
      if(pt.soilError) return { value:null, raw:null, label:'soil data unavailable' };
      if(!pt.soil || typeof pt.soil.clay !== 'number') return { value:null, raw:null, label:'no data' };
      const clay = Math.round(pt.soil.clay*10)/10;
      return { value: INTENSITY.soilTexture(clay), raw:clay, label: `${soilTextureLabel(clay)} (${clay.toFixed(0)}% clay, 0-5cm)` };
    }
    if(layerKey==='soilPh'){
      if(pt.soilError) return { value:null, raw:null, label:'soil data unavailable' };
      if(!pt.soil || typeof pt.soil.ph !== 'number') return { value:null, raw:null, label:'no data' };
      const ph = Math.round(pt.soil.ph*10)/10;
      return { value: INTENSITY.soilPh(ph), raw:ph, label: `pH ${ph.toFixed(1)} (0-5cm)` };
    }
    // Added 2026-09-22 -- same `.soil`/`.soilError` fields as texture/pH above (one shared
    // fetch already pulls all nine ISRIC properties, see fetchSoilPoint), just reading different
    // fields off the same cached result.
    if(layerKey==='organicCarbon'){
      if(pt.soilError) return { value:null, raw:null, label:'soil data unavailable' };
      if(!pt.soil || typeof pt.soil.organicCarbon !== 'number') return { value:null, raw:null, label:'no data' };
      const oc = Math.round(pt.soil.organicCarbon*10)/10;
      return { value: INTENSITY.organicCarbon(oc), raw:oc, label: `${oc.toFixed(1)}g/kg organic carbon (0-5cm)` };
    }
    if(layerKey==='nitrogen'){
      if(pt.soilError) return { value:null, raw:null, label:'soil data unavailable' };
      if(!pt.soil || typeof pt.soil.nitrogen !== 'number') return { value:null, raw:null, label:'no data' };
      const n = Math.round(pt.soil.nitrogen*100)/100;
      return { value: INTENSITY.nitrogen(n), raw:n, label: `${n.toFixed(2)}g/kg nitrogen (0-5cm)` };
    }
    if(layerKey==='cec'){
      if(pt.soilError) return { value:null, raw:null, label:'soil data unavailable' };
      if(!pt.soil || typeof pt.soil.cec !== 'number') return { value:null, raw:null, label:'no data' };
      const c = Math.round(pt.soil.cec*10)/10;
      return { value: INTENSITY.cec(c), raw:c, label: `CEC ${c.toFixed(1)} cmol(c)/kg (0-5cm)` };
    }
    if(layerKey==='bulkDensity'){
      if(pt.soilError) return { value:null, raw:null, label:'soil data unavailable' };
      if(!pt.soil || typeof pt.soil.bulkDensity !== 'number') return { value:null, raw:null, label:'no data' };
      const bd = Math.round(pt.soil.bulkDensity*100)/100;
      return { value: INTENSITY.bulkDensity(bd), raw:bd, label: `${bd.toFixed(2)}kg/dm&sup3; bulk density (0-5cm)` };
    }
    if(layerKey==='coarseFragments'){
      if(pt.soilError) return { value:null, raw:null, label:'soil data unavailable' };
      if(!pt.soil || typeof pt.soil.coarseFragments !== 'number') return { value:null, raw:null, label:'no data' };
      const cf = Math.round(pt.soil.coarseFragments*10)/10;
      return { value: INTENSITY.coarseFragments(cf), raw:cf, label: `${cf.toFixed(1)}% coarse fragments (0-5cm)` };
    }
    // Categorical, not numeric -- `value` is just a non-null sentinel so the existing
    // validPoints/no-data filtering still works unchanged; the real color comes from `color`
    // directly (see renderVoronoiCells' fillColor line) rather than from INTENSITY/BANDS, since
    // there's no meaningful "low to high" ordering across 19 distinct soil-pattern groups.
    if(layerKey==='soilPattern'){
      if(pt.soilPatternError) return { value:null, raw:null, label:'soil pattern data unavailable' };
      if(!pt.soilPattern) return { value:null, raw:null, label:'no data' };
      return { value:1, raw:pt.soilPattern.code, label:`${pt.soilPattern.label} (${pt.soilPattern.code})`, color:pt.soilPattern.color };
    }
    // DEVIATION: new fallback, not in tracker.html -- before falling through to the original
    // 'no data' result, give a layer registered via registerLayerDefinition(key, {compute}) a
    // chance to supply its own value (e.g. a future pest layer with no intrinsic branch above).
    // Every layerKey tracker.html already understands is still handled entirely by the intrinsic
    // if-branches above and never reaches this fallback.
    const def = layerDefinitions[layerKey];
    if(def && typeof def.compute === 'function'){
      const r = def.compute(pt, dayIdx);
      if(r) return r;
    }
    return { value:null, raw:null, label:'no data' };
  }

  // Contour-band breakpoints for the map's colored field, derived automatically from RAW_STOPS
  // above (via each layer's own INTENSITY normalizer) so the map's shading can never drift out
  // of sync with the legend or the marker-dot colors. Rather than blending continuously
  // pixel-by-pixel (the old approach — smooth but never reads as distinct zones), each pixel is
  // now colored as a flat, solid band matching one of the same low/moderate/elevated/high
  // buckets already shown in the legend — the same visual language as a TV weather map's
  // isotherm/rainfall bands, still driven entirely by this map's own live daily data (not a
  // fixed climate-zone dataset, which wouldn't change day to day the way this map needs to).
  const BANDS = {};
  Object.keys(RAW_STOPS).forEach(key=>{
    BANDS[key] = RAW_STOPS[key].map(([raw,color])=>[raw===Infinity ? 1 : INTENSITY[key](raw), color]);
  });
  function bandIndex(value, bands){
    for(let i=0; i<bands.length; i++){ if(value<=bands[i][0]) return i; }
    return bands.length-1;
  }

  // Real South African province boundaries (9 provinces, simplified from Natural Earth's 10m
  // admin-1 dataset — genuine coastline/border shapes, not a hand-approximated outline). This is
  // what the national-view map is now built from directly: each province gets filled as one flat
  // color from that day's average of the sample points inside it — the same convention the SA
  // Weather Service's own live map uses — instead of trying to fake a smooth continuous field from
  // only ~35 live sample points, which is what kept producing coastline bleed, jagged edges, and
  // patchy/isolated-blob coverage no matter how the blend math was tuned. Filling real province
  // shapes has none of those failure modes: there's no coastline to bleed past, no raster edge to
  // look jagged, and Lesotho/Eswatini are naturally left uncolored since they're real neighboring
  // countries, not South African provinces — which also fixes their labels being unreadable, since
  // there's no longer a colored overlay sitting on top of them there at all.
  const SA_PROVINCES_GEOJSON = {"type":"FeatureCollection","features":[{"type":"Feature","properties":{"name":"Northern Cape"},"geometry":{"type":"Polygon","coordinates":[[[17.076,-28.027],[17.181,-28.099],[17.213,-28.232],[17.346,-28.228],[17.4,-28.395],[17.324,-28.471],[17.421,-28.593],[17.404,-28.704],[17.583,-28.68],[17.629,-28.764],[17.746,-28.749],[17.913,-28.781],[18.166,-28.902],[18.309,-28.88],[18.398,-28.899],[18.746,-28.84],[18.955,-28.867],[19.007,-28.926],[19.12,-28.958],[19.288,-28.883],[19.245,-28.792],[19.266,-28.743],[19.455,-28.705],[19.569,-28.531],[19.982,-28.422],[19.981,-24.752],[20.108,-24.88],[20.365,-25.033],[20.445,-25.168],[20.434,-25.2],[20.516,-25.284],[20.542,-25.382],[20.612,-25.431],[20.607,-25.462],[20.657,-25.468],[20.62,-25.501],[20.671,-25.591],[20.638,-25.62],[20.717,-25.733],[20.727,-25.827],[20.756,-25.819],[20.794,-25.894],[20.804,-26.071],[20.841,-26.131],[20.623,-26.428],[20.605,-26.493],[20.632,-26.595],[20.615,-26.753],[20.691,-26.892],[20.908,-26.8],[21.122,-26.865],[21.427,-26.823],[21.665,-26.863],[21.762,-26.804],[21.781,-26.678],[22.058,-26.618],[22.248,-26.347],[22.343,-26.317],[22.451,-26.21],[22.545,-26.207],[22.621,-26.112],[22.705,-26.13],[22.702,-26.41],[22.815,-26.448],[22.915,-26.155],[22.986,-26.161],[22.993,-26.094],[23.057,-26.1],[23.099,-25.987],[23.374,-26.016],[23.351,-26.08],[23.229,-26.059],[23.222,-26.12],[23.303,-26.144],[23.222,-26.268],[23.284,-26.343],[23.271,-26.479],[23.458,-26.529],[23.581,-26.615],[23.494,-26.737],[23.846,-26.887],[23.927,-26.866],[23.988,-26.912],[24.011,-27.065],[23.962,-27.1],[23.894,-27.258],[24.085,-27.359],[24.032,-27.509],[24.043,-27.585],[24.116,-27.628],[24.091,-27.696],[24.112,-27.743],[24.408,-27.684],[24.44,-27.703],[24.413,-27.76],[24.445,-27.783],[24.363,-27.899],[24.447,-27.977],[24.438,-28.038],[24.52,-28.1],[24.611,-28.0],[24.621,-27.904],[24.691,-27.826],[24.7,-27.731],[24.669,-27.68],[24.694,-27.644],[24.796,-27.611],[24.789,-27.681],[25.027,-27.708],[24.825,-27.909],[24.932,-28.097],[25.013,-28.068],[24.981,-28.188],[24.895,-28.286],[24.914,-28.348],[24.841,-28.583],[24.874,-28.65],[24.341,-29.649],[24.428,-29.779],[24.658,-29.896],[24.692,-29.969],[24.784,-29.988],[24.907,-30.201],[25.029,-30.283],[25.043,-30.33],[25.185,-30.456],[25.29,-30.543],[25.362,-30.545],[25.467,-30.613],[25.483,-30.756],[25.522,-30.802],[25.492,-30.85],[25.507,-30.934],[25.477,-31.03],[25.35,-31.228],[25.215,-31.202],[24.765,-31.389],[24.559,-31.402],[24.5,-31.705],[24.182,-31.749],[24.147,-31.79],[23.995,-31.716],[23.863,-31.8],[23.809,-31.728],[23.699,-31.667],[23.401,-31.681],[23.293,-31.751],[23.07,-31.977],[23.027,-31.886],[22.606,-31.777],[22.515,-31.678],[22.291,-31.57],[22.144,-31.854],[22.089,-31.893],[22.077,-32.002],[22.101,-32.057],[21.971,-32.196],[21.853,-32.243],[21.603,-32.22],[21.423,-32.349],[21.305,-32.377],[21.192,-32.459],[21.118,-32.607],[20.865,-32.677],[20.823,-32.716],[20.784,-32.862],[20.705,-32.918],[20.546,-32.902],[20.421,-32.937],[20.186,-32.737],[20.079,-32.458],[20.082,-32.412],[20.213,-32.284],[20.168,-32.186],[19.925,-32.357],[19.63,-32.443],[19.578,-32.532],[19.596,-32.605],[19.534,-32.638],[19.473,-32.583],[19.488,-32.466],[19.425,-32.31],[19.493,-32.232],[19.476,-32.081],[19.326,-32.03],[19.249,-31.952],[19.26,-31.883],[19.185,-31.922],[19.029,-31.893],[19.072,-31.748],[19.067,-31.577],[19.008,-31.471],[18.997,-31.29],[18.937,-31.197],[18.905,-31.01],[18.939,-30.724],[18.843,-30.695],[18.735,-30.577],[18.561,-30.471],[18.507,-30.476],[18.464,-30.526],[18.411,-30.5],[18.247,-30.783],[18.157,-30.822],[18.024,-30.775],[17.975,-30.816],[17.828,-31.063],[17.821,-31.17],[17.767,-31.156],[17.617,-30.934],[17.45,-30.639],[17.454,-30.601],[17.282,-30.348],[17.086,-29.834],[17.008,-29.539],[16.843,-29.211],[16.824,-29.101],[16.6,-28.858],[16.563,-28.713],[16.47,-28.62],[16.487,-28.573],[16.673,-28.46],[16.704,-28.494],[16.74,-28.481],[16.804,-28.366],[16.769,-28.265],[16.825,-28.265],[16.81,-28.223],[16.856,-28.207],[16.838,-28.168],[16.886,-28.162],[16.893,-28.083],[17.076,-28.027]]]}},{"type":"Feature","properties":{"name":"KwaZulu-Natal"},"geometry":{"type":"Polygon","coordinates":[[[28.981,-28.909],[28.859,-28.773],[28.939,-28.608],[29.043,-28.552],[29.189,-28.535],[29.231,-28.443],[29.407,-28.357],[29.494,-28.264],[29.591,-28.249],[29.664,-28.165],[29.671,-28.104],[29.626,-28.038],[29.722,-27.811],[29.683,-27.662],[29.775,-27.583],[29.763,-27.538],[29.719,-27.523],[29.719,-27.483],[29.808,-27.459],[29.857,-27.382],[30.154,-27.377],[30.396,-27.265],[30.444,-27.309],[30.597,-27.309],[30.691,-27.275],[30.833,-27.334],[30.902,-27.311],[30.98,-27.355],[31.151,-27.324],[31.245,-27.233],[31.527,-27.311],[31.968,-27.316],[31.942,-27.101],[31.99,-26.808],[32.352,-26.86],[32.893,-26.846],[32.839,-27.124],[32.677,-27.521],[32.551,-28.172],[32.439,-28.367],[32.4,-28.388],[32.428,-28.429],[32.392,-28.535],[32.084,-28.799],[32.017,-28.785],[31.994,-28.806],[32.016,-28.834],[32.07,-28.806],[32.012,-28.866],[31.888,-28.925],[31.769,-28.922],[31.783,-28.95],[31.365,-29.333],[31.187,-29.56],[31.056,-29.79],[31.056,-29.868],[31.016,-29.868],[31.001,-29.902],[31.063,-29.874],[31.058,-29.896],[30.891,-30.05],[30.61,-30.53],[30.196,-31.078],[30.061,-30.854],[29.974,-30.832],[29.943,-30.78],[29.794,-30.709],[29.612,-30.692],[29.464,-30.617],[29.333,-30.656],[29.22,-30.618],[29.187,-30.637],[29.118,-30.581],[29.163,-30.555],[29.151,-30.513],[29.2,-30.436],[29.296,-30.374],[29.298,-30.318],[29.258,-30.272],[29.244,-30.303],[29.13,-30.245],[29.102,-30.174],[29.12,-30.086],[29.016,-29.979],[29.151,-29.911],[29.106,-29.826],[29.114,-29.75],[29.161,-29.667],[29.279,-29.614],[29.283,-29.486],[29.4,-29.43],[29.436,-29.342],[29.317,-29.147],[29.312,-29.09],[29.208,-29.069],[29.056,-28.965],[29.041,-28.923],[28.981,-28.909]]]}},{"type":"Feature","properties":{"name":"Free State"},"geometry":{"type":"Polygon","coordinates":[[[28.859,-28.773],[28.7,-28.688],[28.667,-28.597],[28.619,-28.572],[28.562,-28.607],[28.383,-28.626],[28.297,-28.707],[28.155,-28.702],[28.014,-28.878],[27.926,-28.853],[27.861,-28.915],[27.747,-28.909],[27.712,-28.991],[27.639,-29.035],[27.665,-29.066],[27.631,-29.073],[27.613,-29.134],[27.522,-29.217],[27.529,-29.261],[27.453,-29.292],[27.35,-29.48],[27.263,-29.541],[27.022,-29.616],[27.002,-29.667],[27.08,-29.735],[27.199,-29.979],[27.266,-30.033],[27.313,-30.132],[27.381,-30.143],[27.344,-30.213],[27.378,-30.312],[27.349,-30.32],[27.405,-30.368],[27.325,-30.392],[27.357,-30.432],[27.295,-30.43],[27.317,-30.462],[27.298,-30.488],[27.132,-30.502],[27.117,-30.539],[27.01,-30.533],[27.034,-30.586],[26.966,-30.594],[26.934,-30.652],[26.852,-30.677],[26.781,-30.643],[26.628,-30.68],[26.492,-30.63],[26.442,-30.56],[26.28,-30.579],[26.146,-30.485],[26.135,-30.526],[26.06,-30.514],[25.938,-30.566],[25.892,-30.542],[25.863,-30.598],[25.725,-30.681],[25.629,-30.654],[25.611,-30.606],[25.467,-30.613],[25.362,-30.545],[25.29,-30.543],[25.043,-30.33],[25.029,-30.283],[24.907,-30.201],[24.784,-29.988],[24.692,-29.969],[24.658,-29.896],[24.428,-29.779],[24.341,-29.649],[24.874,-28.65],[24.845,-28.519],[24.914,-28.348],[24.9,-28.273],[24.981,-28.188],[25.013,-28.068],[25.067,-28.047],[25.129,-27.929],[25.209,-27.894],[25.27,-27.795],[25.581,-27.655],[25.647,-27.672],[25.799,-27.581],[25.994,-27.636],[26.019,-27.712],[26.056,-27.716],[26.079,-27.613],[26.227,-27.495],[26.25,-27.426],[26.325,-27.421],[26.362,-27.387],[26.513,-27.391],[26.45,-27.353],[26.486,-27.254],[26.411,-27.177],[26.582,-27.095],[26.582,-27.051],[26.629,-27.004],[26.695,-27.017],[26.737,-26.956],[26.858,-26.913],[26.918,-26.955],[26.933,-26.865],[27.0,-26.923],[27.178,-26.924],[27.181,-26.96],[27.308,-26.862],[27.394,-26.896],[27.469,-26.88],[27.519,-26.781],[27.616,-26.727],[27.644,-26.764],[27.76,-26.778],[27.959,-26.667],[28.044,-26.818],[28.137,-26.877],[28.17,-26.861],[28.199,-26.904],[28.396,-26.936],[28.426,-26.983],[28.487,-26.966],[28.547,-27.014],[28.535,-27.058],[28.658,-27.006],[28.62,-26.979],[28.652,-26.956],[28.823,-27.039],[28.884,-27.044],[28.99,-26.996],[29.057,-27.03],[29.113,-27.151],[29.211,-27.143],[29.334,-27.207],[29.342,-27.239],[29.442,-27.253],[29.626,-27.51],[29.691,-27.493],[29.713,-27.451],[29.771,-27.452],[29.719,-27.483],[29.774,-27.595],[29.683,-27.662],[29.722,-27.811],[29.626,-28.038],[29.671,-28.104],[29.664,-28.165],[29.591,-28.249],[29.494,-28.264],[29.407,-28.357],[29.231,-28.443],[29.189,-28.535],[28.973,-28.575],[28.859,-28.773]]]}},{"type":"Feature","properties":{"name":"Eastern Cape"},"geometry":{"type":"Polygon","coordinates":[[[28.64,-30.131],[28.86,-30.066],[29.016,-29.979],[29.12,-30.086],[29.102,-30.174],[29.13,-30.245],[29.244,-30.303],[29.258,-30.272],[29.298,-30.318],[29.296,-30.374],[29.2,-30.436],[29.151,-30.513],[29.163,-30.555],[29.118,-30.581],[29.14,-30.61],[29.327,-30.656],[29.471,-30.618],[29.612,-30.692],[29.794,-30.709],[29.943,-30.78],[29.974,-30.832],[30.061,-30.854],[30.196,-31.078],[29.864,-31.412],[29.742,-31.457],[29.542,-31.636],[29.412,-31.678],[29.214,-31.944],[29.148,-31.97],[28.87,-32.287],[28.549,-32.562],[28.337,-32.709],[28.156,-32.789],[28.094,-32.887],[27.897,-33.04],[27.733,-33.109],[27.101,-33.525],[26.476,-33.764],[26.287,-33.766],[25.955,-33.711],[25.785,-33.744],[25.679,-33.795],[25.634,-33.855],[25.615,-33.935],[25.698,-34.035],[25.41,-34.033],[25.193,-33.962],[24.953,-33.985],[24.913,-34.011],[24.916,-34.072],[24.841,-34.133],[24.861,-34.178],[24.827,-34.206],[24.479,-34.158],[24.163,-34.055],[23.984,-34.041],[23.92,-34.024],[23.813,-34.014],[23.636,-33.98],[23.687,-33.872],[23.507,-33.784],[23.367,-33.781],[23.437,-33.712],[23.632,-33.62],[23.512,-33.461],[23.262,-33.399],[22.75,-33.402],[22.745,-33.328],[22.916,-33.096],[22.953,-32.944],[23.074,-32.846],[23.069,-32.78],[23.115,-32.833],[23.327,-32.808],[23.37,-32.768],[23.278,-32.668],[23.237,-32.505],[23.243,-32.425],[23.325,-32.355],[23.602,-32.325],[23.757,-32.196],[23.885,-32.228],[24.029,-32.175],[24.09,-32.125],[24.114,-32.017],[24.182,-31.952],[24.126,-31.888],[24.154,-31.758],[24.5,-31.705],[24.559,-31.402],[24.765,-31.389],[25.215,-31.202],[25.379,-31.211],[25.507,-30.934],[25.488,-30.87],[25.522,-30.802],[25.483,-30.756],[25.467,-30.613],[25.611,-30.606],[25.629,-30.654],[25.725,-30.681],[25.863,-30.598],[25.892,-30.542],[25.938,-30.566],[26.06,-30.514],[26.135,-30.526],[26.146,-30.485],[26.28,-30.579],[26.442,-30.56],[26.492,-30.63],[26.628,-30.68],[26.781,-30.643],[26.852,-30.677],[26.934,-30.652],[26.966,-30.594],[27.034,-30.586],[27.01,-30.533],[27.117,-30.539],[27.132,-30.502],[27.298,-30.488],[27.317,-30.462],[27.295,-30.43],[27.357,-30.432],[27.325,-30.392],[27.405,-30.368],[27.349,-30.32],[27.452,-30.31],[27.714,-30.584],[28.079,-30.659],[28.082,-30.587],[28.141,-30.501],[28.125,-30.457],[28.231,-30.374],[28.236,-30.329],[28.198,-30.301],[28.216,-30.267],[28.294,-30.242],[28.384,-30.144],[28.541,-30.113],[28.64,-30.131]]]}},{"type":"Feature","properties":{"name":"Limpopo"},"geometry":{"type":"Polygon","coordinates":[[[29.248,-22.179],[29.378,-22.193],[29.457,-22.159],[29.532,-22.172],[29.57,-22.142],[29.759,-22.131],[30.135,-22.294],[30.222,-22.291],[30.335,-22.345],[30.488,-22.31],[30.632,-22.331],[30.838,-22.282],[31.088,-22.337],[31.153,-22.316],[31.256,-22.358],[31.536,-23.157],[31.528,-23.457],[31.642,-23.588],[31.741,-23.837],[31.856,-23.963],[31.78,-23.965],[31.712,-24.05],[31.647,-24.013],[31.589,-24.05],[31.452,-24.022],[31.248,-24.101],[31.203,-24.035],[31.079,-24.081],[31.112,-24.125],[31.051,-24.19],[31.059,-24.321],[31.195,-24.311],[31.243,-24.365],[31.163,-24.379],[31.167,-24.438],[31.216,-24.433],[31.259,-24.508],[31.221,-24.557],[30.975,-24.582],[30.967,-24.527],[30.875,-24.535],[30.739,-24.457],[30.734,-24.582],[30.673,-24.618],[30.72,-24.704],[30.638,-24.738],[30.659,-24.819],[30.62,-24.86],[30.492,-24.948],[30.421,-24.851],[30.35,-24.877],[30.184,-24.855],[30.185,-25.022],[30.148,-25.034],[30.146,-25.11],[30.035,-25.072],[29.978,-25.094],[30.007,-25.15],[30.004,-25.332],[29.791,-25.366],[29.77,-25.395],[29.671,-25.37],[29.528,-25.411],[29.353,-25.404],[29.342,-25.376],[29.143,-25.395],[29.166,-25.304],[29.1,-25.318],[29.038,-25.269],[29.043,-25.142],[29.087,-25.148],[29.127,-25.112],[29.024,-25.057],[28.969,-25.072],[28.898,-24.956],[28.936,-24.937],[28.917,-24.904],[28.676,-24.967],[28.612,-25.002],[28.629,-25.052],[28.36,-25.177],[28.392,-25.224],[28.606,-25.158],[28.663,-25.247],[28.375,-25.322],[28.294,-25.317],[28.231,-25.226],[28.128,-25.2],[28.087,-25.116],[28.199,-25.134],[28.222,-25.078],[28.098,-25.009],[27.966,-24.985],[27.708,-25.007],[27.668,-24.971],[27.622,-24.976],[27.52,-25.103],[27.488,-25.056],[27.367,-25.059],[27.289,-25.007],[27.17,-24.981],[27.055,-24.85],[27.023,-24.724],[26.944,-24.79],[26.753,-24.869],[26.445,-24.809],[26.404,-24.633],[26.531,-24.459],[26.693,-24.327],[26.839,-24.266],[26.967,-23.719],[27.014,-23.639],[27.07,-23.656],[27.062,-23.604],[27.137,-23.57],[27.127,-23.525],[27.206,-23.523],[27.203,-23.492],[27.35,-23.391],[27.361,-23.422],[27.411,-23.389],[27.425,-23.413],[27.549,-23.361],[27.608,-23.217],[27.647,-23.228],[27.698,-23.193],[27.754,-23.221],[27.789,-23.164],[27.774,-23.125],[27.93,-23.057],[27.937,-22.964],[28.037,-22.911],[28.047,-22.837],[28.155,-22.772],[28.196,-22.672],[28.302,-22.604],[28.624,-22.563],[28.817,-22.493],[28.847,-22.45],[28.913,-22.454],[28.968,-22.38],[28.96,-22.31],[29.039,-22.224],[29.248,-22.179]]]}},{"type":"Feature","properties":{"name":"North West"},"geometry":{"type":"Polygon","coordinates":[[[26.326,-24.622],[26.404,-24.633],[26.445,-24.809],[26.727,-24.867],[26.944,-24.79],[27.023,-24.724],[27.055,-24.85],[27.17,-24.981],[27.289,-25.007],[27.367,-25.059],[27.488,-25.056],[27.52,-25.103],[27.622,-24.976],[27.668,-24.971],[27.708,-25.007],[27.966,-24.985],[28.098,-25.009],[28.222,-25.078],[28.199,-25.134],[28.11,-25.108],[28.084,-25.149],[28.14,-25.21],[28.231,-25.226],[28.294,-25.317],[28.235,-25.353],[28.174,-25.329],[28.172,-25.365],[28.051,-25.4],[27.969,-25.364],[27.949,-25.41],[28.033,-25.472],[28.001,-25.518],[28.054,-25.536],[28.046,-25.558],[27.983,-25.547],[27.924,-25.83],[27.728,-25.878],[27.652,-25.849],[27.641,-25.804],[27.526,-25.844],[27.459,-25.885],[27.395,-26.123],[27.29,-26.146],[27.324,-26.287],[27.191,-26.382],[27.23,-26.504],[27.157,-26.525],[27.185,-26.575],[27.231,-26.571],[27.243,-26.64],[27.335,-26.616],[27.355,-26.58],[27.414,-26.644],[27.569,-26.65],[27.575,-26.697],[27.605,-26.698],[27.576,-26.764],[27.519,-26.781],[27.48,-26.874],[27.394,-26.896],[27.308,-26.862],[27.181,-26.96],[27.178,-26.924],[27.0,-26.923],[26.933,-26.865],[26.918,-26.955],[26.858,-26.913],[26.737,-26.956],[26.695,-27.017],[26.629,-27.004],[26.582,-27.051],[26.582,-27.095],[26.411,-27.177],[26.486,-27.254],[26.45,-27.353],[26.513,-27.391],[26.362,-27.387],[26.325,-27.421],[26.25,-27.426],[26.227,-27.495],[26.079,-27.613],[26.061,-27.714],[26.019,-27.712],[25.994,-27.636],[25.874,-27.621],[25.821,-27.579],[25.647,-27.672],[25.581,-27.655],[25.502,-27.681],[25.27,-27.795],[25.209,-27.894],[25.129,-27.929],[25.067,-28.047],[24.94,-28.099],[24.825,-27.909],[25.027,-27.708],[24.789,-27.681],[24.796,-27.611],[24.762,-27.613],[24.671,-27.672],[24.7,-27.731],[24.691,-27.826],[24.621,-27.904],[24.611,-28.0],[24.52,-28.1],[24.438,-28.038],[24.447,-27.977],[24.363,-27.899],[24.445,-27.783],[24.413,-27.76],[24.44,-27.703],[24.408,-27.684],[24.112,-27.743],[24.091,-27.696],[24.116,-27.628],[24.043,-27.585],[24.032,-27.509],[24.085,-27.359],[23.894,-27.258],[23.962,-27.1],[24.011,-27.065],[23.988,-26.912],[23.927,-26.866],[23.846,-26.887],[23.494,-26.737],[23.581,-26.615],[23.458,-26.529],[23.271,-26.479],[23.284,-26.343],[23.222,-26.268],[23.303,-26.144],[23.222,-26.12],[23.229,-26.059],[23.351,-26.08],[23.374,-26.016],[23.099,-25.987],[23.057,-26.1],[22.993,-26.094],[22.986,-26.161],[22.915,-26.155],[22.815,-26.448],[22.702,-26.41],[22.705,-26.13],[22.621,-26.112],[22.662,-26.021],[22.719,-25.984],[22.709,-25.891],[22.765,-25.827],[22.74,-25.777],[22.81,-25.677],[22.845,-25.481],[23.007,-25.311],[23.072,-25.326],[23.266,-25.264],[23.459,-25.282],[23.925,-25.629],[23.988,-25.62],[24.006,-25.655],[24.183,-25.626],[24.339,-25.752],[24.457,-25.743],[24.665,-25.823],[24.829,-25.826],[25.052,-25.738],[25.178,-25.763],[25.386,-25.744],[25.587,-25.62],[25.835,-25.016],[25.877,-24.886],[25.868,-24.748],[26.326,-24.622]]]}},{"type":"Feature","properties":{"name":"Mpumalanga"},"geometry":{"type":"Polygon","coordinates":[[[31.869,-24.164],[31.992,-24.5],[31.966,-25.48],[31.996,-25.637],[31.906,-25.813],[31.949,-25.958],[31.835,-25.982],[31.427,-25.744],[31.337,-25.745],[31.12,-25.91],[31.038,-26.1],[30.805,-26.397],[30.783,-26.472],[30.802,-26.809],[30.88,-26.772],[30.955,-26.891],[30.976,-27.035],[31.142,-27.196],[31.245,-27.233],[31.151,-27.324],[30.98,-27.355],[30.902,-27.311],[30.833,-27.334],[30.691,-27.275],[30.597,-27.309],[30.444,-27.309],[30.389,-27.266],[30.154,-27.377],[29.864,-27.379],[29.808,-27.459],[29.713,-27.451],[29.691,-27.493],[29.626,-27.51],[29.442,-27.253],[29.342,-27.239],[29.334,-27.207],[29.211,-27.143],[29.113,-27.151],[29.057,-27.03],[28.99,-26.996],[28.884,-27.044],[28.823,-27.039],[28.652,-26.956],[28.62,-26.979],[28.658,-27.006],[28.535,-27.058],[28.547,-27.014],[28.487,-26.966],[28.426,-26.983],[28.396,-26.936],[28.256,-26.894],[28.408,-26.759],[28.402,-26.659],[28.506,-26.613],[28.529,-26.505],[28.63,-26.54],[28.644,-26.508],[28.767,-26.516],[28.796,-26.427],[28.864,-26.401],[28.807,-26.308],[28.718,-26.338],[28.628,-26.291],[28.621,-26.249],[28.532,-26.221],[28.501,-26.08],[28.581,-26.059],[28.634,-25.973],[28.87,-26.005],[28.881,-25.896],[28.956,-25.842],[28.962,-25.701],[29.089,-25.502],[29.03,-25.514],[29.004,-25.569],[28.946,-25.595],[28.92,-25.552],[28.873,-25.556],[28.854,-25.499],[28.804,-25.542],[28.859,-25.632],[28.812,-25.648],[28.83,-25.695],[28.764,-25.706],[28.768,-25.646],[28.73,-25.629],[28.709,-25.683],[28.67,-25.664],[28.628,-25.527],[28.629,-25.333],[28.783,-25.228],[28.752,-25.115],[28.433,-25.219],[28.369,-25.218],[28.373,-25.167],[28.629,-25.052],[28.612,-25.002],[28.676,-24.967],[28.917,-24.904],[28.936,-24.937],[28.898,-24.956],[28.969,-25.072],[29.024,-25.057],[29.127,-25.112],[29.087,-25.148],[29.043,-25.142],[29.038,-25.269],[29.1,-25.318],[29.166,-25.304],[29.143,-25.395],[29.342,-25.376],[29.353,-25.404],[29.528,-25.411],[29.671,-25.37],[29.77,-25.395],[29.791,-25.366],[29.859,-25.373],[29.886,-25.344],[30.004,-25.332],[30.007,-25.15],[29.978,-25.094],[30.035,-25.072],[30.146,-25.11],[30.148,-25.034],[30.185,-25.022],[30.184,-24.855],[30.35,-24.877],[30.421,-24.851],[30.492,-24.948],[30.62,-24.86],[30.659,-24.819],[30.638,-24.738],[30.72,-24.704],[30.673,-24.618],[30.734,-24.582],[30.739,-24.457],[30.875,-24.535],[30.967,-24.527],[30.975,-24.582],[31.221,-24.557],[31.259,-24.508],[31.216,-24.433],[31.167,-24.438],[31.163,-24.379],[31.243,-24.365],[31.195,-24.311],[31.059,-24.321],[31.051,-24.19],[31.112,-24.125],[31.079,-24.081],[31.203,-24.035],[31.248,-24.101],[31.452,-24.022],[31.589,-24.05],[31.647,-24.013],[31.712,-24.05],[31.78,-23.965],[31.856,-23.963],[31.869,-24.164]]]}},{"type":"Feature","properties":{"name":"Western Cape"},"geometry":{"type":"MultiPolygon","coordinates":[[[[23.636,-33.98],[23.387,-34.031],[23.361,-34.067],[23.408,-34.11],[23.063,-34.083],[23.049,-34.041],[22.998,-34.028],[23.032,-34.086],[22.936,-34.083],[22.8,-34.036],[22.797,-33.99],[22.73,-33.98],[22.785,-34.028],[22.584,-33.994],[22.455,-34.057],[22.189,-34.075],[22.111,-34.142],[22.134,-34.188],[21.947,-34.224],[21.895,-34.336],[21.746,-34.388],[21.538,-34.349],[21.306,-34.425],[21.058,-34.363],[20.913,-34.36],[20.805,-34.398],[20.868,-34.438],[20.841,-34.465],[20.664,-34.438],[20.483,-34.47],[20.222,-34.675],[20.073,-34.737],[20.044,-34.768],[20.058,-34.801],[19.999,-34.822],[19.858,-34.75],[19.642,-34.772],[19.399,-34.602],[19.297,-34.618],[19.36,-34.5],[19.29,-34.409],[19.119,-34.401],[19.085,-34.357],[19.14,-34.294],[19.088,-34.343],[18.818,-34.377],[18.823,-34.185],[18.858,-34.15],[18.8,-34.09],[18.555,-34.074],[18.478,-34.107],[18.44,-34.158],[18.489,-34.343],[18.445,-34.337],[18.314,-34.145],[18.358,-34.055],[18.33,-34.062],[18.315,-34.029],[18.372,-33.925],[18.475,-33.9],[18.489,-33.863],[18.432,-33.697],[18.32,-33.567],[18.283,-33.445],[18.146,-33.356],[18.075,-33.202],[17.955,-33.102],[18.006,-33.092],[18.099,-33.201],[18.127,-33.197],[18.041,-33.102],[18.023,-33.014],[17.941,-33.006],[17.955,-33.028],[17.902,-33.037],[17.862,-32.907],[17.881,-32.868],[17.843,-32.823],[17.897,-32.793],[17.906,-32.726],[17.967,-32.704],[18.037,-32.767],[18.119,-32.773],[18.296,-32.609],[18.338,-32.452],[18.315,-32.344],[18.349,-32.26],[18.277,-31.893],[18.197,-31.697],[17.767,-31.156],[17.821,-31.17],[17.828,-31.063],[17.975,-30.816],[18.024,-30.775],[18.157,-30.822],[18.247,-30.783],[18.411,-30.5],[18.464,-30.526],[18.507,-30.476],[18.561,-30.471],[18.735,-30.577],[18.843,-30.695],[18.939,-30.724],[18.905,-31.01],[18.937,-31.197],[18.997,-31.29],[19.008,-31.471],[19.067,-31.577],[19.072,-31.748],[19.029,-31.893],[19.185,-31.922],[19.26,-31.883],[19.249,-31.952],[19.326,-32.03],[19.476,-32.081],[19.493,-32.232],[19.425,-32.31],[19.488,-32.466],[19.473,-32.583],[19.534,-32.638],[19.591,-32.614],[19.573,-32.563],[19.61,-32.458],[19.801,-32.373],[19.925,-32.357],[20.168,-32.186],[20.213,-32.284],[20.082,-32.412],[20.095,-32.522],[20.186,-32.737],[20.421,-32.937],[20.546,-32.902],[20.705,-32.918],[20.784,-32.862],[20.823,-32.716],[20.865,-32.677],[21.118,-32.607],[21.192,-32.459],[21.305,-32.377],[21.524,-32.289],[21.553,-32.241],[21.716,-32.212],[21.853,-32.243],[21.971,-32.196],[22.101,-32.057],[22.077,-32.002],[22.089,-31.893],[22.144,-31.854],[22.291,-31.57],[22.515,-31.678],[22.606,-31.777],[23.027,-31.886],[23.07,-31.977],[23.293,-31.751],[23.401,-31.681],[23.699,-31.667],[23.809,-31.728],[23.863,-31.8],[23.963,-31.727],[24.023,-31.72],[24.067,-31.772],[24.147,-31.79],[24.126,-31.888],[24.182,-31.952],[24.114,-32.017],[24.09,-32.125],[23.885,-32.228],[23.757,-32.196],[23.602,-32.325],[23.325,-32.355],[23.243,-32.425],[23.278,-32.668],[23.37,-32.768],[23.327,-32.808],[23.115,-32.833],[23.069,-32.78],[23.074,-32.846],[22.953,-32.944],[22.916,-33.096],[22.737,-33.363],[22.75,-33.402],[23.262,-33.399],[23.437,-33.433],[23.563,-33.496],[23.632,-33.62],[23.618,-33.644],[23.437,-33.712],[23.367,-33.781],[23.507,-33.784],[23.687,-33.872],[23.636,-33.98]]],[[[37.662,-46.829],[37.821,-46.844],[37.896,-46.89],[37.806,-46.966],[37.602,-46.949],[37.575,-46.903],[37.662,-46.829]]],[[[37.861,-46.636],[37.9,-46.6],[37.978,-46.616],[37.939,-46.654],[37.861,-46.636]]]]}},{"type":"Feature","properties":{"name":"Gauteng"},"geometry":{"type":"Polygon","coordinates":[[[27.583,-26.738],[27.605,-26.698],[27.575,-26.697],[27.569,-26.65],[27.414,-26.644],[27.355,-26.58],[27.335,-26.616],[27.243,-26.64],[27.231,-26.571],[27.185,-26.575],[27.157,-26.525],[27.23,-26.504],[27.191,-26.382],[27.324,-26.287],[27.29,-26.146],[27.395,-26.123],[27.459,-25.885],[27.641,-25.804],[27.652,-25.849],[27.728,-25.878],[27.924,-25.83],[27.983,-25.547],[28.046,-25.558],[28.054,-25.536],[28.001,-25.518],[28.033,-25.472],[27.949,-25.41],[27.969,-25.364],[28.051,-25.4],[28.172,-25.365],[28.174,-25.329],[28.235,-25.353],[28.294,-25.317],[28.433,-25.322],[28.527,-25.27],[28.644,-25.263],[28.661,-25.227],[28.606,-25.158],[28.752,-25.115],[28.783,-25.228],[28.629,-25.333],[28.628,-25.527],[28.67,-25.664],[28.709,-25.683],[28.73,-25.629],[28.768,-25.646],[28.764,-25.706],[28.83,-25.695],[28.812,-25.648],[28.859,-25.632],[28.804,-25.542],[28.854,-25.499],[28.873,-25.556],[28.92,-25.552],[28.946,-25.595],[29.004,-25.569],[29.03,-25.514],[29.089,-25.502],[28.962,-25.701],[28.956,-25.842],[28.881,-25.896],[28.87,-26.005],[28.634,-25.973],[28.581,-26.059],[28.501,-26.08],[28.495,-26.127],[28.529,-26.144],[28.532,-26.221],[28.621,-26.249],[28.628,-26.291],[28.718,-26.338],[28.807,-26.308],[28.864,-26.401],[28.796,-26.427],[28.767,-26.516],[28.644,-26.508],[28.63,-26.54],[28.529,-26.505],[28.506,-26.613],[28.402,-26.659],[28.408,-26.759],[28.256,-26.894],[28.199,-26.904],[28.17,-26.861],[28.137,-26.877],[28.044,-26.818],[27.959,-26.667],[27.76,-26.778],[27.583,-26.738]]]}}]};

  // Real neighboring-country boundaries (Namibia, Botswana, Zimbabwe, Mozambique, Lesotho,
  // Eswatini), simplified from the same Natural Earth 10m admin-0 dataset at the same precision
  // as the province data above. These are South Africa's 6 direct neighbors -- the "full
  // regional map" build: real country shapes, not hand-approximated outlines.
  const NEIGHBOR_COUNTRIES_GEOJSON = {"type":"FeatureCollection","features":[{"type":"Feature","properties":{"name":"Namibia"},"geometry":{"type":"Polygon","coordinates":[[[16.486,-28.574],[16.447,-28.611],[16.418,-28.607],[16.346,-28.557],[16.303,-28.504],[16.195,-28.408],[16.17,-28.396],[16.108,-28.324],[16.044,-28.258],[15.91,-28.172],[15.835,-28.089],[15.763,-28.038],[15.716,-27.981],[15.684,-27.95],[15.676,-27.932],[15.687,-27.901],[15.673,-27.869],[15.648,-27.837],[15.547,-27.748],[15.532,-27.731],[15.529,-27.655],[15.522,-27.633],[15.424,-27.496],[15.41,-27.464],[15.37,-27.434],[15.342,-27.38],[15.295,-27.322],[15.28,-27.243],[15.262,-27.218],[15.27,-27.165],[15.255,-27.099],[15.262,-27.086],[15.241,-27.049],[15.23,-26.946],[15.212,-26.927],[15.187,-26.924],[15.158,-26.897],[15.147,-26.856],[15.111,-26.779],[15.115,-26.752],[15.082,-26.696],[15.082,-26.652],[15.093,-26.638],[15.136,-26.627],[15.136,-26.676],[15.169,-26.603],[15.129,-26.458],[15.104,-26.421],[15.036,-26.367],[14.974,-26.345],[14.967,-26.334],[14.96,-26.257],[14.964,-26.181],[14.938,-26.147],[14.967,-26.134],[14.982,-26.101],[14.978,-26.059],[14.953,-25.983],[14.906,-25.916],[14.902,-25.882],[14.92,-25.845],[14.91,-25.845],[14.859,-25.791],[14.841,-25.764],[14.841,-25.651],[14.877,-25.578],[14.881,-25.539],[14.852,-25.499],[14.841,-25.428],[14.82,-25.367],[14.802,-25.262],[14.834,-25.188],[14.83,-25.176],[14.848,-25.105],[14.852,-25.065],[14.845,-25.026],[14.809,-24.962],[14.798,-24.921],[14.794,-24.842],[14.78,-24.803],[14.722,-24.703],[14.701,-24.673],[14.65,-24.629],[14.636,-24.599],[14.604,-24.563],[14.596,-24.538],[14.618,-24.506],[14.618,-24.465],[14.568,-24.357],[14.514,-24.261],[14.492,-24.192],[14.474,-24.16],[14.463,-24.079],[14.46,-24.011],[14.452,-23.989],[14.474,-23.933],[14.496,-23.927],[14.514,-23.893],[14.506,-23.879],[14.506,-23.824],[14.488,-23.776],[14.499,-23.614],[14.496,-23.579],[14.449,-23.461],[14.434,-23.415],[14.467,-23.356],[14.481,-23.344],[14.492,-23.369],[14.492,-23.309],[14.474,-23.192],[14.463,-23.157],[14.431,-23.103],[14.413,-23.037],[14.409,-22.971],[14.431,-22.932],[14.431,-22.881],[14.452,-22.912],[14.445,-22.932],[14.452,-22.964],[14.474,-22.954],[14.46,-22.994],[14.496,-22.942],[14.521,-22.924],[14.535,-22.854],[14.528,-22.679],[14.51,-22.549],[14.485,-22.512],[14.474,-22.468],[14.438,-22.398],[14.42,-22.339],[14.388,-22.277],[14.316,-22.201],[14.294,-22.167],[14.29,-22.135],[14.136,-21.946],[14.064,-21.882],[14.053,-21.865],[13.97,-21.792],[13.952,-21.784],[13.966,-21.733],[13.959,-21.704],[13.876,-21.593],[13.862,-21.529],[13.833,-21.456],[13.729,-21.33],[13.668,-21.232],[13.603,-21.157],[13.513,-21.009],[13.473,-20.955],[13.459,-20.918],[13.419,-20.884],[13.398,-20.85],[13.387,-20.816],[13.376,-20.733],[13.351,-20.644],[13.264,-20.485],[13.239,-20.397],[13.214,-20.274],[13.178,-20.19],[13.156,-20.154],[13.113,-20.142],[13.07,-20.114],[13.038,-20.06],[13.005,-19.935],[12.93,-19.795],[12.919,-19.766],[12.876,-19.712],[12.706,-19.411],[12.685,-19.359],[12.681,-19.313],[12.616,-19.217],[12.566,-19.102],[12.548,-19.072],[12.469,-18.998],[12.451,-18.905],[12.285,-18.697],[12.174,-18.628],[12.102,-18.547],[12.033,-18.505],[11.997,-18.391],[12.001,-18.363],[11.976,-18.329],[11.932,-18.226],[11.85,-18.143],[11.835,-18.098],[11.828,-18.039],[11.796,-17.956],[11.785,-17.86],[11.76,-17.787],[11.745,-17.684],[11.716,-17.547],[11.72,-17.468],[11.756,-17.267],[11.767,-17.253],[11.821,-17.265],[11.835,-17.245],[11.896,-17.214],[11.943,-17.181],[11.983,-17.162],[12.087,-17.139],[12.141,-17.155],[12.177,-17.155],[12.184,-17.177],[12.224,-17.198],[12.242,-17.225],[12.314,-17.218],[12.379,-17.22],[12.418,-17.203],[12.462,-17.223],[12.566,-17.235],[12.591,-17.223],[12.638,-17.186],[12.706,-17.164],[12.739,-17.135],[12.818,-17.105],[12.832,-17.081],[12.876,-17.059],[12.886,-17.03],[12.962,-17.007],[13.016,-16.978],[13.167,-16.951],[13.2,-16.958],[13.221,-16.978],[13.268,-16.985],[13.308,-16.97],[13.322,-16.975],[13.365,-16.965],[13.416,-16.993],[13.459,-17.002],[13.495,-17.024],[13.509,-17.064],[13.531,-17.093],[13.52,-17.122],[13.606,-17.167],[13.693,-17.236],[13.884,-17.338],[13.898,-17.35],[13.941,-17.409],[13.981,-17.424],[14.017,-17.409],[14.085,-17.424],[14.132,-17.409],[14.197,-17.414],[14.208,-17.388],[18.135,-17.388],[18.452,-17.39],[18.47,-17.414],[18.492,-17.464],[18.517,-17.471],[18.549,-17.535],[18.621,-17.594],[18.632,-17.628],[18.672,-17.654],[18.762,-17.748],[18.801,-17.757],[18.891,-17.799],[19.021,-17.822],[19.104,-17.819],[19.172,-17.8],[19.201,-17.807],[19.248,-17.804],[19.262,-17.814],[19.42,-17.86],[19.593,-17.858],[19.651,-17.844],[19.694,-17.848],[19.701,-17.866],[19.755,-17.89],[19.777,-17.885],[19.795,-17.863],[19.953,-17.863],[19.989,-17.883],[20.036,-17.897],[20.094,-17.89],[20.155,-17.89],[20.194,-17.871],[20.245,-17.883],[20.277,-17.854],[20.302,-17.861],[20.335,-17.854],[20.385,-17.89],[20.414,-17.885],[20.439,-17.895],[20.49,-17.942],[20.565,-17.984],[20.59,-17.979],[20.666,-17.979],[20.724,-18.006],[20.738,-17.993],[20.785,-18.013],[20.806,-18.032],[20.893,-18.013],[20.907,-17.986],[21.094,-17.939],[21.109,-17.946],[21.163,-17.93],[21.231,-17.934],[21.278,-17.959],[21.364,-17.991],[21.382,-18.013],[21.728,-17.949],[22.232,-17.858],[22.48,-17.811],[22.686,-17.773],[23.092,-17.696],[23.38,-17.642],[23.506,-17.62],[24.19,-17.485],[24.237,-17.478],[24.32,-17.488],[24.388,-17.471],[24.496,-17.503],[24.525,-17.508],[24.547,-17.527],[24.579,-17.534],[24.619,-17.51],[24.63,-17.495],[24.684,-17.493],[24.77,-17.505],[24.788,-17.517],[24.831,-17.518],[24.9,-17.53],[24.939,-17.561],[24.957,-17.552],[24.997,-17.588],[25.04,-17.584],[25.033,-17.608],[25.087,-17.642],[25.098,-17.677],[25.123,-17.697],[25.137,-17.686],[25.155,-17.724],[25.191,-17.755],[25.242,-17.77],[25.26,-17.794],[25.195,-17.782],[25.155,-17.782],[25.119,-17.814],[25.087,-17.827],[25.058,-17.827],[25.047,-17.807],[25.008,-17.826],[24.982,-17.821],[24.954,-17.789],[24.932,-17.811],[24.856,-17.834],[24.82,-17.839],[24.763,-17.88],[24.73,-17.892],[24.698,-17.929],[24.648,-17.963],[24.576,-18.05],[24.507,-18.06],[24.471,-18.03],[24.421,-17.956],[24.367,-17.951],[24.334,-17.971],[24.295,-18.027],[24.259,-18.013],[24.219,-18.013],[24.183,-18.03],[24.136,-18.086],[24.1,-18.109],[24.064,-18.114],[24.021,-18.152],[23.978,-18.172],[23.949,-18.177],[23.917,-18.201],[23.913,-18.236],[23.856,-18.28],[23.827,-18.317],[23.809,-18.322],[23.715,-18.418],[23.679,-18.432],[23.658,-18.459],[23.611,-18.478],[23.578,-18.467],[23.571,-18.425],[23.546,-18.369],[23.56,-18.349],[23.553,-18.327],[23.517,-18.293],[23.528,-18.278],[23.503,-18.238],[23.463,-18.226],[23.431,-18.189],[23.395,-18.192],[23.391,-18.153],[23.359,-18.12],[23.334,-18.074],[23.334,-18.044],[23.316,-18.037],[23.312,-18.01],[23.294,-18],[23.254,-17.998],[22.981,-18.02],[22.894,-18.037],[22.387,-18.13],[22.304,-18.147],[21.796,-18.239],[21.714,-18.256],[21.476,-18.3],[20.976,-18.319],[20.976,-19.626],[20.979,-19.751],[20.979,-20.75],[20.983,-20.875],[20.983,-21.865],[20.986,-21.964],[20.972,-22],[19.978,-22],[19.978,-23.548],[19.982,-23.721],[19.982,-24.752],[19.982,-28.422],[19.95,-28.43],[19.906,-28.427],[19.87,-28.44],[19.827,-28.477],[19.748,-28.487],[19.687,-28.516],[19.579,-28.525],[19.561,-28.538],[19.532,-28.582],[19.51,-28.599],[19.482,-28.678],[19.456,-28.705],[19.435,-28.714],[19.327,-28.736],[19.305,-28.719],[19.276,-28.729],[19.248,-28.771],[19.251,-28.815],[19.287,-28.871],[19.276,-28.889],[19.237,-28.896],[19.219,-28.918],[19.161,-28.945],[19.122,-28.957],[19.082,-28.959],[19.06,-28.935],[19.006,-28.926],[18.956,-28.867],[18.747,-28.84],[18.553,-28.864],[18.495,-28.888],[18.481,-28.876],[18.423,-28.888],[18.398,-28.899],[18.308,-28.879],[18.168,-28.901],[18.081,-28.876],[18.045,-28.859],[17.984,-28.813],[17.912,-28.781],[17.746,-28.749],[17.714,-28.751],[17.66,-28.773],[17.606,-28.756],[17.599,-28.69],[17.584,-28.68],[17.548,-28.692],[17.44,-28.71],[17.404,-28.704],[17.401,-28.675],[17.415,-28.633],[17.419,-28.594],[17.408,-28.572],[17.372,-28.56],[17.361,-28.52],[17.325,-28.471],[17.34,-28.444],[17.39,-28.418],[17.401,-28.395],[17.401,-28.346],[17.372,-28.307],[17.347,-28.227],[17.307,-28.224],[17.246,-28.238],[17.214,-28.232],[17.192,-28.209],[17.188,-28.118],[17.181,-28.099],[17.138,-28.084],[17.098,-28.032],[17.077,-28.026],[17.044,-28.037],[17.012,-28.059],[16.987,-28.052],[16.958,-28.069],[16.918,-28.059],[16.893,-28.082],[16.886,-28.162],[16.879,-28.172],[16.843,-28.163],[16.836,-28.173],[16.857,-28.207],[16.821,-28.211],[16.81,-28.222],[16.828,-28.253],[16.814,-28.271],[16.785,-28.258],[16.764,-28.283],[16.774,-28.319],[16.803,-28.366],[16.778,-28.383],[16.771,-28.442],[16.742,-28.481],[16.702,-28.494],[16.692,-28.46],[16.674,-28.46],[16.598,-28.526],[16.558,-28.536],[16.486,-28.574]]]}},{"type":"Feature","properties":{"name":"Botswana"},"geometry":{"type":"Polygon","coordinates":[[[25.26,-17.794],[25.22,-17.88],[25.22,-17.908],[25.256,-18.001],[25.296,-18.069],[25.324,-18.096],[25.389,-18.14],[25.44,-18.253],[25.483,-18.324],[25.49,-18.366],[25.508,-18.4],[25.573,-18.466],[25.623,-18.501],[25.67,-18.565],[25.699,-18.591],[25.764,-18.63],[25.774,-18.665],[25.778,-18.739],[25.814,-18.814],[25.94,-18.922],[25.969,-18.999],[25.947,-19.058],[25.947,-19.104],[25.98,-19.161],[26.012,-19.2],[26.034,-19.244],[26.131,-19.501],[26.156,-19.538],[26.196,-19.56],[26.239,-19.572],[26.293,-19.572],[26.332,-19.606],[26.311,-19.651],[26.386,-19.68],[26.412,-19.72],[26.433,-19.737],[26.509,-19.759],[26.566,-19.801],[26.581,-19.842],[26.613,-19.864],[26.66,-19.876],[26.714,-19.928],[26.732,-19.936],[26.811,-19.947],[26.926,-20.001],[27.027,-20.011],[27.06,-20.028],[27.085,-20.06],[27.11,-20.073],[27.182,-20.082],[27.214,-20.11],[27.265,-20.234],[27.283,-20.352],[27.268,-20.495],[27.304,-20.477],[27.34,-20.473],[27.456,-20.473],[27.535,-20.484],[27.592,-20.473],[27.625,-20.489],[27.664,-20.489],[27.697,-20.509],[27.704,-20.566],[27.682,-20.637],[27.708,-20.717],[27.711,-20.757],[27.693,-20.838],[27.675,-20.867],[27.672,-20.924],[27.679,-21],[27.668,-21.054],[27.675,-21.09],[27.708,-21.134],[27.794,-21.198],[27.848,-21.27],[27.895,-21.324],[27.895,-21.348],[27.92,-21.382],[27.952,-21.449],[27.938,-21.478],[27.956,-21.488],[27.952,-21.51],[27.97,-21.514],[28.003,-21.564],[28.032,-21.578],[28.089,-21.581],[28.165,-21.595],[28.284,-21.596],[28.363,-21.617],[28.442,-21.655],[28.464,-21.661],[28.554,-21.637],[28.629,-21.652],[28.669,-21.681],[28.716,-21.694],[28.86,-21.757],[28.892,-21.765],[28.953,-21.769],[29.04,-21.797],[29.058,-21.829],[29.018,-21.899],[29.014,-21.941],[29.022,-21.983],[29.04,-22.02],[29.072,-22.051],[29.108,-22.069],[29.144,-22.076],[29.238,-22.073],[29.256,-22.088],[29.274,-22.125],[29.349,-22.187],[29.302,-22.191],[29.248,-22.179],[29.223,-22.182],[29.169,-22.214],[29.047,-22.221],[28.982,-22.282],[28.96,-22.311],[28.968,-22.38],[28.932,-22.441],[28.914,-22.454],[28.845,-22.451],[28.816,-22.493],[28.73,-22.513],[28.658,-22.552],[28.622,-22.562],[28.561,-22.562],[28.521,-22.584],[28.46,-22.569],[28.377,-22.576],[28.338,-22.584],[28.302,-22.604],[28.251,-22.655],[28.204,-22.665],[28.165,-22.709],[28.161,-22.76],[28.147,-22.78],[28.125,-22.785],[28.104,-22.817],[28.046,-22.837],[28.053,-22.87],[28.039,-22.912],[28.01,-22.935],[27.949,-22.954],[27.938,-22.964],[27.945,-23.028],[27.931,-23.057],[27.855,-23.096],[27.816,-23.104],[27.823,-23.123],[27.772,-23.125],[27.79,-23.163],[27.772,-23.173],[27.754,-23.221],[27.726,-23.222],[27.697,-23.194],[27.646,-23.228],[27.607,-23.217],[27.6,-23.244],[27.564,-23.298],[27.571,-23.32],[27.549,-23.361],[27.506,-23.379],[27.452,-23.385],[27.427,-23.413],[27.42,-23.391],[27.384,-23.4],[27.362,-23.422],[27.351,-23.391],[27.312,-23.437],[27.279,-23.464],[27.204,-23.493],[27.193,-23.504],[27.207,-23.523],[27.171,-23.516],[27.157,-23.537],[27.128,-23.525],[27.135,-23.57],[27.114,-23.564],[27.078,-23.602],[27.063,-23.604],[27.07,-23.656],[27.038,-23.665],[27.024,-23.643],[27.006,-23.646],[26.966,-23.719],[26.966,-23.754],[26.937,-23.803],[26.941,-23.851],[26.872,-24.116],[26.869,-24.16],[26.851,-24.247],[26.84,-24.266],[26.804,-24.29],[26.714,-24.317],[26.624,-24.399],[26.53,-24.458],[26.505,-24.489],[26.469,-24.572],[26.404,-24.632],[26.325,-24.622],[26.278,-24.629],[26.012,-24.705],[25.965,-24.734],[25.915,-24.732],[25.868,-24.749],[25.879,-24.845],[25.875,-24.886],[25.836,-24.979],[25.836,-25.016],[25.803,-25.065],[25.782,-25.132],[25.695,-25.31],[25.663,-25.44],[25.609,-25.559],[25.587,-25.62],[25.458,-25.711],[25.386,-25.743],[25.177,-25.764],[25.09,-25.743],[25.051,-25.738],[25.015,-25.743],[24.968,-25.762],[24.907,-25.804],[24.828,-25.826],[24.799,-25.83],[24.738,-25.816],[24.666,-25.823],[24.63,-25.816],[24.576,-25.784],[24.457,-25.743],[24.388,-25.759],[24.338,-25.752],[24.298,-25.723],[24.226,-25.649],[24.183,-25.625],[24.129,-25.627],[24.028,-25.652],[24.003,-25.651],[24.01,-25.634],[23.978,-25.617],[23.924,-25.629],[23.892,-25.598],[23.845,-25.57],[23.809,-25.524],[23.769,-25.507],[23.744,-25.47],[23.686,-25.455],[23.668,-25.433],[23.56,-25.357],[23.496,-25.325],[23.46,-25.283],[23.445,-25.277],[23.38,-25.293],[23.319,-25.274],[23.265,-25.264],[23.215,-25.267],[23.168,-25.281],[23.071,-25.326],[23.053,-25.303],[23.031,-25.299],[23.006,-25.311],[22.966,-25.347],[22.956,-25.372],[22.92,-25.391],[22.887,-25.45],[22.844,-25.482],[22.812,-25.575],[22.833,-25.607],[22.808,-25.634],[22.812,-25.678],[22.747,-25.755],[22.74,-25.791],[22.765,-25.826],[22.707,-25.89],[22.722,-25.909],[22.729,-25.944],[22.711,-25.997],[22.66,-26.02],[22.664,-26.051],[22.624,-26.11],[22.592,-26.134],[22.545,-26.208],[22.527,-26.213],[22.484,-26.204],[22.452,-26.21],[22.43,-26.226],[22.394,-26.272],[22.344,-26.318],[22.318,-26.329],[22.257,-26.341],[22.239,-26.367],[22.196,-26.404],[22.146,-26.519],[22.11,-26.573],[22.059,-26.618],[21.998,-26.65],[21.937,-26.664],[21.84,-26.664],[21.807,-26.669],[21.768,-26.689],[21.778,-26.768],[21.764,-26.804],[21.688,-26.855],[21.642,-26.863],[21.584,-26.848],[21.498,-26.846],[21.451,-26.826],[21.382,-26.824],[21.296,-26.844],[21.242,-26.843],[21.152,-26.865],[21.123,-26.865],[20.99,-26.839],[20.95,-26.816],[20.907,-26.801],[20.853,-26.807],[20.781,-26.848],[20.716,-26.875],[20.691,-26.892],[20.677,-26.85],[20.637,-26.817],[20.616,-26.753],[20.608,-26.686],[20.634,-26.595],[20.605,-26.547],[20.605,-26.493],[20.623,-26.427],[20.666,-26.392],[20.695,-26.341],[20.752,-26.275],[20.778,-26.24],[20.796,-26.201],[20.839,-26.147],[20.842,-26.132],[20.803,-26.071],[20.803,-25.98],[20.796,-25.894],[20.767,-25.835],[20.749,-25.818],[20.727,-25.828],[20.738,-25.799],[20.706,-25.715],[20.67,-25.696],[20.662,-25.674],[20.673,-25.654],[20.637,-25.62],[20.673,-25.592],[20.662,-25.565],[20.619,-25.529],[20.626,-25.485],[20.655,-25.468],[20.644,-25.458],[20.616,-25.467],[20.587,-25.404],[20.536,-25.372],[20.529,-25.34],[20.511,-25.313],[20.511,-25.277],[20.486,-25.264],[20.482,-25.23],[20.443,-25.213],[20.436,-25.2],[20.446,-25.168],[20.407,-25.109],[20.364,-25.033],[20.234,-24.936],[20.158,-24.894],[20.119,-24.887],[20.083,-24.852],[20.029,-24.815],[20.011,-24.788],[19.986,-24.769],[19.982,-24.752],[19.982,-23.721],[19.978,-23.548],[19.978,-22],[20.972,-22],[20.986,-21.964],[20.983,-21.865],[20.983,-20.875],[20.979,-20.75],[20.979,-19.751],[20.976,-19.626],[20.976,-18.319],[21.476,-18.3],[21.714,-18.256],[21.796,-18.239],[22.304,-18.147],[22.387,-18.13],[22.894,-18.037],[22.981,-18.02],[23.254,-17.998],[23.294,-18],[23.312,-18.01],[23.316,-18.037],[23.334,-18.044],[23.334,-18.074],[23.359,-18.12],[23.391,-18.153],[23.395,-18.192],[23.431,-18.189],[23.463,-18.226],[23.503,-18.238],[23.528,-18.278],[23.517,-18.293],[23.553,-18.327],[23.56,-18.349],[23.546,-18.369],[23.571,-18.425],[23.578,-18.467],[23.611,-18.478],[23.658,-18.459],[23.679,-18.432],[23.715,-18.418],[23.809,-18.322],[23.827,-18.317],[23.856,-18.28],[23.913,-18.236],[23.917,-18.201],[23.949,-18.177],[23.978,-18.172],[24.021,-18.152],[24.064,-18.114],[24.1,-18.109],[24.136,-18.086],[24.183,-18.03],[24.219,-18.013],[24.259,-18.013],[24.295,-18.027],[24.334,-17.971],[24.367,-17.951],[24.421,-17.956],[24.471,-18.03],[24.507,-18.06],[24.576,-18.05],[24.648,-17.963],[24.698,-17.929],[24.73,-17.892],[24.763,-17.88],[24.82,-17.839],[24.856,-17.834],[24.932,-17.811],[24.954,-17.789],[24.982,-17.821],[25.008,-17.826],[25.047,-17.807],[25.058,-17.827],[25.087,-17.827],[25.119,-17.814],[25.155,-17.782],[25.195,-17.782],[25.26,-17.794]]]}},{"type":"Feature","properties":{"name":"Zimbabwe"},"geometry":{"type":"Polygon","coordinates":[[[25.26,-17.794],[25.317,-17.833],[25.346,-17.843],[25.375,-17.841],[25.422,-17.854],[25.497,-17.854],[25.515,-17.863],[25.53,-17.851],[25.605,-17.836],[25.656,-17.814],[25.681,-17.812],[25.706,-17.829],[25.767,-17.849],[25.803,-17.888],[25.85,-17.907],[25.864,-17.924],[25.846,-17.929],[25.864,-17.971],[25.926,-18],[25.98,-18],[26.034,-17.971],[26.095,-17.959],[26.095,-17.939],[26.16,-17.919],[26.203,-17.887],[26.221,-17.887],[26.239,-17.91],[26.293,-17.919],[26.325,-17.936],[26.361,-17.93],[26.408,-17.939],[26.487,-17.979],[26.57,-18.003],[26.613,-18.042],[26.685,-18.067],[26.71,-18.066],[26.739,-18.04],[26.793,-18.027],[26.887,-17.984],[26.912,-17.991],[26.959,-17.964],[27.006,-17.963],[27.049,-17.944],[27.15,-17.843],[27.146,-17.784],[27.157,-17.77],[27.423,-17.505],[27.524,-17.415],[27.578,-17.363],[27.603,-17.312],[27.625,-17.233],[27.643,-17.199],[27.776,-17.002],[27.816,-16.96],[27.87,-16.929],[28.114,-16.828],[28.212,-16.748],[28.28,-16.706],[28.644,-16.569],[28.734,-16.558],[28.77,-16.515],[28.824,-16.472],[28.831,-16.434],[28.856,-16.389],[28.856,-16.365],[28.838,-16.306],[28.863,-16.232],[28.849,-16.203],[28.852,-16.163],[28.867,-16.122],[28.87,-16.087],[28.86,-16.049],[28.899,-15.995],[28.932,-15.963],[28.971,-15.951],[29.043,-15.946],[29.076,-15.896],[29.101,-15.87],[29.151,-15.848],[29.187,-15.813],[29.407,-15.715],[29.508,-15.703],[29.562,-15.663],[29.587,-15.656],[29.626,-15.664],[29.673,-15.663],[29.731,-15.644],[29.774,-15.637],[29.839,-15.615],[29.882,-15.619],[29.968,-15.641],[30.012,-15.646],[30.131,-15.624],[30.17,-15.632],[30.206,-15.653],[30.257,-15.629],[30.282,-15.632],[30.329,-15.653],[30.357,-15.651],[30.397,-15.636],[30.401,-15.811],[30.401,-15.931],[30.404,-16],[30.858,-15.999],[30.901,-16.007],[30.973,-16.061],[31.013,-16.054],[31.056,-16.017],[31.081,-16.026],[31.113,-15.997],[31.16,-16],[31.261,-16.024],[31.297,-16.041],[31.34,-16.107],[31.362,-16.117],[31.383,-16.149],[31.405,-16.163],[31.466,-16.168],[31.52,-16.196],[31.686,-16.206],[31.74,-16.24],[31.797,-16.304],[31.873,-16.35],[31.887,-16.406],[31.909,-16.429],[32.013,-16.444],[32.211,-16.439],[32.291,-16.451],[32.553,-16.553],[32.672,-16.6],[32.683,-16.61],[32.697,-16.686],[32.73,-16.71],[32.755,-16.698],[32.802,-16.698],[32.863,-16.711],[32.91,-16.708],[32.967,-16.681],[32.935,-16.816],[32.917,-16.848],[32.831,-16.936],[32.831,-16.941],[32.928,-17.11],[32.953,-17.167],[32.967,-17.23],[32.967,-17.267],[32.985,-17.317],[33.021,-17.346],[33.018,-17.377],[32.996,-17.405],[32.953,-17.486],[32.935,-17.498],[32.946,-17.544],[32.967,-17.564],[33.007,-17.581],[33.021,-17.598],[33.021,-17.638],[33.003,-17.675],[33,-17.794],[32.957,-17.817],[32.939,-17.856],[32.939,-17.895],[32.953,-17.941],[32.928,-17.983],[32.942,-17.996],[32.939,-18.047],[32.971,-18.15],[32.975,-18.19],[32.949,-18.241],[32.971,-18.278],[33.036,-18.332],[33.039,-18.363],[33.011,-18.385],[32.985,-18.422],[33.003,-18.447],[32.996,-18.467],[32.87,-18.535],[32.87,-18.574],[32.913,-18.667],[32.921,-18.726],[32.903,-18.775],[32.885,-18.788],[32.816,-18.787],[32.787,-18.792],[32.69,-18.834],[32.697,-18.898],[32.715,-18.92],[32.683,-18.942],[32.69,-19.015],[32.723,-19.026],[32.787,-19.018],[32.82,-19.028],[32.831,-19.058],[32.856,-19.084],[32.863,-19.118],[32.827,-19.285],[32.805,-19.324],[32.769,-19.364],[32.762,-19.464],[32.773,-19.475],[32.827,-19.479],[32.834,-19.519],[32.827,-19.592],[32.831,-19.624],[32.816,-19.653],[32.831,-19.685],[32.895,-19.685],[32.924,-19.654],[32.96,-19.66],[32.964,-19.68],[32.953,-19.719],[32.978,-19.751],[33.032,-19.785],[33.021,-19.827],[33.021,-19.869],[33.003,-19.926],[33,-20.001],[33.007,-20.033],[32.953,-20.031],[32.939,-20.041],[32.928,-20.087],[32.885,-20.104],[32.874,-20.168],[32.856,-20.2],[32.867,-20.22],[32.859,-20.259],[32.845,-20.286],[32.737,-20.414],[32.672,-20.533],[32.647,-20.558],[32.604,-20.565],[32.557,-20.56],[32.514,-20.565],[32.481,-20.603],[32.471,-20.646],[32.471,-20.686],[32.496,-20.897],[32.492,-20.936],[32.467,-20.98],[32.341,-21.134],[32.381,-21.166],[32.373,-21.188],[32.449,-21.314],[32.409,-21.291],[32.219,-21.487],[32.064,-21.65],[31.747,-21.976],[31.592,-22.14],[31.484,-22.248],[31.434,-22.302],[31.29,-22.397],[31.257,-22.358],[31.221,-22.365],[31.189,-22.351],[31.153,-22.316],[31.088,-22.338],[31.038,-22.319],[30.926,-22.295],[30.836,-22.282],[30.804,-22.294],[30.696,-22.302],[30.631,-22.331],[30.602,-22.316],[30.573,-22.317],[30.509,-22.309],[30.469,-22.316],[30.411,-22.338],[30.336,-22.344],[30.3,-22.338],[30.242,-22.295],[30.195,-22.289],[30.134,-22.294],[30.069,-22.257],[30.037,-22.253],[30.015,-22.226],[29.983,-22.218],[29.947,-22.197],[29.896,-22.191],[29.839,-22.172],[29.76,-22.132],[29.691,-22.133],[29.662,-22.127],[29.605,-22.145],[29.551,-22.147],[29.533,-22.172],[29.457,-22.159],[29.378,-22.192],[29.349,-22.187],[29.274,-22.125],[29.256,-22.088],[29.238,-22.073],[29.144,-22.076],[29.108,-22.069],[29.072,-22.051],[29.04,-22.02],[29.022,-21.983],[29.014,-21.941],[29.018,-21.899],[29.058,-21.829],[29.04,-21.797],[28.953,-21.769],[28.892,-21.765],[28.86,-21.757],[28.716,-21.694],[28.669,-21.681],[28.629,-21.652],[28.554,-21.637],[28.464,-21.661],[28.442,-21.655],[28.363,-21.617],[28.284,-21.596],[28.165,-21.595],[28.089,-21.581],[28.032,-21.578],[28.003,-21.564],[27.97,-21.514],[27.952,-21.51],[27.956,-21.488],[27.938,-21.478],[27.952,-21.449],[27.92,-21.382],[27.895,-21.348],[27.895,-21.324],[27.848,-21.27],[27.794,-21.198],[27.708,-21.134],[27.675,-21.09],[27.668,-21.054],[27.679,-21],[27.672,-20.924],[27.675,-20.867],[27.693,-20.838],[27.711,-20.757],[27.708,-20.717],[27.682,-20.637],[27.704,-20.566],[27.697,-20.509],[27.664,-20.489],[27.625,-20.489],[27.592,-20.473],[27.535,-20.484],[27.456,-20.473],[27.34,-20.473],[27.304,-20.477],[27.268,-20.495],[27.283,-20.352],[27.265,-20.234],[27.214,-20.11],[27.182,-20.082],[27.11,-20.073],[27.085,-20.06],[27.06,-20.028],[27.027,-20.011],[26.926,-20.001],[26.811,-19.947],[26.732,-19.936],[26.714,-19.928],[26.66,-19.876],[26.613,-19.864],[26.581,-19.842],[26.566,-19.801],[26.509,-19.759],[26.433,-19.737],[26.412,-19.72],[26.386,-19.68],[26.311,-19.651],[26.332,-19.606],[26.293,-19.572],[26.239,-19.572],[26.196,-19.56],[26.156,-19.538],[26.131,-19.501],[26.034,-19.244],[26.012,-19.2],[25.98,-19.161],[25.947,-19.104],[25.947,-19.058],[25.969,-18.999],[25.94,-18.922],[25.814,-18.814],[25.778,-18.739],[25.774,-18.665],[25.764,-18.63],[25.699,-18.591],[25.67,-18.565],[25.623,-18.501],[25.573,-18.466],[25.508,-18.4],[25.49,-18.366],[25.483,-18.324],[25.44,-18.253],[25.389,-18.14],[25.324,-18.096],[25.296,-18.069],[25.256,-18.001],[25.22,-17.908],[25.22,-17.88],[25.26,-17.794]]]}},{"type":"Feature","properties":{"name":"Mozambique"},"geometry":{"type":"MultiPolygon","coordinates":[[[[32.114,-26.839],[32.118,-26.583],[32.107,-26.5],[32.06,-26.416],[32.039,-26.284],[32.046,-26.255],[32.078,-26.176],[32.082,-26.149],[32.057,-26.041],[32.071,-26.01],[32.003,-25.995],[31.949,-25.958],[31.909,-25.843],[31.913,-25.786],[31.956,-25.684],[31.992,-25.651],[31.995,-25.615],[31.988,-25.553],[31.97,-25.51],[31.967,-25.446],[31.988,-25.372],[31.988,-25.156],[31.985,-24.997],[31.985,-24.57],[31.992,-24.501],[31.988,-24.423],[31.963,-24.347],[31.869,-24.163],[31.862,-24.121],[31.851,-23.93],[31.754,-23.857],[31.74,-23.837],[31.7,-23.749],[31.661,-23.624],[31.643,-23.587],[31.545,-23.493],[31.527,-23.457],[31.52,-23.415],[31.542,-23.187],[31.538,-23.157],[31.466,-22.959],[31.376,-22.692],[31.322,-22.544],[31.279,-22.415],[31.29,-22.397],[31.434,-22.302],[31.484,-22.248],[31.592,-22.14],[31.747,-21.976],[32.064,-21.65],[32.219,-21.487],[32.409,-21.291],[32.449,-21.314],[32.373,-21.188],[32.381,-21.166],[32.341,-21.134],[32.467,-20.98],[32.492,-20.936],[32.496,-20.897],[32.471,-20.686],[32.471,-20.646],[32.481,-20.603],[32.514,-20.565],[32.557,-20.56],[32.604,-20.565],[32.647,-20.558],[32.672,-20.533],[32.737,-20.414],[32.845,-20.286],[32.859,-20.259],[32.867,-20.22],[32.856,-20.2],[32.874,-20.168],[32.885,-20.104],[32.928,-20.087],[32.939,-20.041],[32.953,-20.031],[33.007,-20.033],[33,-20.001],[33.003,-19.926],[33.021,-19.869],[33.021,-19.827],[33.032,-19.785],[32.978,-19.751],[32.953,-19.719],[32.964,-19.68],[32.96,-19.66],[32.924,-19.654],[32.895,-19.685],[32.831,-19.685],[32.816,-19.653],[32.831,-19.624],[32.827,-19.592],[32.834,-19.519],[32.827,-19.479],[32.773,-19.475],[32.762,-19.464],[32.769,-19.364],[32.805,-19.324],[32.827,-19.285],[32.863,-19.118],[32.856,-19.084],[32.831,-19.058],[32.82,-19.028],[32.787,-19.018],[32.723,-19.026],[32.69,-19.015],[32.683,-18.942],[32.715,-18.92],[32.697,-18.898],[32.69,-18.834],[32.787,-18.792],[32.816,-18.787],[32.885,-18.788],[32.903,-18.775],[32.921,-18.726],[32.913,-18.667],[32.87,-18.574],[32.87,-18.535],[32.996,-18.467],[33.003,-18.447],[32.985,-18.422],[33.011,-18.385],[33.039,-18.363],[33.036,-18.332],[32.971,-18.278],[32.949,-18.241],[32.975,-18.19],[32.971,-18.15],[32.939,-18.047],[32.942,-17.996],[32.928,-17.983],[32.953,-17.941],[32.939,-17.895],[32.939,-17.856],[32.957,-17.817],[33,-17.794],[33.003,-17.675],[33.021,-17.638],[33.021,-17.598],[33.007,-17.581],[32.967,-17.564],[32.946,-17.544],[32.935,-17.498],[32.953,-17.486],[32.996,-17.405],[33.018,-17.377],[33.021,-17.346],[32.985,-17.317],[32.967,-17.267],[32.967,-17.23],[32.953,-17.167],[32.928,-17.11],[32.831,-16.941],[32.831,-16.936],[32.917,-16.848],[32.935,-16.816],[32.967,-16.681],[32.91,-16.708],[32.863,-16.711],[32.802,-16.698],[32.755,-16.698],[32.73,-16.71],[32.697,-16.686],[32.683,-16.61],[32.672,-16.6],[32.553,-16.553],[32.291,-16.451],[32.211,-16.439],[32.013,-16.444],[31.909,-16.429],[31.887,-16.406],[31.873,-16.35],[31.797,-16.304],[31.74,-16.24],[31.686,-16.206],[31.52,-16.196],[31.466,-16.168],[31.405,-16.163],[31.383,-16.149],[31.362,-16.117],[31.34,-16.107],[31.297,-16.041],[31.261,-16.024],[31.16,-16],[31.113,-15.997],[31.081,-16.026],[31.056,-16.017],[31.013,-16.054],[30.973,-16.061],[30.901,-16.007],[30.858,-15.999],[30.404,-16],[30.401,-15.931],[30.401,-15.811],[30.397,-15.636],[30.411,-15.631],[30.397,-15.59],[30.365,-15.548],[30.393,-15.48],[30.372,-15.44],[30.368,-15.374],[30.357,-15.335],[30.336,-15.305],[30.289,-15.279],[30.264,-15.232],[30.224,-15.107],[30.221,-15.018],[30.213,-14.982],[30.318,-14.967],[30.487,-14.886],[30.678,-14.818],[30.815,-14.768],[31.056,-14.714],[31.074,-14.714],[31.412,-14.634],[31.495,-14.602],[31.657,-14.52],[31.934,-14.432],[32.035,-14.398],[32.111,-14.364],[32.226,-14.339],[32.579,-14.222],[33.201,-14.015],[33.259,-14.043],[33.281,-14.06],[33.291,-14.089],[33.291,-14.156],[33.324,-14.207],[33.349,-14.219],[33.389,-14.281],[33.439,-14.381],[33.457,-14.405],[33.525,-14.444],[33.558,-14.491],[33.597,-14.511],[33.633,-14.592],[33.662,-14.607],[33.673,-14.601],[33.677,-14.548],[33.698,-14.496],[33.72,-14.489],[33.774,-14.53],[33.803,-14.533],[33.831,-14.523],[33.889,-14.487],[33.947,-14.481],[34.051,-14.496],[34.076,-14.455],[34.109,-14.442],[34.184,-14.44],[34.281,-14.405],[34.314,-14.405],[34.343,-14.388],[34.371,-14.401],[34.393,-14.432],[34.425,-14.498],[34.501,-14.575],[34.519,-14.607],[34.519,-14.641],[34.505,-14.7],[34.544,-14.796],[34.548,-14.901],[34.566,-14.953],[34.584,-14.984],[34.577,-15.016],[34.548,-15.058],[34.559,-15.095],[34.548,-15.124],[34.569,-15.271],[34.566,-15.298],[34.548,-15.323],[34.497,-15.362],[34.487,-15.401],[34.411,-15.482],[34.418,-15.575],[34.404,-15.647],[34.343,-15.73],[34.292,-15.75],[34.245,-15.794],[34.231,-15.853],[34.235,-15.891],[34.256,-15.928],[34.303,-15.951],[34.389,-16.038],[34.404,-16.06],[34.407,-16.088],[34.389,-16.152],[34.386,-16.186],[34.425,-16.274],[34.447,-16.293],[34.526,-16.301],[34.548,-16.323],[34.577,-16.392],[34.598,-16.419],[34.638,-16.451],[34.656,-16.49],[34.731,-16.529],[34.775,-16.59],[34.829,-16.642],[34.843,-16.679],[34.893,-16.706],[34.901,-16.733],[34.958,-16.769],[35.005,-16.814],[35.034,-16.819],[35.095,-16.818],[35.117,-16.833],[35.127,-16.865],[35.124,-16.932],[35.113,-16.96],[35.045,-17.005],[35.037,-17.035],[35.07,-17.084],[35.066,-17.11],[35.081,-17.123],[35.135,-17.132],[35.235,-17.135],[35.293,-17.13],[35.307,-17.088],[35.297,-17.03],[35.315,-16.981],[35.271,-16.951],[35.286,-16.931],[35.286,-16.872],[35.311,-16.85],[35.286,-16.787],[35.279,-16.701],[35.235,-16.662],[35.225,-16.642],[35.174,-16.625],[35.131,-16.537],[35.214,-16.485],[35.235,-16.453],[35.232,-16.412],[35.268,-16.357],[35.253,-16.328],[35.261,-16.272],[35.279,-16.233],[35.304,-16.201],[35.376,-16.141],[35.415,-16.124],[35.455,-16.129],[35.48,-16.157],[35.516,-16.171],[35.531,-16.141],[35.552,-16.139],[35.649,-16.11],[35.696,-16.107],[35.772,-16.06],[35.786,-16.043],[35.797,-16.005],[35.79,-15.958],[35.808,-15.896],[35.819,-15.752],[35.822,-15.663],[35.833,-15.538],[35.84,-15.418],[35.811,-15.305],[35.783,-15.171],[35.79,-15.148],[35.905,-14.888],[35.862,-14.877],[35.855,-14.668],[35.837,-14.636],[35.786,-14.587],[35.523,-14.263],[35.455,-14.136],[35.084,-13.704],[34.893,-13.535],[34.865,-13.517],[34.796,-13.498],[34.667,-13.501],[34.641,-13.493],[34.613,-13.435],[34.577,-13.398],[34.544,-13.326],[34.548,-13.159],[34.523,-12.939],[34.508,-12.799],[34.494,-12.687],[34.382,-12.291],[34.353,-12.199],[34.361,-12.154],[34.379,-12.103],[34.562,-11.831],[34.605,-11.733],[34.613,-11.693],[34.605,-11.592],[34.616,-11.578],[34.652,-11.57],[34.965,-11.573],[35.383,-11.578],[35.423,-11.576],[35.441,-11.592],[35.466,-11.593],[35.495,-11.581],[35.531,-11.613],[35.534,-11.595],[35.577,-11.605],[35.603,-11.592],[35.657,-11.578],[35.671,-11.551],[35.703,-11.517],[35.696,-11.495],[35.714,-11.483],[35.765,-11.475],[35.811,-11.423],[35.826,-11.414],[35.869,-11.421],[35.901,-11.434],[35.941,-11.434],[35.97,-11.462],[35.963,-11.483],[35.988,-11.512],[36.024,-11.505],[36.081,-11.537],[36.121,-11.551],[36.168,-11.578],[36.182,-11.64],[36.179,-11.676],[36.2,-11.701],[36.24,-11.695],[36.294,-11.708],[36.362,-11.693],[36.377,-11.681],[36.495,-11.681],[36.51,-11.71],[36.564,-11.732],[36.668,-11.713],[36.69,-11.695],[36.747,-11.666],[36.819,-11.573],[36.866,-11.575],[36.906,-11.593],[36.999,-11.585],[37.032,-11.565],[37.071,-11.629],[37.107,-11.657],[37.143,-11.674],[37.226,-11.695],[37.305,-11.695],[37.331,-11.681],[37.37,-11.705],[37.428,-11.723],[37.471,-11.72],[37.503,-11.673],[37.572,-11.644],[37.626,-11.64],[37.665,-11.625],[37.712,-11.59],[37.784,-11.559],[37.817,-11.534],[37.824,-11.507],[37.813,-11.482],[37.842,-11.418],[37.874,-11.32],[37.939,-11.284],[38.004,-11.276],[38.015,-11.266],[38.115,-11.249],[38.155,-11.281],[38.209,-11.271],[38.256,-11.277],[38.292,-11.301],[38.349,-11.359],[38.382,-11.377],[38.461,-11.396],[38.493,-11.413],[38.519,-11.384],[38.616,-11.318],[38.655,-11.276],[38.706,-11.259],[38.76,-11.264],[38.817,-11.217],[38.853,-11.203],[38.897,-11.168],[38.929,-11.159],[39.062,-11.161],[39.127,-11.139],[39.149,-11.144],[39.21,-11.174],[39.239,-11.174],[39.285,-11.154],[39.483,-10.999],[39.516,-10.985],[39.591,-10.979],[39.761,-10.943],[39.786,-10.933],[39.887,-10.864],[40.009,-10.811],[40.131,-10.715],[40.16,-10.705],[40.25,-10.61],[40.29,-10.583],[40.355,-10.561],[40.391,-10.534],[40.437,-10.475],[40.455,-10.469],[40.484,-10.501],[40.509,-10.477],[40.531,-10.509],[40.499,-10.55],[40.506,-10.567],[40.545,-10.577],[40.567,-10.6],[40.571,-10.634],[40.592,-10.658],[40.646,-10.67],[40.653,-10.686],[40.603,-10.688],[40.571,-10.697],[40.484,-10.762],[40.491,-10.796],[40.513,-10.769],[40.531,-10.786],[40.603,-10.82],[40.621,-10.84],[40.603,-10.86],[40.545,-10.886],[40.527,-10.903],[40.495,-10.955],[40.506,-10.992],[40.499,-11.028],[40.517,-11.034],[40.542,-11.004],[40.567,-11.014],[40.567,-11.043],[40.538,-11.095],[40.499,-11.139],[40.506,-11.188],[40.495,-11.205],[40.427,-11.252],[40.398,-11.311],[40.347,-11.316],[40.376,-11.359],[40.383,-11.338],[40.437,-11.392],[40.466,-11.386],[40.47,-11.418],[40.459,-11.489],[40.423,-11.563],[40.459,-11.605],[40.427,-11.651],[40.441,-11.676],[40.448,-11.728],[40.473,-11.757],[40.473,-11.806],[40.491,-11.84],[40.52,-11.84],[40.491,-11.867],[40.491,-11.926],[40.538,-11.997],[40.52,-12.022],[40.499,-12.127],[40.527,-12.188],[40.517,-12.225],[40.491,-12.25],[40.463,-12.24],[40.452,-12.264],[40.477,-12.259],[40.499,-12.274],[40.52,-12.326],[40.506,-12.365],[40.517,-12.389],[40.56,-12.387],[40.545,-12.412],[40.52,-12.417],[40.481,-12.485],[40.477,-12.502],[40.502,-12.522],[40.563,-12.53],[40.563,-12.613],[40.614,-12.637],[40.603,-12.659],[40.574,-12.64],[40.567,-12.662],[40.578,-12.706],[40.61,-12.703],[40.628,-12.743],[40.643,-12.747],[40.643,-12.777],[40.607,-12.799],[40.567,-12.777],[40.574,-12.806],[40.527,-12.819],[40.556,-12.846],[40.535,-12.902],[40.52,-12.91],[40.509,-12.887],[40.484,-12.882],[40.434,-12.91],[40.412,-12.942],[40.419,-12.971],[40.47,-13.017],[40.499,-13.017],[40.513,-13],[40.495,-12.971],[40.499,-12.947],[40.56,-12.963],[40.589,-12.958],[40.596,-12.976],[40.56,-13.099],[40.574,-13.15],[40.563,-13.263],[40.535,-13.285],[40.531,-13.31],[40.567,-13.285],[40.567,-13.366],[40.589,-13.361],[40.585,-13.383],[40.553,-13.415],[40.545,-13.474],[40.527,-13.51],[40.574,-13.559],[40.596,-13.565],[40.585,-13.587],[40.549,-13.616],[40.542,-13.658],[40.571,-13.716],[40.592,-13.853],[40.607,-13.901],[40.635,-13.935],[40.65,-14.011],[40.646,-14.059],[40.596,-14.086],[40.617,-14.101],[40.621,-14.128],[40.538,-14.165],[40.56,-14.202],[40.553,-14.231],[40.578,-14.207],[40.596,-14.214],[40.589,-14.234],[40.603,-14.244],[40.581,-14.258],[40.603,-14.263],[40.621,-14.251],[40.621,-14.221],[40.646,-14.202],[40.697,-14.182],[40.722,-14.205],[40.729,-14.261],[40.747,-14.271],[40.729,-14.303],[40.733,-14.341],[40.686,-14.368],[40.635,-14.341],[40.657,-14.449],[40.628,-14.45],[40.643,-14.471],[40.621,-14.491],[40.635,-14.504],[40.628,-14.567],[40.664,-14.525],[40.693,-14.44],[40.761,-14.403],[40.801,-14.411],[40.83,-14.435],[40.844,-14.464],[40.833,-14.494],[40.772,-14.514],[40.761,-14.535],[40.787,-14.54],[40.815,-14.518],[40.83,-14.525],[40.833,-14.557],[40.812,-14.624],[40.844,-14.668],[40.848,-14.705],[40.833,-14.764],[40.844,-14.793],[40.787,-14.822],[40.725,-14.888],[40.675,-14.901],[40.664,-14.896],[40.643,-14.854],[40.653,-14.908],[40.686,-14.925],[40.747,-14.921],[40.769,-14.96],[40.772,-14.997],[40.751,-14.984],[40.725,-14.991],[40.671,-14.977],[40.661,-14.996],[40.711,-15.073],[40.65,-15.087],[40.621,-15.099],[40.603,-15.127],[40.549,-15.117],[40.527,-15.131],[40.513,-15.181],[40.567,-15.193],[40.581,-15.203],[40.589,-15.173],[40.61,-15.161],[40.661,-15.18],[40.682,-15.234],[40.679,-15.261],[40.657,-15.271],[40.668,-15.3],[40.628,-15.338],[40.628,-15.362],[40.585,-15.416],[40.589,-15.433],[40.574,-15.468],[40.589,-15.477],[40.574,-15.506],[40.535,-15.531],[40.499,-15.526],[40.481,-15.57],[40.441,-15.597],[40.365,-15.715],[40.164,-15.916],[40.121,-15.94],[40.11,-15.972],[40.077,-15.982],[40.059,-15.999],[40.074,-16.009],[40.128,-15.963],[40.135,-15.987],[40.11,-16.039],[40.106,-16.065],[40.059,-16.108],[40.02,-16.184],[39.991,-16.222],[39.959,-16.238],[39.894,-16.24],[39.815,-16.277],[39.782,-16.303],[39.8,-16.32],[39.8,-16.369],[39.807,-16.389],[39.854,-16.429],[39.793,-16.463],[39.786,-16.436],[39.746,-16.443],[39.764,-16.463],[39.717,-16.492],[39.721,-16.507],[39.699,-16.532],[39.638,-16.568],[39.609,-16.591],[39.566,-16.605],[39.534,-16.635],[39.357,-16.723],[39.203,-16.818],[39.163,-16.868],[39.131,-16.868],[39.131,-16.889],[39.098,-16.922],[39.123,-16.917],[39.123,-16.938],[39.105,-16.971],[39.073,-16.992],[38.972,-16.997],[38.911,-17.034],[38.875,-17.046],[38.717,-17.059],[38.681,-17.03],[38.663,-17.025],[38.684,-17.054],[38.666,-17.076],[38.594,-17.095],[38.601,-17.076],[38.555,-17.122],[38.511,-17.105],[38.504,-17.135],[38.223,-17.243],[38.187,-17.279],[38.155,-17.287],[38.137,-17.263],[38.137,-17.196],[38.115,-17.203],[38.079,-17.191],[38.119,-17.235],[38.13,-17.257],[38.108,-17.274],[38.126,-17.287],[38.105,-17.304],[38.04,-17.328],[37.91,-17.355],[37.853,-17.383],[37.723,-17.468],[37.691,-17.468],[37.615,-17.523],[37.579,-17.518],[37.557,-17.545],[37.428,-17.618],[37.399,-17.645],[37.37,-17.659],[37.359,-17.65],[37.345,-17.674],[37.284,-17.691],[37.269,-17.721],[37.212,-17.745],[37.19,-17.738],[37.187,-17.775],[37.158,-17.811],[37.086,-17.87],[37.014,-17.986],[36.985,-18.013],[36.953,-17.969],[36.917,-17.946],[36.909,-17.903],[36.888,-17.881],[36.859,-17.871],[36.834,-17.878],[36.819,-17.903],[36.852,-17.883],[36.873,-17.898],[36.888,-17.932],[36.899,-18.001],[36.906,-18.015],[36.942,-18.022],[36.978,-18.047],[36.935,-18.12],[36.906,-18.145],[36.888,-18.189],[36.827,-18.177],[36.801,-18.201],[36.787,-18.233],[36.848,-18.197],[36.837,-18.219],[36.765,-18.3],[36.726,-18.332],[36.632,-18.437],[36.585,-18.479],[36.553,-18.486],[36.539,-18.54],[36.51,-18.527],[36.517,-18.554],[36.474,-18.557],[36.481,-18.577],[36.456,-18.609],[36.402,-18.711],[36.387,-18.69],[36.373,-18.741],[36.402,-18.739],[36.416,-18.775],[36.409,-18.785],[36.359,-18.803],[36.294,-18.78],[36.272,-18.758],[36.24,-18.694],[36.236,-18.726],[36.265,-18.83],[36.251,-18.863],[36.269,-18.891],[36.243,-18.883],[36.146,-18.9],[36.132,-18.886],[36.132,-18.803],[36.114,-18.802],[36.078,-18.837],[36.031,-18.906],[36.009,-18.922],[35.977,-18.925],[35.981,-18.893],[35.955,-18.903],[35.948,-18.937],[35.93,-18.966],[35.909,-18.971],[35.873,-18.944],[35.855,-18.952],[35.851,-18.979],[35.873,-18.972],[35.869,-18.989],[35.725,-19.082],[35.689,-19.123],[35.675,-19.119],[35.642,-19.17],[35.667,-19.17],[35.613,-19.205],[35.567,-19.253],[35.585,-19.253],[35.534,-19.315],[35.505,-19.325],[35.495,-19.352],[35.441,-19.418],[35.34,-19.521],[35.221,-19.611],[35.127,-19.705],[35.066,-19.725],[35.012,-19.779],[34.983,-19.801],[34.973,-19.791],[34.933,-19.83],[34.879,-19.864],[34.85,-19.852],[34.832,-19.83],[34.821,-19.786],[34.764,-19.741],[34.706,-19.715],[34.659,-19.651],[34.641,-19.644],[34.627,-19.595],[34.569,-19.575],[34.555,-19.582],[34.548,-19.622],[34.584,-19.602],[34.623,-19.624],[34.638,-19.67],[34.692,-19.742],[34.735,-19.757],[34.778,-19.815],[34.775,-19.842],[34.735,-19.888],[34.71,-19.884],[34.713,-19.901],[34.742,-19.891],[34.764,-19.903],[34.757,-19.948],[34.764,-20.007],[34.749,-20.036],[34.757,-20.083],[34.778,-20.144],[34.757,-20.18],[34.706,-20.158],[34.656,-20.171],[34.67,-20.188],[34.742,-20.227],[34.721,-20.267],[34.706,-20.311],[34.681,-20.347],[34.703,-20.362],[34.67,-20.389],[34.641,-20.376],[34.663,-20.428],[34.71,-20.445],[34.713,-20.497],[34.667,-20.541],[34.724,-20.519],[34.739,-20.524],[34.749,-20.56],[34.764,-20.549],[34.775,-20.57],[34.821,-20.6],[34.839,-20.625],[34.85,-20.671],[34.879,-20.651],[34.893,-20.674],[34.868,-20.695],[34.872,-20.713],[34.908,-20.693],[34.955,-20.696],[34.994,-20.73],[34.998,-20.781],[35.023,-20.782],[35.005,-20.815],[35.009,-20.843],[35.052,-20.884],[35.037,-20.938],[35.081,-20.914],[35.109,-20.933],[35.109,-20.965],[35.12,-20.967],[35.099,-21.009],[35.077,-21],[35.066,-21.017],[35.084,-21.027],[35.081,-21.085],[35.048,-21.097],[35.027,-21.085],[35.016,-21.112],[35.059,-21.142],[35.052,-21.173],[35.059,-21.198],[35.088,-21.227],[35.048,-21.254],[35.073,-21.269],[35.073,-21.323],[35.099,-21.297],[35.127,-21.179],[35.12,-21.26],[35.113,-21.289],[35.12,-21.377],[35.153,-21.455],[35.214,-21.551],[35.239,-21.576],[35.271,-21.644],[35.275,-21.688],[35.268,-21.774],[35.279,-21.816],[35.307,-21.878],[35.336,-22.089],[35.307,-22.346],[35.311,-22.414],[35.361,-22.441],[35.394,-22.488],[35.401,-22.478],[35.397,-22.434],[35.43,-22.405],[35.405,-22.37],[35.39,-22.321],[35.39,-22.272],[35.415,-22.206],[35.426,-22.236],[35.448,-22.226],[35.419,-22.167],[35.444,-22.133],[35.441,-22.12],[35.477,-22.091],[35.498,-22.096],[35.498,-22.142],[35.516,-22.311],[35.527,-22.294],[35.534,-22.219],[35.552,-22.179],[35.538,-22.302],[35.545,-22.388],[35.541,-22.41],[35.491,-22.566],[35.491,-22.691],[35.52,-22.908],[35.538,-22.947],[35.552,-22.92],[35.606,-22.915],[35.603,-22.944],[35.563,-23.013],[35.541,-23.042],[35.505,-23.131],[35.484,-23.162],[35.477,-23.217],[35.491,-23.275],[35.484,-23.317],[35.423,-23.481],[35.408,-23.611],[35.408,-23.697],[35.401,-23.739],[35.379,-23.727],[35.383,-23.678],[35.34,-23.677],[35.361,-23.694],[35.369,-23.727],[35.354,-23.786],[35.354,-23.852],[35.34,-23.893],[35.347,-23.923],[35.34,-23.964],[35.387,-23.913],[35.369,-23.859],[35.394,-23.842],[35.437,-23.873],[35.473,-23.871],[35.48,-23.802],[35.477,-23.783],[35.516,-23.791],[35.527,-23.803],[35.531,-23.847],[35.545,-23.862],[35.487,-24.036],[35.484,-24.07],[35.498,-24.101],[35.477,-24.128],[35.459,-24.166],[35.304,-24.376],[35.192,-24.489],[35.181,-24.531],[35.106,-24.599],[34.811,-24.742],[34.649,-24.813],[34.479,-24.852],[34.35,-24.903],[34.325,-24.909],[34.213,-24.953],[34.155,-24.962],[33.932,-25.036],[33.731,-25.105],[33.587,-25.174],[33.464,-25.213],[33.317,-25.288],[33.277,-25.296],[33.331,-25.249],[33.277,-25.271],[33.259,-25.288],[33.216,-25.298],[33.227,-25.331],[33.155,-25.365],[32.874,-25.544],[32.845,-25.573],[32.791,-25.64],[32.769,-25.681],[32.751,-25.745],[32.737,-25.767],[32.744,-25.818],[32.73,-25.804],[32.705,-25.825],[32.694,-25.875],[32.625,-25.944],[32.593,-25.97],[32.517,-25.949],[32.485,-25.965],[32.481,-26.004],[32.499,-26.005],[32.503,-25.971],[32.539,-25.975],[32.564,-26.01],[32.597,-26.022],[32.622,-26.064],[32.651,-26.093],[32.679,-26.188],[32.697,-26.174],[32.723,-26.179],[32.762,-26.201],[32.813,-26.269],[32.841,-26.289],[32.881,-26.277],[32.87,-26.245],[32.874,-26.193],[32.903,-26.103],[32.953,-26.08],[32.957,-26.105],[32.928,-26.265],[32.917,-26.544],[32.906,-26.62],[32.892,-26.654],[32.899,-26.696],[32.892,-26.784],[32.881,-26.822],[32.892,-26.846],[32.737,-26.85],[32.471,-26.858],[32.352,-26.86],[32.222,-26.841],[32.143,-26.846],[32.114,-26.839]],[[34.695,-12],[34.681,-12.009],[34.656,-12.076],[34.67,-12.118],[34.713,-12.12],[34.749,-12.09],[34.764,-12.041],[34.753,-12.02],[34.717,-12.002],[34.695,-12]],[[34.562,-11.978],[34.541,-11.995],[34.544,-12.012],[34.595,-12.071],[34.613,-12.073],[34.631,-12.053],[34.641,-12.017],[34.627,-11.987],[34.598,-11.97],[34.562,-11.978]]],[[[32.906,-26.058],[32.895,-26.029],[32.917,-26.002],[32.982,-25.97],[32.975,-26.01],[32.949,-26.054],[32.928,-26.029],[32.913,-26.031],[32.906,-26.058]]],[[[35.469,-21.549],[35.491,-21.53],[35.498,-21.569],[35.491,-21.642],[35.455,-21.782],[35.433,-21.782],[35.426,-21.748],[35.437,-21.672],[35.469,-21.549]]],[[[39.908,-16.276],[39.944,-16.279],[39.941,-16.323],[39.915,-16.348],[39.905,-16.409],[39.879,-16.417],[39.833,-16.39],[39.818,-16.357],[39.822,-16.318],[39.833,-16.299],[39.861,-16.286],[39.908,-16.276]]]]}},{"type":"Feature","properties":{"name":"Eswatini"},"geometry":{"type":"Polygon","coordinates":[[[31.949,-25.958],[32.003,-25.995],[32.071,-26.01],[32.057,-26.041],[32.082,-26.149],[32.078,-26.176],[32.046,-26.255],[32.039,-26.284],[32.06,-26.416],[32.107,-26.5],[32.118,-26.583],[32.114,-26.839],[32.075,-26.811],[31.992,-26.809],[31.992,-26.838],[31.941,-27.101],[31.949,-27.255],[31.967,-27.292],[31.967,-27.316],[31.88,-27.316],[31.527,-27.31],[31.459,-27.299],[31.358,-27.267],[31.157,-27.206],[31.128,-27.182],[31.077,-27.118],[30.977,-27.035],[30.948,-26.976],[30.962,-26.912],[30.944,-26.877],[30.901,-26.831],[30.879,-26.772],[30.854,-26.797],[30.804,-26.809],[30.786,-26.716],[30.786,-26.579],[30.782,-26.473],[30.804,-26.397],[30.969,-26.21],[31.038,-26.1],[31.092,-25.983],[31.106,-25.931],[31.121,-25.911],[31.308,-25.757],[31.373,-25.737],[31.427,-25.743],[31.639,-25.867],[31.833,-25.982],[31.862,-25.99],[31.891,-25.983],[31.949,-25.958]]]}},{"type":"Feature","properties":{"name":"Lesotho"},"geometry":{"type":"Polygon","coordinates":[[[28.982,-28.91],[28.996,-28.908],[29.05,-28.933],[29.054,-28.965],[29.126,-28.992],[29.209,-29.068],[29.241,-29.078],[29.281,-29.078],[29.313,-29.09],[29.317,-29.148],[29.356,-29.183],[29.374,-29.235],[29.414,-29.29],[29.414,-29.318],[29.436,-29.342],[29.414,-29.381],[29.414,-29.411],[29.389,-29.438],[29.302,-29.467],[29.284,-29.485],[29.274,-29.533],[29.295,-29.571],[29.281,-29.582],[29.266,-29.626],[29.191,-29.647],[29.144,-29.691],[29.115,-29.75],[29.104,-29.825],[29.137,-29.859],[29.137,-29.882],[29.151,-29.911],[29.094,-29.936],[28.975,-30],[28.86,-30.066],[28.795,-30.09],[28.73,-30.102],[28.64,-30.132],[28.604,-30.132],[28.557,-30.115],[28.525,-30.117],[28.456,-30.147],[28.41,-30.141],[28.363,-30.159],[28.338,-30.201],[28.284,-30.247],[28.255,-30.25],[28.215,-30.267],[28.197,-30.301],[28.237,-30.33],[28.237,-30.352],[28.219,-30.387],[28.132,-30.446],[28.125,-30.458],[28.143,-30.492],[28.125,-30.547],[28.089,-30.578],[28.075,-30.607],[28.078,-30.659],[28.053,-30.65],[27.938,-30.64],[27.895,-30.627],[27.87,-30.607],[27.819,-30.615],[27.744,-30.6],[27.715,-30.583],[27.661,-30.531],[27.6,-30.49],[27.585,-30.455],[27.564,-30.426],[27.535,-30.404],[27.531,-30.382],[27.492,-30.367],[27.466,-30.341],[27.459,-30.316],[27.416,-30.318],[27.366,-30.311],[27.369,-30.296],[27.344,-30.242],[27.344,-30.213],[27.366,-30.166],[27.38,-30.152],[27.373,-30.135],[27.312,-30.132],[27.294,-30.102],[27.279,-30.053],[27.265,-30.032],[27.218,-29.999],[27.2,-29.978],[27.081,-29.735],[27.052,-29.696],[27.002,-29.666],[27.024,-29.615],[27.042,-29.627],[27.056,-29.604],[27.092,-29.612],[27.128,-29.578],[27.243,-29.55],[27.297,-29.524],[27.315,-29.487],[27.351,-29.48],[27.366,-29.447],[27.409,-29.408],[27.42,-29.384],[27.405,-29.364],[27.438,-29.344],[27.452,-29.291],[27.528,-29.261],[27.52,-29.217],[27.556,-29.195],[27.614,-29.134],[27.636,-29.097],[27.632,-29.073],[27.664,-29.065],[27.639,-29.035],[27.668,-29.026],[27.7,-28.991],[27.715,-28.987],[27.718,-28.947],[27.754,-28.925],[27.747,-28.908],[27.862,-28.915],[27.888,-28.905],[27.902,-28.874],[27.927,-28.854],[27.945,-28.856],[27.978,-28.881],[28.014,-28.879],[28.017,-28.857],[28.1,-28.771],[28.154,-28.702],[28.23,-28.7],[28.273,-28.71],[28.316,-28.7],[28.338,-28.685],[28.363,-28.644],[28.402,-28.619],[28.561,-28.607],[28.618,-28.572],[28.654,-28.584],[28.676,-28.614],[28.69,-28.675],[28.701,-28.688],[28.744,-28.69],[28.759,-28.7],[28.788,-28.749],[28.845,-28.764],[28.874,-28.783],[28.924,-28.859],[28.982,-28.91]]]}}]};

  // Combined region used for national-view rendering: the 9 SA provinces plus the 6 neighbor
  // countries, each feature tagged with kind:'province' or kind:'country' so styling (and any
  // other per-kind logic) can tell them apart without re-deriving it from the feature name.
  const SOUTHERN_AFRICA_GEOJSON = {
    type: 'FeatureCollection',
    features: [
      ...SA_PROVINCES_GEOJSON.features.map(f => ({ ...f, properties: { ...f.properties, kind: 'province' } })),
      ...NEIGHBOR_COUNTRIES_GEOJSON.features.map(f => ({ ...f, properties: { ...f.properties, kind: 'country' } })),
    ],
  };
  function pointInRing(x, y, ring){
    let inside = false;
    for(let i=0, j=ring.length-1; i<ring.length; j=i++){
      const xi=ring[i][0], yi=ring[i][1], xj=ring[j][0], yj=ring[j][1];
      if(((yi>y) !== (yj>y)) && (x < (xj-xi)*(y-yi)/(yj-yi)+xi)) inside = !inside;
    }
    return inside;
  }
  // A point can be inside a polygon's outer ring but still not "in" the polygon if it also falls
  // inside one of that ring's holes (none of our 9 provinces currently have holes, but Western
  // Cape's MultiPolygon — mainland plus the tiny, far-off Prince Edward Islands — needs the
  // multi-ring form regardless), so this checks the outer ring of every part and rejects hole hits.
  function pointInPolygonRings(lon, lat, rings){
    if(!pointInRing(lon, lat, rings[0])) return false;
    for(let i=1; i<rings.length; i++){ if(pointInRing(lon, lat, rings[i])) return false; }
    return true;
  }
  function pointInGeometry(lon, lat, geometry){
    if(geometry.type === 'Polygon') return pointInPolygonRings(lon, lat, geometry.coordinates);
    if(geometry.type === 'MultiPolygon') return geometry.coordinates.some(rings => pointInPolygonRings(lon, lat, rings));
    return false;
  }
  // Which of the 9 provinces a lat/lon sample point falls inside, or null if it's outside all of
  // them (over Lesotho/Eswatini, a neighboring country, or the ocean). Kept as a real, tested
  // point-in-polygon utility against the embedded province shapes (not currently called from the
  // render path, since each national grid point already carries its own pre-verified `province`
  // tag — see buildNationalGrid).
  function provinceForPoint(lat, lon){
    for(const feature of SOUTHERN_AFRICA_GEOJSON.features){
      if(pointInGeometry(lon, lat, feature.geometry)) return feature.properties.name;
    }
    return null;
  }

  const LEGENDS = {
    temp: { title:'Max temperature that day', items:[['#4C7FB0','&le;10&deg;C'],['#5B9E6B','~18&deg;C'],['#E0A030','~26&deg;C'],['#D9731C','~32&deg;C'],['#B0392B','&ge;38&deg;C']] },
    rain: { title:'Rainfall that day', items:[['#DCEEF7','&lt;1mm'],['#B9D3E0','~5mm'],['#6FA3C4','~12mm'],['#2C6C93','~25mm'],['#123258','25mm+']] },
    wind: { title:'Max wind speed that day', items:[['#5B9E6B','&le;15km/h'],['#E0A030','~30km/h'],['#D9731C','~45km/h'],['#B0392B','45km/h+']] },
    humidity: { title:'Relative humidity that day (daily mean)', items:[['#E0A030','&le;30% dry'],['#D4C87A','~50% moderate'],['#8FBF7A','~70% comfortable'],['#5B9AA0','~85% humid'],['#2C6C93','85%+ very humid']] },
    drought: { title:'Approximate drought-risk proxy', items:[['#5B9E6B','low'],['#E0A030','moderate'],['#D9731C','elevated'],['#8B4A2B','high']] },
    fire: { title:'Approximate fire-risk proxy', items:[['#5B9E6B','low'],['#E0A030','moderate'],['#D9731C','elevated'],['#7A1F1F','high']] },
    // Unlike drought/fire above, this reads Open-Meteo's own forecast model weather code
    // directly for that day, not a formula combining other numbers -- said plainly here since
    // every other risk legend on this map is a disclosed proxy and this one deliberately isn't.
    hail: { title:'Hail signal (from that day’s forecast weather code)', items:[['#5B9E6B','none'],['#E0A030','storms, hail not flagged'],['#C74375','hail possible'],['#7A1B45','heavy hail possible']] },
    fungalRisk: { title:'Approximate fungal disease-risk proxy (humidity + temperature)', items:[['#5B9E6B','low'],['#E0A030','moderate'],['#9B5FA0','elevated'],['#5C2D6B','high']] },
    bacterialRisk: { title:'Approximate bacterial disease-risk proxy (rainfall + temperature)', items:[['#5B9E6B','low'],['#E0A030','moderate'],['#3E8E96','elevated'],['#1B4F63','high']] },
    // Shortened to match this map's own established terse legend convention (temp/rain/wind just
    // show a number, not a sentence) — an earlier, more descriptive version of these two legends
    // grew tall enough to visually overlap the stress-layer control above it on-screen.
    soilTexture: { title:'Soil texture (clay %, 0-5cm)', items:[['#E8D9B5','Sandy &le;10%'],['#D4B483','Sandy loam ~20%'],['#B08954','Loam ~35%'],['#8B6239','Clay loam ~50%'],['#5C3A1E','Heavy clay 50%+']] },
    // "(long-term baseline)" added 2026-09-22 after Eloise asked, correctly, whether pH should
    // shift with rainfall -- real field pH does drift with rainfall/leaching/liming/fertilizer
    // over seasons, but ISRIC's own dataset is a static multi-year model, not a live reading, so
    // this layer can't move with weather the way temp/rain/wind do. Said plainly rather than
    // implying it's current-conditions data the way the other layers are.
    soilPh: { title:'Soil pH (0-5cm, long-term baseline)', items:[['#B0392B','&le;5.0 acidic'],['#D9731C','~5.8 acidic'],['#5B9E6B','~6.8 optimal'],['#D9731C','~7.5 alkaline'],['#B0392B','7.5+ alkaline']] },
    organicCarbon: { title:'Soil organic carbon (0-5cm)', items:[['#8B6239','&le;10g/kg low'],['#D4B483','~20g/kg moderate'],['#8FBF7A','~30g/kg good'],['#3F7D4A','30g/kg+ high']] },
    nitrogen: { title:'Soil nitrogen (0-5cm)', items:[['#8B6239','&le;0.5g/kg low'],['#D4B483','~1.0g/kg moderate'],['#8FBF7A','~2.0g/kg good'],['#3F7D4A','2.0g/kg+ high']] },
    cec: { title:'Cation exchange capacity (0-5cm)', items:[['#D4B483','&le;5 cmol(c)/kg low'],['#B9CE9E','~15 moderate'],['#8FBF7A','~25 good'],['#3F7D4A','25+ high']] },
    bulkDensity: { title:'Soil bulk density (0-5cm)', items:[['#5B9E6B','&le;1.2 loose'],['#E0A030','~1.4 moderate'],['#D9731C','~1.6 dense'],['#B0392B','1.6+ compacted']] },
    coarseFragments: { title:'Coarse fragments / stone content (0-5cm)', items:[['#5B9E6B','&le;5% low'],['#E0A030','~15% moderate'],['#D9731C','~30% elevated'],['#8B4A2B','30%+ high']] },
    // No fixed `items` here (unlike every other layer above) — soil pattern is categorical, not a
    // banded numeric scale, and South Africa has 19 real categories plus water, so a static legend
    // built from the full SOIL_PATTERN_INFO catalog would list ~18 categories that aren't anywhere
    // near whatever area is actually on screen. Found live 2026-09-22 (Eloise: "the legend for the
    // soil pattern is not right") — a Bloemfontein-area search only ever has 2 real categories
    // (CM, PL2) among its 9 sample points, but the legend was always showing all 20 regardless.
    // updateLegend() below now builds this layer's items dynamically from whichever points are
    // actually being rendered, so the legend only ever lists categories genuinely present nearby.
    soilPattern: { title:'Soil pattern (South Africa, general classification)' }
  };

  let legendDiv = null;

  // Real categories found among the ACTUAL points on screen right now, deduped, in first-seen
  // order — used only for the soil-pattern layer (see LEGENDS.soilPattern's comment above for the
  // bug this replaced). Returns null while nothing has resolved yet, so the caller can show a
  // plain "loading" line instead of an empty legend.
  function soilPatternLegendItems(points){
    if(!points || !points.length) return null;
    const seen = new Map();
    points.forEach(p=>{
      if(p.soilPattern && !seen.has(p.soilPattern.code)){
        seen.set(p.soilPattern.code, [p.soilPattern.color, `${p.soilPattern.label} (${p.soilPattern.code})`]);
      }
    });
    return seen.size ? Array.from(seen.values()) : null;
  }

  function updateLegend(layerKey, points){
    if(!legendDiv) return;
    const legend = LEGENDS[layerKey];
    let items = legend.items;
    let loadingNote = false;
    if(layerKey === 'soilPattern'){
      items = soilPatternLegendItems(points);
      if(!items){ items = []; loadingNote = true; }
    }
    legendDiv.classList.toggle('legend-scroll', items.length > 8);
    legendDiv.innerHTML = '<div class="map-ctrl-title">Legend</div>' +
      `<strong style="display:block;color:var(--forest);margin-bottom:4px;font-size:12px;">${legend.title}</strong>` +
      (loadingNote
        ? '<div class="legend-row" style="color:var(--ink-soft);font-style:italic;">Loading — categories found nearby will appear here…</div>'
        : items.map(([color,label])=>`<div class="legend-row"><span class="legend-dot" style="background:${color};"></span>${label}</div>`).join(''));
  }

  // A proper on-map layer switcher (like Google Maps' satellite/road picker), styled to match the site —
  // rather than a plain row of pill buttons floating above the map.
  // Free layers stay exactly as they were. The 6 detailed-soil layers (2026-09-22) and the new
  // disease-risk layer (2026-09-25) are a locked teaser for now -- visible in the switcher so the
  // future paid tier is demoable, but not clickable to actually view, since there's no real
  // account/payment system yet. Nothing here pretends otherwise: clicking one shows a plain,
  // honest "this is coming" message rather than faking a working paywall.

  // ---------------------------------------------------------------------------
  // DEVIATION from tracker.html: FREE_LAYERS / PREMIUM_LAYERS / StressLayerControl
  // are rewritten as a registry (registerLayerGroup / registerLayerDefinition)
  // instead of two hardcoded page-level arrays, per the coordinator's explicit
  // API spec. The rendering/gating BEHAVIOR is preserved exactly: same <select>
  // with two optgroups, same "pick a premium layer -> revert + show prompt"
  // flow, same in-memory-only proPreviewUnlocked escape hatch. Only the DATA
  // SOURCE for which layers exist in which group is now caller-supplied.
  // ---------------------------------------------------------------------------
  const layerGroups = [];              // [{label, entries:[[key,label],...], premium}]
  const layerDefinitions = {};         // key -> {rawStops, intensityFn, legend, label, premium, compute}
  let proPreviewUnlocked = false;      // same in-memory-only owner/tester escape hatch as tracker.html

  function registerLayerGroup(label, entries, opts){
    // entries: [[key,label], ...]; opts.premium:true marks every entry in this group as premium
    // (gated behind the proPreviewUnlocked escape hatch), matching how PREMIUM_LAYERS worked.
    const premium = !!(opts && opts.premium);
    layerGroups.push({ label, entries: entries.slice(), premium });
  }

  function registerLayerDefinition(key, def){
    // def: {rawStops, intensityFn, legend, label, premium, compute}
    // `compute` is an ADDITION beyond the coordinator's literal {rawStops, intensityFn, legend,
    // label, premium} list -- flagged explicitly in the build report. It's an optional
    // (pt, dayIdx) => {value, raw, label} function a host page can register for a layer whose
    // value isn't one of computePointValue's existing intrinsic branches (e.g. a future pest
    // layer) -- computePointValue falls back to it when layerKey doesn't match any built-in
    // branch. It changes no existing behavior: every layer tracker.html already has (temp, wind,
    // rain, humidity, drought, fire, fungalRisk, bacterialRisk, soilTexture, soilPh,
    // organicCarbon, nitrogen, cec, bulkDensity, coarseFragments, soilPattern) is still handled by
    // computePointValue's original intrinsic branches below, unchanged; `compute` is only ever
    // consulted for a key with none of those.
    layerDefinitions[key] = def;
    // DEVIATION, added during the my-farms.html integration step (not part of the original
    // approved spec) -- tracker.html built BANDS[key] from RAW_STOPS[key]/INTENSITY[key] for its
    // own 15 hardcoded keys only, at module-init time, and LEGENDS was likewise a fixed object
    // literal. Since registerLayerDefinition's whole point is to let a host page add KEYS that
    // weren't in tracker.html's RAW_STOPS at all (e.g. my-farms.html's 6 pest-risk layers), the
    // registered def's own rawStops/intensityFn/legend must be folded into these two engine-
    // internal lookups right here, the exact same way tracker.html's own init code built them for
    // its 15 keys -- otherwise a registered key would be selectable in the layer <select> but would
    // render as blank cells (no BANDS entry for bandIndex to use) and show no legend. This changes
    // nothing about any of the original 15 keys (BANDS/LEGENDS for those were already built above,
    // before any registerLayerDefinition call can happen) and nothing renders differently for them.
    if(def && def.rawStops && def.intensityFn){
      BANDS[key] = def.rawStops.map(([raw,color])=>[raw===Infinity ? 1 : def.intensityFn(raw), color]);
    }
    if(def && def.legend){
      LEGENDS[key] = def.legend;
    }
  }

  // DEVIATION, added during the my-farms.html integration step: read-only accessors for BANDS/
  // LEGENDS, needed because my-farms.html's separate, untouched Pest Watch map (pestMap) reads
  // BANDS[layerKey]/LEGENDS[layerKey] directly for its own rendering/legend, the same way the
  // engine's own internal code does -- these were not in the original approved public-API list
  // (computePointValue, fetchGridBatch, getProvincePolyPieces, turfGeomToLatLngPolys, bboxesOverlap,
  // bandIndex) and are flagged for review rather than assumed-approved.
  function getBands(layerKey){ return BANDS[layerKey]; }
  function getLegend(layerKey){ return LEGENDS[layerKey]; }
  // DEVIATION, added during the my-farms.html integration step, same reasoning as getBands/
  // getLegend above: my-farms.html's kept, untouched layer-warnings system (bandForValue) reads
  // RAW_STOPS[layerKey] directly for a registered key's raw (un-normalized) thresholds.
  function getRawStops(layerKey){ return RAW_STOPS[layerKey] || (layerDefinitions[layerKey] && layerDefinitions[layerKey].rawStops); }

  function freeLayerEntries(){
    const out = [];
    layerGroups.forEach(g=>{ if(!g.premium) g.entries.forEach(e=>out.push(e)); });
    return out;
  }
  function premiumLayerEntries(){
    const out = [];
    layerGroups.forEach(g=>{ if(g.premium) g.entries.forEach(e=>out.push(e)); });
    return out;
  }

  const StressLayerControl = L.Control.extend({
    options: { position: 'topright' },
    onAdd: function(){
      const div = L.DomUtil.create('div', 'leaflet-stress-control');
      const freeOptions = freeLayerEntries().map(([key,label])=>
        `<option value="${key}"${key===activeLayerKey?' selected':''}>${label}</option>`).join('');
      const proOptions = premiumLayerEntries().map(([key,label])=>
        `<option value="${key}"${key===activeLayerKey?' selected':''}>${label}</option>`).join('');
      // Only emit an <optgroup> when it actually has options in it. A real browser's native
      // <select> popup does NOT hide an empty <optgroup> the way it hides an empty <option> list
      // -- it renders the group's bold label with nothing underneath, which (confirmed live,
      // 2026-10-22) sits at the very bottom of the list and reads as "there's more below, but
      // scrolling does nothing" -- confusing on index.html specifically, since a Free tester has
      // no Pro group registered at all (empty "Pro" header, no items) and a Pro/Elite tester has
      // every former-Pro layer registered premium:false (so it lands in the FREE group instead,
      // again leaving the "Pro" header empty). Skipping the tag entirely when there's nothing to
      // put in it removes the dangling header rather than trying to CSS-hide it.
      const freeGroupHtml = freeOptions ? `<optgroup label="Stress layers">${freeOptions}</optgroup>` : '';
      const proGroupHtml = proOptions ? `<optgroup label="Pro">${proOptions}</optgroup>` : '';
      div.innerHTML = '<div class="map-ctrl-title">Stress layer</div>' +
        '<select class="stress-layer-select">' +
          freeGroupHtml + proGroupHtml +
        '</select>' +
        '<div class="layer-status" style="font-size:10.5px;color:var(--rust);margin-top:4px;max-width:170px;"></div>' +
        '<div class="premium-prompt" style="display:none;"></div>';
      L.DomEvent.disableClickPropagation(div);
      const select = div.querySelector('.stress-layer-select');
      const premiumKeys = new Set(premiumLayerEntries().map(([key])=>key));
      select.onchange = function(){
        const chosen = this.value;
        const prompt = div.querySelector('.premium-prompt');
        if(premiumKeys.has(chosen) && !proPreviewUnlocked){
          // Every layer is listed and pickable in the dropdown (per Eloise's "cannot select the
          // soil layer option" fix) — but picking a Pro one reverts the selection and shows the
          // upgrade message instead of actually switching, same idea as the old locked-button
          // teaser, just adapted to a <select>. Real gating (disabled options, or a server-side
          // check) needs an actual account/payment system, which doesn't exist yet.
          const label = premiumLayerEntries().find(([key])=>key===chosen)[1];
          this.value = activeLayerKey;
          prompt.style.display = 'block';
          // DEVIATION: tracker.html hardcoded `<a href="my-farms.html">See what's in Pro &rarr;</a>`
          // here. That link (text + href) is now opts.premiumPromptHtml, supplied by the host page,
          // so this module never hardcodes a page-relative link to another page.
          prompt.innerHTML = `&#128274; <strong>${label}</strong> is part of the upcoming Scout &amp; Spray Pro plan &mdash; richer data on top of the free layers, which stay fully usable. ${premiumPromptHtml} &middot; <a href="#" class="pro-preview-link" data-layer="${chosen}">Preview this layer (testing)</a>`;
          return;
        }
        prompt.style.display = 'none';
        activeLayerKey = chosen;
        setLayerStatus('');
        renderLayer();
      };
      div.addEventListener('click', function(e){
        const link = e.target.closest('.pro-preview-link');
        if(!link) return;
        e.preventDefault();
        proPreviewUnlocked = true;
        const layerKey = link.dataset.layer;
        select.value = layerKey;
        activeLayerKey = layerKey;
        div.querySelector('.premium-prompt').style.display = 'none';
        setLayerStatus('');
        renderLayer();
      });
      return div;
    }
  });

  const LOCAL_FIELD_MIN_ZOOM = 7;
  let switchingScope = false; // re-entrancy guard: fitBounds()/setView() below fire their own
                               // zoomend, which must not trigger a second switch mid-flight.
  let nationalGridLoadPromise = null; // in-flight background fetch, so a fast zoom-out-then-in
                                       // doesn't kick off a second redundant request.

  function isChoroplethZoom(){
    return !!stressMap && stressMap.getZoom() <= LOCAL_FIELD_MIN_ZOOM;
  }

  // Lazily fetches the national grid the first time it's actually needed — either the user
  // presses "South Africa," or (see the map's own zoomend listener in ensureMap below) zooming
  // out of local view reveals we need it. Also called proactively right after every successful
  // local search (see proceedWithLocation) so it's usually already cached by the time anyone
  // actually zooms out, and the render swap below feels instant rather than waiting on a fetch.
  function ensureNationalGridLoaded(){
    if(nationalGridData || nationalGridLoadPromise) return nationalGridLoadPromise;
    setScopeStatus('Loading national data…');
    nationalGridLoadPromise = fetchNationalGrid()
      .then(()=>{ nationalGridLoadPromise = null; setScopeStatus(''); renderLayer(); emit('nationalGridLoaded', { nationalGridData }); })
      .catch((e)=>{
        // Was silent until 2026-10-13 -- renderLayer() kept showing the local field with zero
        // feedback at all, even on a real failure, which meant zooming out past the auto-switch
        // threshold (rather than pressing the explicit "South Africa" button) left a farmer with
        // no way to tell a stalled/failed fetch apart from one still genuinely in progress.
        nationalGridLoadPromise = null;
        setScopeStatus('Couldn’t load national data (' + (e && e.message ? e.message : 'unknown error') + ') — zoom out again to retry.');
      });
    return nationalGridLoadPromise;
  }

  function setScopeButtons(scope){
    const ctrl = document.querySelector('.view-scope-control');
    if(!ctrl) return;
    const select = ctrl.querySelector('.view-scope-select');
    if(select && select.value !== scope) select.value = scope;
  }

  function setScopeStatus(msg){
    const el = document.querySelector('.view-scope-control .view-status');
    if(el) el.textContent = msg || '';
  }

  function setLayerStatus(msg){
    const el = document.querySelector('.leaflet-stress-control .layer-status');
    if(el) el.textContent = msg || '';
  }

  // These two are explicit camera-preset actions — pressing a button to jump to a fixed view —
  // kept deliberately separate from the automatic, zoom-driven rendering choice above. They still
  // recenter (fitBounds/setView) since that's exactly what pressing the button should do; ordinary
  // zooming never calls either of these.
  async function switchToNationalView(scopeId){
    if(!scopeId || !VIEW_SCOPES[scopeId]) scopeId = 'southern-africa';
    if(viewScope === scopeId || switchingScope) return;
    switchingScope = true;
    try{
      if(!nationalGridData){
        setScopeStatus('Loading national data…');
        try{
          await fetchNationalGrid();
        }catch(e){
          setScopeStatus('Couldn’t load national data (' + (e && e.message ? e.message : 'unknown error') + ') — try again.');
          return;
        }
      }
      setScopeStatus('');
      viewScope = scopeId;
      setScopeButtons(scopeId);
      stressMap.fitBounds(VIEW_SCOPES[scopeId].bounds, { animate:false });
      renderLayer();
      // fitBounds/setView can jump the zoom level a long way (e.g. town view -> whole of
      // South Africa) — Leaflet may still be mid-transition when the line above runs, which
      // can throw off the heat layer's own point-aggregation math the same way an unsettled
      // container size does. A short re-render once things have actually settled corrects it.
      setTimeout(renderLayer, 200);
    } finally {
      switchingScope = false;
    }
  }

  function switchToLocalView(){
    if(viewScope === 'local' || switchingScope || !lastSearchedLatLon) return;
    switchingScope = true;
    try{
      setScopeStatus('');
      viewScope = 'local';
      setScopeButtons('local');
      stressMap.setView(lastSearchedLatLon, 9, { animate:false });
      renderLayer();
      setTimeout(renderLayer, 200);
    } finally {
      switchingScope = false;
    }
  }

  // A dropdown, not the original 2-button row -- 2026-11-14, once "view just one country" meant
  // 7 options total (Local area + the whole region + 5 country/group presets) rather than 2, a
  // button row would either wrap awkwardly on a phone or take up real map space; a single select,
  // styled like the existing stress-layer dropdown, keeps this control the same compact size it
  // always was. Confirmed with Eloise before building this way.
  const ViewScopeControl = L.Control.extend({
    options: { position: 'topleft' },
    onAdd: function(){
      const div = L.DomUtil.create('div', 'leaflet-stress-control view-scope-control');
      const optionsHtml = `<option value="local">Local area</option>` +
        Object.keys(VIEW_SCOPES).map(id => `<option value="${id}">${VIEW_SCOPES[id].label}</option>`).join('');
      div.innerHTML = '<div class="map-ctrl-title">View</div>' +
        `<select class="view-scope-select stress-layer-select">${optionsHtml}</select>` +
        '<div class="view-status" style="font-size:10.5px;color:var(--rust);margin-top:4px;max-width:130px;"></div>';
      L.DomEvent.disableClickPropagation(div);
      const select = div.querySelector('.view-scope-select');
      select.value = viewScope;
      select.onchange = ()=>{
        const scope = select.value;
        if(scope===viewScope) return;
        if(scope==='local'){ switchToLocalView(); } else { switchToNationalView(scope); }
      };
      return div;
    }
  });

  const LegendControl = L.Control.extend({
    options: { position: 'bottomright' },
    onAdd: function(){
      legendDiv = L.DomUtil.create('div', 'leaflet-legend-control');
      L.DomEvent.disableClickPropagation(legendDiv);
      return legendDiv;
    }
  });

  // Both local and national views now color the map the exact same way — real Voronoi cells,
  // one real unaveraged reading per real point, revealed on hover/click only (see
  // renderVoronoiCells further down). The old smooth interpolated FieldLayer canvas used only by
  // local view has been removed entirely so there is no longer a second, different-looking
  // colouring method for local view to explain or maintain.

  // ---------- NATIONAL VIEW: real per-city readings + real province outlines ----------
  // Averaging each province's 2-3 sample cities into one flat color read as fabricated ("colour
  // coding on an average") rather than real weather data, however honestly it was labeled — a
  // province is not one temperature, and blending it into one felt like exactly the kind of
  // misleading simplification this platform exists to avoid. National view now shows each of the
  // ~22 real sample cities as its own colored point with its own real, unaveraged reading — the
  // same "one real number per real place" convention local view already uses — and the province
  // boundaries are still drawn, but purely as real geography (an outline to orient by), never
  // filled with a computed value. This also structurally fixes the "can't see the map's lines"
  // complaint at national scale: there's no opaque data-driven fill sitting over the basemap here
  // at all anymore, just a thin outline plus real dots.
  let provinceLayer = null; // Leaflet L.geoJson layer, one polygon outline per province — labels only

  const PROVINCE_OUTLINE_STYLE = { color:'#8a7256', weight:1.3, fillColor:'#000', fillOpacity:0.02, interactive:false };

  // International borders are drawn heavier/darker than internal provincial boundaries, matching
  // the usual cartographic convention of making country borders read as more "major" than the
  // administrative lines inside a single country.
  const COUNTRY_OUTLINE_STYLE = { color:'#5a4632', weight:2.1, fillColor:'#000', fillOpacity:0.02, interactive:false };

  // interactive:false is deliberate and load-bearing: this fill sits ON TOP of the colored
  // Voronoi cells (provinceLayer.bringToFront(), in renderNationalChoropleth) purely so its border
  // LINES stay crisp over the color — but an interactive fill there, even a nearly-invisible one,
  // would sit in front of every cell and swallow the hover/click that's supposed to reach the
  // cell's own real reading underneath (exactly the "can't hover/click the map" bug this fixed).
  // The province name isn't lost — it's folded straight into each cell's own tooltip content
  // instead (see renderVoronoiCells: every national grid point already carries its real
  // `province` tag from buildNationalGrid), so hovering a region still tells you which province
  // it's in, from the one real tooltip that's actually reachable.
  function ensureProvinceLayer(){
    if(provinceLayer) return provinceLayer;
    provinceLayer = L.geoJson(SOUTHERN_AFRICA_GEOJSON, {
      style: (feature) => feature.properties.kind === 'country' ? COUNTRY_OUTLINE_STYLE : PROVINCE_OUTLINE_STYLE,
    });
    return provinceLayer;
  }

  function backToLocalView(){
    viewScope = 'local';
    setScopeButtons('local');
    setScopeStatus('');
  }

  function ensureMap(lat, lon){
    if(!stressMap){
      // animate:false on both branches below is deliberate: a search-driven jump can be a huge
      // real-world distance (e.g. switching straight from the whole-country National view to a
      // single town on the other side of South Africa), and letting Leaflet animate that pan/zoom
      // leaves a real window where the map is still mid-transition when this function's caller
      // renders the stress layer right after — the exact "unsettled view" bug class already
      // documented (and partly timeout-patched) elsewhere on this map. An instant, unanimated
      // jump has no such window: moveend/zoomend fire immediately, so whatever renders next is
      // always drawn against the final, settled view rather than a half-finished animation frame.
      // scrollWheelZoom:false -- a map embedded in a normal scrolling page shouldn't hijack the
      // page scroll the instant the cursor crosses over it; zoom is still available via the
      // +/- control, double-click, and touch pinch, just not an accidental mouse-wheel pass.
      // zoomControl:false -- Leaflet's default +/- control auto-adds itself to topleft the
      // instant the map is created, which pushed ViewScopeControl (also topleft, added further
      // down) down to a second row instead of sitting right at the top, level with StressLayerControl
      // opposite it at topright. Added back explicitly below, at bottomleft instead, alongside the
      // basemap switcher that already lives there (2026-11).
      stressMap = L.map(containerId, { scrollWheelZoom:false, zoomControl:false }).setView([lat,lon], 9, { animate:false });
      // Town/city names are baked into ordinary basemap tiles, so they'd otherwise sit UNDER our
      // colored field and get covered by it. A dedicated pane with a higher z-index than the
      // field's own pane lets a separate "labels only" tile layer render on top of the color —
      // the standard way mapping tools keep place names readable over a data overlay. Only
      // satellite mode still needs this (satellite imagery has zero labels of its own) — see below.
      stressMap.createPane('labelsPane');
      stressMap.getPane('labelsPane').style.zIndex = 450;
      stressMap.getPane('labelsPane').style.pointerEvents = 'none';
      // ONE blank "street" base tile, no baked-in labels at all, used for both local and national
      // view now — real geography is never baked into the base tile underneath the color; it's
      // drawn as its own separate, transparent overlay ON TOP instead (localGeoOverlay, below),
      // the same z-order trick satellite mode already used correctly. National view still gets its
      // own real per-city labels + province borders on top of this blank base exactly as before.
      //
      // detectRetina + an explicit maxNativeZoom per service: on a high-density (Retina) screen,
      // Leaflet then fetches these tiles one real zoom level finer and renders 4 of them at half
      // size to cover the same area — genuinely more real pixel detail for the same displayed
      // extent, not a CSS trick — which is what a plain XYZ raster source without its own "@2x"
      // tiles needs to not look soft on Retina. maxNativeZoom is each service's own real, checked
      // ceiling (confirmed live: World_Light_Gray_Base up to 17, World_Transportation up to 16,
      // World_Imagery well past 19, World_Boundaries_and_Places only up to 13) — set explicitly so
      // Leaflet always requests a real tile that exists, never guesses past it.
      const grayBase = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
        attribution: 'Tiles &copy; Esri', maxZoom: 13, maxNativeZoom: 17, detectRetina: true
      }).addTo(stressMap);
      const satelliteBase = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
        attribution: 'Tiles &copy; Esri, Maxar, Earthstar Geographics', maxZoom: 13, maxNativeZoom: 19, detectRetina: true
      });
      const satelliteLabels = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', {
        pane: 'labelsPane', maxZoom: 13, maxNativeZoom: 13, detectRetina: true
      });
      const satelliteGroup = L.layerGroup([satelliteBase, satelliteLabels]);
      L.control.layers({ 'Street': grayBase, 'Satellite': satelliteGroup }, null, { position: 'bottomleft' }).addTo(stressMap);
      // Moved here from Leaflet's own auto-added default (topleft) so the View dropdown above
      // can sit alone at the top of the left side, level with the Stress Layer dropdown opposite
      // it on the right (2026-11, per Eloise's request). Added right after the basemap switcher,
      // same corner, so the two bottomleft controls stack together.
      L.control.zoom({ position: 'bottomleft' }).addTo(stressMap);
      // Real roads + borders + place names, drawn in labelsPane (z450) — above the default
      // overlayPane (z400) where the colored Voronoi cells render — so geography is always
      // layered on top of the color, unblended, never the other way round. Added once here and
      // left on permanently for both local and national view alike (no more toggling it off for
      // one view — see the comment by its declaration above).
      const localRoads = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}', {
        pane: 'labelsPane', maxZoom: 13, maxNativeZoom: 16, detectRetina: true
      });
      const localPlaces = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', {
        pane: 'labelsPane', maxZoom: 13, maxNativeZoom: 13, detectRetina: true
      });
      localGeoOverlay = L.layerGroup([localRoads, localPlaces]).addTo(stressMap);
      new ViewScopeControl().addTo(stressMap);
      new StressLayerControl().addTo(stressMap);
      new LegendControl().addTo(stressMap);
      // Ordinary zooming (scroll wheel, +/- control, pinch) doesn't touch viewScope or recenter
      // anything — it just needs renderLayer() re-run so the local-field-vs-choropleth choice
      // (isChoroplethZoom(), inside renderLayer itself) gets re-evaluated at the new zoom. This is
      // what makes zooming out of a local search keep showing real information for whatever's now
      // visible, right where the user already is, instead of the old shrinking/overlapping mess.
      stressMap.on('zoomend', ()=>{
        if(viewScope === 'local'){ renderLayer(); }
      });
      // Every Voronoi cell (local grid or national grid) is computed in screen space at render
      // time — panning or zooming changes that screen space, so both need a fresh render, not just
      // on zoomend (a manual pan doesn't fire zoomend at all).
      stressMap.on('moveend zoomend', renderLayer);
      // DEVIATION: tracker.html has NO click handler on stressMap at all -- this listener and the
      // mapClick event it emits are new, added solely to satisfy the explicit on('mapClick', cb) API
      // requirement so a host page can react to map clicks (e.g. placing a farm marker) without this
      // module calling back into page-specific code by name. It does not alter any existing rendering,
      // color, or data-fetching behavior -- it only ever notifies listeners that were not here before.
      stressMap.on('click', (e)=>{ emit('mapClick', e); });
      // DEVIATION: new, not in tracker.html -- attaches any overlay groups a host page registered
      // via addOverlayLayerGroup() before the map existed yet (ensureMap only runs on first search),
      // so registration order relative to the first search never matters to the caller.
      pendingOverlayGroups.forEach(g=>{ if(!stressMap.hasLayer(g)) g.addTo(stressMap); });
    } else {
      stressMap.setView([lat,lon], 9, { animate:false });
    }
  }

  function renderLayer(){
    if(!stressMap) return;
    // National scope (the explicit "South Africa" button) always shows the national grid. Local
    // scope normally shows the local grid, EXCEPT once zoomed out past LOCAL_FIELD_MIN_ZOOM —
    // then it shows the national grid too, automatically, without changing viewScope or moving the
    // camera, so a local search that's simply zoomed out keeps showing real coverage instead of a
    // shrinking, differently-styled patch. Both branches now call the exact same renderVoronoiCells
    // function below — the only difference is which real points are handed to it and whether the
    // cells get clipped to real province shapes — so there is no more visual "jump" between two
    // different rendering styles when crossing that zoom threshold. If the national data isn't
    // loaded yet, kick off a background fetch and keep showing the local grid in the meantime
    // (renderLayer() re-runs itself once that resolves).
    // Computed BEFORE updateLegend() (moved up 2026-09-22) so the soil-pattern legend below can
    // be built from whichever point set is actually on screen right now, rather than always
    // listing the full 20-category AGIS catalog regardless of what's really nearby — see
    // updateLegend's own comment for the bug this was.
    let showChoropleth = viewScope !== 'local'; // any VIEW_SCOPES key counts -- not just the old single 'national' value
    if(!showChoropleth && isChoroplethZoom()){
      if(nationalGridData){
        showChoropleth = true;
      } else {
        ensureNationalGridLoaded(); // fires renderLayer() again once it resolves
      }
    }
    updateLegend(activeLayerKey, showChoropleth ? ensureNationalSoilGrid() : gridData);
    // Soil doesn't piggyback on the weather fetch at all, and it's slow (see the ISRIC comment
    // above fetchSoilPoint) — only kick it off when the farmer has actually selected a soil
    // layer, for exactly the point set about to be drawn, and say so plainly while it's pending
    // rather than just showing a sparse/empty-looking map.
    if(ISRIC_SOIL_LAYERS.includes(activeLayerKey)){
      const layerPoints = showChoropleth ? ensureNationalSoilGrid() : gridData;
      const pending = layerPoints.filter(p => !p.soil && !p.soilError);
      if(pending.length){
        ensureSoilLoaded(layerPoints);
        setLayerStatus(`Loading soil data — one-time, ${showChoropleth ? 'a few minutes for the whole country' : '~30s'} for this area (results appear as they arrive, cached after that)…`);
      } else {
        setLayerStatus('');
      }
    } else if(activeLayerKey === 'soilPattern'){
      // AGIS's identify endpoint is a fast vector lookup (verified live: ~90ms/point), not a slow
      // per-point model computation like ISRIC -- no "several minutes" warning needed here.
      const layerPoints = showChoropleth ? ensureNationalSoilGrid() : gridData;
      const pending = layerPoints.filter(p => !p.soilPattern && !p.soilPatternError);
      if(pending.length){
        ensureSoilPatternLoaded(layerPoints);
        setLayerStatus('Loading soil pattern data…');
      } else {
        setLayerStatus('');
      }
    } else {
      setLayerStatus('');
    }
    // DEVIATION: new emit, not in tracker.html -- notifies host-page listeners (e.g. my-farms.html's
    // pest layer) that a render just happened and which layer/scope it was for, replacing the old
    // approach of my-farms.html hardcoding an extra `if(pestMap) renderPestLayer();` call inline here.
    emit('layerChanged', { layerKey: activeLayerKey, showChoropleth, viewScope, dayIdx: activeDayIdx });
    if(showChoropleth){
      ensureProvinceLayer();
      if(!stressMap.hasLayer(provinceLayer)) provinceLayer.addTo(stressMap);
      renderNationalChoropleth();
    } else {
      if(provinceLayer && stressMap.hasLayer(provinceLayer)) stressMap.removeLayer(provinceLayer);
      renderLocalField();
    }
  }

  // Local view's color layer, built exactly the same way national view's is (see
  // renderVoronoiCells below): real Voronoi cells, one per real sampled grid point, each filled
  // with that ONE point's own real reading. Bounded to the current on-screen viewport rectangle,
  // so every pixel of the visible map is colored, the same full-coverage guarantee national view
  // already had. No permanent dots or labels — the reading is revealed on hover/click, same as
  // every other layer on this map.
  //
  // clipToProvinces:true (added 2026-09-22): a coastal search (Somerset West, Cape Town, Durban,
  // etc.) can have real ocean inside its own local viewport, not just far-off national view — the
  // original "local searches are always safely inside South Africa" assumption only covered
  // borders, not the coastline itself. Reuses the exact same real-province clipping national view
  // already relies on (see renderVoronoiCells/getProvincePolyPieces below), so ocean/neighboring-
  // country area now correctly shows the plain basemap in local view too, not a phantom color.
  function renderLocalField(){
    renderVoronoiCells(gridData, { clipToProvinces: true });
  }

  let voronoiLayer = null; // dedicated layer for the colored regions, shared by both local and
                            // national view — kept separate so it can always be pushed to the
                            // back relative to province border lines (national view), the actual
                            // "regions vs. real geography" z-order a published climate/weather
                            // map always keeps; the local geo overlay's own pane (z450) already
                            // keeps roads/place names above it regardless.

  // Real province + country geometry, split into plain single-ring Polygon features (turf.intersect
  // in the v6 pin below only accepts Polygon, not MultiPolygon — Western Cape's geometry is a
  // MultiPolygon because it includes two tiny, real, far-flung Southern Ocean islands, and
  // Mozambique's is a MultiPolygon too, so both get split into separate Polygon pieces here rather
  // than passed in as-is) — plus each piece's own lat/lon bounding box, computed once and cached,
  // so renderNationalChoropleth can skip an intersect call entirely against any piece nowhere near
  // a given cell. Covers both the 9 SA provinces and the 6 neighboring countries now that national
  // view spans the whole Southern Africa region.
  let provincePolyPieces = null;
  function getProvincePolyPieces(){
    if(provincePolyPieces) return provincePolyPieces;
    provincePolyPieces = [];
    SOUTHERN_AFRICA_GEOJSON.features.forEach(f=>{
      const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
      polys.forEach(coords=>{
        const feature = { type:'Feature', properties:f.properties, geometry:{ type:'Polygon', coordinates:coords } };
        let minLng=Infinity, minLat=Infinity, maxLng=-Infinity, maxLat=-Infinity;
        coords[0].forEach(([lng,lat])=>{
          if(lng<minLng) minLng=lng; if(lng>maxLng) maxLng=lng;
          if(lat<minLat) minLat=lat; if(lat>maxLat) maxLat=lat;
        });
        provincePolyPieces.push({ feature, bbox:[minLng,minLat,maxLng,maxLat] });
      });
    });
    return provincePolyPieces;
  }

  // Converts a clipped turf geometry (Polygon or MultiPolygon, coordinates in [lng,lat]) back into
  // the array-of-rings-of-[lat,lng] shape L.polygon expects (first ring = outer, any further rings
  // = real holes — e.g. a cell that fully surrounds a small excluded area would legitimately need
  // one here, though that's not expected with this dataset).
  function turfGeomToLatLngPolys(geom){
    const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
    return polys.map(poly => poly.map(ring => ring.map(([lng,lat]) => [lat,lng])));
  }

  function bboxesOverlap(a, b){
    return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
  }

  // The one shared coloring method for BOTH local and national view — real edge-to-edge color
  // coverage, built from Voronoi cells (Thiessen polygons), the standard real cartographic
  // convention for turning sparse point data into full regional coverage (this is genuinely how
  // meteorology/hydrology maps do it, not a shortcut invented for this app). Each cell is the
  // actual area closest to one specific real sampled point, filled with that ONE point's own
  // real, unaveraged reading — nothing here blends or averages two different points' numbers into
  // one value. Computed in screen space at render time, so panning/zooming always gets a fresh,
  // correctly-positioned tessellation.
  //
  // opts.bounds: an optional [[lat,lon],[lat,lon]] box to tessellate within (national view uses
  // SA_BOUNDS); when omitted, the current on-screen viewport rectangle is used (local view) — so
  // there is no possible gap: the tessellation always covers the full box it's given, by
  // construction, right out to its own edges.
  // opts.clipToProvinces: when true, each raw cell is additionally clipped to South Africa's REAL
  // province shapes with turf.intersect, so color never paints across the real coastline or
  // international borders into the ocean or into Namibia/Botswana/Mozambique, and Lesotho/Eswatini
  // correctly stay uncolored. National view always sets this. Local view sets it too (since
  // 2026-09-22) whenever the searched area's own viewport happens to include real coastline —
  // omitting it is only ever correct for a fully-inland local search, and there is no cheap way to
  // know that in advance, so it is applied unconditionally rather than guessed per search.
  //
  // No permanent dots or labels of any kind are drawn here — every cell just carries a real
  // hover/click tooltip with that point's name (if it has one) and reading, the same
  // reveal-on-demand convention every other layer on this map already uses. Rendered into the
  // shared voronoiLayer, which sits in the default overlayPane — the local geo overlay's own pane
  // (z450) and, for national view, the real province outlines being brought to front afterward,
  // both keep real geography drawn crisply on top of this color, never blended with it.
  function renderVoronoiCells(points, opts){
    opts = opts || {};
    if(!voronoiLayer) voronoiLayer = L.layerGroup();
    voronoiLayer.clearLayers();
    if(!stressMap) return;
    const bands = BANDS[activeLayerKey] || BANDS.temp;
    const validPoints = (points || []).filter(pt =>
      computePointValue(pt, activeLayerKey, activeDayIdx).value !== null);

    if(typeof d3 !== 'undefined' && validPoints.length >= 2){
      let xmin, ymin, xmax, ymax;
      if(opts.bounds){
        const corner1 = stressMap.latLngToContainerPoint(opts.bounds[0]);
        const corner2 = stressMap.latLngToContainerPoint(opts.bounds[1]);
        xmin = Math.min(corner1.x, corner2.x); xmax = Math.max(corner1.x, corner2.x);
        ymin = Math.min(corner1.y, corner2.y); ymax = Math.max(corner1.y, corner2.y);
      } else {
        const size = stressMap.getSize();
        xmin = 0; ymin = 0; xmax = size.x; ymax = size.y;
      }
      const screenPts = validPoints.map(pt=>{
        const p = stressMap.latLngToContainerPoint([pt.lat, pt.lon]);
        return [p.x, p.y];
      });
      const voronoi = d3.Delaunay.from(screenPts).voronoi([xmin, ymin, xmax, ymax]);
      const clipToProvinces = !!opts.clipToProvinces && typeof turf !== 'undefined';
      const provincePieces = clipToProvinces ? getProvincePolyPieces() : null;
      validPoints.forEach((pt, i)=>{
        const cell = voronoi.cellPolygon(i);
        if(!cell) return;
        const { value, label, color } = computePointValue(pt, activeLayerKey, activeDayIdx);
        // `color` is only set by categorical layers (currently just soilPattern) that bypass the
        // numeric BANDS/INTENSITY pipeline entirely -- see computePointValue's own comment there.
        const fillColor = color || bands[bandIndex(value, bands)][1];
        // A national grid point carries its own real `province` tag (see buildNationalGrid) —
        // folded in here since the province outline itself is no longer interactive (see
        // ensureProvinceLayer), so this is the one real place that information is still reachable.
        const placeLabel = pt.name ? (pt.province ? `${pt.name}, ${pt.province}` : pt.name) : null;
        const tooltipContent = placeLabel ? `${placeLabel} &middot; ${label}` : label;
        if(clipToProvinces){
          // d3-delaunay's cellPolygon is already a closed ring (first point repeated at the end),
          // same as GeoJSON requires. Converted straight to [lng,lat] here for turf, separately
          // from the [lat,lng] Leaflet normally wants.
          const cellLngLat = cell.map(([x,y]) => {
            const ll = stressMap.containerPointToLatLng(L.point(x,y));
            return [ll.lng, ll.lat];
          });
          let cellMinLng=Infinity, cellMinLat=Infinity, cellMaxLng=-Infinity, cellMaxLat=-Infinity;
          cellLngLat.forEach(([lng,lat])=>{
            if(lng<cellMinLng) cellMinLng=lng; if(lng>cellMaxLng) cellMaxLng=lng;
            if(lat<cellMinLat) cellMinLat=lat; if(lat>cellMaxLat) cellMaxLat=lat;
          });
          const cellBbox = [cellMinLng, cellMinLat, cellMaxLng, cellMaxLat];
          let cellTurf;
          try{ cellTurf = turf.polygon([cellLngLat]); }catch(e){ return; } // degenerate ring guard
          provincePieces.forEach(piece=>{
            if(!bboxesOverlap(cellBbox, piece.bbox)) return; // cheap skip — this cell can't reach this province piece at all
            let clipped;
            try{ clipped = turf.intersect(cellTurf, piece.feature); }catch(e){ clipped = null; }
            if(!clipped || !clipped.geometry) return;
            turfGeomToLatLngPolys(clipped.geometry).forEach(ringSet=>{
              L.polygon(ringSet, { stroke:false, fillColor, fillOpacity: 0.62, interactive:true })
                .bindTooltip(tooltipContent, { direction:'top', className:'stress-value-label' })
                .addTo(voronoiLayer);
            });
          });
        } else {
          // Unclipped (local view): the cell is already a closed ring in screen space — convert
          // straight to [lat,lng] for Leaflet, no turf needed, and it already covers right out to
          // the viewport rectangle's own edges with zero gaps by construction.
          const ring = cell.map(([x,y]) => {
            const ll = stressMap.containerPointToLatLng(L.point(x,y));
            return [ll.lat, ll.lng];
          });
          L.polygon([ring], { stroke:false, fillColor, fillOpacity: 0.62, interactive:true })
            .bindTooltip(tooltipContent, { direction:'top', className:'stress-value-label' })
            .addTo(voronoiLayer);
        }
      });
    }
    // d3-delaunay (or turf, for the clipped case) failing to load, or too few real points to
    // tessellate, shouldn't take the whole map down with it — falling through with an empty
    // voronoiLayer still leaves the real geography (roads/place names, or province outlines)
    // fully working, just without the filled color regions.
    if(!stressMap.hasLayer(voronoiLayer)) voronoiLayer.addTo(stressMap);
  }

  function renderNationalChoropleth(){
    ensureProvinceLayer();
    // Weather layers use the dense 248-point grid; the two soil layers use their own, coarser
    // 64-point grid instead (see buildNationalSoilGrid) — kept as two separate point sets rather
    // than one shared one so weather's resolution never has to be throttled down to whatever
    // ISRIC's much slower, single-point-only soil API can keep up with.
    const isSoilLayer = ISRIC_SOIL_LAYERS.includes(activeLayerKey) || activeLayerKey === 'soilPattern';
    const points = isSoilLayer ? ensureNationalSoilGrid() : (nationalGridData || []);
    renderVoronoiCells(points, { bounds: SA_BOUNDS, clipToProvinces: true });
    provinceLayer.bringToFront();
  }

  let dayScrubSeq = 0; // guards against two overlapping click-driven day animations racing —
                        // a fresh click bumps this, so any in-flight older sequence stops itself.

  // Steps through every day between the currently active one and the day the user just clicked,
  // one at a time (e.g. Today -> +1 -> +2 -> +3), instead of jumping straight from the old day's
  // values to the new one, with a short pause between each real re-render (renderLayer, the same
  // Voronoi render every other day-change uses) — the scrubber's own highlighted pill advances
  // step by step too — so clicking "+3 days" visibly sweeps the map across each day in between,
  // rather than a single jump between two endpoints.
  async function animateThroughDays(targetIdx){
    const seq = ++dayScrubSeq;
    const scrubber = document.getElementById('dayScrubber');
    const step = targetIdx > activeDayIdx ? 1 : -1;
    while(activeDayIdx !== targetIdx){
      if(seq !== dayScrubSeq) return; // superseded by a newer click — stop cleanly, no snap-back
      activeDayIdx += step;
      scrubber.querySelectorAll('.filter-chip').forEach(c=>{
        c.classList.toggle('active', +c.dataset.day === activeDayIdx);
      });
      renderLayer(true);
      await new Promise(r => setTimeout(r, 450));
    }
  }

  function buildDayScrubber(){
    const scrubber = document.getElementById('dayScrubber');
    const labels = ['3 days ago','2 days ago','Yesterday','Today','+1 day','+2 days','+3 days'];
    scrubber.innerHTML = gridTimes.map((t,i)=>
      `<button type="button" class="filter-chip${i===activeDayIdx?' active':''}" data-day="${i}">${labels[i] || t}</button>`
    ).join('');
    scrubber.querySelectorAll('.filter-chip').forEach(chip=>{
      chip.onclick = ()=>{
        const targetIdx = +chip.dataset.day;
        if(targetIdx === activeDayIdx) return;
        animateThroughDays(targetIdx);
      };
    });
  }

  // ---------- LONG-TERM CLIMATE COMPARISON (Open-Meteo historical archive) ----------
  async function checkClimateNormals(lat, lon, recentDailyRainAvg, currentTemp){
    const el = document.getElementById('climateCompare');
    el.innerHTML = '<p style="font-size:13.5px;color:var(--ink-soft);">Pulling the long-term average&hellip;</p>';
    try{
      const now = new Date();
      const month = now.getMonth()+1; // 1-12
      const mm = String(month).padStart(2,'0');
      const monthName = now.toLocaleDateString('en-ZA', { month:'long' });
      const years = [1,2,3,4,5].map(n=>now.getFullYear()-n);
      const lastDay = new Date(now.getFullYear(), month, 0).getDate();
      const requests = years.map(y=>{
        const start = `${y}-${mm}-01`;
        const end = `${y}-${mm}-${String(lastDay).padStart(2,'0')}`;
        return fetch(om(`https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}&start_date=${start}&end_date=${end}&daily=precipitation_sum,temperature_2m_max,temperature_2m_min&timezone=auto`))
          .then(r=>r.json()).catch(()=>null);
      });
      const results = await Promise.all(requests);
      let rainDays = 0, rainSum = 0, tempDays = 0, tempSum = 0;
      results.forEach(r=>{
        if(!r || !r.daily) return;
        (r.daily.precipitation_sum||[]).forEach(v=>{ if(typeof v==='number'){ rainSum+=v; rainDays++; } });
        const mx = r.daily.temperature_2m_max||[], mn = r.daily.temperature_2m_min||[];
        for(let i=0;i<mx.length;i++){
          if(typeof mx[i]==='number' && typeof mn[i]==='number'){ tempSum += (mx[i]+mn[i])/2; tempDays++; }
        }
      });
      if(!rainDays && !tempDays){
        el.innerHTML = '<p class="log-empty">Long-term data isn\'t available for that location right now.</p>';
        return;
      }
      const avgDailyRain = rainDays ? rainSum/rainDays : null;
      const avgTemp = tempDays ? tempSum/tempDays : null;
      let rainCompare = '', tempCompare = '';
      if(avgDailyRain!==null && typeof recentDailyRainAvg==='number'){
        const diff = recentDailyRainAvg - avgDailyRain;
        rainCompare = Math.abs(diff) < 1 ? 'about typical for the time of year'
          : (diff > 0 ? `wetter than the ${monthName} average` : `drier than the ${monthName} average`);
      }
      if(avgTemp!==null && typeof currentTemp==='number'){
        const diff = currentTemp - avgTemp;
        tempCompare = Math.abs(diff) < 1.5 ? 'close to the usual temperature for this time of year'
          : (diff > 0 ? 'warmer than usual' : 'cooler than usual');
      }
      el.innerHTML = `
        <div class="wcard">
          A typical day in ${monthName} here sees about ${avgDailyRain!==null?avgDailyRain.toFixed(1):'n/a'}mm of rain and averages around ${avgTemp!==null?avgTemp.toFixed(1):'n/a'}&deg;C (based on the last 5 years).<br>
          Right now looks ${rainCompare||'—'}${tempCompare?', and '+tempCompare:''}.
        </div>
        <p class="climate-note">This compares recent daily conditions against the historical average for the month — a rough guide, not a precise seasonal forecast.</p>`;
    }catch(err){
      el.innerHTML = '<p class="log-empty">Couldn\'t reach the historical weather archive right now.</p>';
    }
  }

  // This site is for South African farmers, but plenty of SA town names are common words
  // reused all over the world (and some, like Rosendal, exist more than once even just inside
  // South Africa) — a plain top-1 geocoding match can silently hand back a namesake on another
  // continent (or the wrong province) with no indication anything went wrong. So: fetch several
  // candidates, prefer South African ones, and if it's genuinely ambiguous (more than one SA
  // match, or no SA match at all) show a pick-list instead of guessing.
  async function checkWeather(){
    hidePlaceSuggestions();
    const place = document.getElementById('weatherPlace').value.trim();
    const resultEl = document.getElementById('weatherResult');
    if(!place){ resultEl.innerHTML = '<p style="color:var(--rust);font-size:13.5px;">Type a town or region name first.</p>'; return; }
    resultEl.innerHTML = '<p style="font-size:13.5px;color:var(--ink-soft);">Looking that up&hellip;</p>';
    try{
      const geoRes = await fetch(om(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(place)}&count=10&language=en&format=json`));
      const geo = await geoRes.json();
      if(!geo.results || !geo.results.length){
        resultEl.innerHTML = '<p style="color:var(--rust);font-size:13.5px;">Couldn\'t find that location — try a nearby larger town name.</p>';
        return;
      }
      const regionMatches = dedupeCandidates(geo.results.filter(r => REGION_COUNTRY_CODES.has(r.country_code)));
      if(regionMatches.length === 1){
        proceedWithLocation(regionMatches[0]);
      } else if(regionMatches.length > 1){
        renderLocationPicker(regionMatches, `"${place}" matches more than one place in Southern Africa — which one did you mean?`);
      } else {
        renderLocationPicker(dedupeCandidates(geo.results).slice(0,6), `Couldn't find "${place}" in Southern Africa — did you mean one of these instead?`);
      }
    }catch(err){
      resultEl.innerHTML = '<p style="color:var(--rust);font-size:13.5px;">Couldn\'t reach the weather service right now — you can still use the self-check above without it.</p>';
    }
  }

  // The geocoding service's own dataset sometimes carries more than one record for the exact
  // same place (a data-quality quirk, not a real second town) — those showed up as a pick-list
  // of identical-looking "Rosendal — Eastern Cape, South Africa" rows with nothing to tell them
  // apart, which is confusing in a different way than the original bug. Collapse anything that
  // shares a name, province and near-enough coordinates (~1km) down to one entry.
  function dedupeCandidates(candidates){
    const seen = new Set();
    return candidates.filter(loc=>{
      const key = [loc.name, loc.admin1, loc.admin2, loc.latitude.toFixed(2), loc.longitude.toFixed(2)].join('|');
      if(seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function locationSubLabel(loc){
    const partsRaw = [loc.admin2, loc.admin1, loc.country].filter(Boolean);
    return partsRaw.filter((p,i)=>partsRaw.indexOf(p)===i); // dedupe adjacent-equal parts (e.g. admin2===admin1)
  }

  // ---------- Live search dropdown (typeahead) on the town/region field ----------
  // Eloise's explicit ask: suggestions should appear WHILE TYPING, like a normal search box —
  // not only after pressing "Show map & conditions" and then getting a pick-list if ambiguous.
  // This is a separate, earlier step: as soon as she's typed enough letters, a dropdown of real
  // places appears under the input (South African matches first, same as the rest of this page's
  // location logic) and clicking one goes straight to that place's map — no button press needed.
  // The existing checkWeather()/renderLocationPicker() flow (triggered by the button or Enter
  // with nothing highlighted in the dropdown) stays as a fallback for typing a full name and
  // hitting Enter without ever opening the dropdown.
  let placeSuggestDebounce = null;
  let placeSuggestSeq = 0;       // guards against a slower, older request overwriting a newer one
  let placeSuggestCandidates = [];
  let placeSuggestActiveIdx = -1;

  function hidePlaceSuggestions(){
    const box = document.getElementById('placeSuggestions');
    if(!box) return;
    box.hidden = true;
    box.innerHTML = '';
    placeSuggestCandidates = [];
    placeSuggestActiveIdx = -1;
  }

  function schedulePlaceSuggestions(query){
    clearTimeout(placeSuggestDebounce);
    if(query.trim().length < 2){ hidePlaceSuggestions(); return; }
    // A short debounce keeps this from firing a real network request on every single keystroke
    // while still feeling instant to type into.
    placeSuggestDebounce = setTimeout(()=> fetchPlaceSuggestions(query.trim()), 300);
  }

  async function fetchPlaceSuggestions(query){
    const seq = ++placeSuggestSeq;
    try{
      const res = await fetch(om(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=10&language=en&format=json`));
      const geo = await res.json();
      if(seq !== placeSuggestSeq) return; // a newer keystroke already superseded this request
      const results = geo.results || [];
      if(!results.length){ renderPlaceSuggestions([], query); return; }
      const regionMatches = dedupeCandidates(results.filter(r => REGION_COUNTRY_CODES.has(r.country_code)));
      const others = dedupeCandidates(results.filter(r => !REGION_COUNTRY_CODES.has(r.country_code)));
      // Southern African matches always sort first (this is a Southern Africa-focused tool) — a
      // few outside-the-region namesakes are still shown after them for context (e.g. Rosendal,
      // Norway), same "show every match, but make the right one easy to pick" approach as the
      // post-search picker already used, just live instead of gated behind pressing search.
      renderPlaceSuggestions(regionMatches.concat(others).slice(0, 8), query);
    }catch(err){
      if(seq !== placeSuggestSeq) return;
      hidePlaceSuggestions();
    }
  }

  function renderPlaceSuggestions(candidates, query){
    const box = document.getElementById('placeSuggestions');
    if(!box) return;
    placeSuggestCandidates = candidates;
    placeSuggestActiveIdx = -1;
    if(!candidates.length){
      box.innerHTML = `<div class="geo-suggest-empty">No matches yet for "${query}" &mdash; keep typing, or press Enter to search.</div>`;
      box.hidden = false;
      return;
    }
    const labelCounts = {};
    candidates.forEach(loc=>{ const l = loc.name+'|'+locationSubLabel(loc).join(', '); labelCounts[l] = (labelCounts[l]||0)+1; });
    box.innerHTML = candidates.map((loc, i)=>{
      const parts = locationSubLabel(loc);
      let sub = parts.join(', ');
      const label = loc.name+'|'+parts.join(', ');
      if(labelCounts[label] > 1){
        sub += ` (≈${Math.abs(loc.latitude).toFixed(1)}°${loc.latitude<0?'S':'N'}, ${Math.abs(loc.longitude).toFixed(1)}°${loc.longitude<0?'W':'E'})`;
      }
      const flag = loc.country_code === 'ZA' ? '' : `<span class="geo-suggest-flag">${loc.country || ''}</span>`;
      return `<div class="geo-suggest-item" data-idx="${i}"><span><strong>${loc.name}</strong>${sub ? ' — '+sub : ''}</span>${flag}</div>`;
    }).join('');
    box.hidden = false;
    box.querySelectorAll('.geo-suggest-item').forEach(item=>{
      // mousedown (not click) fires before the input's blur handler hides the dropdown, so a
      // click on a suggestion actually registers instead of the list disappearing out from under it.
      item.addEventListener('mousedown', e=>{ e.preventDefault(); selectPlaceSuggestion(+item.dataset.idx); });
    });
  }

  function setPlaceSuggestActive(idx){
    const box = document.getElementById('placeSuggestions');
    if(!box) return;
    const items = box.querySelectorAll('.geo-suggest-item');
    items.forEach(it=>it.classList.remove('active'));
    if(idx >= 0 && idx < items.length){
      items[idx].classList.add('active');
      items[idx].scrollIntoView({ block:'nearest' });
    }
    placeSuggestActiveIdx = idx;
  }

  function selectPlaceSuggestion(idx){
    const loc = placeSuggestCandidates[idx];
    if(!loc) return;
    document.getElementById('weatherPlace').value = loc.name;
    hidePlaceSuggestions();
    proceedWithLocation(loc);
  }

  function renderLocationPicker(candidates, noteText){
    const resultEl = document.getElementById('weatherResult');
    // Even after dedupeCandidates, two genuinely distinct small localities can still share the
    // same name + province + district — in that rarer case, add a coordinate hint so the two
    // rows aren't just identical text with no way to pick between them.
    const labelCounts = {};
    candidates.forEach(loc=>{ const l = loc.name+'|'+locationSubLabel(loc).join(', '); labelCounts[l] = (labelCounts[l]||0)+1; });
    const rows = candidates.map((loc, i)=>{
      const parts = locationSubLabel(loc);
      let sub = parts.join(', ');
      const label = loc.name+'|'+parts.join(', ');
      if(labelCounts[label] > 1){
        sub += ` (≈${Math.abs(loc.latitude).toFixed(1)}°${loc.latitude<0?'S':'N'}, ${Math.abs(loc.longitude).toFixed(1)}°${loc.longitude<0?'W':'E'})`;
      }
      const flag = loc.country_code === 'ZA' ? '' : `<span class="geo-pick-flag">${loc.country || ''}</span>`;
      return `<button type="button" class="geo-pick-btn" data-idx="${i}"><span><strong>${loc.name}</strong>${sub ? ' — '+sub : ''}</span>${flag}</button>`;
    }).join('');
    resultEl.innerHTML = `
      <div class="weather-result">
        <p class="geo-pick-note">${noteText}</p>
        <div class="geo-pick-list">${rows}</div>
      </div>`;
    resultEl.querySelectorAll('.geo-pick-btn').forEach(btn=>{
      btn.onclick = ()=> proceedWithLocation(candidates[+btn.dataset.idx]);
    });
  }

  async function proceedWithLocation(loc){
    const resultEl = document.getElementById('weatherResult');
    resultEl.innerHTML = '<p style="font-size:13.5px;color:var(--ink-soft);">Loading&hellip;</p>';
    try{
      // past_days=3 + forecast_days=4 gives 7 daily entries: [0-2]=past 3 days, [3]=today, [4-6]=next 3 days
      // DEVIATION, added during the my-farms.html integration step: tracker.html's own fetch here
      // never requested relative_humidity_2m_mean (it only arrived via the separate grid fetch a
      // few lines below). my-farms.html's original copy of this same fetch DID request it here too,
      // specifically so its Pest Watch pie chart (which reads lastWeatherSummary.humidityToday, not
      // the grid) would have a value for the single searched place. Adding it to this one shared
      // fetch costs nothing for tracker.html (an unused extra field in the response) and is required
      // for my-farms.html's kept, untouched Pest Watch code to keep working.
      const wxRes = await fetch(om(`https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}&current=temperature_2m,precipitation,weather_code&daily=precipitation_sum,weather_code,temperature_2m_max,temperature_2m_min,windspeed_10m_max,relative_humidity_2m_mean&past_days=3&forecast_days=4&timezone=auto`));
      const wx = await wxRes.json();
      const cur = wx.current || {};
      const daily = wx.daily || {};
      const dailySums = (daily.precipitation_sum || []).slice(0,3);
      const rainTotal = dailySums.reduce((a,b)=>a+(b||0),0);
      const temp = cur.temperature_2m;
      const condLabel = weatherCodeLabel(cur.weather_code);
      const placeName = [loc.name, loc.admin1, loc.country].filter(Boolean).join(', ');

      // ---- Stress map: fetch the same 7-day window across a small grid of nearby points ----
      try{
        const points = buildGrid(loc.latitude, loc.longitude);
        const latList = points.map(p=>p.lat).join(',');
        const lonList = points.map(p=>p.lon).join(',');
        // Error-checked the same way fetchGridBatch (the national-grid equivalent) already is --
        // added 2026-12-16 after Eloise reported the local map showing no shading at all, with no
        // explanation. Root cause: this fetch had NO error handling of its own. When Open-Meteo
        // rejects the request (its hourly free-tier rate limit is the common real-world case, but
        // any service error does this), the response body is an error object, not an array --
        // `Array.isArray(gridJson)` is then false, so `gridArr` became `[errorObject]`, and every
        // point's `.daily` fell through to `{}` via the `|| {}` guard below. computePointValue
        // correctly treats an empty `daily` as "no data" and excludes the point, so the Voronoi
        // tessellation silently got zero valid points and drew nothing -- a blank map with no clue
        // why, while the national grid's own identical failure mode already surfaces a clear,
        // retry-able message (see ensureNationalGridLoaded's catch). This now does the same here.
        let gridJson, gridFetchError = null;
        try{
          const gridRes = await fetch(om(`https://api.open-meteo.com/v1/forecast?latitude=${latList}&longitude=${lonList}&daily=precipitation_sum,temperature_2m_max,temperature_2m_min,windspeed_10m_max,weathercode,relative_humidity_2m_mean&past_days=3&forecast_days=4&timezone=auto`));
          gridJson = await gridRes.json();
          if(!gridRes.ok || gridJson.error){
            throw new Error(gridJson.reason || `weather service returned status ${gridRes.status}`);
          }
        }catch(e){ gridFetchError = e; }
        const gridArr = gridFetchError ? [] : (Array.isArray(gridJson) ? gridJson : [gridJson]);
        gridData = points.map((p,i)=>({ lat:p.lat, lon:p.lon, daily: (gridArr[i] && gridArr[i].daily) || {} }));
        gridTimes = (gridArr[0] && gridArr[0].daily && gridArr[0].daily.time) || [];
        setScopeStatus(gridFetchError
          ? 'Couldn’t load local stress-map data (' + (gridFetchError.message || 'unknown error') + ') — search again to retry.'
          : '');
        document.getElementById('mapControls').style.display = '';
        lastSearchedLatLon = [loc.latitude, loc.longitude];
        ensureMap(loc.latitude, loc.longitude);
        // Show the searched place's own name in a solid high-contrast label on hover — this does
        // NOT depend on the basemap's own place-name tiles (which often skip small towns), so the
        // one name a farmer actually typed is always legible no matter what the map shows. Was
        // permanently on-screen until 2026-09-25 — switched to hover-only after Eloise found the
        // equivalent permanent farm labels on My Farms cluttered the map and covered up icons and
        // content underneath; kept consistent here even though this page has no farm markers.
        if(searchedPlaceMarker){ stressMap.removeLayer(searchedPlaceMarker); }
        searchedPlaceMarker = L.marker([loc.latitude, loc.longitude], {
          icon: L.divIcon({ className: 'place-pin-icon', html: '📍', iconSize: [22,26], iconAnchor: [11,24] }),
          zIndexOffset: 1000
        }).bindTooltip(loc.admin1 ? `${loc.name}, ${loc.admin1}` : loc.name, { permanent: false, direction: 'top', offset: [0,-22], className: 'place-name-label' }).addTo(stressMap);
        backToLocalView();
        // Kick off the national grid fetch now, in the background, rather than waiting for the
        // user to actually zoom out far enough to need it — by the time (if ever) they do, it's
        // very likely already cached, so the local-field-to-choropleth swap in renderLayer() has
        // no visible delay. Errors are swallowed here on purpose (see ensureNationalGridLoaded);
        // a real failure just gets retried the next time a zoom crosses the threshold.
        ensureNationalGridLoaded();
        activeDayIdx = Math.min(3, gridTimes.length-1 >= 0 ? 3 : 0);
        buildDayScrubber();
        // The map container was hidden (display:none) until the line above, so Leaflet can still
        // have it cached at a stale/zero size on this very first render — the heat layer's own
        // point-aggregation math silently produces near-invisible colors when that happens (dots/
        // labels still look fine, since those reproject correctly later, but the heat canvas does
        // not self-correct). Render once now for an immediate best-effort view, then again right
        // after invalidateSize() once the browser has actually finished laying the container out.
        renderLayer();
        setTimeout(()=>{ if(stressMap){ stressMap.invalidateSize(); renderLayer(); } }, 150);
      }catch(mapErr){
        document.getElementById('mapControls').style.display = 'none';
      }

      let flags = '';
      const flagTexts = []; // plain-text versions of the same flags, for the PDF export
      if(rainTotal < 5){ flags += '<div class="weather-flag">It\'s been dry there over the last 3 days — consistent with drought stress if that matches what you\'re seeing.</div>'; flagTexts.push('Dry over the last 3 days — consistent with drought stress.'); }
      if(rainTotal > 30){ flags += '<div class="weather-flag">There\'s been significant rain there recently — waterlogging is plausible, especially in poorly-drained spots.</div>'; flagTexts.push('Significant rain recently — waterlogging is plausible in poorly-drained spots.'); }
      if(typeof temp === 'number' && temp >= 32){ flags += '<div class="weather-flag">That\'s a hot current reading — heat stress is plausible, especially paired with dry soil.</div>'; flagTexts.push('Hot current reading — heat stress is plausible, especially with dry soil.'); }
      if(typeof temp === 'number' && temp <= 5){ flags += '<div class="weather-flag">That\'s a cold current reading — chilling or frost damage is plausible for sensitive crops.</div>'; flagTexts.push('Cold current reading — chilling or frost damage is plausible for sensitive crops.'); }
      if(fireScore((daily.precipitation_sum||[])[3], (daily.temperature_2m_max||[])[3], (daily.windspeed_10m_max||[])[3]) >= 0.75){ flags += '<div class="weather-flag">Dry, hot and/or windy conditions there right now — elevated fire risk (see the Fire risk map layer).</div>'; flagTexts.push('Dry, hot and/or windy conditions — elevated fire risk (see the Fire risk map layer).'); }

      // Snapshot of today, kept for the PDF export and the share text — independent of whatever
      // day the map scrubber happens to be on right now.
      const tMaxToday = (daily.temperature_2m_max || [])[3];
      const tMinToday = (daily.temperature_2m_min || [])[3];
      const rainToday = (daily.precipitation_sum || [])[3];
      const windToday = (daily.windspeed_10m_max || [])[3];
      // DEVIATION, added during the my-farms.html integration step -- see the comment on the wxRes
      // fetch above for why this field exists at all; tracker.html's UI never reads it.
      const humidityToday = (daily.relative_humidity_2m_mean || [])[3];
      lastWeatherSummary = {
        placeName, temp, condLabel, rainTotal,
        tMax: tMaxToday, tMin: tMinToday, rainToday, windToday, humidityToday,
        droughtToday: droughtScore(rainToday, tMaxToday),
        fireToday: fireScore(rainToday, tMaxToday, windToday),
        flags: flagTexts,
        dateStr: new Date().toISOString().slice(0,10)
      };
      // DEVIATION: new emit, not in tracker.html -- lets a host page react to a resolved search
      // (e.g. to show its own farm-specific UI) without this module calling back by name. `gridData`
      // is included (added during the my-farms.html integration step) so a host page that needs the
      // raw per-point grid (e.g. my-farms.html's untouched, already-dead Pest Watch map code, kept
      // only because its own DOM nodes no longer exist) can mirror it without reaching into the
      // engine's closure directly.
      emit('searchResolved', { loc, summary: lastWeatherSummary, gridData });

      // Next 3 days forecast (indices 4,5,6 of the 7-day daily array)
      let forecastHtml = '';
      const times = daily.time || [];
      const fRain = daily.precipitation_sum || [];
      const fCode = daily.weather_code || [];
      const fMax = daily.temperature_2m_max || [];
      const fMin = daily.temperature_2m_min || [];
      const forecastIdx = [4,5,6].filter(i => i < times.length);
      if(forecastIdx.length){
        let forecastRainTotal = 0;
        const cards = forecastIdx.map(i=>{
          const d = new Date(times[i] + 'T00:00:00');
          const dayLabel = d.toLocaleDateString('en-ZA', { weekday:'short', day:'numeric', month:'short' });
          const rain = fRain[i] || 0;
          forecastRainTotal += rain;
          const tMax = typeof fMax[i]==='number' ? Math.round(fMax[i]) : '?';
          const tMin = typeof fMin[i]==='number' ? Math.round(fMin[i]) : '?';
          return `
            <div class="forecast-day">
              <div class="fd-date">${dayLabel}</div>
              <div class="fd-cond">${weatherCodeLabel(fCode[i])}</div>
              <div>${tMin}&ndash;${tMax}&deg;C</div>
              <div class="fd-rain">${rain.toFixed(1)}mm expected</div>
            </div>`;
        }).join('');
        let forecastFlag = '';
        if(forecastRainTotal > 30) forecastFlag = '<div class="weather-flag">Significant rain is forecast over the next 3 days — worth checking drainage before it arrives if waterlogging has been an issue.</div>';
        else if(forecastRainTotal < 2) forecastFlag = '<div class="weather-flag">Little to no rain forecast over the next 3 days — dry conditions look set to continue.</div>';
        forecastHtml = `
          <div class="forecast-heading">Next 3 days</div>
          <div class="forecast-row">${cards}</div>
          ${forecastFlag}`;
      }

      resultEl.innerHTML = `
        <div class="weather-result">
          <div class="wcard">
            <strong>${placeName}</strong> — currently ${typeof temp==='number' ? temp.toFixed(1)+'°C' : 'n/a'}, ${condLabel}.<br>
            Rainfall over the last 3 days: ${rainTotal.toFixed(1)}mm.
          </div>
          ${flags}
          ${forecastHtml}
        </div>`;

      checkClimateNormals(loc.latitude, loc.longitude, rainTotal/Math.max(1,dailySums.length), temp);
    }catch(err){
      resultEl.innerHTML = '<p style="color:var(--rust);font-size:13.5px;">Couldn\'t reach the weather service right now — you can still use the self-check above without it.</p>';
    }
  }
  document.getElementById('weatherBtn').onclick = checkWeather;
  (function(){
    const placeInput = document.getElementById('weatherPlace');
    placeInput.addEventListener('input', ()=> schedulePlaceSuggestions(placeInput.value));
    placeInput.addEventListener('keydown', e=>{
      const box = document.getElementById('placeSuggestions');
      const suggestionsOpen = box && !box.hidden && placeSuggestCandidates.length > 0;
      if(e.key === 'ArrowDown'){
        if(suggestionsOpen){ e.preventDefault(); setPlaceSuggestActive(Math.min(placeSuggestActiveIdx+1, placeSuggestCandidates.length-1)); }
      } else if(e.key === 'ArrowUp'){
        if(suggestionsOpen){ e.preventDefault(); setPlaceSuggestActive(Math.max(placeSuggestActiveIdx-1, 0)); }
      } else if(e.key === 'Enter'){
        if(suggestionsOpen){
          // Enter with nothing arrow-highlighted picks the top suggestion — the same "just hit
          // enter on the obvious match" behavior as a normal search box's autocomplete.
          e.preventDefault();
          selectPlaceSuggestion(placeSuggestActiveIdx >= 0 ? placeSuggestActiveIdx : 0);
        } else {
          checkWeather();
        }
      } else if(e.key === 'Escape'){
        hidePlaceSuggestions();
      }
    });
    // A short delay (rather than hiding immediately) lets a suggestion's own mousedown handler
    // above fire first — otherwise the dropdown would vanish before the click on it registers.
    placeInput.addEventListener('blur', ()=> setTimeout(hidePlaceSuggestions, 150));
  })();


  // ---------- PDF EXPORT (today's snapshot — no map screenshot: canvas-exporting Leaflet's
  // OpenStreetMap/Esri tiles is unreliable, since those tile servers don't send the CORS
  // headers a browser needs to read pixels back out of a <canvas> afterwards) ----------
  document.getElementById('exportPdfBtn').onclick = function(){
    const statusEl = document.getElementById('shareStatus');
    if(!lastWeatherSummary){
      statusEl.textContent = 'Search a location above first, then export.';
      return;
    }
    if(typeof window.jspdf === 'undefined'){
      statusEl.textContent = 'PDF export isn\'t available right now — try refreshing the page.';
      return;
    }
    statusEl.textContent = '';
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF();
    const s = lastWeatherSummary;
    let y = 20;
    doc.setFont('helvetica','bold'); doc.setFontSize(16); doc.setTextColor(20);
    doc.text('Scout & Spray — Abiotic Stress Snapshot', 14, y); y += 8;
    doc.setFont('helvetica','normal'); doc.setFontSize(10); doc.setTextColor(110);
    doc.text(`Generated ${new Date().toLocaleString('en-ZA')}`, 14, y); y += 10;

    doc.setTextColor(20);
    doc.setFont('helvetica','bold'); doc.setFontSize(13);
    doc.text(s.placeName, 14, y); y += 8;
    doc.setFont('helvetica','normal'); doc.setFontSize(11);
    const lines = [
      `Current: ${typeof s.temp==='number' ? s.temp.toFixed(1)+'°C' : 'n/a'}, ${s.condLabel}`,
      `Today's high / low: ${typeof s.tMax==='number' ? Math.round(s.tMax) : 'n/a'}°C / ${typeof s.tMin==='number' ? Math.round(s.tMin) : 'n/a'}°C`,
      `Rainfall, last 3 days: ${s.rainTotal.toFixed(1)}mm`,
      `Today's forecast rain: ${typeof s.rainToday==='number' ? s.rainToday.toFixed(1)+'mm' : 'n/a'}`,
      `Today's max wind: ${typeof s.windToday==='number' ? Math.round(s.windToday)+'km/h' : 'n/a'}`,
      `Approximate drought-risk proxy today: ${typeof s.droughtToday==='number' ? Math.round(s.droughtToday*100)+'/100' : 'n/a'}`,
      `Approximate fire-risk proxy today: ${typeof s.fireToday==='number' ? Math.round(s.fireToday*100)+'/100' : 'n/a'}`
    ];
    lines.forEach(line=>{ doc.text(line, 14, y); y += 7; });
    y += 3;

    if(s.flags && s.flags.length){
      doc.setFont('helvetica','bold'); doc.text('Notes:', 14, y); y += 7;
      doc.setFont('helvetica','normal');
      s.flags.forEach(f=>{
        const wrapped = doc.splitTextToSize('• ' + f, 180);
        doc.text(wrapped, 14, y); y += wrapped.length * 6;
      });
      y += 3;
    }

    // DEVIATION: tracker.html read its own page-global `lastDiagnosisResult` directly here. Self-check
    // stays out of this module, so this now calls the snapshotExtra() hook a host page registers via
    // setSnapshotExtra(fn) -- same PDF layout/behavior, just sourced through a seam instead of a name.
    const extra = typeof snapshotExtra === 'function' ? snapshotExtra() : null;
    if(extra){
      doc.setFont('helvetica','bold'); doc.text('Your latest self-check:', 14, y); y += 7;
      doc.setFont('helvetica','normal');
      const wrapped = doc.splitTextToSize(`${extra.label} — ${extra.text}`, 180);
      doc.text(wrapped, 14, y); y += wrapped.length * 6 + 3;
    }

    doc.setFontSize(9); doc.setTextColor(130);
    const footWrapped = doc.splitTextToSize('This is a self-assessment / concept-preview tool, not a lab diagnosis or an official weather or drought service. Weather data: Open-Meteo.', 180);
    doc.text(footWrapped, 14, 280);

    doc.save(`scout-spray-stress-snapshot-${s.dateStr}.pdf`);
  };

  // ---------- SHARE (URL-intent links, no backend — so the social preview card that shows when
  // a link is pasted is the site's one generic image, not a live snapshot of that day's map;
  // that would need a small server, like Whispering Woods' dynamic-share-image setup) ----------
  function currentShareUrl(){
    const place = document.getElementById('weatherPlace').value.trim();
    const url = new URL(location.href);
    url.search = '';
    if(place) url.searchParams.set('place', place);
    return url.toString();
  }
  function shareText(){
    const s = lastWeatherSummary;
    if(s) return `${s.placeName} — currently ${typeof s.temp==='number' ? s.temp.toFixed(1)+'°C' : 'n/a'}, ${s.condLabel}. See the live stress map:`;
    // DEVIATION, added during the my-farms.html integration step: tracker.html hardcoded this
    // fallback string; my-farms.html's own original copy of this same function had a different one
    // ("...My Farms:" instead of "...Abiotic Stress Tracker:"). Rather than silently showing
    // tracker.html's own wording on every host page, it's now opts.shareFallbackText, defaulting to
    // tracker.html's exact original string so tracker.html itself (once migrated) sees no change.
    return shareFallbackText;
  }
  document.getElementById('shareWhatsappBtn').onclick = ()=>{
    window.open(`https://wa.me/?text=${encodeURIComponent(shareText() + ' ' + currentShareUrl())}`, '_blank');
  };
  document.getElementById('shareTwitterBtn').onclick = ()=>{
    window.open(`https://twitter.com/intent/tweet?text=${encodeURIComponent(shareText())}&url=${encodeURIComponent(currentShareUrl())}`, '_blank');
  };
  document.getElementById('shareFacebookBtn').onclick = ()=>{
    window.open(`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(currentShareUrl())}`, '_blank');
  };
  document.getElementById('shareEmailBtn').onclick = ()=>{
    window.location.href = `mailto:?subject=${encodeURIComponent('Scout & Spray stress map')}&body=${encodeURIComponent(shareText() + '\n\n' + currentShareUrl())}`;
  };
  document.getElementById('shareCopyBtn').onclick = async function(){
    const statusEl = document.getElementById('shareStatus');
    try{
      await navigator.clipboard.writeText(currentShareUrl());
      statusEl.textContent = 'Link copied!';
      setTimeout(()=>{ if(statusEl.textContent==='Link copied!') statusEl.textContent=''; }, 2500);
    }catch(e){
      statusEl.textContent = currentShareUrl();
    }
  };
  if(navigator.share){
    const nativeBtn = document.getElementById('shareNativeBtn');
    nativeBtn.style.display = '';
    nativeBtn.onclick = ()=>{
      navigator.share({ title: 'Scout & Spray', text: shareText(), url: currentShareUrl() }).catch(()=>{});
    };
  }

  // A link with ?place=<town> reopens straight to that search, so a shared/emailed link
  // actually shows the recipient the same place instead of just the blank tracker page.
  (function(){
    const sharedPlace = new URLSearchParams(location.search).get('place');
    if(sharedPlace){
      document.getElementById('weatherPlace').value = sharedPlace;
      checkWeather();
    }
  })();


  return {
    // -- event subscription --
    on,                        // on(eventName, cb): 'layerChanged' | 'searchResolved' | 'nationalGridLoaded' | 'mapClick'
    // -- layer registries (call before the host page's first search) --
    registerLayerGroup,        // registerLayerGroup(label, entries, {premium}): adds an optgroup to the layer <select>
    registerLayerDefinition,   // registerLayerDefinition(key, {rawStops, intensityFn, legend, label, premium, compute}): defines/extends a layer
    // -- host-page map additions, without ever touching stressMap directly --
    addOverlayLayerGroup,       // addOverlayLayerGroup(name): returns an L.layerGroup already added to the map
    // -- self-check integration seam (self-check itself stays out of this module) --
    setSnapshotExtra: function(fn){ snapshotExtra = fn; }, // setSnapshotExtra(fn): fn() => {label,text} appended to the PDF export, or null for none
    // -- read-only utility methods, exposed exactly as requested --
    computePointValue,          // computePointValue(pt, layerKey, dayIdx): the per-point value/color/label for any layer
    fetchGridBatch,              // fetchGridBatch(points): batched Open-Meteo fetch for an arbitrary point list
    getProvincePolyPieces,       // getProvincePolyPieces(): cached, pre-split real SA province Polygon pieces (+ bbox) used for clipping
    turfGeomToLatLngPolys,        // turfGeomToLatLngPolys(geom): turf geometry -> array of Leaflet-ready [lat,lon] ring arrays
    bboxesOverlap,                 // bboxesOverlap(a, b): cheap bounding-box overlap test used before a real turf.intersect call
    bandIndex,                      // bandIndex(value, bands): which legend band a value falls into, for a given layer's BANDS entry
    // -- NEW, added during my-farms.html integration, flagged for review (not in the original list) --
    getBands,                        // getBands(layerKey): the [[threshold,color],...] band array computePointValue/bandIndex colors against
    getLegend,                        // getLegend(layerKey): the {title, items} legend entry registered for a layer (intrinsic or custom)
    getRawStops,                       // getRawStops(layerKey): the raw (un-normalized) [[rawValue,color],...] thresholds for a layer
    hasMap: function(){ return !!stressMap; },  // hasMap(): whether ensureMap has created the Leaflet map yet
    ensureMap,                                   // ensureMap(lat, lon): create (or recenter) the map with no search/grid data -- for "show the map before any search" flows
    invalidateSize: function(){ if(stressMap) stressMap.invalidateSize(); }, // invalidateSize(): tell Leaflet to recheck the container's size after it was just shown/resized
    ensureNationalGridLoaded,                     // ensureNationalGridLoaded(): kick off (or await, if already in flight) the shared national-grid fetch; resolves once nationalGridData is populated
    search: proceedWithLocation,                  // search(loc): run a full location search exactly as the weather-search box does, given a resolved {name, admin1, country, country_code, latitude, longitude} -- needed so a host page can jump straight to a saved location without re-geocoding by name
    // -- NEW, added during index.html integration, flagged for review (not in the original list) --
    switchToNationalView,                          // switchToNationalView(scopeId?): recenter + load-national-grid-if-needed, same as the in-map View dropdown. scopeId is one of VIEW_SCOPES' keys ('southern-africa' | 'south-africa' | 'namibia' | 'botswana' | 'zimbabwe' | 'mozambique'); omitted or unrecognized defaults to 'southern-africa' (the original whole-region behavior). async, no-ops if already on that exact scope or mid-switch. Caller must check hasMap() first -- it calls stressMap.fitBounds() with no null-check, same as the in-map control that previously only existed once a map was already on screen.
    switchToLocalView,                              // switchToLocalView(): same recenter-to-the-searched-point behavior as the in-map "Local area" scope button; self-guards (no-ops) if there's no lastSearchedLatLon yet or already local.
    getViewScope: function(){ return viewScope; },  // getViewScope(): 'local' | one of VIEW_SCOPES' keys -- current scope, so a host page's own scope-toggle UI can mirror the in-map control's state after calling either switch method above (switchToNationalView can fail/no-op internally, e.g. national grid load error, without throwing, so this is the only reliable way to know what actually happened)
    getViewScopes: function(){ return VIEW_SCOPES; } // getViewScopes(): the same {id: {label, bounds}} lookup the in-map dropdown builds its own options from, so a host page's page-level scope UI (index.html's dropdown) can build matching options without hand-duplicating the list of countries/labels a second time
  };
}
