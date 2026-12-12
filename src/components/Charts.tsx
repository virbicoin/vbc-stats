import React, { lazy, Suspense } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from 'recharts';

const Map = lazy(() => import('./Map'));

const MapLoading = (
  <div className="flex h-full w-full items-center justify-center border border-[#1e3a5f] bg-[#0d1421]">
    <p className="text-gray-400">Loading Map...</p>
  </div>
);

interface Node {
  id: string | number;
  name: string;
  type?: string;
  latency?: string | number | { id: string; latency: string };
  mining?: boolean;
  peers?: number;
  pending?: number;
  block?: number;
  blockHash?: string;
  totalDifficulty?: number;
  transactions?: number;
  uncles?: number;
  lastBlockTime?: string;
  propagation?: string | number;
  propagationAvg?: string | number;
  uptime?: { lastStatus?: number; up?: number; down?: number };
  pinned?: boolean;
  latitude?: number;
  longitude?: number;
  blockTimestamp?: number;
}

/**
 * The last blocks of the chain the reporters follow, oldest first, as the server keeps them for
 * the charts (lib/collection.ts chartHistory()): one entry per block in every list.
 */
export interface ChartHistory {
  height: number[];
  /** Seconds. */
  timestamp: number[];
  /** Seconds since the block before (null for the first). */
  blocktime: (number | null)[];
  difficulty: number[];
  transactions: number[];
  uncles: number[];
  gasSpending: number[];
  gasLimit: number[];
  /** Average delay after the first node that had the block (ms). */
  propagation: number[];
}

interface ChartsProps {
  history: ChartHistory | null;
  nodes?: Node[];
}

interface Point {
  index: number;
  blockTime: number | null;
  difficulty: number;
  transactions: number;
  propagation: number;
  uncles: number;
  gasSpending: number;
}

const UNITS = [
  [1e12, 'T'],
  [1e9, 'G'],
  [1e6, 'M'],
  [1e3, 'K'],
] as const;

/**
 * Ticks as short numbers (2, 21K, 15.09G), with as many decimals as the spread of `values` needs
 * to tell the ticks apart: a difficulty between 15.08G and 15.10G reads 15.085G, 15.090G.
 * Whole numbers below a thousand (counts) stay whole.
 */
function shortNumbers(values: number[]): (value: number) => string {
  const largest = Math.max(0, ...values.map(Math.abs));
  const [size, unit] = UNITS.find(([unitSize]) => largest >= unitSize) ?? [1, ''];
  if (size === 1 && values.every(Number.isInteger)) return (value) => String(Math.round(value));
  const spread = (Math.max(...values) - Math.min(...values)) / size;
  const decimals =
    spread > 0 ? Math.min(4, Math.max(0, Math.ceil(-Math.log10(spread / 4)))) : size > 1 ? 2 : 0;
  return (value) => `${(value / size).toFixed(decimals)}${unit}`;
}

/** Milliseconds below a second, seconds above: 140ms, 2.9s. */
const duration = (ms: number) =>
  ms >= 1000 ? `${(ms / 1000).toFixed(ms >= 10_000 ? 0 : 1)}s` : `${Math.round(ms)}ms`;

/**
 * The charts, in the order of the grid. `fromZero`: the axis starts at 0 (counts and times).
 * `format` makes the tick writer from the values the chart shows.
 */
const CHARTS: Array<{
  title: string;
  key: keyof Omit<Point, 'index'>;
  kind: 'line' | 'area' | 'bar';
  color: string;
  fromZero: boolean;
  format: (values: number[]) => (value: number) => string;
}> = [
  {
    title: 'Block Time',
    key: 'blockTime',
    kind: 'line',
    color: '#3b82f6',
    fromZero: true,
    format: () => (value) => `${Math.round(value)}s`,
  },
  {
    title: 'Difficulty',
    key: 'difficulty',
    kind: 'area',
    color: '#ec4899',
    fromZero: false,
    format: shortNumbers,
  },
  {
    title: 'Transactions',
    key: 'transactions',
    kind: 'area',
    color: '#10b981',
    fromZero: true,
    format: shortNumbers,
  },
  {
    title: 'Block Propagation',
    key: 'propagation',
    kind: 'line',
    color: '#f59e0b',
    fromZero: true,
    format: () => duration,
  },
  {
    title: 'Uncle Count',
    key: 'uncles',
    kind: 'bar',
    color: '#8b5cf6',
    fromZero: true,
    format: shortNumbers,
  },
  {
    title: 'Gas Spending',
    key: 'gasSpending',
    kind: 'area',
    color: '#f97316',
    fromZero: true,
    format: shortNumbers,
  },
];

