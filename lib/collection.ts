export interface BlockData {
  number?: number;
  hash?: string;
  parentHash?: string;
  timestamp?: number;
  difficulty?: number | string;
  totalDifficulty?: number | string;
  totalDiff?: number | string;
  gasLimit?: number;
  gasUsed?: number;
  transactions?: unknown[];
  uncles?: unknown[];
  miner?: string;
  propagation?: number;
  received?: number;
  arrived?: number;
  time?: number;
}

export interface NodeStats {
  active?: boolean;
  mining?: boolean;
  peers?: number;
  pending?: number;
  pendingUpdatedAt?: number;
  latency?: number;
  gasPrice?: number | string;
  block?: BlockData;
  uptime?: number | { up?: number; down?: number; lastStatus?: number };
  propagationAvg?: number;
}

export interface NodeInfo {
  name?: string;
  type?: string;
  client?: string;
  node?: string;
  ip?: string;
}

export interface GeoData {
  range?: number[];
  country?: string;
  region?: string;
  eu?: string;
  timezone?: string;
  city?: string;
  ll?: [number, number];
  metro?: number;
  area?: number;
}

export interface NodeData {
  id: string;
  info?: NodeInfo;
  stats?: NodeStats;
  geo?: GeoData | null;
  latitude?: number;
  longitude?: number;
  uptime?: { up?: number; down?: number; lastStatus?: number };
  ip?: string;
  spark?: string;
  latency?: number;
  secret?: string;
  /** When the reporter's connection was lost (ms since the epoch); unset while it is connected. */
  disconnectedAt?: number;
}

type Callback<T = NodeData> = (err: Error | null, data?: T) => void;

/** One block as the reporters sent it, for the charts. */
interface ChartBlock {
  number: number;
  hash: string;
  parentHash: string;
  /** Seconds. */
  timestamp: number;
  difficulty: number;
  transactions: number;
  uncles: number;
  gasUsed: number;
  gasLimit: number;
  /** Per node: how long after the first node it arrived (ms). */
  propagation: Map<string, number>;
}

/**
 * What the dashboard's charts draw: the last CHART_BLOCKS blocks of the chain the reporters
 * follow, oldest first, one entry per block in every list.
 */
export interface ChartHistory {
  height: number[];
  /** Seconds. */
  timestamp: number[];
  /** Seconds since the block before it (null for the first, whose parent is not in the list). */
  blocktime: (number | null)[];
  difficulty: number[];
  transactions: number[];
  uncles: number[];
  gasSpending: number[];
  gasLimit: number[];
  /** The average of how long after the first node each node had the block (ms). */
  propagation: number[];
}

/** Blocks the charts show. */
export const CHART_BLOCKS = 40;

const count = (value: unknown): number =>
  Array.isArray(value) ? value.length : typeof value === 'number' ? value : 0;
const numeric = (value: unknown): number => {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : 0;
};

export default class Collection {
  private nodes: Map<string, NodeData>;
  private externalPrimus: unknown;
  private chartsCallback: ((err: Error | null, data: object) => void) | null = null;
  /** The blocks of the last heights by hash (a height can have more than one: uncles, reorgs). */
  private chartBlocks = new Map<string, ChartBlock>();

  constructor(externalPrimus: unknown) {
    this.nodes = new Map();
    this.externalPrimus = externalPrimus;
  }

  add(node: NodeData, callback?: Callback): void {
    const existing = this.nodes.get(node.id);
    if (!existing) {
      this.nodes.set(node.id, node);
      if (callback) callback(null, node);
      return;
    }

    // Node reconnected and re-sent `hello`. The hello payload carries identity/
    // info but no `stats`, so a naive overwrite would wipe the previously
    // collected runtime stats and flash the node back to block #0 until its
    // next `block` event. Merge identity here but preserve prior stats.
    const { stats: incomingStats, ...identity } = node;
    Object.assign(existing, identity);
    delete existing.disconnectedAt;
    if (incomingStats) {
      existing.stats = { ...existing.stats, ...incomingStats };
    }
    if (callback) callback(null, existing);
  }

