/* Scout & Spray -- "Share Map" card image, generated on demand by a Netlify Function.
   Why this exists: map-engine.js deliberately does NOT try to screenshot the live Leaflet map
   client-side (see the "PDF EXPORT" comment there) -- the ArcGIS/OSM basemap tiles don't send the
   CORS headers a browser needs to read pixels back out of a <canvas>, so client-side map
   screenshots are a dead end on this site. This function re-fetches the one ArcGIS base-map tile
   that contains the shared point SERVER-SIDE (no CORS involved -- that restriction only applies to
   browser <canvas> reads, not to a server fetching bytes), then composites a pin + a text banner on
   top with Satori/resvg, same rendering stack already proven for Pet Name Studio/Whispering Woods'
   per-item share cards (see claude/dynamic-social-share-images-playbook.md).

   Deliberately does NOT try to redraw the actual colored stress layer/heatmap on top of the tile --
   that would mean duplicating map-engine.js's per-layer intensity math (and its per-point weather/
   soil fetches) a second time, server-side, just for a share-preview thumbnail. The real interactive
   map (with the real live layer) is always one click away, via the link this card sits on top of.
   This card's job is just to make that link look like "a real place on a real day," not to be a
   second copy of the map engine.

   Params (all via querystring): lat, lon (required, decimal degrees), place (required), admin1
   (optional, e.g. province), layerLabel (required, e.g. "Drought risk"), date (required,
   YYYY-MM-DD). color (optional hex, defaults to the brand gold pin) lets a future caller tint the
   pin to match the active layer's own legend color, without this function knowing anything about
   what any layer means. */

import satori from 'satori';
import { Resvg } from '@resvg/resvg-js';
import {
  PUBLIC_SANS_400_WOFF_BASE64,
  PUBLIC_SANS_600_WOFF_BASE64,
  PUBLIC_SANS_700_WOFF_BASE64,
} from './fonts.mjs';

const CARD_W = 1200;
const CARD_H = 630;
const BANNER_H = 160;
const MAP_ZONE_H = CARD_H - BANNER_H; // the map image is confined to this band so the text
                                        // banner below it never has to overlap (and risk hiding)
                                        // the pin -- found by actually looking at a first render
                                        // where a pin that happened to fall near the bottom of the
                                        // tile was completely hidden under the banner.
const TILE_SIZE = 256;

const COLORS = {
  cream: '#FBF3E6',
  forest: '#1A3524',
  navy: '#123258',
  gold: '#C79A3E',
};

function b64ToBuffer(b64) {
  return Buffer.from(b64, 'base64');
}

// Standard Web Mercator tile math: which ArcGIS tile (z/y/x) contains this lat/lon, and exactly
// where inside that 256x256 tile (in pixels) the point itself sits.
function latLonToTilePixel(lat, lon, zoom) {
  const n = Math.pow(2, zoom);
  const xTileFloat = ((lon + 180) / 360) * n;
  const latRad = (lat * Math.PI) / 180;
  const yTileFloat =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  const tileX = Math.floor(xTileFloat);
  const tileY = Math.floor(yTileFloat);
  const pixelX = (xTileFloat - tileX) * TILE_SIZE;
  const pixelY = (yTileFloat - tileY) * TILE_SIZE;
  return { tileX, tileY, zoom, pixelX, pixelY };
}

function sanitizeText(s, maxLen) {
  if (typeof s !== 'string') return '';
  return s.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maxLen);
}

// Satori has no text-measurement API to ask "will this actually fit" before rendering, so -- same
// approach as the playbook's card-image.mjs for name cards -- this truncates by character count
// and shrinks the font by a formula tuned against real renders, rather than true text layout.
function truncateWithEllipsis(s, maxLen) {
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen - 1).trimEnd() + '…';
}
function titleFontSize(len) {
  if (len <= 26) return 44;
  return Math.max(24, Math.round(44 - (len - 26) * 0.65));
}

