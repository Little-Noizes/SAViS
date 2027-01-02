/*
 * SAViS headset page: the hedgehog of a left and a right loudspeaker at the mic, in see-through.
 *
 * Steps ("state"):
 *   scan     : wait for the headset's scan of the room (WebXR planes)
 *   scanAsk  : none came: offer to scan now
 *   how      : left and right, or one loudspeaker
 *   mic, left, right : touched points, one at a time. The mic's facing comes from the direct
 *              sound (hedgehog.js)
 *   view     : the hedgehog. Both hands pinched and pulled apart = bigger. Until something is
 *              measured there are no spikes, unless the estimate is asked for, and that is grey
 *   back     : SAViS was closed and started again, or the headset was recentred: finding the same
 *              place, so that the points need not be touched again (see "the same place again")
 *   sweep    : the sweep's settings, which loudspeaker, and play it from the laptop
 *
 * Touching a point uses the method that worked on the headset with ESpheraVision: right index
 * finger on the point, quick pinch with the left hand, and the point is where the finger was last
 * held still (geometry.js, stablePoint). Nothing depends on holding a pinch for a set time.
 *
 * Address options: ?sim (this screen, made-up room), ?floor=-40 (dB at which a spike has no
 * length), ?r=0.05 (metres from the top of the mic to its middle), ?beep=0, ?size=0.6
 */
import * as THREE from './vendor/three/three.module.min.js';
import { stablePoint, panelTarget, panelStep, angleSeen } from './geometry.js';
import { surfaceFromPlane, usablePlane, scanChanged, describeSurfaces, boxRoom, flatBasis, surfaceCorners, sameRoom } from './room.js';
import { micFrame, solveFacing, heightMiss, inOrder, toWorld, modelTake, traceArrivals, spikeLength, resized, bodyShape, madeUpRoom, SPEED, SIZE_MIN, SIZE_MAX } from './hedgehog.js';
import { DEFAULTS, ROWS, OUTS, change, advice, totalSeconds } from './sweep.js';

const VERSION = '0.3.1';
const query = new URLSearchParams(location.search);
const num = (k, d) => { const v = parseFloat(query.get(k)); return Number.isFinite(v) ? v : d; };
const SIM = query.has('sim');
const MIC_RADIUS = num('r', 0.05);
const FLOOR_DB = Math.min(-10, Math.max(-60, num('floor', -40)));
const BEEP = query.get('beep') !== '0';
const SLOW = 150;                         // replay: how many times slower than real
const $ = (id) => document.getElementById(id);
const V = (a) => new THREE.Vector3(a[0], a[1], a[2]);
const A = (v) => [v.x, v.y, v.z];

/* colours by delay after the direct sound, readable over a camera picture */
const BANDS = [
  { until: 1, color: 0xffffff, name: 'direct' },
  { until: 5, color: 0xff9a3c, name: 'to 5 ms' },
  { until: 20, color: 0xff5c9a, name: 'to 20 ms' },
  { until: 80, color: 0x35c8d8, name: 'to 80 ms' },
  { until: Infinity, color: 0x9a86ff, name: 'later' },
];
const band = (t) => BANDS.find((b) => t < b.until);
const css = (c) => '#' + c.toString(16).padStart(6, '0');
const SURFACE_WORDS = { floor: 'floor', ceiling: 'ceiling', wall: 'wall' };

let renderer, scene, camera, panel, panelCanvas, panelTex, probeDot, world, hog, audio = null;
let state = 'idle', message = '', flash = null, panelDirty = true, panelPlaced = false, panelMoving = false, heading = null;
let points = {}, solo = false, place = '', reg = null, take = null, takes = [], current = null, side = 'left', estimate = false, matches = [], surfaces = [], scanned = [], madeUp = false;
let size = Math.min(SIZE_MAX, Math.max(SIZE_MIN, num('size', 0.6))), viewMode = 0, pinch = null, replay = null;
let lastFrame = 0, lastRead = -1e9, scanT0 = 0, canCapture = false, captureAsked = false, planesGiven = false;
let settings = { ...DEFAULTS }, server = null, loadedMark = null, unread = [], settingsTouched = false, out = 'all';
let closing = false, resume = null, hushUntil = 0;       // closing: 'Close SAViS?' is showing. resume: the step to go back to
const GREY = 0xa9b4bf;                    // the estimate: never in the measured colours
const SIDES = ['left', 'right', 'both'];
const TOUCH = ['mic', 'left', 'right'];
const VIEWS = ['Spikes', 'Body', 'Both'];
const inputs = [null, null], pressed = [null, null], controllers = [], hands = [], beams = [], hover = [null, null];
const probeBuf = [];
let buttons = [];

/* ------------------------------------------------------------ set-up */

function status(text, bad = false) { $('status').textContent = text; $('status').className = bad ? 'err' : ''; }
function fail(err) { console.error(err); message = `Error: ${err && err.message ? err.message : err}`; panelDirty = true; status(message, true); }
window.addEventListener('error', (e) => fail(e.error || e.message));
window.addEventListener('unhandledrejection', (e) => fail(e.reason));

function init() {
  if (renderer) return;
  renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(window.devicePixelRatio || 1);
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setClearColor(0x000000, 0);
  renderer.xr.enabled = true;
  renderer.domElement.id = 'view';
  document.body.appendChild(renderer.domElement);
  scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x707880, 2.4));
  const sun = new THREE.DirectionalLight(0xffffff, 1.2); sun.position.set(1, 3, 2); scene.add(sun);
  camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.01, 60);
  world = new THREE.Group(); scene.add(world);
  probeDot = new THREE.Mesh(new THREE.SphereGeometry(0.006, 16, 12), new THREE.MeshBasicMaterial({ color: 0x4aa8ff }));
  probeDot.visible = false; scene.add(probeDot);
  panelCanvas = document.createElement('canvas'); panelCanvas.width = 1024; panelCanvas.height = 900;
  panelTex = new THREE.CanvasTexture(panelCanvas); panelTex.colorSpace = THREE.SRGBColorSpace;
  panel = new THREE.Mesh(new THREE.PlaneGeometry(0.46, 0.46 * 900 / 1024), new THREE.MeshBasicMaterial({ map: panelTex, transparent: true, depthTest: false, depthWrite: false }));
  panel.renderOrder = 20; scene.add(panel);
  for (let i = 0; i < 2; i++) {
    const c = renderer.xr.getController(i);
    c.addEventListener('connected', (e) => { inputs[i] = { hand: e.data.handedness, isHand: !!e.data.hand }; panelDirty = true; });
    c.addEventListener('disconnected', () => { inputs[i] = null; release(i); pressed[i] = null; });
    c.addEventListener('selectstart', () => onDown(i));
    c.addEventListener('selectend', () => onUp(i));
    scene.add(c); controllers.push(c);
    const h = renderer.xr.getHand(i); scene.add(h); hands.push(h);
    const beam = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]),
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7, depthTest: false }));
    beam.renderOrder = 21; beam.visible = false; c.add(beam); beams.push(beam);
  }
  window.addEventListener('resize', () => {
    if (renderer.xr.isPresenting) return;
    camera.aspect = window.innerWidth / window.innerHeight; camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });
}

