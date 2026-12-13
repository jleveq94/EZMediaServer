# EZ Media Server

A simple, church-friendly alternative to Resolume Arena for **driving lights from video**.
Play worship backgrounds, video files, colour effects or a live camera feed, and EZ Media Server
pixel-maps the picture onto your pixel bars (like ProChurchLights Pixel Stix), pars/washes and LED matrices over **sACN (E1.31)**.
It can also show the full picture in an **Output Window** for an LED wall processor or projector.

- **No installs beyond Node.js.** No npm packages, no account, nothing to compile.
- **Runs in Chrome or Edge.** The control page is the "media server"; the small Node program sends sACN onto your lighting network.
- **Saves automatically.** Your clips, fixtures and settings are saved to `data/show.json`.

---

## Quick start

1. Install **Node.js LTS** from <https://nodejs.org> (one time).
2. Download this folder to the computer that's connected to your lighting network.
3. Start it:
   - **Windows:** double-click `start-windows.bat`
   - **Mac:** double-click `start-mac.command` (first time: right-click → Open)
   - **Any OS:** `npm start`
4. Your browser opens <http://localhost:8080>. Use **Google Chrome** or **Microsoft Edge** (they play MP4/H.264 and capture cards best).

> Keep the EZ Media Server browser window open while you're running a service, because that window is what renders
> the video. It can sit behind other windows, but **don't minimise it**. Closing it freezes the lights on their last look.

---

## 1. Set up the network (Settings tab)

| Setting | What to choose |
|---|---|
| **Send mode** | **Multicast** works with nearly every sACN pixel controller/node. Use **Unicast** if your controller asks for it or multicast is blocked on your network. |
| **Network adapter** | The Ethernet port that's plugged into your lighting network (e.g. `Ethernet – 10.0.0.5`). "Automatic" is fine if the computer has just one network. |
| **Frame rate** | 40 fps is a good default. |

Your computer's IP address must be on the same subnet as your pixel controller (for example both `192.168.1.x`).

## 2. Add your fixtures (Fixtures & Mapping tab)

- **Row of Pixel Bars** is the quickest way to add a row of Pixel Stix or other pixel tubes. Enter how many bars, how many
  pixels each bar has, the colour order and the first universe. By default each bar starts on its own universe,
  which is how most pixel controllers are set up.
- **Pixel Bar / Strip** adds one pixel tube or tape run. The **green handle is pixel 1**, where the data cable plugs in. Use
  **⇅ Flip Direction** if the effect runs the wrong way.
- **Light (Par / Wash)** adds a normal DMX fixture. The light takes the average colour under its circle. Choose its channel layout
  (e.g. *Dimmer + RGBW*). If your fixture's layout isn't listed, choose **Custom…** and type it, e.g. `D R G B 0 0`
  (`0` = channel held at zero, such as strobe or macro).
- **Pixel Matrix / LED Wall** is for DIY pixel panels and matrices driven by a pixel controller. Set width × height,
  wiring (zig-zag or same-direction) and the corner where pixel 1 is.

Then **drag each fixture onto the picture** where it sits on your stage. The pixels in the editor show exactly the colours being sent.

Helpful tools:
- **💡 Identify** lights a fixture full white for 3 seconds so you can find it on stage.
- **Overlapping addresses** are shown in red so you can catch patch mistakes.
- **Colors wrong?** (e.g. red shows as green) Change the colour order. Many pixel strips are **GRB**.
- **Color response → Pixel LEDs (gamma 2.2)** makes pixel tubes look smoother and less washed out.
- **Controller IP** (optional, per fixture) sends that fixture's universes straight to one controller by unicast.

> Pixel counts and colour order vary by product and controller. Check your Pixel Stix / controller manual for the
> pixels per stick and how the universes are set up, then enter the same values here.

## 3. Run the show (Show tab)

- **Clips:** click a clip to send it live. It crossfades using **Fade Time**.
  - **＋ Video / Image:** upload MP4/WebM videos or images, or just drag files onto the clips area. Files are stored in the `media` folder.
    You can also copy files into that folder yourself and add them from the Media Library.
  - **＋ Live Input:** cameras and HDMI/SDI capture cards (Blackmagic, Elgato, Magewell…). For example, feed
    ProPresenter or your camera switcher through a capture card.
  - **＋ Color Effect:** built-in looks that need no media: colour wash, breathe, twinkle, rising glow, candle, rainbow…
  - Click **✎** on a clip to rename it, change colours/speed, fit mode, loop, duplicate or delete it. Drag clips to reorder them.
- **Master Intensity** dims everything. **Speed** changes video and effect speed (double-click to reset).
- **Fade to Black** (Esc) and **Blackout** (B). Keys **1–9** trigger the first nine clips.

## 4. LED wall / projector (Output Window)

Click **🖥 Output Window**, drag it to the screen that feeds your LED wall processor (Novastar, Brompton, etc.) or projector,
and **double-click** it for full screen. Press **S** in that window to toggle stretch-to-fill.
Set **Settings → Output resolution** to 1920 × 1080 for best quality.

If your LED wall is a DIY pixel matrix on a pixel controller, add it as a **Pixel Matrix** fixture instead.

---

## Tips & troubleshooting

- **Nothing on the lights?** Check that the status light (top right) is green and shows packets/s. Check the network adapter in
  Settings, that the controller is set to **sACN/E1.31** with the same universes, and try **Unicast** with the controller's IP.
- **Lights fight with the lighting console?** Both are sending the same universes. Give EZ Media Server its own universes, or
  raise its **Priority** (the controller must support sACN priority/merging).
- **Video won't play:** use MP4 (H.264) or WebM. Convert other formats with HandBrake (free).
- **Backup / move to another computer:** Settings → **Export Show**, then copy the `media` folder too.
- **Control from another device:** by default the server only listens on this computer. Run it with `HOST=0.0.0.0`
  to allow other devices, but only have **one** browser window open as the controller at a time.

## How it works

```
 Videos / effects / capture card ──► Browser (Chrome/Edge)
                                       • plays & crossfades clips on a canvas
                                       • samples pixels for every fixture
                                       • builds DMX universes
                                            │ WebSocket (localhost)
                                            ▼
                                     server.js (Node, no dependencies)
                                       • wraps DMX into sACN E1.31 packets
                                       • multicast / unicast UDP :5568
                                       • keep-alive resend once per second
                                            ▼
                              Pixel controllers, nodes, fixtures
```

| File | Purpose |
|---|---|
| `server.js` | Web server, media uploads, show saving, WebSocket → sACN |
| `lib/sacn.js` | E1.31 packet builder and sender |
| `lib/websocket.js` | Tiny built-in WebSocket server |
| `public/js/engine.js` | Video/image/live-input/effect playback and crossfading |
| `public/js/mapper.js` | Pixel mapping and DMX patching (pure logic, unit-tested) |
| `public/js/app.js` | The user interface |
| `public/output.html` | Full-screen output window |

Run the tests with `npm test`.

## Ideas for later

Art-Net output, NDI input, multiple layers, cue lists / setlists, MIDI or OSC control (e.g. from ProPresenter or a Stream Deck),
and audio-reactive effects.
