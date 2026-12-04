# Web trajectory feedback for 3D pointing

A **Meta Quest** prototype (WebXR) for a 3D pointing pilot. It compares a live motion trail with no trail, then tests whether any gain is still there when the trail is gone.

![The task: 9 targets on a ring, with a movement trail](docs/task-ring.svg)

## How a session goes

```mermaid
flowchart LR
  P["Practice<br/>9 trials<br/>no trail"] --> A["Acquisition<br/>4 blocks × 18 trials<br/>trail depends on group"]
  A --> T1["NASA-TLX"]
  T1 --> R["Retention<br/>2 blocks × 18 trials<br/>no trail for anyone"]
  R --> T2["NASA-TLX"]
```

| Phase | Blocks | Trials | Trail |
| --- | --- | --- | --- |
| Practice | 1 | 9 | Off for everyone |
| Acquisition | 4 | 18 each | On for the Trail group only |
| Retention | 2 | 18 each | Off for everyone |

| Group | During acquisition | During retention |
| --- | --- | --- |
| Trail | Sees the live trajectory trail | No trail |
| No-Trail | No trail | No trail |

Codes alternate: P01 Trail, P02 No-Trail, and so on.

## 1. Start the laptop server

```bash
cd webxr-trajectory-feedback
python3 serve.py 8000
```

This serves the app and accepts `POST /ingest`. Files land in `data/` as CSV + JSON.

## 2. Open it on the Quest

Quest Browser will not start `immersive-vr` on a plain `http://192.168.x.x` LAN URL. WebXR needs a secure context.

| Option | When to use it | Open this in Quest Browser |
| --- | --- | --- |
| **A. USB + adb reverse** | Recommended | `http://127.0.0.1:8000` |
| **B. HTTPS tunnel** | No cable | The `https://*.trycloudflare.com` URL |
| **C. Vercel** | Last resort | The Vercel URL. Saving to the laptop will not work unless `serve.py` is also tunneled |

### Option A — USB + adb reverse

1. On the Quest: turn on Developer Mode and USB debugging ([Meta developer setup](https://developer.oculus.com/documentation/native/android/mobile-device-setup/)).
2. Plug the Quest into the laptop and allow the debug prompt in the headset.
3. On the laptop:

```bash
adb devices
adb reverse tcp:8000 tcp:8000
```

4. In **Quest Browser** open `http://127.0.0.1:8000`.

Wireless ADB, after one USB session:

```bash
adb tcpip 5555
adb connect QUEST_WIFI_IP:5555
adb reverse tcp:8000 tcp:8000
```

### Option B — HTTPS tunnel

Keep `python3 serve.py 8000` running, and in another terminal:

```bash
npx --yes cloudflared tunnel --url http://127.0.0.1:8000
```

### Option C — Vercel

```bash
npx --yes vercel .
```

**Do not use `file://`.** Do not open `http://LAN_IP:8000` on the Quest and expect VR to start.

## 3. Run a participant

| Step | What to do |
| --- | --- |
| Space | Set up the Guardian. Prefer **seated**, same posture for the whole session. |
| Hygiene | Sanitize the facial interface and controllers between people. Use **lens-safe** wipes only on the lenses. |
| Setup | Enter the participant code, condition, posture, consent, and the cybersickness checkbox. |
| In VR | Tap **Entrar a VR**. The ring sits about 0.58 m in front, slightly below eye height. Controller tip = cursor. Trigger selects. |
| Between blocks | Stay in VR and press the trigger to continue. |
| After acquisition | The headset session ends for NASA-TLX and a nausea check, then **Entrar a VR** again for retention. |
| Save | **Enviar al laptop** should run. Also download CSV/JSON as a backup. Confirm a new file in `data/`. |

Do not change `CONFIG` in `main.js` after the first official participant.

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

## Task setup

| Item | Value |
| --- | --- |
| Targets | 9 spheres on a ring |
| Ring diameter | 0.30 m |
| Depth offset | ±0.08 m |
| Target widths | 0.05 m and 0.08 m |
| Practice | 9 trials, no trail |
| Acquisition | 4 × 18 trials |
| Retention | 2 × 18 trials, no trail |