function tone(ok) {
  if (!BEEP || !audio) return;
  const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime;
  o.frequency.value = ok ? 880 : 240;
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
  o.connect(g); g.connect(audio.destination); o.start(t); o.stop(t + 0.2);
}
function say(text, ok = true) { flash = { text, ok, until: performance.now() + 2000 }; panelDirty = true; }
function go(next, text = '') { state = next; message = text; panelDirty = true; }

/* ------------------------------------------------------------ hands */

// Where a hand is pinching (or the controller is), for the size gesture.
function gripPoint(i) {
  if (inputs[i] && inputs[i].isHand) {
    const j = hands[i].joints, a = j && j['index-finger-tip'], b = j && j['thumb-tip'];
    if (a && b && a.visible && b.visible) return a.position.clone().add(b.position).multiplyScalar(0.5);
  }
  return controllers[i].position.clone();
}
function probePoint() {
  for (let i = 0; i < 2; i++) {
    if (!inputs[i] || inputs[i].hand !== 'right') continue;
    if (inputs[i].isHand) { const j = hands[i].joints && hands[i].joints['index-finger-tip']; return j && j.visible ? j.position : null; }
    return controllers[i].visible ? controllers[i].position : null;
  }
  return null;
}
const usingHands = () => !inputs.some((i) => i && !i.isHand);
const gap = () => gripPoint(0).distanceTo(gripPoint(1));

// While the headset's own menu is open the pinches are for the menu, and so is the one that shuts it.
const listening = () => { const x = renderer.xr.getSession(); return !!x && (!x.visibilityState || x.visibilityState === 'visible') && performance.now() > hushUntil; };
function dropPinches() { pressed.fill(null); pinch = null; probeBuf.length = 0; panelDirty = true; }

function onDown(i) {
  if (!listening()) return;
  pressed[i] = { button: hover[i], still: stablePoint(probeBuf, performance.now(), { window: stillWindow() }) };
  if (state === 'view' && !closing && pressed[0] && pressed[1] && !pressed[0].button && !pressed[1].button) pinch = { gap: Math.max(0.02, gap()), size };
}
function release(i) { if (pinch) { pinch = null; panelDirty = true; } }
function onUp(i) {
  const p = pressed[i]; pressed[i] = null;
  const wasPinch = !!pinch; release(i);
  if (!p || wasPinch) return;
  if (p.button) { if (hover[i] && hover[i].id === p.button.id) { p.button.act(); panelDirty = true; } return; }
  if (!closing && TOUCH.includes(state) && !(inputs[i] && inputs[i].hand === 'right' && inputs[i].isHand)) touch(p.still);
}

// Three frames when the headset draws slowly, 150 ms otherwise (found on ESpheraVision's tests).
function stillWindow() {
  const n = probeBuf.length;
  return n < 4 ? 150 : Math.min(450, Math.max(150, 3 * (probeBuf[n - 1].t - probeBuf[n - 4].t) / 3));
}

function touch(s) {
  if (!s) { message = 'Your right hand is out of view. Hold it where the headset can see it.'; tone(false); panelDirty = true; return; }
  if (!s.still) { say('Not taken: the finger was moving', false); tone(false); return; }
  if (state !== 'mic' && Math.hypot(s.p[0] - points.mic[0], s.p[2] - points.mic[2]) < 0.3) { say('Too close to the mic', false); tone(false); return; }
  if (state === 'right' && Math.hypot(...s.p.map((v, i) => v - points.left[i])) < 0.2) { say('That is the left loudspeaker again', false); tone(false); return; }
  points[state] = s.p; tone(true);
  if (state === 'mic') markPlace();
  say({ mic: 'Mic taken', left: solo ? 'Loudspeaker taken' : 'Left loudspeaker taken', right: 'Right loudspeaker taken' }[state]);
  if (!ready()) { go(state === 'mic' ? 'left' : 'right'); return; }
  rebuild(); go('view'); if (reg) startReplay();
}
const ready = () => !!(points.mic && points.left && (solo || points.right));

/* ------------------------------------------------------------ takes */

const measured = () => take && take.kind === 'measured';

// One-loudspeaker recordings and left/right ones are kept apart. An impulse response that does not say fits either.
const fits = (d) => (solo ? !!d.solo || d.sideKnown === false : !d.solo);
// The recordings that belong together: the newest of each loudspeaker, for one place of the mic.
function group() {
  const out = {};
  if (current !== null) for (const t of takes) if (t.data.set === current && fits(t.data) && !out[t.data.speaker]) out[t.data.speaker] = t.data;
  return out;
}
const sets = () => [...new Set(takes.filter((t) => fits(t.data)).map((t) => t.data.set))];
const when = (iso) => new Date(iso).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

// Work everything out again: after the points, a new take, or a change in the room scan.
function rebuild() {
  if (!ready()) return;
  const mic = [points.mic[0], points.mic[1] - MIC_RADIUS, points.mic[2]], at = solo ? { left: points.left } : { left: points.left, right: points.right };
  madeUp = SIM || !scanned.length;
  if (!scanned.length) { const r = madeUpRoom(mic, ...Object.values(at)); surfaces = boxRoom(r.min, r.max); } else surfaces = scanned;
  const got = group();
  take = null; reg = null; matches = []; replay = null;
  if (estimate) {
    if (side === 'both') side = 'left';
    take = modelTake(at[side], mic, surfaces);
    reg = micFrame(mic, solveFacing(mic, { left: at[side] }, { left: take.direct.az }).facing);
  } else if (Object.keys(got).length) {
    if (!got[side]) side = SIDES.find((s) => got[s]);
    take = got[side];
    const solved = solveFacing(mic, at, { left: got.left && got.left.direct.az, right: got.right && got.right.direct.az }, got.both ? got.both.direct.az : null);
    reg = { ...micFrame(mic, solved.facing), solved, sameWay: !!(got.left && got.right) && Math.abs(((got.left.direct.az - got.right.direct.az + 540) % 360) - 180) < 5 };
  }
  if (reg) {
    const far = (p) => Math.hypot(...p.map((v, i) => v - mic[i]));
    reg.speaker = side === 'both' ? null : at[side];
    reg.sources = side === 'both' ? Object.values(at) : [at[side]];
    reg.far = reg.sources.map(far); reg.dist = Math.min(...reg.far);
    if (reg.speaker) {
      reg.elevationMiss = heightMiss(mic, reg.speaker, take.direct.el);
      // Without a scan only the floor is real (the headset knows its height), so a measured take is only tied to that.
      matches = traceArrivals(take, reg, !madeUp || !measured() ? surfaces : SIM ? [] : surfaces.filter((s) => s.label === 'floor'));
    }
  }
  draw(mic, at);
}

// Every request has a time limit. Taking the headset off can kill the Wi-Fi under a request, and it
// then waits for ever. In 0.3.0 one of those stopped all news from the laptop until a page reload.
const WAIT_MS = 5000;
async function ask(url, options = {}, ms = WAIT_MS) {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), ms);
  const off = () => stop.abort(); if (options.signal) options.signal.addEventListener('abort', off);
  try {
    const r = await fetch(url, { cache: 'no-store', ...options, signal: stop.signal });
    const text = await r.text(); let data = null;
    try { data = JSON.parse(text); } catch (e) { /* not ours */ }
    return { ok: r.ok && data !== null, data };
  } finally { clearTimeout(timer); }
}

