"""Simulated rooms with known answers: box room, mirror images, first order ACN/SN3D. No real recording."""
import os
import sys
import unittest

import numpy as np
from scipy.signal import fftconvolve

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools"))
from farina import add_tail_silence, exponential_sweep, inverse_filter  # noqa: E402
from make_take import analyse  # noqa: E402

FS, C = 48000, 343.0
ROOM, SPK, MIC = np.array([5.0, 4.0, 2.6]), np.array([1.8, 0.8, 1.2]), np.array([3.7, 0.8, 1.1])   # x, y, z up
# This layout keeps every first reflection at least 1.4 ms from the next. Two that arrive closer than
# the 1 ms window merge into one direction: with 0.3 ms between them the miss was 10.7 degrees.


def truth():
    """Direct sound and the six first reflections: name, seconds, amplitude, unit vector from the mic."""
    out = [("direct", SPK)]
    for k, n in enumerate("xyz"):
        for side in (0, 1):
            im = SPK.copy()
            im[k] = 2 * ROOM[k] * side - im[k]
            out.append((f"{n}{side}", im))
    return [(n, np.linalg.norm(p - MIC) / C, (1.0 if n == "direct" else 0.85) / np.linalg.norm(p - MIC),
             (p - MIC) / np.linalg.norm(p - MIC)) for n, p in out]


def simulate(noise=0.0):
    ir = np.zeros((FS, 4))
    f = np.fft.rfftfreq(FS, 1 / FS)
    for _, t, a, u in truth():
        pulse = np.fft.irfft(a * np.exp(-2j * np.pi * f * (t + 0.2)), FS)
        ir += pulse[:, None] * np.array([1, u[1], u[2], u[0]])          # ACN: W Y Z X
    return ir + noise * np.random.default_rng(1).standard_normal(ir.shape)


class Take(unittest.TestCase):
    def check(self, take, deg=10, ms=0.5):
        tr = truth()
        az, el = np.radians(take["direct"]["az"]), np.radians(take["direct"]["el"])
        d = np.array([np.cos(el) * np.cos(az), np.cos(el) * np.sin(az), np.sin(el)])
        self.assertLess(np.degrees(np.arccos(d @ tr[0][3])), 5)
        for name, t, _, u in tr[1:]:
            best = None
            for a in take["arrivals"][1:]:
                x, y = np.radians(a["az"]), np.radians(a["el"])
                v = np.array([np.cos(y) * np.cos(x), np.cos(y) * np.sin(x), np.sin(y)])
                miss = (np.degrees(np.arccos(np.clip(v @ u, -1, 1))), abs(a["t"] - (t - tr[0][1]) * 1000))
                if best is None or miss[0] / deg + miss[1] / ms < best[0] / deg + best[1] / ms:
                    best = miss
            print(f"    {name}: {best[0]:.1f} deg, {best[1]:.2f} ms")
            self.assertLess(best[0], deg, name)
            self.assertLess(best[1], ms, name)

    def test_impulse_response(self):
        self.check(analyse(simulate(), FS))

    def test_through_an_esge_sweep_with_noise(self):
        f1, f2, dur = 50, 20000, 3.0
        sweep = add_tail_silence(exponential_sweep(f1, f2, dur, FS, 0.5, 10), FS, 1.0)
        rec = np.column_stack([fftconvolve(sweep, c) for c in simulate().T])
        rec += 0.003 * np.random.default_rng(2).standard_normal(rec.shape)
        inv = inverse_filter(f1, f2, dur, FS, 10)
        self.check(analyse(np.column_stack([fftconvolve(c, inv) for c in rec.T]), FS))

    def test_too_few_channels(self):
        with self.assertRaises(ValueError):
            analyse(np.zeros((100, 2)), FS)


if __name__ == "__main__":
    unittest.main()