function ChartCard({
  chart,
  data,
  first,
  last,
}: {
  chart: (typeof CHARTS)[number];
  data: Point[];
  first?: number;
  last?: number;
}) {
  // counts and times start at 0 and reach at least 1 (a chart of zeros still has an axis);
  // the difficulty axis spans its values
  const values = data
    .map((point) => point[chart.key])
    .filter((value): value is number => typeof value === 'number');
  const format = chart.format(values.length > 0 ? values : [0]);
  const axis = (
    <YAxis
      stroke="#9ca3af"
      fontSize={10}
      tickLine={false}
      axisLine={false}
      width={48}
      domain={chart.fromZero ? [0, (max: number) => Math.max(max, 1)] : ['auto', 'auto']}
      allowDecimals={!chart.fromZero}
      tickFormatter={format}
      tick={{ fontSize: 10 }}
    />
  );
  const grid = <CartesianGrid strokeDasharray="3 3" stroke="#374151" />;
  const x = <XAxis dataKey="index" type="number" domain={['dataMin', 'dataMax']} hide />;
  const margin = { top: 5, right: 5, left: 0, bottom: 5 };
  return (
    <div className="h-64 rounded-lg border border-[#1e3a5f] bg-[#0d1421] p-6">
      <h3 className="mb-4 text-lg font-semibold text-white">{chart.title}</h3>
      <div className="h-40">
        {data.length < 2 ? (
          <div className="flex h-full items-center justify-center text-sm text-gray-500">
            Waiting for blocks...
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%" minWidth={100} minHeight={100}>
            {chart.kind === 'bar' ? (
              <BarChart data={data} margin={margin}>
                {grid}
                {x}
                {axis}
                <Bar
                  dataKey={chart.key}
                  fill={chart.color}
                  radius={[2, 2, 0, 0]}
                  isAnimationActive={false}
                />
              </BarChart>
            ) : chart.kind === 'area' ? (
              <AreaChart data={data} margin={margin}>
                {grid}
                {x}
                {axis}
                <Area
                  dataKey={chart.key}
                  type="monotone"
                  stroke={chart.color}
                  fill={chart.color}
                  fillOpacity={0.3}
                  strokeWidth={2}
                  dot={false}
                  activeDot={false}
                  isAnimationActive={false}
                />
              </AreaChart>
            ) : (
              <LineChart data={data} margin={margin}>
                {grid}
                {x}
                {axis}
                <Line
                  dataKey={chart.key}
                  type="monotone"
                  stroke={chart.color}
                  strokeWidth={2}
                  dot={false}
                  activeDot={false}
                  isAnimationActive={false}
                />
              </LineChart>
            )}
          </ResponsiveContainer>
        )}
      </div>
      {first !== undefined && last !== undefined && (
        <div className="mt-2 flex justify-between px-2 text-xs text-gray-400">
          <span>#{first.toLocaleString()}</span>
          <span>#{last.toLocaleString()}</span>
        </div>
      )}
    </div>
  );
}

// The charts of the last blocks (ChartHistory from the server), and the node map. Until the
// server has two blocks the charts say so instead of drawing anything.
const Charts: React.FC<ChartsProps> = ({ history, nodes = [] }) => {
  const data: Point[] = history
    ? history.height.map((_, index) => ({
        index,
        blockTime: history.blocktime[index],
        difficulty: history.difficulty[index],
        transactions: history.transactions[index],
        propagation: history.propagation[index],
        uncles: history.uncles[index],
        gasSpending: history.gasSpending[index],
      }))
    : [];
  const first = history?.height[0];
  const last = history?.height[history.height.length - 1];

  // One column on phones, two on tablets, four from 1024 px (below that, four columns squeezed
  // each chart under its 100 px minimum and the page scrolled sideways).
  return (
    <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
      {CHARTS.map((chart) => (
        <ChartCard key={chart.key} chart={chart} data={data} first={first} last={last} />
      ))}

      {/* Network Map - bottom right, spans 2 columns (the whole row on tablets) */}
      <div className="relative h-64 rounded-lg border border-[#1e3a5f] bg-[#0d1421] p-6 sm:col-span-2">
        <h3 className="relative z-10 mb-4 text-lg font-semibold text-white">Network Map</h3>
        <div className="absolute inset-6 overflow-hidden rounded bg-[#0d1421]">
          <Suspense fallback={MapLoading}>
            <Map nodes={nodes} />
          </Suspense>
        </div>
      </div>
    </div>
  );
};

export default Charts;
