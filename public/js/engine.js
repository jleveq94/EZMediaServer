// Rendering engine: plays clips (videos, images, live inputs, generators)
// into one composite canvas, with crossfades, speed and master intensity.

export const GENERATORS = {
  wash:     { label: 'Color Wash',     colors: 2, desc: 'Slowly drifts between two colors' },
  solid:    { label: 'Solid Color',    colors: 1, desc: 'One static color' },
  gradient: { label: 'Moving Gradient', colors: 2, desc: 'Two colors sliding across' },
  rainbow:  { label: 'Rainbow',        colors: 0, desc: 'Full color rainbow sweep' },
  pulse:    { label: 'Breathe',        colors: 1, desc: 'Gentle fade up and down' },
  twinkle:  { label: 'Twinkle',        colors: 2, desc: 'Sparkles over a background' },
  chase:    { label: 'Chase',          colors: 2, desc: 'Bars of color moving across' },
  rise:     { label: 'Rising Glow',    colors: 2, desc: 'Color rising from the bottom' },
  fire:     { label: 'Candle / Fire',  colors: 0, desc: 'Warm flickering flame' },
  ramp:     { label: 'Ramp (BPM)',     colors: 2, desc: 'Hog-style inverse ramp, locked to the song tempo', bpm: true },
};

// ---------------- Beat clock ----------------
// Shared by every BPM effect so they all stay in step. resync() makes "now"
// the downbeat (press it on beat 1).
export const beatClock = {
  anchor: performance.now(),
  resync(at = performance.now()) { this.anchor = at; },
  beats(bpm, at = performance.now()) { return ((at - this.anchor) / 1000) * (bpm / 60); },
};

export const WAVEFORMS = {
  rampInv:  ['Ramp inverse (snap on, fade out)', (q) => 1 - q],
  ramp:     ['Ramp (fade up, snap off)', (q) => q],
  sine:     ['Sine', (q) => (1 - Math.cos(q * Math.PI * 2)) / 2],
  triangle: ['Triangle', (q) => 1 - Math.abs(q * 2 - 1)],
  square:   ['Step (on / off)', (q) => (q < 0.5 ? 1 : 0)],
};

export const RAMP_DIRECTIONS = {
  lr: 'Left → right', rl: 'Right → left', bt: 'Bottom → top', tb: 'Top → bottom',
  co: 'Centre → out', oi: 'Outside → in',
};

export const RAMP_DEFAULTS = { bpm: 120, beats: 1, wave: 'rampInv', size: 100, length: 100, offset: 360, direction: 'lr', blocks: 0 };

// Value (0..1) of a BPM effect for a position x (0..1, already in travel
// order) at a beat count. Hog-style: Size = amount, Length = part of the
// cycle the wave runs for, Offset = phase spread in degrees across the rig.
export function rampValue(clip, x, beats) {
  const o = { ...RAMP_DEFAULTS, ...clip };
  const blocks = Math.max(0, Math.round(o.blocks));
  if (blocks > 1) x = Math.min(blocks - 1, Math.floor(x * blocks)) / blocks;
  else if (blocks === 1) x = 0;
  const cycle = beats / Math.max(1 / 16, o.beats) - x * (o.offset / 360);
  const p = cycle - Math.floor(cycle);
  const len = Math.max(0.01, Math.min(1, o.length / 100));
  if (p >= len) return 0;
  const fn = (WAVEFORMS[o.wave] || WAVEFORMS.rampInv)[1];
  return Math.max(0, Math.min(1, fn(p / len))) * Math.max(0, Math.min(1, o.size / 100));
}

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  const n = m ? parseInt(m[1], 16) : 0xffffff;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const css = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;

function drawFit(ctx, el, srcW, srcH, w, h, fit) {
  if (!srcW || !srcH) return;
  if (fit === 'stretch') { ctx.drawImage(el, 0, 0, w, h); return; }
  const s = fit === 'contain' ? Math.min(w / srcW, h / srcH) : Math.max(w / srcW, h / srcH);
  const dw = srcW * s, dh = srcH * s;
  ctx.drawImage(el, (w - dw) / 2, (h - dh) / 2, dw, dh);
}

// ---------------- Sources ----------------
class VideoSource {
  constructor(clip) {
    this.clip = clip;
    const v = document.createElement('video');
    v.muted = true; v.loop = clip.loop !== false; v.playsInline = true; v.preload = 'auto';
    v.crossOrigin = 'anonymous';
    v.src = clip.src;
    this.el = v;
  }
  start() { this.el.currentTime = 0; return this.el.play().catch(() => {}); }
  stop() { this.el.pause(); }
  setSpeed(s) { this.el.playbackRate = Math.max(0.1, Math.min(4, s)); }
  draw(ctx, w, h) {
    if (this.el.readyState >= 2) drawFit(ctx, this.el, this.el.videoWidth, this.el.videoHeight, w, h, this.clip.fit);
  }
  dispose() { this.el.pause(); this.el.removeAttribute('src'); this.el.load(); }
}

