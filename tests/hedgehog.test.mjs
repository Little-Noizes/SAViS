import test from 'node:test';
import assert from 'node:assert/strict';
import { boxRoom } from '../page/room.js';
import { micFrame, solveFacing, heightMiss, inOrder, toWorld, toMic, modelTake, traceArrivals, predictFirst, resized, bodyShape, angleBetween, madeUpRoom, SPEED, SIZE_MAX } from '../page/hedgehog.js';

// one loudspeaker: the frame the page would build
const registerSpeaker = ({ micTop, speaker, direct }) => {
  const mic = [micTop[0], micTop[1] - 0.05, micTop[2]];
  return { ...micFrame(mic, solveFacing(mic, { left: speaker }, { left: direct.az }).facing), speaker, elevationMiss: heightMiss(mic, speaker, direct.el) };
};
const room = boxRoom([0, 0, 0], [5, 2.6, 4]);
const speaker = [1, 1.3, 0.6], mic = [2.8, 1.2, 2.9];

test('floor bounce by hand: mirror the loudspeaker in the floor', () => {
  const f = predictFirst(speaker, mic, room).find((p) => p.label === 'floor');
  const flat = Math.hypot(1.8, 2.3);
  assert.ok(Math.abs(f.t - (Math.hypot(flat, 2.5) - Math.hypot(flat, 0.1)) / SPEED * 1000) < 1e-9);
  assert.ok(Math.abs(f.point[1]) < 1e-9);
});
test('a box gives 6 first reflections and all are traced to their own surface', () => {
  const take = modelTake(speaker, mic, room);
  const reg = registerSpeaker({ micTop: [2.8, 1.25, 2.9], speaker, direct: take.direct });
  assert.ok(Math.abs(reg.elevationMiss) < 1e-9);
  const m = traceArrivals(take, reg, room);
  assert.equal(m.length, 6);
  for (const q of m) assert.ok(q.missDeg < 0.01 && Math.abs(q.missMs) < 1e-6);
});
test('the mic may face any way: heading comes from the direct sound', () => {
  const take = modelTake(speaker, mic, room), turn = 73.7;
  for (const a of take.arrivals) a.az += turn;
  take.direct.az += turn;
  const reg = registerSpeaker({ micTop: [2.8, 1.25, 2.9], speaker, direct: take.direct });
  assert.ok(angleBetween(toWorld(reg, take.direct.az, take.direct.el), speaker.map((x, i) => x - reg.mic[i])) < 1e-4);
  assert.equal(traceArrivals(take, reg, room).length, 6);
});
test('positive azimuth is the mic\'s left', () => {
  const reg = registerSpeaker({ micTop: [0, 1.05, 0], speaker: [0, 1, -2], direct: { az: 0, el: 0 } });
  assert.ok(toWorld(reg, 90, 0)[0] < -0.999);
  assert.ok(Math.abs(toMic(reg, [-1, 0, 0]).az - 90) < 1e-9);
});
test('an arrival outside the gate gets no ray', () => {
  const take = modelTake(speaker, mic, room);
  const reg = registerSpeaker({ micTop: [2.8, 1.25, 2.9], speaker, direct: take.direct });
  take.arrivals = take.arrivals.map((a) => (a.t > 0 ? { ...a, el: a.el > 0 ? a.el - 60 : a.el + 60 } : a));
  assert.equal(traceArrivals(take, reg, room, { deg: 3, ms: 0.05 }).length, 0);
});
test('resize follows the hands and stops at the limits', () => {
  assert.equal(resized(0.6, 0.3, 0.6), 1.2);
  assert.ok(Math.abs(resized(0.6, 0.3, 0.15) - 0.3) < 1e-12);
  assert.equal(resized(0.6, 0.1, 9), SIZE_MAX);
});
test('body is longest towards the loudest spike', () => {
  const b = bodyShape([[1, 0, 0], [0, 1, 0], [-1, 0, 0]], [[0, 0, 0, 0], [5, 90, 0, -10]], -30);
  assert.ok(Math.abs(b.radius[0] - 1) < 1e-6 && Math.abs(b.radius[1] - 2 / 3) < 1e-3 && b.radius[2] === 0);
  assert.ok(Math.abs(b.delay[1] - 5) < 1e-3);
});
test('the made-up room holds both mic and loudspeaker', () => {
  const r = madeUpRoom([0, 1, 0], [6, 1, 1]);
  for (const p of [[0, 1, 0], [6, 1, 1]]) for (let i = 0; i < 3; i++) assert.ok(p[i] > r.min[i] && p[i] < r.max[i]);
});

test('left and right give the same facing, and a swap is noticed', () => {
  const m = [0, 1, 0], at = { left: [-1, 1, -2], right: [1, 1, -2] }, a = Math.atan2(1, 2) * 180 / Math.PI;
  const good = solveFacing(m, at, { left: a + 40, right: -a + 40 });
  assert.ok(Math.abs(good.facing + 40) < 1e-9 && good.apart < 1e-9 && !good.swapped);
  const bad = solveFacing(m, at, { left: -a + 40, right: a + 40 });
  assert.ok(bad.apart > 50 && bad.swapped);
  const near = solveFacing(m, at, { left: a + 178, right: -a - 178 });          // across the join at 180
  assert.ok(Math.abs(near.apart - 4) < 1e-9 && Math.abs(Math.abs(near.facing) - 180) < 1e-9);
});
test('both at once, alone: taken to come from the middle, and says so', () => {
  const r = solveFacing([0, 1, 0], { left: [-1, 1, -2], right: [1, 1, -2] }, {}, 25);
  assert.ok(Math.abs(r.facing + 25) < 1e-9 && r.from === 'middle');
  assert.equal(solveFacing([0, 1, 0], { left: [-1, 1, -2] }, {}, 25), null);
});
test('left and right as seen from the mic', () => {
  assert.ok(inOrder([0, 1, 0], [-1, 1, -2], [1, 1, -2]) && !inOrder([0, 1, 0], [1, 1, -2], [-1, 1, -2]));
  assert.ok(inOrder([0, 1, 0], [1, 1, 2], [-1, 1, 2]));                          // facing the other way
});
