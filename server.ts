#!/usr/bin/env tsx
// Server: Vite middleware (dev) + WebSocket (Primus) on one port.
// In production the static client (dist/) is served by Nginx, which reverse-
// proxies /primus, /external, /api and /geoip to this process — so this process
// does no static file serving in production.
import expressApp from './lib/express.js';
import { banned, reserved, loadGeoOverrides } from './lib/utils/config.js';
import Collection from './lib/collection.js';
import type { GeoData, NodeData } from './lib/collection.js';
import { fromCloudflareHeaders } from './lib/geo.js';
import geoip from 'geoip-lite';
import http from 'http';
import Primus from 'primus';
import primusEmit from 'primus-emit';
import primusSparkLatency from 'primus-spark-latency';

const PORT = parseInt(process.env.PORT || '3000', 10);
const dev = process.env.NODE_ENV !== 'production';
const WS_SECRET_ENV = process.env.WS_SECRET || '';
const WS_SECRET = WS_SECRET_ENV.includes('|') ? WS_SECRET_ENV.split('|') : [WS_SECRET_ENV];

const app = expressApp;
const server = http.createServer(app);

// Primus for client updates
const clientPrimus = new Primus(server, {
  transformer: 'websockets',
  pathname: '/primus',
  parser: 'JSON',
});
clientPrimus.plugin('emit', primusEmit);

// External Primus (if needed)
const externalPrimus = new Primus(server, {
  transformer: 'websockets',
  pathname: '/external',
  parser: 'JSON',
});
externalPrimus.plugin('emit', primusEmit);

// API Primus
const apiPrimus = new Primus(server, {
  transformer: 'websockets',
  pathname: '/api',
  parser: 'JSON',
});
apiPrimus.plugin('emit', primusEmit);
apiPrimus.plugin('spark-latency', primusSparkLatency);

// Add global error handling
apiPrimus.on('error', (err: Error) => {
  console.error('API Primus error:', err.message);
});

// Initialize Collection with externalPrimus
const Nodes = new Collection(externalPrimus);

// Block history for block time calculation with node-specific arrival tracking
interface BlockHistoryEntry {
  number: number;
  timestamp: number;
  firstArrival: number;
}

let blockHistory: BlockHistoryEntry[] = [];

// Operator-provided geo overrides (loaded once at startup). Empty unless a
// geo-overrides.json / GEO_OVERRIDES_FILE is present. See lib/utils/config.ts.
const geoOverrides = loadGeoOverrides();

// Operator overrides win over every lookup. Match on node id first, then display
// name, since the reporter id and the shown name can differ between clients.
function geoOverrideFor(node: NodeData) {
  const override =
    geoOverrides[node.id] || (node.info?.name ? geoOverrides[node.info.name] : undefined);
  return override && Array.isArray(override.ll) && override.ll.length === 2 ? override : undefined;
}

function isLocalOrPrivate(ip: string): boolean {
  return (
    ip === '127.0.0.1' ||
    ip === 'localhost' ||
    ip === '::1' ||
    ip.startsWith('10.') ||
    ip.startsWith('192.168.') ||
    /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(ip) ||
    ip === '0.0.0.0'
  );
}

// Function to set geographic information for a node. `cloudflare` is Cloudflare's
// location of the reporter from its login request (lib/geo.ts), which comes before
// geoip-lite; operator overrides still come first.
function setGeo(node: NodeData, ip: string, cloudflare: GeoData | null = null): NodeData {
  if (!ip) return node;

  let cleanIp = ip;
  if (ip.substr(0, 7) === '::ffff:') {
    cleanIp = ip.substr(7);
  }

  // The address stays on the server (node.ip, set at login). `info` goes to every
  // dashboard, so the address is not put there.
  if (!node.info) node.info = {};

  const override = geoOverrideFor(node);
  if (override) {
    node.geo = {
      range: [0, 0],
      country: override.country ?? '',
      region: override.region ?? '',
      eu: '0',
      timezone: override.timezone ?? '',
      city: override.city ?? '',
      ll: override.ll,
      metro: 0,
      area: 20,
    };
    node.latitude = override.ll[0];
    node.longitude = override.ll[1];
    return node;
  }

  if (cloudflare?.ll) {
    node.geo = cloudflare;
    node.latitude = cloudflare.ll[0];
    node.longitude = cloudflare.ll[1];
    console.log(
      `Geo for ${node.id}: ${cloudflare.city || '?'}, ${cloudflare.country || '?'} (Cloudflare)`
    );
    return node;
  }

  if (isLocalOrPrivate(cleanIp)) {
    console.log('Detected localhost/private IP:', cleanIp, '- Setting to Tokyo');
    node.geo = {
      range: [0, 0],
      country: 'JP',
      region: '13',
      eu: '0',
      timezone: 'Asia/Tokyo',
      city: 'Tokyo',
      ll: [35.6895, 139.6917],
      metro: 0,
      area: 50,
    };
    node.latitude = 35.6895;
    node.longitude = 139.6917;
    return node;
  }

  const geo = geoip.lookup(cleanIp);
  node.geo = geo as NodeData['geo'];

  if (geo && geo.ll && geo.ll.length === 2) {
    node.latitude = geo.ll[0];
    node.longitude = geo.ll[1];
  } else {
    console.log('Geo lookup failed for IP:', cleanIp, '- Setting to Tokyo');
    node.geo = {
      range: [0, 0],
      country: 'JP',
      region: '13',
      eu: '0',
      timezone: 'Asia/Tokyo',
      city: 'Tokyo',
      ll: [35.6895, 139.6917],
      metro: 0,
      area: 50,
    };
    node.latitude = 35.6895;
    node.longitude = 139.6917;
  }

  return node;
}