// One that cannot be read is named, and does not hide the others. False if it has to be tried again.
async function loadTakes(signal) {
  const list = await ask('./takes/index.json', { signal });
  if (!list.ok || !Array.isArray(list.data.takes)) return false;
  let again = false; const bad = [], got = [];
  await Promise.all(list.data.takes.slice(0, 30).map(async (t, i) => {
    try {
      const r = await ask(`./takes/${encodeURIComponent(t.file)}`, { signal }), d = r.data;
      if (r.ok && d.format === 'savis-take' && d.version === 1) got[i] = { file: t.file, data: { ...d, set: d.set || t.file, speaker: d.speaker || 'left' } };
      else bad.push(t.name);
    } catch (e) { again = true; }
  }));
  if (again) return false;
  takes = got.filter(Boolean); unread = bad; panelDirty = true;
  return true;
}

// The laptop: what the loudspeaker is doing, and whether there are takes this page has not loaded.
// The frames start the next round as well as the timer, and give up on a round that is stuck.
let talk = null, lastRound = -1e9, lastHeard = -1e9, pollTimer = 0;
function keepPolling(now) { if (now - lastRound > (talk ? WAIT_MS + 1000 : 1500)) pollServer(); }
async function pollServer() {
  if (talk) talk.abort();
  const mine = talk = new AbortController(); lastRound = performance.now(); clearTimeout(pollTimer);
  try {
    const r = await ask('/state', { signal: mine.signal });
    if (mine !== talk) return;
    const s = r.ok && r.data.savis ? r.data : null, was = server;
    server = s;
    if (s) {
      lastHeard = performance.now();
      if (!settingsTouched && !was) settings = { ...s.sweep };
      if (!was || was.recording.phase !== s.recording.phase || was.recording.note !== s.recording.note) panelDirty = true;
      if (s.takes !== loadedMark) {
        lastRound = performance.now() + 15000;                      // thirty takes can need more than one round
        const before = loadedMark === null ? null : new Set(takes.map((t) => `${t.file} ${t.data.made}`));
        if (!s.takes) { takes = []; loadedMark = s.takes; }         // no list on the laptop yet
        else if (await loadTakes(mine.signal) && mine === talk) { loadedMark = s.takes; if (before) showNew(before); }
      }
    }
  } catch (e) { if (mine === talk && performance.now() - lastHeard > 4000) server = null; }
  if (mine !== talk) return;
  talk = null; lastRound = performance.now();
  if (state === 'sweep' || state === 'view') panelDirty = true;
  pollTimer = setTimeout(pollServer, 700);
}

// A take that was not there before is shown at once, if it goes with the points.
function showNew(before) {
  const fresh = takes.filter((t) => !before.has(`${t.file} ${t.data.made}`));   // newest first
  if (!fresh.length) return;
  if (!points.mic) { current = fresh[0].data.set; side = fresh[0].data.speaker; say('New recording: it shows after the points'); return; }
  if (!fresh.some((t) => fits(t.data))) { say('New recording, for the other choice', false); return; }
  const t = fresh.find((x) => fits(x.data)), busy = server && ['asked', 'countdown', 'playing'].includes(server.play.phase);
  current = t.data.set; side = t.data.speaker; estimate = false;
  if (!ready()) { say('New recording: it shows after the points'); return; }
  rebuild(); say('New recording');
  if (state === 'idle' || state === 'back') resume = 'view'; else if (!busy) { go('view'); startReplay(); }
}

// Why a recording is not on show, in words. '' if there is nothing to explain.
function whyNot() {
  const other = takes.filter((t) => !fits(t.data)), rec = server && server.recording;
  if (!SIM && !server) return 'No connection to SAViS on the laptop, so a new recording cannot arrive. Same Wi-Fi? Is the black window open?';
  if (rec && rec.phase === 'working') return `The laptop is working on ${rec.note}.`;
  if (server && server.takes !== loadedMark) return 'A recording is ready on the laptop. Fetching it.';
  const why = [];
  if (other.length && !sets().length) why.push(`${other[0].data.name} was made with ${solo ? 'Left and right' : 'One loudspeaker'}. To see it press New points, choose that, then press Saved.`);
  if (rec && rec.phase === 'failed') why.push(`Not used: ${rec.note}.`);
  if (unread.length) why.push(`Could not read: ${unread.join(', ')}.`);
  return why.join(' ');
}

async function post(body) {
  try {
    const r = await ask('/sweep', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, 15000), s = r.data || { error: 'no answer' };
    if (r.ok) { server = s; message = ''; } else { message = `Not started: ${s.error}.`; tone(false); }
  } catch (e) { message = 'The SAViS window on the laptop is not answering.'; tone(false); }
  panelDirty = true;
}

/* ------------------------------------------------------------ drawing */

function clear(g) {
  for (const o of [...g.children]) {
    g.remove(o);
    o.traverse((n) => { if (n.geometry) n.geometry.dispose(); if (n.material) { if (n.material.map) n.material.map.dispose(); n.material.dispose(); } if (n.isInstancedMesh) n.dispose(); });
  }
}

function label(text, color = '#ffffff') {
  const c = document.createElement('canvas'), g = c.getContext('2d'), font = '600 44px system-ui, Arial, sans-serif';
  g.font = font; c.width = Math.ceil(g.measureText(text).width) + 36; c.height = 68;
  g.fillStyle = 'rgba(12,16,22,0.8)'; round(g, 0, 0, c.width, 68, 18); g.fill();
  g.font = font; g.fillStyle = color; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, c.width / 2, 36);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  s.scale.set(c.width * 0.0011, 68 * 0.0011, 1); s.renderOrder = 8;
  return s;
}

function rod(a, b, radius, color, opacity) {
  const d = b.clone().sub(a), l = d.length();
  const m = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, l, 8, 1, true), new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, depthWrite: opacity === 1 }));
  m.position.copy(a).addScaledVector(d, 0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.multiplyScalar(1 / Math.max(l, 1e-6)));
  return m;
}

let bodyDirs = null, bodyIndex = null;
function bodyGrid() {                                    // a ball of 5,120 triangles with shared corners
  if (bodyDirs) return;
  const p = new THREE.IcosahedronGeometry(1, 15).getAttribute('position'), seen = new Map();
  bodyDirs = []; bodyIndex = [];
  for (let i = 0; i < p.count; i++) {
    const k = [p.getX(i), p.getY(i), p.getZ(i)].map((x) => Math.round(x * 1e4)).join();
    if (!seen.has(k)) { seen.set(k, bodyDirs.length); bodyDirs.push([p.getX(i), p.getY(i), p.getZ(i)]); }
    bodyIndex.push(seen.get(k));
  }
}

