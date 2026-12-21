# What's new in EZ Media Server

Each release's notes are taken from this file when the release is built. Add a `## vX.Y.Z` section before publishing a
new version on GitHub.

## v1.5.1

**Videos start instantly when the console fires them**
- Every video clip is now kept open and waiting on its first frame, so it starts the moment its cue arrives, instead
  of opening the file first. The old picture stays up until the new video has a frame: no flash of black.
- New **Video catch-up (ms)** (Settings → sACN Control Input): a video fired by the console or OSC starts this far in,
  so it lines up with the same video playing in ProPresenter. Clicking a clip still starts it from the top.

## v1.5.0

**Resolume-style features, made simple**

Layers
- More blend modes: Lighten, Darken, Overlay, Soft Light, Difference, Exclusion, Color Dodge, Color, Hue and Luminosity.
- **B** bypass and **S** solo buttons, and **◀ ▶** previous / next clip (keys ← →).
- **⚙ Layer settings:** a transition (Crossfade, Through black, Wipe, Zoom or Cut), a layer effect on everything on
  the layer, and **Autopilot** (next or random clip when the video ends, every N seconds or every N beats).
- The time left on a playing video shows next to its name.

Clips
- New **＋ Text** clips for titles, lyrics and announcements.
- Videos: **when the video ends** (loop, play once and fade out, or hold the last frame), **trim** start and end,
  **resume** where it left off, **sound** with volume, and **sync to the show BPM** (the video lasts 1–64 beats).
- **Click mode:** go live, toggle, or flash (only while held). **Start on the next beat or bar.**
- **Position & size** (move, size, rotate, flip) and **brightness, contrast, saturation** on every clip.
- **Label colours**, and **Copy look / Paste look / Reset look**.
- A **Test Card** colour effect.

Show
- A **BPM bar** for the whole show: type, Tap (key T), ⟲ Sync, ½, ×2 and beat lights. New Ramp (BPM) clips follow it.
- **▦ Test Card** button: a test pattern on the output and the lights, for lining up the wall and checking the patch.
- **Show notes** and a clock.
- **OSC control input** (Settings → OSC Control Input, port 7000): AbleSet, Ableton, QLab or TouchOSC can run cues,
  play clips, change layers, master, BPM and more directly, e.g. `/ez/cuelist/1/cue/2` or `/ez/layer/1/clip 3`.
- **Light delay** (Settings → sACN Output) to line the lights up with a slower LED wall.

## v1.4.5

**Save, Save As, Open, auto save and backups**
- The open show's name is now at the top left, with whether it's saved (*Auto-saved 10:42*, *● Unsaved changes*).
  Click it for Save, Save As, Open and Backups.
- **Save** (⌘S), **Save As…** (⇧⌘S), **Open…** (⌘O) and **New Show** (⌘N), also in the Mac app's File menu and
  Settings → Show File. Keep one show per service or event.
- **Auto save**, on by default, saves every change into the open show straight away. Turn it off to save only when
  you choose. Even then nothing is lost if the Mac shuts down: unsaved changes come back when the app reopens.
- **Backups** every 10 minutes while the show changes (5, 15, 30 or 60 minutes, or off, in Settings), and before you
  open another show or start a new one with unsaved changes. **Backups…** lists them, with **Restore** and **Back up now**.
- Your current show opens as *Untitled* after updating. Use **Save As** once to give it a name.
- Download files now have the version in their name, e.g. `EZ-Media-Server-1.4.5-mac-arm64.dmg`.

## v1.4.4

**BPM effects land on the beat when the console fires them**
- New **Start on the hit** for Ramp (BPM) clips, on by default. When the clip starts (from the console, a cue or a
  click) it snaps in with no fade, and that moment becomes beat 1. Fire it on beat 1 and it lines up with the song,
  with no ⟲ Sync needed.
- New **Beat lag compensation** (Settings → sACN Control Input) adds back the few milliseconds a cue takes to get
  from the console to EZ Media Server.
- Console changes now go out to the lights right away, instead of waiting for the next frame.
- Fixed: the Cuelists panel showed the word "null" when there were no cuelists.

## v1.4.3

**Full screen Stage Designer**
- New **⛶ Full screen** button in the Stage View (or press **F**). The stage fills the whole screen, so moving fixtures
  and building the stage is much easier. Press **Esc** or **✕ Exit full screen** to go back.
- New **▭ Design only** layout hides the 3D view and gives the Stage Designer the full width. **Design + 3D** and
  **3D only** work as before.

## v1.4.2

**More effects, and settings for every clip**
- 10 new color effects: **Strobe**, **Lines**, **Checkerboard**, **Rings**, **Radar Sweep**, **Scanner**, **Iris**,
  **Plasma**, **Starfield** and **Static** (20 in all).
- Every color effect has **Speed** and, where it fits, an **Amount** (number of bars or lines, density, beam width,
  flash length…). Existing effects look the same as before at the default settings.
- Every clip, including videos, pictures and live inputs, now has in its ✎ editor:
  - **Speed:** videos can play slower or faster.
  - **Color:** tint any clip a color, with an amount.
  - **Clip effect:** Hue Shift, Hue Cycle, Strobe, Mirror (left/right or top/bottom), Kaleidoscope, Invert,
    Black & White, Blur and Pixelate, each with its own amount.
  - **Fade time:** give a clip its own fade, used when it goes live and when it fades out, whether that's from the
    app or from a lighting console. Clips without one use the Fade Time slider.

