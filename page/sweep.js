/*
 * SAViS: the sweep's settings, as the headset offers them. The same settings as ESGE
 * (Little-Noizes/esge_sweep), except bit depth and channels, which do not matter when the laptop
 * plays the sweep itself. The server checks every value again (server/savis_server.py).
 */
export const DEFAULTS = { f1: 20, f2: 20000, duration: 15, amplitude: 0.5, fadeOutMs: 10, tailS: 2, fs: 48000 };
const hz = (v) => (v >= 1000 ? `${+(v / 1000).toFixed(2)} kHz` : `${v} Hz`);
export const ROWS = [
  { key: 'f1', name: 'From', steps: [20, 30, 50, 80, 100, 150, 200, 300, 500], show: hz },
  { key: 'f2', name: 'To', steps: [1000, 2000, 4000, 8000, 10000, 12500, 16000, 20000, 40000], show: hz },
  { key: 'duration', name: 'Duration', steps: [1, 2, 3, 5, 8, 10, 15, 20, 30, 60], show: (v) => `${v} s` },
  { key: 'amplitude', name: 'Level', steps: [0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1], show: (v) => `${v} (${(20 * Math.log10(v)).toFixed(0)} dBFS)` },
  { key: 'fadeOutMs', name: 'Fade-out', steps: [0, 5, 10, 20, 50, 100], show: (v) => `${v} ms` },
  { key: 'tailS', name: 'Silence after', steps: [1, 2, 3, 5, 10], show: (v) => `${v} s` },
  { key: 'fs', name: 'Sample rate', steps: [44100, 48000, 96000], show: (v) => `${v / 1000} kHz` },
];

/** One press of - or +: the next value in that row's list. Returns new settings. */
export function change(settings, key, dir) {
  const { steps } = ROWS.find((r) => r.key === key), v = settings[key];
  const next = dir > 0 ? steps.find((s) => s > v) : [...steps].reverse().find((s) => s < v);
  const out = { ...settings, [key]: next === undefined ? v : next };
  if (out.f2 > out.fs / 2) {                         // no sound above half the sample rate
    if (key === 'f2') out.fs = 96000;
    else out.f2 = [...ROWS[1].steps].reverse().find((s) => s <= out.fs / 2);
  }
  return out;
}

/** What is worth saying about these settings, or ''. */
export function advice(s) {
  if (s.f1 > 200 || s.f2 < 4000) return 'The hedgehog uses 200 Hz to 4 kHz. This sweep leaves part of that out.';
  if (s.duration < 3) return 'A short sweep stands less clear of the background noise.';
  return '';
}
/** Which loudspeaker plays. `all` is one after another, in one go, so it is one recording. */
export const OUTS = [{ key: 'left', name: 'Left' }, { key: 'right', name: 'Right' }, { key: 'both', name: 'Both' }, { key: 'all', name: 'Left, right, both' }];
export const totalSeconds = (s) => s.duration + s.tailS;
