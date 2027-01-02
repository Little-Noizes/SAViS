#!/usr/bin/env python3
"""
SAViS server. Runs on the laptop, and does three things:

  1. serves the headset page over https on the local network (a headset only starts see-through
     mode on an https page). The certificate is made here on first run, so the headset's browser
     warns once: Advanced, then Proceed;
  2. makes the sweep the headset asks for (tools/farina.py, from ESGE) and has the loudspeaker
     page, open in this computer's own browser, play it: from the left loudspeaker, the right,
     both together, or left, right and both one after another;
  3. watches the recordings folder. An ambisonic recording of that sweep (ACN, SN3D), or a ready
     impulse response with _IR in its name, becomes a take the headset loads by itself.

    python server/savis_server.py

The certificate code comes from the ESpheraVision Quest helper. GPL v3 or later.
"""
import argparse
import datetime
import http.server
import io
import ipaddress
import json
import os
import re
import socket
import ssl
import sys
import threading
import time
import urllib.parse
import webbrowser

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "tools"))
import soundfile as sf  # noqa: E402
import numpy as np  # noqa: E402
from farina import add_tail_silence, exponential_sweep, inverse_filter  # noqa: E402
from make_take import check_is_sweep, deconvolve, make_take, read_wav, split_sweeps, write_take  # noqa: E402

TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json", ".png": "image/png"}
DEFAULTS = {"f1": 20, "f2": 20000, "duration": 15, "amplitude": 0.5, "fadeOutMs": 10, "tailS": 2, "fs": 48000}
LIMITS = {"f1": (1, 20000), "f2": (100, 48000), "duration": (0.5, 60), "amplitude": (0.01, 1),
          "fadeOutMs": (0, 1000), "tailS": (0, 60)}


SIDES = {"left": ["left"], "right": ["right"], "both": ["both"], "all": ["left", "right", "both"]}
WORDS = {"left": "left", "l": "left", "right": "right", "r": "right", "both": "both", "lr": "both"}


def side_in_name(name):
    """left, right or both, if the file name says so as a word of its own. None if it says none, or several."""
    found = {WORDS[w] for w in re.split(r"[^a-z]+", name.lower()) if w in WORDS}
    return found.pop() if len(found) == 1 else None


def check_settings(s):
    out = {}
    for k, (lo, hi) in LIMITS.items():
        v = s.get(k)
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not lo <= v <= hi:
            raise ValueError(f"{k} must be a number from {lo} to {hi}")
        out[k] = v
    if s.get("fs") not in (44100, 48000, 96000):
        raise ValueError("the sample rate must be 44100, 48000 or 96000 Hz")
    out["fs"] = s["fs"]
    if not out["f1"] < out["f2"] <= out["fs"] / 2:
        raise ValueError("the sweep must go up, and stop at half the sample rate or lower")
    return out


def sweep_wav(s, sides):
    """Two channels: the sweep in the left, the right or both, one after another."""
    x = add_tail_silence(exponential_sweep(s["f1"], s["f2"], s["duration"], s["fs"], s["amplitude"], s["fadeOutMs"]), s["fs"], s["tailS"])
    parts = [np.column_stack([x * (side != "right"), x * (side != "left")]) for side in sides]
    b = io.BytesIO()
    sf.write(b, np.concatenate(parts), s["fs"], subtype="PCM_24", format="WAV")
    return b.getvalue()


def period(s):
    return (int(round(s["duration"] * s["fs"])) + int(round(s["tailS"] * s["fs"]))) / s["fs"]


