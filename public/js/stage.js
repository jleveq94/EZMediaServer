// Stage geometry shared by the 2D Stage Designer, the 3D visualizer and the app.
//
// Stage coordinates are metres:
//   x  across the stage, 0 = centre, + = stage left as seen from the audience (right side of the picture)
//   y  height above the stage floor
//   z  distance from the back wall toward the audience (the stage edge is at z = depth)
//
// Every fixture has a mapping position (where it samples the video, 0..1 on the picture) and
// a stage position (where it really hangs). Until a fixture is placed on the stage, its stage
// position is worked out from its mapping position, with the picture spread across the back wall.

export const FT = 0.3048;

export function stageDims(stage = {}) {
  const width = Number(stage.width) || 12;
  const depth = Number(stage.depth) || 8;
  return { width, depth, picH: width * 9 / 16 };
}

// Pointing presets for lights, as pan/tilt in degrees.
// pan: 0 = toward the audience, 90 = toward stage left (+x), 180 = toward the back wall
// tilt: 0 = level, -90 = straight down, +90 = straight up
export const AIM_PRESETS = {
  audience: { pan: 0, tilt: -24, label: 'Toward the audience' },
  down: { pan: 0, tilt: -85, label: 'Straight down' },
  up: { pan: 180, tilt: 83, label: 'Up the wall (uplight)' },
  wall: { pan: 180, tilt: -14, label: 'At the back wall' },
};

export function aimVector(pan = 0, tilt = 0) {
  const p = (pan * Math.PI) / 180, t = (tilt * Math.PI) / 180;
  return { x: Math.sin(p) * Math.cos(t), y: Math.sin(t), z: Math.cos(p) * Math.cos(t) };
}

const r3 = (v) => Math.round(v * 1000) / 1000;

/** Stage position worked out from the mapping position (used until a fixture is placed). */
export function autoPlace(f, stage) {
  const { width: W, picH: H } = stageDims(stage);
  const z = f.z ?? 0.3;
  const sx = (x) => (x - 0.5) * W, sy = (y) => (1 - y) * H;
  if (f.type === 'bar') return { x1: sx(f.x1), y1: sy(f.y1), z1: z, x2: sx(f.x2), y2: sy(f.y2), z2: z };
  if (f.type === 'light') {
    const a = AIM_PRESETS[f.aim] || AIM_PRESETS.audience;
    return { x: sx(f.x), y: sy(f.y), z, pan: a.pan, tilt: a.tilt };
  }
  // matrix / screen: centre and size
  return { x: sx(f.x + f.w / 2), y: sy(f.y + f.h / 2), z, w: f.w * W, h: f.h * H, yaw: 0 };
}

/** Where the fixture really is on stage. */
export function placeOf(f, stage) {
  return f.place ? { ...autoPlace(f, stage), ...f.place } : autoPlace(f, stage);
}

/** Gives the fixture its own stage position (a copy of where it currently shows). */
export function ensurePlace(f, stage) {
  if (!f.place) f.place = autoPlace(f, stage);
  return f.place;
}

/** Bar pixel i of n in stage coordinates. */
export function barPoint(p, i, n) {
  const t = (i + 0.5) / n;
  return { x: p.x1 + (p.x2 - p.x1) * t, y: p.y1 + (p.y2 - p.y1) * t, z: p.z1 + (p.z2 - p.z1) * t };
}

/** Moves a placement by dx, dy, dz metres. */
export function movePlace(f, p, dx = 0, dy = 0, dz = 0) {
  if (f.type === 'bar') {
    p.x1 = r3(p.x1 + dx); p.x2 = r3(p.x2 + dx);
    p.y1 = r3(p.y1 + dy); p.y2 = r3(p.y2 + dy);
    p.z1 = r3(p.z1 + dz); p.z2 = r3(p.z2 + dz);
  } else { p.x = r3(p.x + dx); p.y = r3(p.y + dy); p.z = r3(p.z + dz); }
}

/** Centre of a placement. */
export function placeCentre(f, p) {
  if (f.type === 'bar') return { x: (p.x1 + p.x2) / 2, y: (p.y1 + p.y2) / 2, z: (p.z1 + p.z2) / 2 };
  return { x: p.x, y: p.y, z: p.z };
}

/** Front-view footprint (x and y extents) of a fixture. */
function frontBox(f, p) {
  if (f.type === 'bar') return { x0: Math.min(p.x1, p.x2), x1: Math.max(p.x1, p.x2), y0: Math.min(p.y1, p.y2), y1: Math.max(p.y1, p.y2) };
  if (f.type === 'light') return { x0: p.x, x1: p.x, y0: p.y, y1: p.y };
  const hw = Math.abs(Math.cos((p.yaw || 0) * Math.PI / 180)) * p.w / 2;
  return { x0: p.x - hw, x1: p.x + hw, y0: p.y - p.h / 2, y1: p.y + p.h / 2 };
}

/**
 * The area of the stage (as seen from the audience) that the video picture covers when matching.
 * 'stage': the picture spans the whole stage width, standing on the floor.
 * 'rig':   the picture is stretched over the area the fixtures cover.
 */
