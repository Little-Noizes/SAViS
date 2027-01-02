#!/usr/bin/env python3
"""
The whole chain with no headset, no loudspeaker and no mic: the real server, the page in Meta's
Quest 3 emulator (IWER) with a room scan and hands, the loudspeaker page, and a simulated recording
of the sweep in that same room.

    npm install && pip install -r requirements.txt playwright
    python tests/run_browser_tests.py [--shots DIR]

It proves the logic. It does not prove how the hands track or the picture lines up on a real headset.
"""
import argparse
import io
import http.client as http_client
import math
import os
import shutil
import sys
import tempfile
import time

import numpy as np
import soundfile as sf
from playwright.sync_api import sync_playwright
from scipy.signal import fftconvolve

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path[:0] = [os.path.join(ROOT, "server"), os.path.join(ROOT, "tools")]
import savis_server  # noqa: E402

MIC_TOP, SPK, RIGHT = [1.0, 1.15, 0.0], [-0.9, 1.2, 0.0], [-0.6, 1.2, -0.5]   # x right, y up, z towards the viewer
# SPK is the left loudspeaker. RIGHT's own reflections are not checked: some come too close together to part.
LO, HI = np.array([-2.7, 0.0, -0.8]), np.array([2.3, 2.6, 3.2])
FS, TURN = 48000, 73.0                                          # the mic's red dot is turned this far off the loudspeaker
bad = 0


def ok(cond, what, detail=""):
    global bad
    bad += not cond
    print(f"  {'PASS' if cond else 'FAIL'}  {what}  {detail}", flush=True)


def response(spk):
    """From one loudspeaker to the mic: direct and off six surfaces. ACN, SN3D, first order."""
    mic, spk = np.array(MIC_TOP) - [0, 0.05, 0], np.array(spk)
    images = [(spk, 1.0)]
    for k in range(3):
        for wall in (LO[k], HI[k]):
            im = spk.copy()
            im[k] = 2 * wall - im[k]
            images.append((im, 0.8))
    d = np.array(SPK) - mic                                     # the mic is turned by TURN from the LEFT loudspeaker
    f = np.array([d[0], 0, d[2]]) / math.hypot(d[0], d[2])
    a = -math.radians(TURN)                                     # the direct sound is at azimuth +TURN
    f = np.array([f[0] * math.cos(a) + f[2] * math.sin(a), 0, -f[0] * math.sin(a) + f[2] * math.cos(a)])
    left = np.cross([0, 1, 0], f)
    freq, ir = np.fft.rfftfreq(FS, 1 / FS), np.zeros((FS, 4))
    for p, g in images:
        v = p - mic
        r = np.linalg.norm(v)
        u = v / r
        ir += np.fft.irfft(g / r * np.exp(-2j * np.pi * freq * (r / 343 + 0.05)), FS)[:, None] * [1, u @ left, u[1], u @ f]
    return ir


def recording(s, wav):
    """What the ambisonic file would hold: the two channels SAViS really plays, each through its own loudspeaker."""
    x, fs = sf.read(io.BytesIO(wav), always_2d=True)
    assert fs == FS and x.shape[1] == 2
    y = sum(np.column_stack([fftconvolve(x[:, k], c) for c in response(p).T]) for k, p in enumerate((SPK, RIGHT)))
    y = np.vstack([np.zeros((FS, 4)), y])                       # Reaper was started a second early
    return 0.3 * y + 0.0005 * np.random.default_rng(3).standard_normal(y.shape)