// Headers that carry the real client IP, in order of preference.
//
// `X-Forwarded-For` is deliberately NOT trusted by default: Nginx appends to
// whatever the client sent, so a reporter can prepend any address and forge its
// apparent origin. A rogue reporter did exactly that, showing up as 1.2.3.4 and
// slipping past any IP-based block. The defaults below are headers the edge
// overwrites and the client therefore cannot control: Cloudflare sets
// `CF-Connecting-IP`, and Nginx sets `X-Real-IP` from `$remote_addr`.
// Override with TRUSTED_IP_HEADERS (comma-separated) for other deployments.
const TRUSTED_IP_HEADERS = (process.env.TRUSTED_IP_HEADERS || 'cf-connecting-ip,x-real-ip')
  .split(',')
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean);

// Resolve the client IP of a spark, preferring headers the client cannot forge.
function getNodeIP(spark: any): string | null {
  const headers = spark?.request?.headers;
  if (headers) {
    for (const name of TRUSTED_IP_HEADERS) {
      const raw = headers[name];
      const value = Array.isArray(raw) ? raw[0] : raw;
      if (typeof value === 'string' && value.trim()) {
        // Even a trusted header may carry a list; the first entry is the client.
        return value.split(',')[0].trim();
      }
    }
  }

  // No trusted header (direct connection, or a proxy that sets neither).
  if (spark?.request?.connection?.remoteAddress) {
    return spark.request.connection.remoteAddress;
  }

  // Last resort: Primus' own view, which may itself be derived from
  // X-Forwarded-For and so is only used when nothing better exists.
  if (spark?.address?.ip) {
    return spark.address.ip;
  }

  return null;
}

// Helper function to get totalDifficulty from node
function getNodeTotalDifficulty(node: NodeData): number {
  if (!node?.stats?.block) return 0;
  const block = node.stats.block;
  let diff: number | string = block.totalDifficulty || block.totalDiff || block.difficulty || 0;
  if (typeof diff === 'string') {
    diff = parseInt(diff, 10) || 0;
  }
  return diff as number;
}

const MAX_BLOCK_HISTORY = 200;

// Node-specific block tracking for propagation calculation
const nodeBlockHistory = new Map<string, Map<number, number>>();

// Propagation history for each node
const propagationHistory = new Map<string, number[]>();
const MAX_PROPAGATION_HISTORY = 20;

// Add block to history with specific arrival time
function addBlockToHistoryWithArrival(
  blockNumber: number,
  timestamp: number,
  arrivalTime: number
): void {
  let blockTimestamp = timestamp;

  if (blockTimestamp < 1e6) {
    console.log('Detected truncated timestamp from API:', blockTimestamp, '- Using current time');
    blockTimestamp = Date.now();
  } else if (blockTimestamp < 10000000000) {
    blockTimestamp = blockTimestamp * 1000;
  }

  const existingIndex = blockHistory.findIndex((block) => block.number === blockNumber);

  if (existingIndex === -1) {
    blockHistory.push({
      number: blockNumber,
      timestamp: blockTimestamp,
      firstArrival: arrivalTime,
    });

    blockHistory.sort((a, b) => b.number - a.number);

    if (blockHistory.length > MAX_BLOCK_HISTORY) {
      blockHistory = blockHistory.slice(0, MAX_BLOCK_HISTORY);
    }

    console.log('Added block', blockNumber, 'to history with first arrival:', arrivalTime);
  }
}

// Add propagation time to node history
function addPropagationToHistory(nodeId: string, propagationMs: number): void {
  if (!propagationHistory.has(nodeId)) {
    propagationHistory.set(nodeId, []);
  }

  const nodeHistory = propagationHistory.get(nodeId)!;
  nodeHistory.push(propagationMs);

  if (nodeHistory.length > MAX_PROPAGATION_HISTORY) {
    nodeHistory.shift();
  }

  console.log(
    `Added propagation ${propagationMs}ms to ${nodeId} history. History length: ${nodeHistory.length}`
  );
}

// Calculate average propagation for a node
function calculateAvgPropagation(nodeId: string): number {
  const nodeHistory = propagationHistory.get(nodeId);
  if (!nodeHistory || nodeHistory.length === 0) {
    return 0;
  }

  const sum = nodeHistory.reduce((acc, prop) => acc + prop, 0);
  const avg = Math.round(sum / nodeHistory.length);

  console.log(
    `Calculated avg propagation for ${nodeId}: ${avg}ms (from ${nodeHistory.length} samples)`
  );
  return avg;
}