  update(nodeId: string, data: Partial<NodeData>, callback?: Callback): void {
    const node = this.nodes.get(nodeId);
    if (node) {
      Object.assign(node, data);
      if (callback) callback(null, node);
    } else {
      if (callback) callback(new Error('Node not found'));
    }
  }

  all(): NodeData[] {
    return Array.from(this.nodes.values());
  }

  getNode(query: { id: string }): NodeData | undefined {
    return this.nodes.get(query.id);
  }

  inactive(nodeId: string, callback?: Callback, now = Date.now()): void {
    const node = this.nodes.get(nodeId);
    if (node && node.stats) {
      node.stats.active = false;
      node.disconnectedAt ??= now;
      if (callback) callback(null, node);
    } else {
      if (callback) callback(new Error('Node not found'));
    }
  }

  /**
   * Drops the nodes whose reporter has been away for at least `maxAgeMs` (a reporter
   * that logs in again before that keeps its entry). Returns the ids it dropped.
   */
  removeGone(maxAgeMs: number, now = Date.now()): string[] {
    const gone: string[] = [];
    for (const [id, node] of this.nodes) {
      if (node.disconnectedAt !== undefined && now - node.disconnectedAt >= maxAgeMs) {
        this.nodes.delete(id);
        gone.push(id);
      }
    }
    return gone;
  }

  addBlock(nodeId: string, blockData: BlockData, callback?: Callback): void {
    const node = this.nodes.get(nodeId);
    if (node && node.stats) {
      if (blockData.difficulty !== undefined) {
        blockData.difficulty =
          typeof blockData.difficulty === 'string'
            ? parseInt(blockData.difficulty, 10) || 0
            : blockData.difficulty;
      }
      if (blockData.totalDifficulty !== undefined) {
        blockData.totalDifficulty =
          typeof blockData.totalDifficulty === 'string'
            ? parseInt(blockData.totalDifficulty, 10) || 0
            : blockData.totalDifficulty;
      }
      if (blockData.totalDiff !== undefined) {
        blockData.totalDifficulty =
          typeof blockData.totalDiff === 'string'
            ? parseInt(blockData.totalDiff, 10) || 0
            : (blockData.totalDiff as number);
      }
      node.stats.block = blockData;
      this.recordChartBlock(nodeId, blockData);
      if (callback) callback(null, node);
    } else {
      if (callback) callback(new Error('Node not found'));
    }
  }

  updatePending(nodeId: string, data: number | { pending?: number }, callback?: Callback): void {
    const node = this.nodes.get(nodeId);
    if (node && node.stats) {
      const pendingValue =
        typeof data === 'number'
          ? data
          : typeof (data as { pending?: number }).pending === 'number'
            ? (data as { pending: number }).pending
            : 0;
      node.stats.pending = pendingValue;
      node.stats.pendingUpdatedAt = Date.now();
      if (callback) callback(null, node);
    } else {
      if (callback) callback(new Error('Node not found'));
    }
  }

  updateStats(nodeId: string, data: Partial<NodeStats>, callback?: Callback): void {
    const node = this.nodes.get(nodeId);
    if (node) {
      if (!node.stats) {
        node.stats = {};
      }
      const existingLatency = node.stats.latency;
      const existingPending = node.stats.pending;
      const existingPendingUpdatedAt = node.stats.pendingUpdatedAt;
      Object.assign(node.stats, data);
      if (data.latency === undefined && existingLatency && existingLatency > 0) {
        node.stats.latency = existingLatency;
      }
      if (data.pending === undefined) {
        if (existingPendingUpdatedAt && Date.now() - existingPendingUpdatedAt > 30000) {
          node.stats.pending = 0;
        } else if (existingPending !== undefined) {
          node.stats.pending = existingPending;
          node.stats.pendingUpdatedAt = existingPendingUpdatedAt;
        }
      } else {
        node.stats.pendingUpdatedAt = Date.now();
      }
      if (callback) callback(null, node);
    } else {
      if (callback) callback(new Error('Node not found'));
    }
  }

  addHistory(_sparkId: string, data: unknown, callback?: Callback<unknown>): void {
    if (callback) callback(null, data);
  }

