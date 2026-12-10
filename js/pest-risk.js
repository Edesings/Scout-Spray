/* Pest Risk — shared module, added 2026-11-16.
 *
 * Eloise asked to move the "percentage possibility of this pest/disease in your area" idea out
 * of the My Farms pie chart (which only ever covered 6 pests) and into the Pest & Disease
 * Library instead, covering all 38 entries there. She chose, when asked:
 *   - write a risk formula for every pest/disease in the library (not just the ones that already
 *     had one for the map's pest-risk layers), so every entry can show a number;
 *   - have the Library read the SAME last-searched location/weather that My Farms already has,
 *     via localStorage, rather than building a second location picker on the Library page;
 *   - hide (not delete) the My Farms pie chart for now — it may come back reworked later.
 *
 * Same honesty convention as the existing fallArmywormScore/redSpiderMiteScore/aphidScore/
 * africanBollwormScore/diamondbackMothScore/fruitFlyScore functions already in my-farms.html's
 * map-layer code (left untouched, still powering the live Pest risk map layers — this file does
 * NOT replace those, it's a separate, library-scoped set so nothing already working is touched):
 * every number here is a CLEARLY-LABELED COMPUTED PROXY from today's temperature, humidity, and
 * rainfall at one place, grounded in the real weather-driver each pest's own Library entry (or,
 * where the Library's prose doesn't spell out a driver, standard documented entomology/plant
 * pathology for that organism) — never an official forecast, never a multi-week outbreak
 * prediction, and never pretending to a precision the inputs don't support.
 */