// Average block time over the block history; null until two consecutive blocks are known
function calculateAvgBlockTime(_nodes: NodeData[]): number | null {
  if (blockHistory.length < 2) {
    return null;
  }

  const recentBlocks = blockHistory.slice(0, Math.min(50, blockHistory.length));

  let totalTimeDiff = 0;
  let validDiffs = 0;

  for (let i = 0; i < recentBlocks.length - 1; i++) {
    const currentBlock = recentBlocks[i];
    const previousBlock = recentBlocks[i + 1];

    if (currentBlock.number === previousBlock.number + 1) {
      const timeDiff = (currentBlock.timestamp - previousBlock.timestamp) / 1000;

      if (timeDiff > 0.5 && timeDiff < 300) {
        totalTimeDiff += timeDiff;
        validDiffs++;
      }
    }
  }

  if (validDiffs === 0) {
    return null;
  }

  const avgBlockTime = totalTimeDiff / validDiffs;
  return Math.max(0.5, Math.min(120, Math.round(avgBlockTime * 100) / 100));
}

// Network hashrate from the head's difficulty and the average block time; null without either
function calculateAvgHashrate(
  difficulty: number | null,
  avgBlockTime: number | null
): number | null {
  if (!difficulty || !avgBlockTime || avgBlockTime <= 0) return null;
  return Math.round(difficulty / avgBlockTime);
}

// Calculate average gas price from connected nodes.
// gasPrice MUST be coerced to a number before summation. Ovbc nodes report it
// as a string ("1000000000") while Gvbc nodes report the number 1000000000;
// with a string in the mix, `sum + price` becomes string concatenation, so
// e.g. nineteen "1000000000" values concatenate into a ~190-digit string that
// divides down to ~5e+178 — the bogus e+178 Gniku seen in the UI. The upper
// bound (1e15 wei = 1,000,000 Gniku) then rejects genuinely corrupt readings.
const MAX_REASONABLE_GAS_PRICE = 1e15;

function calculateAvgGasPrice(nodes: NodeData[]): number | null {
  if (!nodes || nodes.length === 0) return null;

  const gasPrices = nodes
    .map((node) => {
      const raw = node.stats?.gasPrice;
      const price = typeof raw === 'string' ? parseInt(raw, 10) : raw;
      return typeof price === 'number' && !isNaN(price) ? price : 0;
    })
    .filter((price) => price > 0 && price <= MAX_REASONABLE_GAS_PRICE);

  if (gasPrices.length === 0) return null;

  const avgPrice = gasPrices.reduce((sum, price) => sum + price, 0) / gasPrices.length;
  return Math.round(avgPrice);
}

// Calculate individual node's block time (seconds ago)
function calculateNodeBlockTime(node: NodeData): number {
  if (!node.stats?.block?.timestamp && !node.stats?.block?.time) {
    return 0;
  }

  const blockTimestamp = node.stats.block!.timestamp || node.stats.block!.time || 0;
  let blockTimeMs: number;

  if (blockTimestamp < 1e6) {
    return 0;
  } else if (blockTimestamp < 10000000000) {
    blockTimeMs = blockTimestamp * 1000;
  } else {
    blockTimeMs = blockTimestamp;
  }

  const currentTime = Date.now();
  const secondsAgo = Math.floor((currentTime - blockTimeMs) / 1000);

  return Math.max(0, secondsAgo);
}

// A node as every dashboard sees it. Only this shape leaves the server: until
// 2026-12-02 the per-node messages sent the stored node itself, which carried the
// reporter's shared secret, its address and its socket id. Node addresses are not
// sent (a reporter may also put one in its own info).
function serializeNode(node: NodeData) {
  const { ip: _ip, ...info } = (node.info || {}) as Record<string, unknown>;
  return {
    id: node.id,
    name: node.info?.name || node.id,
    type: node.info?.type || node.info?.client || 'unknown',
    info,
    // The page greys out a node whose reporter has gone (Nodes.tsx reads stats.active)
    stats: { active: node.stats?.active !== false },
    geo: node.geo || null,
    latitude: node.latitude || null,
    longitude: node.longitude || null,
    latency: node.stats?.latency || 0,
    mining: node.stats?.mining || false,
    peers: node.stats?.peers || 0,
    pending: node.stats?.pending || 0,
    block: node.stats?.block?.number || 0,
    blockHash: node.stats?.block?.hash || '',
    totalDifficulty: getNodeTotalDifficulty(node),
    transactions: node.stats?.block?.transactions?.length || 0,
    uncles: node.stats?.block?.uncles?.length || 0,
    lastBlockTime: calculateNodeBlockTime(node),
    propagation: node.stats?.block?.propagation || 0,
    propagationAvg: node.stats?.propagationAvg || 0,
    uptime: node.stats?.uptime
      ? typeof node.stats.uptime === 'number'
        ? { lastStatus: node.stats.uptime }
        : node.stats.uptime
      : node.uptime || { up: 0, down: 0, lastStatus: 100 },
  };
}

// The ethstats reporting protocol trusts whatever block number a reporter sends.
// A node that has authenticated (valid WS_SECRET) can therefore claim an absurd
// height — a rogue reporter was sending block 999,999,998, which won the naive
// Math.max below and poisoned the dashboard's headline "best block". Derive a
// consensus height from the MEDIAN of all reported heights (robust while honest
// nodes are the majority) and ignore anything implausibly far ahead of it. A
// real node can be a few blocks ahead mid-propagation, never millions; nodes
// BEHIND the median are kept because that is genuine sync lag, not forgery.
const BLOCK_LEAD_TOLERANCE = 100;

