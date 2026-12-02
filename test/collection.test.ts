// lib/collection.ts: a node whose reporter has gone stays listed (as inactive) until it
// has been away for the given time, and a login in between keeps it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import Collection from '../lib/collection.js';

const MINUTE = 60 * 1000;

function withNode(id: string): Collection {
  const nodes = new Collection(null);
  nodes.add({ id, info: { name: id }, stats: { active: true } });
  return nodes;
}

test('a node that lost its reporter is removed once it has been away long enough', () => {
  const nodes = withNode('gone');
  const t0 = Date.UTC(2026, 11, 2, 14, 0);
  nodes.inactive('gone', undefined, t0);
  assert.equal(nodes.getNode({ id: 'gone' })?.stats?.active, false);

  assert.deepEqual(nodes.removeGone(30 * MINUTE, t0 + 30 * MINUTE - 1), []);
  assert.ok(nodes.getNode({ id: 'gone' }), 'still listed before the time is up');

  assert.deepEqual(nodes.removeGone(30 * MINUTE, t0 + 30 * MINUTE), ['gone']);
  assert.equal(nodes.getNode({ id: 'gone' }), undefined);
});

test('a reporter that logs in again keeps its node', () => {
  const nodes = withNode('back');
  const t0 = Date.UTC(2026, 11, 2, 14, 0);
  nodes.inactive('back', undefined, t0);
  nodes.add({ id: 'back', info: { name: 'back' } });
  assert.deepEqual(nodes.removeGone(30 * MINUTE, t0 + 60 * MINUTE), []);
  assert.ok(nodes.getNode({ id: 'back' }));
});

test('the time away counts from the first disconnect', () => {
  const nodes = withNode('twice');
  const t0 = Date.UTC(2026, 11, 2, 14, 0);
  nodes.inactive('twice', undefined, t0);
  nodes.inactive('twice', undefined, t0 + 20 * MINUTE); // the socket's second close event
  assert.deepEqual(nodes.removeGone(30 * MINUTE, t0 + 30 * MINUTE), ['twice']);
});

test('connected nodes are never removed', () => {
  const nodes = withNode('here');
  assert.deepEqual(nodes.removeGone(0, Date.now() + 365 * 24 * 60 * MINUTE), []);
});
