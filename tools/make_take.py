#!/usr/bin/env python3
"""
SAViS: turn one loudspeaker's recording into a take the headset page can draw.

    python tools/make_take.py "..._(ACN-SN3D-3)_IR.wav"
        an ambisonic impulse response (ACN, SN3D, first order or higher)

    python tools/make_take.py take.wav --inverse ESGE_InverseFilter_....wav
        an ambisonic recording of an ESGE sweep, with the inverse filter ESGE made for it

The take is written to page/takes and the page offers it first. The impulse response itself is
not copied.

Method: direction of arrival is the active intensity of the first order channels (W times X, Y, Z)
over a short window, as in the B-format form of the Spatial Decomposition Method (Tervo, Patynen,
Kuusinen and Lokki, JAES 61(1/2), 2013). The direct sound's direction uses 200 to 1000 Hz, where the
ZM-1 is small against the wavelength. The spikes and arrivals use 200 to 4000 Hz, so that events a
millisecond or two apart stay separate. Two that arrive closer than that merge into one direction.
Checked on simulated rooms (tests/test_make_take.py).

Levels are relative to the direct sound. Nothing here is calibrated.
"""
import argparse
import json
import os
import re
import time
import sys
import datetime

import numpy as np
import soundfile as sf
from scipy.ndimage import maximum_filter1d
from scipy.signal import butter, fftconvolve, find_peaks, sosfiltfilt

HERE = os.path.dirname(os.path.abspath(__file__))
ARRIVAL_DB = -25.0        # quieter events stay spikes and are not tied to a surface
TAKES = os.path.join(os.path.dirname(HERE), "page", "takes")
DOA_BAND = (200.0, 1000.0)
LAYER_BAND = (200.0, 4000.0)


def bandpass(x, fs, band):
    return sosfiltfilt(butter(4, band, btype="bandpass", fs=fs, output="sos"), x, axis=0)


def smooth(x, n):
    w = np.hanning(n + 2)[1:-1]
    return np.apply_along_axis(lambda c: np.convolve(c, w / w.sum(), mode="same"), 0, x)


def field(b, fs, window_ms):
    """Intensity towards the source (x front, y left, z up) and energy, smoothed. b = W, Y, Z, X."""
    n = max(3, int(round(window_ms * 1e-3 * fs)))
    w, xyz = b[:, 0], b[:, [3, 1, 2]]
    both = smooth(np.column_stack([w[:, None] * xyz, 0.5 * (w ** 2 + (xyz ** 2).sum(1))]), n)
    return both[:, :3], both[:, 3]


def angles(v):
    return (np.degrees(np.arctan2(v[..., 1], v[..., 0])),
            np.degrees(np.arctan2(v[..., 2], np.hypot(v[..., 0], v[..., 1]))))


