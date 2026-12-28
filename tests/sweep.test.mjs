import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS, change, advice } from '../page/sweep.js';

test('+ and - walk the list and stop at the ends', () => {
  assert.equal(change(DEFAULTS, 'duration', 1).duration, 20);
  assert.equal(change({ ...DEFAULTS, duration: 60 }, 'duration', 1).duration, 60);
  assert.equal(change({ ...DEFAULTS, f1: 25 }, 'f1', -1).f1, 20);
});
test('the top frequency never passes half the sample rate', () => {
  const up = change(DEFAULTS, 'f2', 1);
  assert.deepEqual([up.f2, up.fs], [40000, 96000]);
  assert.equal(change(up, 'fs', -1).f2, 20000);
});
test('says so when the sweep misses the band the hedgehog needs', () => {
  assert.match(advice({ ...DEFAULTS, f1: 500 }), /leaves part/);
  assert.equal(advice(DEFAULTS), '');
});
