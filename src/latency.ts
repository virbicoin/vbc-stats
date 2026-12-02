// Page Latency: half the round trip of the server's ping to this page (one every 10 s).
//
// Until 2026-12-02 the header showed each single sample, and the server also pinged right
// after every block broadcast, while the page was busy with that message, so the figure
// jumped every few seconds. Now the page keeps the last LATENCY_SAMPLES samples (about a
// minute), takes their median, and moves the shown figure only when the median has moved
// by more than 3 ms or 10 %.

export const LATENCY_SAMPLES = 6;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/**
 * Adds one sample (ms) to `samples` (kept to the last LATENCY_SAMPLES) and returns the
 * figure to show, given the one shown now (0 when none yet).
 */
export function nextPageLatency(samples: number[], sample: number, shown: number): number {
  samples.push(Math.round(sample));
  if (samples.length > LATENCY_SAMPLES) samples.splice(0, samples.length - LATENCY_SAMPLES);
  const current = median(samples);
  if (shown <= 0) return current;
  return Math.abs(current - shown) > Math.max(3, shown * 0.1) ? current : shown;
}
