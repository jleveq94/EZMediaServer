// Pixel mapping: turns the composite image into DMX universes for each fixture.
// Pure logic (no DOM) so it can be tested in Node.

// Channel layout tokens (per pixel / per light):
//   R G B  – red, green, blue          W – white (taken out of RGB)
//   A      – amber                     U or UV – ultraviolet (kept off)
//   C M Y  – cyan, magenta, yellow     D – master dimmer (always full)
//   I      – intensity (follows the brightness of the picture, for dimmer-only lights)
//   F      – always full (255)         0 or X – always off
// Written either compactly ("GRB") or space separated, where a number is a fixed
// value, e.g. "D R G B W 0 255" (last channel held at 255).
export const CHANNEL_TYPES = [
  { token: 'R', label: 'Red' }, { token: 'G', label: 'Green' }, { token: 'B', label: 'Blue' },
  { token: 'W', label: 'White' }, { token: 'A', label: 'Amber' }, { token: 'UV', label: 'UV (kept off)' },
  { token: 'C', label: 'Cyan' }, { token: 'M', label: 'Magenta' }, { token: 'Y', label: 'Yellow' },
  { token: 'D', label: 'Master dimmer (full)' }, { token: 'I', label: 'Intensity (follows picture)' },
  { token: '0', label: 'Off / not used (0)' }, { token: '255', label: 'Full (255)' }, { token: 'fixed', label: 'Fixed value…' },
];

export const CHANNEL_PRESETS = [
  { label: 'RGB', value: 'RGB' },
  { label: 'GRB (many pixel strips)', value: 'GRB' },
  { label: 'BRG', value: 'BRG' },
  { label: 'RGBW', value: 'RGBW' },
  { label: 'GRBW', value: 'GRBW' },
  { label: 'Dimmer + RGB', value: 'DRGB' },
  { label: 'Dimmer + RGBW', value: 'DRGBW' },
  { label: 'Dimmer + RGB + Strobe', value: 'DRGB0' },
  { label: 'RGBWA', value: 'RGBWA' },
  { label: 'RGBWAUV', value: 'RGBWAU' },
  { label: 'Dimmer only (white light)', value: 'I' },
];

const LETTERS = 'RGBWAUCMYDIF';
export function parseChannels(str) {
  const s = String(str || 'RGB').toUpperCase().trim();
  const out = [];
  if (/[\s,]/.test(s)) {
    for (const tok of s.split(/[\s,]+/)) {
      if (!tok) continue;
      if (/^\d+$/.test(tok)) out.push(Math.max(0, Math.min(255, parseInt(tok, 10))));
      else if (tok === 'UV') out.push('U');
      else if (tok === 'X') out.push(0);
      else if (LETTERS.includes(tok[0])) out.push(tok[0]);
    }
  } else {
    for (const ch of s.replace(/UV/g, 'U')) {
      if (LETTERS.includes(ch)) out.push(ch);
      else if (ch === '0' || ch === 'X') out.push(0);
    }
  }
  return out.length ? out : ['R', 'G', 'B'];
}

// Fixtures that send DMX (a 'screen' is shown on the HDMI output only).
export const isDmx = (f) => f.type !== 'screen';

export function cellCount(f) {
  if (f.type === 'screen') return 0;
  if (f.type === 'bar') return Math.max(1, f.pixels | 0);
  if (f.type === 'matrix') return Math.max(1, f.cols | 0) * Math.max(1, f.rows | 0);
  return 1;
}

// Normalised (0..1) sample point for every cell of a fixture, in output order.
export function fixtureCells(f) {
  const cells = [];
  if (f.type === 'bar') {
    const n = cellCount(f);
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      cells.push({ x: f.x1 + (f.x2 - f.x1) * t, y: f.y1 + (f.y2 - f.y1) * t });
    }
  } else if (f.type === 'matrix') {
    const cols = Math.max(1, f.cols | 0), rows = Math.max(1, f.rows | 0);
    const wiring = f.wiring || 'rows-snake';
    const start = f.start || 'tl';
    const byRows = wiring.startsWith('rows');
    const snake = wiring.endsWith('snake');
    for (let i = 0; i < cols * rows; i++) {
      let r, c;
      if (byRows) { r = Math.floor(i / cols); c = i % cols; if (snake && r % 2) c = cols - 1 - c; }
      else { c = Math.floor(i / rows); r = i % rows; if (snake && c % 2) r = rows - 1 - r; }
      if (start.includes('r')) c = cols - 1 - c;
      if (start.includes('b')) r = rows - 1 - r;
      cells.push({ x: f.x + ((c + 0.5) / cols) * f.w, y: f.y + ((r + 0.5) / rows) * f.h });
    }
  } else if (f.type === 'light') {
    cells.push({ x: f.x, y: f.y, r: f.size ?? 0.04 });
  }
  return cells;
}

// Works out where every fixture lives in DMX, and flags overlapping addresses.
export function computePatch(fixtures) {
  const patch = new Map();      // id -> { cells: [{u, a}], first, last, conflict }
  const usage = new Map();      // universe -> Int32Array(513) of fixture index+1
  for (let fi = 0; fi < fixtures.length; fi++) {
    const f = fixtures[fi];
    if (!isDmx(f)) continue;
    const chans = parseChannels(f.channels);
    const n = chans.length;
    let u = Math.max(1, f.universe | 0);
    let a = Math.max(1, Math.min(512, f.address | 0 || 1));
    const cells = [];
    let conflict = false;
    for (let i = 0; i < cellCount(f); i++) {
      if (a + n - 1 > 512) { u++; a = 1; } // never split a pixel across universes
      cells.push({ u, a });
      let used = usage.get(u);
      if (!used) { used = new Int32Array(513); usage.set(u, used); }
      for (let k = 0; k < n; k++) {
        const prev = used[a + k];
        if (prev && prev !== fi + 1) {
          conflict = true;
          const other = patch.get(fixtures[prev - 1].id);
          if (other) other.conflict = true;
        }
        used[a + k] = fi + 1;
      }
      a += n;
    }
    const last = cells[cells.length - 1];
    patch.set(f.id, {
      cells, conflict, channelsPerCell: n,
      first: cells[0], last: { u: last.u, a: last.a + n - 1 },
    });
  }
  return { patch, universes: [...usage.keys()].sort((x, y) => x - y) };
}