function draw(micAt, at) {
  clear(world); hog = null;
  const mic = V(micAt);
  // the room, faintly, so a scan that is off can be seen to be off
  for (const s of surfaces) {
    const c = surfaceCorners(s).map(V);
    world.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(c), new THREE.LineBasicMaterial({ color: madeUp ? 0xffd166 : 0x9fd8ff, transparent: true, opacity: madeUp ? 0.6 : 0.3 })));
  }
  for (const [name, p] of Object.entries(at)) {
    const on = !reg || side === 'both' || side === name;
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.03, 20, 14), new THREE.MeshBasicMaterial({ color: on ? 0xffffff : 0x5d6975 }));
    ball.position.copy(V(p)); world.add(ball);
    const tag = label(solo ? 'loudspeaker' : name, on ? '#ffffff' : '#9aa7b4'); tag.position.copy(V(p)).y += 0.1; world.add(tag);
  }
  const words = label(!reg ? 'mic: nothing measured yet' : measured() ? `measured: ${solo ? 'loudspeaker' : side}` : 'ESTIMATE, NOT MEASURED', !reg ? '#9aa7b4' : measured() ? '#9fe0c0' : '#ffd166');
  words.position.copy(mic).y += 0.3; world.add(words);
  if (!reg) {
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.02, 20, 14), new THREE.MeshBasicMaterial({ color: GREY })); dot.position.copy(mic); world.add(dot);
    return;
  }
  const tint = (t) => (measured() ? band(t).color : GREY);

  // the hedgehog: unit size, in the mic's frame turned into the world. `hog` is scaled by the hands
  hog = new THREE.Group(); hog.position.copy(mic); hog.scale.setScalar(size); world.add(hog);
  const spikes = [...take.spikes].sort((a, b) => a[0] - b[0]).map((s) => ({ t: s[0], len: spikeLength(s[3], FLOOR_DB), dir: V(toWorld(reg, s[1], s[2])) })).filter((s) => s.len > 0.01);
  const cone = new THREE.ConeGeometry(1, 1, 7, 1, true).translate(0, 0.5, 0);
  const mesh = new THREE.InstancedMesh(cone, new THREE.MeshLambertMaterial(measured() ? { side: THREE.DoubleSide } : { side: THREE.DoubleSide, wireframe: true, transparent: true, opacity: 0.6 }), Math.max(1, spikes.length));
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), col = new THREE.Color(), zero = new THREE.Vector3();
  const wide = take.spikes.length > 200 ? 0.012 : 0.022;
  spikes.forEach((s, i) => {
    q.setFromUnitVectors(up, s.dir);
    m.compose(zero, q, new THREE.Vector3(wide * (0.5 + 0.5 * s.len), s.len, wide * (0.5 + 0.5 * s.len)));
    mesh.setMatrixAt(i, m); mesh.setColorAt(i, col.setHex(tint(s.t)));
  });
  mesh.count = spikes.length; mesh.frustumCulled = false; hog.add(mesh);
  hog.userData = { mesh, times: spikes.map((s) => s.t) };

  bodyGrid();
  const inMic = bodyDirs.map((d) => [d[0] * reg.f[0] + d[2] * reg.f[2], d[0] * reg.left[0] + d[2] * reg.left[2], d[1]]);
  const shape = bodyShape(inMic, take.spikes, FLOOR_DB, take.spikes.length > 200 ? 6 : 9);
  const pos = [], cols = [];
  bodyDirs.forEach((d, i) => { const r = Math.max(0.03, shape.radius[i]); pos.push(d[0] * r, d[1] * r, d[2] * r); col.setHex(tint(shape.delay[i])); cols.push(col.r, col.g, col.b); });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  g.setIndex(bodyIndex); g.computeVertexNormals();
  const body = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.9, wireframe: !measured() }));
  body.frustumCulled = false; hog.add(body); hog.userData.body = body;

  // the paths: loudspeaker > surface > mic, only for arrivals that passed the gate
  const spk = V(reg.sources[0]);
  const paths = reg.sources.map((p, i) => ({ stops: [V(p), mic], t: (reg.far[i] - reg.dist) / SPEED * 1000, color: tint(0) }));
  for (const p of paths) world.add(rod(...p.stops, 0.0025, tint(0), 0.8));
  for (const x of matches) {
    const p = V(x.point), c = tint(x.arrival.t), n = V(x.normal);
    world.add(rod(spk, p, 0.002, c, 0.55), rod(p, mic, 0.003, c, 0.9));
    const b = flatBasis(x.normal, reg.f), patch = new THREE.Mesh(new THREE.CircleGeometry(0.05 + 0.2 * spikeLength(x.arrival.db, FLOOR_DB), 40), new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.45, depthWrite: false, side: THREE.DoubleSide }));
    patch.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(V(b.x), V(b.y), V(b.z)));
    patch.position.copy(p).addScaledVector(n, 0.004); world.add(patch);
    const text = label(`${SURFACE_WORDS[x.label] || x.label}  ${measured() ? '' : 'est. '}${x.arrival.t.toFixed(1)} ms  ${x.arrival.db.toFixed(0)} dB`, css(c));
    text.position.copy(p).addScaledVector(n, 0.12); world.add(text);
    paths.push({ stops: [spk, p, mic], t: x.arrival.t, color: c });
  }
  for (const p of paths) {
    p.ball = new THREE.Mesh(new THREE.SphereGeometry(0.025, 16, 12), new THREE.MeshBasicMaterial({ color: p.color }));
    p.ball.visible = false; world.add(p.ball);
    p.lengths = p.stops.slice(1).map((s, i) => s.distanceTo(p.stops[i]));
  }
  world.userData.paths = paths;
  showView();
}

function showView() {
  if (!hog) return;
  hog.userData.mesh.visible = viewMode !== 1 || !!replay;
  hog.userData.body.visible = viewMode !== 0 && !replay;
  hog.userData.body.material.opacity = viewMode === 2 ? 0.45 : 0.9;
  hog.userData.body.material.depthWrite = viewMode !== 2;
}

/* slow motion: the sound leaves the loudspeaker, crosses the room, and each spike grows when it lands */
function startReplay() {
  if (!reg) return;
  const last = Math.max(20, ...matches.map((x) => x.arrival.t), ...take.arrivals.filter((a) => a.db > -20).map((a) => a.t));
  replay = { t0: performance.now(), direct: reg.dist / SPEED * 1000, end: reg.dist / SPEED * 1000 + Math.min(60, last) + 2 };
  showView(); panelDirty = true;
}
function stepReplay(now) {
  if (!replay || !hog) return;
  const ms = (now - replay.t0) / SLOW, { mesh, times } = hog.userData, over = ms > replay.end;
  let n = 0; while (n < times.length && times[n] + replay.direct <= ms) n++;
  mesh.count = over ? times.length : n;
  for (const p of world.userData.paths) {
    // the ball keeps the measured time: it lands exactly when its spike appears
    const whole = p.lengths.reduce((a, b) => a + b, 0), arrive = replay.direct + p.t;
    let left = whole * ms / arrive, k = 0;
    p.ball.visible = !over && left < whole;
    if (!p.ball.visible) continue;
    while (k < p.lengths.length - 1 && left > p.lengths[k]) left -= p.lengths[k++];
    p.ball.position.lerpVectors(p.stops[k], p.stops[k + 1], left / p.lengths[k]);
  }
  if (over) { replay = null; showView(); panelDirty = true; }
}

