// 2D Stage Designer: a top (plan) and front view of the stage where fixtures and simple
// scenery are dragged to where they really are. The 3D visualizer follows these positions.
import { placeOf, ensurePlace, movePlace, placeCentre, stageDims, barPoint, aimVector, nearestTruss, floorHeightAt, FT } from './stage.js';
import { fixtureCells } from './mapper.js';

const HANDLE = 7;           // handle radius in CSS pixels
const PICK = 9;             // how close (CSS px) a click must be to pick a thin item

const rgbCss = (c, a = 1) => (c ? `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})` : `rgba(0,0,0,${a})`);
const r3 = (v) => Math.round(v * 1000) / 1000;
function distToSeg(px, py, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy || 1e-9)));
  return Math.hypot(px - (ax + vx * t), py - (ay + vy * t));
}
function average(colors) {
  if (!colors || !colors.length) return null;
  let r = 0, g = 0, b = 0;
  for (const c of colors) { r += c[0]; g += c[1]; b += c[2]; }
  return [r / colors.length, g / colors.length, b / colors.length];
}

export class StageDesigner {
  /**
   * api: {
   *   show(): the show,  colors(): Map id -> [[r,g,b]...],  outputCanvas(): canvas,
   *   photo(view): { p, img } or null,
   *   changed(final): something moved (final = drag finished),
   *   selectionChanged(),
   * }
   */
  constructor(canvas, api) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.api = api;
    this.view = 'plan';
    this.sel = [];              // [{ kind: 'fixture' | 'object', id }]
    this.cam = null;            // { cu, cv, s } world centre + pixels per metre
    this.adjustPhoto = false;
    this.drag = null;
    this.hover = null;
    this._bind();
  }

  // ---------- helpers ----------
  get st() { return this.api.show().settings.stage; }
  get fixtures() { return this.api.show().fixtures; }
  get objects() { return this.st.objects || (this.st.objects = []); }
  get units() { return this.st.units === 'ft' ? 'ft' : 'm'; }
  get snapStep() { return this.units === 'ft' ? FT / 2 : 0.1; }
  fmt(m) {
    if (this.units === 'ft') return `${(m / FT).toFixed(1)} ft`;
    return `${m.toFixed(2)} m`;
  }
  fixture(id) { return this.fixtures.find((f) => f.id === id); }
  object(id) { return this.objects.find((o) => o.id === id); }
  item(s) { return s.kind === 'fixture' ? this.fixture(s.id) : this.object(s.id); }
  isSelected(kind, id) { return this.sel.some((s) => s.kind === kind && s.id === id); }
  selectedItems() { return this.sel.map((s) => ({ ...s, item: this.item(s) })).filter((s) => s.item); }

  setView(v) { this.view = v; this.cam = null; }
  select(list) { this.sel = list; this.api.selectionChanged(); }
  selectFixture(id) { this.select(id ? [{ kind: 'fixture', id }] : []); }

  // world (u, v) -> screen. plan: u = x, v = z (down the screen); front: u = x, v = y (up the screen)
  toScreen(u, v) {
    const { cu, cv, s } = this.cam;
    return [this.w / 2 + (u - cu) * s, this.view === 'plan' ? this.h / 2 + (v - cv) * s : this.h / 2 - (v - cv) * s];
  }
  toWorld(px, py) {
    const { cu, cv, s } = this.cam;
    return [cu + (px - this.w / 2) / s, this.view === 'plan' ? cv + (py - this.h / 2) / s : cv - (py - this.h / 2) / s];
  }
  // a point in stage space -> (u, v) for this view
  uv(p) { return this.view === 'plan' ? [p.x, p.z] : [p.x, p.y]; }

  fit() {
    const { width: W, depth: D, picH } = stageDims(this.st);
    let top = picH;
    for (const f of this.fixtures) {
      const p = placeOf(f, this.st);
      top = Math.max(top, f.type === 'bar' ? Math.max(p.y1, p.y2) : p.y + (p.h || 0) / 2);
    }
    for (const o of this.objects) top = Math.max(top, o.type === 'truss' ? o.y : o.h || 0);
    const [u0, u1, v0, v1] = this.view === 'plan' ? [-W / 2 - 1, W / 2 + 1, -0.8, D + 2.4] : [-W / 2 - 1, W / 2 + 1, -0.6, top + 0.8];
    const s = Math.min(this.w / (u1 - u0), this.h / (v1 - v0));
    this.cam = { cu: (u0 + u1) / 2, cv: (v0 + v1) / 2, s };
  }

  // ---------- drawing ----------
  draw() {
    const c = this.canvas;
    const r = c.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (c.width !== Math.round(r.width * dpr) || c.height !== Math.round(r.height * dpr)) {
      c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr);
    }
    this.w = r.width; this.h = r.height;
    if (!this.cam) this.fit();
    const g = this.ctx;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#0b0b0e';
    g.fillRect(0, 0, this.w, this.h);
    this._drawPhoto(g);
    this._drawGrid(g);
    this._drawStage(g);
    for (const o of this.objects) this._drawObject(g, o);
    const colors = this.api.colors();
    // draw selected items last so they sit on top
    const order = [...this.fixtures].sort((a, b) => this.isSelected('fixture', a.id) - this.isSelected('fixture', b.id));
    for (const f of order) this._drawFixture(g, f, colors.get(f.id));
    this._drawHandles(g);
    if (this.drag?.marquee) {
      const m = this.drag.marquee;
      g.strokeStyle = '#4aa3ff'; g.setLineDash([5, 4]); g.lineWidth = 1;
      g.strokeRect(Math.min(m.x0, m.x1), Math.min(m.y0, m.y1), Math.abs(m.x1 - m.x0), Math.abs(m.y1 - m.y0));
      g.setLineDash([]);
    }
    if (this.drag?.readout) {
      g.font = '12px system-ui, sans-serif';
      const t = this.drag.readout;
      const tw = g.measureText(t).width + 12;
      const x = Math.min(this.w - tw - 4, this.drag.px + 14), y = Math.max(20, this.drag.py - 12);
      g.fillStyle = 'rgba(0,0,0,.8)'; g.fillRect(x, y - 15, tw, 20);
      g.fillStyle = '#fff'; g.fillText(t, x + 6, y);
    }
    if (this.adjustPhoto) {
      g.font = '13px system-ui, sans-serif'; g.fillStyle = '#ffcf4a';
      g.fillText('Adjusting the photo: drag to move it, drag the corner to resize. Click "Done" when it lines up.', 12, this.h - 12);
    }
  }

  _drawPhoto(g) {
    const ph = this.api.photo(this.view);
    if (!ph || !ph.img || !ph.img.complete || !ph.img.naturalWidth) return;
    const { p, img } = ph;
    const hgt = p.w / (img.naturalWidth / img.naturalHeight);
    const [x0, y0] = this.view === 'plan' ? this.toScreen(p.x - p.w / 2, p.z - hgt / 2) : this.toScreen(p.x - p.w / 2, p.y + hgt);
    const [x1, y1] = this.view === 'plan' ? this.toScreen(p.x + p.w / 2, p.z + hgt / 2) : this.toScreen(p.x + p.w / 2, p.y);
    g.globalAlpha = (p.opacity ?? 60) / 100;
    g.drawImage(img, x0, y0, x1 - x0, y1 - y0);
    g.globalAlpha = 1;
    if (this.adjustPhoto) {
      g.strokeStyle = '#ffcf4a'; g.lineWidth = 1.5; g.strokeRect(x0, y0, x1 - x0, y1 - y0);
      this._handle(g, x1, y1, '#ffcf4a');
    }
    this.photoRect = { x0, y0, x1, y1, p, hgt };
  }

  _drawGrid(g) {
    const ft = this.units === 'ft';
    const minor = ft ? FT : 0.5, major = ft ? FT * 5 : 1;
    const [u0, v0] = this.toWorld(0, 0), [u1, v1] = this.toWorld(this.w, this.h);
    const lines = (step, color) => {
      if (step * this.cam.s < 6) return;
      g.strokeStyle = color; g.lineWidth = 1; g.beginPath();
      for (let u = Math.floor(Math.min(u0, u1) / step) * step; u <= Math.max(u0, u1); u += step) {
        const [x] = this.toScreen(u, 0); g.moveTo(Math.round(x) + 0.5, 0); g.lineTo(Math.round(x) + 0.5, this.h);
      }
      for (let v = Math.floor(Math.min(v0, v1) / step) * step; v <= Math.max(v0, v1); v += step) {
        const [, y] = this.toScreen(0, v); g.moveTo(0, Math.round(y) + 0.5); g.lineTo(this.w, Math.round(y) + 0.5);
      }
      g.stroke();
    };
    lines(minor, 'rgba(255,255,255,0.035)');
    lines(major, 'rgba(255,255,255,0.08)');
  }

  _drawStage(g) {
    const { width: W, depth: D, picH } = stageDims(this.st);
    g.font = '12px system-ui, sans-serif';
    if (this.view === 'plan') {
      const [x0, y0] = this.toScreen(-W / 2, 0), [x1, y1] = this.toScreen(W / 2, D);
      g.fillStyle = 'rgba(40,40,48,0.55)'; g.fillRect(x0, y0, x1 - x0, y1 - y0);
      g.strokeStyle = '#55555f'; g.lineWidth = 1.5; g.strokeRect(x0, y0, x1 - x0, y1 - y0);
      // back wall
      g.strokeStyle = '#9a9aa5'; g.lineWidth = 5;
      g.beginPath(); g.moveTo(x0 - 20, y0); g.lineTo(x1 + 20, y0); g.stroke();
      g.fillStyle = '#9a9aa5'; g.fillText('BACK WALL', x0, y0 - 8);
      // centre line
      g.strokeStyle = 'rgba(255,255,255,0.15)'; g.lineWidth = 1; g.setLineDash([6, 6]);
      const [cx] = this.toScreen(0, 0); g.beginPath(); g.moveTo(cx, y0); g.lineTo(cx, y1); g.stroke(); g.setLineDash([]);
      g.fillStyle = '#7a7a85'; g.textAlign = 'center';
      g.fillText(`STAGE EDGE · ${this.fmt(W)} wide × ${this.fmt(D)} deep`, cx, y1 + 16);
      g.fillText('▼ AUDIENCE ▼', cx, y1 + 34);
      g.textAlign = 'left';
      g.fillText('Stage right', x0 + 6, y1 - 8);
      g.textAlign = 'right'; g.fillText('Stage left', x1 - 6, y1 - 8); g.textAlign = 'left';
    } else {
      const [x0, yf] = this.toScreen(-W / 2, 0), [x1] = this.toScreen(W / 2, 0);
      g.fillStyle = 'rgba(40,40,48,0.55)'; g.fillRect(x0 - 20, yf, x1 - x0 + 40, 14);
      g.strokeStyle = '#9a9aa5'; g.lineWidth = 2; g.beginPath(); g.moveTo(x0 - 20, yf); g.lineTo(x1 + 20, yf); g.stroke();
      g.fillStyle = '#7a7a85'; g.fillText('STAGE FLOOR (seen from the audience)', x0, yf + 30);
      // the video picture spread across the back wall
      const [, yt] = this.toScreen(0, picH);
      g.strokeStyle = 'rgba(74,163,255,0.35)'; g.setLineDash([6, 5]); g.lineWidth = 1;
      g.strokeRect(x0, yt, x1 - x0, yf - yt); g.setLineDash([]);
      g.fillStyle = 'rgba(74,163,255,0.6)'; g.fillText('Video picture area', x0 + 6, yt + 15);
    }
  }

  _objectOutline(o) {
    // returns screen-space polygon(s) or circle for an object in this view
    if (this.view === 'plan') {
      if (o.type === 'riser') {
        const a = -(o.rot || 0) * Math.PI / 180;
        const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sz]) => {
          const lx = sx * o.w / 2, lz = sz * o.d / 2;
          return this.toScreen(o.x + lx * Math.cos(a) + lz * Math.sin(a), o.z - lx * Math.sin(a) + lz * Math.cos(a));
        });
        return { poly: pts };
      }
      if (o.type === 'truss' || o.type === 'wall') return { line: [this.toScreen(o.x1, o.z1), this.toScreen(o.x2, o.z2)], width: Math.max(3, (o.type === 'truss' ? o.size || 0.3 : 0.12) * this.cam.s) };
      if (o.type === 'pillar') { const [x, y] = this.toScreen(o.x, o.z); return { circle: [x, y, Math.max(4, (o.r || 0.25) * this.cam.s)] }; }
      if (o.type === 'label') { const [x, y] = this.toScreen(o.x, o.z); return { text: [x, y] }; }
    } else {
      let xa, xb, ya, yb;
      if (o.type === 'riser') {
        const a = (o.rot || 0) * Math.PI / 180;
        const half = Math.abs(Math.cos(a)) * o.w / 2 + Math.abs(Math.sin(a)) * o.d / 2;
        [xa, xb, ya, yb] = [o.x - half, o.x + half, 0, o.h];
      } else if (o.type === 'truss') {
        const s = o.size || 0.3;
        [xa, xb, ya, yb] = [Math.min(o.x1, o.x2), Math.max(o.x1, o.x2), o.y - s / 2, o.y + s / 2];
        if (xb - xa < s) { xa = (xa + xb) / 2 - s / 2; xb = xa + s; }
      } else if (o.type === 'wall') {
        [xa, xb, ya, yb] = [Math.min(o.x1, o.x2), Math.max(o.x1, o.x2), 0, o.h];
        if (xb - xa < 0.12) { xa = (xa + xb) / 2 - 0.06; xb = xa + 0.12; }
      } else if (o.type === 'pillar') [xa, xb, ya, yb] = [o.x - (o.r || 0.25), o.x + (o.r || 0.25), 0, o.h];
      else return null;
      const [x0, y0] = this.toScreen(xa, yb), [x1, y1] = this.toScreen(xb, ya);
      return { poly: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] };
    }
    return null;
  }

  _drawObject(g, o) {
    const sel = this.isSelected('object', o.id);
    const ol = this._objectOutline(o);
    if (!ol) return;
    const fill = { riser: 'rgba(70,70,82,0.75)', truss: 'rgba(160,165,175,0.25)', wall: 'rgba(110,110,120,0.7)', pillar: 'rgba(110,110,120,0.7)' }[o.type];
    g.strokeStyle = sel ? '#4aa3ff' : o.type === 'truss' ? '#a8acb5' : '#777782';
    g.lineWidth = sel ? 2 : 1.2;
    if (ol.poly) {
      g.beginPath(); ol.poly.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath();
      g.fillStyle = fill; g.fill(); g.stroke();
      if (o.type === 'truss') this._trussPattern(g, ol.poly);
    } else if (ol.line) {
      const [[ax, ay], [bx, by]] = ol.line;
      if (o.type === 'truss') {
        const len = Math.hypot(bx - ax, by - ay) || 1, nx = -(by - ay) / len * ol.width / 2, ny = (bx - ax) / len * ol.width / 2;
        const poly = [[ax + nx, ay + ny], [bx + nx, by + ny], [bx - nx, by - ny], [ax - nx, ay - ny]];
        g.beginPath(); poly.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath();
        g.fillStyle = fill; g.fill(); g.stroke();
        this._trussPattern(g, poly);
      } else {
        g.strokeStyle = sel ? '#4aa3ff' : '#8a8a95'; g.lineWidth = ol.width; g.lineCap = 'butt';
        g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx, by); g.stroke();
      }
    } else if (ol.circle) {
      const [x, y, rr] = ol.circle;
      g.beginPath(); g.arc(x, y, rr, 0, Math.PI * 2); g.fillStyle = fill; g.fill(); g.stroke();
    } else if (ol.text) {
      g.font = 'bold 13px system-ui, sans-serif'; g.fillStyle = sel ? '#4aa3ff' : '#c9c9d2'; g.textAlign = 'center';
      g.fillText(o.text || 'Label', ol.text[0], ol.text[1] + 4); g.textAlign = 'left';
      return;
    }
    if (this.cam.s > 22 && o.type !== 'label') {
      const [cx, cy] = this._objectCentreScreen(o);
      g.font = '11px system-ui, sans-serif'; g.fillStyle = 'rgba(220,220,230,0.75)'; g.textAlign = 'center';
      const extra = o.type === 'truss' ? ` · ${this.fmt(o.y)} high` : o.type === 'riser' ? ` · ${this.fmt(o.h)}` : '';
      g.fillText((o.name || '') + extra, cx, cy + 4); g.textAlign = 'left';
    }
  }

  _trussPattern(g, poly) {
    const [[ax, ay], [bx, by], [cx, cy], [dx, dy]] = poly;
    const len = Math.hypot(bx - ax, by - ay);
    const n = Math.max(2, Math.round(len / 10));
    g.strokeStyle = 'rgba(190,195,205,0.45)'; g.lineWidth = 1; g.beginPath();
    for (let i = 0; i < n; i++) {
      const t0 = i / n, t1 = (i + 1) / n;
      const p = (t, top) => (top ? [ax + (bx - ax) * t, ay + (by - ay) * t] : [dx + (cx - dx) * t, dy + (cy - dy) * t]);
      const [x0, y0] = p(t0, i % 2 === 0), [x1, y1] = p(t1, i % 2 === 1);
      g.moveTo(x0, y0); g.lineTo(x1, y1);
    }
    g.stroke();
  }

  _objectCentreScreen(o) {
    if (o.type === 'truss' || o.type === 'wall') {
      const x = (o.x1 + o.x2) / 2;
      return this.view === 'plan' ? this.toScreen(x, (o.z1 + o.z2) / 2) : this.toScreen(x, o.type === 'truss' ? o.y : o.h / 2);
    }
    return this.view === 'plan' ? this.toScreen(o.x, o.z) : this.toScreen(o.x, (o.h || 0) / 2);
  }

  _drawFixture(g, f, colors) {
    const p = placeOf(f, this.st);
    const sel = this.isSelected('fixture', f.id);
    const hov = this.hover && this.hover.kind === 'fixture' && this.hover.id === f.id;
    const ring = sel ? '#4aa3ff' : hov ? '#9fd0ff' : '#ffffffaa';
    if (f.type === 'bar') {
      const [ax, ay] = this.toScreen(...this.uv({ x: p.x1, y: p.y1, z: p.z1 }));
      const [bx, by] = this.toScreen(...this.uv({ x: p.x2, y: p.y2, z: p.z2 }));
      g.strokeStyle = sel ? '#4aa3ff' : '#2a2a30'; g.lineWidth = sel ? 9 : 7; g.lineCap = 'round';
      g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx, by); g.stroke();
      const cells = fixtureCells(f);
      const n = cells.length;
      const len = Math.hypot(bx - ax, by - ay);
      const rr = Math.max(1.4, Math.min(4, len / Math.max(1, n) * 0.45));
      const step = len / Math.max(1, n) < 1.2 ? Math.ceil(1.2 / Math.max(0.01, len / n)) : 1;
      for (let i = 0; i < n; i += step) {
        const q = this.toScreen(...this.uv(barPoint(p, i, n)));
        g.fillStyle = rgbCss(colors && colors[i]);
        g.beginPath(); g.arc(q[0], q[1], rr, 0, Math.PI * 2); g.fill();
      }
      if (len < 6) { // seen end-on (a standing bar in the top view)
        const c = average(colors);
        g.fillStyle = rgbCss(c); g.strokeStyle = ring; g.lineWidth = 1.5;
        g.beginPath(); g.arc(ax, ay, 5, 0, Math.PI * 2); g.fill(); g.stroke();
      }
      this._label(g, f, (ax + bx) / 2, Math.max(ay, by) + 14, sel || hov);
    } else if (f.type === 'light') {
      const [x, y] = this.toScreen(...this.uv(p));
      const c = colors && colors[0];
      const dir = aimVector(p.pan, p.tilt);
      // beam direction
      const L = Math.max(14, 0.9 * this.cam.s);
      const [du, dv] = this.view === 'plan' ? [dir.x, dir.z] : [dir.x, dir.y];
      const tx = x + du * L, ty = this.view === 'plan' ? y + dv * L : y - dv * L;
      if (Math.hypot(tx - x, ty - y) > 3) {
        const grd = g.createLinearGradient(x, y, tx, ty);
        grd.addColorStop(0, rgbCss(c, 0.55)); grd.addColorStop(1, rgbCss(c, 0));
        const nx = -(ty - y), ny = tx - x, k = 0.35;
        g.fillStyle = grd; g.beginPath(); g.moveTo(x, y); g.lineTo(tx + nx * k, ty + ny * k); g.lineTo(tx - nx * k, ty - ny * k); g.closePath(); g.fill();
      }
      g.fillStyle = '#141418'; g.beginPath(); g.arc(x, y, 8, 0, Math.PI * 2); g.fill();
      g.fillStyle = rgbCss(c); g.beginPath(); g.arc(x, y, 5.5, 0, Math.PI * 2); g.fill();
      g.strokeStyle = ring; g.lineWidth = sel ? 2.5 : 1; g.beginPath(); g.arc(x, y, 8, 0, Math.PI * 2); g.stroke();
      this._label(g, f, x, y + 20, sel || hov);
    } else {
      const yaw = (p.yaw || 0) * Math.PI / 180;
      if (this.view === 'plan') {
        const hx = Math.cos(yaw) * p.w / 2, hz = -Math.sin(yaw) * p.w / 2;
        const [ax, ay] = this.toScreen(p.x - hx, p.z - hz), [bx, by] = this.toScreen(p.x + hx, p.z + hz);
        g.strokeStyle = sel ? '#4aa3ff' : f.type === 'screen' ? '#5a7fa8' : '#6a6a75'; g.lineWidth = 6; g.lineCap = 'butt';
        g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx, by); g.stroke();
        g.strokeStyle = rgbCss(average(colors) || [40, 60, 90]); g.lineWidth = 3;
        g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx, by); g.stroke();
        this._label(g, f, (ax + bx) / 2, Math.max(ay, by) + 16, sel || hov);
      } else {
        const hw = Math.abs(Math.cos(yaw)) * p.w / 2;
        const [x0, y0] = this.toScreen(p.x - hw, p.y + p.h / 2), [x1, y1] = this.toScreen(p.x + hw, p.y - p.h / 2);
        if (f.type === 'screen') {
          const oc = this.api.outputCanvas();
          g.fillStyle = '#000'; g.fillRect(x0, y0, x1 - x0, y1 - y0);
          if (oc && oc.width) g.drawImage(oc, f.x * oc.width, f.y * oc.height, Math.max(1, f.w * oc.width), Math.max(1, f.h * oc.height), x0, y0, x1 - x0, y1 - y0);
        } else if (colors && colors.length) {
          const cols = Math.max(1, f.cols | 0), rows = Math.max(1, f.rows | 0);
          const cells = fixtureCells(f);
          const cw = (x1 - x0) / cols, ch = (y1 - y0) / rows;
          cells.forEach((cell, i) => {
            const col = Math.min(cols - 1, Math.floor(((cell.x - f.x) / f.w) * cols));
            const row = Math.min(rows - 1, Math.floor(((cell.y - f.y) / f.h) * rows));
            g.fillStyle = rgbCss(colors[i]); g.fillRect(x0 + col * cw, y0 + row * ch, Math.ceil(cw), Math.ceil(ch));
          });
        } else { g.fillStyle = '#000'; g.fillRect(x0, y0, x1 - x0, y1 - y0); }
        g.strokeStyle = sel ? '#4aa3ff' : '#55555f'; g.lineWidth = sel ? 2 : 1; g.strokeRect(x0, y0, x1 - x0, y1 - y0);
        this._label(g, f, (x0 + x1) / 2, y1 + 14, sel || hov);
      }
    }
  }

  _label(g, f, x, y, strong) {
    if (!strong && this.cam.s < 45) return;
    g.font = (strong ? 'bold ' : '') + '11px system-ui, sans-serif';
    g.textAlign = 'center';
    g.fillStyle = 'rgba(0,0,0,.6)';
    const w = g.measureText(f.name).width + 8;
    g.fillRect(x - w / 2, y - 10, w, 14);
    g.fillStyle = strong ? '#fff' : '#bbb';
    g.fillText(f.name, x, y + 1);
    g.textAlign = 'left';
  }

  _handle(g, x, y, color = '#fff') {
    g.fillStyle = color; g.strokeStyle = '#000'; g.lineWidth = 1.5;
    g.beginPath(); g.arc(x, y, HANDLE - 1.5, 0, Math.PI * 2); g.fill(); g.stroke();
  }

  // Handles for the selected item (only with one item selected).
  handles() {
    if (this.adjustPhoto || this.sel.length !== 1) return [];
    const s = this.sel[0], it = this.item(s);
    if (!it) return [];
    const out = [];
    const plan = this.view === 'plan';
    if (s.kind === 'fixture') {
      const f = it, p = placeOf(f, this.st);
      if (f.type === 'bar') {
        const a = this.toScreen(...this.uv({ x: p.x1, y: p.y1, z: p.z1 })), b = this.toScreen(...this.uv({ x: p.x2, y: p.y2, z: p.z2 }));
        if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 14) { out.push({ id: 'end1', x: a[0], y: a[1], color: '#38d27a' }, { id: 'end2', x: b[0], y: b[1] }); }
      } else if (f.type === 'light' && plan) {
        const d = aimVector(p.pan, 0), [x, y] = this.toScreen(p.x, p.z);
        const L = Math.max(30, 1.2 * this.cam.s);
        out.push({ id: 'aim', x: x + d.x * L, y: y + d.z * L, color: '#ffcf4a' });
      } else if ((f.type === 'matrix' || f.type === 'screen')) {
        const yaw = (p.yaw || 0) * Math.PI / 180;
        if (plan) {
          const [x, y] = this.toScreen(p.x + Math.cos(yaw) * p.w / 2, p.z - Math.sin(yaw) * p.w / 2);
          out.push({ id: 'panelEnd', x, y });
        } else {
          const hw = Math.abs(Math.cos(yaw)) * p.w / 2;
          const [x, y] = this.toScreen(p.x + hw, p.y - p.h / 2);
          out.push({ id: 'panelCorner', x, y });
        }
      }
    } else {
      const o = it;
      if (o.type === 'truss' || o.type === 'wall') {
        if (plan) {
          const a = this.toScreen(o.x1, o.z1), b = this.toScreen(o.x2, o.z2);
          out.push({ id: 'oend1', x: a[0], y: a[1] }, { id: 'oend2', x: b[0], y: b[1] });
        } else if (o.type === 'wall') {
          const [x, y] = this.toScreen((o.x1 + o.x2) / 2, o.h); out.push({ id: 'height', x, y });
        }
      } else if (o.type === 'riser') {
        if (plan) {
          const a = -(o.rot || 0) * Math.PI / 180, lx = o.w / 2, lz = o.d / 2;
          const [x, y] = this.toScreen(o.x + lx * Math.cos(a) + lz * Math.sin(a), o.z - lx * Math.sin(a) + lz * Math.cos(a));
          out.push({ id: 'corner', x, y });
        } else { const [x, y] = this.toScreen(o.x, o.h); out.push({ id: 'height', x, y }); }
      } else if (o.type === 'pillar') {
        if (plan) { const [x, y] = this.toScreen(o.x + (o.r || 0.25), o.z); out.push({ id: 'radius', x, y }); }
        else { const [x, y] = this.toScreen(o.x, o.h); out.push({ id: 'height', x, y }); }
      }
    }
    return out;
  }

  _drawHandles(g) { for (const hd of this.handles()) this._handle(g, hd.x, hd.y, hd.color); }

  // ---------- hit testing ----------
  hitTest(px, py) {
    // fixtures first (they sit on top), last drawn first
    for (let i = this.fixtures.length - 1; i >= 0; i--) {
      const f = this.fixtures[i], p = placeOf(f, this.st);
      if (f.type === 'bar') {
        const a = this.toScreen(...this.uv({ x: p.x1, y: p.y1, z: p.z1 })), b = this.toScreen(...this.uv({ x: p.x2, y: p.y2, z: p.z2 }));
        if (distToSeg(px, py, a[0], a[1], b[0], b[1]) <= PICK) return { kind: 'fixture', id: f.id };
      } else if (f.type === 'light') {
        const [x, y] = this.toScreen(...this.uv(p));
        if (Math.hypot(px - x, py - y) <= PICK + 2) return { kind: 'fixture', id: f.id };
      } else {
        const yaw = (p.yaw || 0) * Math.PI / 180;
        if (this.view === 'plan') {
          const hx = Math.cos(yaw) * p.w / 2, hz = -Math.sin(yaw) * p.w / 2;
          const a = this.toScreen(p.x - hx, p.z - hz), b = this.toScreen(p.x + hx, p.z + hz);
          if (distToSeg(px, py, a[0], a[1], b[0], b[1]) <= PICK) return { kind: 'fixture', id: f.id };
        } else {
          const hw = Math.abs(Math.cos(yaw)) * p.w / 2;
          const [x0, y0] = this.toScreen(p.x - hw, p.y + p.h / 2), [x1, y1] = this.toScreen(p.x + hw, p.y - p.h / 2);
          if (px >= x0 && px <= x1 && py >= y0 && py <= y1) return { kind: 'fixture', id: f.id };
        }
      }
    }
    for (let i = this.objects.length - 1; i >= 0; i--) {
      const o = this.objects[i], ol = this._objectOutline(o);
      if (!ol) continue;
      if (ol.poly && pointInPoly(px, py, ol.poly)) return { kind: 'object', id: o.id };
      if (ol.line && distToSeg(px, py, ...ol.line[0], ...ol.line[1]) <= Math.max(PICK, ol.width / 2)) return { kind: 'object', id: o.id };
      if (ol.circle && Math.hypot(px - ol.circle[0], py - ol.circle[1]) <= ol.circle[2] + 3) return { kind: 'object', id: o.id };
      if (ol.text && Math.abs(px - ol.text[0]) < 40 && Math.abs(py - ol.text[1]) < 10) return { kind: 'object', id: o.id };
    }
    return null;
  }

  // ---------- interaction ----------
  _bind() {
    const c = this.canvas;
    const pos = (e) => { const r = c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    c.addEventListener('pointerdown', (e) => {
      if (!this.cam) return;
      c.setPointerCapture(e.pointerId);
      c.focus();
      const [px, py] = pos(e);
      const [u, v] = this.toWorld(px, py);
      const base = { px, py, sx: px, sy: py, u0: u, v0: v, moved: false };
      if (e.button === 1 || e.button === 2) { this.drag = { ...base, pan: { ...this.cam } }; return; }
      if (this.adjustPhoto) {
        const pr = this.photoRect;
        if (pr && Math.hypot(px - pr.x1, py - pr.y1) <= HANDLE + 3) { this.drag = { ...base, photoScale: { ...pr.p }, hgt: pr.hgt }; return; }
        if (pr && px >= pr.x0 && px <= pr.x1 && py >= pr.y0 && py <= pr.y1) { this.drag = { ...base, photoMove: { ...pr.p } }; return; }
        this.drag = { ...base, pan: { ...this.cam } };
        return;
      }
      const hd = this.handles().find((hh) => Math.hypot(px - hh.x, py - hh.y) <= HANDLE + 3);
      if (hd) {
        const s = this.sel[0], it = this.item(s);
        const start = s.kind === 'fixture' ? { ...ensurePlace(it, this.st) } : { ...it };
        this.drag = { ...base, handle: hd.id, target: s, start };
        return;
      }
      const hit = this.hitTest(px, py);
      if (hit) {
        if (e.shiftKey || e.metaKey || e.ctrlKey) {
          this.select(this.isSelected(hit.kind, hit.id) ? this.sel.filter((s) => !(s.kind === hit.kind && s.id === hit.id)) : [...this.sel, hit]);
        } else if (!this.isSelected(hit.kind, hit.id)) this.select([hit]);
        // remember where everything selected started
        const starts = this.selectedItems().map((s) => ({
          ...s, start: s.kind === 'fixture' ? { ...ensurePlace(s.item, this.st) } : { ...s.item },
        }));
        this.drag = { ...base, move: starts, primary: hit };
        return;
      }
      if (e.shiftKey) { this.drag = { ...base, marquee: { x0: px, y0: py, x1: px, y1: py } }; return; }
      this.drag = { ...base, pan: { ...this.cam }, clickEmpty: true };
    });
    c.addEventListener('pointermove', (e) => {
      const [px, py] = pos(e);
      if (!this.drag) {
        const hit = this.cam && !this.adjustPhoto ? this.hitTest(px, py) : null;
        const onHandle = this.cam && this.handles().some((hh) => Math.hypot(px - hh.x, py - hh.y) <= HANDLE + 3);
        this.hover = hit;
        c.style.cursor = onHandle ? 'crosshair' : hit ? 'move' : this.adjustPhoto ? 'move' : 'grab';
        return;
      }
      const d = this.drag;
      if (Math.hypot(px - d.sx, py - d.sy) > 2) d.moved = true;
      if (!d.moved) return;
      d.px = px; d.py = py; // (readout position)
      const [u, v] = this.toWorld(px, py);
      if (d.pan) {
        const s = this.cam.s;
        this.cam.cu = d.pan.cu - (px - d.sx) / s;
        this.cam.cv = this.view === 'plan' ? d.pan.cv - (py - d.sy) / s : d.pan.cv + (py - d.sy) / s;
        return;
      }
      if (d.marquee) { d.marquee.x1 = px; d.marquee.y1 = py; return; }
      const snap = (val) => (e.altKey ? r3(val) : r3(Math.round(val / this.snapStep) * this.snapStep));
      const du = snap(u - d.u0), dv = snap(v - d.v0);
      if (d.photoMove) {
        const p = this.api.photo(this.view).p;
        p.x = r3(d.photoMove.x + du);
        if (this.view === 'plan') p.z = r3(d.photoMove.z + dv); else p.y = r3(d.photoMove.y + dv);
        this.api.changed(false);
        return;
      }
      if (d.photoScale) {
        const p = this.api.photo(this.view).p, s0 = d.photoScale;
        const left = s0.x - s0.w / 2;
        p.w = Math.max(0.5, r3(u - left));
        p.x = r3(left + p.w / 2);
        if (this.view === 'plan') { const top = s0.z - d.hgt / 2; p.z = r3(top + p.w / (s0.w / d.hgt) / 2); }
        d.readout = `Photo width ${this.fmt(p.w)}`;
        this.api.changed(false);
        return;
      }
      if (d.handle) { this._dragHandle(d, u, v, snap); this.api.changed(false); return; }
      if (d.move) { this._dragMove(d, du, dv); this.api.changed(false); }
    });
    const end = (e) => {
      const d = this.drag;
      this.drag = null;
      if (!d) return;
      if (d.marquee && d.moved) {
        const m = d.marquee, [x0, x1] = [Math.min(m.x0, m.x1), Math.max(m.x0, m.x1)], [y0, y1] = [Math.min(m.y0, m.y1), Math.max(m.y0, m.y1)];
        const inside = [];
        for (const f of this.fixtures) {
          const [x, y] = this.toScreen(...this.uv(placeCentre(f, placeOf(f, this.st))));
          if (x >= x0 && x <= x1 && y >= y0 && y <= y1) inside.push({ kind: 'fixture', id: f.id });
        }
        this.select(inside);
      } else if (d.clickEmpty && !d.moved) this.select([]);
      if (d.moved && (d.move || d.handle || d.photoMove || d.photoScale)) this.api.changed(true);
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('wheel', (e) => {
      if (!this.cam) return;
      e.preventDefault();
      const [px, py] = pos(e);
      const [u, v] = this.toWorld(px, py);
      const k = Math.exp(-e.deltaY * 0.0015);
      this.cam.s = Math.max(4, Math.min(600, this.cam.s * k));
      const [u2, v2] = this.toWorld(px, py);
      this.cam.cu += u - u2; this.cam.cv += v - v2;
    }, { passive: false });
    c.addEventListener('dblclick', (e) => { const [px, py] = pos(e); if (!this.hitTest(px, py)) this.fit(); });
  }

  _dragMove(d, du, dv) {
    const plan = this.view === 'plan';
    const objs = this.objects;
    for (const s of d.move) {
      const it = s.item, st = s.start;
      if (s.kind === 'fixture') {
        const p = it.place;
        Object.assign(p, st);
        if (plan) {
          // things standing on the floor or a riser follow the floor height
          const c0 = placeCentre(it, st);
          const lowest = it.type === 'bar' ? Math.min(st.y1, st.y2) : it.type === 'light' ? st.y : st.y - st.h / 2;
          const f0 = floorHeightAt(objs, c0.x, c0.z), f1 = floorHeightAt(objs, c0.x + du, c0.z + dv);
          const resting = lowest - f0 < (it.type === 'light' ? 0.6 : 0.2);
          movePlace(it, p, du, resting ? f1 - f0 : 0, dv);
          // a single light dropped onto a truss hangs from it
          if (d.move.length === 1 && it.type === 'light') {
            const t = nearestTruss(objs, st.x + du, st.z + dv, 0.35);
            if (t) { p.x = r3(t.x); p.z = r3(t.z); p.y = r3(t.truss.y - (t.truss.size || 0.3) / 2 - 0.25); d.readout = `On ${t.truss.name || 'truss'}`; continue; }
          }
        } else movePlace(it, p, du, dv, 0);
        const c = placeCentre(it, p);
        d.readout = plan ? `${this.fmt(c.x)} from centre · ${this.fmt(c.z)} from back wall` : `${this.fmt(c.x)} from centre · ${this.fmt(c.y)} high`;
      } else {
        const o = it;
        if (o.type === 'truss' || o.type === 'wall') {
          o.x1 = r3(st.x1 + du); o.x2 = r3(st.x2 + du);
          if (plan) { o.z1 = r3(st.z1 + dv); o.z2 = r3(st.z2 + dv); } else if (o.type === 'truss') o.y = r3(Math.max(0, st.y + dv));
          d.readout = o.type === 'truss' && !plan ? `${this.fmt(o.y)} high` : `${this.fmt((o.x1 + o.x2) / 2)} from centre`;
        } else {
          o.x = r3(st.x + du);
          if (plan) o.z = r3(st.z + dv);
          d.readout = plan ? `${this.fmt(o.x)} from centre · ${this.fmt(o.z)} from back wall` : `${this.fmt(o.x)} from centre`;
        }
      }
    }
  }

  _dragHandle(d, u, v, snap) {
    const s = d.target, it = this.item(s), st = d.start, plan = this.view === 'plan';
    const su = snap(u), sv = snap(v);
    if (s.kind === 'fixture') {
      const p = it.place;
      if (d.handle === 'end1' || d.handle === 'end2') {
        // move the end by a snapped amount, so it keeps its exact spot along the other axis
        const k = d.handle === 'end1' ? '1' : '2';
        const du = snap(u - d.u0), dv = snap(v - d.v0);
        p['x' + k] = r3(st['x' + k] + du);
        if (plan) p['z' + k] = r3(st['z' + k] + dv); else p['y' + k] = Math.max(-0.5, r3(st['y' + k] + dv));
        const len = Math.hypot(p.x2 - p.x1, p.y2 - p.y1, p.z2 - p.z1);
        d.readout = `Length ${this.fmt(len)}`;
      } else if (d.handle === 'aim') {
        p.pan = Math.round(Math.atan2(u - p.x, v - p.z) * 180 / Math.PI);
        d.readout = `Pan ${p.pan}°`;
      } else if (d.handle === 'panelEnd') {
        const dx = u - p.x, dz = v - p.z;
        p.yaw = Math.round(Math.atan2(-dz, dx) * 180 / Math.PI);
        p.w = Math.max(0.1, r3(snap(Math.hypot(dx, dz) * 2)));
        d.readout = `${this.fmt(p.w)} wide · turned ${p.yaw}°`;
      } else if (d.handle === 'panelCorner') {
        const left = st.x - Math.abs(Math.cos((st.yaw || 0) * Math.PI / 180)) * st.w / 2, top = st.y + st.h / 2;
        const cos = Math.max(0.05, Math.abs(Math.cos((st.yaw || 0) * Math.PI / 180)));
        const w = Math.max(0.1, (su - left) / cos), hgt = Math.max(0.1, top - sv);
        p.w = r3(w); p.h = r3(hgt);
        p.x = r3(left + cos * w / 2); p.y = r3(top - hgt / 2);
        d.readout = `${this.fmt(p.w)} × ${this.fmt(p.h)}`;
      }
      return;
    }
    const o = it;
    if (d.handle === 'oend1' || d.handle === 'oend2') {
      const k = d.handle === 'oend1' ? '1' : '2';
      o['x' + k] = su; o['z' + k] = sv;
      d.readout = `Length ${this.fmt(Math.hypot(o.x2 - o.x1, o.z2 - o.z1))}`;
    } else if (d.handle === 'height') {
      o.h = Math.max(0.05, r3(sv));
      d.readout = `Height ${this.fmt(o.h)}`;
    } else if (d.handle === 'corner') {
      const a = (o.rot || 0) * Math.PI / 180, dx = u - o.x, dz = v - o.z;
      const lx = dx * Math.cos(a) - dz * Math.sin(a), lz = dx * Math.sin(a) + dz * Math.cos(a);
      o.w = Math.max(0.2, r3(snap(Math.abs(lx) * 2))); o.d = Math.max(0.2, r3(snap(Math.abs(lz) * 2)));
      d.readout = `${this.fmt(o.w)} × ${this.fmt(o.d)}`;
    } else if (d.handle === 'radius') {
      o.r = Math.max(0.05, r3(Math.hypot(u - o.x, v - o.z)));
      d.readout = `Diameter ${this.fmt(o.r * 2)}`;
    }
  }

  /** Moves the selection by a step (arrow keys). */
  nudge(du, dv) {
    const items = this.selectedItems();
    if (!items.length) return false;
    const plan = this.view === 'plan';
    for (const s of items) {
      if (s.kind === 'fixture') {
        const p = ensurePlace(s.item, this.st);
        movePlace(s.item, p, du, plan ? 0 : dv, plan ? dv : 0);
      } else {
        const o = s.item;
        if (o.type === 'truss' || o.type === 'wall') {
          o.x1 = r3(o.x1 + du); o.x2 = r3(o.x2 + du);
          if (plan) { o.z1 = r3(o.z1 + dv); o.z2 = r3(o.z2 + dv); } else if (o.type === 'truss') o.y = r3(o.y + dv);
        } else { o.x = r3(o.x + du); if (plan) o.z = r3(o.z + dv); }
      }
    }
    return true;
  }

  /** Centre of the visible area in stage coordinates (for placing new things). */
  viewCentre() {
    if (!this.cam) return { x: 0, z: 2 };
    return this.view === 'plan' ? { x: r3(this.cam.cu), z: r3(Math.max(0.5, this.cam.cv)) } : { x: r3(this.cam.cu), z: 2 };
  }
}

function pointInPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-9) + xi) inside = !inside;
  }
  return inside;
}