function formatDate(dateStr) {
  const d = new Date(dateStr + 'T00:00:00Z');
  if (isNaN(d.getTime())) return sanitizeText(dateStr, 20);
  return d.toLocaleDateString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

export async function renderMapCard(params, { fetchTile } = {}) {
  const lat = parseFloat(params.lat);
  const lon = parseFloat(params.lon);
  if (!isFinite(lat) || !isFinite(lon)) {
    throw new Error('lat/lon required');
  }
  const place = sanitizeText(params.place, 60) || 'Your area';
  const admin1 = sanitizeText(params.admin1, 60);
  const layerLabel = truncateWithEllipsis(sanitizeText(params.layerLabel, 40) || 'Stress map', 36);
  const dateLabel = params.date ? formatDate(params.date) : '';
  const pinColor = /^#[0-9a-fA-F]{6}$/.test(params.color || '') ? params.color : COLORS.gold;

  const rawTitle = admin1 ? `${place}, ${admin1}` : place;
  const title = truncateWithEllipsis(rawTitle, 58);
  const titleSize = titleFontSize(title.length);

  const zoom = 9;
  const { tileX, tileY, pixelX, pixelY } = latLonToTilePixel(lat, lon, zoom);

  const tileUrl = `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/${zoom}/${tileY}/${tileX}`;
  const doFetch = fetchTile || (async (url) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`tile fetch failed: ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  });
  const tileBuffer = await doFetch(tileUrl);
  const tileDataUri = `data:image/png;base64,${tileBuffer.toString('base64')}`;

  // "contain"-style placement, computed by hand (not via CSS objectFit) so the pin's pixel
  // position is always exactly derivable from the same numbers used to lay out the image --
  // the tile is square (256x256), scaled to fill the map zone's height (not the full card --
  // see MAP_ZONE_H above), centered horizontally, with brand-cream bars left/right. This
  // guarantees the pin is never cropped off (a "cover" fit could crop it) and never hidden
  // under the text banner below (the banner occupies a separate, non-overlapping strip).
  const scale = MAP_ZONE_H / TILE_SIZE;
  const scaledTileSize = TILE_SIZE * scale;
  const tileLeft = (CARD_W - scaledTileSize) / 2;
  const markerLeft = tileLeft + pixelX * scale;
  const markerTop = pixelY * scale;

  const tree = {
    type: 'div',
    props: {
      style: {
        width: CARD_W,
        height: CARD_H,
        position: 'relative',
        display: 'flex',
        background: COLORS.cream,
        fontFamily: 'Public Sans',
      },
      children: [
        {
          type: 'img',
          props: {
            src: tileDataUri,
            width: scaledTileSize,
            height: scaledTileSize,
            style: { position: 'absolute', left: tileLeft, top: 0 },
          },
        },
        // Pin: a plain colored dot, not an emoji glyph -- a missing-glyph fallback square/box is
        // exactly the bug the playbook already caught once on a different site; a styled <div>
        // can't ever render as a missing-glyph box.
        {
          type: 'div',
          props: {
            style: {
              position: 'absolute',
              left: markerLeft - 11,
              top: markerTop - 11,
              width: 22,
              height: 22,
              borderRadius: '50%',
              background: pinColor,
              border: '4px solid #FFFFFF',
              boxShadow: '0 0 0 2px rgba(0,0,0,0.35)',
              display: 'flex',
            },
          },
        },
        // Wordmark, top-left.
        {
          type: 'div',
          props: {
            style: {
              position: 'absolute',
              left: 28,
              top: 26,
              display: 'flex',
              alignItems: 'center',
              gap: 10,
            },
            children: [
              {
                type: 'div',
                props: {
                  style: { width: 14, height: 14, borderRadius: 4, background: COLORS.forest },
                },
              },
              {
                type: 'div',
                props: {
                  style: { fontSize: 24, fontWeight: 700, color: COLORS.forest },
                  children: 'Scout & Spray',
                },
              },
            ],
          },
        },
        // Bottom text banner -- a separate strip below the map zone (never overlapping the
        // tile image), so it can never hide the pin, and is solid (not translucent) since
        // there's no imagery under it to show through.
        {
          type: 'div',
          props: {
            style: {
              position: 'absolute',
              left: 0,
              top: MAP_ZONE_H,
              width: CARD_W,
              height: BANNER_H,
              background: COLORS.navy,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
              padding: '0 44px',
              color: COLORS.cream,
            },
            children: [
              {
                type: 'div',
                props: {
                  style: {
                    fontSize: titleSize,
                    fontWeight: 700,
                    display: 'flex',
                    flexWrap: 'wrap',
                    width: CARD_W - 88,
                    lineHeight: 1.15,
                  },
                  children: title,
                },
              },
              {
                type: 'div',
                props: {
                  style: { fontSize: 22, fontWeight: 400, marginTop: 10, display: 'flex', color: '#D9BC90' },
                  children: `${layerLabel} — ${dateLabel}`,
                },
              },
            ],
          },
        },
      ],
    },
  };

  const svg = await satori(tree, {
    width: CARD_W,
    height: CARD_H,
    fonts: [
      { name: 'Public Sans', data: b64ToBuffer(PUBLIC_SANS_400_WOFF_BASE64), weight: 400, style: 'normal' },
      { name: 'Public Sans', data: b64ToBuffer(PUBLIC_SANS_600_WOFF_BASE64), weight: 600, style: 'normal' },
      { name: 'Public Sans', data: b64ToBuffer(PUBLIC_SANS_700_WOFF_BASE64), weight: 700, style: 'normal' },
    ],
  });

  const resvg = new Resvg(svg, { fitTo: { mode: 'width', value: CARD_W } });
  const png = resvg.render().asPng();
  return png;
}

export default async (request) => {
  const url = new URL(request.url);
  const params = Object.fromEntries(url.searchParams.entries());
  try {
    const png = await renderMapCard(params);
    return new Response(png, {
      headers: {
        'Content-Type': 'image/png',
        // Cached per exact query string (which includes the date), so a new day/place/layer
        // naturally gets a fresh render without needing to invalidate anything by hand.
        'Cache-Control': 'public, max-age=86400',
      },
    });
  } catch (err) {
    return new Response(`map-card-image error: ${err.message}`, { status: 500 });
  }
};

export const config = { path: '/map-card-image' };
