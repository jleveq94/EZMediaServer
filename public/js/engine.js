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
};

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
export class Engine {
  constructor(width = 960, height = 540) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = width; this.canvas.height = height;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true, alpha: false });
    this.live = null;   // { clip, source, startedAt }
    this.prev = null;   // fading-out layer
    this.fadeStart = 0;
    this.fadeTime = 1;
    this.speed = 1;
    this.master = 1;
    this.blackout = false;
    this.time = 0;
    this.lastTick = performance.now();
  }

  get width() { return this.canvas.width; }
  get height() { return this.canvas.height; }

  play(clip, fadeTime) {
    if (this.live && this.live.clip.id === clip.id) {
      this.live.source.start(); // retrigger from top
      return;
    }
    if (this.prev) this._disposeLayer(this.prev);
    this.prev = this.live;
    const source = createSource(clip);
    source.setSpeed(this.speed);
    source.start();
    this.live = { clip, source };
    this.fadeTime = Math.max(0, fadeTime ?? 1);
    this.fadeStart = performance.now();
    if (this.fadeTime === 0 && this.prev) { this._disposeLayer(this.prev); this.prev = null; }
  }

  clear(fadeTime) {
    if (this.prev) this._disposeLayer(this.prev);
    this.prev = this.live;
    this.live = null;
    this.fadeTime = Math.max(0, fadeTime ?? 1);
    this.fadeStart = performance.now();
  }

  // Called when a clip's settings change while it's live.
  refresh(clip) {
    for (const layer of [this.live, this.prev]) {
      if (layer && layer.clip.id === clip.id) {
        layer.clip = clip;
        layer.source.clip = clip;
        if (layer.source.el && layer.source.el.loop !== undefined && clip.type === 'video') layer.source.el.loop = clip.loop !== false;
      }
    }
  }

  setSpeed(s) {
    this.speed = s;
    for (const l of [this.live, this.prev]) if (l) l.source.setSpeed(s);
  }

  _disposeLayer(layer) { try { layer.source.dispose(); } catch (e) { /* ignore */ } }

  render() {
    const now = performance.now();
    const dt = Math.min(0.25, (now - this.lastTick) / 1000);
    this.lastTick = now;
    this.time += dt * this.speed;

    const { ctx } = this;
    const w = this.width, h = this.height;
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);

    const fade = this.fadeTime > 0 ? Math.min(1, (now - this.fadeStart) / (this.fadeTime * 1000)) : 1;
    if (this.prev) {
      this.prev.source.draw(ctx, w, h, this.time);
      if (fade >= 1) { this._disposeLayer(this.prev); this.prev = null; }
    }
    if (this.live) {
      ctx.globalAlpha = this.prev ? fade : 1;
      this.live.source.draw(ctx, w, h, this.time);
      ctx.globalAlpha = 1;
    } else if (this.prev) {
      // fading to black
      ctx.fillStyle = `rgba(0,0,0,${fade})`;
      ctx.fillRect(0, 0, w, h);
    }

    const level = this.blackout ? 0 : this.master;
    if (level < 1) {
      ctx.fillStyle = `rgba(0,0,0,${1 - level})`;
      ctx.fillRect(0, 0, w, h);
    }
    return this.canvas;
  }
}

// Render a still preview of a generator (for clip thumbnails).
export function generatorThumbnail(clip, w = 160, h = 90) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  new GeneratorSource(clip).draw(c.getContext('2d'), w, h, 2);
  return c.toDataURL();
}
