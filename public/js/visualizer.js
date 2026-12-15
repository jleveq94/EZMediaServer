// 3D stage visualizer: shows every fixture on a virtual stage, lit with the
// exact colours being sent to it, plus video screens showing the output picture.
import * as THREE from 'three';
import { OrbitControls } from '../vendor/three/OrbitControls.js';
import { fixtureCells } from './mapper.js';
import { placeOf, aimVector, barPoint, AIM_PRESETS } from './stage.js';

const MAX_LIGHTS = 24;           // real-time lights (beams and glows still draw for everything)
export const AIM_LABELS = Object.fromEntries(Object.entries(AIM_PRESETS).map(([k, v]) => [k, v.label]));
const v3 = (p) => new THREE.Vector3(p.x, p.y, p.z);

function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.2, 'rgba(255,255,255,0.75)');
  grd.addColorStop(0.5, 'rgba(255,255,255,0.18)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const beamMaterial = () => new THREE.ShaderMaterial({
  uniforms: { color: { value: new THREE.Color() }, opacity: { value: 0.2 } },
  vertexShader: 'varying float vH; void main(){ vH = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: 'uniform vec3 color; uniform float opacity; varying float vH; void main(){ gl_FragColor = vec4(color * opacity * pow(vH, 1.6), 1.0); }',
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
});

const tmpColor = new THREE.Color();
function setSrgb(color, rgb, scale = 1) {
  return color.setRGB((rgb ? rgb[0] : 0) / 255 * scale, (rgb ? rgb[1] : 0) / 255 * scale, (rgb ? rgb[2] : 0) / 255 * scale, THREE.SRGBColorSpace);
}
function average(colors) {
  if (!colors || !colors.length) return [0, 0, 0];
  let r = 0, g = 0, b = 0;
  for (const c of colors) { r += c[0]; g += c[1]; b += c[2]; }
  return [r / colors.length, g / colors.length, b / colors.length];
}

