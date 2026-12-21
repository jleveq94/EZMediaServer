# EZ Media Server

A simple, church-friendly alternative to Resolume Arena for **driving lights from video**.
Play worship backgrounds, video files, colour effects or a live camera feed, and EZ Media Server
pixel-maps the picture onto your pixel bars (like ProChurchLights Pixel Stix), pars/washes and LED matrices over **sACN (E1.31)**.
It also feeds your **LED wall / projector** through a full-screen output, and shows everything in a **3D stage visualizer**.

- **A real Mac app** for Apple Silicon and Intel Macs (Mac mini, MacBook, iMac) that runs happily alongside **LightKey**.
- **Add fixtures in a few clicks**: pick what it is, how many, and where it hangs. The app works out the DMX addresses.
- **See it before Sunday**: the 3D Stage View shows your stage with every fixture lit by the media.
- **Layers**: e.g. a background on the LED wall while the pixel sticks run their own look.
- **Run it from LightKey**: LightKey cues can trigger clips, fade layers and set the master over sACN.
- **Named shows with auto save and backups**: Save, Save As and Open shows (e.g. one per service), auto save, and a backup
  every 10 minutes. Everything is kept in `~/Documents/EZ Media Server`.

---

## Install on your Mac

### Option A – download the app (easiest)
1. Open the **[latest release](https://github.com/jleveq94/EZMediaServer/releases/latest)** and download the file for
   your Mac (the version number is in the name, e.g. `EZ-Media-Server-1.4.5-mac-arm64.dmg`):
   - Apple Silicon (M1, M2, M3, M4…): **EZ-Media-Server-<version>-mac-arm64.dmg**
   - Intel (macOS 12 Monterey or newer): **EZ-Media-Server-<version>-mac-x64.dmg**

   Not sure which? Apple menu → **About This Mac**: "Chip: Apple…" is Apple Silicon, "Processor: Intel…" is Intel.
   That link always opens the newest release (all releases: <https://github.com/jleveq94/EZMediaServer/releases>).
2. Open the `.dmg` and drag **EZ Media Server** into **Applications**.
3. First launch: the app isn't signed with a paid Apple developer certificate, so macOS will block it the first time.
   Open it once, then go to **System Settings → Privacy & Security**, scroll down and click **Open Anyway**.
   (Alternatively run `xattr -cr "/Applications/EZ Media Server.app"` in Terminal.)
4. Allow **camera** access when asked (needed for capture cards), and allow **local network** access (needed for sACN).

**Updates:** the app checks for a newer release when it starts and shows **⬆ Update available** in the top bar if there is
one. You can also check any time with **Settings → Updates → Check for Updates** (or the *EZ Media Server* menu).
To update, download the new .dmg, quit the app, and drag the new one into Applications (choose *Replace*). Your show,
fixtures and media are kept.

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

### Control EZ Media Server from LightKey (sACN input)

Let one operator run everything from LightKey: its cues pick clips and fade layers in EZ Media Server.

1. In EZ Media Server → **Settings → sACN Control Input**, tick **Let a lighting console control EZ Media Server**.
   Pick a **control universe** that nothing else uses (default **100**) and a start address (default **1**).
2. In LightKey, add a generic/custom fixture with **11 channels** at that universe and address, and make sure that
   universe is output over **sACN**. With both apps on the same Mac, multicast works. Otherwise send it to the Mac's IP address.
3. The status turns green ("Receiving from …") and the top bar shows **⇄ LightKey**.

| Channel | Does | Values |
|---|---|---|
| 1 | Master intensity | 0–255 = 0–100 % |
| 2 | Fade time | 0–255 = 0–10 seconds |
| 3 | Speed | 0 = 10 %, 128 = 100 %, 255 = 300 % |
| 4 | Layer 1 clip | 0 = clear the layer, 1, 2, 3 … = that clip (numbers are shown on the clips) |
| 5 | Layer 1 opacity | 0–255 = 0–100 % |
| 6 / 7 | Layer 2 clip / opacity | |
| 8 / 9 | Layer 3 clip / opacity | |
| 10 / 11 | Layer 4 clip / opacity | |
| 12 | Cuelist *(only with "Cuelist channels" on)* | 0 = keep the current cuelist, 1, 2, 3 … = that cuelist (numbers are shown in the cuelist picker) |
| 13 | Cue *(only with "Cuelist channels" on)* | 0 = nothing, 1, 2, 3 … = run that cue |

**Cuelist channels** (Settings → sACN Control Input → *Cuelist channels*) add channels 12 and 13, so a console cue can
run "cuelist 3, cue 2" directly. Make sure the two extra channels are free on the console. Like the other channels,
cue 13 acts when its value changes: to fire the same cue twice in a row, go through 0 (or another cue) in between.

For example, a LightKey cue "Worship" that sets channel 4 to **1** and channel 6 to **3** puts clip 1 on the Background layer
and clip 3 on layer 2.

A channel does something only when its value **changes**, so the buttons and sliders in EZ Media Server keep working
too: whichever moved last wins. When LightKey starts sending, its first values are just noted, so nothing jumps
when you connect. Settings shows a live monitor of every control channel and what it's currently selecting.

**Tight timing (BPM effects fired from the console):** a control change goes live within a few milliseconds of
reaching EZ Media Server. To keep it tight on the console side:
- Give the EZ Media Server fixture's channels **0 time** in the cue (Hog: select the fixture, `Time 0 Enter`), so the
  value jumps instead of fading through other clip numbers.
- Leave the ramp clip's **Start on the hit** on, and set **Beat lag compensation** for the rest of the delay.

**Videos in sync with ProPresenter (or anything else playing the same video):** every video clip in the show is kept
open and waiting on its first frame, so it starts the moment its cue arrives, and the old picture stays up until the new
video has a frame (never a flash of black). A cue still takes a little time to get here (ProPresenter → Companion →
Hog → sACN), so set **Video catch-up (ms)** (Settings → sACN Control Input): a video fired by the console or OSC starts
that far in, so it catches up with the other copy. Start at 0 and raise it in steps of 25–50 ms until the two match.
Clicking a clip in EZ Media Server itself always starts it from the top.

For the tightest timing, cut out hops: in the same Companion button that fires the Hog cue, add an **OSC** action that
sends `/ez/layer/1/clip 3` (layer and clip numbers as in EZ Media Server) straight to this Mac on the OSC port. Then the
video doesn't wait for the Hog at all, and the lights still follow the Hog.

---

## 1. Network (Settings)

| Setting | What to choose |
|---|---|
| **Send mode** (sACN) | **Multicast** works with nearly every sACN pixel controller. Use **Unicast** (with the controller's IP) if multicast doesn't get through. |
| **Network adapter** | The Ethernet port plugged into the lighting network. |
| **Frame rate** | 40 fps is a good default. |
| **Priority** | 100 is standard. Only change it if you deliberately want EZ Media Server to override another sACN source on the same universe. |

The Mac's IP address must be on the same subnet as your pixel controller (for example both `192.168.1.x`).

### sACN and Art-Net at the same time

Every fixture has a **Send with** setting: **sACN** (the default), **Art-Net**, or **sACN + Art-Net**. Set it when you
add fixtures or in the fixture's settings. Each universe goes out on the protocol(s) of the fixtures patched into it, so
your sACN rig (e.g. Netron nodes) and Art-Net-only gear (e.g. the PixelStix processor) run side by side.

- **Controller IP:** give an Art-Net fixture its node's or processor's IP to send straight to it (most reliable).
  Without one, Art-Net is broadcast on the lighting network (Settings → Art-Net Output shows the address).
- **Universe numbering:** Art-Net counts universes from 0. By default universe 1 in EZ Media Server goes out as Art-Net 0
  (`0:0:0`), the same as LightKey and most consoles. Settings → Art-Net Output lists exactly what each universe goes out as.
- Art-Net uses the same network adapter as sACN.

**Example: ProChurchLights PixelStix (480CH D mode)**
1. Add Fixtures → **Pixel Bar**, *Pixels per bar* **40**, *First universe* e.g. **11**, address **1**, **Fill each universe**,
   *Send with* **Art-Net**, *Controller IP* = the processor's IP. That patches 4 sticks per universe at 1, 121, 241, 361.
2. On the processor: **DMX CH MODE** 4x480CH D, **DMX ADDRESS** 1, **LENGTH** 4M, and in **NETWORK SETUP** set its IP and
   **UNIVERSE** to the first universe minus 1 (here **010**). Output ports 1–4 then play universes 11–14.
3. Wire each output in order: output 1 = the first 4 sticks in the patch, output 2 = the next 4, and so on.
(480CH S mode: *Pixels per bar* 80; 2 sticks per universe.)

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
4. **Addresses:** enter the first universe/address, then choose how to patch them:
   - **Each on its own universe:** every fixture starts at address 1 of a new universe (usual for pixel controllers).
   - **Fill each universe:** fits as many fixtures into a universe as possible, without any fixture crossing into the
     next universe. For example, 60-pixel RGB bars (180 channels each) go 2 per universe, and 7-channel pars go 73 per universe.

   The wizard shows a **patch list** (Fixture → Universe → Address) to set on your lights or pixel controller.

Then **drag fixtures on the picture** to line them up with where they really are on stage. The colours you see on each
pixel are exactly what's being sent.

**Moving several at once:**
- **Select several:** drag a box around them on empty space, or ⌘/Ctrl-click to add or remove one. Shift-drag adds a
  box to what's already selected. In the Fixtures list, Shift-click selects a range and ⌘/Ctrl-click adds one.
  ⌘/Ctrl+A selects all. Fixtures you just added stay selected, so you can drag the whole batch into place.
- **Move:** drag any selected fixture to move them all. Arrow keys nudge (Shift = bigger steps).
- **Line up:** with several selected, the panel has **Align** (left, centre, right, top, middle, bottom) and
  **Spread evenly** (across or down).
- **Change together:** *Follows*, *Send with*, *Brightness*, *Output enabled*, **Flip Direction**, **Identify** and
  **Remove** apply to all of them.

Per-fixture settings:
- **Shows:** *the video* (pixel-mapped) or *a fixed colour*. Handy for lights that should just hold a colour.
- **Brightness**, **Colour response** (choose *Pixel LEDs (gamma 2.2)* for smooth pixel fades), **Controller IP** (optional unicast).
- **Distance from back wall** and **Pointing** (for lights): only used by the 3D view until you place the fixture in the Stage Designer (🎭 Stage View), where its real position and pointing are set.
- **💡 Identify** flashes the fixture white for 3 seconds. **⇅ Flip Direction** swaps which end of a bar is pixel 1 (green handle).
- Overlapping addresses are flagged in red.

> Pixel counts and colour order vary by product. Check your Pixel Stix / pixel controller documentation for the number of
> pixels per stick and how its universes are laid out, and enter the same values here. If red shows as green, try **GRB**.

## 3. Build your stage (🎭 Stage View)

The Stage View has a **Stage Designer** (a drawing of your stage) next to a live **3D view**. Put every fixture where it
really hangs, and the 3D view shows what your looks will do on the real rig.

**Designer basics**
- **Top (plan)** looks down on the stage: use it for where things stand and how far they are from the back wall.
  **Front** looks at the stage from the audience: use it for how high things are.
- Click to select, drag to move. Shift-click (or Shift-drag a box) to select several and move them together.
- Drag empty space to pan, scroll to zoom, double-click (or **⤢ Fit**) to see the whole stage. Arrow keys nudge.
  Positions snap to 10 cm (or ½ ft); hold **Alt** while dragging to place freely.
- Pick **metres or feet**, and set the stage width and depth, in the panel on the right (click empty space to see it).
- Need more room? Click **▭ Design only** to hide the 3D view, and **⛶ Full screen** (or press **F**) to fill the whole
  screen with the stage. Press **Esc** (with nothing selected) or **✕ Exit full screen** to go back.

**Fixtures**
- **Pixel bars:** drag the white and green dots to set the ends (green = pixel 1). Type the real **Length**, then use
  **↕ Stand up**, **↔ Lay flat** and **⤓ On the floor**.
- **Lights:** set **Height**, then **Pan/Tilt** or a preset (*Straight down*, *Toward the audience*…). In the Top view,
  drag the yellow dot to turn the light.
- **LED walls / matrices:** set width, height and **Turned** angle (or drag the white dot in the Top view).
- Several selected: **↔ Spread evenly**, **Same height**, **Same depth**, or point all the lights at once.
- **↺ Reset position** puts a fixture back where it sits on the video picture.

**Scenery:** add **Risers**, **Truss**, **Walls/flats**, **Pillars** and **Labels** (e.g. "Pulpit", "Drums") from the
toolbar. Drop a light onto a truss in the Top view and it hangs from it; things standing on the floor step up onto risers.
Select scenery and press Delete to remove it, or Ctrl/⌘-D to duplicate it.

**Build it from a photo:** click **📷 Photo…**
- **Front photo:** a phone photo of the stage taken from the middle of the room. It goes behind the Front view: drag and
  resize it until the stage floor and width line up, click **Done**, then drag each fixture over the real one.
- **Floor plan:** a drawing of the stage from above (or an overhead photo). It goes behind the Top view (and on the 3D
  floor), so you can trace risers, truss and where everything stands.
- Photos are kept in `~/Documents/EZ Media Server/Stage Photos`. Show export does not include them.

**⇄ Match video to stage:** makes each fixture show the part of the video that matches where it really is, as seen from
the audience. A sweep across the picture then sweeps across your real rig. Choose *Spread the picture over the rig*
(best for pixel bars and lights) or *Picture covers the whole stage*. You can undo it from the Stage panel.

**3D view:** drag to orbit, scroll to zoom, right-drag to pan, or use **Front / Side / Top**. Pixel bars glow pixel by
pixel, pars throw coloured beams (adjust **Haze**), and matrices and LED walls show the video. Use **▣ 3D only** for a big
3D view. On the Show tab, the preview has a **Video | Stage** switch so you can watch the stage while you run the service.

## 4. Run the show (Show tab)

### Layers
The Show tab is a stack of **layers**, top to bottom like Resolume (Layer 1 is the bottom). Each layer plays one clip at a time with its
own crossfade, then the layers are mixed together:

- **Opacity** and **blend mode** for each layer: Normal, Add, Screen, Multiply, Lighten, Darken, Overlay, Soft Light,
  Difference, Exclusion, Color Dodge, Color, Hue and Luminosity.
- **B** (bypass) hides a layer without stopping its clip. **S** (solo) shows only that layer (and any other soloed ones).
- **◀ ▶** play the previous / next clip on the layer (keys **← →** on the selected layer).
- A playing video shows the **time left** next to its name (yellow in the last 10 seconds).
- **⚙ Layer settings:**
  - **Transition:** Crossfade, Through black, Wipe (left → right or bottom → top), Zoom or Cut. It takes the clip's fade time.
  - **Layer effect:** any clip effect (Hue Shift, Strobe, Mirror, Kaleidoscope, Invert, Black & White, Blur, Pixelate…) on
    everything on the layer.
  - **Autopilot:** the layer plays the next (or a random) clip by itself: when the video ends, every so many seconds, or
    every so many beats of the show BPM. Start one clip, and it keeps going. The ⚙ button reads **⚙ Auto** while it's on.
- **🖥 On LED wall / 💡 Lights only:** a layer can be left off the Output Window. A new show starts with
  **Background** (on the LED wall) and **Lights only** (not on the wall), so the pixel sticks can run their own look
  without it appearing on the screen.
- **Fixtures choose what they follow** (fixture settings → *Follows*): *All layers* (the full mix) or one specific layer.
  A fixture that follows a layer is also dimmed by that layer's opacity and the master.
- ■ fades a layer out. ▲▼ reorder layers. Click a layer to select it, and new clips are added to the selected layer.
  Drag clips between layers.

### Clips
- **Clips:** click to go live on their layer with a crossfade (**Fade Time**). Keys **1–9** trigger clips on the selected layer.
  - **＋ Video / Image:** upload MP4/MOV/WebM or images, or drag files onto the clips area (stored in `~/Documents/EZ Media Server/Media`).
  - **＋ Live Input:** cameras and HDMI/SDI capture cards (Blackmagic, Elgato, Magewell…).
  - **＋ Text:** a title, lyric, welcome or announcement: font, size, colour, bold, shadow, a background colour (or
    see-through, so it sits over the layers below), left / centre / right, and top / middle / bottom (lower third).
  - **＋ Color Effect:** 20 built-in looks with no media needed: wash, solid, gradient, rainbow, breathe, twinkle,
    chase, rising glow, candle, BPM ramp, strobe, lines, checkerboard, rings, radar sweep, scanner, iris, plasma,
    starfield and static, plus a **Test Card**. Each has its own colors, **Speed** and an **Amount** (bars, density, beam width, … whatever
    fits that effect; double-click a slider to reset it).
  - **Every clip** (video, image, live input or effect) has its own settings in its ✎ editor:
    - **Label colour:** a coloured stripe on the clip, to find it quickly (e.g. red = walk-in, blue = worship).
    - **Speed:** playback speed for videos, animation speed for effects.
    - **Videos:** **When the video ends**: Loop, Play once then fade out, or Play once and hold the last frame.
      **Trim** (start / end in seconds, **⏱ Now** takes the time the playing video is at). **Resume where it left off**.
      **Play sound** with a volume (off by default). **Sync to the show BPM**: the video is sped up or slowed down to
      last exactly 1–64 beats, so loops stay in time with the song.
    - **Playing:** **Click** to *Go live* (click again restarts), *Toggle* (click again fades it out) or *Flash* (shows
      only while you hold the mouse or the number key, then goes back to what was playing). **Start** *straight away*,
      *on the next beat* or *on the next bar* of the show BPM (the clip blinks orange while it waits). Clips fired by
      a console, OSC or a cue always start straight away.
    - **Position & size:** left / right, down / up, size, rotate, and flip.
    - **Color:** brightness, contrast and saturation, and a tint color and tint amount, which recolor the clip while
      keeping its light and dark.
    - **Clip effect:** Hue Shift, Hue Cycle, Strobe, Mirror, Kaleidoscope, Invert, Black & White, Blur or
      Pixelate, each with its own amount.
    - **Look:** **Copy look** / **Paste look** copies the effect, colour, position and size from one clip to another.
      **Reset look** goes back to the original picture.
    - **Fade:** an own fade time, used when that clip goes live and when it fades out (from the app, a key or
      the console). Clips without one use the Fade Time slider.
  - **Ramp (BPM)** is a Hog-style tempo effect. New ramps **follow the show BPM** (the BPM bar); untick that to give a
    clip its own BPM. Press **⟲ Sync** on beat 1 (or use Start on the hit, below), and it stays locked to the song. Settings:
    - **Wave:** ramp inverse (snap on, fade out), ramp, sine, triangle or step.
    - **Beats per cycle:** ¼ beat up to 4 bars.
    - **Size:** how far it goes from Color 1 to Color 2.
    - **Length:** the part of each cycle the wave runs for.
    - **Offset:** the phase spread across the rig in degrees.
    - **Direction:** which way the wave travels.
    - **Blocks:** groups the picture so each fixture steps together, e.g. 4 blocks across 4 PixelStix with 360° offset
      gives 0°, 90°, 180°, 270°, like a Hog per-fixture offset.

    Every BPM effect shares one beat clock, and the Speed fader does not change them.

    **Start on the hit** (on by default): when the clip starts, it snaps in with no fade and that moment becomes
    beat 1. So if your console fires the cue on beat 1 (for example a Hog cue fired by AbleSet over OSC), the ramp
    lands on the music with no ⟲ Sync needed. If the ramps still land just after the beat, raise **Beat lag
    compensation** under Settings → sACN Control Input in steps of 10–20 ms until they line up.
  - **✎** edits a clip (colours, speed, fit, loop, duplicate, delete). Drag to reorder.
- **Master Intensity**, **Speed**, **Fade to Black** (Esc) and **Blackout** (B).
- **BPM bar** (Live Controls): the show's tempo. Type it, **Tap** it (or key **T**), **⟲ Sync** on beat 1, **½** and **×2**.
  The four lights flash on each beat (red on beat 1). BPM effects that follow the show, clips that start on the beat,
  autopilot in beats and videos synced to the beat all use it.
- **▦ Test Card** puts a test pattern (grid, colour bars, coloured corners, the resolution) on the output **and** the
  lights, over everything, for lining up the LED wall and checking the patch. Press it again to go back.
- **📝 Show notes** (under Live Controls) for the running order or reminders. They're saved with the show.
- The clock (top right) shows the time of day.

### Cuelists

Group looks into **cuelists**, for example one per song or service element, and step through them like a lighting console.
- **＋** makes a cuelist. Pick one from the list, and use ✎ to rename, ⧉ to copy and 🗑 to delete it.
- Set up a look with the clips (any layers), then press **● Record cue**. The new cue goes after the current one.
- **GO** (or **Space**) runs the next cue, and **◀ Back** (Shift+Space) the previous one. Click any cue to jump to it.
  The running cue is green and the next one has an orange edge.
- **✎** on a cue edits its name, a **fade time for the whole cue** (off = each clip's own fade), and for each layer which
  clip plays, **Fade out**, or **No change** (that layer is left as it is, like tracking), plus the layer's opacity.
  **Update from live** re-records it from what's playing now, and ↑ ↓ move it.
- A clip that is already playing when its cue runs keeps playing (it doesn't restart).

### OSC control (AbleSet, Ableton, QLab, TouchOSC)

EZ Media Server can take OSC straight from AbleSet, so the music can fire video and light looks without going through
the Hog. Turn it on in **Settings → OSC Control Input** (default UDP port **7000**) and send OSC to this Mac's IP address
(or `127.0.0.1` from the same Mac). The **⇄ OSC** badge at the top turns green, and the Settings panel shows the last
message received. Numbers start at 1. Values can be 0–1 or 0–100.

| Send | Does |
|---|---|
| `/ez/cue/go` · `/ez/cue/back` | GO / back on the active cuelist |
| `/ez/cue 3` (or `/ez/cue/3`) | Run cue 3 of the active cuelist |
| `/ez/cuelist/2/cue/5` | Run cue 5 of cuelist 2 |
| `/ez/cuelist 2` | Make cuelist 2 the active one |
| `/ez/layer/1/clip 3` (or `/ez/layer/1/clip/3`) | Play clip 3 on layer 1 (`0` fades the layer out) |
| `/ez/layer/1/clear` · `/next` · `/prev` | Fade out / next / previous clip on layer 1 |
| `/ez/layer/1/opacity 0.5` | Layer 1 opacity |
| `/ez/layer/1/bypass 1` · `/solo 1` | Bypass or solo layer 1 (`0` = off) |
| `/ez/clip "Worship Wash"` | Play the clip with that name |
| `/ez/master 0.8` · `/ez/fade 2` · `/ez/speed 1.5` | Master, fade time (s), speed |
| `/ez/blackout 1` · `/ez/fadeblack` | Blackout on/off (no value = toggle), fade everything to black |
| `/ez/bpm 128` · `/ez/tap` · `/ez/sync` | Set the show BPM, tap tempo, "this moment is beat 1" |
| `/ez/testcard 1` | Test card on (`0` = off) |

Buttons that send `1` when pressed and `0` when let go only act on the `1`. In AbleSet, add an OSC action to a song's
section or cue (e.g. `/ez/cuelist/1/cue/2` at the chorus) and point it at this Mac and port. A BPM effect started from
OSC on the downbeat lands on the beat (Start on the hit), and `/ez/bpm` at the start of each song keeps the show BPM right.

## 5. LED wall / projector (Output Window)

Click **🖥 Output Window**. In the Mac app it opens **full screen on the external display** automatically (choose which in
Settings → *Output Window screen*). Set **Output resolution** to 1920 × 1080 for an LED wall processor.
Add a **Video Screen** fixture to see the wall in the Stage View.

**Light delay** (Settings → sACN Output) holds the light output back by up to 1 second, so the lights change at the same
moment as an LED wall processor or projector that adds a few frames of delay.

## 6. Saving your show

The name of the open show is at the top left, next to the logo, with whether it's saved (for example *Sunday Service ·
Auto-saved 10:42*, or *● Unsaved changes*). Click it for Save, Save As, Open and Backups. Everything is also in
Settings → **Show File**, and in the Mac app's **File** menu.

| | Mac app | Does |
|---|---|---|
| **Save** | ⌘S | Saves into the open show. An untitled show asks for a name first. |
| **Save As…** | ⇧⌘S | Saves under a new name (e.g. *Christmas Eve*) and keeps working on that one. |
| **Open…** | ⌘O | Lists your saved shows, newest first. |
| **New Show** | ⌘N | Starts an empty, untitled show. Media files stay on disk. |
| **Backups…** | | Lists the backups, with **Restore** and **Back up now**. |

- **Auto save** (on by default, Settings → Show File) saves every change into the open show straight away. Turn it off
  to experiment and save only when you choose; the show then reads *● Unsaved changes* until you press ⌘S.
- **Nothing is lost if the Mac shuts down**, even with auto save off: the app reopens with your unsaved changes.
- **Backups:** every 10 minutes (change it, or turn it off, in Settings → Show File) a copy is made if anything changed,
  and also before you open another show or start a new one with unsaved changes. The newest 50 per show are kept.
  **Restore** loads one; press **Save** to put it back into its show.
- Shows are kept in `~/Documents/EZ Media Server/Shows`, backups in `~/Documents/EZ Media Server/Backups/<show name>`.
  **Export Show** / **Import Show** move a show to another computer.

---

## Troubleshooting

- **Nothing on the lights?** Check the status dot (top right) is green with packets/s. Check the network adapter, that the
  controller is in **sACN / E1.31** mode with matching universes, and try **Unicast** with the controller's IP.
- **Lights flicker between two looks?** LightKey (or a console) is sending the same universe. Separate the universes.
- **Video won't play:** use MP4 (H.264/HEVC), MOV (H.264/ProRes) or WebM. Convert others with HandBrake (free).
- **Back up / move:** Settings → **Export Show**, and copy the `Media` folder (Settings → 📂 Media Folder).
- **Changed something by mistake?** Settings → **🕘 Backups…** and restore one from before.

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
                                       • listens for a control universe (LightKey)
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
| `public/js/control.js` | sACN control input → actions (unit-tested) |
| `public/js/visualizer.js` | 3D stage view |
| `public/js/app.js` | User interface |

Development: `npm install`, `npm run app` (desktop app), `npm start` (browser), `npm test`, `npm run dist:mac` (build `.dmg`).
The GitHub Actions workflow in `.github/workflows/build-mac.yml` builds, tests and launch-checks the Mac app on every push
(the .dmg is under the run's *Artifacts*).

**Making a release:** bump nothing by hand, just push a version tag:
```bash
git tag v1.0.1
```
```bash
git push origin v1.0.1
```
The workflow builds the app with that version, launch-tests it, and publishes a GitHub Release. The download link above
then points to it. If something goes wrong during a service, details are written to `~/Documents/EZ Media Server/error-log.txt`.

Third-party: [three.js](https://threejs.org) (MIT) is bundled in `public/vendor/three`.

## Ideas for later

Art-Net input, NDI / Syphon input, MIDI control (Stream Deck), Ableton Link, audio-reactive effects, multiple output
screens with slices and warping, and a signed and notarized build (needs an Apple Developer account).
