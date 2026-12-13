// sACN control input: turns DMX channels from a lighting console (e.g. LightKey)
// into actions. Pure logic, so it can be unit-tested.
//
// Channel map (relative to the start address):
//   1  Master intensity        0–255 → 0–100 %
//   2  Fade time               0–255 → 0–10 s
//   3  Speed                   0 = 10 %, 128 = 100 %, 255 = 300 %
//   4  Layer 1 clip            0 = clear (fade out), 1–255 = clip number in that layer
//   5  Layer 1 opacity         0–255 → 0–100 %
//   6/7  Layer 2 clip / opacity
//   8/9  Layer 3 clip / opacity
//   10/11 Layer 4 clip / opacity
// A channel only does something when its value CHANGES, so the app's own
// buttons and sliders keep working alongside the console.

export const CONTROL_LAYERS = 4;
export const CONTROL_CHANNEL_COUNT = 3 + CONTROL_LAYERS * 2;

export function controlChannelMap() {
  const list = [
    { offset: 0, label: 'Master intensity', range: '0–255 = 0–100 %' },
    { offset: 1, label: 'Fade time', range: '0–255 = 0–10 seconds' },
    { offset: 2, label: 'Speed', range: '0 = 10 %, 128 = 100 %, 255 = 300 %' },
  ];
  for (let i = 0; i < CONTROL_LAYERS; i++) {
    list.push({ offset: 3 + i * 2, label: `Layer ${i + 1} clip`, range: '0 = clear, 1, 2, 3… = clip number', layer: i });
    list.push({ offset: 4 + i * 2, label: `Layer ${i + 1} opacity`, range: '0–255 = 0–100 %', layer: i });
  }
  return list;
}

export const dmxToPercent = (v) => Math.round((v / 255) * 100);
export const dmxToFade = (v) => Math.round((v / 255) * 100) / 10;
export function dmxToSpeed(v) {
  return Math.round(v <= 128 ? 10 + (v / 128) * 90 : 100 + ((v - 128) / 127) * 200);
}

export class ControlInput {
  constructor() { this.prev = null; }
  reset() { this.prev = null; }

  // data: array/Uint8Array of 512 values; address: 1-based start address.
  // Returns the actions caused by channels that changed since the last call.
  // The very first packet only records the starting values.
  process(data, address = 1) {
    const base = Math.max(1, Math.min(512 - CONTROL_CHANNEL_COUNT + 1, address | 0)) - 1;
    const now = [];
    for (let k = 0; k < CONTROL_CHANNEL_COUNT; k++) now.push(data[base + k] | 0);
    const prev = this.prev;
    this.prev = now;
    if (!prev) return [];
    const actions = [];
    const changed = (k) => now[k] !== prev[k];
    if (changed(0)) actions.push({ type: 'master', value: dmxToPercent(now[0]) });
    if (changed(1)) actions.push({ type: 'fade', value: dmxToFade(now[1]) });
    if (changed(2)) actions.push({ type: 'speed', value: dmxToSpeed(now[2]) });
    for (let i = 0; i < CONTROL_LAYERS; i++) {
      // opacity first, so "fade layer up + pick clip" in one cue looks right
      if (changed(4 + i * 2)) actions.push({ type: 'opacity', layer: i, value: dmxToPercent(now[4 + i * 2]) });
      if (changed(3 + i * 2)) actions.push({ type: 'clip', layer: i, number: now[3 + i * 2] });
    }
    return actions;
  }

  values() { return this.prev ? [...this.prev] : null; }
}
