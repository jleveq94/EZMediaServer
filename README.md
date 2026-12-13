# EZ Media Server

A simple, church-friendly alternative to Resolume Arena for **driving lights from video**.
Play worship backgrounds, video files, colour effects or a live camera feed, and EZ Media Server
pixel-maps the picture onto your pixel bars (like ProChurchLights Pixel Stix), pars/washes and LED matrices over **sACN (E1.31)**.
It also feeds your **LED wall / projector** through a full-screen output, and shows everything in a **3D stage visualizer**.

- **A real Mac app** for Apple Silicon (Mac mini, MacBook, iMac) that runs happily alongside **LightKey**.
- **Add fixtures in a few clicks**: pick what it is, how many, and where it hangs. The app works out the DMX addresses.
- **See it before Sunday**: the 3D Stage View shows your stage with every fixture lit by the media.
- **Saves automatically**: clips, fixtures and settings are kept in `~/Documents/EZ Media Server`.

---

## Install on your Mac

### Option A – download the built app (easiest)
1. On GitHub, open the **Actions** tab, then the latest **Build Mac app** run, and download **EZ-Media-Server-mac-arm64** under *Artifacts*.
   (Or download it from a GitHub *Release*, if one has been made.)
2. Open the `.dmg` and drag **EZ Media Server** into **Applications**.
3. First launch: the app isn't signed with a paid Apple developer certificate, so macOS will block it the first time.
   Open it once, then go to **System Settings → Privacy & Security**, scroll down and click **Open Anyway**.
   (Alternatively run `xattr -cr "/Applications/EZ Media Server.app"` in Terminal.)
4. Allow **camera** access when asked (needed for capture cards), and allow **local network** access (needed for sACN).

### Option B – build it on the Mac yourself
```bash
git clone https://github.com/jleveq94/EZMediaServer.git
```
```bash
cd EZMediaServer && npm install && npm run dist:mac
```
The finished app is in `dist/` (`.dmg` and `.zip`). Apps you build yourself open without the Gatekeeper prompt.
To try it without building: `npm run app`.

> It also still runs in a browser: `npm start`, then open <http://localhost:8080> in Chrome or Edge.

---

## Running alongside LightKey

Both apps can run on the same Mac and the same lighting network:

- **Give each app its own universes.** For example, LightKey on universes 1–10 for movers and conventionals, and
  EZ Media Server on universes 11 and up for the pixel bars. If both send the same universe, the fixtures will flicker
  between the two (or follow whichever has higher sACN priority).
- **Same network adapter is fine.** In EZ Media Server → Settings, choose the Ethernet port your lighting network is on.
- The Mac app keeps rendering at full speed while it's behind LightKey's window, stops macOS App Nap from slowing it,
  and keeps the display awake.
- A good split: **LightKey runs your cues and moving lights; EZ Media Server turns video into colour on the pixel
  fixtures and LED wall.**

---

## 1. Network (Settings)

| Setting | What to choose |
|---|---|
| **Send mode** | **Multicast** works with nearly every sACN pixel controller. Use **Unicast** (with the controller's IP) if multicast doesn't get through. |
| **Network adapter** | The Ethernet port plugged into the lighting network. |
| **Frame rate** | 40 fps is a good default. |
| **Priority** | 100 is standard. Only change it if you deliberately want EZ Media Server to override another sACN source on the same universe. |

The Mac's IP address must be on the same subnet as your pixel controller (for example both `192.168.1.x`).

## 2. Add fixtures (Fixtures & Mapping → ＋ Add Fixtures)

You don't need to know how Resolume patches lights. Click **＋ Add Fixtures** and answer a few questions:

1. **What are you adding?**
   - **Pixel Bar / Tube:** Pixel Stix, pixel tubes, battens, pixel tape.
   - **Light (Par / Wash / Batten):** a normal DMX light that takes the colour of the video where it sits.
   - **Pixel Matrix / Panel:** a grid of pixels on a pixel controller.
   - **Video Screen / LED Wall (HDMI):** an LED wall or projector fed from the Output Window (uses no DMX).
2. **Profile:** the fixture's channel layout. Built-in profiles cover the common LED modes (3/4/5/6/7/8/10-channel pars,
   RGB/GRB/RGBW pixels, single dimmers). If yours is different, pick **＋ Build a custom profile…** and copy the channel
   list from the fixture's manual (Red, Green, Blue, White, Amber, UV, Dimmer, Strobe = Off, Fixed value …).
   Custom profiles are saved in your **Fixture Library** for next time.
3. **How many, and where:** back wall, overhead truss, floor or down the sides. They're spread out evenly for you.
4. **Addresses:** enter the first universe/address. The wizard shows a **patch list** (Fixture → Universe → Address) to
   set on your lights or pixel controller.

