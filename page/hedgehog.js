/*
 * SAViS: arrivals, reflections and the hedgehog. Pure maths, no 3D library (tests/hedgehog.test.mjs).
 *
 * World frame : metres, y up, floor at y = 0 (WebXR local-floor).
 * Mic frame   : azimuth positive to the mic's LEFT, elevation positive up, 0 = the red dot.
 *
 * A take is what tools/make_take.py writes, or what modelTake() works out from the room:
 *   { format: 'savis-take', version: 1, kind: 'measured' | 'modelled', name,
 *     direct: { az, el, coherence }, floorDb,
 *     spikes:   [[ms after the direct sound, az, el, dB re direct], ...]
 *     arrivals: [{ t, az, el, db, coherence }, ...]   the distinct ones, direct sound first }
 */
import { add, sub, scale, dot, len, unit, cross, hitSurface, firstHit } from './room.js';

const DEG = Math.PI / 180;
export const SPEED = 343;                 // m/s, air at about 20 degrees C
export const GATE_DEG = 10, GATE_MS = 0.5; // roadmap section 6, stage 1 (proposed, to be agreed)
export const MODEL_ABSORPTION = 0.2;      // assumed for every surface in the modelled take

const wrap = (d) => ((d + 180) % 360 + 360) % 360 - 180;
/** Compass angle of a direction seen from above: 0 is -z, positive to the left, like the mic's azimuth. */
const compass = (v) => Math.atan2(-v[0], -v[2]) / DEG;
const fromCompass = (d) => [-Math.sin(d * DEG), 0, -Math.cos(d * DEG)];

/** The mic at `mic`, upright, its red dot turned to `facing` (compass angle, degrees). */
export function micFrame(mic, facing) {
  return { mic, facing, f: fromCompass(facing), left: fromCompass(facing + 90) };
}

/** Seen from the mic, is `left` on the left of `right`? */
export const inOrder = (mic, left, right) => wrap(compass(sub(left, mic)) - compass(sub(right, mic))) > 0;

/**
 * Which way the mic faces: the way that puts the direct sound on the loudspeaker that played.
 *   heard : { left: azimuth of the direct sound, right: ... }, in the mic's frame. One or both
 *   at    : { left: point, right: point }
 * With both, there are two answers that should be the same: `apart` is how far they are from it, in
 * degrees, and `swapped` says that exchanging left and right would make them agree.
 * With none (only a recording of both at once), `middle` is taken to come from between the two.
 */
export function solveFacing(mic, at, heard, middle = null) {
  const to = (p) => compass(sub(p, mic)), one = (side, az) => wrap(to(at[side]) - az);
  const sides = ['left', 'right'].filter((s) => at[s] && Number.isFinite(heard[s]));
  if (sides.length === 2) {
    const l = one('left', heard.left), r = one('right', heard.right), apart = Math.abs(wrap(l - r));
    const crossed = Math.abs(wrap(one('left', heard.right) - one('right', heard.left)));
    return { facing: wrap(l + wrap(r - l) / 2), apart, swapped: apart > 15 && crossed < 10, from: 'both' };
  }
  if (sides.length === 1) return { facing: one(sides[0], heard[sides[0]]), apart: null, swapped: false, from: sides[0] };
  if (middle !== null && at.left && at.right) return { facing: wrap(to(scale(add(at.left, at.right), 0.5)) - middle), apart: null, swapped: false, from: 'middle' };
  return null;
}

/** How far the direct sound is above or below the loudspeaker, degrees. Not used for anything, so it is a check. */
export function heightMiss(mic, speaker, el) {
  const v = sub(speaker, mic);
  return el - Math.atan2(v[1], Math.hypot(v[0], v[2])) / DEG;
}