export function pictureFrame(fixtures, stage, fit = 'stage') {
  const { width: W, picH: H } = stageDims(stage);
  if (fit === 'rig') {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const f of fixtures) {
      const b = frontBox(f, placeOf(f, stage));
      x0 = Math.min(x0, b.x0); x1 = Math.max(x1, b.x1); y0 = Math.min(y0, b.y0); y1 = Math.max(y1, b.y1);
    }
    if (Number.isFinite(x0)) {
      // a little margin so edge fixtures don't sit exactly on the picture edge
      const mx = Math.max(0.25, (x1 - x0) * 0.04), my = Math.max(0.25, (y1 - y0) * 0.04);
      return { x0: x0 - mx, x1: x1 + mx, y0: y0 - my, y1: y1 + my };
    }
  }
  return { x0: -W / 2, x1: W / 2, y0: 0, y1: H };
}

const clamp01 = (v) => Math.max(0, Math.min(1, v));

/** Mapping position (0..1) for a fixture so it samples the part of the picture matching where it hangs. */
export function mappingFromPlace(f, p, frame) {
  const fw = frame.x1 - frame.x0 || 1, fh = frame.y1 - frame.y0 || 1;
  const mx = (x) => r3(clamp01((x - frame.x0) / fw));
  const my = (y) => r3(clamp01(1 - (y - frame.y0) / fh));
  if (f.type === 'bar') return { x1: mx(p.x1), y1: my(p.y1), x2: mx(p.x2), y2: my(p.y2) };
  if (f.type === 'light') return { x: mx(p.x), y: my(p.y) };
  const b = frontBox(f, p);
  const x = mx(b.x0), x2 = mx(b.x1), y = my(b.y1), y2 = my(b.y0);
  return { x, y, w: Math.max(0.01, r3(x2 - x)), h: Math.max(0.01, r3(y2 - y)) };
}

/** Makes every fixture's video mapping follow where it hangs on stage. */
export function matchMappingToStage(fixtures, stage, fit = 'stage') {
  const frame = pictureFrame(fixtures.filter((f) => f.type !== 'screen' || fit !== 'rig'), stage, fit);
  for (const f of fixtures) {
    const p = ensurePlace(f, stage);
    Object.assign(f, mappingFromPlace(f, p, frame));
  }
  return frame;
}

// ---------- scenery ----------
export const SCENERY = {
  riser: { label: 'Riser / platform', icon: '▭' },
  truss: { label: 'Truss / pipe', icon: '═' },
  wall: { label: 'Wall / flat', icon: '▮' },
  pillar: { label: 'Pillar / column', icon: '●' },
  label: { label: 'Text label', icon: 'T' },
};

let n = 0;
const sid = () => 's' + Date.now().toString(36) + (n++).toString(36);

/** A new piece of scenery near the given stage point. */
export function newScenery(type, at = { x: 0, z: 2 }) {
  const { x, z } = at;
  switch (type) {
    case 'riser': return { id: sid(), type, name: 'Riser', x, z, w: 2.4, d: 1.2, h: 0.4, rot: 0 };
    case 'truss': return { id: sid(), type, name: 'Truss', x1: x - 3, z1: z, x2: x + 3, z2: z, y: 4.5, size: 0.3 };
    case 'wall': return { id: sid(), type, name: 'Flat', x1: x - 1.2, z1: z, x2: x + 1.2, z2: z, h: 2.4 };
    case 'pillar': return { id: sid(), type, name: 'Pillar', x, z, r: 0.25, h: 4 };
    default: return { id: sid(), type: 'label', name: 'Label', text: 'Label', x, z };
  }
}

/** Height of the floor surface at (x, z): the top of a riser, or 0. */
export function floorHeightAt(objects, x, z) {
  let top = 0;
  for (const o of objects || []) {
    if (o.type !== 'riser') continue;
    const a = -(o.rot || 0) * Math.PI / 180;
    const dx = x - o.x, dz = z - o.z;
    const lx = dx * Math.cos(a) - dz * Math.sin(a), lz = dx * Math.sin(a) + dz * Math.cos(a);
    if (Math.abs(lx) <= o.w / 2 && Math.abs(lz) <= o.d / 2) top = Math.max(top, o.h);
  }
  return top;
}

/** Nearest truss to (x, z) within `range` metres, with the closest point on it. */
export function nearestTruss(objects, x, z, range = 0.5) {
  let best = null;
  for (const o of objects || []) {
    if (o.type !== 'truss') continue;
    const vx = o.x2 - o.x1, vz = o.z2 - o.z1;
    const len2 = vx * vx + vz * vz || 1e-9;
    const t = Math.max(0, Math.min(1, ((x - o.x1) * vx + (z - o.z1) * vz) / len2));
    const px = o.x1 + vx * t, pz = o.z1 + vz * t;
    const d = Math.hypot(x - px, z - pz);
    if (d <= range && (!best || d < best.d)) best = { truss: o, x: px, z: pz, d };
  }
  return best;
}
