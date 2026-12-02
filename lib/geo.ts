// Where a node is, from Cloudflare's visitor location headers.
//
// Reporters reach the server through Cloudflare. With the zone's Managed Transform
// "Add visitor location headers" turned on, every request Cloudflare forwards (the
// reporter's WebSocket upgrade included) carries Cloudflare's location of the client:
// cf-ipcity, cf-region, cf-ipcountry, cf-iplatitude, cf-iplongitude, cf-timezone, …
//
// geoip-lite's bundled GeoLite2 snapshot knows only the country for many hosting IPv6
// ranges, and sometimes not even that: on 2026-12-02 it put two Osaka nodes on its point
// for Japan (Tokyo) and an Amsterdam node in Hong Kong. Cloudflare keeps its data current,
// and reading it costs no request to anyone, so it comes first; geoip-lite stays as the
// fallback for connections without the headers (a direct connection, or the transform off).
import type { GeoData } from './collection.js';

type Headers = Record<string, string | string[] | undefined>;

function header(headers: Headers, name: string): string {
  const raw = headers[name];
  const value = (Array.isArray(raw) ? raw[0] : raw)?.trim() ?? '';
  // Node reads header bytes as Latin-1; Cloudflare sends UTF-8 (e.g. "Malmö").
  const utf8 = Buffer.from(value, 'latin1').toString('utf8');
  return utf8.includes('�') ? value : utf8;
}

/** Cloudflare's location of the client, or null when the request does not carry one. */
export function fromCloudflareHeaders(headers: Headers | undefined): GeoData | null {
  if (!headers) return null;
  const latText = header(headers, 'cf-iplatitude');
  const lonText = header(headers, 'cf-iplongitude');
  if (!latText || !lonText) return null;
  const lat = Number(latText);
  const lon = Number(lonText);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return null;
  }
  return {
    country: header(headers, 'cf-ipcountry'),
    region: header(headers, 'cf-region'),
    city: header(headers, 'cf-ipcity'),
    timezone: header(headers, 'cf-timezone'),
    ll: [lat, lon],
  };
}
