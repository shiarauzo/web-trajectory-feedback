# Web trajectory feedback for 3D pointing

A **Meta Quest** prototype (WebXR) for a 3D pointing pilot. It compares a live motion trail with no trail, then tests whether any gain is still there when the trail is gone.

![The task: 9 targets on a ring, with a movement trail](docs/task-ring.svg)

## How a session goes

```mermaid
flowchart LR
  P["Practice<br/>1 × 9 trials<br/>no trail"] --> A["Acquisition<br/>4 × 9 trials<br/>trail depends on group"]
  A --> T1["NASA-TLX"]
  T1 --> R["Retention<br/>2 × 9 trials<br/>no trail for anyone"]
  R --> T2["NASA-TLX"]
```

63 trials in total.

| Phase | Blocks | Trials per block | Trail |
| --- | --- | --- | --- |
| Practice | 1 | 9 | Off for everyone |
| Acquisition | 4 | 9 | On for the Trail group only |
| Retention | 2 | 9 | Off for everyone |

Each block is one full ring lap at **one** target width. Widths alternate across blocks. The starting width is counterbalanced by participant code:

| Code | First training/retention width | Then |
| --- | --- | --- |
| Odd (P01, P03, …) | 0.05 m | 0.08 m, 0.05 m, 0.08 m, … |
| Even (P02, P04, …) | 0.08 m | 0.05 m, 0.08 m, 0.05 m, … |

Practice always uses the larger width (0.08 m). Retention is one block per width, in that same start order.

| Group | During acquisition | During retention |
| --- | --- | --- |
| Trail | Sees the live trajectory trail | No trail |
| No Trail | No trail | No trail |

Codes also alternate group: P01 Trail, P02 No Trail and so on.

## Motion trail (Trail group, acquisition only)

The trail is a short 3D tube along the controller tip, not a straight line.

- Samples the tip every 4 mm, up to 96 points. The same GPU buffers are reused.
- Smooths the path with Catmull-Rom before building the tube.
- Newer parts are thicker and more opaque. The tail tapers in width and alpha.
- Cleared at the start of every trial. Only the current movement is shown.
- **Practice, retention and the No Trail group never see a trail.**

Color is the perpendicular 3D distance from that sample to the ideal straight line from the trial start position to the target center. Thresholds are multiples of the **current target radius** `R = width / 2` (0.025 m or 0.040 m):

| Deviation from the ideal line | Color |
| --- | --- |
| `d < 1R` (still inside the target if this were the endpoint) | Green |
| `1R` to `2R` | Green to yellow |
| `2R` to `3R` | Yellow to red |
| `d ≥ 3R` | Red |

Each trial also logs `max_deviation` and `mean_deviation` (metres) of those samples, including in the No Trail group.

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

### Option A: USB + adb reverse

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

### Option B: HTTPS tunnel

Keep `python3 serve.py 8000` running, and in another terminal:

```bash
npx --yes cloudflared tunnel --url http://127.0.0.1:8000
```

### Option C: Vercel

```bash
npx --yes vercel .
```

Put `config.js` next to `index.html` on the deployment (see cloud save below). Laptop ingest still needs `serve.py`.

**Do not use `file://`.** Do not open `http://LAN_IP:8000` on the Quest and expect VR to start.

## 3. Run a participant

| Step | What to do |
| --- | --- |
| Space | Set up the Guardian. Prefer **seated**, same posture for the whole session. |
| Hygiene | Sanitize the facial interface and controllers between people. Use **lens-safe** wipes only on the lenses. |
| Setup | Enter the participant code, condition, posture, consent and the cybersickness checkbox. |
| In VR | Tap **Enter VR**. The ring sits about 0.58 m in front, slightly below eye height. Controller tip = cursor. Trigger selects. |
| Between blocks | Stay in VR and press the trigger to continue. |
| After acquisition | The headset session ends for NASA-TLX and a nausea check, then **Enter VR** again for retention. |
| Save | A complete session is inserted into Supabase. **Send to laptop** and Download CSV/JSON stay as backups. Confirm a new file in `data/` if you used the laptop path. |

Do not change `CONFIG` in `main.js` after the first official participant.

If someone feels sick, stop, help them remove the headset and do not force retention. Incomplete sessions are **not** sent to the cloud.

## 4. Desktop development only

```text
http://127.0.0.1:8000/?dev=1
```

Mouse moves X/Y, wheel is depth, click selects. Never use this mode for official pilot data.

## 5. Cloud save (Supabase)

Complete sessions (all phases plus both questionnaires) are inserted from the browser with the public anon key. Incomplete sessions are not. Download CSV/JSON and `POST /ingest` still work.

### One-time setup

1. Create a project at [supabase.com](https://supabase.com).
2. Open **SQL Editor**, paste `supabase/schema.sql` and run it. That creates `public.sessions` with Row Level Security. The `anon` role can **insert** only (no select, update or delete).
3. Open **Project Settings → API**. Copy the **Project URL** and the **anon public** key.
4. Paste them into `config.js` (start from `config.example.js` if needed):

```js
export const SUPABASE_URL = "https://YOUR_PROJECT.supabase.co";
export const SUPABASE_ANON_KEY = "YOUR_ANON_KEY";
```

The anon key is meant to be public. Do **not** put the `service_role` key in the app.

Each row is one complete session: `participant_code`, `group` (`trail` or `no-trail`), `posture`, `started_at`, `completed_at`, `tlx`, `nausea`, `app_version` and `trials` (jsonb of every trial, same field names as the CSV).

## 6. Analysis

```bash
python3 analyze.py data
```

Phase means use the **last two acquisition blocks** (both widths, 18 trials) versus **retention** (both widths, 18 trials). The error-by-block plot is acquisition blocks 1-4, then retention as 5-6.

## Task setup

| Item | Value |
| --- | --- |
| Targets | 9 spheres on a ring |
| Ring diameter | 0.30 m |
| Depth offset | ±0.08 m |
| Target widths | 0.05 m and 0.08 m |
| Practice | 1 × 9 trials, no trail |
| Acquisition | 4 × 9 trials |
| Retention | 2 × 9 trials, no trail |
| Total | 63 trials |