// How far ahead of the highest height seen so far a reporter may claim to be
// before its block is dropped at ingestion (about two weeks of blocks: the
// chain averages about 13 s a block). Wide on purpose: see the ingestion guard
// in the `block` handler.
const MAX_BLOCK_LEAD = 100_000;

function getConsensusBlockHeight(allNodes: NodeData[]): number {
  const heights = allNodes
    .map((node) => node.stats?.block?.number || 0)
    .filter((n) => typeof n === 'number' && n > 0)
    .sort((a, b) => a - b);
  if (heights.length === 0) return 0;
  return heights[Math.floor(heights.length / 2)];
}

function calculateBestBlock(allNodes: NodeData[]): number {
  const consensus = getConsensusBlockHeight(allNodes);
  const plausible = allNodes
    .map((node) => node.stats?.block?.number || 0)
    .filter((n) => n > 0 && (consensus === 0 || n <= consensus + BLOCK_LEAD_TOLERANCE));
  return plausible.length ? Math.max(...plausible) : 0;
}

// The header figures of the dashboard. The block figures (difficulty, uncles, gas limit, the
// seconds since it) are the chain head's, from the blocks the reporters sent
// (Nodes.chartHistory()); a figure the server does not have yet is null (the page shows "--")
// rather than a stand-in. Until 2026-12-01 the gas limit was a fixed 8,000,000, the uncles the sum
// over every node's latest block, every node counted as active, the seconds since the last block
// a random number, and difficulty, hashrate and gas price had made-up defaults.
function calculateStats(allNodes: NodeData[]) {
  const bestBlock = calculateBestBlock(allNodes);
  const avgBlockTime = calculateAvgBlockTime(allNodes);
  const history = Nodes.chartHistory();
  const newest = history.height.length - 1;
  const head =
    newest >= 0
      ? {
          difficulty: history.difficulty[newest],
          uncles: history.uncles[newest],
          gasLimit: history.gasLimit[newest],
          timestamp: history.timestamp[newest],
        }
      : null;
  const difficulty = head && head.difficulty > 0 ? head.difficulty : null;

  return {
    bestBlock: { value: bestBlock },
    activeNodes: { value: allNodes.filter((node) => node.stats?.active === true).length },
    avgBlockTime: { value: avgBlockTime },
    difficulty: { value: difficulty },
    avgNetworkHashrate: { value: calculateAvgHashrate(difficulty, avgBlockTime), unit: 'H/s' },
    uncles: { value: head ? head.uncles : null },
    gasPrice: { value: calculateAvgGasPrice(allNodes) },
    gasLimit: { value: head && head.gasLimit > 0 ? head.gasLimit : null },
    lastBlock: {
      value: head ? Math.max(0, Math.round(Date.now() / 1000 - head.timestamp)) : null,
    },
  };
}

// A reporter's socket closed. A reporter that reconnects logs in on its new socket
// before the old one is closed, so only the socket that owns the node marks it away.
function markAway(spark: any): void {
  const node = spark?.nodeId ? Nodes.getNode({ id: spark.nodeId }) : undefined;
  if (!node || node.spark !== spark.id) return;
  Nodes.inactive(node.id, (err, info) => {
    if (!err && info) clientPrimus.write({ action: 'inactive', data: { id: info.id } });
  });
}

// A node whose reporter has been away for 30 minutes leaves the list (until then the
// page shows it greyed out). Removed nodes drop off the pages with the next block's
// node list. 30 minutes leaves the outside monitoring, which flags a node about 6
// minutes behind the others on two runs 5 minutes apart, time to report a reporter
// that stopped before its entry disappears.
const NODE_GONE_AFTER_MS = 30 * 60 * 1000;
setInterval(() => {
  const gone = Nodes.removeGone(NODE_GONE_AFTER_MS);
  if (gone.length) console.log('Removed nodes away for 30 minutes:', gone.join(', '));
}, 60 * 1000).unref();

// Update nodes and send data to all connected clients
setInterval(() => {
  const allNodes = Nodes.all();

  if (allNodes.length === 0) {
    console.log('No nodes available for update');
    return;
  }

  const updatedStats = calculateStats(allNodes);
  const nodesData = allNodes.map(serializeNode);

  clientPrimus.forEach((spark: any) => {
    if (!spark.readyState || spark.readyState !== 1) {
      return;
    }
    spark.write({ action: 'update', data: { nodes: nodesData, stats: updatedStats } });
  });
}, 1000);

// Charts callback
Nodes.setChartsCallback((err, charts) => {
  if (!err) {
    clientPrimus.forEach((spark: any) => {
      spark.write({ action: 'charts', data: charts });
    });
  }
});

// A block arrives from every node within a second or so: the charts go out once after them
let chartsTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleCharts(): void {
  if (chartsTimer) return;
  chartsTimer = setTimeout(() => {
    chartsTimer = null;
    Nodes.getCharts();
  }, 1000);
}