**Cuelists**
- Group looks into cuelists, e.g. one per song, on the Show tab. **● Record cue** saves what's live; **GO** (Space) and
  **◀ Back** (Shift+Space) step through them like a lighting console, and clicking a cue jumps to it.
- Each cue sets, per layer, a clip, **Fade out** or **No change** (tracking), and optionally the layer's opacity, with
  either one fade time for the whole cue or each clip's own fade.

**Run cuelists from the lighting console**
- New option in Settings → sACN Control Input: **Cuelist channels**. It adds channel 12 (cuelist number) and channel
  13 (cue number) to the control fixture, so a console cue can run "cuelist 3, cue 2". Channels 1–11 are unchanged,
  and it's off until you turn it on.

**Move several fixtures at once**
- On Fixtures & Mapping, drag a box or ⌘/Ctrl-click to select several fixtures, then drag them together or nudge
  them with the arrow keys. ⌘/Ctrl+A selects all, and new fixtures from the wizard stay selected.
- With several selected: **Align** (edges or centres), **Spread evenly**, and change *Follows*, *Send with*,
  *Brightness* and *Output enabled* for all of them, or **Flip**, **Identify** and **Remove** them together.

## v1.4.1

**Intel Mac version**
- EZ Media Server now also comes as an Intel Mac app: **EZ-Media-Server-mac-x64.dmg** (macOS 12 Monterey or newer).
  The Apple Silicon download is unchanged.
- **Check for Updates** offers the download that matches your Mac.

## v1.4.0

**Ramp (BPM): a Hog-style tempo effect**
- New colour effect under **＋ Color Effect → Ramp (BPM)**: the inverse ramp from the Hog (snap on, fade out), plus ramp,
  sine, triangle and step waves.
- Type the song's **BPM** or tap it in with **Tap**, and press **⟲ Sync** on beat 1 to line it up. All BPM effects share
  one beat clock, so several of them stay in step.
- Hog-style parameters: **Size**, **Length**, **Offset** (spread across the rig in degrees), **Beats per cycle**
  (¼ beat to 4 bars), **Direction** (left/right, up/down, centre out, outside in) and **Blocks**, so each stick or
  fixture can take its own step.

This release also includes everything from v1.3.1, which was never built: **Art-Net output alongside sACN**, set per
fixture with **Send with**, for gear like the PixelStix processor.

## v1.3.1

**Art-Net output, at the same time as sACN**
- Every fixture now has a **Send with** setting: **sACN** (the default), **Art-Net**, or **sACN + Art-Net**. Set it in the
  Add Fixtures wizard or in the fixture's settings.
- Each universe goes out on the protocol(s) of the fixtures patched into it, so your sACN rig (Netron nodes and so on)
  and Art-Net-only gear (like the ProChurchLights PixelStix processor) run side by side.
- Give an Art-Net fixture a **Controller IP** to send straight to its node or processor (most reliable). Without one,
  Art-Net is broadcast on the lighting network.
- Standard Art-Net numbering: universe 1 in EZ Media Server goes out as Art-Net 0 (`0:0:0`), the same as LightKey and most
  consoles. This can be changed in **Settings → Art-Net Output**, which also lists exactly what each universe goes out as
  and where it is sent.
- The status bar and the *Universes in use* panel show how many universes go out on sACN and on Art-Net.
- The README has a step-by-step PixelStix (480CH D mode) setup: 40 pixels per stick, **Fill each universe**
  (4 sticks per universe at 1, 121, 241, 361), and the matching processor settings.

**Fixes**
- The *Universes in use* panel no longer shows a stray "null".

Existing shows are unchanged: all fixtures keep sending sACN until you switch one to Art-Net.

## v1.3.0

**Stage Designer** (🎭 Stage View)
- A top and front drawing of your stage next to the live 3D view. Drag fixtures to where they really hang, in metres or feet.
- Pixel bars by their two ends (with length, *Stand up*, *Lay flat*, *On the floor*), lights with height and pan/tilt,
  LED walls with size and angle.
- Scenery: risers, truss, walls/flats, pillars and labels. Lights dropped on a truss hang from it; floor fixtures step
  up onto risers.
- Import a front photo or a floor plan to trace your stage.
- **⇄ Match video to stage** maps the video onto each fixture by where it really is (with undo).
- Select several fixtures to spread them evenly or line up their height and depth.
- Stage size moved from Settings into the Stage View panel.

## v1.1.0

- **Check for Updates** in Settings and the app menu, with a top-bar badge when a new version is out.
- Add Fixtures: **Fill each universe** packs as many fixtures into a universe as fit, without any of them crossing into
  the next one.

## v1.0.0

- First release: video, image, live-input and colour-effect clips on layers, pixel mapping to sACN, Add Fixtures wizard
  with a fixture library, 3D stage visualizer, Output Window for LED walls and projectors, and sACN control input so
  LightKey can trigger clips and layers.
- Fixed a crash when quitting while lights were running.