class ImageSource {
  constructor(clip) {
    this.clip = clip;
    this.el = new Image();
    this.el.src = clip.src;
  }
  start() {} stop() {} setSpeed() {}
  draw(ctx, w, h) {
    if (this.el.complete && this.el.naturalWidth) drawFit(ctx, this.el, this.el.naturalWidth, this.el.naturalHeight, w, h, this.clip.fit);
  }
  dispose() {}
}

class CameraSource {
  constructor(clip) {
    this.clip = clip;
    this.el = document.createElement('video');
    this.el.muted = true; this.el.playsInline = true;
    this.stream = null;
    this.error = null;
  }
  async start() {
    if (this.stream) return;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: {
          deviceId: this.clip.deviceId ? { exact: this.clip.deviceId } : undefined,
          width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 },
        },
        audio: false,
      });
      this.el.srcObject = this.stream;
      await this.el.play();
      this.error = null;
    } catch (err) {
      this.error = err.message || String(err);
      console.warn('Live input failed:', err);
    }
  }
  stop() {
    // Keep camera open while it's the live clip only, to free the device.
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }
  setSpeed() {}
  draw(ctx, w, h) {
    if (this.el.readyState >= 2) drawFit(ctx, this.el, this.el.videoWidth, this.el.videoHeight, w, h, this.clip.fit);
    else if (this.error) {
      ctx.fillStyle = '#300'; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#f88'; ctx.font = `${Math.round(h / 18)}px sans-serif`; ctx.textAlign = 'center';
      ctx.fillText('Live input not available: ' + this.error, w / 2, h / 2);
    }
  }
  dispose() { this.stop(); }
}

class GeneratorSource {
  constructor(clip) {
    this.clip = clip;
    this.sparks = [];
  }
  start() {} stop() {} setSpeed() {}
  dispose() {}
  draw(ctx, w, h, t) {
    const c1 = hexToRgb(this.clip.color1 || '#1e3cff');
    const c2 = hexToRgb(this.clip.color2 || '#a020f0');
    const rate = this.clip.rate ?? 1;
    t *= rate;
    switch (this.clip.generator) {
      case 'solid':
        ctx.fillStyle = css(c1); ctx.fillRect(0, 0, w, h); break;
      case 'wash': {
        const k = (Math.sin(t * 0.4) + 1) / 2;
        const g = ctx.createLinearGradient(0, 0, w, h);
        g.addColorStop(0, css(mix(c1, c2, k)));
        g.addColorStop(1, css(mix(c2, c1, k)));
        ctx.fillStyle = g; ctx.fillRect(0, 0, w, h); break;
      }
      case 'gradient': {
        const g = ctx.createLinearGradient(0, 0, w, 0);
        for (let i = 0; i <= 16; i++) {
          const x = i / 16;
          const k = (Math.sin((x - t * 0.15) * Math.PI * 2) + 1) / 2;
          g.addColorStop(x, css(mix(c1, c2, k)));
        }
        ctx.fillStyle = g; ctx.fillRect(0, 0, w, h); break;
      }
      case 'rainbow': {
        const g = ctx.createLinearGradient(0, 0, w, 0);
        for (let i = 0; i <= 12; i++) g.addColorStop(i / 12, `hsl(${(i / 12) * 360 + t * 40},100%,50%)`);
        ctx.fillStyle = g; ctx.fillRect(0, 0, w, h); break;
      }
      case 'pulse': {
        const k = 0.15 + 0.85 * (Math.sin(t * 1.2) + 1) / 2;
        ctx.fillStyle = css(c1.map((v) => v * k)); ctx.fillRect(0, 0, w, h); break;
      }
      case 'twinkle': {
        ctx.fillStyle = css(c1); ctx.fillRect(0, 0, w, h);
        const now = performance.now() / 1000;
        if (this.sparks.length < 60 && Math.random() < 0.5 * rate) {
          this.sparks.push({ x: Math.random() * w, y: Math.random() * h, born: now, life: 0.6 + Math.random() * 1.2 });
        }
        this.sparks = this.sparks.filter((s) => now - s.born < s.life);
        for (const s of this.sparks) {
          const a = Math.sin(((now - s.born) / s.life) * Math.PI);
          const r = Math.max(w, h) * 0.03;
          const g = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, r);
          g.addColorStop(0, css(c2, a)); g.addColorStop(1, css(c2, 0));
          ctx.fillStyle = g; ctx.fillRect(s.x - r, s.y - r, r * 2, r * 2);
        }
        break;
      }
      case 'chase': {
        ctx.fillStyle = css(c1); ctx.fillRect(0, 0, w, h);
        const bars = 4, bw = w / bars;
        const off = ((t * 0.25) % 1) * bw * 2;
        ctx.fillStyle = css(c2);
        for (let x = -bw * 2 + off; x < w; x += bw * 2) ctx.fillRect(x, 0, bw, h);
        break;
      }
      case 'rise': {
        ctx.fillStyle = css(c1); ctx.fillRect(0, 0, w, h);
        const k = (t * 0.2) % 1;
        const y = h - k * h * 1.6 + h * 0.3;
        const g = ctx.createLinearGradient(0, y - h * 0.5, 0, y + h * 0.5);
        g.addColorStop(0, css(c2, 0)); g.addColorStop(0.5, css(c2, 1)); g.addColorStop(1, css(c2, 0));
        ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
        break;
      }
      case 'ramp': {
        const o = { ...RAMP_DEFAULTS, ...this.clip };
        const beats = this.still ? 0.3 : beatClock.beats(o.bpm);
        const vertical = o.direction === 'bt' || o.direction === 'tb';
        const n = 192, len = vertical ? h : w;
        for (let i = 0; i < n; i++) {
          const u = (i + 0.5) / n;
          let x;
          switch (o.direction) {
            case 'rl': x = 1 - u; break;
            case 'bt': x = 1 - u; break;       // canvas y grows downward
            case 'co': x = Math.abs(u * 2 - 1); break;
            case 'oi': x = 1 - Math.abs(u * 2 - 1); break;
            default: x = u;
          }
          ctx.fillStyle = css(mix(c1, c2, rampValue(o, x, beats)));
          const a = Math.floor((i / n) * len), b = Math.ceil(((i + 1) / n) * len);
          if (vertical) ctx.fillRect(0, a, w, b - a); else ctx.fillRect(a, 0, b - a, h);
        }
        break;
      }
      case 'fire': {
        const cols = 24;
        for (let i = 0; i < cols; i++) {
          const n = Math.sin(t * 3 + i * 1.7) * 0.5 + Math.sin(t * 5.3 + i * 0.9) * 0.3 + Math.random() * 0.2;
          const k = 0.55 + 0.45 * n;
          const g = ctx.createLinearGradient(0, h, 0, 0);
          g.addColorStop(0, `rgb(255,${(120 + 60 * k) | 0},20)`);
          g.addColorStop(Math.max(0.05, Math.min(0.95, k)), `rgb(${(200 * k) | 0},${(50 * k) | 0},0)`);
          g.addColorStop(1, 'rgb(20,0,0)');
          ctx.fillStyle = g;
          ctx.fillRect((i / cols) * w, 0, w / cols + 1, h);
        }
        break;
      }
      default:
        ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h);
    }
  }
}