def analyse(ir, fs, t_end_ms=200.0, floor_db=-45.0, window_ms=1.0, max_spikes=1500, sweep_band=None):
    """ir: samples x channels (ACN, SN3D). Returns the parts of a take that come from the sound.
    sweep_band: the sweep's range in Hz. The bands are cut to it, since there is no sound outside."""
    lo, hi = sweep_band or (0.0, fs / 2)
    doa_band, layer_band = [(max(a, lo), min(z, hi, 0.45 * fs)) for a, z in (DOA_BAND, LAYER_BAND)]
    if doa_band[1] < 1.5 * doa_band[0]:
        raise ValueError("the sweep does not cover enough of 200 to 1000 Hz, which gives the direction of the direct sound")
    if ir.ndim != 2 or ir.shape[1] < 4:
        raise ValueError("needs at least 4 channels: W, Y, Z, X (ACN order)")
    b = np.asarray(ir[:, :4], dtype=float)
    # keep what is needed round the loudest moment: an impulse response file can be minutes long
    peak = int(np.argmax(np.abs(b[:, 0])))
    a, z = max(0, peak - int(0.1 * fs)), min(len(b), peak + int((t_end_ms / 1000 + 0.2) * fs))
    b = b[a:z]

    wide = bandpass(b, fs, layer_band)
    vec, en = field(wide, fs, window_ms)
    if not en.max() > 0:
        raise ValueError("the file is silent between 200 and 4000 Hz")
    # the direct sound: the first peak within 10 dB of the loudest. Not simply the loudest:
    # far from the loudspeaker a floor reflection can beat the direct sound
    tops, _ = find_peaks(en, height=en.max() * 0.1)
    i0 = int(tops[0]) if len(tops) else int(np.argmax(en))

    # its direction, in the lower band
    dvec, den = field(bandpass(b, fs, doa_band), fs, 4.0)
    az, el = angles(dvec[i0])
    direct = {"az": round(float(az), 2), "el": round(float(el), 2),
              "coherence": round(float(np.linalg.norm(dvec[i0]) / den[i0]), 3)}

    db = 10 * np.log10(np.maximum(en, 1e-30) / en[i0])
    azs, els = angles(vec)
    coh = np.linalg.norm(vec, axis=1) / np.maximum(en, 1e-30)
    ms = (np.arange(len(en)) - i0) / fs * 1000

    step = max(1, int(round(0.00025 * fs)))
    pick = np.arange(i0, len(en), step)
    pick = pick[(ms[pick] <= t_end_ms) & (db[pick] > floor_db)]
    if len(pick) > max_spikes:
        pick = np.sort(pick[np.argsort(db[pick])[-max_spikes:]])
    spikes = [[round(float(ms[i]), 3), round(float(azs[i]), 1), round(float(els[i]), 1), round(float(db[i]), 1)] for i in pick]

    peaks, _ = find_peaks(db, prominence=3.0, distance=max(1, int(0.0007 * fs)))
    peaks = [i for i in peaks if i > i0 and ms[i] <= t_end_ms and db[i] > ARRIVAL_DB and coh[i] >= 0.5]
    arrivals = [{"t": 0.0, "az": direct["az"], "el": direct["el"], "db": 0.0, "coherence": direct["coherence"]}]
    arrivals += [{"t": round(float(ms[i]), 3), "az": round(float(azs[i]), 1), "el": round(float(els[i]), 1),
                  "db": round(float(db[i]), 1), "coherence": round(float(coh[i]), 3)} for i in peaks]
    return {"bandHz": [round(f) for f in layer_band], "floorDb": floor_db, "direct": direct, "spikes": spikes, "arrivals": arrivals}


def read_wav(path):
    """The first four channels only, read in pieces: third order files have 16 and can be very large."""
    with sf.SoundFile(path) as f:
        if f.channels < 4:
            raise ValueError(f"it has {f.channels} channel(s). An ambisonic file (ACN, SN3D) has 4 or more")
        if f.channels == 19:
            raise ValueError("it looks like a raw ZM-1 take (19 capsules). Convert it to ambisonics (ACN, SN3D) first")
        return np.concatenate([x[:, :4].copy() for x in f.blocks(1 << 18, dtype="float64", always_2d=True)]), f.samplerate


def deconvolve(rec, inv):
    return np.column_stack([fftconvolve(rec[:, k], inv) for k in range(rec.shape[1])])