// Handle API connections and events
//
// Cap concurrent *API* sockets, but measure the live count directly from
// apiPrimus instead of a hand-maintained counter. The previous gauge relied on
// a `close` handler to decrement, but under the websockets transformer a socket
// that never completes `hello` may not emit `close`, so the counter only grew
// and eventually pinned at the cap — after which every genuine reconnecting
// reporter was bounced before it could authenticate (stale heads everywhere).
const C_LIMIT = 200;

// Every reporter event carries an object. Anything else (a bare `{"emit":["block"]}`, a null) is
// dropped before it is read: reading a field of it threw inside the event, and nothing catches an
// error there, so one such message from anyone stopped the whole server.
const isMessage = (data: unknown): boolean => typeof data === 'object' && data !== null;

// Reporters that connect but never send `hello` (half-open / churning sockets)
// would otherwise linger and crowd out the cap. Close anything that hasn't
// authenticated within this window.
const HELLO_TIMEOUT_MS = 15000;

function countApiSparks(): number {
  let n = 0;
  apiPrimus.forEach(() => {
    n++;
  });
  return n;
}

apiPrimus.on('connection', (spark: any) => {
  console.log('API connection opened:', spark.address.ip);

  spark.on('close', () => {
    if (spark.helloTimer) {
      clearTimeout(spark.helloTimer);
      spark.helloTimer = null;
    }
    console.log('API connection closed:', spark.address.ip);
  });

  if (countApiSparks() > C_LIMIT) {
    // Do not ask the client to immediately reconnect: that turns an
    // overloaded server into a reconnection storm.
    console.warn('API connection rejected (cap reached):', spark.address.ip);
    spark.end(undefined, { reconnect: false });
    return;
  }

  // Drop sockets that never authenticate so they can't accumulate.
  spark.helloTimer = setTimeout(() => {
    if (!spark.auth) {
      console.warn('API connection timed out before hello:', spark.address.ip);
      spark.end(undefined, { reconnect: false });
    }
  }, HELLO_TIMEOUT_MS);

  spark.on('error', (err: Error) => {
    console.error('API spark error:', spark.address.ip, err.message);
  });

  spark.on('disconnect', () => {
    console.log('API connection disconnected:', spark.address.ip);
    if (spark.auth) markAway(spark);
  });

  spark.on('hello', (data: any) => {
    if (!isMessage(data)) return;
    console.log('API CON Hello', data.id);
    // Resolve the IP from trusted headers so the ban list cannot be side-stepped
    // by forging X-Forwarded-For.
    const clientIP = getNodeIP(spark) || spark.address.ip;
    if (
      !data.secret ||
      WS_SECRET.indexOf(data.secret) === -1 ||
      banned.includes(clientIP) ||
      !data.id ||
      reserved.includes(data.id)
    ) {
      spark.end(undefined, { reconnect: false });
      // Never log `data` itself: it carries the shared secret, which would then
      // sit in the journal for anyone who can read logs.
      console.error('API CON Closed - wrong auth', { id: data?.id, ip: clientIP });
      return;
    }

    spark.auth = true;
    spark.nodeId = data.id;
    // The secret only authenticates the login; the stored node must not keep it.
    delete data.secret;
    data.ip = clientIP;
    data.spark = spark.id;
    data.latency = spark.latency || 0;

    // Authenticated: cancel the pre-hello timeout so the socket is kept.
    if (spark.helloTimer) {
      clearTimeout(spark.helloTimer);
      spark.helloTimer = null;
    }

    const nodeIP = clientIP;

    Nodes.add(data, (err, info) => {
      if (!err && info) {
        console.log('API CON Node added:', info.id);

        const addedNode = Nodes.getNode({ id: data.id });
        if (addedNode) {
          setGeo(addedNode, nodeIP, fromCloudflareHeaders(spark.request?.headers));

          console.log('Node details:', {
            id: addedNode.id,
            ip: nodeIP,
            geo: addedNode.geo,
            latitude: addedNode.latitude,
            longitude: addedNode.longitude,
            active: addedNode.stats?.active,
            statsExists: !!addedNode.stats,
            blockNumber: addedNode.stats?.block?.number,
            infoType: addedNode.info?.type,
            infoClient: addedNode.info?.client,
            infoNode: addedNode.info?.node,
          });

          if (!addedNode.info) {
            addedNode.info = {};
          }
          if (!addedNode.info.type && !addedNode.info.client) {
            addedNode.info.client = 'gvbc/v1.0.0';
            addedNode.info.type = 'ethereum';
          }

          if (!addedNode.stats) {
            addedNode.stats = { active: true };
          }

          if (!addedNode.stats.active) {
            console.log('Setting node as active');
            addedNode.stats.active = true;
          }
        }

        spark.emit('ready');

        const allNodes = Nodes.all();
        console.log('Raw nodes from collection:', allNodes.length);

        const nodesData = allNodes.map(serializeNode);
        const stats = calculateStats(allNodes);

        // Broadcast to clients (stats variable used implicitly in the interval)
        void stats;
        void nodesData;
      }
    });
  });

  spark.on('update', (data: any) => {
    if (!spark.auth || !isMessage(data)) return;
    console.log(
      'API UPDATE received from',
      spark.nodeId,
      ':',
      JSON.stringify(data).substring(0, 200)
    );
    Nodes.update(spark.nodeId, data, (err, info) => {
      if (!err && info) {
        console.log('Update processed, broadcasting:', info.id);
        // The page reads id and stats here; never send the stored node (see serializeNode)
        clientPrimus.forEach((clientSpark: any) => {
          clientSpark.write({ action: 'update', data: { id: info.id, stats: info.stats } });
        });
      } else if (err) {
        console.error('Update error:', err);
      }
    });
  });

  spark.on('block', (data: any) => {
    // Only a reporter that has said hello may add blocks: the propagation bookkeeping below
    // feeds the shared block history (the average block time), so it waits for the check too.
    if (!spark.auth || !isMessage(data)) return;
    const blockReceiveTime = Date.now();
    console.log(
      'API BLOCK received from',
      spark.nodeId,
      ':',
      JSON.stringify(data).substring(0, 200)
    );

    if (data.stats?.latency && typeof data.stats.latency === 'number' && data.stats.latency > 0) {
      spark.measuredLatency = data.stats.latency;
      const node = Nodes.getNode({ id: spark.nodeId });
      if (node && node.stats) {
        node.stats.latency = data.stats.latency;
      }
    }

    const block = data.block || data;
    if (!block || block.timestamp === undefined || block.timestamp === null) {
      console.error('Received block without timestamp:', data);
      return;
    }

    // Reject absurd heights before they reach the collection. Authenticating only
    // proves a reporter knows the shared secret, not that it is honest: one was
    // reporting block 999,999,998. Dropping it here (not just when the headline is
    // computed) keeps the forged height out of per-node state, propagation history
    // and the charts as well.
    //
    // The reference is the highest height ALREADY accepted, with a deliberately
    // wide margin — not the median with a tight one. After an outage every
    // reporter can be far behind the real chain, and the first node to catch up
    // would legitimately jump well past the others; a tight median-based bound
    // would reject exactly that recovery. A forged height is orders of magnitude
    // out, so a wide bound still catches it. The tight, median-based rule stays
    // where it is safe to be strict: computing the headline best block.
    const reportedNumber = Number(block.number);
    if (!Number.isInteger(reportedNumber) || reportedNumber < 0) {
      console.warn('Rejected block with invalid number from', spark.nodeId, ':', block.number);
      return;
    }
    const highestAccepted = Nodes.all().reduce((max, node) => {
      const n = node.stats?.block?.number;
      return typeof n === 'number' && Number.isFinite(n) && n > max ? n : max;
    }, 0);
    if (highestAccepted > 0 && reportedNumber > highestAccepted + MAX_BLOCK_LEAD) {
      console.warn(
        'Rejected implausible block from',
        spark.nodeId,
        ':',
        reportedNumber,
        '(highest accepted',
        highestAccepted,
        ')'
      );
      return;
    }

    if (block.timestamp < 1e6) {
      console.log(
        'Fixing corrupted block timestamp from VirBiCoin API:',
        block.timestamp,
        '-> current time in milliseconds'
      );
      block.timestamp = Date.now();
      if (data.block) data.block.timestamp = Date.now();
    }

    // Calculate propagation using proper block-to-block timing per node
    if (data.block) {
      let blockTimestampMs: number;
      if (data.block.timestamp < 1e12) {
        blockTimestampMs = data.block.timestamp * 1000;
      } else {
        blockTimestampMs = data.block.timestamp;
      }

      if (!nodeBlockHistory.has(spark.nodeId)) {
        nodeBlockHistory.set(spark.nodeId, new Map());
      }

      const nodeBlocks = nodeBlockHistory.get(spark.nodeId)!;
      let propagationMs = 0;
      let arrivedTime = blockReceiveTime;

      // Duplicate (same block number already seen from this node): skip only the
      // propagation bookkeeping, but still fall through to Nodes.addBlock so the
      // node's displayed head keeps updating. Returning here used to wedge a
      // node at a stale block whenever its reporter re-sent a block number
      // (reconnect / periodic full report), since the number stayed in the map.
      const isDuplicate = nodeBlocks.has(data.block.number);
      spark.lastBlockWasDuplicate = isDuplicate;

      if (!isDuplicate) {
        const existingBlock = blockHistory.find((b) => b.number === data.block.number);

        if (existingBlock) {
          propagationMs = Math.max(0, blockReceiveTime - existingBlock.firstArrival);
          arrivedTime = existingBlock.firstArrival;
          console.log(
            'Block',
            data.block.number,
            'from',
            spark.nodeId,
            '- propagation from first arrival:',
            propagationMs,
            'ms'
          );
        } else {
          propagationMs = 0;
          arrivedTime = blockReceiveTime;
          console.log(
            'Block',
            data.block.number,
            'first arrival from',
            spark.nodeId,
            '- reference time set'
          );
        }

        nodeBlocks.set(data.block.number, blockReceiveTime);

        // Evict the oldest *inserted* entry (Map preserves insertion order).
        // Using Math.min(number) instead would repeatedly drop the lowest block
        // number, which could re-admit an already-seen current block and let it
        // be treated as a fresh first-arrival forever.
        if (nodeBlocks.size > 50) {
          const oldestKey = nodeBlocks.keys().next().value;
          if (oldestKey !== undefined) nodeBlocks.delete(oldestKey);
        }

        data.block.received = blockReceiveTime;
        data.block.arrived = arrivedTime;
        data.block.propagation = Math.round(propagationMs);

        console.log('Block propagation calculated (per-node tracking):', {
          blockNumber: data.block.number,
          nodeId: spark.nodeId,
          blockTimestamp: data.block.timestamp,
          blockTimestampMs,
          firstArrival: arrivedTime,
          receiveTime: blockReceiveTime,
          propagationMs,
        });

        addBlockToHistoryWithArrival(data.block.number, blockTimestampMs, arrivedTime);
      } else {
        // Keep prior propagation if present so the client field stays stable.
        if (data.block.propagation === undefined) data.block.propagation = 0;
        console.log(
          'Node',
          spark.nodeId,
          'resent block',
          data.block.number,
          '- refreshing head without recomputing propagation'
        );
      }
    }

    Nodes.addBlock(spark.nodeId, data.block || data, (err, info) => {
      if (!err && info) {
        console.log('Block processed, broadcasting:', info.id);

        if (data.block && data.block.propagation !== undefined && !spark.lastBlockWasDuplicate) {
          addPropagationToHistory(spark.nodeId, data.block.propagation);
          scheduleCharts();

          const avgPropagation = calculateAvgPropagation(spark.nodeId);
          if (info.stats) {
            info.stats.propagationAvg = avgPropagation;
          }
        }

        const allNodes = Nodes.all();
        const updatedStats = calculateStats(allNodes);
        const nodesData = allNodes.map(serializeNode);

        // No latency ping here: right after this message the page is busy with it, and
        // the ping measured that instead of the connection (Page Latency jumped). The
        // pages are pinged every 10 s instead (src/latency.ts smooths what they show).
        clientPrimus.forEach((clientSpark: any) => {
          clientSpark.write({
            action: 'block',
            data: { nodes: nodesData, stats: updatedStats },
          });
        });
      } else if (err) {
        console.error('Block error:', err);
      }
    });
  });

  spark.on('pending', (data: any) => {
    if (!spark.auth || !isMessage(data)) return;
    console.log(
      'API PENDING received from',
      spark.nodeId,
      ':',
      JSON.stringify(data).substring(0, 100)
    );
    Nodes.updatePending(spark.nodeId, data.stats || data, (err, info) => {
      if (!err && info) {
        console.log('Pending processed, broadcasting:', info.id);
        // The page reads id and pending here; never send the stored node (see serializeNode)
        const pending = { id: info.id, pending: info.stats?.pending ?? 0 };
        clientPrimus.forEach((clientSpark: any) => {
          clientSpark.write({ action: 'pending', data: pending });
        });
      } else if (err) {
        console.error('Pending error:', err);
      }
    });
  });

  spark.on('stats', (data: any) => {
    if (!spark.auth || !isMessage(data)) return;
    console.log(
      'API STATS received from',
      spark.nodeId,
      ':',
      JSON.stringify(data).substring(0, 200)
    );

    const statsData = data.stats || data;
    if (statsData.latency && typeof statsData.latency === 'number' && statsData.latency > 0) {
      spark.measuredLatency = statsData.latency;
    }

    Nodes.updateStats(spark.nodeId, statsData, (err, info) => {
      if (!err && info) {
        console.log('Stats processed, broadcasting:', info.id);

        const allNodes = Nodes.all();
        const updatedStats = calculateStats(allNodes);
        const nodesData = allNodes.map(serializeNode);

        clientPrimus.forEach((clientSpark: any) => {
          clientSpark.write({
            action: 'stats',
            data: { nodes: nodesData, stats: updatedStats },
          });
        });
      } else if (err) {
        console.error('Stats error:', err);
      }
    });
  });

  spark.on('history', (data: any) => {
    if (!spark.auth) return;
    Nodes.addHistory(spark.id, data, (err, info) => {
      if (!err && info) {
        clientPrimus.forEach((clientSpark: any) => {
          clientSpark.write({ action: 'history', data: info });
        });
      }
    });
  });

  spark.on('node-ping', (data: any) => {
    if (!spark.auth || !isMessage(data)) return;
    console.log('API PIN Ping from:', data.id || spark.nodeId, 'clientTime:', data.clientTime);
    spark.emit('node-pong', {
      clientTime: data.clientTime,
      serverTime: Date.now(),
    });
  });

  spark.on('node-pong', (_data: any) => {
    if (!spark.auth) return;
    if (spark.pingStartTime && spark.nodeId) {
      const latency = Math.ceil((Date.now() - spark.pingStartTime) / 2);

      const node = Nodes.getNode({ id: spark.nodeId });
      if (node && node.stats) {
        node.stats.latency = latency;
      }

      spark.measuredLatency = latency;
      spark.latency = latency;
    }
  });

  spark.on('latency', (data: any) => {
    if (!spark.auth || !isMessage(data)) return;

    const nodeId = data.id || spark.nodeId;
    let latencyValue = 0;
    if (typeof data.latency === 'string') {
      latencyValue = parseInt(data.latency, 10);
    } else if (typeof data.latency === 'number') {
      latencyValue = data.latency;
    }

    console.log('API PIN Latency from:', nodeId, 'value:', latencyValue, 'ms');

    if (latencyValue > 0 && !isNaN(latencyValue)) {
      spark.measuredLatency = latencyValue;
      spark.latency = latencyValue;

      const node = Nodes.getNode({ id: nodeId });
      if (node && node.stats) {
        node.stats.latency = latencyValue;
        console.log('Updated node latency:', nodeId, '->', latencyValue, 'ms');
      }

      clientPrimus.forEach((clientSpark: any) => {
        clientSpark.write({
          action: 'latency',
          data: { id: nodeId, latency: latencyValue },
        });
      });
    }
  });

  spark.on('end', () => markAway(spark));
});