class Savis:
    def __init__(self, page, recordings):
        self.page, self.recordings = os.path.realpath(page), recordings
        self.takes = os.path.join(self.page, "takes")
        self.lock = threading.Lock()
        self.play = {"id": 0, "phase": "idle", "note": "", "out": "all", "step": ""}
        self.wav = b""
        self.speaker_seen = -1e9
        self.recording = {"phase": "waiting", "note": "", "count": 0}
        self.address = ""
        os.makedirs(recordings, exist_ok=True)
        # What was played, newest last, and which files are done: kept, so a restart does not read
        # an old recording again with the wrong sweep.
        self.log = os.path.join(recordings, "savis-log.json")
        self.runs, self.done = [], {}
        try:
            with open(self.log, encoding="utf-8") as f:
                old = json.load(f)
            self.runs, self.done = [r for r in old["runs"] if check_settings(r["settings"]) and r["out"] in SIDES and "solo" in r and "place" in r], dict(old["done"])
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            pass
        for run in self.runs:
            run["play"] = None                             # the numbers start again with the server
        self.sweep = self.runs[-1]["settings"] if self.runs else dict(DEFAULTS)
        self.seen = {}

    def keep(self):
        with open(self.log, "w", encoding="utf-8") as f:
            json.dump({"runs": self.runs[-30:], "done": self.done}, f, indent=1)

    def state(self):
        try:
            takes = str(os.stat(os.path.join(self.takes, "index.json")).st_mtime_ns)      # changes with every new take
        except OSError:
            takes = ""
        return {"savis": True, "takes": takes, "address": self.address, "sweep": self.sweep, "play": self.play,
                "speaker": time.monotonic() - self.speaker_seen < 3, "recording": self.recording,
                "recordings": os.path.abspath(self.recordings)}

    def ask(self, body):
        if body.get("action") == "stop":
            with self.lock:
                if self.play["phase"] in ("asked", "countdown", "playing"):
                    self.play = {**self.play, "phase": "stopped"}
                    self.unplayed()
            return
        s = check_settings(body.get("settings") or {})
        out, place, solo = body.get("out"), str(body.get("place") or "")[:40], body.get("solo") is True
        if out not in SIDES:
            raise ValueError("choose left, right, both, or all three")
        if not self.state()["speaker"]:
            raise ValueError("the loudspeaker page is not ready on the laptop. Open it and press Ready to play")
        wav = sweep_wav(s, SIDES[out])
        with self.lock:
            if self.play["phase"] in ("asked", "countdown", "playing"):
                raise ValueError("a sweep is already playing")
            self.wav, self.sweep = wav, s
            self.play = {"id": self.play["id"] + 1, "phase": "asked", "note": "", "out": out, "step": "",
                         "steps": SIDES[out], "period": period(s)}
            self.recording = {**self.recording, "phase": "waiting", "note": ""}
            self.runs.append({"settings": s, "out": out, "place": place, "solo": solo, "play": self.play["id"]})
            self.keep()

    def unplayed(self):
        """A sweep that was cut short is not what the next recording holds."""
        if self.runs and self.runs[-1].get("play") == self.play["id"]:
            self.runs.pop()
            self.keep()

    def heard(self, body):
        with self.lock:
            if body.get("id") == self.play["id"] and body.get("phase") in ("countdown", "playing", "done", "stopped", "failed"):
                if self.play["phase"] != "stopped":
                    self.play = {**self.play, "phase": body["phase"], "note": str(body.get("note", ""))[:200],
                                 "step": body.get("step") if body.get("step") in SIDES else ""}
                    if body["phase"] in ("stopped", "failed"):
                        self.unplayed()

    # -- recordings

    def look(self):
        """One look at the folder. A file is read once it has stopped growing."""
        for n in sorted(os.listdir(self.recordings)):
            if not n.lower().endswith(".wav"):
                continue
            path = os.path.join(self.recordings, n)
            st = os.stat(path)
            mark = (st.st_size, st.st_mtime)
            if self.done.get(n) == list(mark):
                continue
            if self.seen.get(n) != mark:
                self.seen[n] = mark                       # new, or still being written: look again next time
                continue
            self.convert(path)
            self.done[n] = list(mark)
            with self.lock:
                self.keep()

    def pieces(self, name, x, fs):
        """The impulse response for each loudspeaker in this recording, and what is known about it."""
        said = side_in_name(name)
        if "_IR" in name:
            return {said or "left": x}, None, {"set": "IR " + " ".join(w for w in re.split(r"[^A-Za-z0-9]+", name) if w.lower() not in WORDS), "sideKnown": bool(said)}
        if not self.runs:
            raise ValueError("SAViS has not played a sweep yet, so it does not know what to look for")
        run = self.runs[-1]
        # Several single sweeps, then several files: the file name can say which loudspeaker it is.
        if said and not run["solo"] and run["out"] not in (said, "all"):
            run = next((r for r in reversed(self.runs) if r["out"] == said), run)
        s, sides = run["settings"], SIDES[run["out"]]
        band = (s["f1"], s["f2"])
        ir = deconvolve(x, inverse_filter(s["f1"], s["f2"], s["duration"], fs, s["fadeOutMs"]))
        check_is_sweep(ir, fs, band)
        about = {"set": run["place"] or name, "sideKnown": True, "solo": run["solo"]}
        if run["solo"]:
            return {"left": ir}, band, about
        return (split_sweeps(ir, fs, period(s), sides, band) if len(sides) > 1 else {sides[0]: ir}), band, about

    def convert(self, path):
        name = os.path.splitext(os.path.basename(path))[0]
        count = self.recording["count"]
        self.recording = {"phase": "working", "note": name, "count": count}
        print(f"Recording: {name} ...", flush=True)
        try:
            x, fs = read_wav(path)
            pieces, band, about = self.pieces(name, x, fs)
            notes, takes = [], []
            for side, ir in pieces.items():
                if ir is None:
                    notes.append(f"{side}: nothing heard")
                    continue
                take = make_take(name, ir, fs, sweep_band=band, speaker=side, **about)
                takes.append((take, name if len(pieces) == 1 else f"{name} {side}"))
                weak = take["direct"]["coherence"] < 0.9 and side != "both"      # two loudspeakers at once have no single direction
                who = "loudspeaker" if about.get("solo") else side
                notes.append(f"{who}: {len(take['arrivals']) - 1} arrivals" + (", but no clear direction: check the channel order" if weak else ""))
            said = side_in_name(name)
            if said and about.get("sideKnown") and not about.get("solo") and len(pieces) == 1 and said not in pieces:
                notes.append(f"the file name says {said}, but the sweep was played from {next(iter(pieces))}")
            for take, file in reversed(takes):                                   # all worked, so now they are written
                write_take(take, file, self.takes)
            self.recording = {"phase": "done", "note": f"{name}. " + "; ".join(notes), "count": count + 1}
        except Exception as e:                            # a bad file must not stop the server
            self.recording = {"phase": "failed", "note": f"{name}: {e}", "count": count}
        print(f"  {self.recording['note']}", flush=True)

    def watch(self):
        while True:
            try:
                self.look()
            except OSError as e:
                print(f"Recordings folder: {e}", flush=True)
            time.sleep(1.5)


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 20

    def log_message(self, *a):
        pass

    def reply(self, code, body, ctype="application/json", extra=()):
        body = body if isinstance(body, bytes) else (body if isinstance(body, str) else json.dumps(body)).encode()
        self.send_response(code)
        for k, v in (("Content-Type", ctype), ("Content-Length", str(len(body))), ("Cache-Control", "no-store"),
                     ("X-Content-Type-Options", "nosniff"), *extra):
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def plain_from_elsewhere(self):
        """Plain http is for this computer's own browser. Anyone else is sent to https."""
        if self.server.https_port is None or self.client_address[0] == "127.0.0.1":
            return False
        host = (self.headers.get("Host") or "").rsplit(":", 1)[0]
        self.reply(302, "", "text/plain", [("Location", f"https://{host}:{self.server.https_port}/")])
        return True

    def do_GET(self):
        if self.plain_from_elsewhere():
            return
        app, url = self.server.app, urllib.parse.urlsplit(self.path)
        if url.path == "/state":
            if "speaker=1" in url.query:
                app.speaker_seen = time.monotonic()
            return self.reply(200, app.state())
        if url.path == "/sweep.wav":
            return self.reply(200, app.wav, "audio/wav") if app.wav else self.reply(404, "")
        rel = urllib.parse.unquote(url.path).lstrip("/") or "index.html"
        full = os.path.realpath(os.path.join(app.page, rel))
        ext = os.path.splitext(full)[1].lower()
        if not full.startswith(app.page + os.sep) or ext not in TYPES or not os.path.isfile(full):
            return self.reply(404, "Not found", "text/plain")
        with open(full, "rb") as f:
            self.reply(200, f.read(), TYPES[ext])

    def do_POST(self):
        if self.plain_from_elsewhere():
            return
        app = self.server.app
        size = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(size) if 0 < size < 10000 else b""
        # only SAViS's own pages may ask: another web site open in the browser may not
        origin = urllib.parse.urlsplit(self.headers.get("Origin") or "").netloc
        if origin != self.headers.get("Host") or not (self.headers.get("Content-Type") or "").startswith("application/json"):
            return self.reply(403, {"error": "not allowed"})
        try:
            data = json.loads(body)
            if not isinstance(data, dict):
                raise ValueError("not understood")
            if self.path == "/sweep":
                app.ask(data)
            elif self.path == "/speaker":
                app.heard(data)
            else:
                return self.reply(404, {"error": "not found"})
            self.reply(200, app.state())
        except ValueError as e:
            self.reply(400, {"error": str(e)})


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, addr, app, ctx=None, https_port=None):
        super().__init__(addr, Handler)
        self.app, self.ctx, self.https_port = app, ctx, https_port

    def process_request_thread(self, request, client_address):
        if self.ctx:                                       # the handshake is done here so one slow client holds up nobody
            try:
                request.settimeout(10)
                request = self.ctx.wrap_socket(request, server_side=True)
            except (OSError, ssl.SSLError):
                request.close()
                return
        super().process_request_thread(request, client_address)

    def handle_error(self, request, client_address):
        if not isinstance(sys.exc_info()[1], (ConnectionError, TimeoutError, ssl.SSLError)):
            super().handle_error(request, client_address)


