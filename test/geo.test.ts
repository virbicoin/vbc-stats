// lib/geo.ts: Cloudflare's visitor location headers as a node position.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fromCloudflareHeaders } from '../lib/geo.js';

// The headers Cloudflare's "Add visitor location headers" adds, for a node in Osaka.
const OSAKA = {
  'cf-ipcity': 'Osaka',
  'cf-ipcountry': 'JP',
  'cf-ipcontinent': 'AS',
  'cf-region': 'Osaka',
  'cf-region-code': '27',
  'cf-postal-code': '543-0062',
  'cf-iplatitude': '34.69379',
  'cf-iplongitude': '135.50107',
  'cf-timezone': 'Asia/Tokyo',
};

test('the location headers become the city, country and position', () => {
  assert.deepEqual(fromCloudflareHeaders(OSAKA), {
    country: 'JP',
    region: 'Osaka',
    city: 'Osaka',
    timezone: 'Asia/Tokyo',
    ll: [34.69379, 135.50107],
  });
});

test('a request without a usable position gives no location', () => {
  assert.equal(fromCloudflareHeaders(undefined), null);
  assert.equal(fromCloudflareHeaders({}), null, 'transform off: only cf-ipcountry or nothing');
  assert.equal(fromCloudflareHeaders({ 'cf-ipcountry': 'JP' }), null);
  assert.equal(fromCloudflareHeaders({ ...OSAKA, 'cf-iplatitude': '' }), null);
  assert.equal(fromCloudflareHeaders({ ...OSAKA, 'cf-iplongitude': 'east' }), null);
  assert.equal(fromCloudflareHeaders({ ...OSAKA, 'cf-iplatitude': '95' }), null);
});

test('a UTF-8 city name read as Latin-1 by Node is decoded', () => {
  const latin1 = Buffer.from('Malmö', 'utf8').toString('latin1');
  const geo = fromCloudflareHeaders({ ...OSAKA, 'cf-ipcity': latin1 });
  assert.equal(geo?.city, 'Malmö');
  assert.equal(fromCloudflareHeaders({ ...OSAKA, 'cf-ipcity': 'São Paulo' })?.city, 'São Paulo');
});

test('a repeated header uses its first value', () => {
  const geo = fromCloudflareHeaders({ ...OSAKA, 'cf-ipcity': ['Osaka', 'Tokyo'] });
  assert.equal(geo?.city, 'Osaka');
});