FRAMES = """() => new Promise((r) => { const s = xrDevice.activeSession; let n = 3; const f = () => (n-- ? s.requestAnimationFrame(f) : r()); s ? f() : r(); setTimeout(r, 3000); })"""
ROOM_JS = """() => {
  xrDevice.installSEM(class { constructor() { this.trackedPlanes = new Set(); this.trackedMeshes = new Set(); this.environmentCanvas = document.createElement('canvas'); } render() {} });
  const h = Math.SQRT1_2, add = (label, pos, quat, hx, hz) => {
    const plane = new IWER.NativePlane(new IWER.XRRigidTransform({ x: pos[0], y: pos[1], z: pos[2] }, { x: quat[0], y: quat[1], z: quat[2], w: quat[3] }),
      [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]].map(([x, z]) => new DOMPointReadOnly(x, 0, z)), label);
    xrDevice.sem.trackedPlanes.add(plane);
  };
  add('floor', [-0.2, 0, 1.2], [0, 0, 0, 1], 2.5, 2); add('ceiling', [-0.2, 2.6, 1.2], [1, 0, 0, 0], 2.5, 2);
  add('wall', [-0.2, 1.3, -0.8], [h, 0, 0, h], 2.5, 1.3); add('wall', [-0.2, 1.3, 3.2], [-h, 0, 0, h], 2.5, 1.3);
  add('wall', [-2.7, 1.3, 1.2], [0, 0, -h, h], 1.3, 2); add('wall', [2.3, 1.3, 1.2], [0, 0, h, h], 1.3, 2);
  add('table', [0.3, 0.7, 2.5], [0, 0, 0, 1], 0.6, 0.4);
}"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--shots", default=os.path.join(HERE, "out"))
    shots = ap.parse_args().shots
    os.makedirs(shots, exist_ok=True)
    tmp = tempfile.mkdtemp()
    page_dir, rec = os.path.join(tmp, "page"), os.path.join(tmp, "recordings")
    shutil.copytree(os.path.join(ROOT, "page"), page_dir, ignore=shutil.ignore_patterns("takes"))
    os.makedirs(os.path.join(page_dir, "takes"))
    app, secure, plain = savis_server.start(page_dir, rec, os.path.join(tmp, "cert"), 0, 0, "127.0.0.1")
    https, http = (f"{p}://127.0.0.1:{s.server_address[1]}" for p, s in (("https", secure), ("http", plain)))
    iwer = open(os.path.join(ROOT, "node_modules", "iwer", "build", "iwer.min.js"), encoding="utf-8").read()

    lan = savis_server.local_addresses()
    if lan:                                                     # another machine's view: plain http only forwards to https
        _, _, pl = savis_server.start(page_dir, os.path.join(tmp, "other"), os.path.join(tmp, "cert"), 0, 0, "0.0.0.0")
        c = http_client.HTTPConnection(lan[0], pl.server_address[1], timeout=5)
        c.request("GET", "/state")
        r = c.getresponse()
        ok(r.status == 302 and r.getheader("Location").startswith(f"https://{lan[0]}:"), "plain http from the network forwards to https", str(r.getheader("Location")))
        c = http_client.HTTPConnection("127.0.0.1", pl.server_address[1], timeout=5)
        c.request("POST", "/sweep", "{}", {"Content-Type": "application/json", "Origin": "http://elsewhere.example"})
        ok(c.getresponse().status == 403, "another web site cannot start a sweep")

    s0 = dict(savis_server.DEFAULTS, duration=1, tailS=1)
    for out, heard in (("left", [1, 0]), ("right", [0, 1]), ("both", [1, 1])):
        x, _ = sf.read(io.BytesIO(savis_server.sweep_wav(s0, [out])))
        ok([int(np.abs(x[:, k]).max() > 0.4) for k in (0, 1)] == heard and x[np.abs(x) > 0].size > 0, f"{out}: sweep only in the right channels")
    three = savis_server.side_in_name
    ok((three("Room L 01"), three("take_right"), three("left right"), three("Hall")) == ("left", "right", None, None), "file names that say which loudspeaker")

    with sync_playwright() as p:
        kw = {"executable_path": os.environ["CHROME"]} if os.environ.get("CHROME") else {}
        b = p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--autoplay-policy=no-user-gesture-required"], **kw)
        ctx = b.new_context(ignore_https_errors=True, viewport={"width": 900, "height": 700})
        pg = ctx.new_page()
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.on("console", lambda m: errors.append(m.text) if m.type == "error" and "404" not in m.text and "400" not in m.text else None)   # 400: the refused sweep below
        pg.add_init_script(iwer + """
          window.xrDevice = new IWER.XRDevice(IWER.metaQuest3); xrDevice.installRuntime({ forceInstall: true });
          xrDevice.position.set(0.2, 1.6, 1.4);""")
        pg.goto(https)
        ev = pg.evaluate
        until = lambda js, ms=8000: pg.wait_for_function(js, timeout=ms)
        until("!document.getElementById('start').disabled")
        ev(ROOM_JS)
        ev("xrDevice.primaryInputMode = 'hand'")
        pg.click("#start")

        def pinch(hand, ms=120):
            for v in (1, 0):
                ev(f"xrDevice.hands.{hand}.updatePinchValue({v})"); pg.wait_for_timeout(ms)
                ev(FRAMES)                                      # this machine can draw slower than a quick pinch

        def finger_to(target):
            """Puts the right index fingertip on a point: moves the hand by what is missing, twice."""
            for _ in range(3):
                at = ev("""() => new Promise((r) => { const s = xrDevice.activeSession; s.requestAnimationFrame(async (t, f) => {
                  const ref = await s.requestReferenceSpace('local-floor'); s.requestAnimationFrame((t2, f2) => {
                    const i = [...s.inputSources].find((x) => x.handedness === 'right'), j = f2.getJointPose(i.hand.get('index-finger-tip'), ref).transform.position;
                    const h = xrDevice.hands.right.position; r([j.x, j.y, j.z, h.x, h.y, h.z]); }); }); })""")
                new = [at[3 + k] + target[k] - at[k] for k in range(3)]
                ev(f"xrDevice.hands.right.position.set({new[0]}, {new[1]}, {new[2]})")
                pg.wait_for_timeout(120)
            pg.wait_for_timeout(700)

        def press(button, hand="right"):
            """Points a hand at a button on the panel and pinches."""
            until(f"__savis.button('{button}') !== null")
            for _ in range(4):                                  # the panel may still be on its way to where it stays
                aim(button, hand)
                if button in ev("__savis.hover"):
                    break
            else:
                print("    not under the hand:", button, ev("[__savis.state, __savis.hover, __savis.message]"))
            pinch(hand)

        def aim(button, hand):
            x, y, z = ev(f"__savis.button('{button}')")
            hx, hy, hz = 0.35, 1.1, 1.2
            d = np.array([x - hx, y - hy, z - hz])
            d /= np.linalg.norm(d)
            q = np.array([d[1], -d[0], 0, 1 - d[2]])            # turns -z onto d
            q /= np.linalg.norm(q)
            ev(f"xrDevice.hands.{hand}.position.set({hx},{hy},{hz}); xrDevice.hands.{hand}.quaternion.set({q[0]},{q[1]},{q[2]},{q[3]})")
            pg.wait_for_timeout(250)

        print("Points")
        until("__savis.state === 'how'")
        press("two")
        until("__savis.state === 'mic'")
        ok(ev("__savis.scanned") == 6, "room scan used, table left out", f"{ev('__savis.scanned')} surfaces")
        ev("window.w = setInterval(() => xrDevice.hands.right.position.set(0.5 + 0.3 * Math.random(), 1, 0), 20)")
        pg.wait_for_timeout(1500); pinch("left")
        ok(ev("__savis.state") == "mic", "a moving finger is refused", str(ev("__savis.flash")))
        ev("clearInterval(w)")
        finger_to(MIC_TOP); pinch("left")
        ok(ev("__savis.state") == "left", "mic taken")
        finger_to(SPK); pinch("left")
        ok(ev("__savis.state") == "right", "left loudspeaker taken")
        pinch("left")
        ok(ev("__savis.state") == "right", "the same loudspeaker twice is refused", str(ev("__savis.flash")))
        finger_to(RIGHT); pinch("left")
        ok(ev("__savis.state") == "view", "right loudspeaker taken", str(ev("__savis.message")))
        got = ev("[__savis.points.mic, __savis.points.left, __savis.points.right]")
        miss = max(np.linalg.norm(np.subtract(a, b)) for a, b in zip(got, (MIC_TOP, SPK, RIGHT)))
        ok(miss < 0.005, "all points where the finger was", f"{miss * 1000:.1f} mm")
        ok(ev("__savis.take") is None and ev("__savis.reg") is None, "nothing measured, so no spikes")
        ev("xrDevice.hands.left.position.set(-3,0,3); xrDevice.hands.right.position.set(-3,0,3)"); pg.wait_for_timeout(400)
        pg.screenshot(path=os.path.join(shots, "0-nothing-measured.png"))
        press("estimate")
        ok(ev("__savis.take.kind") == "modelled" and len(ev("__savis.matches")) == 6, "modelled take, six surfaces")
        pg.wait_for_timeout(900)
        pg.screenshot(path=os.path.join(shots, "1-slow-motion.png"))
        until("!__savis.replaying", 20000)
        ok(True, "slow motion ends")

        print("Size")
        ev("xrDevice.hands.left.quaternion.set(0,0,0,1); xrDevice.hands.right.quaternion.set(0.7,0,0,0.7)")
        ev("xrDevice.hands.left.quaternion.set(0.7,0,0,0.7)")
        def hands(half):
            ev(f"xrDevice.hands.left.position.set({0.2 - half},1.2,1.0); xrDevice.hands.right.position.set({0.2 + half},1.2,1.0)")
        hands(0.15); pg.wait_for_timeout(200)
        s0 = ev("__savis.size")
        ev("xrDevice.hands.left.updatePinchValue(1)"); pg.wait_for_timeout(90)
        ev("xrDevice.hands.right.updatePinchValue(1)"); pg.wait_for_timeout(150)
        for h in np.linspace(0.15, 0.30, 8):
            hands(h); pg.wait_for_timeout(40)
        pg.wait_for_timeout(900)
        s1 = ev("__savis.size")
        ok(1.6 < s1 / s0 < 2.4, "both hands pinched, twice as far apart: about twice as big", f"{s0:.2f} to {s1:.2f} m")
        hands(0.10); pg.wait_for_timeout(900)
        s2 = ev("__savis.size")
        ok(s2 < s0, "hands together: smaller", f"{s2:.2f} m")
        ev("xrDevice.hands.left.updatePinchValue(0)"); pg.wait_for_timeout(100)
        hands(0.3); pg.wait_for_timeout(300)
        ev("xrDevice.hands.right.updatePinchValue(0)"); pg.wait_for_timeout(150)
        ok(abs(ev("__savis.size") - s2) < 0.01 and ev("__savis.state") == "view", "letting go keeps the size and presses nothing")

        print("Buttons")
        press("view")
        ok(ev("__savis.viewMode") == 1, "point and pinch: spikes to body")
        press("view", "left")
        ok(ev("__savis.viewMode") == 2, "the left hand can press too")

        print("Sweep")
        press("measure")
        ok(ev("__savis.state") == "sweep", "sweep settings open")
        for key, n in (("duration", 4), ("tailS", 1)):
            for _ in range(n):
                press(f"{key}-1")
        press("amplitude1"); press("f11")
        s = ev("__savis.settings")
        ok((s["duration"], s["tailS"], s["amplitude"], s["f1"]) == (3, 1, 0.6, 30), "duration, silence, level and start frequency set by hand", str(s))
        press("play"); pg.wait_for_timeout(500)
        ok("loudspeaker page" in ev("__savis.message"), "says so when the laptop is not ready", ev("__savis.message"))
        pg.screenshot(path=os.path.join(shots, "2-sweep.png"))
        sp = ctx.new_page(); sp.on("pageerror", lambda e: errors.append("speaker: " + str(e)))
        sp.goto(http + "/speaker.html"); sp.click("#ready"); sp.wait_for_timeout(900)
        pg.bring_to_front()
        press("play")
        until("__savis.server && __savis.server.play.phase === 'playing'", 15000)
        t0 = time.time()
        steps = []
        while time.time() - t0 < 20 and ev("__savis.server.play.phase") != "done":
            st = ev("__savis.server.play.step")
            if st and (not steps or steps[-1] != st):
                steps.append(st)
            pg.wait_for_timeout(200)
        played = app.wav
        ok(10.5 < time.time() - t0 < 15, "left, right, both played one after another", f"{time.time() - t0:.1f} s of 12")
        ok(steps == ["left", "right", "both"], "the headset can say which is playing", str(steps))
        ok(app.sweep == s, "with the settings chosen in the headset")
        pg.wait_for_timeout(700); pg.screenshot(path=os.path.join(shots, "2-sweep.png"))
        press("out-left"); ok(ev("__savis.out") == "left", "left alone can be chosen")
        press("play"); until("['asked','countdown'].includes(__savis.server.play.phase)", 5000)
        press("stop"); until("__savis.server.play.phase === 'stopped'", 5000)
        sp.wait_for_timeout(2500)
        ok(app.play["phase"] == "stopped", "Stop works from the headset")

        ok(app.play["out"] == "left" and app.runs[-1]["out"] == "all", "and is what the laptop was asked for. Stopped, it does not count as played")

        print("Recording")
        # the headset is taken off: the request under way never gets an answer (this stopped 0.3.0 for good)
        dead = []
        pg.route("**/state", lambda r: dead.append(1) if not dead else r.continue_())
        pg.wait_for_timeout(1500)
        sf.write(os.path.join(rec, "simulated_(ACN-SN3D-1).wav"), recording(s, played), FS, subtype="PCM_24")
        until("__savis.take && __savis.take.kind === 'measured'", 30000)
        ok(len(dead) == 1, "a recording shows by itself, even after a request that was never answered")
        pg.unroute("**/state")
        m = ev("__savis.matches")
        az = ev("__savis.take.direct.az")
        ok(abs(az - TURN) < 3, "direct sound found, with the mic turned away from the loudspeaker", f"{az:.1f} of {TURN:.0f} degrees")
        ok(sorted(x["label"] for x in m) == ["ceiling", "floor"] + ["wall"] * 4, "every surface gets its own reflection",
           ", ".join(f"{x['label']} {x['missDeg']:.1f} deg {x['missMs']:+.2f} ms" for x in m))
        ok(ev("__savis.side") == "left" and ev("__savis.reg.solved.apart") < 3, "left first; left and right agree on where the mic faces", f"{ev('__savis.reg.solved.apart'):.1f} deg apart")
        press("right")
        ok(ev("__savis.side") == "right" and ev("__savis.take.speaker") == "right" and np.allclose(ev("__savis.reg.speaker"), RIGHT, atol=0.01), "right recording goes with the right loudspeaker")
        until("!__savis.replaying", 20000); pg.screenshot(path=os.path.join(shots, "4-right.png"))
        press("both")
        ok(ev("__savis.take.speaker") == "both" and ev("__savis.matches.length") == 0, "both: shown, with nothing tied to a surface")
        until("!__savis.replaying", 20000); pg.screenshot(path=os.path.join(shots, "5-both.png"))
        press("left")
        until("!__savis.replaying", 20000)
        ev("xrDevice.hands.left.position.set(-3,0,3); xrDevice.hands.right.position.set(-3,0,3)"); pg.wait_for_timeout(500)
        pg.screenshot(path=os.path.join(shots, "3-measured.png"))
        sf.write(os.path.join(rec, "stereo.wav"), np.zeros((1000, 2)), FS)
        until("__savis.server.recording.phase === 'failed'", 10000)
        ok("2 channel" in app.recording["note"], "a file that is not ambisonic is refused with the reason", app.recording["note"])

        press("points"); until("__savis.state === 'how'"); press("two")
        for at in (MIC_TOP, SPK, RIGHT):
            finger_to(at); pinch("left")
        ok(ev("__savis.state") == "view" and ev("__savis.take") is None, "new points: an old recording does not show by itself")
        press("take")
        ok(ev("__savis.take.kind") == "measured", "Saved brings it back")
        print("Close and carry on")
        def near(want):
            got = ev("['mic','left','right'].map((k) => __savis.points[k])")
            return max(np.linalg.norm(np.subtract(a, b)) for a, b in zip(got, want)) < 0.005
        def close():
            press("close"); press("close-yes"); until("__savis.state === 'idle'")
        def carry_on():
            pg.wait_for_timeout(200); pg.click("#start")
        ev("xrDevice.updateVisibilityState('visible-blurred')"); pg.wait_for_timeout(200)
        pinch("left"); pinch("right"); size = ev("__savis.size")
        ev("xrDevice.updateVisibilityState('visible')"); pg.wait_for_timeout(800)
        ok(ev("__savis.state") == "view" and ev("__savis.size") == size and near((MIC_TOP, SPK, RIGHT)), "the headset's menu, opened and shut, changes nothing")
        press("close"); ok(ev("__savis.closing") and ev("__savis.state") == "view", "Close asks first")
        pg.wait_for_timeout(200); pg.screenshot(path=os.path.join(shots, "7-close.png"))
        press("stay"); ok(not ev("__savis.closing") and ev("__savis.state") == "view", "Keep going")
        until("__savis.handle")
        close(); ok("Carry on" == pg.inner_text("#start"), "closed from inside, and says how to carry on", pg.inner_text("#status"))
        # the origin moved meanwhile: the anchor turns up 30 degrees round and half a metre away
        ev("""() => { const k = Object.keys(localStorage).find((x) => x.includes('persistent-anchors')), all = JSON.parse(localStorage[k]), id = __savis.handle, m = all[id];
          const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6); for (let i = 0; i < 16; i += 4) { const x = m[i], z = m[i + 2]; m[i] = c * x + s * z; m[i + 2] = -s * x + c * z; }
          m[12] += 0.5; m[14] -= 0.3; localStorage[k] = JSON.stringify(all); }""")
        carry_on(); until("__savis.state === 'view'"); c, s = math.cos(math.pi / 6), math.sin(math.pi / 6)
        moved = [[c * x + s * z + 0.5, y, -s * x + c * z - 0.3] for x, y, z in (MIC_TOP, SPK, RIGHT)]
        ok(near(moved) and ev("__savis.take.kind") == "measured", "started again: points and measurement back, moved with the room")
        # no anchor, but the scan lies where it did
        until("!__savis.replaying", 20000); ev("window.keep = __savis.handle"); close()
        ev("Object.keys(localStorage).forEach((k) => localStorage.removeItem(k))")
        carry_on(); until("__savis.state === 'view'")
        ok(near(moved), "without an anchor, a scan in the same place is enough")
        # no anchor, and the scan has moved: the points must be touched again
        close(); ev("Object.keys(localStorage).forEach((k) => localStorage.removeItem(k)); xrDevice.sem.trackedPlanes.clear()")
        ev(ROOM_JS.replace("[-0.2,", "[0.2,")); carry_on(); until("__savis.state === 'mic'", 15000)
        ok("points again" in ev("__savis.message"), "when the place cannot be found it says so, and does not guess", ev("__savis.message"))
        pg.wait_for_timeout(300); pg.screenshot(path=os.path.join(shots, "8-lost.png"))
        for at in (MIC_TOP, SPK):
            finger_to(at); pinch("left")
        until("__savis.handle"); close(); carry_on(); until("__savis.state === 'right'")
        ok(np.allclose(ev("__savis.points.left"), SPK, atol=0.005), "closed between two points: carries on at the next one")
        finger_to(RIGHT); pinch("left")
        ok(ev("__savis.state") == "view" and ev("__savis.take.kind") == "measured", "and the recording is still there")
        press("points"); until("__savis.state === 'how'"); press("one")
        for at in (MIC_TOP, SPK):
            finger_to(at); pinch("left")
        ok(ev("__savis.state") == "view" and ev("__savis.take") is None, "one loudspeaker: two points")
        ok("made with Left and right" in ev("__savis.whyNot"), "says why the recording is not on show", ev("__savis.whyNot"))
        pg.wait_for_timeout(300); pg.screenshot(path=os.path.join(shots, "9-why-not.png"))
        with open(os.path.join(page_dir, "takes", "broken.json"), "w") as f:
            f.write('{"format": NaN')
        import json
        index = os.path.join(page_dir, "takes", "index.json")
        listed = json.load(open(index))["takes"]
        savis_server.write_take.__globals__["put"](index, json.dumps({"takes": [{"file": "broken.json", "name": "broken"}] + listed}))
        until("__savis.whyNot.includes('Could not read: broken')", 15000)
        ok(ev("__savis.takes") == len(listed), "one that cannot be read is named and does not hide the others")
        app.runs.append({"settings": app.sweep, "out": "both", "place": ev("__savis.place"), "solo": True})
        sf.write(os.path.join(rec, "STD_R.wav"), recording(app.sweep, savis_server.sweep_wav(app.sweep, ["left"])), FS, subtype="PCM_24")
        until("__savis.take && __savis.take.name === 'STD_R'", 20000)
        ok("STD_R. loudspeaker:" in app.recording["note"], "one loudspeaker: shown, and not called left", app.recording["note"])

        print("This screen")
        d = b.new_context(ignore_https_errors=True, viewport={"width": 1280, "height": 760}, device_scale_factor=2).new_page()
        d.on("pageerror", lambda e: errors.append("preview: " + str(e)))
        shutil.rmtree(os.path.join(page_dir, "takes")); os.makedirs(os.path.join(page_dir, "takes"))
        d.goto(https + "/?sim"); d.wait_for_function("__savis.state === 'view' && !__savis.replaying", timeout=30000)
        d.wait_for_timeout(400); d.screenshot(path=os.path.join(shots, "6-preview.png"))
        a = d.evaluate("__savis.size"); d.mouse.move(500, 400); d.mouse.wheel(0, -500); d.wait_for_timeout(200)
        ok(d.evaluate("__savis.size") > a, "wheel makes it bigger")
        ok(not errors, "no page errors", "; ".join(errors[:4]))
        b.close()
    print("\nAll passed" if not bad else f"\n{bad} FAILED")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