(function(){
  'use strict';

  function clamp01(v){ return Math.max(0, Math.min(1, (typeof v === 'number' && isFinite(v)) ? v : 0)); }
  // Peaks at `center`, falls off linearly over `spread` on either side -- for pests/diseases that
  // favor a specific mild/moderate band rather than "more is always worse".
  function peakFactor(v, center, spread){ return Math.max(0, 1 - Math.abs(v-center)/spread); }
  // Rises linearly from 0 at `lo` to 1 at `hi` -- for drivers where more is simply worse (e.g.
  // hotter, wetter) up to a point where it's already maxed out.
  function monoUp(v, lo, hi){ return clamp01((v-lo)/(hi-lo)); }
  // Falls linearly from 1 at `lo` to 0 at `hi` -- for drivers where LESS is worse (e.g. drier
  // favors spider mites, so low humidity should raise the score).
  function monoDown(v, lo, hi){ return clamp01((hi-v)/(hi-lo)); }

  function nums(humidity, tMax, rain){
    return {
      h: typeof humidity === 'number' ? humidity : 50,
      t: typeof tMax === 'number' ? tMax : 22,
      r: typeof rain === 'number' ? rain : 0
    };
  }

  // id -> (humidity, tMax, rain) -> 0..1. Keyed to match library.html / my-farms.html's PESTS /
  // PLANNER_PESTS ids exactly (both arrays share the same 38 ids).
  var SCORERS = {

    // ---------- garden pests & diseases (the original 14) ----------

    // Mirrors the map layer's own aphidScore exactly -- same organism/behavior, just evaluated
    // against whichever garden crop the Library entry is attached to. Mild temp + moderate
    // humidity sweet spot; heavy rain physically knocks numbers back (real, documented effect).
    aphids: function(humidity, tMax, rain){
      var n = nums(humidity, tMax, rain);
      var tempFactor = peakFactor(n.t, 21, 15);
      var humidityFactor = peakFactor(n.h, 60, 40);
      var rainSuppression = monoDown(n.r, 0, 18);
      return Math.min(1, tempFactor*0.45 + humidityFactor*0.25 + rainSuppression*0.30);
    },
    // Library: "populations explode in warm greenhouse-like conditions". Warm + humid, mild rain
    // suppression (same physical knock-down effect as aphids, just weighted lower -- whitefly
    // clings to leaf undersides more effectively than aphids do).
    whitefly: function(humidity, tMax, rain){
      var n = nums(humidity, tMax, rain);
      var tempFactor = monoUp(n.t, 18, 32);
      var humidityFactor = peakFactor(n.h, 65, 40);
      var rainSuppression = monoDown(n.r, 0, 20);
      return Math.min(1, tempFactor*0.5 + humidityFactor*0.35 + rainSuppression*0.15);
    },
    // Library: "hot, dry, dusty conditions are their favorite environment". Mirrors the map
    // layer's redSpiderMiteScore exactly.
    spidermites: function(humidity, tMax){
      var n = nums(humidity, tMax);
      var tempFactor = monoUp(n.t, 24, 40);
      var dryFactor = monoDown(n.h, 15, 55);
      return Math.min(1, tempFactor*0.55 + dryFactor*0.45);
    },
    // Library: adults emerge "in early-to-mid summer"; grubs need damp soil over winter. Warm
    // temp is the main adult-activity driver; a little rain mildly helps (soil moisture for
    // grubs) without dominating the score.
    jbeetle: function(humidity, tMax, rain){
      var n = nums(humidity, tMax, rain);
      var tempFactor = peakFactor(n.t, 28, 12);
      var rainFactor = monoUp(n.r, 0, 15);
      return Math.min(1, tempFactor*0.65 + rainFactor*0.35);
    },
    // Small white/yellow butterflies lay eggs during warm (not scorching) weather; moderate rain
    // mildly suppresses tiny newly-hatched larvae.
    cabbageworm: function(humidity, tMax, rain){
      var n = nums(humidity, tMax, rain);
      var tempFactor = peakFactor(n.t, 24, 14);
      var rainSuppression = monoDown(n.r, 0, 20);
      return Math.min(1, tempFactor*0.7 + rainSuppression*0.3);
    },
    // Library: "hide in mulch and plant debris... during the day" -- a warm-season pest that
    // favors drier conditions (damp mulch they already have regardless; heat and dryness drive
    // overall activity and reproduction more).
    squashbug: function(humidity, tMax){
      var n = nums(humidity, tMax);
      var tempFactor = monoUp(n.t, 20, 34);
      var dryFactor = monoDown(n.h, 30, 70);
      return Math.min(1, tempFactor*0.65 + dryFactor*0.35);
    },
    // Library: "almost always worse after rain or irrigation"; cool, damp conditions. The most
    // directly rain-driven entry in the whole list.
    slugs: function(humidity, tMax, rain){
      var n = nums(humidity, tMax, rain);
      var rainFactor = monoUp(n.r, 0, 15);
      var humidityFactor = monoUp(n.h, 50, 90);
      var tempFactor = peakFactor(n.t, 18, 12);
      return Math.min(1, rainFactor*0.45 + humidityFactor*0.25 + tempFactor*0.30);
    },
    // Library: "doesn't need free water on the leaf... thrives in humid air with dry leaf
    // surfaces" -- unlike most fungi, actual rain/leaf-wetness mildly SUPPRESSES this one rather
    // than helping it; humid air is what matters.
    mildew: function(humidity, tMax, rain){
      var n = nums(humidity, tMax, rain);
      var humidityFactor = monoUp(n.h, 50, 90);
      var rainSuppression = monoDown(n.r, 0, 10);
      var tempFactor = peakFactor(n.t, 24, 12);
      return Math.min(1, humidityFactor*0.45 + rainSuppression*0.25 + tempFactor*0.30);
    },
    // Library: "spreads fastest in cool, wet weather". Classic late-blight-style profile: cool
    // temp, high humidity, real rain.
    blight: function(humidity, tMax, rain){
      var n = nums(humidity, tMax, rain);
      var tempFactor = peakFactor(n.t, 19, 10);
      var humidityFactor = monoUp(n.h, 55, 95);
      var rainFactor = monoUp(n.r, 0, 15);
      return Math.min(1, tempFactor*0.3 + humidityFactor*0.35 + rainFactor*0.35);
    },
    // Library: spores "need several hours of continuous leaf wetness". Warmer than blight (black
    // spot's documented optimum is mid-to-high 20s C) but still needs real moisture.
    blackspot: function(humidity, tMax, rain){
      var n = nums(humidity, tMax, rain);
      var tempFactor = peakFactor(n.t, 26, 12);
      var humidityFactor = monoUp(n.h, 60, 95);
      var rainFactor = monoUp(n.r, 0, 12);
      return Math.min(1, tempFactor*0.25 + humidityFactor*0.35 + rainFactor*0.40);
    },
    // Library doesn't state a specific weather driver for scale -- real documented pattern is
    // warm weather plus drought-stressed plants, so this is the softest-grounded formula here,
    // weighted toward temp+dryness but deliberately not claiming more precision than that.
    scale: function(humidity, tMax){
      var n = nums(humidity, tMax);
      var tempFactor = monoUp(n.t, 20, 34);
      var dryFactor = monoDown(n.h, 30, 70);
      return Math.min(1, tempFactor*0.6 + dryFactor*0.4);
    },
    // Real, widely documented pattern: thrips populations build fastest in hot, dry spells.
    thrips: function(humidity, tMax){
      var n = nums(humidity, tMax);
      var tempFactor = monoUp(n.t, 22, 36);
      var dryFactor = monoDown(n.h, 25, 65);
      return Math.min(1, tempFactor*0.55 + dryFactor*0.45);
    },
    // Hornworm moths (Manduca spp.) fly and lay eggs on warm summer nights; moderate humidity,
    // no strong documented rain effect.
    hornworm: function(humidity, tMax){
      var n = nums(humidity, tMax);
      var tempFactor = peakFactor(n.t, 27, 12);
      var humidityFactor = peakFactor(n.h, 55, 35);
      return Math.min(1, tempFactor*0.65 + humidityFactor*0.35);
    },
    // Warm-season beetle, moderate humidity; most active once the weather is reliably warm.
    cucbeetle: function(humidity, tMax){
      var n = nums(humidity, tMax);
      var tempFactor = monoUp(n.t, 20, 33);
      var humidityFactor = peakFactor(n.h, 55, 35);
      return Math.min(1, tempFactor*0.6 + humidityFactor*0.4);
    },
    // Library: "most active on warm, sunny afternoons" -- warm and dry (sunny correlates with
    // low humidity) is the clearest driver stated.
    fleabeetle: function(humidity, tMax){
      var n = nums(humidity, tMax);
      var tempFactor = monoUp(n.t, 18, 30);
      var dryFactor = monoDown(n.h, 30, 70);
      return Math.min(1, tempFactor*0.6 + dryFactor*0.4);
    },

    // ---------- field crops: maize ----------

    // Same organism/behavior as the map layer's fallArmywormScore -- warm + humid, same shape.
    armyworm: function(humidity, tMax){
      var n = nums(humidity, tMax);
      var tempFactor = peakFactor(n.t, 27, 14);
      var humidityFactor = monoUp(n.h, 40, 85);
      return Math.min(1, tempFactor*0.6 + humidityFactor*0.4);
    },
    // Same species group as the map layer's africanBollwormScore (Helicoverpa) -- hot, moderately
    // humid, skewed hotter than armyworm.
    cornearworm: function(humidity, tMax){
      var n = nums(humidity, tMax);
      var tempFactor = monoUp(n.t, 20, 36);
      var humidityFactor = monoUp(n.h, 35, 80);
      return Math.min(1, tempFactor*0.55 + humidityFactor*0.45);
    },
    // Rhopalosiphum maidis is documented to build up fastest in hot, DRY conditions (unlike many
    // garden aphids) -- drought-stressed corn is consistently the worst-hit.
    cornleafaphid: function(humidity, tMax){
      var n = nums(humidity, tMax);
      var tempFactor = monoUp(n.t, 22, 34);
      var dryFactor = monoDown(n.h, 35, 70);
      return Math.min(1, tempFactor*0.5 + dryFactor*0.5);
    },
    // Library: "wet, humid weather... favor buildup". Moderate temp, real moisture needed for
    // the lesions to spread.
    nclb: function(humidity, tMax, rain){
      var n = nums(humidity, tMax, rain);
      var tempFactor = peakFactor(n.t, 23, 10);
      var humidityFactor = monoUp(n.h, 60, 95);
      var rainFactor = monoUp(n.r, 0, 12);
      return Math.min(1, tempFactor*0.25 + humidityFactor*0.35 + rainFactor*0.40);
    },
    // Common corn rust's documented optimum is a cool-moderate band (~16-23C) with high humidity
    // or dew -- cooler than most of the other fungal diseases here.
    cornrust: function(humidity, tMax){
      var n = nums(humidity, tMax);
      var tempFactor = peakFactor(n.t, 19, 9);
      var humidityFactor = monoUp(n.h, 65, 95);
      return Math.min(1, tempFactor*0.4 + humidityFactor*0.6);
    },

    // ---------- field crops: soybean ----------

    // Library is explicit: "populations can double in under three days under warm, dry
    // conditions" -- warm + dry, the opposite pattern from a garden aphid.
    soybeanaphid: function(humidity, tMax){
      var n = nums(humidity, tMax);
      var tempFactor = monoUp(n.t, 22, 34);
      var dryFactor = monoDown(n.h, 35, 70);
      return Math.min(1, tempFactor*0.5 + dryFactor*0.5);
    },
    // Overwintering adults become active as soil and air warm in spring; moderate humidity.
    beanleafbeetle: function(humidity, tMax){
      var n = nums(humidity, tMax);
      var tempFactor = monoUp(n.t, 18, 30);
      var humidityFactor = peakFactor(n.h, 55, 35);
      return Math.min(1, tempFactor*0.6 + humidityFactor*0.4);
    },
    // Mobile, warm-season bug, fairly broad temperature tolerance; no strong documented rain
    // effect on this one.
    stinkbug: function(humidity, tMax){
      var n = nums(humidity, tMax);
      var tempFactor = monoUp(n.t, 20, 33);
      var humidityFactor = peakFactor(n.h, 55, 40);
      return Math.min(1, tempFactor*0.6 + humidityFactor*0.4);
    },
    // Library: infection needs fallen petals to "stay wet long enough to germinate" -- real
    // moisture/humidity at flowering, and Sclerotinia's documented optimum is cool-moderate
    // (high heat actually suppresses it).
    whitemold: function(humidity, tMax, rain){
      var n = nums(humidity, tMax, rain);
      var tempFactor = peakFactor(n.t, 21, 9);
      var humidityFactor = monoUp(n.h, 65, 95);
      var rainFactor = monoUp(n.r, 0, 12);
      return Math.min(1, tempFactor*0.25 + humidityFactor*0.35 + rainFactor*0.40);
    },
    // SDS is a soilborne root fungus favored by ample rainfall/wet, compacted soil through the
    // season -- rain and humidity are the real driver here, moderate temp.
    sds: function(humidity, tMax, rain){
      var n = nums(humidity, tMax, rain);
      var tempFactor = peakFactor(n.t, 22, 12);
      var humidityFactor = monoUp(n.h, 55, 90);
      var rainFactor = monoUp(n.r, 0, 15);
      return Math.min(1, tempFactor*0.25 + humidityFactor*0.30 + rainFactor*0.45);
    },

    // ---------- field crops: wheat ----------

    // Wheat leaf rust's documented optimum (~15-25C with free moisture) is milder and
    // warmer-tolerant than stripe rust.
    leafrust: function(humidity, tMax){
      var n = nums(humidity, tMax);
      var tempFactor = peakFactor(n.t, 20, 10);
      var humidityFactor = monoUp(n.h, 60, 95);
      return Math.min(1, tempFactor*0.4 + humidityFactor*0.6);
    },
    // Library is explicit: "favors cool, moist conditions" -- cooler peak than leaf rust,
    // matching its real documented ~10-15C optimum.
    striperust: function(humidity, tMax){
      var n = nums(humidity, tMax);
      var tempFactor = peakFactor(n.t, 13, 8);
      var humidityFactor = monoUp(n.h, 65, 95);
      return Math.min(1, tempFactor*0.4 + humidityFactor*0.6);
    },
    // Library is explicit: infects "during flowering in warm, humid weather".
    fhb: function(humidity, tMax){
      var n = nums(humidity, tMax);
      var tempFactor = peakFactor(n.t, 26, 10);
      var humidityFactor = monoUp(n.h, 65, 95);
      return Math.min(1, tempFactor*0.4 + humidityFactor*0.6);
    },
    // Not spread by weather directly -- spread by wheat curl mites, which are documented to move
    // and reproduce fastest in warm, DRY, windy conditions (this proxy can't see wind, so it
    // leans on warm+dry as the closest available signal).
    wsmv: function(humidity, tMax){
      var n = nums(humidity, tMax);
      var tempFactor = monoUp(n.t, 18, 32);
      var dryFactor = monoDown(n.h, 30, 65);
      return Math.min(1, tempFactor*0.5 + dryFactor*0.5);
    },
    // Generic cereal aphid -- mild-temp, moderate-humidity sweet spot like most aphids, with the
    // same real rain knock-down effect used for the garden aphids entry.
    cerealaphid: function(humidity, tMax, rain){
      var n = nums(humidity, tMax, rain);
      var tempFactor = peakFactor(n.t, 19, 13);
      var humidityFactor = peakFactor(n.h, 60, 35);
      var rainSuppression = monoDown(n.r, 0, 15);
      return Math.min(1, tempFactor*0.45 + humidityFactor*0.30 + rainSuppression*0.25);
    },

    // ---------- field crops: sunflower ----------

    // Warm-season moth; most active and laying eggs in the bud-to-bloom window during
    // reliably warm weather.
    sunflowermoth: function(humidity, tMax){
      var n = nums(humidity, tMax);
      var tempFactor = peakFactor(n.t, 27, 12);
      var humidityFactor = peakFactor(n.h, 55, 35);
      return Math.min(1, tempFactor*0.65 + humidityFactor*0.35);
    },
    // Warm-season leaf beetle, same general shape as bean leaf beetle.
    sunflowerbeetle: function(humidity, tMax){
      var n = nums(humidity, tMax);
      var tempFactor = monoUp(n.t, 18, 30);
      var humidityFactor = peakFactor(n.h, 55, 35);
      return Math.min(1, tempFactor*0.6 + humidityFactor*0.4);
    },
    // Library doesn't give a specific weather driver (calls it "usually more cosmetic than
    // costly") -- kept to the general warm+humid fungal pattern shared by most leaf-spot fungi,
    // without claiming a documented optimum this one doesn't have on record here.
    phomablackstem: function(humidity, tMax){
      var n = nums(humidity, tMax);
      var tempFactor = peakFactor(n.t, 24, 12);
      var humidityFactor = monoUp(n.h, 55, 90);
      return Math.min(1, tempFactor*0.4 + humidityFactor*0.6);
    },
    // Library is explicit: "spreads fastest late in the season once the canopy closes and
    // humidity builds up underneath it" -- humidity-led, warm (sunflower's own growing season).
    sunflowerrust: function(humidity, tMax){
      var n = nums(humidity, tMax);
      var tempFactor = peakFactor(n.t, 25, 11);
      var humidityFactor = monoUp(n.h, 60, 95);
      return Math.min(1, tempFactor*0.35 + humidityFactor*0.65);
    },

    // ---------- field crops: cotton ----------

    // Library: pressure builds "as alternate hosts dry down" -- implies warm, dry conditions are
    // what pushes this bug onto cotton in the first place.
    lygus: function(humidity, tMax){
      var n = nums(humidity, tMax);
      var tempFactor = monoUp(n.t, 20, 34);
      var dryFactor = monoDown(n.h, 30, 65);
      return Math.min(1, tempFactor*0.5 + dryFactor*0.5);
    },
    // Cotton aphid favors warm weather more than cool, moderate humidity, and is knocked back by
    // heavy rain the same real way garden/cereal aphids are.
    cottonaphid: function(humidity, tMax, rain){
      var n = nums(humidity, tMax, rain);
      var tempFactor = monoUp(n.t, 22, 34);
      var humidityFactor = peakFactor(n.h, 50, 35);
      var rainSuppression = monoDown(n.r, 0, 15);
      return Math.min(1, tempFactor*0.45 + humidityFactor*0.25 + rainSuppression*0.30);
    },
    // Verticillium itself is a soilborne fungus that's hardest to pin to same-day weather, but
    // the wilting/yellowing symptoms the Library describes are well documented to show up once
    // an already-infected plant comes under heat/drought stress -- so this proxy reads as "how
    // likely symptoms are to show today", not "how likely infection is", which is the honest
    // distinction worth keeping in mind for this one specifically.
    verticillium: function(humidity, tMax){
      var n = nums(humidity, tMax);
      var tempFactor = monoUp(n.t, 24, 36);
      var dryFactor = monoDown(n.h, 35, 70);
      return Math.min(1, tempFactor*0.5 + dryFactor*0.5);
    },
    // Library is explicit: "spreads through splashing rain and irrigation water" -- rain and
    // humidity are the real driver, warm temperature on top (documented bacterial blight optimum
    // is around 25-30C with free moisture).
    bacterialblight: function(humidity, tMax, rain){
      var n = nums(humidity, tMax, rain);
      var tempFactor = peakFactor(n.t, 27, 11);
      var humidityFactor = monoUp(n.h, 60, 95);
      var rainFactor = monoUp(n.r, 0, 15);
      return Math.min(1, tempFactor*0.3 + humidityFactor*0.35 + rainFactor*0.35);
    }
  };

  function getPestRiskPercent(id, humidity, tMax, rain){
    var fn = SCORERS[id];
    if(!fn) return null;
    return Math.round(clamp01(fn(humidity, tMax, rain)) * 100);
  }

  // ---------- last-searched-location weather, shared with the Library page via localStorage ----------
  // My Farms already holds this in memory as `lastWeatherSummary` the moment a search resolves or
  // a saved farm is opened; this just mirrors it to localStorage (same scoutSpray* key convention
  // as FARMS_KEY/PEST_SELECTION_KEY/etc. already in my-farms.html) so the Library page -- which
  // deliberately doesn't have its own location picker -- can read it back on a later visit.
  var WEATHER_KEY = 'scoutSprayLastWeather';

  function saveLastWeather(data){
    try{
      localStorage.setItem(WEATHER_KEY, JSON.stringify({
        humidityToday: data.humidityToday,
        tMax: data.tMax,
        rainToday: data.rainToday,
        placeName: data.placeName || null,
        lat: typeof data.lat === 'number' ? data.lat : null,
        lon: typeof data.lon === 'number' ? data.lon : null,
        savedAt: Date.now()
      }));
    }catch(e){ /* localStorage unavailable (private mode, quota) -- Library just falls back to its empty state */ }
  }

  function loadLastWeather(){
    try{
      var raw = localStorage.getItem(WEATHER_KEY);
      if(!raw) return null;
      var parsed = JSON.parse(raw);
      if(!parsed || typeof parsed !== 'object') return null;
      return parsed;
    }catch(e){ return null; }
  }

  window.PestRisk = {
    getPestRiskPercent: getPestRiskPercent,
    saveLastWeather: saveLastWeather,
    loadLastWeather: loadLastWeather,
    ids: Object.keys(SCORERS)
  };
})();