def loudness(ir, fs, sweep_band=None):
    """Energy of W in 1 ms blocks, in the band that is used."""
    lo, hi = sweep_band or LAYER_BAND
    w = bandpass(ir[:, 0], fs, (max(lo, LAYER_BAND[0]), min(hi, LAYER_BAND[1], 0.45 * fs)))
    n = fs // 1000
    return (w[:len(w) // n * n].reshape(-1, n) ** 2).sum(1)


def check_is_sweep(ir, fs, sweep_band=None):
    """Taking out the right sweep leaves one short event. The wrong sweep, or none, leaves a smear.
    The limit is low enough for an echoing room, so a sweep with nearly the same settings can still pass."""
    e = loudness(ir, fs, sweep_band)
    i = int(np.argmax(e))
    near = e[max(0, i - 1000):i + 1000]
    if not e[i] > 0 or 10 * np.log10(e[i] / near.mean()) < 18:
        raise ValueError("this does not sound like the last sweep SAViS played. Play the sweep from SAViS while Reaper records, then save that recording")


def split_sweeps(ir, fs, period_s, sides, sweep_band=None):
    """One recording of several sweeps, one after another: the piece that belongs to each.
    They are period_s apart. Finds the start that puts an event in every place. Returns {side: piece or None}."""
    e = loudness(ir, fs, sweep_band)
    floor, step, n = max(float(np.median(e)), e.max() * 1e-9), period_s * 1000, len(sides)
    pad = int(np.ceil(step)) * (n - 1)                         # so a recording that starts late or stops early still lines up
    x = np.pad(np.maximum(e, floor), (pad, pad), constant_values=floor)
    wide = np.log(maximum_filter1d(x, 31))                     # +/- 15 ms: the loudspeakers are not equally far away
    places = [int(round(k * step)) for k in range(n)]
    score = sum(wide[k:len(x) - places[-1] + k] for k in places)
    t = int(np.argmax(score))
    heard = [x[max(0, t + k - 20):t + k + 21].max() > max(100 * floor, 1e-4 * e.max()) for k in places]
    if not heard[0] or not heard[-1]:
        raise ValueError(f"only {sum(heard)} of the {n} sweeps could be heard. Start recording before the first and stop after the last, "
                         "and check that both loudspeakers are on")
    out = {}
    for side, k, ok in zip(sides, places, heard):
        a = int((t + k - pad - 60) * fs / 1000)
        out[side] = ir[max(0, a):a + int(0.6 * fs)] if ok else None
    return out


def make_take(name, ir, fs, t_end_ms=200.0, sweep_band=None, **about):
    """about: which loudspeaker ('left', 'right', 'both'), and the set of recordings it belongs to."""
    return {"format": "savis-take", "version": 1, "kind": "measured", "name": name, **about,
            "made": datetime.datetime.now().isoformat(timespec="seconds"), **analyse(ir, fs, t_end_ms, sweep_band=sweep_band)}


def put(path, text):
    """Writes a file in one go, so the headset never reads half of it."""
    with open(path + ".new", "w", encoding="utf-8") as f:
        f.write(text)
    for i in range(20):
        try:
            return os.replace(path + ".new", path)
        except PermissionError:                            # Windows: someone is reading it just now
            if i == 19:
                raise
            time.sleep(0.05)


def write_take(take, name, folder=TAKES):
    os.makedirs(folder, exist_ok=True)
    file = re.sub(r"[^A-Za-z0-9._-]+", "_", name).strip("._") + ".json"
    put(os.path.join(folder, file), json.dumps(take, separators=(",", ":"), allow_nan=False))
    index = os.path.join(folder, "index.json")
    try:
        with open(index, encoding="utf-8") as f:
            takes = json.load(f)["takes"]
    except (OSError, ValueError, KeyError):
        takes = []
    takes = [{"file": file, "name": name}] + [t for t in takes if t["file"] != file]
    put(index, json.dumps({"takes": takes}, indent=1))
    return os.path.join(folder, file)


def main():
    ap = argparse.ArgumentParser(description="One loudspeaker's recording to a SAViS take.")
    ap.add_argument("wav", help="ambisonic impulse response, or sweep recording with --inverse (ACN, SN3D)")
    ap.add_argument("--inverse", help="ESGE inverse filter, if the file is a recording of the sweep")
    ap.add_argument("--name", help="name shown on the page (default: the file name)")
    ap.add_argument("--speaker", choices=("left", "right", "both"), default="left", help="which loudspeaker was playing (default: left)")
    ap.add_argument("--t-end", type=float, default=200.0, help="milliseconds after the direct sound to keep")
    args = ap.parse_args()
    name = args.name or os.path.splitext(os.path.basename(args.wav))[0]
    try:
        ir, fs = read_wav(args.wav)
        if args.inverse:
            inv, fi = sf.read(args.inverse, always_2d=True, dtype="float64")
            if fi != fs:
                raise ValueError(f"sample rates differ: recording {fs} Hz, inverse filter {fi} Hz")
            ir = deconvolve(ir, inv[:, 0])
        take = make_take(name, ir, fs, args.t_end, speaker=args.speaker, set=name)
    except ValueError as e:
        raise SystemExit(f"{os.path.basename(args.wav)}: {e}.")
    out = write_take(take, name)
    d = take["direct"]
    print(f"Direct sound: azimuth {d['az']:+.1f}, elevation {d['el']:+.1f} degrees from the mic's red dot, coherence {d['coherence']:.3f}")
    if d["coherence"] < 0.9:
        print("  Coherence is low: check the channel order (ACN, SN3D) and that only one loudspeaker was playing.")
    print(f"{len(take['arrivals']) - 1} arrivals after it. The strongest:")
    for a in sorted(take["arrivals"][1:], key=lambda a: -a["db"])[:8]:
        print(f"  {a['t']:6.2f} ms  {a['db']:6.1f} dB  azimuth {a['az']:+7.1f}  elevation {a['el']:+6.1f}")
    print(f"Written: {out}")


if __name__ == "__main__":
    sys.exit(main())
