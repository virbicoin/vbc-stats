// Where a node is, according to ipinfo.io.
//
// geoip-lite's bundled GeoLite2 snapshot knows only the country for many hosting IPv6 ranges,
// and sometimes not even that: on 2026-12-02 it put two Osaka nodes on its point for Japan
// (Tokyo) and an Amsterdam node in Hong Kong. ipinfo.io placed all twelve official nodes in
// the right city (Osaka, Tokyo, Singapore, Ashburn, Stockholm, Sydney, the Netherlands) and
// keeps its data current. So the server asks ipinfo.io where a reporter's address is when the
// reporter logs in, and again once a day while it stays connected (server.ts). geoip-lite
// gives the first answer and stays as the fallback when ipinfo.io cannot be reached.
//
// The requests use ipinfo.io's free allowance (one per reporter address a day). IPINFO_TOKEN,
// if set, is sent as a bearer token; use one whose plan includes the city position (`loc`).
import type { GeoData } from './collection.js';

const REFRESH_MS = 24 * 60 * 60 * 1000; // ask again after a day
const RETRY_MS = 60 * 60 * 1000; // after a failed request, try again in an hour
const TIMEOUT_MS = 5_000;

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

interface Entry {
  geo: GeoData | null; // the last answer with a position, kept through failed requests
  due: number; // when to ask again (ms since the epoch)
}

const entries = new Map<string, Entry>();
const running = new Map<string, Promise<GeoData | null>>();

/** ipinfo.io's JSON answer as GeoData, or null when it has no usable position. */
export function fromIpinfo(body: unknown): GeoData | null {
  if (!body || typeof body !== 'object') return null;
  const answer = body as Record<string, unknown>;
  if (typeof answer.loc !== 'string') return null; // e.g. {"bogon": true} for private addresses
  const [lat, lon] = answer.loc.split(',').map(Number);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return null;
  }
  const text = (value: unknown): string => (typeof value === 'string' ? value : '');
  return {
    country: text(answer.country),
    region: text(answer.region),
    city: text(answer.city),
    timezone: text(answer.timezone),
    ll: [lat, lon],
  };
}

/**
 * Where `ip` is: the stored answer until it is a day old, otherwise a new request to
 * ipinfo.io. Null when ipinfo.io has not given a position for the address.
 */
export function locate(
  ip: string,
  fetchImpl: Fetch = fetch,
  now = Date.now()
): Promise<GeoData | null> {
  const entry = entries.get(ip);
  if (entry && now < entry.due) return Promise.resolve(entry.geo);
  const pending = running.get(ip);
  if (pending) return pending;

  const request = ask(ip, fetchImpl)
    .then((geo) => {
      entries.set(ip, { geo, due: now + REFRESH_MS });
      return geo;
    })
    .catch((err: unknown) => {
      const reason = err instanceof Error ? err.message : String(err);
      console.warn(`ipinfo.io lookup for ${ip} failed (${reason}); trying again in an hour`);
      const kept = entry?.geo ?? null;
      entries.set(ip, { geo: kept, due: now + RETRY_MS });
      return kept;
    })
    .finally(() => running.delete(ip));
  running.set(ip, request);
  return request;
}

async function ask(ip: string, fetchImpl: Fetch): Promise<GeoData | null> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (process.env.IPINFO_TOKEN) headers.Authorization = `Bearer ${process.env.IPINFO_TOKEN}`;
  const response = await fetchImpl(`https://ipinfo.io/${encodeURIComponent(ip)}/json`, {
    headers,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return fromIpinfo(await response.json());
}