/* ------------------------------------------------------------ the panel */

function round(g, x, y, w, h, r) { g.beginPath(); g.roundRect(x, y, w, h, r); }
function wrap(g, text, x, y, w, line) {
  let row = '';
  for (const word of text.split(' ')) { if (row && g.measureText(`${row} ${word}`).width > w) { g.fillText(row, x, y); y += line; row = word; } else row = row ? `${row} ${word}` : word; }
  g.fillText(row, x, y); return y + line;
}

function drawPanel() {
  const g = panelCanvas.getContext('2d'), W = 1024, H = 900, F = 'system-ui, Arial, sans-serif';
  buttons = [];
  g.clearRect(0, 0, W, H); g.fillStyle = 'rgba(12,16,22,0.88)'; round(g, 0, 0, W, H, 36); g.fill();
  g.textBaseline = 'top'; g.textAlign = 'left';
  const title = (t) => { g.fillStyle = '#fff'; g.font = `700 52px ${F}`; g.fillText(t, 40, 84, W - 80); };
  const text = (t, y, color = '#dbe6ef', px = 36) => { g.fillStyle = color; g.font = `400 ${px}px ${F}`; return wrap(g, t, 40, y, W - 80, px * 1.3); };
  const button = (id, words, x, y, w, h, act, on = true, main = false) => {
    const hot = on && hover.some((b) => b && b.id === id);
    g.fillStyle = !on ? '#1b222b' : hot ? '#ffd9b0' : main ? '#ff9a3c' : '#2b3542'; round(g, x, y, w, h, 22); g.fill();
    g.fillStyle = !on ? '#5d6975' : hot || main ? '#2a1500' : '#fff'; g.font = `600 36px ${F}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(words, x + w / 2, y + h / 2 + 2, w - 16); g.textAlign = 'left'; g.textBaseline = 'top';
    if (on) buttons.push({ id, x, y, w, h, act });
  };
  g.fillStyle = '#ffb877'; g.font = `600 30px ${F}`; g.fillText('SAViS', 40, 30);
  g.fillStyle = '#7f8c99'; g.fillText(`v${VERSION}`, 150, 30);
  if (flash) { g.fillStyle = flash.ok ? '#1f8f55' : '#a8324a'; round(g, 24, 14, W - 248, 58, 22); g.fill(); g.fillStyle = '#fff'; g.font = `700 36px ${F}`; g.textAlign = 'center'; g.fillText(flash.text, W / 2 - 100, 24, W - 280); g.textAlign = 'left'; }
  if (closing) {
    title('Close SAViS?');
    text(points.mic ? 'What you touched and measured is kept. Then press Carry on in the browser.' : 'Press Start in the browser to open it again.', 180);
    button('stay', 'Keep going', 40, 420, 460, 120, () => { closing = false; }, true, true);
    button('close-yes', 'Yes, close', 524, 420, 460, 120, () => { closing = false; renderer.xr.getSession().end(); });
    panelTex.needsUpdate = true; return;
  }
  if (!SIM) button('close', 'Close', W - 210, 14, 186, 62, () => { closing = true; });
  const confirm = usingHands() ? 'One quick pinch with your LEFT hand.' : 'Pull the LEFT trigger once.';
  const tip = usingHands() ? 'RIGHT index finger' : 'front of the RIGHT controller';

  if (state === 'scan') { title('Looking for the room scan'); text('Asking the headset for the walls, floor and ceiling.', 180); }
  if (state === 'scanAsk') {
    title('No scan of this room yet'); text('The scan says which wall, floor or ceiling a reflection comes off. It takes a minute or two.', 180);
    button('scan', 'Scan the room', 40, 420, 460, 120, askCapture, true, true);
    button('noscan', 'Carry on without', 524, 420, 460, 120, () => { say('No scan: made-up walls', false); go('how'); });
  }
  if (state === 'back') { title('Finding the same place'); text('Look around the room, and at the mic, for a few seconds.', 180); }
  if (state === 'how') {
    title('Which loudspeakers?'); text('You touch them one at a time. The sweep can then play from the left one, the right one, or both.', 180);
    button('two', 'Left and right', 40, 420, 460, 120, () => { solo = false; go('mic'); }, true, true);
    button('one', 'One loudspeaker', 524, 420, 460, 120, () => { solo = true; go('mic'); });
  }
  if (TOUCH.includes(state)) {
    const n = TOUCH.indexOf(state) + 1, what = { mic: 'the mic', left: solo ? 'the loudspeaker' : 'LEFT loudspeaker', right: 'RIGHT loudspeaker' }[state];
    title(`Point ${n} of ${solo ? 2 : 3}: ${what}`);
    let y = text(`1.  Put your ${tip} on ${state === 'mic' ? 'the top of the mic' : `the front of ${solo ? 'the' : `the ${state}`} loudspeaker, at the tweeter`}.`, 180);
    y = text('2.  Hold still until the dot turns green.', y + 16); y = text(`3.  ${confirm}`, y + 16);
    if (state === 'left' && !solo) y = text('Left as you see it from the mic.', y + 24, '#ffd9b0', 32);
    text(scanned.length ? `Room: ${describeSurfaces(scanned)}.` : 'No room scan.', y + 24, '#9aa7b4', 30);
  }
  if (state === 'view') {
    const got = group(), warn = '#ffb3b3', plain = '#dbe6ef', saved = sets();
    let y = 156;
    if (!solo && !inOrder(points.mic, points.left, points.right)) y = text('Seen from the mic, your left loudspeaker is on the right. If that is not meant, take new points.', y, warn, 32);
    if (!reg) {
      title('Nothing measured yet');
      y = text('So there are no spikes. Press Measure to play a sweep and record it.', y, plain, 34);
      const why = whyNot(); if (why) y = text(why, y + 14, warn, 32);
      if (takes.length && saved.length) y = text(`The last saved recording is from ${when(takes.find((t) => t.data.set === saved[0]).data.made)}. Press Saved to show it, if the mic and loudspeakers have not moved.`, y + 14, '#9aa7b4', 32);
      text('Estimate draws a guess from the walls in grey. No sound is involved.', y + 14, '#9aa7b4', 32);
    } else if (!measured()) {
      title('Estimate, NOT measured');
      y = text(`A drawing worked out from ${madeUp ? 'made-up walls' : 'your room scan'}. No sound has been played or recorded for it.`, y, '#ffd166', 34);
      text('It is grey. Measured spikes are in colour.', y + 10, plain, 32);
    } else {
      title(`Measured: ${solo ? 'loudspeaker' : { left: 'left', right: 'right', both: 'both at once' }[side]}`);
      y = text(`${take.name}, ${when(take.made)}${current === place ? '' : '. Saved: right only if nothing has moved since.'}`, y, current === place ? '#9fe0c0' : '#ffd166', 30);
      if (side === 'both') {
        y = text('Two loudspeakers together, so an arrival can be from either. No reflection is tied to a surface.', y + 4, plain, 30);
        if (reg.solved.from === 'middle') y = text('Turned as if the first sound came from halfway between them. Measure left or right to be sure.', y + 4, '#ffd166', 30);
      } else {
        const miss = Math.abs(reg.elevationMiss);
        y = text(`${matches.length} reflection${matches.length === 1 ? '' : 's'} tied to a surface.${madeUp ? (SIM ? ' This screen does not know the room.' : ' No scan, so only the floor could be checked.') : ''}`, y + 4, plain, 30);
        y = text(`Height check: ${miss.toFixed(0)}° off the loudspeaker.${miss > 15 ? ' Too much: take new points.' : ''}`, y + 4, miss > 15 ? warn : plain, 30);
      }
      const { apart, swapped } = reg.solved;
      if (apart !== null) {
        y = text(swapped ? 'Left and right look swapped: check the cables, or the order you touched them.'
          : apart > 10 && reg.sameWay ? 'Left and right came from the same direction. Is the sound output set to mono?'
            : `Left and right agree on where the mic faces to ${apart.toFixed(0)}°.${apart > 10 ? ' Too far apart: take new points.' : ''}`, y + 4, swapped || apart > 10 ? warn : plain, 30);
      }
      let x = 40; g.font = `500 28px ${F}`;
      for (const b of BANDS) { g.fillStyle = css(b.color); g.beginPath(); g.arc(x + 12, y + 24, 11, 0, 7); g.fill(); g.fillText(b.name, x + 32, y + 9); x += g.measureText(b.name).width + 56; }
    }
    if (reg) text(replay ? `Slowed ${SLOW} times.` : `Size: pinch with both hands and pull apart. Now ${(size * 100).toFixed(0)} cm.`, 484, '#9aa7b4', 28);
    const w = 300, h = 96, X = [40, 362, 684];
    if (reg && !solo) SIDES.forEach((s, i) => button(s, { left: 'Left', right: 'Right', both: 'Both' }[s], X[i], 534, w, h, () => { side = s; rebuild(); startReplay(); }, estimate ? s !== 'both' : !!got[s], side === s));
    button('view', `Show: ${VIEWS[viewMode]}`, X[0], 650, w, h, () => { viewMode = (viewMode + 1) % 3; showView(); }, !!reg);
    button('replay', replay ? 'Playing...' : 'Slow motion', X[1], 650, w, h, startReplay, !!reg);
    button('points', 'New points', X[2], 650, w, h, () => newPoints());
    button('take', saved.length > 1 && current !== null ? 'Next saved' : 'Saved', X[0], 766, w, h, nextSaved, saved.length > 0);
    button('estimate', estimate ? 'Hide estimate' : 'Estimate', X[1], 766, w, h, () => { estimate = !estimate; rebuild(); if (reg) startReplay(); });
    button('measure', 'Measure', X[2], 766, w, h, () => go('sweep'), true, !reg || estimate);
  }
  if (state === 'sweep') {
    title('Sweep'); const busy = server && ['asked', 'countdown', 'playing'].includes(server.play.phase);
    ROWS.forEach((r, i) => {
      const y = 152 + i * 58; g.fillStyle = '#dbe6ef'; g.font = `400 34px ${F}`; g.fillText(r.name, 40, y + 6);
      g.textAlign = 'center'; g.fillStyle = '#fff'; g.font = `600 34px ${F}`; g.fillText(r.show(settings[r.key]), 660, y + 6, 330); g.textAlign = 'left';
      for (const [d, x] of [[-1, 390], [1, 854]]) button(`${r.key}${d}`, d < 0 ? '\u2212' : '+', x, y, 130, 50, () => { settings = change(settings, r.key, d); settingsTouched = true; }, !busy);
    });
    if (!solo) OUTS.forEach((o, i) => button(`out-${o.key}`, o.name, [40, 226, 412, 598][i], 566, i < 3 ? 174 : 386, 64, () => { out = o.key; }, !busy, out === o.key));
    const y = solo ? 570 : 642, play = server ? server.play : {}, n = play.steps ? play.steps.length : 1;
    const now = solo || !play.step ? 'Playing' : `Playing ${play.step.toUpperCase()}${n > 1 ? ` (${play.steps.indexOf(play.step) + 1} of ${n})` : ''}`;
    const says = {
      asked: 'Starting...', countdown: 'Sweep in 5 seconds. Reaper recording? Be still.', playing: `${now}. ${n > 1 ? 'Keep Reaper recording until all three are done. ' : ''}Be still.`,
      done: `Played. Stop Reaper and render ${n > 1 ? 'the whole recording, not cut up,' : 'it'} as third order, ACN, SN3D, into the recordings folder.`, stopped: 'Stopped.', failed: 'The laptop could not play it.' };
    const rec = server && server.recording.phase !== 'waiting' ? { working: 'Working on ', done: '', failed: 'Not used: ' }[server.recording.phase] + server.recording.note : '';
    const line = message || (!server ? 'No connection to SAViS on the laptop.' : rec || says[play.phase] || (!server.speaker ? 'On the laptop: open the loudspeaker page and press Ready to play.' : advice(settings) || `Start recording in Reaper, then play. ${out === 'all' && !solo ? `One recording, ${3 * totalSeconds(settings)} s.` : `${totalSeconds(settings)} s.`}`));
    text(line, y, message || !server || (server.recording.phase === 'failed') ? '#ffb3b3' : '#ffd9b0', 30);
    button('back', 'Back', 40, 784, 300, 92, () => go('view'));
    if (busy) button('stop', 'Stop', 362, 784, 622, 92, () => post({ action: 'stop' }), true, true);
    else button('play', 'Play the sweep', 362, 784, 622, 92, () => post({ action: 'play', settings, out: solo ? 'both' : out, solo, place }), !!server, true);
  }
  if (message && state !== 'sweep' && state !== 'view') text(message, 790, '#ffb3b3', 32);
  panelTex.needsUpdate = true;
}

// keep: the headset lost its place, but nothing in the room moved, so what was measured still counts.
function newPoints(keep = false) {
  points = {}; reg = null; take = null; matches = []; replay = null; hog = null; clear(world);
  forgetPlace();
  if (!keep) { place = `p${Date.now().toString(36)}`; current = place; estimate = false; side = 'left'; }
  go(keep ? 'mic' : 'how');
}
function nextSaved() {
  const list = sets(), i = estimate ? list.indexOf(current) - 1 : list.indexOf(current);
  current = list[(i + 1) % list.length]; estimate = false; rebuild(); startReplay();
}

const ray = new THREE.Raycaster(), TMP = new THREE.Vector3(), Q = new THREE.Quaternion();
function buttonAt(origin, dir) {
  ray.set(origin, dir);
  const h = panel.visible ? ray.intersectObject(panel)[0] : null;
  if (!h) return null;
  const x = h.uv.x * 1024, y = (1 - h.uv.y) * 900;
  return { at: h.distance, button: buttons.find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) || null };
}
function updateHover() {
  for (let i = 0; i < 2; i++) {
    let hit = null;
    if (inputs[i] && controllers[i].visible && buttons.length && !pinch && listening()) hit = buttonAt(controllers[i].getWorldPosition(TMP).clone(), new THREE.Vector3(0, 0, -1).applyQuaternion(controllers[i].getWorldQuaternion(Q)));
    beams[i].visible = !!hit; if (hit) beams[i].scale.z = hit.at;
    const b = hit && hit.button;
    if ((b && b.id) !== (hover[i] && hover[i].id)) panelDirty = true;
    hover[i] = b;
  }
}

// Straight ahead for the touch steps. Lower, and slower to follow, when it has buttons to point at.
function placePanel(dt) {
  const cam = renderer.xr.isPresenting ? renderer.xr.getCamera() : camera;
  const p = cam.getWorldPosition(new THREE.Vector3()), d = cam.getWorldDirection(new THREE.Vector3()), head = A(p);
  const menu = state === 'view' || state === 'sweep' || state === 'scanAsk' || state === 'how' || closing;
  const t = panelTarget(head, A(d), { upDeg: menu ? -20 : 16, dist: 0.7, lastHeading: heading }); heading = t.heading;
  if (!panelPlaced) { panel.position.set(...t.p); panelPlaced = true; }
  const at = A(panel.position), off = angleSeen(head, at, t.p), dist = p.distanceTo(panel.position);
  if (off > (menu ? 32 : 10) || Math.abs(dist - 0.7) > 0.25) panelMoving = true;
  if (panelMoving && !hover[0] && !hover[1]) {
    panel.position.set(...panelStep(head, at, t.p, 1 - Math.exp(-dt * 7)));
    if (angleSeen(head, A(panel.position), t.p) < 1.5 && Math.abs(p.distanceTo(panel.position) - 0.7) < 0.02) panelMoving = false;
  }
  panel.lookAt(p);
}

/* ------------------------------------------------------------ the room */

function readRoom(frame, now) {
  if (!frame || !planesGiven || now - lastRead < 400) return;
  lastRead = now;
  const planes = frame.detectedPlanes, ref = renderer.xr.getReferenceSpace();
  if (!planes) return;
  const list = [];
  for (const pl of planes) {
    const pose = frame.getPose(pl.planeSpace, ref); if (!pose) continue;
    const s = surfaceFromPlane(pose.transform.matrix, pl.polygon, pl.semanticLabel), name = usablePlane(s, 1.5);
    if (name) { s.label = name; list.push(s); }
  }
  if (!scanChanged(scanned, list)) return;
  scanned = list; panelDirty = true;
  if (ready()) rebuild();
}
function scanStep(now) {
  if (state !== 'scan' && state !== 'scanAsk') return;
  if (scanned.length) { say(`Room scan: ${describeSurfaces(scanned)}`); go('how'); }
  else if (state === 'scan' && now - scanT0 > (captureAsked ? 60000 : 3000)) {
    if (planesGiven && canCapture && !captureAsked) go('scanAsk'); else { say('No room scan: made-up walls', false); go('how'); }
  }
}
function askCapture() {
  captureAsked = true; scanT0 = performance.now(); go('scan');
  renderer.xr.getSession().initiateRoomCapture().catch(() => { say('The headset did not scan', false); go('how'); });
}

/* ------------------------------------------------------------ the same place again

   The headset counts metres from an origin that can move when SAViS is closed and started again, or
   when the view is recentred. So an anchor, a spot the headset itself keeps track of, is put at the
   mic when it is touched. Where it turns up later says how the origin moved, and the points are
   moved to match. With no anchor after a restart, a room scan that lies exactly where it did shows
   that the origin has not moved. With neither, the points are asked for again: never guessed. */

let anchor = null, anchor0 = null, handle = null, anchorTurn = 0, wantAnchor = false, finding = null;

function markPlace() { forgetPlace(); wantAnchor = true; }
function forgetPlace() {
  anchorTurn++; wantAnchor = false; finding = null;
  const x = renderer.xr.getSession(), old = handle;
  if (anchor) { try { anchor.delete(); } catch (e) { /* its session is over */ } }
  if (old && x && x.deletePersistentAnchor) x.deletePersistentAnchor(old).catch(() => {});   // the headset keeps only a few
  anchor = null; anchor0 = null; handle = null;
}
function findPlace(why, room = null) { finding = { t0: performance.now(), why, room, placed: false }; pinch = null; go('back'); }

function placeStep(frame, now) {
  if (!frame) return;
  const ref = renderer.xr.getReferenceSpace();
  if (wantAnchor && points.mic && frame.createAnchor) {
    wantAnchor = false; const turn = anchorTurn, [x, y, z] = points.mic;
    frame.createAnchor(new XRRigidTransform({ x, y, z }), ref).then((a) => {
      if (turn !== anchorTurn) { a.delete(); return null; }
      anchor = a;
      return a.requestPersistentHandle ? a.requestPersistentHandle().then((h) => { if (turn === anchorTurn) handle = h; }) : null;
    }).catch((e) => console.warn(`No anchor: ${e.message}`));
  }
  const pose = anchor ? frame.getPose(anchor.anchorSpace, ref) : null, at = pose && new THREE.Matrix4().fromArray(pose.transform.matrix);
  if (!finding) { if (at && !anchor0) anchor0 = at; return; }
  const since = now - finding.t0;
  if (at && anchor0 && since > 500) {
    const moved = at.clone().multiply(anchor0.clone().invert()), to = V(points.mic).applyMatrix4(moved);
    if (!finding.placed || to.distanceTo(V(points.mic)) > 0.01) {
      for (const k of Object.keys(points)) points[k] = A(V(points[k]).applyMatrix4(moved));
      anchor0 = at; found();
    }
  } else if (!finding.placed && since > 2000 && finding.room && scanned.length && sameRoom(finding.room, scanned)) { const f = finding; markPlace(); finding = f; found(); }
  const hopeless = !finding.room && !handle && !(anchor && anchor0);
  if (!finding.placed && (hopeless || since > 8000)) {
    const why = finding.why; newPoints(true);
    message = `${why} The headset could not find the same place, so take the points again. Your recordings are kept.`; tone(false);
  } else if (finding.placed && since > finding.placed + 3000) finding = null;      // it can settle a little after it is found
}
function found() {
  if (ready()) rebuild();
  if (!finding.placed) { finding.placed = performance.now() - finding.t0; go(resume || 'view'); resume = null; say('Same place found'); tone(true); }
}

/* ------------------------------------------------------------ frames */

function frame(time, xrFrame) {
  try {
    const now = performance.now(), dt = Math.min(0.1, (now - lastFrame) / 1000 || 0.016); lastFrame = now;
    keepPolling(now);
    if (renderer.xr.isPresenting) {
      readRoom(xrFrame, now); scanStep(now); placeStep(xrFrame, now);
      const touching = TOUCH.includes(state), p = touching && !closing && listening() ? probePoint() : null;
      probeDot.visible = !!p;
      if (p) {
        probeDot.position.copy(p); probeBuf.push({ t: now, p: A(p) });
        while (now - probeBuf[0].t > 1300) probeBuf.shift();
        const s = stablePoint(probeBuf, now, { skip: 0, maxAge: 300, window: stillWindow() });
        probeDot.material.color.setHex(s && s.still ? 0x35d07f : 0x4aa8ff);
      } else probeBuf.length = 0;
      updateHover(); placePanel(dt);
      if (pinch) {
        const next = resized(pinch.size, pinch.gap, gap());
        size += (next - size) * (1 - Math.exp(-dt * 18));                  // takes the shake out of the hands
        panelDirty = true;
      }
    }
    world.visible = !(finding && !finding.placed);              // not drawn while it might be in the wrong place
    if (hog) hog.scale.setScalar(size);
    stepReplay(now);
    if (flash && now > flash.until) { flash = null; panelDirty = true; }
    if (panelDirty) { panelDirty = false; drawPanel(); }
    renderer.render(scene, camera);
  } catch (e) { fail(e); }
}

async function start() {
  try {
    init();
    if (BEEP && !audio) audio = new AudioContext();
    const session = await navigator.xr.requestSession('immersive-ar', { requiredFeatures: ['local-floor'], optionalFeatures: ['hand-tracking', 'plane-detection', 'anchors'] });
    renderer.xr.setReferenceSpaceType('local-floor');
    await renderer.xr.setSession(session);
    planesGiven = session.enabledFeatures ? Array.from(session.enabledFeatures).includes('plane-detection') : true;
    canCapture = typeof session.initiateRoomCapture === 'function';
    renderer.domElement.style.display = '';
    const room = finding && !finding.placed && finding.room ? finding.room : scanned, again = !!points.mic && resume && resume !== 'mic';
    captureAsked = false; closing = false; hushUntil = 0; scanned = []; panelPlaced = false; scanT0 = performance.now(); dropPinches();
    if (again) {
      findPlace('SAViS was closed.', room.length ? room : null);
      if (handle && session.restorePersistentAnchor) { const turn = anchorTurn; session.restorePersistentAnchor(handle).then((a) => { if (turn === anchorTurn) anchor = a; }).catch((e) => console.warn(`Anchor not found: ${e.message}`)); }
    } else {
      newPoints(); go('scan');
      for (const old of session.persistentAnchors || []) session.deletePersistentAnchor(old).catch(() => {});   // left by a page that was shut
    }
    renderer.xr.getReferenceSpace().addEventListener('reset', () => {
      if (!points.mic) return;
      if (state !== 'back') resume = state;
      findPlace('The view was recentred.', finding && !finding.placed ? finding.room : null);
    });
    session.addEventListener('visibilitychange', () => { dropPinches(); pollServer(); if (session.visibilityState === 'visible') hushUntil = performance.now() + 600; });
    session.addEventListener('end', () => {
      renderer.setAnimationLoop(null);
      if (state !== 'back') resume = state;
      renderer.domElement.style.display = 'none';          // it lies over the page, and Start is under it
      state = 'idle'; dropPinches(); closing = false; anchor = null; wantAnchor = false;
      $('start').textContent = points.mic ? 'Carry on' : 'Start see-through';
      status(points.mic ? 'SAViS is closed. Your points and recordings are kept while this page stays open. Start the headset\u2019s video now if you want one, then press Carry on.' : 'SAViS is closed. Press Start to go again.');
    });
    renderer.setAnimationLoop(frame);
    status('Running in the headset.');
  } catch (e) { fail(e); }
}

/* this screen, no headset: a made-up room, mouse in place of hands */
async function preview() {
  document.body.classList.add('sim'); init(); await loadTakes().catch(() => {});
  scene.background = new THREE.Color(0x1c2128);
  scanned = boxRoom([-2.5, 0, -2], [2.5, 2.6, 2]);
  points = { mic: [0.7, 1.25, 0.6], left: [-1.3, 1.2, 0.9], right: [-1.1, 1.2, -1.2] };
  camera.add(panel); scene.add(camera); panel.position.set(0.56, -0.12, -1.05); panel.rotation.y = -0.25;
  let az = 0.5, el = 0.32, drag = null; const dom = renderer.domElement;
  const aim = () => { camera.position.set(0.3 + 4.4 * Math.sin(az) * Math.cos(el), 1.1 + 4.4 * Math.sin(el), 4.4 * Math.cos(az) * Math.cos(el)); camera.lookAt(0.4, 1.0, 0); camera.updateMatrixWorld(true); };
  const at = (e) => { ray.setFromCamera(new THREE.Vector2(e.clientX / window.innerWidth * 2 - 1, 1 - e.clientY / window.innerHeight * 2), camera); const h = buttonAt(ray.ray.origin.clone(), ray.ray.direction.clone()); return h && h.button; };
  dom.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, button: at(e) }; });
  window.addEventListener('pointermove', (e) => {
    if (drag && !drag.button) { az -= (e.clientX - drag.x) * 0.005; el = Math.max(-0.2, Math.min(1.4, el + (e.clientY - drag.y) * 0.005)); drag.x = e.clientX; drag.y = e.clientY; aim(); return; }
    const b = at(e); if ((b && b.id) !== (hover[0] && hover[0].id)) { hover[0] = b; panelDirty = true; }
  });
  window.addEventListener('pointerup', (e) => { if (drag && drag.button) { drag.button.act(); panelDirty = true; } drag = null; });
  dom.addEventListener('wheel', (e) => { size = resized(size, 1, Math.exp(-e.deltaY * 0.001)); panelDirty = true; }, { passive: true });
  if (takes.length) { solo = !!takes[0].data.solo; current = takes[0].data.set; side = takes[0].data.speaker; }
  aim(); rebuild(); pollServer(); go('view'); if (reg) startReplay(); renderer.setAnimationLoop(frame);
}

/* for the tests */
window.__savis = {
  get state() { return state; }, get size() { return size; }, get matches() { return matches; }, get take() { return take; }, get reg() { return reg; },
  get message() { return message; }, get settings() { return settings; }, get server() { return server; }, get scanned() { return scanned.length; }, get viewMode() { return viewMode; },
  get replaying() { return !!replay; }, get points() { return points; }, get hover() { return hover.map((b) => b && b.id); }, get takes() { return takes.length; }, get place() { return place; }, get whyNot() { return whyNot(); }, get closing() { return closing; }, get handle() { return handle; }, get side() { return side; }, get out() { return out; }, get flash() { return flash && flash.text; },
  // where a button is in the world, so a test can point a hand at it
  button(id) { const b = buttons.find((x) => x.id === id); if (!b) return null; panel.updateMatrixWorld(true); return A(panel.localToWorld(new THREE.Vector3(((b.x + b.w / 2) / 1024 - 0.5) * 0.46, (0.5 - (b.y + b.h / 2) / 900) * 0.46 * 900 / 1024, 0))); },
};

(async function boot() {
  $('version').textContent = `Page ${VERSION}.`;
  if (!SIM) pollServer();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pollServer(); });
  if (SIM) { await preview(); return; }
  if (navigator.xr && await navigator.xr.isSessionSupported('immersive-ar').catch(() => false)) {
    $('start').disabled = false; $('start').onclick = start; status('Ready.');
  } else status('This browser has no see-through mode. Open this page in the Meta Quest browser, over https.', true);
}());