Then **drag fixtures on the picture** to line them up with where they really are on stage. The colours you see on each
pixel are exactly what's being sent.

Per-fixture settings:
- **Shows:** *the video* (pixel-mapped) or *a fixed colour*. Handy for lights that should just hold a colour.
- **Brightness**, **Colour response** (choose *Pixel LEDs (gamma 2.2)* for smooth pixel fades), **Controller IP** (optional unicast).
- **Distance from back wall** and **Pointing** (for lights): only used by the 3D visualizer.
- **💡 Identify** flashes the fixture white for 3 seconds. **⇅ Flip Direction** swaps which end of a bar is pixel 1 (green handle).
- Overlapping addresses are flagged in red.

> Pixel counts and colour order vary by product. Check your Pixel Stix / pixel controller documentation for the number of
> pixels per stick and how its universes are laid out, and enter the same values here. If red shows as green, try **GRB**.

## 3. See it (🎭 Stage View)

A 3D model of your stage: back wall, floor, a few rows of seats, and every fixture lit live, with pixel bars glowing pixel by
pixel, pars throwing coloured beams (adjust the **Haze** slider), matrices and LED walls showing the video.
Drag to orbit, scroll to zoom, right-drag to pan, or use **Front / Side / Top**. On the Show tab, the preview has a
**Video | Stage** switch so you can watch the stage while you run the service. Set the stage size in Settings.

## 4. Run the show (Show tab)

- **Clips:** click to go live with a crossfade (**Fade Time**). Keys **1–9** trigger the first nine clips.
  - **＋ Video / Image:** upload MP4/MOV/WebM or images, or drag files onto the clips area (stored in `~/Documents/EZ Media Server/Media`).
  - **＋ Live Input:** cameras and HDMI/SDI capture cards (Blackmagic, Elgato, Magewell…).
  - **＋ Color Effect:** built-in looks with no media needed (wash, breathe, twinkle, rising glow, candle, rainbow…).
  - **✎** edits a clip (colours, speed, fit, loop, duplicate, delete). Drag to reorder.
- **Master Intensity**, **Speed**, **Fade to Black** (Esc) and **Blackout** (B).

## 5. LED wall / projector (Output Window)

Click **🖥 Output Window**. In the Mac app it opens **full screen on the external display** automatically (choose which in
Settings → *Output Window screen*). Set **Output resolution** to 1920 × 1080 for an LED wall processor.
Add a **Video Screen** fixture to see the wall in the Stage View.

---

## Troubleshooting

- **Nothing on the lights?** Check the status dot (top right) is green with packets/s. Check the network adapter, that the
  controller is in **sACN / E1.31** mode with matching universes, and try **Unicast** with the controller's IP.
- **Lights flicker between two looks?** LightKey (or a console) is sending the same universe. Separate the universes.
- **Video won't play:** use MP4 (H.264/HEVC), MOV (H.264/ProRes) or WebM. Convert others with HandBrake (free).
- **Back up / move:** Settings → **Export Show**, and copy the `Media` folder (Settings → 📂 Media Folder).

## How it works

```
 Videos / effects / capture card ──► App window (Chromium)
                                       • plays & crossfades clips
                                       • samples pixels for every fixture → DMX
                                       • 3D stage visualizer (three.js)
                                            │ local WebSocket
                                            ▼
                                     server.js (Node, inside the app)
                                       • sACN E1.31 packets, multicast / unicast UDP :5568
                                       • keep-alive resend once per second
                                            ▼
                              Pixel controllers, DMX nodes, fixtures
```

| File | Purpose |
|---|---|
| `electron/main.js` | Mac app: window, output screen, power settings, camera permission |
| `server.js`, `lib/` | Web server, media uploads, show saving, WebSocket → sACN |
| `public/js/engine.js` | Video/image/live-input/effect playback and crossfades |
| `public/js/mapper.js` | Pixel mapping and DMX patching (unit-tested) |
| `public/js/library.js` | Built-in fixture profiles |
| `public/js/visualizer.js` | 3D stage view |
| `public/js/app.js` | User interface |

Development: `npm install`, `npm run app` (desktop app), `npm start` (browser), `npm test`, `npm run dist:mac` (build `.dmg`).
The GitHub Actions workflow in `.github/workflows/build-mac.yml` builds, tests and launch-checks the Mac app on every push.

Third-party: [three.js](https://threejs.org) (MIT) is bundled in `public/vendor/three`.

## Ideas for later

Art-Net output, NDI input, multiple layers, setlists/cue lists, MIDI/OSC control (ProPresenter, Stream Deck, LightKey triggers),
audio-reactive effects, and a signed and notarized build (needs an Apple Developer account).
