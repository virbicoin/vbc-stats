// Starts server.ts on a free port and talks to it the way a node's ethstats reporter does (/api)
// and the way the dashboard does (/primus). Checks what the dashboard feed and outside monitoring
// rely on: a reporter with a shared secret is listed with its block and peers (and placed where
// Cloudflare's location headers say), one without is refused, and a forged height far ahead of
// the others is dropped.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import { after, before, test } from 'node:test';

const SECRETS = ['first-secret', 'second-secret'];
const HEIGHT = 3_436_000;

interface FeedNode {
  id: string;
  block: number;
  peers: number;
  stats?: { active?: boolean };
  latitude: number | null;
  longitude: number | null;
  geo: { city?: string; country?: string } | null;
}

interface Message {
  emit?: [string, ...unknown[]];
  action?: string;
  data?: { nodes?: FeedNode[] };
}

let server: ChildProcess;
let base = '';
let output = '';

async function freePort(): Promise<number> {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address() as net.AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** A WebSocket whose JSON messages can be awaited. `headers` go with the upgrade request. */
function connect(path: string, headers: Record<string, string> = {}) {
  // Node's WebSocket (undici) takes { headers } as its second argument; the DOM type does not.
  const ws = new WebSocket(`${base}${path}`, { headers } as unknown as string[]);
  const received: Message[] = [];
  let closed = false;
  let wake = (): void => {};
  ws.addEventListener('message', (event) => {
    try {
      received.push(JSON.parse(String(event.data)) as Message);
    } catch {
      return; // not JSON
    }
    wake();
  });
  ws.addEventListener('close', () => {
    closed = true;
    wake();
  });
  const opened = new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', () => reject(new Error(`cannot connect to ${path}`)), {
      once: true,
    });
  });
  return {
    opened,
    isClosed: () => closed,
    /** Every JSON message received so far. */
    messages: () => received,
    send: (event: string, data: unknown) => ws.send(JSON.stringify({ emit: [event, data] })),
    close: () => ws.close(),
    /** The first received message that matches, waiting up to `ms` for it. */
    async next(match: (message: Message) => boolean, ms = 10_000): Promise<Message> {
      const deadline = Date.now() + ms;
      for (;;) {
        const found = received.find(match);
        if (found) return found;
        if (closed) throw new Error(`${path} closed before the expected message`);
        if (Date.now() > deadline) throw new Error(`no expected message on ${path}`);
        await new Promise<void>((resolve) => {
          wake = resolve;
          setTimeout(resolve, 100);
        });
      }
    },
    /** Resolves once the server has closed the socket. */
    async closedWithin(ms: number): Promise<boolean> {
      const deadline = Date.now() + ms;
      while (!closed && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
      return closed;
    },
  };
}

/** The node list a dashboard gets right after it connects. */
async function feed(): Promise<FeedNode[]> {
  const dashboard = connect('/primus');
  await dashboard.opened;
  const init = await dashboard.next((message) => message.action === 'init');
  dashboard.close();
  return init.data?.nodes ?? [];
}

