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

/** A tick as a short number: 13, 2.5, 21K, 15.74G. */
function shortNumber(value: number): string {
  for (const [size, unit] of [
    [1e12, 'T'],
    [1e9, 'G'],
    [1e6, 'M'],
    [1e3, 'K'],
  ] as const) {
    if (Math.abs(value) >= size) {
      const scaled = value / size;
      return `${Number.isInteger(scaled) ? scaled : scaled.toFixed(scaled < 10 ? 2 : 1)}${unit}`;
    }
  }
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

/** The charts, in the order of the grid. `fromZero`: the axis starts at 0 (counts and times). */
const CHARTS: Array<{
  title: string;
  key: keyof Omit<Point, 'index'>;
  kind: 'line' | 'area' | 'bar';
  color: string;
  unit?: string;
  fromZero: boolean;
}> = [
  {
    title: 'Block Time',
    key: 'blockTime',
    kind: 'line',
    color: '#3b82f6',
    unit: 's',
    fromZero: true,
  },
  { title: 'Difficulty', key: 'difficulty', kind: 'area', color: '#ec4899', fromZero: false },
  { title: 'Transactions', key: 'transactions', kind: 'area', color: '#10b981', fromZero: true },
  {
    title: 'Block Propagation',
    key: 'propagation',
    kind: 'line',
    color: '#f59e0b',
    unit: 'ms',
    fromZero: true,
  },
  { title: 'Uncle Count', key: 'uncles', kind: 'bar', color: '#8b5cf6', fromZero: true },
  { title: 'Gas Spending', key: 'gasSpending', kind: 'area', color: '#f97316', fromZero: true },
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
  const axis = (
    <YAxis
      stroke="#9ca3af"
      fontSize={10}
      tickLine={false}
      axisLine={false}
      width={44}
      domain={chart.fromZero ? [0, (max: number) => Math.max(max, 1)] : ['auto', 'auto']}
      allowDecimals={!chart.fromZero}
      tickFormatter={(value: number) => `${shortNumber(value)}${chart.unit ?? ''}`}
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

  return (
    <div className="grid grid-cols-4 gap-6">
      {CHARTS.map((chart) => (
        <ChartCard key={chart.key} chart={chart} data={data} first={first} last={last} />
      ))}

      {/* Network Map - bottom right, spans 2 columns */}
      <div className="relative col-span-2 h-64 rounded-lg border border-[#1e3a5f] bg-[#0d1421] p-6">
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