export class Visualizer {
  constructor() {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    this.canvas = this.renderer.domElement;
    this.canvas.className = 'viz-canvas';

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x030304);
    this.camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.1, 200);
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.minDistance = 2;
    this.controls.maxDistance = 60;

    this.glow = glowTexture();
    this.haze = 0.6;
    this.stage = { width: 12, depth: 8 };
    this.stageSettings = {};
    this.sceneSig = '';
    this.selected = new Set();
    this.photoTextures = new Map();
    this.fixtureObjs = new Map();
    this.signature = '';
    this.root = new THREE.Group();
    this.scene.add(this.root);
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.06));
    this._buildRoom();
    this.resetView('front');
    this.container = null;
    this.ro = new ResizeObserver(() => this._resize());
  }

  get stageHeight() { return this.stage.width * 9 / 16; }

  // mapping coordinates (0..1) -> metres on stage
  toStage(x, y, z = 0.3) {
    return new THREE.Vector3((x - 0.5) * this.stage.width, (1 - y) * this.stageHeight, z);
  }

  attach(container) {
    if (this.container === container) return;
    if (this.container) this.ro.unobserve(this.container);
    this.container = container;
    container.prepend(this.canvas);
    this.ro.observe(container);
    this._resize();
  }

  _resize() {
    if (!this.container) return;
    const r = this.container.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.renderer.setSize(r.width, r.height, false);
    this.camera.aspect = r.width / r.height;
    this.camera.updateProjectionMatrix();
  }

  setStage(settings = {}) {
    this.stageSettings = settings;
    const width = Number(settings.width) || 12, depth = Number(settings.depth) || 8;
    if (width === this.stage.width && depth === this.stage.depth) return;
    this.stage = { width, depth };
    this._buildRoom();
    this.signature = '';
    this.resetView(this.view || 'front');
  }

  resetView(name = 'front') {
    this.view = name;
    const H = this.stageHeight, W = this.stage.width, D = this.stage.depth;
    const target = new THREE.Vector3(0, H * 0.42, D * 0.15);
    if (name === 'top') this.camera.position.set(0, W * 1.25, D * 0.6 + 0.01);
    else if (name === 'side') this.camera.position.set(W * 1.05, H * 0.6, D * 0.9);
    else this.camera.position.set(0, H * 0.45, D + W * 0.95);
    this.controls.target.copy(target);
    this.controls.update();
  }

  _buildRoom() {
    if (this.room) { this.scene.remove(this.room); this.room.traverse((o) => { o.geometry?.dispose(); o.material?.dispose?.(); }); }
    const W = this.stage.width, H = this.stageHeight, D = this.stage.depth;
    const room = new THREE.Group();
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(W * 1.6, D + 6), new THREE.MeshStandardMaterial({ color: 0x2a2a2e, roughness: 0.55, metalness: 0.15 }));
    floor.rotation.x = -Math.PI / 2; floor.position.set(0, 0, (D + 6) / 2 - 0.01);
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(W * 1.6, H * 1.3), new THREE.MeshStandardMaterial({ color: 0x3a3a3f, roughness: 0.95 }));
    wall.position.set(0, H * 0.65, -0.02);
    // stage edge
    const deck = new THREE.Mesh(new THREE.BoxGeometry(W * 1.2, 0.5, D), new THREE.MeshStandardMaterial({ color: 0x18181b, roughness: 0.7 }));
    deck.position.set(0, -0.25, D / 2);
    const edge = new THREE.Mesh(new THREE.BoxGeometry(W * 1.2, 0.04, 0.04), new THREE.MeshBasicMaterial({ color: 0x333333 }));
    edge.position.set(0, 0.0, D);
    // a few silhouettes of audience chairs for scale
    const chairs = new THREE.Group();
    const chairMat = new THREE.MeshStandardMaterial({ color: 0x111114, roughness: 0.9 });
    const chairGeo = new THREE.BoxGeometry(0.5, 0.9, 0.5);
    for (let row = 0; row < 4; row++) {
      for (let i = -6; i <= 6; i++) {
        if (i === 0) continue;
        const c = new THREE.Mesh(chairGeo, chairMat);
        c.position.set(i * 0.75, -0.05, D + 2.2 + row * 1.1);
        chairs.add(c);
      }
    }
    room.add(floor, wall, deck, edge, chairs);
    this.room = room;
    this.scene.add(room);
    this.sceneSig = '';
  }

  // ---------- scenery and reference photos from the Stage Designer ----------
  _photoTexture(file) {
    if (!this.photoTextures.has(file)) {
      const t = new THREE.TextureLoader().load('/stage-photos/' + encodeURIComponent(file), (tex) => { tex.needsUpdate = true; this.sceneSig = ''; });
      t.colorSpace = THREE.SRGBColorSpace;
      this.photoTextures.set(file, t);
    }
    return this.photoTextures.get(file);
  }

  _buildScenery() {
    const st = this.stageSettings || {};
    const sig = JSON.stringify([st.objects, st.photos, this.stage]);
    if (sig === this.sceneSig) return;
    this.sceneSig = sig;
    if (this.scenery) {
      this.scene.remove(this.scenery);
      this.scenery.traverse((o) => { o.geometry?.dispose(); if (o.material && !o.material.userData.shared) o.material.dispose(); });
    }
    const g = new THREE.Group();
    const metal = this._metal || (this._metal = Object.assign(new THREE.MeshStandardMaterial({ color: 0x8a8d93, roughness: 0.35, metalness: 0.8 }), { userData: { shared: true } }));
    const riserMat = this._riserMat || (this._riserMat = Object.assign(new THREE.MeshStandardMaterial({ color: 0x1d1d22, roughness: 0.6 }), { userData: { shared: true } }));
    const wallMat = this._wallMat || (this._wallMat = Object.assign(new THREE.MeshStandardMaterial({ color: 0x34343a, roughness: 0.9 }), { userData: { shared: true } }));
    for (const o of st.objects || []) {
      if (o.type === 'riser') {
        const m = new THREE.Mesh(new THREE.BoxGeometry(o.w, Math.max(0.01, o.h), o.d), riserMat);
        m.position.set(o.x, o.h / 2, o.z);
        m.rotation.y = -(o.rot || 0) * Math.PI / 180;
        g.add(m);
      } else if (o.type === 'truss' || o.type === 'wall') {
        const a = new THREE.Vector3(o.x1, 0, o.z1), b = new THREE.Vector3(o.x2, 0, o.z2);
        const len = Math.max(0.05, a.distanceTo(b));
        const angle = Math.atan2(-(o.z2 - o.z1), o.x2 - o.x1);
        if (o.type === 'truss') {
          // box truss: four chords
          const s = o.size || 0.3;
          const tg = new THREE.Group();
          for (const [dy, dz] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
            const chord = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, len, 6), metal);
            chord.rotation.z = Math.PI / 2;
            chord.position.set(0, dy * s / 2, dz * s / 2);
            tg.add(chord);
          }
          const rungs = Math.max(2, Math.round(len / s));
          for (let i = 0; i <= rungs; i++) {
            const rung = new THREE.Mesh(new THREE.BoxGeometry(0.02, s, s), metal);
            rung.position.x = -len / 2 + (len * i) / rungs;
            tg.add(rung);
          }
          tg.position.set((o.x1 + o.x2) / 2, o.y ?? 4, (o.z1 + o.z2) / 2);
          tg.rotation.y = angle;
          g.add(tg);
        } else {
          const m = new THREE.Mesh(new THREE.BoxGeometry(len, o.h || 2.4, 0.1), wallMat);
          m.position.set((o.x1 + o.x2) / 2, (o.h || 2.4) / 2, (o.z1 + o.z2) / 2);
          m.rotation.y = angle;
          g.add(m);
        }
      } else if (o.type === 'pillar') {
        const m = new THREE.Mesh(new THREE.CylinderGeometry(o.r || 0.25, o.r || 0.25, o.h || 4, 20), wallMat);
        m.position.set(o.x, (o.h || 4) / 2, o.z);
        g.add(m);
      }
    }
    // reference photos (only when turned on for 3D)
    const ph = st.photos || {};
    for (const [view, p] of Object.entries(ph)) {
      if (!p || !p.file || !p.show3d || !p.aspect) continue;
      const w = p.w, hgt = p.w / p.aspect;
      const mat = new THREE.MeshBasicMaterial({ map: this._photoTexture(p.file), transparent: true, opacity: (p.opacity ?? 60) / 100 * 0.8, toneMapped: false, depthWrite: false });
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, hgt), mat);
      if (view === 'front') m.position.set(p.x, p.y + hgt / 2, 0.01);
      else { m.rotation.x = -Math.PI / 2; m.position.set(p.x, 0.005, p.z); }
      g.add(m);
    }
    this.scenery = g;
    this.scene.add(g);
  }

  setSelected(ids) {
    const next = new Set(ids || []);
    if (next.size === this.selected.size && [...next].every((id) => this.selected.has(id))) return;
    this.selected = next;
    this._updateSelection();
  }

  _updateSelection() {
    if (this.selBoxes) for (const b of this.selBoxes) { this.scene.remove(b); b.geometry.dispose(); b.material.dispose(); }
    this.selBoxes = [];
    for (const id of this.selected) {
      const obj = this.fixtureObjs.get(id);
      if (!obj) continue;
      const box = new THREE.Box3().setFromObject(obj.body || obj.group);
      if (box.isEmpty()) continue;
      box.expandByScalar(0.08);
      const helper = new THREE.Box3Helper(box, 0x4aa3ff);
      this.scene.add(helper);
      this.selBoxes.push(helper);
    }
  }

  _clearFixtures() {
    for (const obj of this.fixtureObjs.values()) {
      this.root.remove(obj.group);
      obj.group.traverse((o) => { o.geometry?.dispose(); if (o.material && o.material !== this.sharedBody) o.material.dispose?.(); });
      obj.texture?.dispose();
    }
    this.fixtureObjs.clear();
  }

  _rebuild(fixtures, engineCanvas) {
    this._clearFixtures();
    this.sharedBody = this.sharedBody || new THREE.MeshStandardMaterial({ color: 0x0c0c0e, roughness: 0.6, metalness: 0.4 });
    let lights = 0;
    for (const f of fixtures) {
      const group = new THREE.Group();
      const obj = { group, f };
      const P = placeOf(f, this.stageSettings);
      if (f.type === 'bar') {
        const a = new THREE.Vector3(P.x1, P.y1, P.z1), b = new THREE.Vector3(P.x2, P.y2, P.z2);
        const len = Math.max(0.01, a.distanceTo(b));
        const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, len + 0.06, 10), this.sharedBody);
        tube.position.copy(a).add(b).multiplyScalar(0.5);
        tube.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
        group.add(tube);
        obj.body = tube;
        const cells = fixtureCells(f);
        // LEDs face the audience side of the tube
        const out = new THREE.Vector3(0, 0, 1);
        const at = (i, off) => v3(barPoint(P, i, cells.length)).addScaledVector(out, off);
        const pos = new Float32Array(cells.length * 3);
        cells.forEach((c, i) => { const p = at(i, 0.04); pos.set([p.x, p.y, p.z], i * 3); });
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(cells.length * 3), 3));
        const spacing = len / Math.max(1, cells.length);
        // each pixel: a solid unlit LED + a soft additive halo
        const r = Math.max(0.018, Math.min(0.055, spacing * 0.45));
        obj.leds = new THREE.InstancedMesh(new THREE.SphereGeometry(r, 10, 8), new THREE.MeshBasicMaterial({ toneMapped: false }), cells.length);
        const m = new THREE.Matrix4();
        cells.forEach((c, i) => { const p = at(i, 0.045); m.makeTranslation(p.x, p.y, p.z); obj.leds.setMatrixAt(i, m); obj.leds.setColorAt(i, tmpColor.setRGB(0, 0, 0)); });
        obj.core = obj.leds;
        obj.halo = new THREE.Points(geo, new THREE.PointsMaterial({ size: Math.max(0.35, spacing * 4), map: this.glow, vertexColors: true, transparent: true, opacity: 0.3, depthWrite: false, blending: THREE.AdditiveBlending }));
        group.add(obj.leds, obj.halo);
        if (lights < MAX_LIGHTS) {
          obj.light = new THREE.PointLight(0xffffff, 0, Math.max(4, len * 1.4), 1.6);
          obj.light.position.copy(tube.position).add(new THREE.Vector3(0, 0, 0.35));
          group.add(obj.light); lights++;
        }
        obj.lightScale = Math.min(3, 0.6 + len * 0.6);
      } else if (f.type === 'light') {
        const p = new THREE.Vector3(P.x, P.y, P.z);
        const dir = v3(aimVector(P.pan, P.tilt)).normalize();
        const can = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.13, 0.3, 16), this.sharedBody);
        can.position.copy(p);
        can.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir);
        const lens = new THREE.Mesh(new THREE.CircleGeometry(0.14, 20), new THREE.MeshBasicMaterial({ color: 0x000000 }));
        lens.position.copy(p).addScaledVector(dir, 0.16);
        lens.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
        const beamLen = 9;
        const coneGeo = new THREE.ConeGeometry(beamLen * Math.tan(0.32), beamLen, 32, 1, true);
        coneGeo.translate(0, -beamLen / 2, 0);
        const beam = new THREE.Mesh(coneGeo, beamMaterial());
        beam.position.copy(p).addScaledVector(dir, 0.16);
        beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir);
        group.add(can, lens, beam);
        obj.lens = lens; obj.beam = beam; obj.body = can;
        if (lights < MAX_LIGHTS) {
          const spot = new THREE.SpotLight(0xffffff, 0, 30, 0.34, 0.5, 1.2);
          spot.position.copy(p);
          spot.target.position.copy(p).addScaledVector(dir, 5);
          group.add(spot, spot.target);
          obj.light = spot; lights++;
        }
      } else if (f.type === 'matrix' || f.type === 'screen') {
        const w = Math.max(0.05, P.w), h = Math.max(0.05, P.h);
        const panelGroup = new THREE.Group();
        panelGroup.position.set(P.x, P.y, P.z);
        panelGroup.rotation.y = (P.yaw || 0) * Math.PI / 180;
        group.add(panelGroup);
        const backing = new THREE.Mesh(new THREE.BoxGeometry(w + 0.08, h + 0.08, 0.08), this.sharedBody);
        backing.position.set(0, 0, -0.05);
        obj.body = backing;
        let tex;
        if (f.type === 'matrix') {
          const cols = Math.max(1, f.cols | 0), rows = Math.max(1, f.rows | 0);
          obj.data = new Uint8Array(cols * rows * 4);
          tex = new THREE.DataTexture(obj.data, cols, rows, THREE.RGBAFormat);
          tex.magFilter = THREE.NearestFilter; tex.minFilter = THREE.LinearFilter;
          tex.flipY = false;
          obj.cols = cols; obj.rows = rows;
          obj.cellIndex = this._matrixIndex(f, cols, rows);
        } else {
          tex = new THREE.CanvasTexture(engineCanvas);
          tex.offset.set(f.x, 1 - f.y - f.h);
          tex.repeat.set(f.w, f.h);
        }
        tex.colorSpace = THREE.SRGBColorSpace;
        const panel = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
        panelGroup.add(backing, panel);
        obj.texture = tex;
        if (lights < MAX_LIGHTS) {
          obj.light = new THREE.PointLight(0xffffff, 0, Math.max(w, h) * 2, 1.4);
          obj.light.position.set(0, 0, Math.max(w, h) * 0.4);
          panelGroup.add(obj.light); lights++;
        }
        obj.lightScale = Math.min(6, w * h * 0.5 + 1);
      }
      this.root.add(group);
      this.fixtureObjs.set(f.id, obj);
    }
    this.root.updateMatrixWorld(true);
    this._updateSelection();
  }

  // matrix cells come in wiring order; work out which texel each one lands on
  _matrixIndex(f, cols, rows) {
    return fixtureCells(f).map((c) => {
      const col = Math.min(cols - 1, Math.floor(((c.x - f.x) / f.w) * cols));
      const row = Math.min(rows - 1, Math.floor(((c.y - f.y) / f.h) * rows));
      return (rows - 1 - row) * cols + col; // texture row 0 is at the bottom
    });
  }

  _signature(fixtures) {
    return JSON.stringify(fixtures.map((f) => [f.id, f.type, f.x1, f.y1, f.x2, f.y2, f.pixels, f.x, f.y, f.w, f.h, f.cols, f.rows, f.wiring, f.start, f.z, f.aim, f.place]))
      + this.stage.width + 'x' + this.stage.depth;
  }

  render(fixtures, colors, engineCanvas) {
    if (!this.container) return;
    const sig = this._signature(fixtures);
    if (sig !== this.signature) { this.signature = sig; this._rebuild(fixtures, engineCanvas); }
    this._buildScenery();
    const haze = this.haze;
    for (const obj of this.fixtureObjs.values()) {
      const f = obj.f;
      const fc = colors.get(f.id);
      if (f.type === 'bar' && obj.leds) {
        const attr = obj.halo.geometry.getAttribute('color');
        for (let i = 0; i < attr.count; i++) {
          // LEDs look brighter to the eye than their raw value: lift dark pixels a little
          const c = fc && fc[i];
          const lifted = c && [Math.pow(c[0] / 255, 0.7) * 255, Math.pow(c[1] / 255, 0.7) * 255, Math.pow(c[2] / 255, 0.7) * 255];
          setSrgb(tmpColor, lifted);
          obj.leds.setColorAt(i, tmpColor);
          attr.setXYZ(i, tmpColor.r, tmpColor.g, tmpColor.b);
        }
        obj.leds.instanceColor.needsUpdate = true;
        attr.needsUpdate = true;
        obj.halo.material.opacity = 0.12 + 0.35 * haze;
      } else if (f.type === 'light') {
        const c = fc && fc[0];
        setSrgb(obj.lens.material.color, c);
        setSrgb(obj.beam.material.uniforms.color.value, c);
        obj.beam.material.uniforms.opacity.value = 0.03 + 0.25 * haze;
        obj.beam.visible = haze > 0.01;
      } else if (f.type === 'matrix' && obj.data) {
        const d = obj.data;
        d.fill(0);
        if (fc) for (let i = 0; i < fc.length && i < obj.cellIndex.length; i++) {
          const k = obj.cellIndex[i] * 4;
          d[k] = fc[i][0]; d[k + 1] = fc[i][1]; d[k + 2] = fc[i][2]; d[k + 3] = 255;
        }
        obj.texture.needsUpdate = true;
      } else if (f.type === 'screen') {
        obj.texture.needsUpdate = true;
      }
      if (obj.light) {
        const avg = f.type === 'screen' ? (this._screenAvg || [60, 60, 60]) : average(fc);
        setSrgb(obj.light.color, avg);
        const lum = Math.max(avg[0], avg[1], avg[2]) / 255;
        obj.light.intensity = f.type === 'light' ? 60 * lum : 6 * (obj.lightScale || 1) * lum;
        // normalise the colour so intensity carries brightness
        if (lum > 0) obj.light.color.multiplyScalar(1 / Math.max(obj.light.color.r, obj.light.color.g, obj.light.color.b, 1e-4));
      }
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  // average colour of the output picture, used to light the room from video screens
  setScreenAverage(rgb) { this._screenAvg = rgb; }
}