function createSource(clip) {
  switch (clip.type) {
    case 'video': return new VideoSource(clip);
    case 'image': return new ImageSource(clip);
    case 'camera': return new CameraSource(clip);
    case 'generator': return new GeneratorSource(clip);
    default: return new GeneratorSource({ generator: 'none' });
  }
}

// ---------------- Engine ----------------
// Layers are stacked bottom to top. Each layer plays one clip at a time with its own
// crossfade. Two pictures are built every frame:
//   canvas        – all layers (what fixtures following "All layers" see)
//   outputCanvas  – only layers marked "show on output" (what the LED wall / projector gets)
const BLEND = { normal: 'source-over', add: 'lighter', screen: 'screen', multiply: 'multiply' };

class LayerState {
  constructor(id, w, h) {
    this.id = id;
    this.canvas = document.createElement('canvas');
    this.canvas.width = w; this.canvas.height = h;
    this.ctx = this.canvas.getContext('2d');
    this.live = null; this.prev = null;
    this.fadeStart = 0; this.fadeTime = 1;
    this.opacity = 1; this.blend = 'normal'; this.output = true;
  }
  get active() { return !!(this.live || this.prev); }
}

export class Engine {
  constructor(width = 960, height = 540) {
    const mk = () => { const c = document.createElement('canvas'); c.width = width; c.height = height; return c; };
    this.canvas = mk();
    this.ctx = this.canvas.getContext('2d', { alpha: false });
    this.outputCanvas = mk();
    this.outCtx = this.outputCanvas.getContext('2d', { alpha: false });
    this.layers = new Map();
    this.order = [];          // layer ids, bottom first
    this.speed = 1;
    this.master = 1;
    this.blackout = false;
    this.time = 0;
    this.lastTick = performance.now();
  }

  get width() { return this.canvas.width; }
  get height() { return this.canvas.height; }

  setSize(w, h) {
    for (const c of [this.canvas, this.outputCanvas, ...[...this.layers.values()].map((l) => l.canvas)]) { c.width = w; c.height = h; }
  }