// Handle client connections
clientPrimus.on('connection', (spark: any) => {
  console.log('Client connected to /primus');
  console.log('Connection ID:', spark.id);
  console.log('Remote address:', spark.address);

  spark.pingCompleted = false;

  spark.on('ready', () => {
    console.log('Client ready, sending initial data');

    const allNodes = Nodes.all();
    const nodesData = allNodes.map(serializeNode);
    const stats = calculateStats(allNodes);

    spark.write({ action: 'init', data: { nodes: nodesData, stats } });
    Nodes.getCharts();
  });

  // Send initial data immediately
  const allNodesInit = Nodes.all();
  const nodesInit = allNodesInit.map(serializeNode);
  const statsInit = calculateStats(allNodesInit);

  const initData = { action: 'init', data: { nodes: nodesInit, stats: statsInit } };
  spark.write(initData);
  spark.write(initData);

  setTimeout(() => {
    if (spark.id && !spark.destroyed) {
      try {
        spark.write({ action: 'client-ping', data: { serverTime: Date.now() } });
      } catch (error) {
        console.error('Error sending immediate ping:', error);
      }
    }
  }, 1000);

  Nodes.getCharts();

  spark.on('data', (message: any) => {
    if (
      message &&
      (message.action === 'client-pong' || message.event === 'client-pong') &&
      message.data
    ) {
      const currentTime = Date.now();
      const originalPingTime = message.data.serverTime;

      if (originalPingTime) {
        const latency = Math.ceil((currentTime - originalPingTime) / 2);
        spark.write({
          action: 'client-latency',
          data: { latency },
        });
      }
    }
  });

  spark.on('close', () => {
    console.log('Spark connection closed');
  });

  spark.on('error', (err: Error) => {
    console.log('Spark connection error:', err.message);
  });
});