/** Unit vector in the world for a direction in the mic's frame. */
export function toWorld(reg, az, el) {
  const c = Math.cos(el * DEG);
  return add(add(scale(reg.f, c * Math.cos(az * DEG)), scale(reg.left, c * Math.sin(az * DEG))), [0, Math.sin(el * DEG), 0]);
}
export function toMic(reg, d) {
  return { az: Math.atan2(dot(d, reg.left), dot(d, reg.f)) / DEG, el: Math.asin(Math.max(-1, Math.min(1, d[1] / len(d)))) / DEG };
}
export const angleBetween = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(unit(a), unit(b))))) / DEG;

const mirror = (p, s) => sub(p, scale(s.n, 2 * dot(sub(p, s.o), s.n)));

/** Is the straight line from a to b free of surfaces? The ends may lie on one. */
function clear(a, b, surfaces) {
  const v = sub(b, a), l = len(v);
  if (l < 1e-6) return true;
  const h = firstHit(add(a, scale(v, 1e-3 / l)), scale(v, 1 / l), surfaces);
  return !h || h.t > l - 0.01;
}

/** The path speaker > surfaces (in order) > mic by mirror images, or null if there is none. */
export function mirrorPath(speaker, mic, list, surfaces) {
  const images = [speaker];
  for (const s of list) images.push(mirror(images[images.length - 1], s));
  const points = [];
  let from = mic;
  for (let i = list.length - 1; i >= 0; i--) {
    const v = sub(images[i + 1], from), l = len(v);
    if (l < 1e-6) return null;
    const h = hitSurface(from, scale(v, 1 / l), list[i]);
    if (!h || h.t >= l) return null;
    points.unshift(h.p);
    from = h.p;
  }
  const stops = [speaker, ...points, mic];
  for (let i = 1; i < stops.length; i++) if (!clear(stops[i - 1], stops[i], surfaces)) return null;
  return { points, length: len(sub(images[images.length - 1], mic)), dir: unit(sub(points[points.length - 1], mic)) };
}

/** Reflections off one surface that should be there: which surface, from where, how late. */
export function predictFirst(speaker, mic, surfaces) {
  const d = len(sub(speaker, mic)), out = [];
  surfaces.forEach((s, index) => {
    const p = mirrorPath(speaker, mic, [s], surfaces);
    if (p) out.push({ index, label: s.label, point: p.points[0], dir: p.dir, length: p.length, t: (p.length - d) / SPEED * 1000 });
  });
  return out;
}

/**
 * A take worked out from the room, not measured: reflections off one and two surfaces by mirror
 * images, 1/distance spreading and the same assumed absorption everywhere. `reg` only needs mic
 * and speaker. No furniture, no scattering, no loudspeaker directivity.
 */
export function modelTake(speaker, mic, surfaces) {
  const v = sub(speaker, mic), d = len(v), h = Math.hypot(v[0], v[2]) || 1;
  const f = [v[0] / h, 0, v[2] / h], frame = { f, left: cross([0, 1, 0], f) };
  const found = [{ t: 0, db: 0, ...toMic(frame, v), coherence: 1 }];
  const push = (list) => {
    const p = mirrorPath(speaker, mic, list, surfaces);
    if (!p) return;
    const db = 20 * Math.log10(d / p.length) + 10 * list.length * Math.log10(1 - MODEL_ABSORPTION);
    found.push({ t: (p.length - d) / SPEED * 1000, db, ...toMic(frame, p.dir), coherence: 1 });
  };
  for (const a of surfaces) { push([a]); for (const b of surfaces) if (b !== a) push([a, b]); }
  found.sort((a, b) => a.t - b.t);
  return { format: 'savis-take', version: 1, kind: 'modelled', name: 'Modelled from this room', floorDb: -30,
    direct: { az: found[0].az, el: found[0].el, coherence: 1 },
    spikes: found.map((a) => [a.t, a.az, a.el, a.db]), arrivals: found };
}

/**
 * Tie arrivals to surfaces. An arrival belongs to a surface only if that surface should send a
 * reflection from within GATE_DEG of its direction and GATE_MS of its delay. Each surface is used
 * once, by its closest arrival. Everything else stays a spike with no ray.
 * Returns one entry per match: { arrival, label, point (where the measured direction meets the
 * surface, or the predicted point if it misses the edge), normal, missDeg, missMs }.
 */