def local_addresses():
    out = []
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("192.0.2.1", 9))                    # sends nothing: asks which network would be used
            out.append(s.getsockname()[0])
    except OSError:
        pass
    try:
        out += [i[4][0] for i in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)]
    except OSError:
        pass
    return [a for a in dict.fromkeys(out) if not a.startswith("127.")]


def ensure_certificate(folder, addresses):
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID
    os.makedirs(folder, exist_ok=True)
    cert_path, key_path = os.path.join(folder, "cert.pem"), os.path.join(folder, "key.pem")
    wanted = {"127.0.0.1", *addresses}
    now = datetime.datetime.now(datetime.timezone.utc)
    if os.path.isfile(cert_path) and os.path.isfile(key_path):
        try:
            with open(cert_path, "rb") as f:
                old = x509.load_pem_x509_certificate(f.read())
            have = {str(i) for i in old.extensions.get_extension_for_class(x509.SubjectAlternativeName).value.get_values_for_type(x509.IPAddress)}
            if wanted <= have and old.not_valid_after_utc - now > datetime.timedelta(days=30):
                return cert_path, key_path
        except Exception:
            pass                                           # unreadable: make a new one
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "SAViS (this computer)")])
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(days=1)).not_valid_after(now + datetime.timedelta(days=730))
            .add_extension(x509.SubjectAlternativeName([x509.DNSName("localhost")] + [x509.IPAddress(ipaddress.ip_address(a)) for a in sorted(wanted)]), critical=False)
            .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
            .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
            .sign(key, hashes.SHA256()))
    with open(os.open(key_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "wb") as f:
        f.write(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    with open(cert_path, "wb") as f:
        f.write(cert.public_bytes(serialization.Encoding.PEM))
    return cert_path, key_path


def free_port(make, port):
    if port == 0:
        return make(0)
    for p in range(port, port + 10):
        try:
            return make(p)
        except OSError as e:
            last = e
    raise last


def start(page, recordings, certs, https_port=8443, http_port=8080, bind="0.0.0.0"):
    app = Savis(page, recordings)
    addresses = local_addresses()
    cert, key = ensure_certificate(certs, addresses)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.load_cert_chain(cert, key)
    secure = free_port(lambda p: Server((bind, p), app, ctx), https_port)
    plain = free_port(lambda p: Server((bind, p), app, None, secure.server_address[1]), http_port)
    app.address = f"{addresses[0] if addresses else '127.0.0.1'}:{plain.server_address[1]}"
    for t in (secure.serve_forever, plain.serve_forever, app.watch):
        threading.Thread(target=t, daemon=True).start()
    return app, secure, plain


def main():
    ap = argparse.ArgumentParser(description="SAViS: headset page, sweep and recordings.")
    ap.add_argument("--recordings", default=os.path.join(ROOT, "recordings"), help="folder to watch for recordings")
    ap.add_argument("--no-browser", action="store_true", help="do not open the loudspeaker page")
    args = ap.parse_args()
    base = os.environ.get("LOCALAPPDATA") or os.path.join(os.path.expanduser("~"), ".config")
    app, _, plain = start(os.path.join(ROOT, "page"), args.recordings, os.path.join(base, "SAViS"))
    speaker = f"http://127.0.0.1:{plain.server_address[1]}/speaker.html"
    print(f"""
SAViS

1. This computer and the headset on the same Wi-Fi.
2. In the Quest browser, type:      {app.address}
   It warns that the connection is not private, because this computer made its own
   certificate: Advanced, then Proceed.
3. Loudspeaker page, on this computer:  {speaker}
4. Put recordings here:  {os.path.abspath(args.recordings)}

Windows may ask about the network: allow private networks. Leave this window open. Ctrl+C stops it.
""", flush=True)
    if not args.no_browser:
        webbrowser.open(speaker)
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