  updateLatency(nodeId: string, data: number | { latency?: number }, callback?: Callback): void {
    const node = this.nodes.get(nodeId);
    if (node && node.stats) {
      const latencyValue =
        typeof data === 'number'
          ? data
          : typeof (data as { latency?: number }).latency === 'number'
            ? (data as { latency: number }).latency
            : 0;
      if (latencyValue > 0) {
        node.stats.latency = latencyValue;
      }
      if (callback) callback(null, node);
    } else {
      if (callback) callback(new Error('Node not found'));
    }
  }

  /** Keeps a reported block for the charts, with how long after the first node this one had it. */
  private recordChartBlock(nodeId: string, block: BlockData): void {
    if (typeof block.number !== 'number' || typeof block.hash !== 'string' || !block.hash) return;
    let entry = this.chartBlocks.get(block.hash);
    if (!entry) {
      const timestamp = numeric(block.timestamp);
      entry = {
        number: block.number,
        hash: block.hash,
        parentHash: typeof block.parentHash === 'string' ? block.parentHash : '',
        timestamp: timestamp > 1e12 ? Math.floor(timestamp / 1000) : timestamp,
        difficulty: numeric(block.difficulty),
        transactions: count(block.transactions),
        uncles: count(block.uncles),
        gasUsed: numeric(block.gasUsed),
        gasLimit: numeric(block.gasLimit),
        propagation: new Map(),
      };
      this.chartBlocks.set(block.hash, entry);
      // keep the heights the charts can reach, with room for a few side blocks
      const oldest = block.number - 2 * CHART_BLOCKS;
      for (const [hash, kept] of this.chartBlocks) {
        if (kept.number < oldest) this.chartBlocks.delete(hash);
      }
    }
    // a node that sends the same block again (reconnect, full report) keeps its first delay
    if (!entry.propagation.has(nodeId)) {
      entry.propagation.set(nodeId, Math.max(0, numeric(block.propagation)));
    }
  }

  /**
   * The chain the reporters follow: from the newest height (the block most nodes have there)
   * back through the parent hashes, CHART_BLOCKS blocks at most, oldest first. Where a parent is
   * missing the walk takes the block most nodes have at that height, and stops at a height
   * with none.
   */
  chartHistory(): ChartHistory {
    const byHeight = new Map<number, ChartBlock[]>();
    for (const block of this.chartBlocks.values()) {
      byHeight.set(block.number, [...(byHeight.get(block.number) ?? []), block]);
    }
    const best = (height: number) =>
      (byHeight.get(height) ?? []).sort((a, b) => b.propagation.size - a.propagation.size)[0];
    const chain: ChartBlock[] = [];
    let block = byHeight.size > 0 ? best(Math.max(...byHeight.keys())) : undefined;
    while (block && chain.length < CHART_BLOCKS) {
      chain.unshift(block);
      block = this.chartBlocks.get(block.parentHash) ?? best(block.number - 1);
    }
    return {
      height: chain.map((entry) => entry.number),
      timestamp: chain.map((entry) => entry.timestamp),
      blocktime: chain.map((entry, index) =>
        index === 0 ? null : Math.max(0, entry.timestamp - chain[index - 1].timestamp)
      ),
      difficulty: chain.map((entry) => entry.difficulty),
      transactions: chain.map((entry) => entry.transactions),
      uncles: chain.map((entry) => entry.uncles),
      gasSpending: chain.map((entry) => entry.gasUsed),
      gasLimit: chain.map((entry) => entry.gasLimit),
      propagation: chain.map((entry) => {
        const delays = [...entry.propagation.values()];
        return delays.length > 0
          ? Math.round(delays.reduce((sum, delay) => sum + delay, 0) / delays.length)
          : 0;
      }),
    };
  }

  setChartsCallback(callback: (err: Error | null, data: object) => void): void {
    this.chartsCallback = callback;
    setTimeout(() => callback(null, {}), 1000);
  }

  getCharts(): void {
    if (this.chartsCallback) {
      this.chartsCallback(null, this.chartHistory());
    }
  }
}
