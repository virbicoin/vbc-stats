// lib/geo.ts: how ipinfo.io answers become node positions, and when the server asks again.
// No network: every test passes its own fetch. Each test uses its own address because the
// stored answers are module state.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fromIpinfo, locate, type Fetch } from '../lib/geo.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// The shape of ipinfo.io's answer for an Osaka node on 2026-12-02 (geoip-lite said only "JP").
const OSAKA = {
  ip: '2001:db8::9154',
  city: 'Osaka',
  region: 'Osaka',
  country: 'JP',
  loc: '34.6938,135.5011',
  org: 'AS64500 Example Hosting',
  postal: '543-0062',
  timezone: 'Asia/Tokyo',
};

/** A fetch that answers from `answers` in turn (a number is an HTTP error status). */
function fakeFetch(...answers: (object | number | Error)[]) {
  const urls: string[] = [];
  const headers: Record<string, string>[] = [];
  const fetchImpl: Fetch = async (url, init) => {
    urls.push(url);
    headers.push({ ...(init?.headers as Record<string, string>) });
    const answer = answers[Math.min(urls.length - 1, answers.length - 1)];
    if (answer instanceof Error) throw answer;
    if (typeof answer === 'number') return new Response('{}', { status: answer });
    return new Response(JSON.stringify(answer), { status: 200 });
  };
  return { fetchImpl, urls, headers };
}

test('an ipinfo.io answer becomes the city, country and position', () => {
  assert.deepEqual(fromIpinfo(OSAKA), {
    country: 'JP',
    region: 'Osaka',
    city: 'Osaka',
    timezone: 'Asia/Tokyo',
    ll: [34.6938, 135.5011],
  });
});

test('answers without a usable position give no location', () => {
  assert.equal(fromIpinfo({ ip: '10.0.0.1', bogon: true }), null);
  assert.equal(fromIpinfo({ ip: '1.2.3.4', loc: 'nowhere' }), null);
  assert.equal(fromIpinfo({ ip: '1.2.3.4', loc: '95.0,10.0' }), null);
  assert.equal(fromIpinfo(null), null);
  assert.equal(fromIpinfo('Too Many Requests'), null);
});

test('the server asks once a day per address', async () => {
  const { fetchImpl, urls } = fakeFetch(OSAKA);
  const ip = '2001:db8::1';
  const t0 = Date.UTC(2026, 11, 2);

  assert.equal((await locate(ip, fetchImpl, t0))?.city, 'Osaka');
  assert.deepEqual(urls, [`https://ipinfo.io/${encodeURIComponent(ip)}/json`]);

  assert.equal((await locate(ip, fetchImpl, t0 + DAY - 1))?.city, 'Osaka');
  assert.equal(urls.length, 1, 'answered from the stored answer within the day');

  await locate(ip, fetchImpl, t0 + DAY);
  assert.equal(urls.length, 2, 'asked again after a day');
});

test('a failed request keeps the last answer and tries again in an hour', async () => {
  const ip = '2001:db8::2';
  const t0 = Date.UTC(2026, 11, 2);
  const { fetchImpl, urls } = fakeFetch(OSAKA, 429, 503, { ...OSAKA, city: 'Sakai' });

  await locate(ip, fetchImpl, t0);
  assert.equal((await locate(ip, fetchImpl, t0 + DAY))?.city, 'Osaka', 'HTTP 429 keeps Osaka');
  assert.equal((await locate(ip, fetchImpl, t0 + DAY + HOUR - 1))?.city, 'Osaka');
  assert.equal(urls.length, 2, 'no new request within the hour');

  assert.equal((await locate(ip, fetchImpl, t0 + DAY + HOUR))?.city, 'Osaka', 'HTTP 503 too');
  assert.equal((await locate(ip, fetchImpl, t0 + DAY + 2 * HOUR))?.city, 'Sakai');
  assert.equal(urls.length, 4);
});

test('an address ipinfo.io never answered for has no location, and is retried', async () => {
  const ip = '2001:db8::3';
  const t0 = Date.UTC(2026, 11, 2);
  const { fetchImpl, urls } = fakeFetch(new Error('timeout'), OSAKA);

  assert.equal(await locate(ip, fetchImpl, t0), null);
  assert.equal((await locate(ip, fetchImpl, t0 + HOUR))?.city, 'Osaka');
  assert.equal(urls.length, 2);
});

test('logins at the same moment share one request', async () => {
  const ip = '2001:db8::4';
  const { fetchImpl, urls } = fakeFetch(OSAKA);
  const t0 = Date.UTC(2026, 11, 2);

  const answers = await Promise.all([locate(ip, fetchImpl, t0), locate(ip, fetchImpl, t0)]);
  assert.deepEqual(
    answers.map((geo) => geo?.city),
    ['Osaka', 'Osaka']
  );
  assert.equal(urls.length, 1);
});

test('IPINFO_TOKEN is sent as a bearer token', async () => {
  const { fetchImpl, headers } = fakeFetch(OSAKA);
  process.env.IPINFO_TOKEN = 'test-token';
  try {
    await locate('2001:db8::5', fetchImpl);
  } finally {
    delete process.env.IPINFO_TOKEN;
  }
  assert.equal(headers[0].Authorization, 'Bearer test-token');
});