  // defs: [{ id, opacity (0..1), blend, output }] bottom first
  syncLayers(defs) {
    const keep = new Set(defs.map((d) => d.id));
    for (const [id, l] of this.layers) {
      if (!keep.has(id)) { for (const x of [l.live, l.prev]) if (x) this._dispose(x); this.layers.delete(id); }
    }
    for (const d of defs) {
      let l = this.layers.get(d.id);
      if (!l) { l = new LayerState(d.id, this.width, this.height); this.layers.set(d.id, l); }
      l.opacity = d.opacity ?? 1; l.blend = d.blend || 'normal'; l.output = d.output !== false;
    }
    this.order = defs.map((d) => d.id);
  }

  layer(id) { return this.layers.get(id); }
  liveClip(layerId) { return this.layers.get(layerId)?.live?.clip || null; }
  isLive(clipId) { for (const l of this.layers.values()) if (l.live?.clip.id === clipId) return true; return false; }

  play(layerId, clip, fadeTime) {
    const l = this.layers.get(layerId);
    if (!l) return;
    if (l.live && l.live.clip.id === clip.id) { l.live.source.start(); return; } // retrigger from the top
    if (l.prev) this._dispose(l.prev);
    l.prev = l.live;
    const source = createSource(clip);
    source.setSpeed(this.speed);
    source.start();
    l.live = { clip, source };
    l.fadeTime = Math.max(0, fadeTime ?? 1);
    l.fadeStart = performance.now();
    if (l.fadeTime === 0 && l.prev) { this._dispose(l.prev); l.prev = null; }
  }

  clear(layerId, fadeTime) {
    const l = this.layers.get(layerId);
    if (!l || !l.live) return;
    if (l.prev) this._dispose(l.prev);
    l.prev = l.live; l.live = null;
    l.fadeTime = Math.max(0, fadeTime ?? 1);
    l.fadeStart = performance.now();
  }

  clearAll(fadeTime) { for (const id of this.order) this.clear(id, fadeTime); }

  // Called when a clip's settings change while it's playing.
  refresh(clip) {
    for (const l of this.layers.values()) {
      for (const x of [l.live, l.prev]) {
        if (x && x.clip.id === clip.id) {
          x.clip = clip; x.source.clip = clip;
          if (clip.type === 'video' && x.source.el) x.source.el.loop = clip.loop !== false;
        }
      }
    }
  }

  setSpeed(s) {
    this.speed = s;
    for (const l of this.layers.values()) for (const x of [l.live, l.prev]) if (x) x.source.setSpeed(s);
  }

  _dispose(x) { try { x.source.dispose(); } catch (e) { /* ignore */ } }

  _renderLayer(l, now) {
    const { ctx } = l;
    const w = this.width, h = this.height;
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, w, h);
    const fade = l.fadeTime > 0 ? Math.min(1, (now - l.fadeStart) / (l.fadeTime * 1000)) : 1;
    if (l.prev) {
      ctx.globalAlpha = l.live ? 1 : 1 - fade;   // crossfade, or fade out to nothing
      if (ctx.globalAlpha > 0) l.prev.source.draw(ctx, w, h, this.time);
      if (fade >= 1) { this._dispose(l.prev); l.prev = null; }
    }
    if (l.live) {
      ctx.globalAlpha = l.prev ? fade : 1;
      l.live.source.draw(ctx, w, h, this.time);
    }
    ctx.globalAlpha = 1;
  }

  _composite(ctx, onlyOutput) {
    const w = this.width, h = this.height;
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    for (const id of this.order) {
      const l = this.layers.get(id);
      if (!l || l.opacity <= 0 || (onlyOutput && !l.output)) continue;
      ctx.globalAlpha = l.opacity;
      ctx.globalCompositeOperation = BLEND[l.blend] || 'source-over';
      ctx.drawImage(l.canvas, 0, 0);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    const level = this.level;
    if (level < 1) { ctx.fillStyle = `rgba(0,0,0,${1 - level})`; ctx.fillRect(0, 0, w, h); }
  }

  get level() { return this.blackout ? 0 : this.master; }

  render() {
    const now = performance.now();
    const dt = Math.min(0.25, (now - this.lastTick) / 1000);
    this.lastTick = now;
    this.time += dt * this.speed;
    for (const id of this.order) {
      const l = this.layers.get(id);
      if (l.active) this._renderLayer(l, now);
      else if (l.wasActive) l.ctx.clearRect(0, 0, this.width, this.height);
      l.wasActive = l.active;
    }
    this._composite(this.ctx, false);
    this._composite(this.outCtx, true);
    return this.canvas;
  }
}

// Render a still preview of a generator (for clip thumbnails).
export function generatorThumbnail(clip, w = 160, h = 90) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const src = new GeneratorSource(clip);
  src.still = true;
  src.draw(c.getContext('2d'), w, h, 2);
  return c.toDataURL();
}
