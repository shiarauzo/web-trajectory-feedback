# WebXR trajectory feedback for 3D pointing

ISO-inspired multidirectional 3D pointing in a **Meta Quest** headset via Quest Browser (WebXR). Real-time motion trail vs no trail, practice → acquisition → NASA-TLX → no-trail retention → NASA-TLX. Official sessions are **HMD-only**. Desktop (`?dev=1`) is only for development.

## 1. Start the laptop server

```bash
cd webxr-trajectory-feedback
python3 serve.py 8000
```

This serves the app and accepts `POST /ingest`. Files land in `app/data/` as CSV + JSON.

## 2. Open it on the Quest (WebXR needs a secure context)

Quest Browser will not start `immersive-vr` on a plain `http://192.168.x.x` LAN URL. Use one of these.

### Option A — recommended: USB + adb reverse (no certificate)

1. On the Quest: Developer Mode and USB debugging on (Meta Quest app or [developer.oculus.com](https://developer.oculus.com/documentation/native/android/mobile-device-setup/)).
2. Plug the Quest into the laptop. Allow the debug prompt in the headset.
3. On the laptop:

```bash
adb devices
adb reverse tcp:8000 tcp:8000
```

4. In **Quest Browser** open: `http://127.0.0.1:8000`

`http://localhost` / `http://127.0.0.1` is a secure context, so WebXR works. Data `POST` to `/ingest` uses the same origin and arrives on the laptop.

Wireless ADB, after one USB session:

```bash
adb tcpip 5555
adb connect QUEST_WIFI_IP:5555
adb reverse tcp:8000 tcp:8000
```

Then the same `http://127.0.0.1:8000` in Quest Browser.

### Option B — no cable: HTTPS tunnel

Keep `python3 serve.py 8000` running, and in another terminal:

```bash
npx --yes cloudflared tunnel --url http://127.0.0.1:8000
```

Open the printed `https://*.trycloudflare.com` URL in Quest Browser. Ingest still hits the laptop through the tunnel.

### Option C — last resort: Vercel (app only)

```bash
npx --yes vercel .
```

Use this only if A and B fail. Downloads still work in Quest Browser; `Enviar al laptop` will not, unless you also tunnel `serve.py`.

**Do not use `file://`.** Do not open `http://LAN_IP:8000` on the Quest and expect VR to start.

## 3. Run a participant

1. Put the Guardian / space set up. Prefer **seated**, same posture for the whole session. Sanitize the facial interface and controllers between people (alcohol wipes on foam and controllers; **lens-safe** wipes only on the lenses).
2. Assign codes in alternation: P01 Trail, P02 No-Trail, …
3. In Quest Browser (or on the laptop, then reopen the same URL on the Quest): enter the code, condition, posture, consent, and the cybersickness screening checkbox.
4. Tap **Entrar a VR**. The task ring recenters in front of the headset (about 0.58 m, slightly below eye height). Controller tip = cursor; trigger selects. A short ray is only a visual aid.
5. Between blocks, stay in VR and press the trigger to continue. After acquisition the headset session ends so they can complete NASA-TLX (and a nausea check) in the browser; then **Entrar a VR** again for retention.
6. At the end, **Enviar al laptop** should auto-run. Also tap Descargar CSV/JSON as backup. Confirm a new file appeared in `app/data/`.
7. Do not change `CONFIG` in `main.js` after the first official participant.

If someone feels sick, stop, help them remove the headset, and do not force retention.

## 4. Desktop development only

```text
http://127.0.0.1:8000/?dev=1
```

Mouse moves X/Y, wheel is depth, click selects. Never use this mode for official pilot data.

## 5. Analysis

```bash
python3 analyze.py data
```

## Config

- 9 spheres on a 0.30 m diameter ring, depth offset ±0.08 m, placed in front of the user
- Widths 0.05 m and 0.08 m
- 9 practice trials (no trail), 4 × 18 acquisition trials, 2 × 18 no-trail retention trials