/** Polls the feed until `check` holds for the node, or fails after `ms`. */
async function waitForNode(
  id: string,
  check: (node: FeedNode) => boolean,
  ms = 10_000
): Promise<FeedNode> {
  const deadline = Date.now() + ms;
  let last: FeedNode | undefined;
  while (Date.now() < deadline) {
    last = (await feed()).find((node) => node.id === id);
    if (last && check(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.fail(`node ${id} not as expected in the feed: ${JSON.stringify(last)}`);
}

async function reporter(id: string, secret: string, headers: Record<string, string> = {}) {
  const socket = connect('/api', headers);
  await socket.opened;
  socket.send('hello', {
    id,
    secret,
    info: {
      name: id,
      node: 'Gvbc/v1.9.40-stable/linux-amd64/go1.26.4',
      port: 30303,
      net: '329',
      protocol: 'eth/68',
      api: 'No',
      os: 'linux',
      os_v: 'amd64',
      client: '0.1.1',
      canUpdateHistory: true,
    },
  });
  return socket;
}

function block(number: number) {
  return {
    number,
    hash: `0x${number.toString(16).padStart(64, '0')}`,
    parentHash: `0x${(number - 1).toString(16).padStart(64, '0')}`,
    timestamp: Math.floor(Date.now() / 1000),
    miner: `0x${'11'.repeat(20)}`,
    gasUsed: 0,
    gasLimit: 8_000_000,
    difficulty: '1000',
    totalDifficulty: String(number * 1000),
    transactions: [],
    uncles: [],
  };
}

before(async () => {
  const port = await freePort();
  base = `ws://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
    env: {
      ...process.env,
      PORT: String(port),
      WS_SECRET: SECRETS.join('|'),
      NODE_ENV: 'production',
      ACCESS_CONTROL_FILE: '/nonexistent/access-control.json',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout?.on('data', (chunk) => (output += chunk));
  server.stderr?.on('data', (chunk) => (output += chunk));
  const deadline = Date.now() + 30_000;
  while (!output.includes('Server listening on')) {
    if (server.exitCode !== null) assert.fail(`server.ts exited:\n${output}`);
    if (Date.now() > deadline) assert.fail(`server.ts did not start:\n${output}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
});

after(async () => {
  server.kill('SIGTERM');
  if (server.exitCode === null) await once(server, 'exit');
});

test('/geoip answers its own page only: no CORS headers for another origin', async () => {
  const http = base.replace(/^ws:/, 'http:');
  const answer = await fetch(`${http}/geoip?ip=999.1.1.1`, {
    headers: { Origin: 'https://other.example' },
  });
  assert.equal(answer.status, 400); // the route still answers: the address is invalid
  assert.equal(answer.headers.get('access-control-allow-origin'), null);
  const preflight = await fetch(`${http}/geoip`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://other.example', 'Access-Control-Request-Method': 'GET' },
  });
  assert.equal(preflight.headers.get('access-control-allow-origin'), null);
});

test('a reporter with the shared secret is listed with its block and peers', async () => {
  const node = await reporter('test-node-1', SECRETS[0]);
  await node.next((message) => message.emit?.[0] === 'ready');
  node.send('block', { id: 'test-node-1', block: block(HEIGHT) });
  node.send('stats', {
    id: 'test-node-1',
    stats: { active: true, syncing: false, mining: false, hashrate: 0, peers: 7, gasPrice: 0 },
  });
  const listed = await waitForNode('test-node-1', (n) => n.block === HEIGHT && n.peers === 7);
  assert.equal(listed.block, HEIGHT);
  node.close();
});

test('every secret in the WS_SECRET list is accepted', async () => {
  const node = await reporter('test-node-2', SECRETS[1]);
  await node.next((message) => message.emit?.[0] === 'ready');
  node.send('block', { id: 'test-node-2', block: block(HEIGHT) });
  await waitForNode('test-node-2', (n) => n.block === HEIGHT);
  node.close();
});

test('a reporter is placed where Cloudflare locates it', async () => {
  // What Cloudflare's "Add visitor location headers" adds to the reporter's upgrade request.
  const node = await reporter('test-node-geo', SECRETS[0], {
    'cf-connecting-ip': '2001:db8::9154',
    'cf-ipcity': 'Osaka',
    'cf-ipcountry': 'JP',
    'cf-region': 'Osaka',
    'cf-iplatitude': '34.69379',
    'cf-iplongitude': '135.50107',
    'cf-timezone': 'Asia/Tokyo',
  });
  await node.next((message) => message.emit?.[0] === 'ready');
  const listed = await waitForNode('test-node-geo', (n) => n.geo?.city === 'Osaka');
  assert.equal(listed.geo?.country, 'JP');
  assert.deepEqual([listed.latitude, listed.longitude], [34.69379, 135.50107]);
  node.close();
});

test("the dashboard feed never carries a reporter's secret or address", async () => {
  // Until 2026-12-02 the per-node messages (pending, update, inactive) sent the stored node,
  // secret and address included, and every node's info carried its address.
  const address = '198.51.100.23';
  const dashboard = connect('/primus');
  await dashboard.opened;
  const node = await reporter('test-node-private', SECRETS[0], { 'cf-connecting-ip': address });
  await node.next((message) => message.emit?.[0] === 'ready');
  const byId = (action: string) => (message: Message) =>
    message.action === action &&
    (message.data as { id?: string } | undefined)?.id === 'test-node-private';
  node.send('pending', { id: 'test-node-private', stats: { pending: 3 } });
  node.send('update', { id: 'test-node-private', stats: { active: true, peers: 5 } });
  node.send('block', { id: 'test-node-private', block: block(HEIGHT) });
  const pending = await dashboard.next(byId('pending'));
  assert.deepEqual(pending.data, { id: 'test-node-private', pending: 3 });
  await dashboard.next(byId('update'));
  node.close();
  await dashboard.next(byId('inactive'));
  const seen = JSON.stringify(dashboard.messages()) + JSON.stringify(await feed());
  assert.ok(seen.includes('test-node-private'), 'the node was not in the feed at all');
  assert.ok(!seen.includes(SECRETS[0]), "the reporter's secret reached a dashboard");
  assert.ok(!seen.includes(address), "the reporter's address reached a dashboard");
  dashboard.close();
});

test('a reporter that disconnects is shown as inactive', async () => {
  const node = await reporter('test-node-away', SECRETS[0]);
  await node.next((message) => message.emit?.[0] === 'ready');
  node.send('block', { id: 'test-node-away', block: block(HEIGHT) });
  await waitForNode('test-node-away', (n) => n.block === HEIGHT && n.stats?.active === true);
  node.close();
  await waitForNode('test-node-away', (n) => n.stats?.active === false);
});

test('a reporter that reconnects before its old socket closes stays active', async () => {
  // A reporter that lost its connection logs in on a new socket; the server may see the old
  // socket close only afterwards. That close must not mark the node away.
  const first = await reporter('test-node-moved', SECRETS[0]);
  await first.next((message) => message.emit?.[0] === 'ready');
  const second = await reporter('test-node-moved', SECRETS[0]);
  await second.next((message) => message.emit?.[0] === 'ready');
  first.close();
  assert.equal(await first.closedWithin(5_000), true);
  await new Promise((resolve) => setTimeout(resolve, 500));
  const listed = (await feed()).find((n) => n.id === 'test-node-moved');
  assert.equal(listed?.stats?.active, true);
  second.close();
});

test('a reporter with a wrong secret is disconnected and never listed', async () => {
  const intruder = await reporter('intruder', 'not-the-secret');
  assert.equal(await intruder.closedWithin(5_000), true, 'the server keeps the socket open');
  assert.equal(
    (await feed()).some((node) => node.id === 'intruder'),
    false
  );
  assert.match(output, /API CON Closed - wrong auth/);
  assert.doesNotMatch(output, /not-the-secret/, 'the secret it sent must not be logged');
});

test('events without a body, or from a socket that never said hello, do not stop the server', async () => {
  // Before 2026-12-12 any one of these, sent by anyone to /api, threw inside the event and the
  // process exited: a bare event reached `JSON.stringify(undefined).substring`, a null hello `null.id`.
  const stranger = connect('/api');
  await stranger.opened;
  for (const event of [
    'hello',
    'update',
    'block',
    'pending',
    'stats',
    'history',
    'node-ping',
    'latency',
  ]) {
    stranger.send(event, undefined);
    stranger.send(event, null);
  }
  // a block from a socket that has not said hello does not count
  stranger.send('block', { id: 'stranger', block: block(HEIGHT + 50) });
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(server.exitCode, null, `server.ts exited:\n${output.slice(-2000)}`);
  stranger.close();

  // a reporter that has said hello: its empty events are dropped too, its next real block counts
  const node = await reporter('test-node-empty', SECRETS[0]);
  await node.next((message) => message.emit?.[0] === 'ready');
  for (const event of ['update', 'block', 'pending', 'stats', 'node-ping', 'latency']) {
    node.send(event, undefined);
    node.send(event, null);
  }
  node.send('block', { id: 'test-node-empty', block: block(HEIGHT) });
  const listed = await waitForNode('test-node-empty', (n) => n.block === HEIGHT);
  assert.equal(listed.block, HEIGHT);
  assert.equal(server.exitCode, null);
  assert.doesNotMatch(output, /API BLOCK received from undefined/);
  node.close();
});

test('a height far ahead of every other node is dropped, the next real block is kept', async () => {
  const node = await reporter('test-node-3', SECRETS[0]);
  await node.next((message) => message.emit?.[0] === 'ready');
  node.send('block', { id: 'test-node-3', block: block(HEIGHT) });
  await waitForNode('test-node-3', (n) => n.block === HEIGHT);
  node.send('block', { id: 'test-node-3', block: block(999_999_998) });
  node.send('block', { id: 'test-node-3', block: block(HEIGHT + 1) });
  const listed = await waitForNode('test-node-3', (n) => n.block === HEIGHT + 1);
  assert.equal(listed.block, HEIGHT + 1);
  assert.match(output, /Rejected implausible block from test-node-3 : 999999998/);
  node.close();
});

test('the charts follow the blocks the reporters send, with their propagation', async () => {
  const first = await reporter('test-node-4', SECRETS[0]);
  const second = await reporter('test-node-5', SECRETS[0]);
  await first.next((message) => message.emit?.[0] === 'ready');
  await second.next((message) => message.emit?.[0] === 'ready');
  const dashboard = connect('/primus');
  await dashboard.opened;

  const time = Math.floor(Date.now() / 1000);
  const parent = {
    ...block(HEIGHT + 2),
    timestamp: time,
    gasUsed: 42_000,
    transactions: [{ hash: `0x${'aa'.repeat(32)}` }, { hash: `0x${'bb'.repeat(32)}` }],
  };
  const child = { ...block(HEIGHT + 3), timestamp: time + 13, uncles: [`0x${'cc'.repeat(32)}`] };
  first.send('block', { id: 'test-node-4', block: parent });
  await new Promise((resolve) => setTimeout(resolve, 300));
  second.send('block', { id: 'test-node-5', block: parent });
  first.send('block', { id: 'test-node-4', block: child });

  const charts = (await dashboard.next(
    (message) =>
      message.action === 'charts' &&
      ((message.data as { height?: number[] })?.height ?? []).includes(HEIGHT + 3)
  )) as { data: Record<string, number[]> };
  const last = (list: number[]) => list.slice(-2);
  assert.deepEqual(last(charts.data.height), [HEIGHT + 2, HEIGHT + 3]);
  assert.deepEqual(last(charts.data.blocktime), [charts.data.blocktime.at(-2), 13]);
  assert.deepEqual(last(charts.data.transactions), [2, 0]);
  assert.deepEqual(last(charts.data.uncles), [0, 1]);
  assert.deepEqual(last(charts.data.gasSpending), [42_000, 0]);
  // test-node-5 had the parent about 300 ms after test-node-4: the average of 0 and that
  const [parentPropagation] = last(charts.data.propagation);
  assert.ok(parentPropagation >= 100 && parentPropagation < 1_000, String(parentPropagation));
  dashboard.close();
  first.close();
  second.close();
});

test("the header figures are the chain head's, and only connected nodes count as active", async () => {
  const node = await reporter('test-node-6', SECRETS[0]);
  await node.next((message) => message.emit?.[0] === 'ready');
  node.send('stats', {
    id: 'test-node-6',
    stats: { active: true, syncing: false, mining: true, hashrate: 0, peers: 9, gasPrice: 0 },
  });
  const head = {
    ...block(HEIGHT + 4),
    timestamp: Math.floor(Date.now() / 1000) - 5,
    difficulty: '2000',
    gasLimit: 7_654_321,
    uncles: [`0x${'dd'.repeat(32)}`, `0x${'ee'.repeat(32)}`],
  };
  node.send('block', { id: 'test-node-6', block: head });

  type Figures = Record<string, { value: number | null }>;
  let stats: Figures = {};
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const dashboard = connect('/primus');
    await dashboard.opened;
    const init = (await dashboard.next((message) => message.action === 'init')) as {
      data: { stats: Figures };
    };
    dashboard.close();
    stats = init.data.stats;
    if (stats.gasLimit?.value === 7_654_321 && stats.activeNodes?.value === 1) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.equal(stats.gasLimit.value, 7_654_321, 'the gas limit of the newest block');
  assert.equal(stats.difficulty.value, 2000);
  assert.equal(stats.uncles.value, 2, "the newest block's uncles, not a sum over the nodes");
  // the reporters of the earlier tests are gone; the one connected now is the only active node
  assert.equal(stats.activeNodes.value, 1);
  const since = stats.lastBlock.value ?? -1;
  assert.ok(since >= 4 && since < 60, `seconds since the newest block: ${since}`);
  node.close();
});