function sample(img, x, y) {
  const px = Math.max(0, Math.min(img.width - 1, Math.floor(x * img.width)));
  const py = Math.max(0, Math.min(img.height - 1, Math.floor(y * img.height)));
  const i = (py * img.width + px) * 4;
  const a = img.data[i + 3] / 255; // layer pictures can be partly transparent
  return [img.data[i] * a, img.data[i + 1] * a, img.data[i + 2] * a];
}

function sampleArea(img, x, y, r) {
  // average a small grid of points inside the circle
  const steps = 5;
  let R = 0, G = 0, B = 0, n = 0;
  for (let j = 0; j < steps; j++) {
    for (let i = 0; i < steps; i++) {
      const dx = ((i + 0.5) / steps) * 2 - 1, dy = ((j + 0.5) / steps) * 2 - 1;
      if (dx * dx + dy * dy > 1) continue;
      const c = sample(img, x + dx * r, y + dy * r * (img.width / img.height));
      R += c[0]; G += c[1]; B += c[2]; n++;
    }
  }
  return [R / n, G / n, B / n];
}

// Convert an RGB colour to a fixture's channel values.
export function colorToChannels(rgb, chans, out, offset) {
  let [r, g, b] = rgb;
  let w = 0;
  if (chans.includes('W')) { w = Math.min(r, g, b); r -= w; g -= w; b -= w; }
  const amber = Math.max(0, Math.min(r, g * 1.5) - b);
  for (let k = 0; k < chans.length; k++) {
    let v;
    if (typeof chans[k] === 'number') { out[offset + k] = chans[k]; continue; }
    switch (chans[k]) {
      case 'R': v = r; break;
      case 'G': v = g; break;
      case 'B': v = b; break;
      case 'W': v = w; break;
      case 'A': v = amber; break;
      case 'C': v = 255 - rgb[0]; break;
      case 'M': v = 255 - rgb[1]; break;
      case 'Y': v = 255 - rgb[2]; break;
      case 'D': case 'F': v = 255; break;
      case 'I': v = Math.max(rgb[0], rgb[1], rgb[2]); break;
      default: v = 0;
    }
    out[offset + k] = Math.max(0, Math.min(255, Math.round(v)));
  }
}

// Build DMX for every universe from an ImageData-like object {data,width,height}.
// Returns { universes: Map<universe, Uint8Array(512)>, colors: Map<id, [[r,g,b],...]> }
export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  const n = m ? parseInt(m[1], 16) : 0xffffff;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// img: an ImageData-like object, or a function (fixture) -> image, so fixtures can
//      sample different layers.
// level: master intensity 0..1, applied to fixed-colour fixtures (the full picture
//      already has the master applied).
// scaleFor: optional (fixture) -> 0..1 brightness multiplier for the sampled colour.
export function buildDmx(fixtures, img, { patchInfo, identify, level = 1, scaleFor } = {}) {
  const { patch } = patchInfo || computePatch(fixtures);
  const universes = new Map();
  const colors = new Map();
  const now = Date.now();
  for (const f of fixtures) {
    const p = patch.get(f.id);
    if (!p) continue;
    const chans = parseChannels(f.channels);
    const cells = fixtureCells(f);
    const bright = (f.brightness ?? 100) / 100;
    const gamma = f.gamma || 1;
    const ident = identify && identify.get(f.id) > now;
    const fimg = typeof img === 'function' ? img(f) : img;
    const scale = scaleFor ? scaleFor(f) : 1;
    const fc = [];
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      let rgb;
      if (ident) rgb = [255, 255, 255];
      else if (f.enabled === false) rgb = [0, 0, 0];
      else if (f.mode === 'color') rgb = hexToRgb(f.color).map((v) => v * level);
      else if (!fimg) rgb = [0, 0, 0];
      else {
        rgb = cell.r != null ? sampleArea(fimg, cell.x, cell.y, cell.r) : sample(fimg, cell.x, cell.y);
        if (scale !== 1) rgb = rgb.map((v) => v * scale);
      }
      if (!ident) {
        rgb = rgb.map((v) => {
          let x = (v / 255) * bright;
          if (gamma !== 1) x = Math.pow(x, gamma);
          return x * 255;
        });
      }
      fc.push(rgb);
      const { u, a } = p.cells[i];
      let buf = universes.get(u);
      if (!buf) { buf = new Uint8Array(512); universes.set(u, buf); }
      colorToChannels(rgb, chans, buf, a - 1);
    }
    colors.set(f.id, fc);
  }
  return { universes, colors };
}

// Packs universes for the WebSocket: [u16 universe][u16 len][data]...
export function packUniverses(universes) {
  const list = [...universes.entries()];
  const out = new Uint8Array(list.length * (4 + 512));
  const dv = new DataView(out.buffer);
  let off = 0;
  for (const [u, data] of list) {
    dv.setUint16(off, u); dv.setUint16(off + 2, 512);
    out.set(data, off + 4);
    off += 4 + 512;
  }
  return out;
}
