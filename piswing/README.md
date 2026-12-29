# PiSwing

The software for the hitting bay: a PiTrac launch monitor plus the SwingCheck swing camera, run on the Pi.
GreenScreen Golf (the round tracker) stays a separate website.

## What works now (v0.1)

- **RANGE**: a top-down and side-view shot tracer with the big numbers (carry, total, offline, ball speed, launch, direction, spin, spin axis, curve, apex, descent, hang time). The shot shape is described in plain words, and earlier shots with the same club show as faded traces.
- **SESSION**: averages and left/right spread for each club, the full shot list (tap a shot to replay it, × to delete it), CSV export, and earlier sessions.
- **SETUP**: connect to PiTrac by the Pi's address, or use **DEMO SHOTS** (made-up shots that slice like the user's, HIT button or Space bar).
- **CAMERA**: placeholder. The swing camera comes next.

Shots are saved only on the device (localStorage), never uploaded.

## How it gets shots

PiTrac's own web server (port 8080) sends every shot as JSON on `ws://<pi>:8080/ws`. PiSwing listens there, skips the old shot that's sent when it first connects, keeps only `result_type == "Hit"`, and reconnects on its own if the link drops.
PiTrac gives ball speed, launch, direction and spin. PiSwing works out carry, roll, curve and apex itself (`src/physics.ts`: drag plus Magnus lift, checked against tour averages: driver 268 yd vs 275, 7-iron 179 vs 172, PW 135 vs 136). Roll is a rough estimate.

The simulator (GSPro, OpenGolfSim, E6) is set up in PiTrac's own settings and runs at the same time as PiSwing. PiSwing doesn't replace it.

## Run it

From the Swingcheck folder (it uses that folder's node_modules):

```
npx vite piswing            # dev server on port 5180
npx vite build piswing      # builds to piswing/dist
node piswing/scripts/fake-pitrac.mjs   # fake PiTrac on ws://127.0.0.1:8080/ws (PORT=, EVERY_MS=)
```

The page is served over plain HTTP on purpose: an https page can't open PiTrac's `ws://` socket.

## Next

1. Swing camera: a rolling clip buffer, saved and paired with each PiTrac shot by time (reusing SwingCheck's capture and analysis).
2. Serve `dist` from the Pi, so any phone, tablet or TV on the home Wi-Fi can open it.
3. Check the sign conventions (direction, side spin) against real PiTrac shots on test night.
