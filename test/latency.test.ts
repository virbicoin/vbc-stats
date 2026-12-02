// src/latency.ts: the Page Latency figure follows the median of the last samples and does
// not move for small changes or a single slow sample.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LATENCY_SAMPLES, nextPageLatency } from '../src/latency.js';

function run(samples: number[]): number[] {
  const kept: number[] = [];
  let shown = 0;
  return samples.map((sample) => (shown = nextPageLatency(kept, sample, shown)));
}

test('the first sample is shown at once', () => {
  assert.deepEqual(run([42]), [42]);
});

test('a single slow sample does not move the figure', () => {
  assert.deepEqual(run([40, 41, 39, 380, 40, 42]), [40, 40, 40, 40, 40, 40]);
});

test('small changes do not move the figure', () => {
  // the median wanders between 40 and 43: within 3 ms of what is shown
  assert.deepEqual(run([40, 43, 41, 42, 43, 43, 42]), [40, 40, 40, 40, 40, 40, 40]);
});

test('a lasting change moves the figure once the median has moved', () => {
  const shown = run([40, 40, 40, 40, 40, 40, 90, 90, 90, 90]);
  assert.equal(shown[6], 40, 'one slow sample is not enough');
  assert.equal(shown.at(-1), 90, 'four of six slow samples move it');
});

test('only the last samples count', () => {
  const kept: number[] = [];
  for (let i = 0; i < 20; i++) nextPageLatency(kept, i, 0);
  assert.equal(kept.length, LATENCY_SAMPLES);
  assert.deepEqual(kept, [14, 15, 16, 17, 18, 19]);
});
