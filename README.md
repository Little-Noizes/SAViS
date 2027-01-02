# SAViS: Spatial Acoustic Visualisation System

Shows sound on the real room. A microphone on a stand hears where a loudspeaker's sound arrives from,
how strong and how late. A see-through headset draws that at the mic as a hedgehog, with a line to
the wall, floor or ceiling that sent each reflection.

Version 0.3.1: **a left and a right loudspeaker**, measured one at a time and both at once. Tested in
a Quest 3 emulator with simulated recordings. Not yet checked against a real recording in the room it was made in.

## Try it

Needs Python 3 on the laptop, and the laptop and Quest 3 on the same Wi-Fi.

1. Double-click `start-savis.bat`. The first run installs its packages (a few minutes).
   On a Mac or Linux: `pip install -r requirements.txt`, then `python server/savis_server.py`.
2. The loudspeaker page opens on the laptop. Press **Ready to play**.
3. In the Quest browser type the address in the SAViS window, for example `192.168.1.23:8080`.
   Accept the certificate warning (Advanced, Proceed). Press **Start see-through** and allow the room scan.
4. Choose **Left and right** or **One loudspeaker**. Then touch the points one at a time: right
   index finger on the top of the mic, quick pinch with the left hand. The same on the front of the
   left loudspeaker, then the right. Left is left as seen from the mic.

There are **no spikes until something is measured**. **Estimate** draws a guess from the room scan
(mirror images, the same assumed absorption of 0.2 everywhere). No sound is involved, so it is
grey and says **Estimate, NOT measured**.

| To | Do |
|---|---|
| Make it bigger or smaller | Pinch with both hands and pull apart, or bring together |
| Press a button | Point a hand at it and pinch |
| See one loudspeaker, or both | Left, Right, Both |
| Watch the sound cross the room | Slow motion |
| See spikes, a solid body, or both | Show |
| Close SAViS, for example to start the headset's video | Close, at the top right at any time, then Yes, close |
| Choose the sweep and play it | Measure |
| Show an earlier recording | Saved. Only right if the mic and loudspeakers have not moved |

After closing, press **Carry on** in the browser. The points, the recordings and the step you were at
come back, as long as the page was not shut. If the headset cannot find the same place, it says so
and asks for the points again. Pinches are ignored while the headset's own menu is open.

To look without a headset, open the page with `?sim`.

## Measure

1. **Measure** in the headset: start and end frequency, duration, level, fade-out, silence after and
   sample rate, as in [ESGE](https://github.com/Little-Noizes/esge_sweep).
2. Choose what plays: **Left**, **Right**, **Both**, or **Left, right, both**, which plays the three
   one after another. Left and right are the two channels of the laptop's sound output, so keep its
   balance in the middle and mono off, and let the sweep go only through the loudspeakers, not back
   through a Reaper track that mixes the two.
3. Start recording the ZM-1, then **Play the sweep**. The laptop plays it five seconds later. Start
   with the volume low. For all three, keep one recording running until the end.
4. Turn the recording into an ambisonic WAV and save it in `recordings`: third order (16 channels),
   ACN, SN3D. Not the 19 raw mic channels, and not binaural. Render the whole recording: do not cut it up.

SAViS takes out the last sweep it played, splits the recording into left, right and both, and the
hedgehog appears. A recording that clearly holds another sweep is refused.
If you play left and right separately, put `left` or `right` in the file name, or save each
recording before playing the next sweep.

Taking the headset off while you render is fine: the recording shows when you put it back on. If one
does not show, the panel says why. To move to a new version and keep what you measured, close SAViS
and copy `recordings` and `page/takes` from the old folder into the new one.

A finished impulse response also works: put `_IR` in its name, and `left` or `right`. Or run `python tools/make_take.py file_IR.wav`.

## What it draws, and what it does not claim

- The mic can face any way. Its heading is set so that the direct sound points at the loudspeaker
  you touched. So the direct sound cannot be used to check the heading. Its height can: the panel
  shows how far off it is. With left and right both measured there are two answers for the heading.
  The panel shows how well they agree, and says if the two look swapped or came from the same place.
- **Both** has no single source, so nothing is tied to a surface. It uses the heading from left and
  right. Alone, it is turned as if the first sound came from halfway between them, which is a guess.
- Each recording's levels and times are relative to its own first sound. So the sizes of left and
  right cannot be compared with each other yet, nor can their arrival times.
- An arrival gets a line and a patch only if the surface should send a reflection within 10 degrees
  and 0.5 ms of it. Otherwise it stays a spike. Both limits are proposals.
- Two reflections that arrive within about 1 ms of each other merge into one direction.
- Levels are relative to the direct sound, not calibrated. The band is 200 Hz to 4 kHz.
- Furniture is ignored.
- After a close or a recentre the points are put back with a spatial anchor at the mic, or, without
  one, only if the room scan lies within 3 cm and 1 degree of where it was. Otherwise it asks for them again.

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
