/* Scout & Spray -- "Share Map" redirect page. Same two-step pattern as the dynamic-social-share-
   images playbook (claude/dynamic-social-share-images-playbook.md): Facebook/WhatsApp/X's own
   crawlers fetch THIS page (never run its JS, never follow a meta-refresh), read the og:/twitter:
   tags -- including og:image, which points at map-card-image -- and show that as the link preview.
   A real visitor who taps the shared link gets bounced straight to the real, live, interactive map
   at the same place, via the <script> redirect below (crawlers don't execute it, people's browsers
   do). Escaping every interpolated value before it goes into the HTML string -- same discipline as
   the playbook's share.mjs -- since these values came from a URL query string, not from code here. */

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

export default async (request) => {
  const url = new URL(request.url);
  const q = url.searchParams;
  const lat = q.get('lat') || '';
  const lon = q.get('lon') || '';
  const place = q.get('place') || 'Scout & Spray';
  const admin1 = q.get('admin1') || '';
  const layerLabel = q.get('layerLabel') || 'Stress map';
  const date = q.get('date') || '';
  const color = q.get('color') || '';

  const siteOrigin = `${url.protocol}//${url.host}`;
  const cardParams = new URLSearchParams({ lat, lon, place, admin1, layerLabel, date });
  if (color) cardParams.set('color', color);
  const imageUrl = `${siteOrigin}/map-card-image?${cardParams.toString()}`;

  const destParams = new URLSearchParams({ place });
  if (lat && lon) { destParams.set('lat', lat); destParams.set('lon', lon); }
  const destUrl = `${siteOrigin}/index.html?${destParams.toString()}`;

  const title = admin1 ? `${place}, ${admin1} — ${layerLabel}` : `${place} — ${layerLabel}`;
  const description = `Today's ${layerLabel.toLowerCase()} snapshot from Scout & Spray.`;

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:image" content="${escapeHtml(imageUrl)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:type" content="website">
<meta property="og:url" content="${escapeHtml(destUrl)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escapeHtml(title)}">
<meta name="twitter:description" content="${escapeHtml(description)}">
<meta name="twitter:image" content="${escapeHtml(imageUrl)}">
<meta http-equiv="refresh" content="0; url=${escapeHtml(destUrl)}">
<script>location.replace(${JSON.stringify(destUrl)});</script>
</head>
<body>
<p>Taking you to the live map &mdash; <a href="${escapeHtml(destUrl)}">click here</a> if you're not redirected.</p>
</body>
</html>`;

  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
};

export const config = { path: '/share-map' };