// Ping-pong system for latency measurement
setInterval(() => {
  let connectionCount = 0;
  clientPrimus.forEach((spark: any) => {
    if (spark && spark.id && !spark.destroyed) {
      connectionCount++;
      spark.pingCompleted = false;
    }
  });

  if (connectionCount === 0) {
    return;
  }

  let sentCount = 0;
  clientPrimus.forEach((spark: any) => {
    const isConnected = spark && spark.id && !spark.destroyed;

    if (isConnected && !spark.pingCompleted) {
      try {
        const serverTime = Date.now();
        spark.write({ action: 'client-ping', data: { serverTime } });
        sentCount++;
        spark.pingCompleted = true;
        setTimeout(() => {
          if (spark && !spark.destroyed) {
            spark.pingCompleted = false;
          }
        }, 8000);
      } catch (error) {
        console.error('Error sending ping to client:', error);
      }
    }
  });
  console.log('Sent independent ping to', sentCount, 'clients');
}, 10000);

// Cleanup interval
setInterval(() => {
  const allNodes = Nodes.all();
  const now = Date.now();

  allNodes.forEach((node) => {
    if (node.stats && node.stats.pending && node.stats.pending > 0) {
      const pendingAge = now - (node.stats.pendingUpdatedAt || 0);
      if (pendingAge > 30000) {
        console.log(
          `Resetting stale pending for ${node.id}: ${node.stats.pending} -> 0 (age: ${pendingAge}ms)`
        );
        node.stats.pending = 0;
      }
    }
  });

  const nodesData = allNodes.map(serializeNode);
  const stats = calculateStats(allNodes);

  clientPrimus.forEach((spark: any) => {
    spark.write({ action: 'init', data: { nodes: nodesData, stats } });
  });
  Nodes.getCharts();
}, 3600000);

// Ping API nodes periodically
setInterval(() => {
  apiPrimus.forEach((spark: any) => {
    if (spark && spark.auth && spark.nodeId && !spark.destroyed) {
      spark.pingStartTime = Date.now();
      try {
        spark.emit('node-ping', { serverTime: spark.pingStartTime });
      } catch (error) {
        console.error(`Error pinging API node ${spark.nodeId}:`, error);
      }
    }
  });
}, 5000);

// Start the unified server. In development, Vite runs in middleware mode so the
// client (with HMR) is served from this same port and http server as the Primus
// WebSocket endpoints. In production the static client (dist/) is served by
// Nginx, which reverse-proxies /primus, /external, /api and /geoip here — so
// this process does no static file serving.
async function start(): Promise<void> {
  if (dev) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        // Share this http server for Vite's HMR websocket so it coexists with
        // the Primus endpoints (/primus, /external, /api) on a single port.
        hmr: { server },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }
  // Production: static client (dist/) is served by Nginx (see deploy/nginx.conf.example).

  server.listen(PORT, () => {
    console.log(
      `Server listening on http://localhost:${PORT} (${dev ? 'development' : 'production'})`
    );
  });
}

start().catch((err: Error) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
