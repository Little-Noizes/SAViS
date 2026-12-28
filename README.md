# SAViS: Spatial Acoustic Visualisation System

Shows sound on the real room. A microphone on a stand hears where a loudspeaker's sound arrives from,
how strong and how late. A see-through headset draws that at the mic as a hedgehog, with a line to
the wall, floor or ceiling that sent each reflection.

Version 0.1.0: **one loudspeaker**. Tested in a Quest 3 emulator with a simulated recording. Not yet
tried on a real headset, or with a real recording in the room it was made in.

## Try it

Needs Python 3 on the laptop, and the laptop and Quest 3 on the same Wi-Fi.

1. Double-click `start-savis.bat`. The first run installs its packages (a few minutes).
   On a Mac or Linux: `pip install -r requirements.txt`, then `python server/savis_server.py`.
2. The loudspeaker page opens on the laptop. Press **Ready to play**.
3. In the Quest browser type the address in the SAViS window, for example `192.168.1.23:8080`.
   Accept the certificate warning (Advanced, Proceed). Press **Start see-through** and allow the room scan.
4. Right index finger on the top of the mic, quick pinch with the left hand. The same on the front
   of the loudspeaker.

The hedgehog appears. Until there is a recording it is worked out from the room scan (mirror images,
the same assumed absorption of 0.2 everywhere), and the panel says **Modelled, not measured**.

| To | Do |
|---|---|
| Make it bigger or smaller | Pinch with both hands and pull apart, or bring together |
| Press a button | Point a hand at it and pinch |
| Watch the sound cross the room | Slow motion |
| See spikes, a solid body, or both | Show |
| Choose the sweep and play it | Measure |

To look without a headset, open the page with `?sim`.

## Measure

1. **Measure** in the headset: start and end frequency, duration, level, fade-out, silence after and
   sample rate, as in [ESGE](https://github.com/Little-Noizes/esge_sweep).
2. Start recording the ZM-1 on the laptop, then **Play the sweep**. The laptop plays it five
   seconds later through its own sound output. Start with the volume low.
3. Save the recording as an ambisonic WAV (ACN, SN3D, first order or higher) in `recordings`.
   SAViS removes the last sweep it played (a recording of any other sweep gives nonsense) and the hedgehog changes to the measured one.

A finished impulse response also works: put `_IR` in its name. Or run `python tools/make_take.py file_IR.wav`.

## What it draws, and what it does not claim

- The mic can face any way. Its heading is set so that the direct sound points at the loudspeaker
  you touched. So the direct sound cannot be used to check the heading. Its height can: the panel
  shows how far off it is.
- An arrival gets a line and a patch only if the surface should send a reflection within 10 degrees
  and 0.5 ms of it. Otherwise it stays a spike. Both limits are proposals.
- Two reflections that arrive within about 1 ms of each other merge into one direction.
- Levels are relative to the direct sound, not calibrated. The band is 200 Hz to 4 kHz.
- Furniture is ignored.
- If the headset loses its place, it asks for the two points again.

## Files

| | |
|---|---|
| `page/` | Headset page (`app.js`), the maths (`hedgehog.js`), sweep settings (`sweep.js`), loudspeaker page |
| `server/savis_server.py` | Serves the page, plays the sweep, watches the recordings folder |
| `tools/make_take.py` | Recording or impulse response to a list of arrivals |
| `tests/` | `npm test`, `python tests/test_make_take.py`, `python tests/run_browser_tests.py` |

Recordings and takes stay on the laptop: git ignores them, because they can describe a client's room.

GPL v3. `geometry.js` and `room.js` come from
[ESpheraVision](https://github.com/Little-Noizes/ESpheraVison), `tools/farina.py` from ESGE. Uses three.js (MIT).