export function traceArrivals(take, reg, surfaces, { deg = GATE_DEG, ms = GATE_MS } = {}) {
  const pairs = [];
  for (const p of predictFirst(reg.speaker, reg.mic, surfaces)) {
    take.arrivals.forEach((a, i) => {
      if (a.t <= 0) return;
      const dir = toWorld(reg, a.az, a.el), missDeg = angleBetween(dir, p.dir), missMs = a.t - p.t;
      if (missDeg <= deg && Math.abs(missMs) <= ms) pairs.push({ i, p, dir, missDeg, missMs, cost: missDeg / deg + Math.abs(missMs) / ms });
    });
  }
  pairs.sort((a, b) => a.cost - b.cost);
  const usedA = new Set(), usedS = new Set(), out = [];
  for (const q of pairs) {
    if (usedA.has(q.i) || usedS.has(q.p.index)) continue;
    usedA.add(q.i); usedS.add(q.p.index);
    const s = surfaces[q.p.index], h = hitSurface(reg.mic, q.dir, s);
    out.push({ arrival: take.arrivals[q.i], label: s.label, point: h ? h.p : q.p.point,
      normal: dot(s.n, sub(reg.mic, s.o)) >= 0 ? s.n.slice() : scale(s.n, -1), missDeg: q.missDeg, missMs: q.missMs });
  }
  return out.sort((a, b) => a.arrival.t - b.arrival.t);
}

/** Spike length, 0..1: 0 dB (the direct sound) is full length, floorDb is nothing. */
export const spikeLength = (db, floorDb) => Math.max(0, Math.min(1.15, 1 - db / floorDb));

/** Size while both hands hold: follows the distance between them. */
export const SIZE_MIN = 0.15, SIZE_MAX = 5;
export function resized(size0, gap0, gap) {
  return Math.max(SIZE_MIN, Math.min(SIZE_MAX, size0 * gap / Math.max(0.02, gap0)));
}

/**
 * The hedgehog as one closed body. For each direction: the energy of all spikes near it, as a
 * radius on the same dB scale, and the energy-averaged delay (for the colour).
 */
export function bodyShape(dirs, spikes, floorDb, widthDeg = 7) {
  const s = spikes.map(([t, az, el, db]) => {
    const c = Math.cos(el * DEG);
    return [c * Math.cos(az * DEG), c * Math.sin(az * DEG), Math.sin(el * DEG), 10 ** (db / 10), t];
  });
  const k = 1 / (1 - Math.cos(widthDeg * DEG)), energy = new Float32Array(dirs.length), delay = new Float32Array(dirs.length);
  let max = 0;
  dirs.forEach((d, i) => {
    let e = 0, et = 0;
    for (const q of s) {
      const x = (1 - (d[0] * q[0] + d[1] * q[1] + d[2] * q[2])) * k;
      if (x < 9) { const w = q[3] * Math.exp(-x); e += w; et += w * q[4]; }
    }
    energy[i] = e; delay[i] = e > 0 ? et / e : 0; if (e > max) max = e;
  });
  return { radius: Array.from(energy, (e) => (e > 0 ? spikeLength(10 * Math.log10(e / max), floorDb) : 0)), delay };
}

/** Box used by the modelled take when the headset gives no scan: 5 x 4 x 2.6 m, or more to fit all the points. */
export function madeUpRoom(...points) {
  const of = (i) => points.map((p) => p[i]), lo = (i) => Math.min(...of(i)), hi = (i) => Math.max(...of(i));
  const c = [0, 1, 2].map((i) => (lo(i) + hi(i)) / 2), half = (i, w) => Math.max(w / 2, (hi(i) - lo(i)) / 2 + 0.5);
  const x = half(0, 5), z = half(2, 4), top = Math.max(2.6, hi(1) + 0.3);
  return { min: [c[0] - x, 0, c[2] - z], max: [c[0] + x, top, c[2] + z] };
}
