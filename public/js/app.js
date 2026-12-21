// EZ Media Server – control page
import { Engine, GENERATORS, CLIP_FX, clipFadeTime, generatorThumbnail, beatClock, WAVEFORMS, RAMP_DIRECTIONS, RAMP_DEFAULTS, startsOnHit,
  BLEND_MODES, TRANSITIONS, LOOK_KEYS, endMode, TEXT_FONTS } from './engine.js';
import { CHANNEL_TYPES, computePatch, buildDmx, packUniverses, fixtureCells, cellCount, parseChannels, isDmx } from './mapper.js';
import { KINDS, BUILTIN_PROFILES, POSITIONS } from './library.js';
import { Visualizer, AIM_LABELS } from './visualizer.js';
import { StageDesigner } from './stagedesign.js';
import { placeOf, ensurePlace, stageDims, AIM_PRESETS, SCENERY, newScenery, matchMappingToStage, placeCentre, floorHeightAt, FT } from './stage.js';
import { ControlInput, controlChannelMap, controlChannelCount, CONTROL_LAYERS } from './control.js';

// ---------------------------------------------------------------- helpers
const $ = (sel) => document.querySelector(sel);
const uid = () => Math.random().toString(36).slice(2, 10);
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(c));
  return el;
}
function toast(msg, ms = 2500) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), ms);
}
const clamp01 = (v) => Math.max(0, Math.min(1, v));

// Modal dialogs (they can stack, e.g. building a profile from inside the Add Fixtures wizard).
// buttons: [{label, value, class}] -> resolves with the clicked value, or null if closed.
const dialogStack = [];
function openDialog(title, body, buttons = [{ label: 'Close', value: null }]) {
  const bb = h('div', { class: 'dialog-buttons' });
  const dlg = h('dialog', {}, h('form', { method: 'dialog', class: 'dialog-inner', onsubmit: (e) => e.preventDefault() },
    h('h2', {}, title), h('div', { class: 'dialog-body' }, body), bb));
  document.body.append(dlg);
  dialogStack.push(dlg);
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    for (const btn of buttons) {
      bb.append(h('button', { class: btn.class || '', type: 'button', onclick: () => { finish(btn.value); dlg.close(); } }, btn.label));
    }
    dlg.addEventListener('close', () => {
      finish(null);
      dialogStack.splice(dialogStack.indexOf(dlg), 1);
      dlg.remove();
    });
    dlg.showModal();
  });
}
const closeDialog = () => dialogStack[dialogStack.length - 1]?.close();

// ---------------------------------------------------------------- show state
function defaultLayers() {
  return [
    { id: 'L1', name: 'Background', opacity: 100, blend: 'normal', output: true },
    { id: 'L2', name: 'Lights only', opacity: 100, blend: 'normal', output: false },
  ];
}
function defaultShow() {
  const g = (name, generator, color1, color2) => ({ id: uid(), type: 'generator', name, generator, color1, color2, rate: 1, layer: 'L1' });
  return {
    version: 2,
    layers: defaultLayers(),
    settings: {
      sacn: { mode: 'multicast', unicastIp: '', interfaceIp: '', sourceName: 'EZ Media Server', priority: 100 },
      artnet: { broadcast: '', offset: 1 },
      fps: 40, fade: 1, master: 100, speed: 100, resolution: '960x540', showOverlay: true,
      stage: { width: 12, depth: 8 }, outputDisplay: '', previewMode: 'video', haze: 60,
      control: { enabled: false, universe: 100, address: 1, cues: false, lead: 0, videoLead: 0 },
      osc: { enabled: false, port: 7000 },
      bpm: 120, notes: '', lightDelay: 0,
      cuelist: null,
    },
    cuelists: [],
    profiles: [],
    clips: [
      g('Worship Wash', 'wash', '#1a2cff', '#7a1cff'),
      g('Warm Glow', 'solid', '#ff8a1c', '#000000'),
      g('Breathe Blue', 'pulse', '#2050ff', '#000000'),
      g('Sunrise', 'gradient', '#ff3c00', '#ffb000'),
      g('Starry Night', 'twinkle', '#050a30', '#ffffff'),
      g('Rising Glow', 'rise', '#12002e', '#ff2080'),
      g('Candlelight', 'fire', '#000000', '#000000'),
      g('Rainbow', 'rainbow', '#000000', '#000000'),
    ],
    fixtures: [],
  };
}

let show = defaultShow();
// Every change goes to the server's working copy a moment later (so nothing is lost). With auto save
// on, the server also writes it into the named show file; otherwise the show shows "Unsaved changes".
let saveTimer = null;
let project = null;       // { name, autosave, backupMinutes, dirty, savedAt, backedUpAt }
let baselineNext = false; // the next write only stores a show that was just loaded (not a change)
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, 400);
  if (project?.autosave && project.name) setProjectState('Saving…');
}
async function flushSave() {
  clearTimeout(saveTimer); saveTimer = null;
  const baseline = baselineNext; baselineNext = false;
  try {
    const r = await fetch('/api/show' + (baseline ? '?baseline=1' : ''), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(show) });
    const j = await r.json();
    if (j.project) setProject(j.project);
  } catch (e) { toast('Could not save show – is the server running?'); }
}

// ---------------------------------------------------------------- engine
let engine = new Engine(960, 540);
window.ezEngine = engine; // handy for troubleshooting from the dev tools
let patchInfo = computePatch([]);
const identify = new Map();           // fixtureId -> until timestamp
let lastColors = new Map();
const sampleCanvas = document.createElement('canvas');
const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });
let outputStream = null;
let outputWin = null;

function applyResolution() {
  const [w, hgt] = (show.settings.resolution || '960x540').split('x').map(Number);
  if (engine.width === w && engine.height === hgt) return;
  engine.setSize(w, hgt);
  outputStream = null;
  if (outputWin && !outputWin.closed) attachOutput(outputWin);
}
// sampling resolution: small is fast and averages pixels nicely
function sampleSize() {
  const s = Math.min(1, 640 / engine.width);
  return [Math.round(engine.width * s), Math.round(engine.height * s)];
}

function patchChanged() {
  patchInfo = computePatch(show.fixtures);
  sendConfig();
  renderFixtureList();
  renderUniverseSummary();
  updatePatchHint();
}

// ---------------------------------------------------------------- WebSocket to server
let ws = null;
let wsOk = false;
let serverStatus = { packetsPerSec: 0, universes: 0 };
function connect() {
  ws = new WebSocket(`ws://${location.host}/ws`);
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => { wsOk = true; sentEmpty = false; sendConfig(); updateStatus(); };
  ws.onclose = () => { wsOk = false; updateStatus(); setTimeout(connect, 1500); };
  ws.onerror = () => {};
  ws.onmessage = (e) => {
    try {
      const m = JSON.parse(e.data);
      if (m.type === 'status') { serverStatus = m; updateStatus(); updateControlStatus(); updateOscStatus(); if (currentTab === 'settings') renderArtnetList(); }
      else if (m.type === 'dmxin') onControlDmx(m);
      else if (m.type === 'osc') onOsc(m);
    } catch (err) { /* ignore */ }
  };
}
function sendConfig() {
  if (!wsOk) return;
  const { routes, sacnDest, artnetDest } = outputRoutes();
  ws.send(JSON.stringify({
    type: 'config', sacn: { ...show.settings.sacn, destinations: sacnDest }, control: show.settings.control, osc: show.settings.osc,
    routes, artnet: { ...show.settings.artnet, destinations: artnetDest },
  }));
}
// Which protocol(s) each universe goes out on, from the fixtures patched into it.
// Per-fixture controller IPs become per-universe unicast destinations for that fixture's protocol.
const PROTOCOLS = [['sacn', 'sACN'], ['artnet', 'Art-Net'], ['both', 'sACN + Art-Net']];
const protocolOf = (f) => (f.protocol === 'artnet' || f.protocol === 'both' ? f.protocol : 'sacn');
function outputRoutes() {
  const routes = {}, sacnDest = {}, artnetDest = {};
  for (const f of show.fixtures) {
    const p = patchInfo.patch.get(f.id);
    if (!p) continue;
    const proto = protocolOf(f);
    const ip = (f.ip || '').trim();
    for (const u of new Set(p.cells.map((c) => c.u))) {
      const r = routes[u] || (routes[u] = { sacn: false, artnet: false });
      if (proto !== 'artnet') { r.sacn = true; if (ip) sacnDest[u] = ip; }
      if (proto !== 'sacn') { r.artnet = true; if (ip) artnetDest[u] = ip; }
    }
  }
  return { routes, sacnDest, artnetDest };
}
/** Art-Net address (Net:Sub-Net:Universe) an app universe goes out as. */
function artnetAddress(u) {
  const pa = Math.max(0, u - (show.settings.artnet?.offset === 0 ? 0 : 1));
  return `${(pa >> 8) & 0x7f}:${(pa >> 4) & 0xf}:${pa & 0xf}`;
}

function updateStatus() {
  const dot = $('#statusDot'), txt = $('#statusText');
  if (!wsOk) { dot.className = 'dot'; txt.textContent = 'Server not connected'; return; }
  if (!show.fixtures.some(isDmx)) { dot.className = 'dot idle'; txt.textContent = 'Connected – no DMX fixtures yet'; return; }
  dot.className = serverStatus.packetsPerSec > 0 ? 'dot ok' : 'dot idle';
  const { routes } = outputRoutes();
  const rs = Object.values(routes);
  const ns = rs.filter((r) => r.sacn).length, na = rs.filter((r) => r.artnet).length;
  const parts = [];
  if (ns) parts.push(`sACN ${ns}`);
  if (na) parts.push(`Art-Net ${na}`);
  txt.textContent = `${parts.join(' + ')} universe${ns + na === 1 ? '' : 's'} · ${serverStatus.packetsPerSec} pkt/s`;
}

// ---------------------------------------------------------------- main loop
// A worker drives the clock so output keeps running when the tab is in the background.
// It only schedules the next frame after the page says the last one is done,
// so a slow frame can never pile up a backlog of ticks.
const TICKER_SRC = `
let interval = 25, next = 0, timer = null, busy = false;
function schedule() {
  const now = performance.now();
  next = Math.max(next + interval, now);
  timer = setTimeout(() => { timer = null; busy = true; postMessage(0); }, next - now);
}
onmessage = (e) => {
  if (e.data === 'done') { busy = false; schedule(); }
  else if (e.data === 'now') { if (timer && !busy) { clearTimeout(timer); timer = null; next = performance.now(); busy = true; postMessage(0); } }
  else { interval = e.data; if (!timer && !busy) schedule(); }
};`;
const ticker = new Worker(URL.createObjectURL(new Blob([TICKER_SRC], { type: 'text/javascript' })));
ticker.onmessage = () => {
  try { tick(); } catch (err) { console.error(err); } finally { ticker.postMessage('done'); }
};
function setFps() { ticker.postMessage(Math.round(1000 / (Number(show.settings.fps) || 40))); }

// Which picture a fixture follows: 'all' layers, or one layer's id.
function sourceKey(f) { return f.source && f.source !== 'all' && engine.layer(f.source) ? f.source : 'all'; }
const samplers = new Map(); // key -> { canvas, ctx }
function samplePicture(key) {
  const src = key === 'all' ? engine.canvas : engine.layer(key).canvas;
  const [sw, sh] = sampleSize();
  let smp = samplers.get(key);
  if (!smp) {
    const c = key === 'all' ? sampleCanvas : document.createElement('canvas');
    smp = { canvas: c, ctx: key === 'all' ? sampleCtx : c.getContext('2d', { willReadFrequently: true }) };
    samplers.set(key, smp);
  }
  if (smp.canvas.width !== sw || smp.canvas.height !== sh) { smp.canvas.width = sw; smp.canvas.height = sh; }
  smp.ctx.clearRect(0, 0, sw, sh);
  smp.ctx.drawImage(src, 0, 0, sw, sh);
  return smp.ctx.getImageData(0, 0, sw, sh);
}

let sentEmpty = false;
function tick() {
  engine.render();
  const needSample = show.fixtures.some(isDmx) || (vizVisible() && show.fixtures.length);
  if (needSample) {
    // sample every picture that some fixture follows: all layers, or one layer
    const images = new Map();
    for (const f of show.fixtures) {
      const key = sourceKey(f);
      if (!images.has(key)) images.set(key, samplePicture(key));
    }
    const img = images.get('all') || samplePicture('all');
    const level = engine.level;
    const { universes, colors } = buildDmx(show.fixtures, (f) => images.get(sourceKey(f)), {
      patchInfo, identify, level,
      scaleFor: (f) => (sourceKey(f) === 'all' ? 1 : level * ((layerById(f.source)?.opacity ?? 100) / 100)),
    });
    lastColors = colors;
    if (universes.size) {
      sendLights(packUniverses(universes));
      sentEmpty = false;
    } else if (wsOk && !sentEmpty) { sendLights(new Uint8Array(0)); sentEmpty = true; }
    if (vizVisible() && show.fixtures.some((f) => f.type === 'screen')) viz.setScreenAverage(averageImage(img));
    for (const k of samplers.keys()) if (k !== 'all' && !engine.layer(k)) samplers.delete(k);
  } else if (wsOk && !sentEmpty) {
    sendLights(new Uint8Array(0)); // tells the server to stop sending old universes
    sentEmpty = true;
  }
  flushLights();
}
// Light delay: frames wait this long before going out, so the lights match a slower LED wall.
const lightQueue = [];
function sendLights(data) {
  if ((Number(show.settings.lightDelay) || 0) <= 0) {
    lightQueue.length = 0;
    if (wsOk && ws.bufferedAmount < 200000) ws.send(data);
    return;
  }
  lightQueue.push({ at: performance.now(), data });
  if (lightQueue.length > 120) lightQueue.shift();
}
function flushLights() {
  const d = Number(show.settings.lightDelay) || 0, now = performance.now();
  while (lightQueue.length && (d <= 0 || lightQueue[0].at <= now - d)) {
    const { data } = lightQueue.shift();
    if (wsOk && ws.bufferedAmount < 200000) ws.send(data);
  }
}

// Screen drawing runs at the display's pace, separately from the light output.
function drawFrame() {
  drawBeatLights();
  if (currentTab === 'show' && show.settings.previewMode !== 'stage') drawPreview($('#showPreview'), show.settings.showOverlay, false);
  else if (currentTab === 'map') drawPreview($('#mapCanvas'), true, true);
  if (vizVisible()) viz.render(show.fixtures, lastColors, engine.outputCanvas);
  if (currentTab === 'stage' && stageLayout() !== '3d' && !document.hidden) designer.draw();
  requestAnimationFrame(drawFrame);
}

// ---------------------------------------------------------------- stage visualizer
// The 3D view is optional: if the computer can't create a WebGL view, everything else keeps working.
let viz = null;
try { viz = new Visualizer(); } catch (err) { console.warn('3D stage view unavailable:', err.message); }
function vizVisible() {
  return !!viz && !document.hidden && ((currentTab === 'stage' && stageLayout() !== 'design') || (currentTab === 'show' && show.settings.previewMode === 'stage'));
}
function placeViz() {
  if (!viz) {
    const msg = '3D stage view is not available on this computer (graphics acceleration is turned off).';
    if (!$('#stageWrap .viz-error')) $('#stageWrap').append(h('div', { class: 'viz-error' }, msg));
    $('#showPreview').style.display = '';
    return;
  }
  viz.setStage(show.settings.stage);
  viz.haze = (show.settings.haze ?? 60) / 100;
  const stageMode = show.settings.previewMode === 'stage';
  $('#showPreview').style.display = stageMode ? 'none' : '';
  document.querySelectorAll('#previewToggle button').forEach((b) => b.classList.toggle('active', b.dataset.mode === (stageMode ? 'stage' : 'video')));
  if (currentTab === 'stage') viz.attach($('#stageWrap'));
  else if (currentTab === 'show' && stageMode) viz.attach($('#previewWrap'));
}
function averageImage(img) {
  let r = 0, g = 0, b = 0, n = 0;
  const d = img.data;
  for (let i = 0; i < d.length; i += 4 * 97) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
  return [r / n, g / n, b / n];
}
document.querySelectorAll('#previewToggle button').forEach((b) => b.addEventListener('click', () => {
  show.settings.previewMode = b.dataset.mode; save(); placeViz();
}));
document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => viz?.resetView(b.dataset.view)));
$('#haze').oninput = (e) => { show.settings.haze = Number(e.target.value); if (viz) viz.haze = show.settings.haze / 100; save(); };

// ---------------------------------------------------------------- stage designer
// A top and front drawing of the stage where fixtures and scenery are placed where they really are.
const photoImgs = new Map();
function photoImage(file) {
  if (!photoImgs.has(file)) { const img = new Image(); img.src = '/stage-photos/' + encodeURIComponent(file); photoImgs.set(file, img); }
  return photoImgs.get(file);
}
let inspectorTimer = 0;
const designer = new StageDesigner($('#designCanvas'), {
  show: () => show,
  colors: () => lastColors,
  outputCanvas: () => engine.outputCanvas,
  photo: (view) => {
    const p = show.settings.stage.photos?.[view];
    return p && p.file ? { p, img: photoImage(p.file) } : null;
  },
  changed: (final) => {
    save();
    if (final) { renderStageInspector(); if (currentTab === 'map') renderEditor(); }
    else { clearTimeout(inspectorTimer); inspectorTimer = setTimeout(renderStageInspector, 250); }
  },
  selectionChanged: () => {
    const fx = designer.sel.filter((x) => x.kind === 'fixture').map((x) => x.id);
    if (fx.length) selectFixtures(fx);
    viz?.setSelected(fx);
    renderStageInspector(true);
  },
});
window.ezDesigner = designer; // handy for troubleshooting from the dev tools
const stageLayout = () => (['3d', 'design'].includes(show.settings.stage.layout) ? show.settings.stage.layout : 'split');
const unitLen = () => (show.settings.stage.units === 'ft' ? FT : 1);
const unitName = () => (show.settings.stage.units === 'ft' ? 'ft' : 'm');
const fmtLen = (m) => designer.fmt(m);

function applyStageLayout() {
  const layout = stageLayout();
  $('#stageLayout').classList.toggle('split', layout === 'split');
  $('#stageLayout').classList.toggle('only3d', layout === '3d');
  $('#stageLayout').classList.toggle('only2d', layout === 'design');
  document.querySelector('.stage-toolbar').classList.toggle('only3d', layout === '3d');
  document.querySelectorAll('#stageLayoutToggle button').forEach((b) => b.classList.toggle('active', b.dataset.layout === stageLayout()));
  document.querySelectorAll('#designViewToggle button').forEach((b) => b.classList.toggle('active', b.dataset.dview === designer.view));
}
document.querySelectorAll('#stageLayoutToggle button').forEach((b) => b.addEventListener('click', () => {
  show.settings.stage.layout = b.dataset.layout; save(); applyStageLayout();
  if (b.dataset.layout !== '3d') setTimeout(() => designer.fit(), 60);
}));

// ---- full screen Stage view: the stage tab fills the whole screen (or the window, if the
// system won't go full screen), so there's more room to place fixtures and build the stage.
let stageFull = false;
function setStageFull(on) {
  if (on === stageFull) return;
  stageFull = on;
  const tab = $('#tab-stage');
  tab.classList.toggle('fullscreen', on);
  $('#btnStageFull').textContent = on ? '✕ Exit full screen' : '⛶ Full screen';
  $('#btnStageFull').classList.toggle('primary', on);
  // the whole page goes full screen (so dialogs and messages still show); the stage tab covers it
  if (on && !document.fullscreenElement && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
  if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  setTimeout(() => { if (stageLayout() !== '3d') designer.fit(); $('#designCanvas').focus(); }, 120);
}
$('#btnStageFull').onclick = () => setStageFull(!stageFull);
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && stageFull) setStageFull(false); });
document.querySelectorAll('#designViewToggle button').forEach((b) => b.addEventListener('click', () => {
  designer.adjustPhoto = false;
  designer.setView(b.dataset.dview); applyStageLayout(); renderStageInspector();
}));
$('#btnFitDesign').onclick = () => designer.fit();
document.querySelectorAll('[data-add]').forEach((b) => b.addEventListener('click', () => {
  const st = show.settings.stage;
  st.objects = st.objects || [];
  const at = designer.viewCentre();
  const o = newScenery(b.dataset.add, at);
  if (o.type === 'truss') { const { width: W } = stageDims(st); o.x1 = -W * 0.35; o.x2 = W * 0.35; }
  o.name = nextSceneryName(o);
  if (o.type === 'label') o.text = o.name;
  st.objects.push(o);
  if (designer.view !== 'plan' && (o.type === 'label')) designer.setView('plan');
  designer.select([{ kind: 'object', id: o.id }]);
  applyStageLayout(); save();
}));
function nextSceneryName(o) {
  const base = { riser: 'Riser', truss: 'Truss', wall: 'Flat', pillar: 'Pillar', label: 'Label' }[o.type];
  let n = 1;
  while ((show.settings.stage.objects || []).some((x) => x.name === `${base} ${n}`)) n++;
  return `${base} ${n}`;
}

$('#designCanvas').addEventListener('keydown', (e) => {
  const step = (e.shiftKey ? 10 : 1) * designer.snapStep;
  const keys = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, designer.view === 'plan' ? -step : step], ArrowDown: [0, designer.view === 'plan' ? step : -step] };
  if (keys[e.key]) {
    if (designer.nudge(...keys[e.key])) { e.preventDefault(); e.stopPropagation(); save(); renderStageInspector(); }
  } else if (e.key === 'Escape') {
    e.stopPropagation(); // (Escape elsewhere fades to black)
    if (designer.adjustPhoto) { designer.adjustPhoto = false; renderStageInspector(); }
    else if (designer.sel.length || !stageFull) designer.select([]);
    else setStageFull(false);
  } else if ((e.key === 'f' || e.key === 'F') && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault(); e.stopPropagation(); setStageFull(!stageFull);
  } else if ((e.key === 'Delete' || e.key === 'Backspace') && designer.sel.some((x) => x.kind === 'object')) {
    e.preventDefault(); e.stopPropagation();
    deleteScenery(designer.sel.filter((x) => x.kind === 'object').map((x) => x.id));
  } else if ((e.key === 'd' || e.key === 'D') && (e.metaKey || e.ctrlKey)) {
    e.preventDefault(); e.stopPropagation(); duplicateScenery();
  }
});
function deleteScenery(ids) {
  const st = show.settings.stage;
  st.objects = (st.objects || []).filter((o) => !ids.includes(o.id));
  designer.select(designer.sel.filter((x) => !(x.kind === 'object' && ids.includes(x.id))));
  save();
}
function duplicateScenery() {
  const st = show.settings.stage;
  const copies = designer.selectedItems().filter((x) => x.kind === 'object').map(({ item }) => {
    const o = JSON.parse(JSON.stringify(item));
    o.id = newScenery(o.type).id;
    const off = 0.5;
    if ('x1' in o) { o.x1 += off; o.x2 += off; if (designer.view === 'plan') { o.z1 += off; o.z2 += off; } } else { o.x += off; if ('z' in o) o.z += off; }
    o.name = nextSceneryName(o);
    return o;
  });
  if (!copies.length) return;
  st.objects.push(...copies);
  designer.select(copies.map((o) => ({ kind: 'object', id: o.id })));
  save();
}

// ---------- photos ----------
async function shrinkImage(file, max = 2400) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Not an image')); i.src = url; });
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.88));
    return { blob, aspect: c.width / c.height };
  } finally { URL.revokeObjectURL(url); }
}
async function importStagePhoto(view) {
  const input = h('input', { type: 'file', accept: 'image/*' });
  const file = await new Promise((res) => { input.onchange = () => res(input.files[0]); input.click(); });
  if (!file) return;
  toast('Loading photo…', 20000);
  try {
    const { blob, aspect } = await shrinkImage(file);
    const base = (file.name.replace(/\.[^.]+$/, '') || 'stage').replace(/[^\w\- ]+/g, '_');
    const r = await fetch('/api/stage-photo?name=' + encodeURIComponent(base + '.jpg'), { method: 'POST', body: blob });
    const out = await r.json();
    if (!r.ok) throw new Error(out.error || 'upload failed');
    const st = show.settings.stage;
    const { width: W, depth: D } = stageDims(st);
    st.photos = st.photos || {};
    const w = view === 'plan' ? Math.max(W, D * aspect) * 1.05 : W * 1.15;
    st.photos[view] = view === 'plan'
      ? { file: out.file, aspect, w, x: 0, z: D / 2, opacity: 60, show3d: true }
      : { file: out.file, aspect, w, x: 0, y: -0.3, opacity: 60, show3d: false };
    save();
    designer.select([]);
    designer.setView(view);
    designer.adjustPhoto = true;
    applyStageLayout(); renderStageInspector();
    toast(view === 'plan' ? 'Drag and resize the drawing until the stage outline lines up with it.' : 'Drag and resize the photo until the stage floor and width line up with it.', 6000);
  } catch (e) { toast('Could not use that photo: ' + e.message, 5000); }
}
$('#btnStagePhoto').onclick = async () => {
  let choice = null;
  const body = h('div', { class: 'kind-grid' },
    h('button', { type: 'button', onclick: () => { choice = 'front'; closeDialog(); } }, h('span', { class: 'kind-icon' }, '🖼'), h('b', {}, 'Front photo'),
      h('small', {}, 'A photo of the stage taken from the middle of the room. Trace where your lights hang, in the Front view.')),
    h('button', { type: 'button', onclick: () => { choice = 'plan'; closeDialog(); } }, h('span', { class: 'kind-icon' }, '📐'), h('b', {}, 'Floor plan'),
      h('small', {}, 'A drawing of the stage from above (or an overhead photo). Trace risers, truss and where things stand, in the Top view.')));
  await openDialog('Use a photo of your stage', h('div', {}, h('p', { class: 'hint' }, 'The photo goes behind the designer as a guide. Line it up with the stage, then drag your fixtures over the real ones. A phone photo is fine.'), body), [{ label: 'Cancel', value: null }]);
  if (choice) importStagePhoto(choice);
};

// ---------- match the video mapping to the stage ----------
let mappingBackup = null;
$('#btnMatchVideo').onclick = async () => {
  if (!show.fixtures.length) { toast('Add some fixtures first'); return; }
  let fit = 'rig';
  const opt = (value, title, text) => h('label', { class: 'check', style: 'align-items:flex-start;margin:8px 0' },
    h('input', { type: 'radio', name: 'fit', checked: value === fit, onchange: () => { fit = value; } }),
    h('span', {}, h('b', {}, title), h('br'), h('small', { class: 'hint' }, text)));
  const body = h('div', {},
    h('p', {}, 'This changes the video mapping so each fixture shows the part of the picture that matches where it really is, as seen from the audience. Fixtures you haven\'t moved in the designer keep their current spot.'),
    opt('rig', 'Spread the picture over the rig', 'The whole picture is stretched over the area your fixtures cover. Best for pixel bars and lights.'),
    opt('stage', 'Picture covers the whole stage', 'The picture spans the full stage width, standing on the floor, like a projection on the back wall.'),
    h('p', { class: 'hint' }, 'You can undo this from the Stage panel.'));
  const ok = await openDialog('Match the video to the stage', body, [{ label: 'Cancel', value: false }, { label: 'Match Video', value: true, class: 'primary' }]);
  if (!ok) return;
  mappingBackup = JSON.parse(JSON.stringify(show.fixtures.map((f) => ({ id: f.id, x: f.x, y: f.y, w: f.w, h: f.h, x1: f.x1, y1: f.y1, x2: f.x2, y2: f.y2, place: f.place }))));
  matchMappingToStage(show.fixtures, show.settings.stage, fit);
  save(); renderEditor(); renderStageInspector();
  toast('The video now lands on each fixture where it really hangs');
};
function undoMatch() {
  if (!mappingBackup) return;
  for (const b of mappingBackup) {
    const f = show.fixtures.find((x) => x.id === b.id);
    if (!f) continue;
    for (const k of ['x', 'y', 'w', 'h', 'x1', 'y1', 'x2', 'y2']) if (b[k] !== undefined) f[k] = b[k];
    if (b.place) f.place = b.place; else delete f.place;
  }
  mappingBackup = null;
  save(); renderEditor(); renderStageInspector();
  toast('Video mapping restored');
}

// ---------- inspector ----------
function lenInput(label, get, set, opts = {}) {
  const k = unitLen();
  return h('label', {}, `${label} (${unitName()})`, h('input', {
    type: 'number', step: opts.step ?? (k === 1 ? 0.1 : 0.5), min: opts.min != null ? opts.min / k : undefined,
    value: Math.round((get() / k) * 100) / 100,
    onchange: (e) => {
      const v = Number(e.target.value);
      if (e.target.value === '' || Number.isNaN(v)) return;
      set(Math.round(v * k * 1000) / 1000);
      save(); if (opts.rerender) renderStageInspector();
    },
  }));
}
function numInput(label, get, set, attrs = {}) {
  return h('label', {}, label, h('input', {
    type: 'number', ...attrs, value: get(),
    onchange: (e) => { const v = Number(e.target.value); if (e.target.value === '' || Number.isNaN(v)) return; set(v); save(); },
  }));
}
function textInput(label, get, set) {
  return h('label', {}, label, h('input', { value: get() ?? '', oninput: (e) => { set(e.target.value); save(); } }));
}

function renderStageInspector(force = false) {
  const box = $('#stageInspector');
  if (!box) return;
  // don't rebuild under someone who is typing in it (unless what they're looking at changed)
  if (!force && box.contains(document.activeElement) && document.activeElement.matches('input[type=number], input:not([type])')) return;
  box.replaceChildren();
  const items = designer.selectedItems();
  if (items.length === 1 && items[0].kind === 'fixture') inspectFixture(box, items[0].item);
  else if (items.length === 1) inspectObject(box, items[0].item);
  else if (items.length > 1) inspectMany(box, items);
  else inspectStage(box);
}

function inspectStage(box) {
  const st = show.settings.stage;
  const { width: W, depth: D } = stageDims(st);
  box.append(h('h3', {}, 'Stage'),
    h('div', { class: 'grid2' },
      h('label', {}, 'Units', h('select', { onchange: (e) => { st.units = e.target.value; save(); renderStageInspector(); } },
        h('option', { value: 'm', selected: st.units !== 'ft' }, 'Metres'), h('option', { value: 'ft', selected: st.units === 'ft' }, 'Feet'))),
      h('span'),
      lenInput('Width', () => W, (v) => { st.width = Math.max(2, Math.min(80, v)); placeViz(); designer.cam = null; }, { min: 2 }),
      lenInput('Depth', () => D, (v) => { st.depth = Math.max(2, Math.min(80, v)); placeViz(); designer.cam = null; }, { min: 2 })));
  for (const view of ['front', 'plan']) {
    const p = st.photos?.[view];
    const title = view === 'front' ? 'Front photo' : 'Floor plan';
    box.append(h('h4', {}, title));
    if (!p) {
      box.append(h('div', { class: 'btns' }, h('button', { onclick: () => importStagePhoto(view) }, `📷 Add ${title.toLowerCase()}…`)));
      continue;
    }
    const adjusting = designer.adjustPhoto && designer.view === view;
    box.append(
      h('img', { class: 'photo-thumb', src: '/stage-photos/' + encodeURIComponent(p.file), alt: title }),
      h('label', {}, 'See-through', h('input', { type: 'range', min: 10, max: 100, value: p.opacity ?? 60, oninput: (e) => { p.opacity = Number(e.target.value); save(); } })),
      h('div', { class: 'grid2' },
        lenInput('Photo width', () => p.w, (v) => { p.w = Math.max(0.5, v); }, { min: 0.5 }),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!p.show3d, onchange: (e) => { p.show3d = e.target.checked; save(); } }), 'Show in 3D')),
      h('div', { class: 'btns' },
        h('button', { class: adjusting ? 'on' : '', onclick: () => {
          designer.adjustPhoto = !adjusting; designer.setView(view); designer.sel = []; applyStageLayout(); renderStageInspector();
        } }, adjusting ? '✓ Done adjusting' : '✥ Move / resize'),
        h('button', { onclick: () => importStagePhoto(view) }, 'Replace…'),
        h('button', { class: 'danger', onclick: () => { delete st.photos[view]; designer.adjustPhoto = false; save(); renderStageInspector(); } }, 'Remove')));
  }
  if (mappingBackup) box.append(h('h4', {}, 'Video mapping'), h('div', { class: 'btns' }, h('button', { onclick: undoMatch }, '↶ Undo "Match video to stage"')));
  box.append(h('h4', {}, 'How to'),
    h('p', { class: 'tip' }, 'Click a fixture or piece of scenery to select it, and drag to move it. Shift-click or Shift-drag selects several.'),
    h('p', { class: 'tip' }, 'Use the Top view for where things stand on the stage, and the Front view for how high they are.'),
    h('p', { class: 'tip' }, 'Drag empty space to pan, scroll to zoom, double-click to fit. Arrow keys nudge (Shift = bigger steps). Hold Alt while dragging to turn off snapping.'),
    h('p', { class: 'tip' }, 'Drop a light onto a truss in the Top view and it hangs from it. Things standing on the floor step up onto risers.'));
}

function fixtureKindLabel(f) { return KINDS[f.type]?.label || f.type; }

function inspectFixture(box, f) {
  const st = show.settings.stage;
  const placed = !!f.place;
  const P = () => {
    // the first change gives the fixture its own stage position: refresh to show that
    if (!f.place) { ensurePlace(f, st); setTimeout(() => renderStageInspector(true)); }
    return f.place;
  };
  const p = placeOf(f, st);
  box.append(h('h3', {}, f.name), h('p', { class: 'tip' }, fixtureKindLabel(f) + (placed ? '' : ' · not placed yet (shown where it sits on the video)')));
  const grid = h('div', { class: 'grid2' });
  if (f.type === 'bar') {
    box.append(h('h4', {}, 'Pixel 1 end (green)'));
    box.append(h('div', { class: 'grid2' },
      lenInput('Across', () => p.x1, (v) => { P().x1 = v; }), lenInput('Height', () => p.y1, (v) => { P().y1 = v; }),
      lenInput('From back wall', () => p.z1, (v) => { P().z1 = v; })));
    box.append(h('h4', {}, 'Other end'));
    box.append(h('div', { class: 'grid2' },
      lenInput('Across', () => p.x2, (v) => { P().x2 = v; }), lenInput('Height', () => p.y2, (v) => { P().y2 = v; }),
      lenInput('From back wall', () => p.z2, (v) => { P().z2 = v; })));
    const len = Math.hypot(p.x2 - p.x1, p.y2 - p.y1, p.z2 - p.z1);
    box.append(h('div', { class: 'grid2' },
      lenInput('Length', () => len, (v) => {
        // keep the pixel 1 end where it is and stretch toward the other end
        const q = P(), L = Math.max(0.01, Math.hypot(q.x2 - q.x1, q.y2 - q.y1, q.z2 - q.z1)), k = Math.max(0.05, v) / L;
        q.x2 = q.x1 + (q.x2 - q.x1) * k; q.y2 = q.y1 + (q.y2 - q.y1) * k; q.z2 = q.z1 + (q.z2 - q.z1) * k;
        if (L < 0.02) { q.y2 = q.y1 + Math.max(0.05, v); }
      }, { min: 0.05, rerender: true }),
      h('p', { class: 'tip', style: 'align-self:end' }, `${f.pixels} pixels`)));
    const setLen = (vertical) => {
      const q = P(), L = Math.max(0.1, Math.hypot(q.x2 - q.x1, q.y2 - q.y1, q.z2 - q.z1));
      const bx = Math.min(q.x1, q.x2), by = Math.min(q.y1, q.y2), cz = (q.z1 + q.z2) / 2, cx = (q.x1 + q.x2) / 2;
      if (vertical) Object.assign(q, { x1: cx, x2: cx, y1: by, y2: by + L, z1: cz, z2: cz });
      else Object.assign(q, { x1: cx - L / 2, x2: cx + L / 2, y1: by, y2: by, z1: cz, z2: cz });
      save(); renderStageInspector();
    };
    box.append(h('div', { class: 'btns' },
      h('button', { onclick: () => setLen(true) }, '↕ Stand up'),
      h('button', { title: 'Rest the lower end on the floor (or the riser it is over)', onclick: () => {
        const q = P(), c = placeCentre(f, q), d = floorHeightAt(st.objects, c.x, c.z) - Math.min(q.y1, q.y2);
        q.y1 += d; q.y2 += d; save(); renderStageInspector();
      } }, '⤓ On the floor'),
      h('button', { onclick: () => setLen(false) }, '↔ Lay flat'),
      h('button', { title: 'Swap which end is pixel 1', onclick: () => { const q = P(); [q.x1, q.y1, q.z1, q.x2, q.y2, q.z2] = [q.x2, q.y2, q.z2, q.x1, q.y1, q.z1]; [f.x1, f.y1, f.x2, f.y2] = [f.x2, f.y2, f.x1, f.y1]; save(); renderStageInspector(); } }, '⇅ Flip')));
  } else {
    grid.append(
      lenInput('Across (from centre)', () => p.x, (v) => { P().x = v; }),
      lenInput('Height', () => p.y, (v) => { P().y = v; }),
      lenInput('From back wall', () => p.z, (v) => { P().z = v; }));
    if (f.type === 'matrix' || f.type === 'screen') {
      grid.append(
        lenInput('Width', () => p.w, (v) => { P().w = Math.max(0.05, v); }),
        lenInput('Panel height', () => p.h, (v) => { P().h = Math.max(0.05, v); }),
        numInput('Turned (°)', () => p.yaw || 0, (v) => { P().yaw = v; }, { step: 5, min: -180, max: 180 }));
    }
    box.append(grid);
    if (f.type === 'light') {
      box.append(h('h4', {}, 'Pointing'),
        h('div', { class: 'grid2' },
          numInput('Pan (°)', () => p.pan, (v) => { P().pan = v; }, { step: 5, min: -180, max: 180 }),
          numInput('Tilt (°)', () => p.tilt, (v) => { P().tilt = Math.max(-90, Math.min(90, v)); }, { step: 5, min: -90, max: 90 })),
        h('p', { class: 'tip' }, 'Pan 0° = toward the audience, 180° = at the back wall. Tilt −90° = straight down. In the Top view, drag the yellow dot to pan.'),
        h('div', { class: 'btns' }, h('button', { title: 'Sit it on the floor (or the riser it is over)', onclick: () => {
          const q = P(); q.y = floorHeightAt(st.objects, q.x, q.z) + 0.15; save(); renderStageInspector();
        } }, '⤓ On the floor')),
        h('div', { class: 'btns' }, Object.entries(AIM_PRESETS).map(([k, a]) => h('button', {
          onclick: () => { Object.assign(P(), { pan: a.pan, tilt: a.tilt }); f.aim = k; save(); renderStageInspector(); },
        }, a.label))));
    }
  }
  box.append(h('h4', {}, 'Video'),
    h('p', { class: 'tip' }, 'Where it samples the video is set on the Fixtures & Mapping tab, or use ⇄ Match video to stage.'),
    h('div', { class: 'btns' },
      h('button', { onclick: () => { selectFixtures([f.id]); setTab('map'); renderEditor(); } }, '💡 Fixture settings'),
      placed ? h('button', { title: 'Forget the stage position and show it where it sits on the video again', onclick: () => { delete f.place; save(); renderStageInspector(); } }, '↺ Reset position') : null));
}

function inspectObject(box, o) {
  box.append(h('h3', {}, SCENERY[o.type]?.label || 'Scenery'));
  const grid = h('div', { class: 'grid2' });
  if (o.type === 'label') grid.append(textInput('Text', () => o.text, (v) => { o.text = v; o.name = v; }));
  else grid.append(textInput('Name', () => o.name, (v) => { o.name = v; }));
  grid.append(h('span'));
  if (o.type === 'riser') {
    grid.append(
      lenInput('Width', () => o.w, (v) => { o.w = Math.max(0.1, v); }), lenInput('Depth', () => o.d, (v) => { o.d = Math.max(0.1, v); }),
      lenInput('Height', () => o.h, (v) => { o.h = Math.max(0.01, v); }), numInput('Turned (°)', () => o.rot || 0, (v) => { o.rot = v; }, { step: 5 }),
      lenInput('Across (centre)', () => o.x, (v) => { o.x = v; }), lenInput('From back wall', () => o.z, (v) => { o.z = v; }));
  } else if (o.type === 'truss' || o.type === 'wall') {
    if (o.type === 'truss') grid.append(lenInput('Height (trim)', () => o.y, (v) => { o.y = Math.max(0, v); }), lenInput('Truss size', () => o.size || 0.3, (v) => { o.size = Math.max(0.05, v); }));
    else grid.append(lenInput('Height', () => o.h, (v) => { o.h = Math.max(0.1, v); }), h('span'));
    grid.append(
      lenInput('Start across', () => o.x1, (v) => { o.x1 = v; }), lenInput('Start from wall', () => o.z1, (v) => { o.z1 = v; }),
      lenInput('End across', () => o.x2, (v) => { o.x2 = v; }), lenInput('End from wall', () => o.z2, (v) => { o.z2 = v; }));
  } else if (o.type === 'pillar') {
    grid.append(
      lenInput('Diameter', () => (o.r || 0.25) * 2, (v) => { o.r = Math.max(0.05, v / 2); }), lenInput('Height', () => o.h, (v) => { o.h = Math.max(0.1, v); }),
      lenInput('Across (centre)', () => o.x, (v) => { o.x = v; }), lenInput('From back wall', () => o.z, (v) => { o.z = v; }));
  } else {
    grid.append(lenInput('Across (centre)', () => o.x, (v) => { o.x = v; }), lenInput('From back wall', () => o.z, (v) => { o.z = v; }));
  }
  if (o.type === 'truss' || o.type === 'wall') {
    box.append(grid, h('p', { class: 'tip' }, `Length ${fmtLen(Math.hypot(o.x2 - o.x1, o.z2 - o.z1))}. Drag the white dots in the Top view to change the ends.`));
  } else box.append(grid);
  box.append(h('div', { class: 'btns' },
    h('button', { onclick: duplicateScenery }, '⧉ Duplicate'),
    h('button', { class: 'danger', onclick: () => deleteScenery([o.id]) }, '🗑 Delete')));
}

function inspectMany(box, items) {
  const fx = items.filter((x) => x.kind === 'fixture').map((x) => x.item);
  box.append(h('h3', {}, `${items.length} selected`), h('p', { class: 'tip' }, 'Drag any of them to move them all together.'));
  if (fx.length >= 2) {
    const st = show.settings.stage;
    const spread = () => {
      const sorted = [...fx].sort((a, b) => placeCentre(a, placeOf(a, st)).x - placeCentre(b, placeOf(b, st)).x);
      const first = placeCentre(sorted[0], placeOf(sorted[0], st)).x, last = placeCentre(sorted.at(-1), placeOf(sorted.at(-1), st)).x;
      sorted.forEach((f, i) => {
        const p = ensurePlace(f, st), c = placeCentre(f, p);
        const target = first + ((last - first) * i) / (sorted.length - 1);
        const dx = target - c.x;
        if (f.type === 'bar') { p.x1 += dx; p.x2 += dx; } else p.x += dx;
      });
      save();
    };
    const align = (axis) => {
      const ref = placeOf(fx[0], st);
      const v = axis === 'y' ? (fx[0].type === 'bar' ? Math.min(ref.y1, ref.y2) : ref.y) : placeCentre(fx[0], ref).z;
      for (const f of fx) {
        const p = ensurePlace(f, st);
        if (f.type === 'bar') {
          const d = axis === 'y' ? v - Math.min(p.y1, p.y2) : v - (p.z1 + p.z2) / 2;
          if (axis === 'y') { p.y1 += d; p.y2 += d; } else { p.z1 += d; p.z2 += d; }
        } else p[axis] = v;
      }
      save();
    };
    const lights = fx.filter((f) => f.type === 'light');
    box.append(h('h4', {}, 'Arrange'), h('div', { class: 'btns' },
      h('button', { title: 'Even gaps between them, from the leftmost to the rightmost', onclick: spread }, '↔ Spread evenly'),
      h('button', { title: 'Same height as the first one you selected', onclick: () => align('y') }, '⎯ Same height'),
      h('button', { title: 'Same distance from the back wall as the first one you selected', onclick: () => align('z') }, '⇵ Same depth')));
    if (lights.length >= 2) {
      box.append(h('h4', {}, 'Point all lights'), h('div', { class: 'btns' }, Object.entries(AIM_PRESETS).map(([k, a]) => h('button', {
        onclick: () => { for (const f of lights) { Object.assign(ensurePlace(f, st), { pan: a.pan, tilt: a.tilt }); f.aim = k; } save(); },
      }, a.label))));
    }
  }
  const objs = items.filter((x) => x.kind === 'object');
  if (objs.length) box.append(h('div', { class: 'btns' }, h('button', { class: 'danger', onclick: () => deleteScenery(objs.map((x) => x.id)) }, `🗑 Delete ${objs.length} scenery`)));
}

// ---------------------------------------------------------------- preview drawing
function fitCanvas(c) {
  const r = c.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(r.width * dpr)), hh = Math.max(1, Math.round(r.height * dpr));
  if (c.width !== w || c.height !== hh) { c.width = w; c.height = hh; }
  return dpr;
}

function drawPreview(c, overlay, editing) {
  const dpr = fitCanvas(c);
  const ctx = c.getContext('2d');
  const W = c.width, H = c.height;
  ctx.drawImage(engine.canvas, 0, 0, W, H);
  if (!overlay) return;
  if (editing) { ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fillRect(0, 0, W, H); }
  for (const f of show.fixtures) drawFixture(ctx, f, W, H, dpr, editing && mapSel.has(f.id), editing);
  if (editing && marquee) {
    const x = Math.min(marquee.a.x, marquee.b.x) * W, y = Math.min(marquee.a.y, marquee.b.y) * H;
    const w = Math.abs(marquee.b.x - marquee.a.x) * W, hh = Math.abs(marquee.b.y - marquee.a.y) * H;
    ctx.fillStyle = 'rgba(59,130,246,0.15)'; ctx.fillRect(x, y, w, hh);
    ctx.strokeStyle = '#3b82f6'; ctx.lineWidth = 1.5 * dpr; ctx.setLineDash([6 * dpr, 4 * dpr]); ctx.strokeRect(x, y, w, hh); ctx.setLineDash([]);
  }
}

function rgbCss(c) { return c ? `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})` : '#444'; }

function drawFixture(ctx, f, W, H, dpr, selected, editing) {
  const colors = lastColors.get(f.id) || [];
  const conflict = patchInfo.patch.get(f.id)?.conflict;
  const stroke = conflict ? '#ef4444' : selected ? '#3b82f6' : 'rgba(255,255,255,0.7)';
  ctx.lineWidth = (selected ? 2.5 : 1.5) * dpr;
  ctx.strokeStyle = stroke;
  const cells = fixtureCells(f);
  if (f.type === 'bar') {
    const n = cells.length;
    const len = Math.hypot((f.x2 - f.x1) * W, (f.y2 - f.y1) * H);
    const r = Math.max(1.5 * dpr, Math.min(8 * dpr, len / n / 2.2));
    ctx.beginPath(); ctx.moveTo(f.x1 * W, f.y1 * H); ctx.lineTo(f.x2 * W, f.y2 * H);
    ctx.lineWidth = r * 2 + 4 * dpr; ctx.strokeStyle = selected ? '#3b82f6' : conflict ? '#ef4444' : 'rgba(0,0,0,0.75)'; ctx.lineCap = 'round'; ctx.stroke();
    for (let i = 0; i < n; i++) {
      ctx.fillStyle = rgbCss(colors[i]);
      ctx.beginPath(); ctx.arc(cells[i].x * W, cells[i].y * H, r, 0, Math.PI * 2); ctx.fill();
    }
    if (editing) {
      handle(ctx, f.x1 * W, f.y1 * H, dpr, selected, '#22c55e');  // start = green
      handle(ctx, f.x2 * W, f.y2 * H, dpr, selected, '#fff');
    }
  } else if (f.type === 'screen') {
    ctx.setLineDash([8 * dpr, 5 * dpr]);
    ctx.lineWidth = (selected ? 2.5 : 1.5) * dpr; ctx.strokeStyle = selected ? '#3b82f6' : 'rgba(255,255,255,0.8)';
    ctx.strokeRect(f.x * W, f.y * H, f.w * W, f.h * H);
    ctx.setLineDash([]);
    if (editing) handle(ctx, (f.x + f.w) * W, (f.y + f.h) * H, dpr, selected, '#fff');
  } else if (f.type === 'matrix') {
    const cw = (f.w * W) / f.cols, ch = (f.h * H) / f.rows;
    if (cells.length <= 6000) {
      for (let i = 0; i < cells.length; i++) {
        ctx.fillStyle = rgbCss(colors[i]);
        ctx.fillRect(cells[i].x * W - cw * 0.4, cells[i].y * H - ch * 0.4, cw * 0.8, ch * 0.8);
      }
    }
    ctx.lineWidth = (selected ? 2.5 : 1.5) * dpr; ctx.strokeStyle = stroke;
    ctx.strokeRect(f.x * W, f.y * H, f.w * W, f.h * H);
    if (editing) {
      handle(ctx, cells[0].x * W, cells[0].y * H, dpr * 0.7, false, '#22c55e'); // first pixel
      handle(ctx, (f.x + f.w) * W, (f.y + f.h) * H, dpr, selected, '#fff');
    }
  } else {
    const r = (f.size ?? 0.04) * W;
    ctx.fillStyle = rgbCss(colors[0]);
    ctx.beginPath(); ctx.arc(f.x * W, f.y * H, r, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = (selected ? 2.5 : 1.5) * dpr; ctx.strokeStyle = stroke; ctx.stroke();
    if (editing) handle(ctx, f.x * W + r, f.y * H, dpr, selected, '#fff');
  }
  if (editing || selected) {
    const p = labelPos(f);
    ctx.font = `${11 * dpr}px system-ui, sans-serif`;
    ctx.fillStyle = 'rgba(0,0,0,0.7)';
    const tw = ctx.measureText(f.name).width;
    ctx.fillRect(p.x * W - 3 * dpr, p.y * H - 12 * dpr, tw + 6 * dpr, 15 * dpr);
    ctx.fillStyle = conflict ? '#fca5a5' : '#fff';
    ctx.fillText(f.name, p.x * W, p.y * H);
  }
}
function labelPos(f) {
  if (f.type === 'bar') return { x: Math.min(f.x1, f.x2) + 0.005, y: Math.min(f.y1, f.y2) - 0.02 };
  if (f.type === 'matrix' || f.type === 'screen') return { x: f.x, y: f.y - 0.01 };
  return { x: f.x - (f.size ?? 0.04), y: f.y - (f.size ?? 0.04) * 16 / 9 - 0.01 };
}
function handle(ctx, x, y, dpr, big, color) {
  ctx.beginPath(); ctx.arc(x, y, (big ? 7 : 5) * dpr, 0, Math.PI * 2);
  ctx.fillStyle = color; ctx.fill(); ctx.lineWidth = 1.5 * dpr; ctx.strokeStyle = '#000'; ctx.stroke();
}

// ---------------------------------------------------------------- tabs
let currentTab = 'show';
function setTab(name) {
  currentTab = name;
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + name));
  if (name === 'settings') { loadInterfaces(); loadDisplays(); renderControlMonitor(); renderArtnetList(); }
  if (name === 'stage') { applyStageLayout(); renderStageInspector(); }
  else if (stageFull) setStageFull(false);
  placeViz();
}
document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));

// ================================================================ SHOW TAB
const thumbs = new Map(); // clip id -> data url
function clipThumb(clip, el) {
  if (clip.type === 'generator') { el.style.backgroundImage = `url(${generatorThumbnail(clip)})`; return; }
  if (clip.type === 'image') { el.style.backgroundImage = `url("${clip.src}")`; return; }
  if (clip.type === 'camera') { el.textContent = '🎥'; return; }
  if (clip.type === 'text') { el.textContent = ''; el.append(h('span', { class: 'text-thumb', style: `color:${clip.color || '#fff'};background:${clip.bg && clip.bg !== 'none' ? clip.bg : '#000'}` }, (clip.text || 'Text').split('\n')[0])); return; }
  if (thumbs.has(clip.src)) { el.style.backgroundImage = `url(${thumbs.get(clip.src)})`; return; }
  el.textContent = '🎬';
  const v = document.createElement('video');
  v.muted = true; v.preload = 'auto'; v.src = clip.src;
  v.addEventListener('loadeddata', () => { v.currentTime = Math.min(1, (v.duration || 2) / 3); }, { once: true });
  v.addEventListener('seeked', () => {
    const c = document.createElement('canvas'); c.width = 240; c.height = 135;
    const ctx = c.getContext('2d');
    const s = Math.max(240 / v.videoWidth, 135 / v.videoHeight);
    ctx.drawImage(v, (240 - v.videoWidth * s) / 2, (135 - v.videoHeight * s) / 2, v.videoWidth * s, v.videoHeight * s);
    const url = c.toDataURL('image/jpeg', 0.7);
    thumbs.set(clip.src, url);
    el.textContent = ''; el.style.backgroundImage = `url(${url})`;
    v.removeAttribute('src'); v.load();
  }, { once: true });
  v.addEventListener('error', () => { el.textContent = '⚠'; }, { once: true });
}

const TYPE_LABEL = { video: 'VIDEO', image: 'IMAGE', camera: 'LIVE IN', generator: 'EFFECT', text: 'TEXT' };

// ---- layers
let selectedLayerId = null;
const layerById = (id) => show.layers.find((l) => l.id === id);
const clipsIn = (layerId) => show.clips.filter((c) => c.layer === layerId);
const layerNumber = (l) => show.layers.indexOf(l) + 1; // Layer 1 is the bottom layer
function syncEngineLayers() {
  engine.syncLayers(show.layers.map((l) => ({
    id: l.id, opacity: (l.opacity ?? 100) / 100, blend: l.blend, output: l.output !== false,
    bypass: l.bypass, solo: l.solo, transition: l.transition, fx: l.fx, fxAmount: l.fxAmount, fxRate: l.fxRate,
  })));
}
function addClipToDeck(clip, layerId = selectedLayerId || show.layers[0].id) {
  clip.layer = layerId;
  show.clips.push(clip);
  save(); renderDeck();
  return clip;
}

let dragClip = null;
function moveClip(clip, targetLayer, beforeClip) {
  show.clips.splice(show.clips.indexOf(clip), 1);
  clip.layer = targetLayer;
  const idx = beforeClip ? show.clips.indexOf(beforeClip) : show.clips.length;
  show.clips.splice(idx < 0 ? show.clips.length : idx, 0, clip);
  save(); renderDeck();
}

function renderDeck() {
  const deck = $('#deck');
  deck.replaceChildren();
  // top layer first, like a stack
  for (const layer of [...show.layers].reverse()) {
    const n = layerNumber(layer);
    const live = engine.liveClip(layer.id);
    const row = h('div', {
      class: 'layer-row' + (layer.id === selectedLayerId ? ' selected' : '') + (layer.bypass ? ' bypassed' : ''), 'data-layer': layer.id,
      onclick: () => { if (selectedLayerId !== layer.id) { selectedLayerId = layer.id; renderDeck(); } },
      ondragover: (e) => { if (dragClip) e.preventDefault(); },
      ondrop: (e) => { if (dragClip) { e.preventDefault(); moveClip(dragClip, layer.id, null); dragClip = null; } },
    });
    const opacity = h('input', {
      type: 'range', min: 0, max: 100, value: layer.opacity ?? 100, title: 'Layer opacity', 'data-layer-op': layer.id,
      oninput: (e) => { layer.opacity = Number(e.target.value); opVal.textContent = layer.opacity + '%'; syncEngineLayers(); save(); },
    });
    const opVal = h('span', { class: 'hint op-val' }, (layer.opacity ?? 100) + '%');
    const stop = (fn) => (e) => { e.stopPropagation(); fn(); };
    const toggle = (key, label, title) => h('button', {
      class: 'mini-toggle ' + key + (layer[key] ? ' on' : ''), title,
      onclick: stop(() => { layer[key] = !layer[key]; syncEngineLayers(); save(); renderDeck(); }),
    }, label);
    const auto = layer.auto?.mode && layer.auto.mode !== 'off';
    const head = h('div', { class: 'layer-head' },
      h('div', { class: 'layer-title' },
        h('span', { class: 'layer-num', title: 'Layer number (used by sACN and OSC control)' }, String(n)),
        h('b', { title: 'Double-click to rename', ondblclick: () => { const v = prompt('Layer name', layer.name); if (v) { layer.name = v.trim(); save(); renderDeck(); renderEditor(); } } }, layer.name)),
      h('div', { class: 'layer-step' },
        h('button', { title: 'Previous clip on this layer', onclick: stop(() => { stepClip(layer.id, -1); }) }, '◀'),
        h('button', { title: 'Next clip on this layer', onclick: stop(() => { stepClip(layer.id, 1); }) }, '▶')),
      h('div', { class: 'layer-live' + (live ? ' on' : '') }, live ? live.name : 'empty', h('span', { class: 'remain', 'data-remain': layer.id })),
      h('label', { class: 'layer-op' }, 'Opacity', opacity, opVal),
      h('select', { title: 'Blend mode: how this layer mixes with the layers below', onchange: (e) => { layer.blend = e.target.value; syncEngineLayers(); save(); } },
        BLEND_MODES.map(([v, l]) => h('option', { value: v, selected: (layer.blend || 'normal') === v }, l))),
      h('button', {
        class: 'out-toggle' + (layer.output !== false ? ' on' : ''),
        title: 'Show this layer on the Output Window (LED wall / projector). Off = lights only.',
        onclick: stop(() => { layer.output = layer.output === false; syncEngineLayers(); save(); renderDeck(); }),
      }, layer.output !== false ? '🖥 On LED wall' : '💡 Lights only'),
      toggle('bypass', 'B', 'Bypass: hide this layer without stopping its clip'),
      toggle('solo', 'S', 'Solo: show only this layer (and other soloed layers)'),
      h('button', { class: 'layer-set' + (auto || (layer.fx && layer.fx !== 'none') || (layer.transition && layer.transition !== 'fade') ? ' on' : ''),
        title: 'Layer settings: transition, layer effect and autopilot', onclick: stop(() => editLayer(layer)) },
      auto ? '⚙ Auto' : '⚙'),
      h('div', { class: 'layer-btns' },
        h('button', { title: 'Fade this layer out', onclick: stop(() => { clearLayer(layer.id); afterLiveChange(); }) }, '■'),
        h('button', { title: 'Move layer up', disabled: n === show.layers.length, onclick: stop(() => moveLayer(layer, 1)) }, '▲'),
        h('button', { title: 'Move layer down', disabled: n === 1, onclick: stop(() => moveLayer(layer, -1)) }, '▼'),
        h('button', { title: 'Delete layer', class: 'danger', disabled: show.layers.length === 1, onclick: stop(() => deleteLayer(layer)) }, '✕')));
    const strip = h('div', { class: 'layer-clips' });
    const clips = clipsIn(layer.id);
    if (!clips.length) {
      strip.append(h('div', { class: 'empty' }, layer.output === false
        ? 'Empty. Clips on a "Lights only" layer drive fixtures that follow this layer, without showing on the LED wall.'
        : 'Empty. Select this layer, then add clips with the buttons above – or drag clips here.'));
    }
    const pending = pendingLaunch.get(layer.id)?.clip;
    clips.forEach((clip, i) => {
      const thumb = h('div', { class: 'thumb' });
      clipThumb(clip, thumb);
      const isLive = live && live.id === clip.id;
      const mode = clip.trigger || 'restart';
      strip.append(h('div', {
        class: 'clip' + (isLive ? ' live' : '') + (pending === clip ? ' pending' : ''), draggable: 'true',
        title: { restart: 'Click to go live', toggle: 'Click to go live, click again to fade out', flash: 'Hold to show, let go to go back' }[mode] || '',
        onclick: (e) => { e.stopPropagation(); selectedLayerId = layer.id; if (mode !== 'flash') clickClip(clip); },
        onpointerdown: (e) => { if (mode === 'flash' && e.button === 0 && !e.target.closest('.edit')) { e.stopPropagation(); selectedLayerId = layer.id; flashOn(clip); } },
        onpointerup: () => { if (mode === 'flash') flashOff(clip); },
        onpointerleave: () => { if (mode === 'flash') flashOff(clip); },
        ondragstart: (e) => { if (mode === 'flash') { e.preventDefault(); return; } dragClip = clip; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', clip.id); },
        ondragover: (e) => { if (dragClip) e.preventDefault(); },
        ondrop: (e) => { if (!dragClip) return; e.preventDefault(); e.stopPropagation(); if (dragClip !== clip) moveClip(dragClip, layer.id, clip); dragClip = null; },
        ondragend: () => { dragClip = null; },
      },
      thumb,
      clip.label ? h('span', { class: 'label-bar', style: `background:${clip.label}` }) : null,
      h('div', { class: 'name' }, clip.name),
      h('span', { class: 'badge', title: 'Clip number (keyboard when this layer is selected, sACN and OSC control value)' }, String(i + 1)),
      h('span', { class: 'type' }, (mode === 'flash' ? '⚡ ' : mode === 'toggle' ? '⏯ ' : '') + (clip.quantize === 'beat' ? '♩ ' : clip.quantize === 'bar' ? '𝄞 ' : '') + (TYPE_LABEL[clip.type] || '')),
      h('button', { class: 'edit', title: 'Edit clip', onpointerdown: (e) => e.stopPropagation(), onclick: (e) => { e.stopPropagation(); editClip(clip); } }, '✎')));
    });
    row.append(head, strip);
    deck.append(row);
  }
  updateRemaining();
  renderCuelist();
  engine.preload(show.clips); // videos wait open on their first frame, so they start instantly
}

// ---- triggering clips (click modes, start on the beat, previous / next, flash)
const pendingLaunch = new Map(); // layer id -> { timer, clip }: a clip waiting for the next beat or bar
function clickClip(clip) {
  if ((clip.trigger || 'restart') === 'toggle' && engine.liveClip(clip.layer)?.id === clip.id && !pendingLaunch.has(clip.layer)) {
    clearLayer(clip.layer); afterLiveChange(); return;
  }
  launchClip(clip);
}
// Plays a clip now, or on the next beat / bar of the show BPM when the clip is set to.
function launchClip(clip) {
  const p = pendingLaunch.get(clip.layer);
  if (p) { clearTimeout(p.timer); pendingLaunch.delete(clip.layer); }
  const per = clip.quantize === 'bar' ? 4 : clip.quantize === 'beat' ? 1 : 0;
  if (!per) { playClip(clip); return; }
  const bpm = beatClock.bpm, b = beatClock.beats(bpm);
  const wait = (Math.ceil(b / per - 0.001) * per - b) * 60000 / bpm;
  if (wait < 15) { playClip(clip); return; }
  const timer = setTimeout(() => { pendingLaunch.delete(clip.layer); playClip(clip); ticker.postMessage('now'); }, wait);
  pendingLaunch.set(clip.layer, { timer, clip });
  renderDeck();
}
function stepClip(layerId, dir, random = false) {
  const clips = clipsIn(layerId);
  if (!clips.length) return;
  const cur = engine.liveClip(layerId);
  let i = cur ? clips.findIndex((c) => c.id === cur.id) : -1;
  if (random && clips.length > 1) { let j; do j = Math.floor(Math.random() * clips.length); while (j === i); i = j; }
  else if (i < 0) i = dir > 0 ? 0 : clips.length - 1;
  else i = (i + dir + clips.length) % clips.length;
  launchClip(clips[i]);
}
const flashBack = new Map(); // layer id -> the clip that was playing before a flash (or null)
function flashOn(clip) {
  if (flashBack.has(clip.layer)) return;
  flashBack.set(clip.layer, engine.liveClip(clip.layer));
  engine.play(clip.layer, clip, 0);
  ticker.postMessage('now'); afterLiveChange();
}
function flashOff(clip) {
  if (!flashBack.has(clip.layer) || engine.liveClip(clip.layer)?.id !== clip.id) { flashBack.delete(clip.layer); return; }
  const back = flashBack.get(clip.layer);
  flashBack.delete(clip.layer);
  if (back) engine.play(clip.layer, back, 0); else engine.clear(clip.layer, 0);
  ticker.postMessage('now'); afterLiveChange();
}

// ---- time left on playing videos
const fmtTime = (s) => { s = Math.ceil(s); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
function updateRemaining() {
  for (const el of document.querySelectorAll('[data-remain]')) {
    const r = engine.remaining(el.dataset.remain);
    const t = r == null ? '' : ` −${fmtTime(r)}`;
    if (el.textContent !== t) el.textContent = t;
    el.classList.toggle('soon', r != null && r < 10);
  }
}
setInterval(updateRemaining, 250);

// ---- autopilot: a layer moves on to the next (or a random) clip by itself
const autoState = new Map(); // layer id -> { clipId, due (ms) or beat (number) }
engine.onClipEnd = (layerId) => {
  const layer = layerById(layerId), a = layer?.auto;
  if (!a || !a.mode || a.mode === 'off' || (a.when || 'end') !== 'end') return;
  stepClip(layerId, 1, a.mode === 'random');
  afterLiveChange();
};
setInterval(() => {
  const now = performance.now();
  for (const layer of show.layers) {
    const a = layer.auto;
    if (!a || !a.mode || a.mode === 'off' || (a.when || 'end') === 'end') { autoState.delete(layer.id); continue; }
    const live = engine.liveClip(layer.id);
    if (!live) { autoState.delete(layer.id); continue; }
    const every = Math.max(1, Number(a.every) || 8);
    const beat = a.when === 'beats' ? Math.floor(beatClock.beats(beatClock.bpm) / every) : 0;
    const st = autoState.get(layer.id);
    if (!st || st.clipId !== live.id) { autoState.set(layer.id, { clipId: live.id, due: now + every * 1000, beat }); continue; }
    if (a.when === 'beats' ? beat > st.beat : now >= st.due) {
      autoState.delete(layer.id);
      // straight away on the beat (no extra wait for "start on the next beat")
      const clips = clipsIn(layer.id);
      if (clips.length > 1) {
        let i = clips.findIndex((c) => c.id === live.id);
        if (a.mode === 'random') { let j; do j = Math.floor(Math.random() * clips.length); while (j === i); i = j; } else i = (i + 1) % clips.length;
        playClip(clips[i]);
        ticker.postMessage('now');
      }
    }
  }
}, 20);

// Layer settings: transition, layer effect, autopilot.
function editLayer(layer) {
  const done = () => { syncEngineLayers(); save(); renderDeck(); };
  const field = (label, input) => h('label', {}, label, input);
  const select = (value, options, set) => h('select', { onchange: (e) => { set(e.target.value); done(); rebuild(); } },
    options.map(([v, l]) => h('option', { value: v, selected: String(value) === String(v) }, l)));
  const body = h('div', { class: 'editor-grid' });
  body.append(h('h4', { class: 'full editor-section' }, 'Transition'));
  body.append(h('div', { class: 'full' }, field('When a new clip goes live on this layer', select(layer.transition || 'fade', TRANSITIONS, (v) => { layer.transition = v; }))));
  body.append(h('p', { class: 'hint full' }, 'The transition takes the clip\'s fade time (or the Fade Time fader). Cut always changes instantly.'));

  body.append(h('h4', { class: 'full editor-section' }, 'Layer effect'));
  body.append(h('div', { class: 'full' }, field('Effect on everything on this layer', select(layer.fx || 'none', Object.entries(CLIP_FX).map(([k, f]) => [k, f.label]), (v) => { layer.fx = v; }))));
  const fx = CLIP_FX[layer.fx];
  const range = (label, key, min, max, step, def, fmt) => {
    const out = h('span', { class: 'val' }, fmt(layer[key] ?? def));
    return h('div', { class: 'full' }, field(label, h('span', { class: 'slider-row' }, h('input', { type: 'range', min, max, step, value: layer[key] ?? def,
      oninput: (e) => { layer[key] = Number(e.target.value); out.textContent = fmt(layer[key]); syncEngineLayers(); save(); } }), out)));
  };
  if (fx?.amount) body.append(range(`Effect amount: ${fx.amount}`, 'fxAmount', 0, 100, 1, 50, (v) => v + '%'));
  if (fx?.speed) body.append(range('Effect speed', 'fxRate', 0.1, 4, 0.05, 1, (v) => Number(v).toFixed(2).replace(/\.?0+$/, '') + '×'));

  body.append(h('h4', { class: 'full editor-section' }, 'Autopilot'));
  const a = layer.auto || (layer.auto = { mode: 'off', when: 'end', every: 8 });
  body.append(field('Autopilot', select(a.mode || 'off', [['off', 'Off'], ['next', 'Play the next clip'], ['random', 'Play a random clip']], (v) => { a.mode = v; })));
  if (a.mode && a.mode !== 'off') {
    body.append(field('Change', select(a.when || 'end', [['end', 'When the video ends'], ['seconds', 'Every … seconds'], ['beats', 'Every … beats (show BPM)']], (v) => { a.when = v; })));
    if (a.when === 'seconds' || a.when === 'beats') {
      body.append(field(a.when === 'beats' ? 'Beats (4 = 1 bar)' : 'Seconds', h('input', { type: 'number', min: 1, max: 3600, step: 1, value: a.every ?? 8,
        oninput: (e) => { const v = Number(e.target.value); if (v >= 1) { a.every = v; save(); } } })));
    }
    body.append(h('p', { class: 'hint full' }, a.when === 'end' || !a.when
      ? 'Videos on this layer should be set to "Play once" (or loop: the next clip starts each time the video comes round). Colour effects and pictures have no end, so use seconds or beats for those.'
      : 'Autopilot only runs while a clip is playing on this layer. Start one, and it keeps changing by itself.'));
  }
  function rebuild() { closeDialog(); setTimeout(() => editLayer(layer), 0); }
  openDialog(`Layer ${layerNumber(layer)}: ${layer.name}`, body, [{ label: 'Done', value: null, class: 'primary' }]);
}

function moveLayer(layer, dir) {
  const i = show.layers.indexOf(layer), j = i + dir;
  if (j < 0 || j >= show.layers.length) return;
  [show.layers[i], show.layers[j]] = [show.layers[j], show.layers[i]];
  syncEngineLayers(); save(); renderDeck(); renderEditor();
}
function deleteLayer(layer) {
  const n = clipsIn(layer.id).length;
  if (!confirm(`Delete layer "${layer.name}"${n ? ` and its ${n} clip${n > 1 ? 's' : ''}` : ''}?`)) return;
  show.layers = show.layers.filter((l) => l !== layer);
  show.clips = show.clips.filter((c) => c.layer !== layer.id);
  for (const f of show.fixtures) if (f.source === layer.id) f.source = 'all';
  if (selectedLayerId === layer.id) selectedLayerId = show.layers[show.layers.length - 1].id;
  syncEngineLayers(); save(); renderDeck(); renderEditor(); afterLiveChange();
}
$('#btnAddLayer').onclick = () => {
  if (show.layers.length >= 8) { toast('Up to 8 layers'); return; }
  const layer = { id: 'L' + uid(), name: `Layer ${show.layers.length + 1}`, opacity: 100, blend: 'normal', output: true };
  show.layers.push(layer);
  selectedLayerId = layer.id;
  syncEngineLayers(); save(); renderDeck();
};

// Fade time for a clip: its own if set, otherwise the show's Fade setting.
const fadeFor = (clip) => clipFadeTime(clip, Number(show.settings.fade));
// Fading a layer out uses the fade time of the clip that's on it.
const clearLayer = (layerId) => engine.clear(layerId, fadeFor(engine.liveClip(layerId)));
// ================================================================ CUELISTS
// A cuelist is a list of looks (cues), e.g. one per song. Each cue says, per layer, which clip
// plays (or that the layer fades out, or "no change"), and optionally the layer's opacity.
// GO runs the next cue, like a lighting console.
const cueAt = new Map();            // cuelist id -> index of the cue that last ran (not saved)
const opacityTweens = new Map();
const activeCuelist = () => show.cuelists.find((c) => c.id === show.settings.cuelist) || show.cuelists[0] || null;
function cueSummary(cue) {
  const parts = [];
  for (const layer of [...show.layers].reverse()) {
    const v = cue.layers?.[layer.id];
    if (v === undefined) continue;
    const name = v === null ? 'out' : (show.clips.find((c) => c.id === v)?.name ?? '(missing clip)');
    parts.push(`${show.layers.length > 1 ? `L${layerNumber(layer)} ` : ''}${name}`);
  }
  return parts.join(' · ') || 'no changes';
}
function tweenOpacity(layer, target, seconds) {
  cancelAnimationFrame(opacityTweens.get(layer.id));
  const from = layer.opacity ?? 100, t0 = performance.now();
  const step = () => {
    const k = seconds > 0 ? Math.min(1, (performance.now() - t0) / (seconds * 1000)) : 1;
    layer.opacity = Math.round(from + (target - from) * k);
    syncEngineLayers();
    const el = document.querySelector(`[data-layer-op="${layer.id}"]`);
    if (el) { el.value = layer.opacity; if (el.nextSibling) el.nextSibling.textContent = layer.opacity + '%'; }
    if (k < 1) opacityTweens.set(layer.id, requestAnimationFrame(step)); else { opacityTweens.delete(layer.id); save(); }
  };
  step();
}
function runCue(list, index) {
  const cue = list?.cues[index];
  if (!cue) return;
  const own = cue.fade !== undefined && cue.fade !== null && cue.fade !== '';
  for (const layer of show.layers) {
    const v = cue.layers?.[layer.id];
    if (v === null) {
      if (engine.liveClip(layer.id)) engine.clear(layer.id, own ? Number(cue.fade) : fadeFor(engine.liveClip(layer.id)));
    } else if (v !== undefined) {
      const clip = show.clips.find((c) => c.id === v && c.layer === layer.id);
      if (clip && engine.liveClip(layer.id)?.id !== clip.id) engine.play(layer.id, clip, own ? Number(cue.fade) : fadeFor(clip));
    }
    const op = cue.opacity?.[layer.id];
    if (op !== undefined && op !== null && op !== (layer.opacity ?? 100)) {
      tweenOpacity(layer, op, own ? Number(cue.fade) : fadeFor(v ? show.clips.find((c) => c.id === v) : engine.liveClip(layer.id)));
    }
  }
  cueAt.set(list.id, index);
  afterLiveChange(); renderCuelist();
}
function cueGo() { const l = activeCuelist(); if (!l || !l.cues.length) return; const i = cueAt.get(l.id); runCue(l, i === undefined ? 0 : Math.min(l.cues.length - 1, i + 1)); }
function cueBack() { const l = activeCuelist(); const i = l && cueAt.get(l.id); if (l && i > 0) runCue(l, i - 1); }
function snapshotCue(cue) {
  cue.layers = {}; cue.opacity = {};
  for (const layer of show.layers) { cue.layers[layer.id] = engine.liveClip(layer.id)?.id ?? null; cue.opacity[layer.id] = layer.opacity ?? 100; }
  return cue;
}
function recordCue() {
  let l = activeCuelist();
  if (!l) { l = { id: uid(), name: 'Cuelist 1', cues: [] }; show.cuelists.push(l); show.settings.cuelist = l.id; }
  const at = cueAt.has(l.id) ? cueAt.get(l.id) + 1 : l.cues.length;
  const cue = snapshotCue({ id: uid(), name: `Cue ${l.cues.length + 1}`, fade: null });
  l.cues.splice(at, 0, cue);
  cueAt.set(l.id, at);
  save(); renderCuelist(); toast(`Recorded ${cue.name}`);
}
async function cuelistMenu(action) {
  const l = activeCuelist();
  if (action === 'new' || action === 'dup') {
    const name = await promptText(action === 'dup' ? 'Copy cuelist' : 'New cuelist', 'Name (e.g. the song)', action === 'dup' && l ? `${l.name} copy` : `Cuelist ${show.cuelists.length + 1}`);
    if (!name) return;
    const n = action === 'dup' && l ? { ...structuredClone(l), id: uid(), name } : { id: uid(), name, cues: [] };
    if (action === 'dup') n.cues.forEach((c) => { c.id = uid(); });
    show.cuelists.push(n); show.settings.cuelist = n.id;
  } else if (action === 'rename' && l) {
    const name = await promptText('Rename cuelist', 'Name', l.name);
    if (name) l.name = name;
  } else if (action === 'delete' && l) {
    if (!confirm(`Delete the cuelist "${l.name}" and its ${l.cues.length} cue${l.cues.length === 1 ? '' : 's'}?`)) return;
    show.cuelists = show.cuelists.filter((x) => x !== l); cueAt.delete(l.id);
    show.settings.cuelist = show.cuelists[0]?.id ?? null;
  }
  save(); renderCuelist();
}
async function promptText(title, label, value) {
  const input = h('input', { value, onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); input.closest('dialog')?.querySelector('.dialog-buttons .primary')?.click(); } } });
  setTimeout(() => { input.focus(); input.select(); }, 30);
  const ok = await openDialog(title, h('label', {}, label, input), [{ label: 'Cancel', value: false }, { label: 'OK', value: true, class: 'primary' }]);
  return ok ? input.value.trim() : null;
}
function editCue(list, cue) {
  const body = h('div', { class: 'editor-grid' });
  body.append(h('div', { class: 'full' }, h('label', {}, 'Name', h('input', { value: cue.name, oninput: (e) => { cue.name = e.target.value; save(); renderCuelist(); } }))));
  const own = cue.fade !== undefined && cue.fade !== null && cue.fade !== '';
  const fadeIn = h('input', { type: 'number', min: 0, max: 60, step: 0.1, value: own ? cue.fade : '', disabled: !own, placeholder: 'Each clip\'s own fade',
    oninput: (e) => { cue.fade = e.target.value === '' ? null : Math.max(0, Number(e.target.value)); save(); renderCuelist(); } });
  body.append(h('label', { class: 'check full' }, h('input', { type: 'checkbox', checked: own, onchange: (e) => {
    cue.fade = e.target.checked ? Number(show.settings.fade) : null; fadeIn.disabled = !e.target.checked; fadeIn.value = e.target.checked ? cue.fade : ''; save(); renderCuelist();
  } }), 'One fade time for the whole cue'), h('div', { class: 'full' }, h('label', {}, 'Cue fade time (seconds). Off: each clip uses its own fade.', fadeIn)));
  body.append(h('h4', { class: 'full editor-section' }, 'Layers'));
  cue.layers = cue.layers || {}; cue.opacity = cue.opacity || {};
  for (const layer of [...show.layers].reverse()) {
    const v = cue.layers[layer.id];
    const cur = v === undefined ? '__keep' : v === null ? '__out' : v;
    body.append(h('label', {}, `Layer ${layerNumber(layer)}: ${layer.name}`, h('select', { onchange: (e) => {
      const x = e.target.value;
      if (x === '__keep') delete cue.layers[layer.id]; else cue.layers[layer.id] = x === '__out' ? null : x;
      save(); renderCuelist();
    } }, h('option', { value: '__keep', selected: cur === '__keep' }, '— No change —'),
      h('option', { value: '__out', selected: cur === '__out' }, 'Fade out (clear)'),
      clipsIn(layer.id).map((c, i) => h('option', { value: c.id, selected: cur === c.id }, `${i + 1}. ${c.name}`)))));
    const op = cue.opacity[layer.id];
    body.append(h('label', {}, 'Opacity', h('select', { onchange: (e) => {
      if (e.target.value === '') delete cue.opacity[layer.id]; else cue.opacity[layer.id] = Number(e.target.value);
      save();
    } }, h('option', { value: '', selected: op === undefined || op === null }, '— No change —'),
      [100, 90, 80, 75, 70, 60, 50, 40, 30, 25, 20, 10, 0].map((n) => h('option', { value: n, selected: op === n }, `${n}%`)),
      op !== undefined && op !== null && ![100, 90, 80, 75, 70, 60, 50, 40, 30, 25, 20, 10, 0].includes(op) ? h('option', { value: op, selected: true }, `${op}%`) : null)));
  }
  body.append(h('p', { class: 'hint full' }, '"No change" leaves that layer as it is, like tracking on a console. A clip that is already playing keeps playing.'));
  const i = list.cues.indexOf(cue);
  openDialog(`Edit ${cue.name}`, body, [
    { label: '🗑 Delete', value: 'delete', class: 'danger' },
    { label: '● Update from live', value: 'update' },
    { label: '↑', value: 'up' }, { label: '↓', value: 'down' },
    { label: 'Done', value: null, class: 'primary' },
  ]).then((v) => {
    if (v === 'delete') { list.cues.splice(i, 1); if ((cueAt.get(list.id) ?? -1) >= list.cues.length) cueAt.set(list.id, list.cues.length - 1); }
    else if (v === 'update') { snapshotCue(cue); toast(`Updated ${cue.name}`); }
    else if (v === 'up' && i > 0) { list.cues.splice(i, 1); list.cues.splice(i - 1, 0, cue); }
    else if (v === 'down' && i < list.cues.length - 1) { list.cues.splice(i, 1); list.cues.splice(i + 1, 0, cue); }
    save(); renderCuelist();
  });
}
function renderCuelist() {
  const box = $('#cuelistPanel');
  if (!box) return;
  const l = activeCuelist();
  const at = l ? cueAt.get(l.id) : undefined;
  const next = l && l.cues.length ? (at === undefined ? 0 : at + 1) : -1;
  box.replaceChildren(...[
    h('div', { class: 'cl-head' }, h('h3', {}, 'Cuelists'),
      h('button', { title: 'New cuelist (e.g. one per song)', onclick: () => cuelistMenu('new') }, '＋')),
    show.cuelists.length ? h('div', { class: 'cl-pick' },
      h('select', { title: 'Choose a cuelist', onchange: (e) => { show.settings.cuelist = e.target.value; save(); renderCuelist(); } },
        show.cuelists.map((c, i) => h('option', { value: c.id, selected: c === l }, `${i + 1}. ${c.name}`))),
      h('button', { title: 'Rename', onclick: () => cuelistMenu('rename') }, '✎'),
      h('button', { title: 'Duplicate', onclick: () => cuelistMenu('dup') }, '⧉'),
      h('button', { title: 'Delete cuelist', onclick: () => cuelistMenu('delete') }, '🗑')) : null,
    h('div', { class: 'cl-go' },
      h('button', { class: 'cl-back', title: 'Back to the previous cue (Shift+Space)', disabled: !l || !(at > 0), onclick: cueBack }, '◀ Back'),
      h('button', { class: 'cl-gobtn primary', title: 'Run the next cue (Space)', disabled: !l || next < 0 || next >= l.cues.length, onclick: cueGo }, 'GO')),
    h('div', { class: 'hint cl-next' }, !l ? 'Make a cuelist for each song, then record looks into it.'
      : next >= 0 && next < l.cues.length ? `Next: ${l.cues[next].name}` : l.cues.length ? 'End of cuelist' : 'Set up a look with the clips, then record it as a cue.'),
    l && l.cues.length ? h('div', { class: 'cl-cues' }, l.cues.map((cue, i) => h('div', {
      class: 'cl-cue' + (i === at ? ' live' : '') + (i === next ? ' next' : ''), title: 'Click to run this cue', onclick: () => runCue(l, i),
    }, h('span', { class: 'cl-num' }, String(i + 1)),
      h('span', { class: 'cl-name' }, cue.name, h('small', {}, cueSummary(cue) + (cue.fade !== null && cue.fade !== undefined && cue.fade !== '' ? ` · ${Number(cue.fade).toFixed(1)} s` : ''))),
      h('button', { class: 'cl-edit', title: 'Edit cue', onclick: (e) => { e.stopPropagation(); editCue(l, cue); } }, '✎')))) : null,
    h('div', { class: 'row' }, h('button', { class: 'wide', title: 'Save what is live now as a new cue, after the current one', onclick: recordCue }, '● Record cue')),
  ].filter(Boolean)); // replaceChildren would print a null as the text "null"
}

function playClip(clip) {
  engine.play(clip.layer, clip, fadeFor(clip));
  afterLiveChange();
}
function afterLiveChange() { updateLiveLabel(); renderDeck(); }
function updateLiveLabel() {
  const l = $('#liveLabel');
  const parts = [...show.layers].reverse().map((layer) => [layer, engine.liveClip(layer.id)]).filter(([, c]) => c);
  if (parts.length) {
    l.textContent = parts.map(([layer, c]) => (show.layers.length > 1 ? `${layer.name}: ${c.name}` : c.name)).join('  ·  ');
    l.classList.add('on');
  } else { l.textContent = 'Nothing playing'; l.classList.remove('on'); }
}
function fadeToBlack() { for (const l of show.layers) clearLayer(l.id); afterLiveChange(); }

function setBlackout(on) {
  show.settings.blackout = on;
  engine.blackout = on;
  $('#btnBlackout').classList.toggle('on', on);
  $('#btnBlackout').textContent = on ? 'BLACKOUT ON' : 'Blackout';
}

// ---- controls
function bindControls() {
  const s = show.settings;
  const master = $('#master'), speed = $('#speed'), fade = $('#fade');
  master.value = s.master; speed.value = s.speed; fade.value = Math.round(s.fade * 10);
  $('#showOverlay').checked = s.showOverlay !== false;
  setBpm(s.bpm ?? 120);
  $('#showNotes').value = s.notes || '';
  if (s.notes) $('#notesBox').open = true;
  const upd = () => {
    s.master = Number(master.value); s.speed = Number(speed.value); s.fade = Number(fade.value) / 10;
    refreshControlsUi();
  };
  for (const el of [master, speed, fade]) el.oninput = () => { upd(); save(); };
  speed.ondblclick = () => { speed.value = 100; upd(); save(); };
  $('#showOverlay').onchange = (e) => { s.showOverlay = e.target.checked; save(); };
  refreshControlsUi();
}
// Push settings into the engine and the sliders (also used when sACN control changes them).
function refreshControlsUi() {
  const s = show.settings;
  $('#master').value = s.master; $('#speed').value = s.speed; $('#fade').value = Math.round(s.fade * 10);
  $('#masterVal').textContent = s.master + '%';
  $('#speedVal').textContent = s.speed + '%';
  $('#fadeVal').textContent = Number(s.fade).toFixed(1) + ' s';
  engine.master = s.master / 100;
  engine.defaultFade = Number(s.fade);
  engine.setSpeed(s.speed / 100);
}
$('#btnClear').onclick = fadeToBlack;

// ---- show BPM (the BPM bar)
function setBpm(v, keep) {
  const bpm = Math.round(Math.min(300, Math.max(20, Number(v) || 120)) * 10) / 10;
  show.settings.bpm = bpm;
  beatClock.bpm = bpm;
  if (document.activeElement !== $('#bpm') || !keep) $('#bpm').value = bpm;
  engine.setSpeed(engine.speed); // videos synced to the beat pick up the new tempo
  save();
}
let taps = [];
function tapTempo() {
  const now = performance.now();
  if (taps.length && now - taps[taps.length - 1] > 2000) taps = [];
  taps.push(now); taps = taps.slice(-8);
  beatClock.resync(now);
  if (taps.length >= 2) setBpm((60000 * (taps.length - 1)) / (now - taps[0]));
  flashBeat();
}
function flashBeat() { $('#btnTap').classList.add('hit'); setTimeout(() => $('#btnTap').classList.remove('hit'), 90); }
$('#bpm').oninput = (e) => { if (e.target.value !== '' && Number(e.target.value) >= 20) setBpm(e.target.value, true); };
$('#bpm').onchange = (e) => setBpm(e.target.value);
$('#btnTap').onclick = tapTempo;
$('#btnSync').onclick = () => { beatClock.resync(); toast('Synced: this was beat 1'); };
$('#bpmHalf').onclick = () => setBpm(show.settings.bpm / 2);
$('#bpmDouble').onclick = () => setBpm(show.settings.bpm * 2);
let lastBeatShown = -1;
function drawBeatLights() {
  const b = beatClock.beats(beatClock.bpm);
  const n = Math.floor(b), on = b - n < 0.25 ? n % 4 : -1;
  const key = on === -1 ? -1 : n;
  if (key === lastBeatShown) return;
  lastBeatShown = key;
  const lights = $('#beatLights').children;
  for (let i = 0; i < lights.length; i++) lights[i].className = i === ((n % 4) + 4) % 4 ? (on >= 0 ? 'on' : 'cur') : '';
}

// ---- test card, notes, clock
$('#btnTestCard').onclick = () => {
  engine.testCard = !engine.testCard;
  $('#btnTestCard').classList.toggle('on', engine.testCard);
  toast(engine.testCard ? 'Test card ON – the output and the lights show the test pattern' : 'Test card off');
};
$('#showNotes').oninput = (e) => { show.settings.notes = e.target.value; save(); };
function tickClock() { $('#clock').textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' }); }
tickClock(); setInterval(tickClock, 1000);
$('#btnBlackout').onclick = () => setBlackout(!show.settings.blackout);

// ---- adding clips
async function uploadFiles(files) {
  const added = [];
  for (const file of files) {
    if (!/^(video|image)\//.test(file.type) && !/\.(mp4|m4v|mov|webm|mkv|ogv|png|jpe?g|gif|webp|bmp)$/i.test(file.name)) {
      toast(`Skipped ${file.name} – not a video or image`); continue;
    }
    toast(`Uploading ${file.name}…`, 60000);
    try {
      const res = await fetch('/api/upload?name=' + encodeURIComponent(file.name), { method: 'POST', body: file });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'upload failed');
      added.push(j.name);
    } catch (e) { toast(`Upload of ${file.name} failed: ${e.message}`); }
  }
  if (added.length) toast(`Added ${added.length} file${added.length > 1 ? 's' : ''}`);
  return added;
}
function addMediaClip(m) {
  return addClipToDeck({ id: uid(), type: m.kind, name: m.name.replace(/\.[^.]+$/, ''), src: m.url, fit: 'cover', loop: true });
}

async function mediaLibrary() {
  const list = h('div', { class: 'pick-list' });
  const refresh = async () => {
    const media = await (await fetch('/api/media')).json();
    list.replaceChildren();
    if (!media.length) list.append(h('p', { class: 'hint' }, 'No media yet. Click "Upload files" or copy video files into the "media" folder of EZ Media Server.'));
    for (const m of media) {
      list.append(h('div', { class: 'pick-item' },
        h('span', {}, m.kind === 'video' ? '🎬' : '🖼'),
        h('span', { class: 'grow', title: m.name }, m.name),
        h('span', { class: 'hint' }, (m.size / 1048576).toFixed(1) + ' MB'),
        h('button', { type: 'button', class: 'primary', onclick: () => { addMediaClip(m); toast(`Added "${m.name}"`); } }, 'Add'),
        h('button', {
          type: 'button', class: 'danger', title: 'Delete file from computer',
          onclick: async () => {
            if (!confirm(`Delete ${m.name} from the media folder?`)) return;
            await fetch('/api/media/' + encodeURIComponent(m.name), { method: 'DELETE' });
            refresh();
          },
        }, '🗑')));
    }
  };
  const up = h('label', { class: 'button primary' }, '⬆ Upload files',
    h('input', {
      type: 'file', accept: 'video/*,image/*', multiple: true, hidden: true,
      onchange: async (e) => {
        const names = await uploadFiles([...e.target.files]);
        const media = await (await fetch('/api/media')).json();
        for (const n of names) { const m = media.find((x) => x.name === n); if (m) addMediaClip(m); }
        refresh();
      },
    }));
  const body = h('div', {}, h('div', { class: 'row' }, up, h('span', { class: 'hint', style: 'align-self:center' }, 'MP4 (H.264) and WebM play best.')), list);
  refresh();
  await openDialog('Media Library', body, [{ label: 'Done', value: null }]);
}

async function addCamera() {
  if (!navigator.mediaDevices?.getUserMedia) { toast('This browser does not support live inputs. Use Chrome or Edge.'); return; }
  try {
    const s = await navigator.mediaDevices.getUserMedia({ video: true });
    s.getTracks().forEach((t) => t.stop());
  } catch (e) { toast('Camera permission denied or no input found: ' + e.message, 5000); return; }
  const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
  const list = h('div', { class: 'pick-list' });
  if (!devices.length) list.append(h('p', {}, 'No video inputs found. Plug in a capture card (HDMI/SDI to USB) or webcam.'));
  devices.forEach((d, i) => list.append(h('div', { class: 'pick-item' },
    h('span', {}, '🎥'), h('span', { class: 'grow' }, d.label || `Video input ${i + 1}`),
    h('button', {
      type: 'button', class: 'primary', onclick: () => {
        addClipToDeck({ id: uid(), type: 'camera', name: d.label || `Live input ${i + 1}`, deviceId: d.deviceId, fit: 'cover' });
        closeDialog(); toast('Live input added');
      },
    }, 'Add'))));
  await openDialog('Add Live Input', h('div', {},
    h('p', { class: 'hint' }, 'Cameras and HDMI/SDI capture cards (Blackmagic, Elgato, Magewell…) show up here. Tip: send your ProPresenter or camera feed through a capture card.'),
    list), [{ label: 'Cancel', value: null }]);
}

async function addGenerator() {
  const grid = h('div', { class: 'gen-grid' });
  const presets = {
    wash: ['#1a2cff', '#7a1cff'], solid: ['#ff8a1c', '#000000'], gradient: ['#ff3c00', '#ffb000'], rainbow: ['#000', '#000'],
    pulse: ['#2050ff', '#000'], twinkle: ['#050a30', '#ffffff'], chase: ['#000000', '#ffffff'], rise: ['#12002e', '#ff2080'], fire: ['#000', '#000'],
    ramp: ['#000000', '#ff3000'],
    strobe: ['#000000', '#ffffff'], lines: ['#001040', '#20c0ff'], checker: ['#000000', '#ff2060'], rings: ['#050015', '#9040ff'],
    radar: ['#000a05', '#30ff80'], scanner: ['#000000', '#ff1010'], iris: ['#000000', '#ffd080'], plasma: ['#0020ff', '#ff00a0'],
    stars: ['#000008', '#ffffff'], noise: ['#000000', '#c0c0c0'], testcard: ['#000', '#000'],
  };
  for (const [key, g] of Object.entries(GENERATORS)) {
    const clip = { id: uid(), type: 'generator', name: g.label, generator: key, color1: presets[key][0], color2: presets[key][1], rate: 1, ...(g.bpm ? { ...RAMP_DEFAULTS, followBpm: true } : {}) };
    grid.append(h('button', {
      type: 'button', onclick: () => { addClipToDeck(clip); closeDialog(); editClip(clip); },
    }, h('img', { src: generatorThumbnail(clip) }), h('span', {}, g.label), h('small', {}, g.desc)));
  }
  await openDialog('Add Color Effect', grid, [{ label: 'Cancel', value: null }]);
}

// Settings for BPM effects (Hog-style ramp): tempo, tap, sync, wave, size,
// length, offset, direction and blocks.
function bpmControls(clip, body, field, update) {
  for (const [k, v] of Object.entries(RAMP_DEFAULTS)) if (clip[k] === undefined) clip[k] = v;
  const num = (key, min, max, step) => h('input', { type: 'number', min, max, step, value: clip[key], oninput: (e) => {
    const n = Number(e.target.value); if (Number.isFinite(n) && e.target.value !== '') { clip[key] = Math.min(max, Math.max(min, n)); update(); }
  } });
  const slider = (key, min, max, step, unit) => {
    const out = h('span', { class: 'val' }, clip[key] + unit);
    return h('span', { class: 'slider-row' }, h('input', { type: 'range', min, max, step, value: clip[key], oninput: (e) => {
      clip[key] = Number(e.target.value); out.textContent = clip[key] + unit; update();
    } }), out);
  };
  const select = (key, options) => h('select', { onchange: (e) => { clip[key] = isNaN(e.target.value) ? e.target.value : Number(e.target.value); update(); } },
    options.map(([v, l]) => h('option', { value: v, selected: String(clip[key]) === String(v) }, l)));

  const bpmInput = num('bpm', 20, 300, 0.1);
  let taps = [];
  const tap = h('button', { type: 'button', onclick: () => {
    const now = performance.now();
    if (taps.length && now - taps[taps.length - 1] > 2000) taps = [];
    taps.push(now); taps = taps.slice(-8);
    beatClock.resync(now);
    if (taps.length >= 2) {
      const bpm = Math.round((60000 * (taps.length - 1)) / (now - taps[0]) * 10) / 10;
      clip.bpm = Math.min(300, Math.max(20, bpm)); bpmInput.value = clip.bpm; update();
    }
  } }, 'Tap');
  const sync = h('button', { type: 'button', title: 'Press on beat 1 to line every BPM effect up with the song', onclick: () => { beatClock.resync(); toast('Synced to the beat'); } }, '⟲ Sync');

  const hit = h('label', { class: 'check full', title: 'For cues fired from the lighting console in time with the music' },
    h('input', { type: 'checkbox', checked: clip.hit !== false, onchange: (e) => { clip.hit = e.target.checked; update(); } }),
    ' Start on the hit: when this clip starts it snaps in (no fade) and that moment becomes beat 1');
  const follow = h('label', { class: 'check full', title: 'Uses the BPM bar in Live Controls, so every clip set like this changes tempo together' },
    h('input', { type: 'checkbox', checked: !!clip.followBpm, onchange: (e) => { clip.followBpm = e.target.checked; update(); own.style.display = clip.followBpm ? 'none' : ''; } }),
    ' Follow the show BPM (the BPM bar in Live Controls)');
  const own = h('div', { class: 'full bpm-row', style: clip.followBpm ? 'display:none' : '' }, field('BPM (this clip only)', bpmInput), tap, sync);
  body.append(
    follow, own,
    hit,
    field('Beats per cycle', select('beats', [[0.25, '¼ beat'], [0.5, '½ beat'], [1, '1 beat'], [2, '2 beats'], [4, '4 beats (1 bar)'], [8, '8 beats (2 bars)'], [16, '16 beats (4 bars)']])),
    field('Wave', select('wave', Object.entries(WAVEFORMS).map(([k, [l]]) => [k, l]))),
    h('div', { class: 'full' }, field('Size (how far it goes from Color 1 to Color 2)', slider('size', 0, 100, 1, '%'))),
    h('div', { class: 'full' }, field('Length (part of each cycle the wave runs for)', slider('length', 5, 100, 5, '%'))),
    h('div', { class: 'full' }, field('Offset (spread across the rig, 0° = all together, 360° = one full wave)', slider('offset', 0, 720, 15, '°'))),
    field('Direction', select('direction', Object.entries(RAMP_DIRECTIONS))),
    field('Blocks', select('blocks', [[0, 'Smooth (every pixel)'], ...[2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32].map((n) => [n, `${n} blocks`])])),
    h('p', { class: 'hint full' }, 'Type the song\'s BPM, or tap Tap on the beat. With Start on the hit, firing the clip on beat 1 (by hand, a cue or the console) lines it up; otherwise press ⟲ Sync on beat 1. All BPM effects share one beat clock, so they stay in step. Blocks makes groups of the picture move together, e.g. 4 blocks across 4 sticks gives each stick its own step, like Hog\'s per-fixture offset. The Speed fader does not change BPM effects.'),
  );
}

const LABEL_COLORS = ['', '#ef4444', '#f97316', '#eab308', '#22c55e', '#06b6d4', '#3b82f6', '#a855f7', '#ec4899', '#e5e7eb'];
let copiedLook = null; // a clip's effect, colour and position settings, ready to paste onto another clip

function editClip(clip) {
  const update = () => { engine.refresh(clip); save(); renderDeck(); updateLiveLabel(); };
  const field = (label, input) => h('label', {}, label, input);
  const body = h('div', { class: 'editor-grid' });
  const section = (title) => body.append(h('h4', { class: 'full editor-section' }, title));
  const select = (key, options, def, after) => h('select', { onchange: (e) => { const v = e.target.value; clip[key] = v !== '' && !isNaN(v) ? Number(v) : v; update(); after?.(); } },
    options.map(([v, l]) => h('option', { value: v, selected: String(clip[key] ?? def) === String(v) }, l)));
  const check = (key, label, def = false, after) => h('label', { class: 'check' },
    h('input', { type: 'checkbox', checked: clip[key] ?? def, onchange: (e) => { clip[key] = e.target.checked; update(); after?.(); } }), ' ' + label);
  body.append(h('div', { class: 'full' }, field('Name', h('input', { value: clip.name, oninput: (e) => { clip.name = e.target.value; update(); } }))));
  body.append(h('div', { class: 'full' }, field('Label colour', h('div', { class: 'swatches' }, LABEL_COLORS.map((c) => h('button', {
    type: 'button', class: 'swatch' + ((clip.label || '') === c ? ' on' : ''), title: c ? 'Label colour' : 'No label', style: c ? `background:${c}` : '',
    onclick: () => { clip.label = c || undefined; update(); rebuild(); },
  }, c ? '' : '∅'))))));
  const slider = (label, key, min, max, step, def, fmt) => {
    const val = clip[key] ?? def;
    const out = h('span', { class: 'val' }, fmt(val));
    return h('div', { class: 'full' }, field(label, h('span', { class: 'slider-row' },
      h('input', { type: 'range', min, max, step, value: val, title: 'Double-click to reset', oninput: (e) => { clip[key] = Number(e.target.value); out.textContent = fmt(clip[key]); update(); },
        ondblclick: (e) => { clip[key] = def; e.target.value = def; out.textContent = fmt(def); update(); } }), out)));
  };
  const pct = (v) => Math.round(v) + '%';
  const speedFmt = (v) => Number(v).toFixed(2).replace(/\.?0+$/, '') + '×';
  const fitSelect = () => field('Fit to output', select('fit', [['cover', 'Fill (crop edges)'], ['contain', 'Fit (show all, black bars)'], ['stretch', 'Stretch']], 'cover'));
  if (clip.type === 'generator') {
    const sel = h('select', { onchange: (e) => { clip.generator = e.target.value; update(); rebuild(); } },
      Object.entries(GENERATORS).map(([k, g]) => h('option', { value: k, selected: k === clip.generator }, g.label)));
    body.append(h('div', { class: 'full' }, field('Effect', sel)));
    const g = GENERATORS[clip.generator] || {};
    const ncol = g.colors ?? 2;
    if (ncol >= 1) body.append(field(ncol === 2 ? 'Color 1' : 'Color', h('input', { type: 'color', value: clip.color1, oninput: (e) => { clip.color1 = e.target.value; update(); } })));
    if (ncol >= 2) body.append(field('Color 2', h('input', { type: 'color', value: clip.color2, oninput: (e) => { clip.color2 = e.target.value; update(); } })));
    if (g.bpm) bpmControls(clip, body, field, update);
    else body.append(slider('Speed', 'rate', 0.1, 4, 0.05, 1, speedFmt));
    if (g.amount) body.append(slider(`Amount: ${g.amount}`, 'amount', 0, 100, 1, 50, pct));
  } else if (clip.type === 'text') {
    body.append(h('div', { class: 'full' }, field('Text (Enter for a new line)', h('textarea', { rows: 3, oninput: (e) => { clip.text = e.target.value; update(); } }, clip.text ?? ''))));
    body.append(field('Font', select('font', [['sans', 'Clean (Helvetica)'], ['serif', 'Classic (Georgia)'], ['rounded', 'Rounded'], ['mono', 'Typewriter']], 'sans')));
    body.append(h('div', { class: 'check-col' }, check('bold', 'Bold', true), check('shadow', 'Shadow', true)));
    body.append(slider('Size', 'size', 2, 40, 0.5, 12, (v) => v + '%'));
    body.append(field('Text colour', h('input', { type: 'color', value: clip.color || '#ffffff', oninput: (e) => { clip.color = e.target.value; update(); } })));
    const hasBg = clip.bg && clip.bg !== 'none';
    body.append(field('Background', h('span', { class: 'inline' },
      h('input', { type: 'checkbox', checked: hasBg, title: 'Fill the background (off = see-through, layers below show)', onchange: (e) => { clip.bg = e.target.checked ? '#000000' : 'none'; update(); rebuild(); } }),
      hasBg ? h('input', { type: 'color', value: clip.bg, oninput: (e) => { clip.bg = e.target.value; update(); } }) : h('span', { class: 'hint' }, 'see-through'))));
    body.append(field('Align', select('align', [['center', 'Centre'], ['left', 'Left'], ['right', 'Right']], 'center')));
    body.append(field('Position', select('valign', [['middle', 'Middle'], ['top', 'Top'], ['bottom', 'Bottom (lower third)']], 'middle')));
  } else {
    body.append(fitSelect());
    if (clip.type === 'video') {
      body.append(field('When the video ends', select('end', [['loop', 'Loop'], ['fade', 'Play once, then fade out'], ['hold', 'Play once, hold the last frame']], endMode(clip))));
      body.append(slider('Speed (playback speed of this video)', 'rate', 0.1, 4, 0.05, 1, speedFmt));
      body.append(field('Sync to the show BPM', select('beatSync', [[0, 'Off'], ...[1, 2, 4, 8, 16, 32, 64].map((n) => [n, `Video lasts ${n} beat${n > 1 ? 's' : ''}${n >= 4 ? ` (${n / 4} bar${n > 4 ? 's' : ''})` : ''}`])], 0)));
      body.append(h('div', { class: 'check-col' }, check('resume', 'Resume where it left off'), check('sound', 'Play sound', false, rebuild)));
      if (clip.sound) body.append(slider('Volume', 'volume', 0, 100, 1, 100, pct));
      section('Trim');
      const trim = (key, label) => {
        const inp = h('input', { type: 'number', min: 0, step: 0.1, value: clip[key] || '', placeholder: key === 'inPoint' ? 'start' : 'end',
          oninput: (e) => { clip[key] = e.target.value === '' ? 0 : Math.max(0, Number(e.target.value)); update(); } });
        const now = h('button', { type: 'button', title: 'Use the time the video is at now (play the clip first)', onclick: () => {
          const el = liveVideoEl(clip);
          if (!el) { toast('Play this clip first'); return; }
          clip[key] = Math.round(el.currentTime * 10) / 10; inp.value = clip[key]; update();
        } }, '⏱ Now');
        return field(label, h('span', { class: 'inline' }, inp, now));
      };
      body.append(trim('inPoint', 'Start at (seconds)'), trim('outPoint', 'End at (seconds, empty = the end)'));
    }
    if (clip.type === 'camera') body.append(h('p', { class: 'hint full' }, 'The input opens when the clip goes live, so the device is free the rest of the time.'));
  }

  section('Playing');
  body.append(field('Click', select('trigger', [['restart', 'Go live (click again restarts)'], ['toggle', 'Toggle (click again fades out)'], ['flash', 'Flash (only while held)']], 'restart')));
  body.append(field('Start', select('quantize', [['', 'Straight away'], ['beat', 'On the next beat'], ['bar', 'On the next bar (4 beats)']], '')));
  body.append(h('p', { class: 'hint full' }, 'Start on the beat uses the show BPM (keep it in time with Tap or ⟲ Sync). Clips fired by a console, OSC or a cue always start straight away.'));

  section('Position & size');
  body.append(slider('Left / right', 'posX', -100, 100, 1, 0, (v) => v + '%'));
  body.append(slider('Down / up', 'posY', -100, 100, 1, 0, (v) => v + '%'));
  body.append(slider('Size', 'scale', 10, 400, 1, 100, pct));
  body.append(slider('Rotate', 'rotate', -180, 180, 1, 0, (v) => v + '°'));
  body.append(h('div', { class: 'check-col full' }, check('flipH', 'Flip left ↔ right'), check('flipV', 'Flip upside down')));

  // Color: adjust and tint any clip
  section('Color');
  body.append(slider('Brightness', 'brightness', 0, 200, 1, 100, pct));
  body.append(slider('Contrast', 'contrast', 0, 200, 1, 100, pct));
  body.append(slider('Saturation (0 = black & white)', 'saturation', 0, 300, 1, 100, pct));
  body.append(field('Tint color', h('input', { type: 'color', value: clip.tint || '#ff8000', oninput: (e) => { clip.tint = e.target.value; if (!clip.tintAmount) { clip.tintAmount = 100; rebuild(); } update(); } })));
  body.append(h('div', {}));
  body.append(slider('Tint amount (0 = original colors)', 'tintAmount', 0, 100, 1, 0, pct));

  // Clip effect, Resolume-style
  section('Clip effect');
  const fxSel = h('select', { onchange: (e) => { clip.fx = e.target.value; update(); rebuild(); } },
    Object.entries(CLIP_FX).map(([k, f]) => h('option', { value: k, selected: k === (clip.fx || 'none') }, f.label)));
  body.append(h('div', { class: 'full' }, field('Effect on this clip', fxSel)));
  const fx = CLIP_FX[clip.fx];
  if (fx?.amount) body.append(slider(`Effect amount: ${fx.amount}`, 'fxAmount', 0, 100, 1, 50, pct));
  if (fx?.speed && clip.type !== 'generator' && clip.type !== 'video') body.append(slider('Effect speed', 'rate', 0.1, 4, 0.05, 1, speedFmt));
  if (fx?.speed && (clip.type === 'generator' || clip.type === 'video')) body.append(h('p', { class: 'hint full' }, 'The effect runs at this clip\'s Speed.'));

  section('Look');
  body.append(h('div', { class: 'row full' },
    h('button', { type: 'button', title: 'Copy this clip\'s effect, colour, position and size', onclick: () => {
      copiedLook = Object.fromEntries(LOOK_KEYS.map((k) => [k, clip[k]])); toast('Look copied – open another clip and Paste look');
    } }, '⧉ Copy look'),
    h('button', { type: 'button', disabled: !copiedLook, onclick: () => { Object.assign(clip, structuredClone(copiedLook)); update(); rebuild(); toast('Look pasted'); } }, '📋 Paste look'),
    h('button', { type: 'button', title: 'Back to the original picture: no effect, tint, colour change or move', onclick: () => { for (const k of LOOK_KEYS) delete clip[k]; update(); rebuild(); } }, '↺ Reset look')));

  // Fade time for this clip
  section('Fade');
  const own = clip.fade !== undefined && clip.fade !== null && clip.fade !== '';
  const fadeIn = h('input', { type: 'number', min: 0, max: 60, step: 0.1, value: own ? clip.fade : '', placeholder: `Default (${Number(show.settings.fade).toFixed(1)} s)`, disabled: !own,
    oninput: (e) => { clip.fade = e.target.value === '' ? null : Math.max(0, Number(e.target.value)); update(); } });
  body.append(h('label', { class: 'check full' }, h('input', { type: 'checkbox', checked: own, onchange: (e) => {
    clip.fade = e.target.checked ? Number(show.settings.fade) : null; fadeIn.disabled = !e.target.checked; fadeIn.value = e.target.checked ? clip.fade : ''; update();
  } }), 'Own fade time for this clip'));
  body.append(h('div', { class: 'full' }, field('Fade time (seconds), used when this clip goes live and when it fades out', fadeIn)));

  function rebuild() { closeDialog(); setTimeout(() => editClip(clip), 0); }
  openDialog('Edit Clip', body, [
    { label: '🗑 Delete', value: 'delete', class: 'danger' },
    { label: '⧉ Duplicate', value: 'dup' },
    { label: 'Done', value: null, class: 'primary' },
  ]).then((v) => {
    if (v === 'delete') {
      if (engine.liveClip(clip.layer)?.id === clip.id) { clearLayer(clip.layer); updateLiveLabel(); }
      show.clips = show.clips.filter((c) => c !== clip); save(); renderDeck();
    } else if (v === 'dup') {
      const copy = { ...structuredClone(clip), id: uid(), name: clip.name + ' copy' };
      show.clips.splice(show.clips.indexOf(clip) + 1, 0, copy); save(); renderDeck();
    }
  });
}
// The video element of a clip that's playing (for "use the time it's at now").
function liveVideoEl(clip) {
  const x = engine.layer(clip.layer)?.live;
  return x && x.clip.id === clip.id && x.source.el instanceof HTMLVideoElement ? x.source.el : null;
}

async function addText() {
  const clip = addClipToDeck({ id: uid(), type: 'text', name: 'Text', text: 'Welcome', size: 12, color: '#ffffff', bg: 'none', font: 'sans', align: 'center', valign: 'middle' });
  editClip(clip);
}

$('#btnAddMedia').onclick = mediaLibrary;
$('#btnAddCamera').onclick = addCamera;
$('#btnAddGenerator').onclick = addGenerator;
$('#btnAddText').onclick = addText;

// drag & drop files onto the deck
const deckEl = $('#deck');
deckEl.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); deckEl.classList.add('dragover'); } });
deckEl.addEventListener('dragleave', () => deckEl.classList.remove('dragover'));
deckEl.addEventListener('drop', async (e) => {
  deckEl.classList.remove('dragover');
  const row = e.target.closest && e.target.closest('.layer-row');
  if (row && e.dataTransfer.files.length) { selectedLayerId = row.dataset.layer; renderDeck(); }
  if (!e.dataTransfer.files.length) return;
  e.preventDefault();
  const names = await uploadFiles([...e.dataTransfer.files]);
  const media = await (await fetch('/api/media')).json();
  for (const n of names) { const m = media.find((x) => x.name === n); if (m) addMediaClip(m); }
});

// ================================================================ MAP TAB
// Fixtures selected on the map. selectedId is the one whose settings show (the last one picked);
// mapSel holds every selected fixture, so several can be moved, aligned and edited together.
let selectedId = null;
let mapSel = new Set();
const selected = () => show.fixtures.find((f) => f.id === selectedId);
const selectedFixtures = () => show.fixtures.filter((f) => mapSel.has(f.id));
function selectFixtures(ids, primary = ids[ids.length - 1] ?? null) {
  mapSel = new Set(ids);
  selectedId = primary && mapSel.has(primary) ? primary : (ids[ids.length - 1] ?? null);
}
function toggleFixture(id) {
  if (mapSel.has(id)) { mapSel.delete(id); if (selectedId === id) selectedId = [...mapSel].pop() ?? null; }
  else { mapSel.add(id); selectedId = id; }
}

// Next free DMX spot after all existing fixtures.
function nextFreeAddress(channelsPerCell = 3) {
  let best = { u: 1, a: 1 };
  for (const p of patchInfo.patch.values()) {
    const end = { u: p.last.u, a: p.last.a + 1 };
    if (end.u > best.u || (end.u === best.u && end.a > best.a)) best = end;
  }
  if (best.a + channelsPerCell - 1 > 512) best = { u: best.u + 1, a: 1 };
  return best;
}
function nameFor(base, taken = show.fixtures) {
  let n = 1;
  while (taken.some((f) => f.name === `${base} ${n}`)) n++;
  return `${base} ${n}`;
}
function addFixture(f) {
  show.fixtures.push(f);
  selectFixtures([f.id]);
  patchChanged(); renderEditor(); save(); updateStatus();
}

const allProfiles = () => [...BUILTIN_PROFILES, ...(show.profiles || [])];
const profilesFor = (kind) => allProfiles()
  .filter((p) => p.kind === kind || (kind === 'matrix' && p.kind === 'bar'))
  .sort((a, b) => (b.kind === kind) - (a.kind === kind));
function profileById(id) { return allProfiles().find((p) => p.id === id); }

// ---------- Add Fixtures wizard ----------
const DEFAULT_NAMES = { bar: 'Pixel Bar', light: 'Light', matrix: 'Matrix', screen: 'LED Wall' };

$('#addFixtures').onclick = () => addFixturesWizard();
$('#openLibrary').onclick = () => libraryDialog();

async function addFixturesWizard(kind) {
  if (!kind) {
    const grid = h('div', { class: 'kind-grid' });
    let chosen = null;
    for (const [k, info] of Object.entries(KINDS)) {
      grid.append(h('button', { type: 'button', onclick: () => { chosen = k; closeDialog(); } },
        h('span', { class: 'kind-icon' }, info.icon), h('b', {}, info.label), h('small', {}, info.desc)));
    }
    await openDialog('Add Fixtures – what are you adding?', grid, [{ label: 'Cancel', value: null }]);
    if (!chosen) return;
    kind = chosen;
  }
  const profiles = profilesFor(kind);
  const v = {
    profile: profiles[0], count: kind === 'screen' || kind === 'matrix' ? 1 : (kind === 'bar' ? 8 : 4),
    name: DEFAULT_NAMES[kind], position: kind === 'light' ? 'truss' : 'backwall', orient: 'vertical',
    pixels: profiles[0]?.pixels || 30, cols: profiles[0]?.cols || 32, rows: profiles[0]?.rows || 16,
    patchMode: kind === 'light' ? 'fill' : 'own', ...nextFreeAddress(3), protocol: 'sacn', ip: '',
  };
  const summary = h('div', { class: 'patch-preview' });
  const ipHint = h('p', { class: 'hint full', style: 'display:none' }, 'Art-Net: enter the node\'s or processor\'s IP address to send straight to it (most reliable), or leave it blank to broadcast on the lighting network.');
  const build = () => buildWizardFixtures(kind, v);
  const refreshSummary = () => {
    const fx = build();
    if (kind === 'screen') { summary.replaceChildren(h('p', { class: 'hint' }, 'Video screens don\'t use DMX. They show the Output Window picture in the stage visualizer.')); return; }
    const { patch } = computePatch([...show.fixtures, ...fx]);
    const rows = fx.map((f) => {
      const p = patch.get(f.id);
      return h('tr', { class: p.conflict ? 'error' : '' }, h('td', {}, f.name), h('td', {}, `Universe ${p.first.u}`), h('td', {}, `Address ${p.first.a}`),
        h('td', { class: 'hint' }, p.last.u !== p.first.u ? `to U${p.last.u}.${p.last.a}` : `to ${p.last.a}`), h('td', {}, p.conflict ? '⚠ overlaps' : ''));
    });
    const fits = fixturesPerUniverse(fx[0]);
    const per = v.patchMode === 'fill'
      ? (fits >= 1 ? `${fits} fit in each universe, so none crosses into the next one.` : 'Each one is bigger than a universe, so each starts on a new universe.')
      : 'Each one starts on its own universe at address 1.';
    summary.replaceChildren(
      h('div', { class: 'hint' }, per + ' Set each fixture (or your pixel controller) to these addresses:'),
      h('table', { class: 'patch-table' }, h('tbody', {}, rows)));
  };
  const inp = (label, key, attrs = {}) => h('label', {}, label, h('input', {
    type: 'number', ...attrs, value: v[key],
    oninput: (e) => { v[key] = e.target.type === 'number' ? Number(e.target.value) : e.target.value; refreshSummary(); },
  }));
  const profSel = h('select', {
    onchange: async (e) => {
      if (e.target.value === '__new') {
        const p = await profileBuilder({ kind: kind === 'matrix' ? 'bar' : kind });
        if (p) {
          v.profile = p;
          e.target.insertBefore(h('option', { value: p.id }, p.name + ' ★'), e.target.lastChild);
        }
        e.target.value = v.profile?.id;
        refreshSummary();
        return;
      }
      v.profile = profileById(e.target.value);
      if (v.profile?.pixels) { v.pixels = v.profile.pixels; pixelsInput && (pixelsInput.querySelector('input').value = v.pixels); }
      refreshSummary();
    },
  }, profiles.map((p) => h('option', { value: p.id, selected: p.id === v.profile?.id }, p.name + (p.custom ? ' ★' : ''))),
  kind !== 'screen' ? h('option', { value: '__new' }, '＋ Build a custom profile…') : null);
  const pixelsInput = kind === 'bar' ? inp('Pixels per bar', 'pixels', { min: 1, max: 2000 }) : null;

  const body = h('div', { class: 'editor-grid wizard' },
    h('p', { class: 'hint full' }, KINDS[kind].desc),
    kind !== 'screen' ? h('label', { class: 'full' }, 'Fixture profile (channel layout from your fixture\'s manual)', profSel) : null,
    h('label', {}, 'Name', h('input', { value: v.name, oninput: (e) => { v.name = e.target.value || DEFAULT_NAMES[kind]; refreshSummary(); } })),
    inp('How many', 'count', { min: 1, max: 128 }),
    pixelsInput,
    kind === 'bar' ? h('label', {}, 'Bars are', h('select', { onchange: (e) => { v.orient = e.target.value; } },
      h('option', { value: 'vertical' }, 'Standing up (vertical)'), h('option', { value: 'horizontal' }, 'Lying down (horizontal)'))) : null,
    kind === 'matrix' ? inp('Pixels across', 'cols', { min: 1, max: 512 }) : null,
    kind === 'matrix' ? inp('Pixels down', 'rows', { min: 1, max: 512 }) : null,
    kind !== 'screen' ? h('label', {}, 'Where are they?', h('select', { onchange: (e) => { v.position = e.target.value; } },
      Object.entries(POSITIONS).map(([k, p]) => h('option', { value: k, selected: k === v.position }, p.label)))) : null,
    kind !== 'screen' ? inp('First universe', 'u', { min: 1, max: 63999 }) : null,
    kind !== 'screen' ? inp('First address', 'a', { min: 1, max: 512 }) : null,
    kind !== 'screen' ? patchModeChooser(kind, v, refreshSummary) : null,
    kind !== 'screen' ? h('label', {}, 'Send with', h('select', { onchange: (e) => { v.protocol = e.target.value; ipHint.style.display = v.protocol === 'sacn' ? 'none' : ''; } },
      PROTOCOLS.map(([val, label]) => h('option', { value: val }, label + (val === 'sacn' ? ' (most controllers and nodes)' : val === 'artnet' ? ' (e.g. PixelStix processor)' : ''))))) : null,
    kind !== 'screen' ? h('label', {}, 'Controller IP (optional)', h('input', { placeholder: 'leave blank to use Settings', oninput: (e) => { v.ip = e.target.value.trim(); } })) : null,
    ipHint,
    h('div', { class: 'full' }, summary),
    h('p', { class: 'hint full' }, 'You can drag them into exact place on the Fixtures & Mapping view afterwards.'));
  refreshSummary();
  const ok = await openDialog(`Add ${KINDS[kind].label}`, body, [{ label: 'Cancel', value: false }, { label: 'Add to Stage', value: true, class: 'primary' }]);
  if (ok) commitWizard(build());
}
function commitWizard(fx) {
  if (!fx.length) return;
  show.fixtures.push(...fx);
  selectFixtures(fx.map((f) => f.id));
  patchChanged(); renderEditor(); save(); updateStatus();
  setTab('map');
  toast(`Added ${fx.length} fixture${fx.length > 1 ? 's' : ''}`);
}

function patchModeChooser(kind, v, onChange) {
  const what = kind === 'bar' ? 'bar' : kind === 'matrix' ? 'matrix' : 'light';
  const opts = [
    { mode: 'own', label: `Each ${what} on its own universe`, sub: 'Every fixture starts at address 1 of a new universe. Usual for pixel controllers.' },
    { mode: 'fill', label: 'Fill each universe', sub: `Fit as many ${what}s into a universe as possible, without any of them crossing into the next universe.` },
  ];
  const wrap = h('div', { class: 'choices' });
  const draw = () => wrap.replaceChildren(...opts.map((o) => h('button', {
    type: 'button', class: v.patchMode === o.mode ? 'active' : '',
    onclick: () => { v.patchMode = o.mode; draw(); onChange(); },
  }, h('b', {}, o.label), h('small', {}, o.sub))));
  draw();
  return h('div', { class: 'patch-mode full' }, h('span', {}, 'How to patch them'), wrap);
}
/** Channels one fixture needs, or Infinity if it can't fit in a single universe. */
function fixtureFootprint(def) {
  const f = { id: 'tmp', universe: 1, address: 1, ...def };
  if (f.type === 'bar') f.pixels = Math.max(1, f.pixels | 0);
  if (f.type === 'matrix') { f.cols = Math.max(1, f.cols | 0); f.rows = Math.max(1, f.rows | 0); }
  const p = computePatch([f]).patch.get('tmp');
  return p && p.last.u === p.first.u ? p.last.a : Infinity;
}
function fixturesPerUniverse(f) {
  if (!f) return 0;
  const size = fixtureFootprint({ type: f.type, channels: f.channels, pixels: f.pixels, cols: f.cols, rows: f.rows });
  return size === Infinity ? 0 : Math.floor(512 / size);
}

function buildWizardFixtures(kind, v) {
  const n = Math.max(1, Math.min(128, v.count | 0));
  const pos = POSITIONS[v.position] || POSITIONS.backwall;
  const channels = v.profile?.channels ?? 'RGB';
  const taken = [...show.fixtures];
  const out = [];
  let u = Math.max(1, v.u | 0), a = Math.max(1, v.a | 0);
  const aim = { truss: 'down', floor: 'up', backwall: 'audience', sides: 'audience' }[v.position];
  for (let i = 0; i < n; i++) {
    const t = 0.08 + 0.84 * ((i + 0.5) / n);
    const side = v.position === 'sides' ? (i % 2 ? 0.96 : 0.04) : null;
    const sideT = 0.15 + 0.7 * ((Math.floor(i / 2) + 0.5) / Math.ceil(n / 2));
    if (kind !== 'screen' && v.patchMode === 'fill' && a > 1) {
      // keep the whole fixture inside this universe; if it won't fit, start the next universe
      const size = fixtureFootprint({ type: kind, channels, pixels: v.pixels, cols: v.cols, rows: v.rows });
      if (a + size - 1 > 512) { u++; a = 1; }
    }
    const f = {
      id: uid(), type: kind, name: nameFor(v.name, taken), channels, profile: v.profile?.id,
      universe: u, address: a, brightness: 100, gamma: kind === 'bar' || kind === 'matrix' ? 2.2 : 1, ip: v.ip || '', z: pos.z,
      ...(v.protocol && v.protocol !== 'sacn' ? { protocol: v.protocol } : {}),
    };
    taken.push(f);
    if (kind === 'bar') {
      f.pixels = Math.max(1, v.pixels | 0);
      if (v.orient === 'vertical') {
        const x = side ?? t;
        const [y1, y2] = v.position === 'truss' ? [0.04, 0.45] : v.position === 'floor' ? [0.96, 0.55] : [0.9, 0.1];
        Object.assign(f, { x1: x, y1, x2: x, y2 });
      } else {
        const seg = 0.84 / n;
        const y = side != null ? sideT : pos.y;
        Object.assign(f, side != null ? { x1: side, y1: y, x2: side, y2: y } : { x1: 0.08 + i * seg + seg * 0.04, y1: y, x2: 0.08 + (i + 1) * seg - seg * 0.04, y2: y });
        if (side != null) { f.y1 = y + 0.1; f.y2 = y - 0.1; }
      }
    } else if (kind === 'light') {
      Object.assign(f, { x: side ?? t, y: side != null ? sideT : pos.y, size: 0.04, aim });
    } else {
      // a single screen sits centre stage at half width; several are tiled across
      const span = kind === 'screen' && n === 1 ? 0.5 : 0.84;
      const w = Math.min(span, span / n - 0.02);
      const hh = kind === 'screen' ? Math.min(0.8, w) : Math.min(0.8, w * ((v.rows || 9) / (v.cols || 16)) * (16 / 9));
      Object.assign(f, { x: (1 - span) / 2 + i * (span / n) + 0.01, y: Math.max(0.02, 0.45 - hh / 2), w, h: hh });
      if (kind === 'matrix') Object.assign(f, { cols: Math.max(1, v.cols | 0), rows: Math.max(1, v.rows | 0), wiring: 'rows-snake', start: 'tl' });
      if (kind === 'screen') { delete f.universe; delete f.address; delete f.channels; f.z = 0.15; }
    }
    out.push(f);
    if (kind !== 'screen') {
      const p = computePatch([f]).patch.get(f.id);
      const chans = p.channelsPerCell;
      if (v.patchMode !== 'fill') { u = p.last.u + 1; a = 1; }
      else { u = p.last.u; a = p.last.a + 1; if (a + chans - 1 > 512) { u++; a = 1; } }
    }
  }
  return out;
}

// ---------- Fixture profiles ----------
function channelsToRows(str) {
  return parseChannels(str).map((t) => (typeof t === 'number' ? (t === 0 ? '0' : t === 255 ? '255' : { fixed: t }) : t === 'U' ? 'UV' : t));
}

async function profileBuilder(existing = {}) {
  const prof = { id: existing.id || 'c-' + uid(), kind: existing.kind || 'light', name: existing.name || '', channels: existing.channels || 'D R G B', custom: true };
  let rows = channelsToRows(prof.channels);
  const list = h('div', { class: 'chan-rows' });
  const preview = h('code', {});
  const toString = () => rows.map((r) => (typeof r === 'object' ? String(r.fixed) : r)).join(' ');
  const draw = () => {
    list.replaceChildren();
    rows.forEach((r, i) => {
      const isFixed = typeof r === 'object';
      const sel = h('select', {
        onchange: (e) => { rows[i] = e.target.value === 'fixed' ? { fixed: 128 } : e.target.value; draw(); },
      }, CHANNEL_TYPES.map((c) => h('option', { value: c.token, selected: isFixed ? c.token === 'fixed' : c.token === r }, c.label)));
      list.append(h('div', { class: 'chan-row' },
        h('span', { class: 'chan-num' }, `Ch ${i + 1}`), sel,
        isFixed ? h('input', { type: 'number', min: 0, max: 255, value: r.fixed, style: 'width:80px', oninput: (e) => { r.fixed = Math.max(0, Math.min(255, Number(e.target.value) || 0)); preview.textContent = toString(); } }) : null,
        h('button', { type: 'button', title: 'Remove channel', onclick: () => { rows.splice(i, 1); draw(); } }, '✕')));
    });
    preview.textContent = toString();
  };
  draw();
  const body = h('div', {},
    h('div', { class: 'editor-grid' },
      h('label', {}, 'Profile name', h('input', { value: prof.name, placeholder: 'e.g. Chauvet SlimPAR 7-ch', oninput: (e) => { prof.name = e.target.value; } })),
      h('label', {}, 'Type', h('select', { onchange: (e) => { prof.kind = e.target.value; } },
        h('option', { value: 'light', selected: prof.kind === 'light' }, 'Light (one colour)'),
        h('option', { value: 'bar', selected: prof.kind === 'bar' }, 'Pixel product (channels per pixel)')))),
    h('p', { class: 'hint' }, 'Copy the DMX channel list from your fixture\'s manual (pick the mode you set on the fixture). For channels like strobe, macro or program, choose "Off". If a channel must be at a set value for the light to work, use "Fixed value".'),
    list,
    h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => { rows.push('R'); draw(); } }, '＋ Add channel'), h('span', { class: 'hint', style: 'align-self:center' }, 'Layout: '), preview));
  const ok = await openDialog(existing.id ? 'Edit Fixture Profile' : 'Build a Fixture Profile', body,
    [{ label: 'Cancel', value: false }, { label: 'Save Profile', value: true, class: 'primary' }]);
  if (!ok || !rows.length) return null;
  prof.channels = toString();
  prof.name = prof.name.trim() || `Custom ${prof.kind === 'bar' ? 'pixel' : 'light'} – ${rows.length} ch`;
  show.profiles = show.profiles || [];
  show.cuelists = Array.isArray(show.cuelists) ? show.cuelists : [];
  cueAt.clear();
  const idx = show.profiles.findIndex((p) => p.id === prof.id);
  if (idx >= 0) show.profiles[idx] = prof; else show.profiles.push(prof);
  // fixtures that use this profile pick up the change
  for (const f of show.fixtures) if (f.profile === prof.id) f.channels = prof.channels;
  patchChanged(); renderEditor(); save();
  return prof;
}

async function libraryDialog() {
  const list = h('div', { class: 'pick-list' });
  const draw = () => {
    list.replaceChildren();
    for (const p of allProfiles().filter((x) => x.kind !== 'screen')) {
      const n = parseChannels(p.channels).length;
      list.append(h('div', { class: 'pick-item' },
        h('span', {}, KINDS[p.kind]?.icon || '●'),
        h('span', { class: 'grow', title: p.channels }, p.name, h('br'), h('small', { class: 'hint' }, `${n} ch${p.kind === 'bar' ? ' per pixel' : ''}: ${p.channels}`)),
        p.custom ? h('button', { type: 'button', onclick: async () => { await profileBuilder(p); draw(); } }, '✎') : h('span', { class: 'hint' }, 'built-in'),
        p.custom ? h('button', {
          type: 'button', class: 'danger', onclick: () => {
            if (!confirm(`Delete profile "${p.name}"? Fixtures using it keep their channels.`)) return;
            show.profiles = show.profiles.filter((x) => x !== p); save(); draw();
          },
        }, '🗑') : null));
    }
  };
  draw();
  await openDialog('Fixture Library', h('div', {},
    h('p', { class: 'hint' }, 'Built-in profiles cover the common LED fixture modes. Build your own for fixtures with a different channel list – they are saved with your show (★).'),
    h('div', { class: 'row' }, h('button', { type: 'button', onclick: async () => { await profileBuilder({}); draw(); } }, '＋ New Profile'))),
  [{ label: 'Done', value: null, class: 'primary' }]);
}

// ---------- fixture list / editor ----------
function addrText(p) {
  if (!p) return '';
  const s = `U${p.first.u}.${p.first.a}`;
  return p.last.u === p.first.u ? `${s}–${p.last.a}` : `${s} → U${p.last.u}.${p.last.a}`;
}
const ICON = { bar: '▮', light: '●', matrix: '▦', screen: '🖥' };
function renderFixtureList() {
  const list = $('#fixtureList');
  list.replaceChildren();
  if (!show.fixtures.length) list.append(h('p', { class: 'hint' }, 'No fixtures yet. Click "＋ Add Fixtures" to add your pixel bars, lights, matrix or LED wall.'));
  for (const f of show.fixtures) {
    const p = patchInfo.patch.get(f.id);
    list.append(h('div', {
      class: 'fixture-item' + (mapSel.has(f.id) ? ' selected' : '') + (p?.conflict ? ' conflict' : '') + (f.enabled === false ? ' off' : ''),
      title: 'Click to select. Shift or ⌘-click to select several.',
      onclick: (e) => {
        if (e.shiftKey && !(e.metaKey || e.ctrlKey) && selectedId) {
          // Shift-click: select the range from the last one picked
          const ids = show.fixtures.map((x) => x.id), a = ids.indexOf(selectedId), b = ids.indexOf(f.id);
          selectFixtures([...new Set([...mapSel, ...ids.slice(Math.min(a, b), Math.max(a, b) + 1)])], f.id);
        } else if (e.metaKey || e.ctrlKey) toggleFixture(f.id);
        else selectFixtures([f.id]);
        renderFixtureList(); renderEditor();
      },
    }, h('span', {}, ICON[f.type]), h('span', {}, f.name),
    h('span', { class: 'addr', title: p?.conflict ? 'Address overlaps another fixture!' : 'Universe.Address' }, f.type === 'screen' ? 'HDMI' : (p?.conflict ? '⚠ ' : '') + addrText(p))));
  }
}

function renderUniverseSummary() {
  const el = $('#universeSummary');
  const us = patchInfo.universes;
  if (!us.length) { el.textContent = 'None'; return; }
  const conflicts = show.fixtures.filter((f) => patchInfo.patch.get(f.id)?.conflict);
  const { routes } = outputRoutes();
  const sacnU = us.filter((u) => routes[u]?.sacn), artU = us.filter((u) => routes[u]?.artnet);
  const bothU = us.filter((u) => routes[u]?.sacn && routes[u]?.artnet);
  el.replaceChildren(...[
    h('div', {}, `${us.length} universe${us.length > 1 ? 's' : ''}: ${compactRanges(us)}`),
    artU.length ? h('div', {}, `sACN: ${sacnU.length ? compactRanges(sacnU) : 'none'} · Art-Net: ${compactRanges(artU)}`) : null,
    artU.length ? h('div', { class: 'hint' }, `Art-Net addresses: ${artU.slice(0, 6).map((u) => `U${u} → ${artnetAddress(u)}`).join(', ')}${artU.length > 6 ? '…' : ''}`) : null,
    bothU.length ? h('div', { class: 'hint' }, `Universe ${compactRanges(bothU)} goes out on both sACN and Art-Net (it has fixtures of both kinds).`) : null,
    conflicts.length ? h('div', { class: 'error' }, `⚠ Overlapping addresses: ${conflicts.map((f) => f.name).join(', ')}`) : null,
    h('div', {}, 'Running LightKey on the same network? Keep its universes different from these.')].filter(Boolean));
}
function renderArtnetList() {
  const el = $('#artnetList');
  if (!el) return;
  const { routes, artnetDest } = outputRoutes();
  const us = Object.keys(routes).map(Number).filter((u) => routes[u].artnet).sort((a, b) => a - b);
  if (!us.length) { el.textContent = 'No fixtures are set to Art-Net yet.'; return; }
  el.replaceChildren(h('b', {}, 'Sending as Art-Net:'), h('br'),
    ...us.map((u) => h('div', {}, `Universe ${u} → Art-Net ${artnetAddress(u)} (${u - (show.settings.artnet.offset === 0 ? 0 : 1)})`
      + (artnetDest[u] ? ` → ${artnetDest[u]}` : ' → broadcast'))));
  const b = $('#artnetBroadcastInfo');
  if (b) b.textContent = serverStatus.artnetBroadcast ? ` (currently ${serverStatus.artnetBroadcast})` : '';
}
function compactRanges(nums) {
  const out = []; let s = nums[0], p = nums[0];
  for (const n of nums.slice(1).concat([Infinity])) {
    if (n === p + 1) { p = n; continue; }
    out.push(s === p ? `${s}` : `${s}–${p}`); s = p = n;
  }
  return out.join(', ');
}

function updatePatchHint() {
  const el = document.getElementById('patchHint');
  const f = selected();
  if (!el || !f) return;
  const p = patchInfo.patch.get(f.id);
  el.className = 'full hint' + (p?.conflict ? ' error' : '');
  el.textContent = p ? `Uses ${cellCount(f) * p.channelsPerCell} channels: ${addrText(p)}${p.conflict ? ' — ⚠ overlaps another fixture' : ''}` : '';
}

function renderEditor() {
  const box = $('#fixtureEditor');
  const f = selected();
  box.replaceChildren();
  if (mapSel.size > 1) { renderGroupEditor(box); return; }
  if (!f) { box.append(h('h3', {}, 'Fixture Settings'), h('p', { class: 'hint' }, 'Select a fixture to edit it.')); return; }
  const changed = (repatch) => { if (repatch) patchChanged(); else renderFixtureList(); save(); updateStatus(); };
  const num = (label, key, opts = {}, repatch = true) => h('label', {}, label, h('input', {
    type: 'number', min: opts.min, max: opts.max, step: opts.step || 1, value: f[key] ?? opts.def ?? '',
    oninput: (e) => { const v = Number(e.target.value); if (!Number.isNaN(v) && e.target.value !== '') { f[key] = v; changed(repatch); } },
  }));
  const sel = (label, key, options, repatch = false, onAfter) => h('label', {}, label, h('select', {
    onchange: (e) => { f[key] = e.target.value; changed(repatch); onAfter && onAfter(); },
  }, options.map(([v, l]) => h('option', { value: v, selected: (f[key] ?? options[0][0]) === v }, l))));

  const grid = h('div', { class: 'editor-grid' },
    h('label', { class: 'full' }, 'Name', h('input', { value: f.name, oninput: (e) => { f.name = e.target.value; changed(false); } })));

  if (f.type === 'bar') grid.append(num('Pixels', 'pixels', { min: 1, max: 2000 }));
  if (f.type === 'matrix') {
    grid.append(num('Pixels across', 'cols', { min: 1, max: 512 }), num('Pixels down', 'rows', { min: 1, max: 512 }));
    grid.append(sel('Wiring', 'wiring', [['rows-snake', 'Rows, zig-zag'], ['rows', 'Rows, same direction'], ['cols-snake', 'Columns, zig-zag'], ['cols', 'Columns, same direction']]));
    grid.append(sel('First pixel', 'start', [['tl', 'Top left'], ['tr', 'Top right'], ['bl', 'Bottom left'], ['br', 'Bottom right']]));
  }
  if (f.type === 'light') {
    grid.append(h('label', { class: 'full' }, 'Color sample size', h('input', { type: 'range', min: 0.005, max: 0.25, step: 0.005, value: f.size ?? 0.04, oninput: (e) => { f.size = Number(e.target.value); } })));
  }

  if (f.type !== 'screen') {
    // profile + channels
    const kindForProfiles = f.type === 'matrix' ? 'bar' : f.type;
    const profiles = allProfiles().filter((p) => p.kind === kindForProfiles || (f.type === 'matrix' && p.kind === 'matrix'));
    const chanInput = h('input', { value: f.channels, title: 'Channel layout. Letters R G B W A UV D I, 0 = off, numbers = fixed value', onchange: (e) => { f.channels = e.target.value; f.profile = null; changed(true); renderEditor(); } });
    const match = profiles.find((p) => p.id === f.profile) || profiles.find((p) => p.channels.replace(/\s/g, '') === String(f.channels).replace(/\s/g, ''));
    const profSel = h('select', {
      onchange: async (e) => {
        if (e.target.value === '__new') { const p = await profileBuilder({ kind: kindForProfiles }); if (p) { f.profile = p.id; f.channels = p.channels; changed(true); } renderEditor(); return; }
        if (e.target.value === '__custom') return;
        const p = profileById(e.target.value); f.profile = p.id; f.channels = p.channels; changed(true); renderEditor();
      },
    }, profiles.map((p) => h('option', { value: p.id, selected: match?.id === p.id }, p.name + (p.custom ? ' ★' : ''))),
    h('option', { value: '__custom', selected: !match }, 'Custom layout (below)'),
    h('option', { value: '__new' }, '＋ Build a custom profile…'));
    grid.append(h('label', { class: 'full' }, 'Profile', profSel));
    grid.append(h('label', { class: 'full' }, f.type === 'light' ? 'Channel layout' : 'Colour order (per pixel)', chanInput));
    grid.append(num('Universe', 'universe', { min: 1, max: 63999 }), num('Start address', 'address', { min: 1, max: 512 }));
    grid.append(h('div', { class: 'full hint', id: 'patchHint' }));

    // which picture it follows
    grid.append(h('label', { class: 'full' }, 'Follows', h('select', {
      onchange: (e) => { f.source = e.target.value; save(); },
    }, h('option', { value: 'all', selected: !f.source || f.source === 'all' }, 'All layers (the full picture)'),
    [...show.layers].reverse().map((l) => h('option', { value: l.id, selected: f.source === l.id }, `Layer ${layerNumber(l)}: ${l.name}`)))));

    // what it shows
    const colorInput = h('input', { type: 'color', value: f.color || '#ffffff', oninput: (e) => { f.color = e.target.value; save(); } });
    const colorWrap = h('label', { style: f.mode === 'color' ? '' : 'display:none' }, 'Colour', colorInput);
    grid.append(sel('Shows', 'mode', [['video', 'The video (pixel-mapped)'], ['color', 'A fixed colour']], false, () => { colorWrap.style.display = f.mode === 'color' ? '' : 'none'; }), colorWrap);
    if (f.mode !== 'color') grid.append(h('span', {}));

    grid.append(h('label', { class: 'full' }, 'Brightness', h('input', { type: 'range', min: 0, max: 100, value: f.brightness ?? 100, oninput: (e) => { f.brightness = Number(e.target.value); save(); } })));
    const gammaSel = h('select', { onchange: (e) => { f.gamma = Number(e.target.value); save(); } },
      [['1', 'Linear (normal)'], ['1.8', 'Punchy (gamma 1.8)'], ['2.2', 'Pixel LEDs (gamma 2.2)']].map(([v, l]) => h('option', { value: v }, l)));
    gammaSel.value = String(f.gamma ?? 1);
    grid.append(h('label', {}, 'Color response', gammaSel));
    grid.append(sel('Send with', 'protocol', PROTOCOLS, true));
    grid.append(h('label', {}, 'Controller IP (optional)', h('input', {
      value: f.ip || '', placeholder: protocolOf(f) === 'sacn' ? 'uses Settings' : 'e.g. the processor\'s IP',
      onchange: (e) => { f.ip = e.target.value.trim(); changed(true); },
    })));
  }

  // stage placement for the visualizer
  if (f.place) {
    grid.append(h('div', { class: 'full hint' }, 'Placed on the stage. Its position and pointing are set in 🎭 Stage View. ',
      h('button', { type: 'button', onclick: () => { setTab('stage'); designer.selectFixture(f.id); } }, 'Show on stage')));
  } else {
    grid.append(num('Distance from back wall (m)', 'z', { min: 0, max: 30, step: 0.1, def: 0.3 }, false));
    if (f.type === 'light') grid.append(sel('Pointing', 'aim', Object.entries(AIM_LABELS)));
  }
  if (f.type !== 'screen') grid.append(h('label', { class: 'check full' }, h('input', { type: 'checkbox', checked: f.enabled !== false, onchange: (e) => { f.enabled = e.target.checked; changed(false); } }), 'Output enabled'));

  const p = patchInfo.patch.get(f.id);
  const actions = h('div', { class: 'row' },
    f.type !== 'screen' ? h('button', { title: 'Light this fixture up full white for 3 seconds', onclick: () => { identify.set(f.id, Date.now() + 3000); } }, '💡 Identify') : null,
    f.type === 'bar' ? h('button', { title: 'Swap which end is pixel 1', onclick: () => {
      [f.x1, f.y1, f.x2, f.y2] = [f.x2, f.y2, f.x1, f.y1];
      if (f.place) { const q = f.place; [q.x1, q.y1, q.z1, q.x2, q.y2, q.z2] = [q.x2, q.y2, q.z2, q.x1, q.y1, q.z1]; }
      save();
    } }, '⇅ Flip Direction') : null,
    h('button', {
      onclick: () => {
        const copy = { ...structuredClone(f), id: uid(), name: nameFor(f.name.replace(/\s*\d+$/, '')) };
        if (f.type !== 'screen') {
          const nx = nextFreeAddress(p?.channelsPerCell || 3);
          Object.assign(copy, f.type === 'matrix' ? { universe: nx.a === 1 ? nx.u : nx.u + 1, address: 1 } : { universe: nx.u, address: nx.a });
        }
        if (copy.type === 'bar') { copy.x1 = clamp01(copy.x1 + 0.05); copy.x2 = clamp01(copy.x2 + 0.05); }
        else copy.x = clamp01(copy.x + 0.05);
        addFixture(copy);
      },
    }, '⧉ Duplicate'),
    h('button', { class: 'danger', onclick: () => removeFixture(f) }, '🗑 Remove'));
  updatePatchHintLater();
  box.append(h('h3', {}, 'Fixture Settings'), grid, actions,
    f.type === 'bar' ? h('p', { class: 'hint' }, 'The green handle is pixel 1 (where the data cable plugs in).') : null,
    f.type === 'screen' ? h('p', { class: 'hint' }, 'A video screen shows the part of the picture it covers. Drag its corner to size it. Send the real picture to the wall with the Output Window.') : null);
}
function updatePatchHintLater() { setTimeout(updatePatchHint, 0); }
function removeFixture(f) {
  if (!confirm(`Remove ${f.name}?`)) return;
  show.fixtures = show.fixtures.filter((x) => x !== f); selectFixtures([]);
  patchChanged(); renderEditor(); save(); updateStatus();
}

// ---- map canvas mouse interaction
const mapCanvas = $('#mapCanvas');
let drag = null;
function norm(e) {
  const r = mapCanvas.getBoundingClientRect();
  return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height, pxW: r.width, pxH: r.height };
}
function hitTest(m) {
  const near = (x, y, px = 10) => Math.hypot((m.x - x) * m.pxW, (m.y - y) * m.pxH) <= px;
  const order = [...show.fixtures].sort((a, b) => mapSel.has(a.id) - mapSel.has(b.id)).reverse();
  for (const f of order) {
    if (f.type === 'bar') {
      if (near(f.x1, f.y1)) return { f, part: 'p1' };
      if (near(f.x2, f.y2)) return { f, part: 'p2' };
    } else if (f.type === 'matrix' || f.type === 'screen') {
      if (near(f.x + f.w, f.y + f.h)) return { f, part: 'corner' };
    } else if (near(f.x + (f.size ?? 0.04), f.y)) return { f, part: 'radius' };
  }
  for (const f of order) {
    if (f.type === 'bar') {
      const ax = f.x1 * m.pxW, ay = f.y1 * m.pxH, bx = f.x2 * m.pxW, by = f.y2 * m.pxH, px = m.x * m.pxW, py = m.y * m.pxH;
      const L = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
      const t = Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / L));
      if (Math.hypot(px - (ax + t * (bx - ax)), py - (ay + t * (by - ay))) < 10) return { f, part: 'body' };
    } else if (f.type === 'matrix' || f.type === 'screen') {
      if (m.x >= f.x && m.x <= f.x + f.w && m.y >= f.y && m.y <= f.y + f.h) return { f, part: 'body' };
    } else {
      const r = Math.max((f.size ?? 0.04) * m.pxW, 10);
      if (Math.hypot((m.x - f.x) * m.pxW, (m.y - f.y) * m.pxH) <= r) return { f, part: 'body' };
    }
  }
  return null;
}
// ---- moving several fixtures
// Box (0..1) a fixture covers on the map.
function fixtureBox(f) {
  if (f.type === 'bar') return { x0: Math.min(f.x1, f.x2), y0: Math.min(f.y1, f.y2), x1: Math.max(f.x1, f.x2), y1: Math.max(f.y1, f.y2) };
  if (f.type === 'matrix' || f.type === 'screen') return { x0: f.x, y0: f.y, x1: f.x + f.w, y1: f.y + f.h };
  return { x0: f.x, y0: f.y, x1: f.x, y1: f.y };
}
function groupBox(list) {
  const bs = list.map(fixtureBox);
  return { x0: Math.min(...bs.map((b) => b.x0)), y0: Math.min(...bs.map((b) => b.y0)), x1: Math.max(...bs.map((b) => b.x1)), y1: Math.max(...bs.map((b) => b.y1)) };
}
function shiftFixture(f, dx, dy) {
  if (f.type === 'bar') { f.x1 += dx; f.x2 += dx; f.y1 += dy; f.y2 += dy; }
  else { f.x += dx; f.y += dy; }
}
// Move fixtures together, keeping the whole group on the picture.
function moveFixtures(list, dx, dy) {
  if (!list.length) return;
  const g = groupBox(list);
  dx = Math.max(-g.x0, Math.min(1 - g.x1, dx)); dy = Math.max(-g.y0, Math.min(1 - g.y1, dy));
  for (const f of list) shiftFixture(f, dx, dy);
}
const round4 = (v) => Math.round(v * 10000) / 10000;
function tidy(f) { for (const k of ['x', 'y', 'x1', 'y1', 'x2', 'y2']) if (typeof f[k] === 'number') f[k] = round4(f[k]); }

// Align or spread the selected fixtures. how: left, hcenter, right, top, vcenter, bottom, hspread, vspread
function arrangeFixtures(how) {
  const list = selectedFixtures();
  if (list.length < 2) return;
  const g = groupBox(list);
  if (how === 'hspread' || how === 'vspread') {
    const hz = how === 'hspread';
    const c = (f) => { const b = fixtureBox(f); return hz ? (b.x0 + b.x1) / 2 : (b.y0 + b.y1) / 2; };
    const sorted = [...list].sort((a, b) => c(a) - c(b));
    const first = c(sorted[0]), last = c(sorted[sorted.length - 1]), step = (last - first) / (sorted.length - 1);
    sorted.forEach((f, i) => { const d = first + step * i - c(f); shiftFixture(f, hz ? d : 0, hz ? 0 : d); });
  } else {
    for (const f of list) {
      const b = fixtureBox(f);
      const d = {
        left: [g.x0 - b.x0, 0], right: [g.x1 - b.x1, 0], hcenter: [(g.x0 + g.x1) / 2 - (b.x0 + b.x1) / 2, 0],
        top: [0, g.y0 - b.y0], bottom: [0, g.y1 - b.y1], vcenter: [0, (g.y0 + g.y1) / 2 - (b.y0 + b.y1) / 2],
      }[how];
      shiftFixture(f, d[0], d[1]);
    }
  }
  list.forEach(tidy);
  save();
}

// Settings panel when several fixtures are selected.
function renderGroupEditor(box) {
  const list = selectedFixtures();
  const lights = list.filter((f) => f.type !== 'screen');
  const changed = (repatch) => { if (repatch) patchChanged(); else renderFixtureList(); save(); updateStatus(); };
  const same = (key, def) => { const v = new Set(list.map((f) => f[key] ?? def)); return v.size === 1 ? [...v][0] : null; };
  const bulkSelect = (label, key, options, def, repatch, targets = list) => {
    const cur = same(key, def);
    return h('label', {}, label, h('select', { onchange: (e) => { for (const f of targets) f[key] = e.target.value; changed(repatch); } },
      cur === null ? h('option', { value: '', selected: true, disabled: true }, '(mixed)') : null,
      options.map(([v, l]) => h('option', { value: v, selected: cur === v }, l))));
  };
  const btn = (label, title, fn) => h('button', { title, onclick: fn }, label);
  const grid = h('div', { class: 'editor-grid' },
    h('div', { class: 'full' }, bulkSelect('Follows', 'source', [['all', 'All layers (the full picture)'], ...[...show.layers].reverse().map((l) => [l.id, `Layer ${layerNumber(l)}: ${l.name}`])], 'all', false)),
    lights.length ? bulkSelect('Send with', 'protocol', PROTOCOLS, 'sacn', true, lights) : null,
    lights.length ? h('label', {}, 'Brightness', h('input', { type: 'range', min: 0, max: 100, value: same('brightness', 100) ?? 100,
      oninput: (e) => { for (const f of lights) f.brightness = Number(e.target.value); save(); } })) : null,
    lights.length ? h('label', { class: 'check full' }, h('input', { type: 'checkbox', checked: lights.every((f) => f.enabled !== false),
      onchange: (e) => { for (const f of lights) f.enabled = e.target.checked; changed(false); } }), 'Output enabled') : null);
  box.append(
    h('h3', {}, `${list.length} fixtures selected`),
    h('p', { class: 'hint' }, 'Drag any of them on the map to move them all. Arrow keys nudge (Shift = bigger steps).'),
    h('div', { class: 'align-tools' },
      h('span', { class: 'hint' }, 'Align'),
      btn('⇤', 'Line up left edges', () => arrangeFixtures('left')),
      btn('↔', 'Centre horizontally', () => arrangeFixtures('hcenter')),
      btn('⇥', 'Line up right edges', () => arrangeFixtures('right')),
      btn('⤒', 'Line up top edges', () => arrangeFixtures('top')),
      btn('↕', 'Centre vertically', () => arrangeFixtures('vcenter')),
      btn('⤓', 'Line up bottom edges', () => arrangeFixtures('bottom'))),
    h('div', { class: 'align-tools' },
      h('span', { class: 'hint' }, 'Spread'),
      btn('⟷ Evenly across', 'Same gap between each, left to right', () => arrangeFixtures('hspread')),
      btn('↕ Evenly down', 'Same gap between each, top to bottom', () => arrangeFixtures('vspread'))),
    grid,
    h('div', { class: 'row' },
      list.some((f) => f.type === 'bar') ? btn('⇅ Flip Direction', 'Swap which end is pixel 1 on every selected bar', () => {
        for (const f of list.filter((x) => x.type === 'bar')) {
          [f.x1, f.y1, f.x2, f.y2] = [f.x2, f.y2, f.x1, f.y1];
          if (f.place) { const q = f.place; [q.x1, q.y1, q.z1, q.x2, q.y2, q.z2] = [q.x2, q.y2, q.z2, q.x1, q.y1, q.z1]; }
        }
        save();
      }) : null,
      lights.length ? btn('💡 Identify', 'Light them up full white for 3 seconds', () => { for (const f of lights) identify.set(f.id, Date.now() + 3000); }) : null,
      h('button', { class: 'danger', onclick: () => removeFixtures(list) }, `🗑 Remove ${list.length}`)),
    h('p', { class: 'hint' }, 'Shift-drag on empty space adds to the selection. ⌘/Ctrl-click adds or removes one. ⌘/Ctrl+A selects all.'));
}
function removeFixtures(list) {
  if (!list.length) return;
  if (!confirm(list.length === 1 ? `Remove ${list[0].name}?` : `Remove ${list.length} fixtures?`)) return;
  const gone = new Set(list.map((f) => f.id));
  show.fixtures = show.fixtures.filter((x) => !gone.has(x.id)); selectFixtures([]);
  patchChanged(); renderEditor(); save(); updateStatus();
}

let marquee = null;
function selectionChangedOnMap() { renderFixtureList(); renderEditor(); }
mapCanvas.addEventListener('pointerdown', (e) => {
  const m = norm(e);
  const hit = hitTest(m);
  const additive = e.metaKey || e.ctrlKey;
  mapCanvas.setPointerCapture(e.pointerId);
  if (!hit) {
    // empty space: drag a box to select (Shift or ⌘ adds to what's selected)
    marquee = { a: m, b: m, keep: e.shiftKey || additive ? [...mapSel] : [] };
    if (!marquee.keep.length && mapSel.size) { selectFixtures([]); selectionChangedOnMap(); }
    return;
  }
  if (additive) {
    toggleFixture(hit.f.id); selectionChangedOnMap();
    if (!mapSel.has(hit.f.id)) return;   // just removed it: nothing to drag
  } else if (!mapSel.has(hit.f.id) || hit.part !== 'body') {
    selectFixtures([hit.f.id]); selectionChangedOnMap();
  } else if (selectedId !== hit.f.id) { selectedId = hit.f.id; }
  const group = hit.part === 'body' ? selectedFixtures() : [hit.f];
  drag = { ...hit, start: m, moved: false, origs: new Map(group.map((f) => [f.id, structuredClone(f)])), group };
});
mapCanvas.addEventListener('pointermove', (e) => {
  const m = norm(e);
  if (marquee) {
    marquee.b = m;
    const x0 = Math.min(marquee.a.x, m.x), x1 = Math.max(marquee.a.x, m.x), y0 = Math.min(marquee.a.y, m.y), y1 = Math.max(marquee.a.y, m.y);
    const inside = show.fixtures.filter((f) => { const b = fixtureBox(f), cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2; return cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1; }).map((f) => f.id);
    const ids = [...new Set([...marquee.keep, ...inside])];
    if (ids.length !== mapSel.size || ids.some((id) => !mapSel.has(id))) { selectFixtures(ids); selectionChangedOnMap(); }
    return;
  }
  if (!drag) { const hit = hitTest(m); mapCanvas.style.cursor = hit ? (hit.part === 'body' ? 'move' : 'crosshair') : 'default'; return; }
  const { f, part } = drag;
  const orig = drag.origs.get(f.id);
  let dx = m.x - drag.start.x, dy = m.y - drag.start.y;
  if (Math.hypot(dx * m.pxW, dy * m.pxH) > 2) drag.moved = true;
  const snap = (v) => (e.shiftKey ? v : Math.round(v * 200) / 200); // snap to 0.5% grid unless Shift held
  if (part === 'body') {
    // put everyone back where they started, then move the group as one
    for (const g of drag.group) Object.assign(g, structuredClone(drag.origs.get(g.id)));
    const ref = fixtureBox(f);
    const sx = snap(ref.x0 + dx) - ref.x0, sy = snap(ref.y0 + dy) - ref.y0;
    moveFixtures(drag.group, sx, sy);
    drag.group.forEach(tidy);
  } else if (part === 'p1') { f.x1 = snap(clamp01(m.x)); f.y1 = snap(clamp01(m.y)); }
  else if (part === 'p2') { f.x2 = snap(clamp01(m.x)); f.y2 = snap(clamp01(m.y)); }
  else if (part === 'corner') { f.w = snap(Math.max(0.01, Math.min(1 - f.x, m.x - f.x))); f.h = snap(Math.max(0.01, Math.min(1 - f.y, m.y - f.y))); }
  else if (part === 'radius') { f.size = Math.max(0.005, Math.min(0.25, Math.hypot(m.x - orig.x, (m.y - orig.y) * m.pxH / m.pxW))); }
});
mapCanvas.addEventListener('pointerup', (e) => {
  if (marquee) { marquee = null; return; }
  if (!drag) return;
  // a plain click (no drag) on one of several selected fixtures picks just that one
  if (!drag.moved && drag.part === 'body' && mapSel.size > 1 && !(e.metaKey || e.ctrlKey || e.shiftKey)) { selectFixtures([drag.f.id]); selectionChangedOnMap(); }
  if (drag.moved) save();
  drag = null;
});

// Arrow keys nudge the selected fixtures on the map.
function nudgeSelected(dx, dy) {
  const list = selectedFixtures();
  if (!list.length) return false;
  moveFixtures(list, dx, dy); list.forEach(tidy); save();
  return true;
}

// ================================================================ SETTINGS TAB
function bindSettings() {
  const s = show.settings, sc = s.sacn;
  const mode = $('#sacnMode'), uni = $('#sacnUnicast');
  mode.value = sc.mode; uni.value = sc.unicastIp || '';
  $('#unicastRow').style.display = sc.mode === 'unicast' ? '' : 'none';
  $('#sacnSource').value = sc.sourceName; $('#sacnPriority').value = sc.priority;
  $('#fps').value = String(s.fps); $('#resolution').value = s.resolution;
  const commit = () => { sendConfig(); save(); };
  mode.onchange = () => { sc.mode = mode.value; $('#unicastRow').style.display = sc.mode === 'unicast' ? '' : 'none'; commit(); };
  uni.onchange = () => { sc.unicastIp = uni.value.trim(); commit(); };
  $('#sacnSource').onchange = (e) => { sc.sourceName = e.target.value || 'EZ Media Server'; commit(); };
  $('#sacnPriority').onchange = (e) => { sc.priority = Math.max(0, Math.min(200, Number(e.target.value) || 100)); commit(); };
  $('#sacnInterface').onchange = (e) => { sc.interfaceIp = e.target.value; commit(); };
  const an = s.artnet;
  $('#artnetOffset').value = String(an.offset === 0 ? 0 : 1);
  $('#artnetBroadcast').value = an.broadcast || '';
  $('#artnetOffset').onchange = (e) => { an.offset = Number(e.target.value); commit(); renderUniverseSummary(); renderArtnetList(); };
  $('#artnetBroadcast').onchange = (e) => { an.broadcast = e.target.value.trim(); commit(); };
  $('#fps').onchange = (e) => { s.fps = Number(e.target.value); setFps(); save(); };
  $('#resolution').onchange = (e) => { s.resolution = e.target.value; applyResolution(); save(); };
  $('#outputDisplay').onchange = (e) => { s.outputDisplay = e.target.value; save(); };
  $('#haze').value = s.haze ?? 60;
  $('#lightDelay').value = s.lightDelay || 0;
  $('#lightDelay').onchange = (e) => { s.lightDelay = Math.max(0, Math.min(1000, Math.round(Number(e.target.value) || 0))); e.target.value = s.lightDelay; save(); };
  const o = s.osc;
  $('#oscEnabled').checked = !!o.enabled;
  $('#oscPort').value = o.port || 7000;
  $('#oscEnabled').onchange = (e) => { o.enabled = e.target.checked; commit(); updateOscStatus(); };
  $('#oscPort').onchange = (e) => { o.port = Math.max(1024, Math.min(65535, Math.round(Number(e.target.value) || 7000))); e.target.value = o.port; commit(); updateOscStatus(); };
  renderOscTable();
}
async function loadDisplays() {
  if (!window.ezNative) return;
  $('#appOnly').style.display = '';
  const sel = $('#outputDisplay');
  const list = await window.ezNative.getDisplays();
  sel.replaceChildren(h('option', { value: '' }, 'Automatic (first external screen)'), ...list.map((d) => h('option', { value: String(d.id) }, d.label)));
  sel.value = show.settings.outputDisplay || '';
  const folders = await window.ezNative.getFolders();
  $('#folderInfo').textContent = `Media: ${folders.media}`;
}
// ---------- Updates ----------
async function fetchUpdate(force) {
  const r = await fetch('/api/update' + (force ? '?force=1' : ''));
  return r.json();
}
function showUpdateBadge(info) {
  const b = $('#updateBadge');
  b.style.display = info?.newer ? '' : 'none';
  if (info?.newer) b.title = `Version ${info.latest} is available (you have ${info.current})`;
}
async function checkForUpdates() {
  const out = $('#updateInfo');
  const btn = $('#btnCheckUpdates');
  btn.disabled = true; out.textContent = 'Checking…';
  let info;
  try { info = await fetchUpdate(true); } catch (e) { info = { error: 'Could not reach the server' }; }
  btn.disabled = false;
  if (info.current) $('#appVersion').textContent = info.current;
  showUpdateBadge(info);
  if (info.error) {
    out.textContent = `Couldn't check for updates: ${info.error}. Check the internet connection and try again.`;
    toast('Could not check for updates', 4000);
    return;
  }
  if (!info.newer) {
    out.textContent = `You're up to date (version ${info.current}).`;
    await openDialog('Check for Updates', h('p', {}, `You're up to date. Version ${info.current} is the newest release.`), [{ label: 'OK', value: true, class: 'primary' }]);
    return;
  }
  out.textContent = `Version ${info.latest} is available (you have ${info.current}).`;
  const body = h('div', {},
    h('p', {}, h('b', {}, `Version ${info.latest} is available.`), ` You have ${info.current}.`),
    h('p', { class: 'hint' }, 'Download the .dmg, quit EZ Media Server, then drag the new app into Applications and choose Replace. Your show, fixtures and media are kept.'),
    info.notes ? h('div', { class: 'release-notes' }, info.notes) : null);
  const go = await openDialog('Update Available', body, [{ label: 'Later', value: false }, { label: '⬇ Download Update', value: true, class: 'primary' }]);
  if (go) window.open(info.download, '_blank');
}
$('#btnCheckUpdates').onclick = () => checkForUpdates();
$('#updateBadge').onclick = () => { setTab('settings'); checkForUpdates(); };
window.ezNative?.onCheckForUpdates?.(() => { setTab('settings'); checkForUpdates(); });
async function quietUpdateCheck() {
  try {
    const info = await fetchUpdate(false);
    if (info.current) $('#appVersion').textContent = info.current;
    showUpdateBadge(info);
  } catch (e) { /* offline is fine */ }
}

$('#btnMediaFolder').onclick = () => window.ezNative?.openFolder('media');
$('#btnShowFolder').onclick = () => window.ezNative?.openFolder('show');
async function loadInterfaces() {
  const sel = $('#sacnInterface');
  try {
    const list = await (await fetch('/api/interfaces')).json();
    sel.replaceChildren(h('option', { value: '' }, 'Automatic (computer decides)'),
      ...list.filter((i) => !i.internal).map((i) => h('option', { value: i.address }, `${i.name} – ${i.address}`)));
    sel.value = show.settings.sacn.interfaceIp || '';
    if (sel.value !== (show.settings.sacn.interfaceIp || '')) {
      sel.append(h('option', { value: show.settings.sacn.interfaceIp }, `${show.settings.sacn.interfaceIp} (not found)`));
      sel.value = show.settings.sacn.interfaceIp;
    }
  } catch (e) { /* server down */ }
}
$('#btnExport').onclick = () => {
  const name = project?.name || `ez-show-${new Date().toISOString().slice(0, 10)}`;
  const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(show, null, 2)], { type: 'application/json' })), download: `${name}.json` });
  a.click();
};
$('#importFile').onchange = async (e) => {
  const file = e.target.files[0]; if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data.clips || !data.fixtures) throw new Error('not an EZ Media Server show file');
    await flushSave();
    setProject(await postJson('/api/project/new'));
    loadShow(data); save();
    toast('Show imported');
    await cmdSaveAs(file.name.replace(/\.json$/i, ''));
  } catch (err) { toast('Import failed: ' + err.message, 4000); }
  e.target.value = '';
};

// ================================================================ SHOW FILES (save, save as, open, backups)
async function postJson(url, args = {}) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || 'Something went wrong'), { code: j.code });
  return j;
}
function whenText(ms) {
  if (!ms) return '';
  const d = new Date(ms), today = new Date().toDateString() === d.toDateString();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return today ? time : `${d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' })} ${time}`;
}
function setProjectState(text) { const el = $('#projectState'); if (el) el.textContent = text; }
function setProject(p) {
  project = p;
  const name = p.name || 'Untitled';
  const unsaved = p.name && p.dirty;
  $('#projectName').textContent = name;
  setProjectState(!p.name ? 'Not saved yet' : p.dirty ? '● Unsaved changes' : `${p.autosave ? 'Auto-saved' : 'Saved'} ${whenText(p.savedAt)}`);
  $('#projectChip').classList.toggle('dirty', !p.name || !!p.dirty);
  $('#projectChip').title = `${name} – click for Save, Save As, Open and Backups`;
  document.title = `${name}${unsaved ? ' •' : ''} – EZ Media Server`;
  $('#autosave').checked = !!p.autosave;
  $('#backupMinutes').value = String(p.backupMinutes);
  $('#showFileName').textContent = name;
  $('#showFileState').textContent = !p.name ? 'not saved yet – use Save As to name it'
    : p.dirty ? 'unsaved changes' : `saved ${whenText(p.savedAt)}`;
  $('#lastBackup').textContent = p.backedUpAt ? `Last backup: ${whenText(p.backedUpAt)}` : 'No backup yet';
}

async function cmdSave() {
  if (!project?.name) return cmdSaveAs();
  await flushSave();
  try { setProject(await postJson('/api/project/save')); toast(`Saved “${project.name}”`); }
  catch (e) { toast('Save failed: ' + e.message, 4000); }
}
async function cmdSaveAs(suggested) {
  const name = await promptText('Save Show As', 'Show name (e.g. Sunday Service, Christmas 2026)', typeof suggested === 'string' ? suggested : project?.name || '');
  if (!name) return;
  await flushSave();
  try {
    const taken = (await (await fetch('/api/projects')).json()).some((s) => s.name.toLowerCase() === name.toLowerCase());
    const same = project?.name && project.name.toLowerCase() === name.toLowerCase();
    if (taken && !same && !confirm(`A show called "${name}" already exists. Replace it with this one?`)) return;
    setProject(await postJson('/api/project/save', { name, overwrite: true }));
    toast(`Saved as “${project.name}”`);
  } catch (e) { toast('Save failed: ' + e.message, 4000); }
}
async function cmdOpen() {
  let list = [];
  try { list = await (await fetch('/api/projects')).json(); } catch (e) { return toast('Could not reach the server'); }
  const unsaved = !project?.name || project.dirty;
  const body = h('div', { class: 'file-list' },
    unsaved ? h('p', { class: 'hint' }, `“${project?.name || 'Untitled'}” has unsaved changes. If you open another show they are kept in Backups.`) : null,
    list.length ? list.map((s) => h('div', { class: 'file-row' + (s.name === project?.name ? ' current' : '') },
      h('span', { class: 'file-name' }, s.name, s.name === project?.name ? h('small', {}, ' (open now)') : null),
      h('span', { class: 'file-when' }, whenText(s.modified)),
      h('button', { class: 'primary', onclick: () => openShow(s.name) }, 'Open')))
      : h('p', { class: 'hint' }, 'No saved shows yet. Use Save As to save this one.'));
  const buttons = [{ label: 'Close', value: null }];
  if (window.ezNative?.isApp) buttons.unshift({ label: '📂 Shows folder', value: 'folder' });
  if (await openDialog('Open Show', body, buttons) === 'folder') window.ezNative.openFolder('shows');
}
async function openShow(name) {
  await flushSave();
  try {
    const r = await postJson('/api/project/open', { name });
    closeDialog();
    baselineNext = true;
    loadShow(r.show);
    setProject(r.status);
    toast(`Opened “${name}”`);
  } catch (e) { toast('Open failed: ' + e.message, 4000); }
}
async function cmdNew() {
  const unsaved = !project?.name || project.dirty;
  if (!confirm(`Start a new, empty show?${unsaved ? ' Unsaved changes are kept in Backups.' : ''} Media files stay on disk.`)) return;
  await flushSave();
  try {
    setProject(await postJson('/api/project/new'));
    loadShow(defaultShow()); save();
    toast('New show started – use Save As to name it');
  } catch (e) { toast(e.message, 4000); }
}
async function cmdBackups() {
  let list = [];
  try { list = await (await fetch('/api/backups')).json(); } catch (e) { return toast('Could not reach the server'); }
  const mine = project?.name || 'Untitled';
  list.sort((a, b) => (b.show === mine) - (a.show === mine) || b.time - a.time);
  const every = project?.backupMinutes ? `A backup is made every ${project.backupMinutes} minutes while the show changes` : 'Timed backups are off (Settings → Show File)';
  const body = h('div', { class: 'file-list' },
    h('p', { class: 'hint' }, `${every}, and before opening another show or starting a new one. The newest 50 per show are kept. Restoring loads the backup; Save puts it back into its show.`),
    list.length ? list.slice(0, 150).map((b) => h('div', { class: 'file-row' + (b.show === mine ? ' current' : '') },
      h('span', { class: 'file-name' }, b.show),
      h('span', { class: 'file-when' }, whenText(b.time)),
      h('button', { onclick: () => restoreBackup(b) }, 'Restore')))
      : h('p', { class: 'hint' }, 'No backups yet.'));
  const buttons = [{ label: 'Back up now', value: 'now' }, { label: 'Close', value: null }];
  if (window.ezNative?.isApp) buttons.unshift({ label: '📂 Backups folder', value: 'folder' });
  const v = await openDialog('Backups', body, buttons);
  if (v === 'folder') window.ezNative.openFolder('backups');
  if (v === 'now') {
    await flushSave();
    try { const r = await postJson('/api/backups/now'); setProject(r.project); toast('Backup made'); } catch (e) { toast(e.message, 4000); }
  }
}
async function restoreBackup(b) {
  if (!confirm(`Load the backup of “${b.show}” from ${whenText(b.time)}? What is open now is backed up first.`)) return;
  await flushSave();
  try {
    const r = await postJson('/api/backups/restore', { show: b.show, file: b.file });
    closeDialog();
    baselineNext = true;
    loadShow(r.show);
    setProject(r.status);
    toast(r.status.name ? 'Backup loaded – Save to keep it in the show' : 'Backup loaded – use Save As to name it', 4000);
  } catch (e) { toast('Restore failed: ' + e.message, 4000); }
}
async function cmdFileMenu() {
  const p = project || {};
  const v = await openDialog(p.name || 'Untitled', h('div', {},
    h('p', { class: 'hint' }, !p.name ? 'This show has not been saved under a name yet.' : p.dirty ? 'This show has unsaved changes.' : `Saved ${whenText(p.savedAt)}.`,
      ` Auto save is ${p.autosave ? 'on' : 'off'}; backups ${p.backupMinutes ? `every ${p.backupMinutes} minutes` : 'are off'} (Settings → Show File).`)),
  [{ label: 'New', value: 'new' }, { label: 'Open…', value: 'open' }, { label: 'Backups…', value: 'backups' },
    { label: 'Save As…', value: 'saveAs' }, { label: 'Save', value: 'save', class: 'primary' }]);
  if (v) runFileCommand(v);
}
let lastFileCmd = { cmd: '', at: 0 };
function runFileCommand(cmd) {
  const now = performance.now();
  if (lastFileCmd.cmd === cmd && now - lastFileCmd.at < 400) return; // menu shortcut and page shortcut together
  lastFileCmd = { cmd, at: now };
  ({ save: cmdSave, saveAs: cmdSaveAs, open: cmdOpen, new: cmdNew, backups: cmdBackups })[cmd]?.();
}
window.ezNative?.onMenu?.((cmd) => { if (!dialogStack.length) runFileCommand(cmd); });
document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
  const k = e.key.toLowerCase();
  const cmd = k === 's' ? (e.shiftKey ? 'saveAs' : 'save') : k === 'o' && !e.shiftKey ? 'open' : null;
  if (!cmd) return;
  e.preventDefault();
  if (!dialogStack.length) runFileCommand(cmd);
}, true);
$('#projectChip').onclick = cmdFileMenu;
$('#btnSave').onclick = cmdSave;
$('#btnSaveAs').onclick = () => cmdSaveAs();
$('#btnOpenShow').onclick = cmdOpen;
$('#btnBackups').onclick = cmdBackups;
$('#btnNewShow').onclick = cmdNew;
$('#autosave').onchange = async (e) => {
  const autosave = e.target.checked; // read first: a save that finishes meanwhile redraws the checkbox
  await flushSave();
  try { setProject(await postJson('/api/project/options', { autosave })); toast(autosave ? 'Auto save on' : 'Auto save off – use Save (⌘S) to save changes'); }
  catch (err) { toast(err.message); }
};
$('#backupMinutes').onchange = async (e) => {
  const backupMinutes = Number(e.target.value);
  try { setProject(await postJson('/api/project/options', { backupMinutes })); } catch (err) { toast(err.message); }
};

// ================================================================ OUTPUT WINDOW
function attachOutput(win) {
  outputWin = win;
  if (!outputStream) outputStream = engine.outputCanvas.captureStream(30);
  try { win.attachStream(outputStream); } catch (e) { /* window still loading */ }
}
window.ezAttachOutput = attachOutput;
$('#btnOutput').onclick = () => {
  if (outputWin && !outputWin.closed) { outputWin.focus(); return; }
  outputWin = window.open('output.html?display=' + encodeURIComponent(show.settings.outputDisplay || ''), 'ezoutput', 'width=960,height=540');
  if (!outputWin) toast('Pop-up blocked – allow pop-ups for this page to open the output window.', 5000);
};


// ================================================================ sACN CONTROL INPUT (LightKey)
const controlIn = new ControlInput();
let controlSource = '';
function onControlDmx(m) {
  const c = show.settings.control;
  if (!c.enabled) return;
  engine.remote = true; // videos fired from here get the catch-up
  try { handleControlDmx(m, c); } finally { engine.remote = false; }
}
function handleControlDmx(m, c) {
  controlSource = m.source;
  controlIn.cues = !!c.cues;
  const actions = controlIn.process(m.data, c.address);
  let liveChanged = false;
  for (const a of actions) {
    if (a.type === 'master') { show.settings.master = a.value; if (a.value > 0 && show.settings.blackout) setBlackout(false); }
    else if (a.type === 'fade') show.settings.fade = a.value;
    else if (a.type === 'speed') show.settings.speed = a.value;
    else if (a.type === 'opacity') {
      const layer = show.layers[a.layer];
      if (!layer) continue;
      layer.opacity = a.value;
      syncEngineLayers();
      const el = document.querySelector(`[data-layer-op="${layer.id}"]`);
      if (el) { el.value = a.value; el.nextSibling.textContent = a.value + '%'; }
    } else if (a.type === 'cuelist') {
      const list = show.cuelists[a.number - 1];
      if (list && show.settings.cuelist !== list.id) { show.settings.cuelist = list.id; renderCuelist(); }
    } else if (a.type === 'cue') {
      const list = a.cuelist > 0 ? show.cuelists[a.cuelist - 1] : activeCuelist();
      if (list && list.cues[a.number - 1]) {
        if (show.settings.cuelist !== list.id) show.settings.cuelist = list.id;
        runCue(list, a.number - 1);
      }
    } else if (a.type === 'clip') {
      const layer = show.layers[a.layer];
      if (!layer) continue;
      if (a.number === 0) clearLayer(layer.id);
      else {
        const clip = clipsIn(layer.id)[a.number - 1];
        if (clip) engine.play(layer.id, clip, fadeFor(clip));
      }
      liveChanged = true;
    }
  }
  if (actions.some((a) => a.type === 'master' || a.type === 'fade' || a.type === 'speed')) refreshControlsUi();
  if (actions.length) ticker.postMessage('now'); // send the new look out right away, not on the next frame
  if (liveChanged) afterLiveChange();
  if (actions.length) save();
  if (currentTab === 'settings') renderControlMonitor();
}

// ================================================================ OSC CONTROL INPUT (AbleSet, Ableton, QLab, TouchOSC)
const OSC_COMMANDS = [
  ['/ez/cue/go', 'GO: run the next cue of the active cuelist'],
  ['/ez/cue/back', 'Back one cue'],
  ['/ez/cue 3', 'Run cue 3 of the active cuelist (also /ez/cue/3)'],
  ['/ez/cuelist/2/cue/5', 'Run cue 5 of cuelist 2 (also /ez/cuelist/2/cue 5)'],
  ['/ez/cuelist 2', 'Make cuelist 2 the active one'],
  ['/ez/layer/1/clip 3', 'Play clip 3 on layer 1; 0 fades the layer out (also /ez/layer/1/clip/3)'],
  ['/ez/layer/1/clear', 'Fade layer 1 out'],
  ['/ez/layer/1/next · /prev', 'Next / previous clip on layer 1'],
  ['/ez/layer/1/opacity 0.5', 'Layer 1 opacity (0–1 or 0–100)'],
  ['/ez/layer/1/bypass 1 · /solo 1', 'Bypass or solo layer 1 (0 = off)'],
  ['/ez/clip "Worship Wash"', 'Play the clip with this name'],
  ['/ez/master 0.8', 'Master intensity (0–1 or 0–100)'],
  ['/ez/fade 2', 'Fade time in seconds'],
  ['/ez/speed 1.5', 'Speed (1 = normal, or 10–300 %)'],
  ['/ez/blackout 1', 'Blackout on (0 = off, no value = toggle)'],
  ['/ez/fadeblack', 'Fade everything to black'],
  ['/ez/bpm 128', 'Set the show BPM'],
  ['/ez/tap · /ez/sync', 'Tap tempo · this moment is beat 1'],
  ['/ez/testcard 1', 'Test card on (0 = off)'],
];
function renderOscTable() {
  $('#oscTable').replaceChildren(
    h('thead', {}, h('tr', {}, h('th', {}, 'Send'), h('th', {}, 'Does'))),
    h('tbody', {}, OSC_COMMANDS.map(([a, d]) => h('tr', {}, h('td', {}, h('code', {}, a)), h('td', {}, d)))));
}
function updateOscStatus() {
  const o = show.settings.osc, st = serverStatus.osc || {};
  const badge = $('#oscStatus');
  badge.style.display = o.enabled ? '' : 'none';
  const recent = st.last && st.last.ago < 5000;
  badge.className = 'in-badge' + (o.enabled && st.listening ? ' ok' : '');
  badge.textContent = !o.enabled ? '' : st.error ? '⚠ OSC' : recent ? '⇄ OSC ●' : '⇄ OSC';
  badge.title = st.error || `Listening for OSC on UDP port ${o.port}`;
  const el = $('#oscState');
  if (!el) return;
  el.className = st.error ? 'error' : st.listening ? 'ok-text' : 'hint';
  el.textContent = !o.enabled ? 'Off' : st.error ? `⚠ ${st.error}`
    : st.listening ? `✓ Listening on UDP port ${o.port}${st.last ? ` · last: ${st.last.address} ${(st.last.args || []).join(' ')} from ${st.last.from}` : ' · nothing received yet'}` : 'Starting…';
}
// A value from 0–1 or 0–100 as a percentage.
const pctOf = (v) => { const n = Number(v); if (!Number.isFinite(n)) return null; return Math.round(Math.max(0, Math.min(100, n <= 1 ? n * 100 : n))); };
const intOf = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? n : null; };
function onOsc(m) {
  if (!show.settings.osc.enabled) return;
  engine.remote = true; // videos fired from here get the catch-up
  try { handleOsc(m); } finally { engine.remote = false; }
}
function handleOsc(m) {
  let path = String(m.address || '').toLowerCase().replace(/\/+$/, '');
  if (path.startsWith('/ez/') || path === '/ez') path = path.slice(3);
  const seg = path.split('/').filter(Boolean);
  const args = m.args || [];
  const a0 = args[0];
  // Buttons send 1 when pressed and 0 when let go: a trigger ignores the 0.
  const released = args.length === 1 && (a0 === 0 || a0 === false);
  const num = (i) => (seg[i] !== undefined && /^\d+$/.test(seg[i]) ? Number(seg[i]) : null);
  const layerAt = (n) => (n >= 1 ? show.layers[n - 1] : null);
  const onOff = (cur) => (args.length ? !(a0 === 0 || a0 === false || a0 === '0') : !cur);
  let live = false, settings = false;
  const runListCue = (list, n) => { if (list && list.cues[n - 1]) { show.settings.cuelist = list.id; runCue(list, n - 1); live = true; } };
  switch (seg[0]) {
    case 'go': if (!released) { cueGo(); live = true; } break;
    case 'back': if (!released) { cueBack(); live = true; } break;
    case 'cue': {
      if (seg[1] === 'go') { if (!released) { cueGo(); live = true; } }
      else if (seg[1] === 'back') { if (!released) { cueBack(); live = true; } }
      else if (num(1) != null) { if (!released) runListCue(activeCuelist(), num(1)); }
      else if (intOf(a0) > 0) runListCue(activeCuelist(), intOf(a0));
      break;
    }
    case 'cuelist': {
      const list = show.cuelists[(num(1) ?? intOf(a0) ?? 0) - 1];
      if (!list) break;
      if (seg[2] === 'cue') { const n = num(3) ?? intOf(a0); if (n > 0 && !(num(3) != null && released)) runListCue(list, n); }
      else if (seg[2] === 'go') { if (!released) { show.settings.cuelist = list.id; cueGo(); live = true; } }
      else if (show.settings.cuelist !== list.id) { show.settings.cuelist = list.id; renderCuelist(); settings = true; }
      break;
    }
    case 'layer': {
      const layer = layerAt(num(1));
      if (!layer) break;
      const what = seg[2];
      if (what === 'clip') {
        const n = num(3) ?? intOf(a0);
        if (num(3) != null && released) break;
        if (n === 0) clearLayer(layer.id);
        else { const clip = clipsIn(layer.id)[n - 1]; if (clip) engine.play(layer.id, clip, fadeFor(clip)); }
        live = true;
      } else if (what === 'clear' || what === 'stop') { if (!released) { clearLayer(layer.id); live = true; } }
      else if (what === 'next' || what === 'prev') { if (!released) { stepClip(layer.id, what === 'next' ? 1 : -1); live = true; } }
      else if (what === 'opacity') {
        const v = pctOf(a0); if (v == null) break;
        layer.opacity = v; syncEngineLayers(); settings = true;
        const el = document.querySelector(`[data-layer-op="${layer.id}"]`);
        if (el) { el.value = v; el.nextSibling.textContent = v + '%'; }
      } else if (what === 'bypass' || what === 'solo') { layer[what] = onOff(layer[what]); syncEngineLayers(); settings = true; live = true; }
      break;
    }
    case 'clip': {
      if (released) break;
      const name = String(a0 ?? seg.slice(1).join('/')).trim().toLowerCase();
      const clip = show.clips.find((c) => c.name.trim().toLowerCase() === name);
      if (clip) { engine.play(clip.layer, clip, fadeFor(clip)); live = true; }
      break;
    }
    case 'master': { const v = pctOf(a0); if (v != null) { show.settings.master = v; if (v > 0 && show.settings.blackout) setBlackout(false); refreshControlsUi(); settings = true; } break; }
    case 'fade': { const v = Number(a0); if (Number.isFinite(v)) { show.settings.fade = Math.max(0, Math.min(10, v)); refreshControlsUi(); settings = true; } break; }
    case 'speed': { const v = Number(a0); if (Number.isFinite(v)) { show.settings.speed = Math.round(Math.max(10, Math.min(300, v <= 3 ? v * 100 : v))); refreshControlsUi(); settings = true; } break; }
    case 'blackout': setBlackout(onOff(show.settings.blackout)); break;
    case 'fadeblack': case 'clear': if (!released) { fadeToBlack(); } break;
    case 'bpm': { const v = Number(a0); if (v >= 20 && v <= 300) setBpm(v); break; }
    case 'tap': if (!released) tapTempo(); break;
    case 'sync': if (!released) beatClock.resync(); break;
    case 'testcard': { const on = onOff(engine.testCard); if (on !== !!engine.testCard) $('#btnTestCard').click(); break; }
    default: break;
  }
  ticker.postMessage('now'); // send the new look out right away
  if (live) afterLiveChange();
  if (settings) save();
}

function updateControlStatus() {
  const c = show.settings.control;
  const inp = serverStatus.input || {};
  const receiving = c.enabled && inp.receiving;
  const badge = $('#inputStatus');
  badge.style.display = c.enabled ? '' : 'none';
  badge.className = 'in-badge' + (receiving ? ' ok' : '');
  badge.textContent = receiving ? `⇄ ${inp.source || 'sACN'}` : '⇄ no control signal';
  badge.title = receiving ? `Receiving sACN control on universe ${c.universe}` : `Listening for sACN on universe ${c.universe}`;
  const st = $('#controlStatus');
  if (st) {
    st.className = receiving ? 'ok-text' : 'hint';
    st.textContent = !c.enabled ? 'Off' : receiving ? `✓ Receiving from "${inp.source || 'unknown'}"` : `Listening on universe ${c.universe}… no signal yet`;
  }
}

function renderControlMonitor() {
  const c = show.settings.control;
  const vals = controlIn.values();
  const rows = controlChannelMap(!!c.cues).map((ch) => {
    const layer = ch.layer != null ? show.layers[ch.layer] : null;
    const label = ch.layer != null ? ch.label.replace(`Layer ${ch.layer + 1}`, `Layer ${ch.layer + 1}${layer ? ` (${layer.name})` : ' (not created)'}`) : ch.label;
    let now = vals ? vals[ch.offset] : '–';
    if (vals && ch.label.endsWith('clip') && layer) {
      const clip = clipsIn(layer.id)[vals[ch.offset] - 1];
      now = vals[ch.offset] === 0 ? '0 (clear)' : `${vals[ch.offset]}${clip ? ` – ${clip.name}` : ' (no clip)'}`;
    }
    if (vals && vals[ch.offset] !== undefined && ch.cuelist) {
      const l = show.cuelists[vals[ch.offset] - 1];
      now = vals[ch.offset] === 0 ? '0 (keep current)' : `${vals[ch.offset]}${l ? ` – ${l.name}` : ' (no cuelist)'}`;
    }
    if (vals && vals[ch.offset] !== undefined && ch.cue) {
      const ln = vals[ch.offset - 1], l = ln > 0 ? show.cuelists[ln - 1] : activeCuelist(), cue = l?.cues[vals[ch.offset] - 1];
      now = vals[ch.offset] === 0 ? '0' : `${vals[ch.offset]}${cue ? ` – ${cue.name}` : ' (no cue)'}`;
    }
    return h('tr', {}, h('td', {}, String(c.address + ch.offset)), h('td', {}, label), h('td', { class: 'hint' }, ch.range), h('td', {}, String(now ?? '–')));
  });
  $('#controlMap').replaceChildren(h('table', { class: 'patch-table' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Address'), h('th', {}, 'Does'), h('th', {}, 'Values'), h('th', {}, 'Now'))),
    h('tbody', {}, rows)));
}

function bindControlSettings() {
  const c = show.settings.control;
  $('#ctlEnabled').checked = c.enabled;
  $('#ctlUniverse').value = c.universe;
  $('#ctlAddress').value = c.address;
  $('#ctlCues').checked = !!c.cues;
  $('#ctlLead').value = c.lead || 0;
  $('#ctlVideoLead').value = c.videoLead || 0;
  const commit = () => {
    engine.beatLead = Number(c.lead) || 0;
    engine.videoLead = Number(c.videoLead) || 0;
    controlIn.reset();
    controlIn.cues = !!c.cues;
    const count = controlChannelCount(c.cues);
    if (c.address > 512 - count + 1) { c.address = 512 - count + 1; $('#ctlAddress').value = c.address; }
    $('#ctlAddress').max = 512 - count + 1;
    $('#ctlCount').textContent = String(count);
    const used = patchInfo.universes.includes(c.universe);
    $('#ctlWarning').textContent = used ? `⚠ Universe ${c.universe} is also used by your fixtures' output. Pick a universe nothing else uses.` : '';
    sendConfig(); save(); updateControlStatus(); renderControlMonitor();
  };
  $('#ctlEnabled').onchange = (e) => { c.enabled = e.target.checked; commit(); };
  $('#ctlUniverse').onchange = (e) => { c.universe = Math.max(1, Math.min(63999, Number(e.target.value) || 100)); commit(); };
  $('#ctlAddress').onchange = (e) => { c.address = Math.max(1, Math.min(512 - controlChannelCount(c.cues) + 1, Number(e.target.value) || 1)); e.target.value = c.address; commit(); };
  $('#ctlCues').onchange = (e) => { c.cues = e.target.checked; commit(); };
  $('#ctlLead').onchange = (e) => { c.lead = Math.max(0, Math.min(1000, Math.round(Number(e.target.value) || 0))); e.target.value = c.lead; commit(); };
  $('#ctlVideoLead').onchange = (e) => { c.videoLead = Math.max(0, Math.min(2000, Math.round(Number(e.target.value) || 0))); e.target.value = c.videoLead; commit(); };
  commit();
}

// ================================================================ KEYBOARD
document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, select, textarea') || dialogStack.length) return;
  if (e.key >= '1' && e.key <= '9') {
    const c = clipsIn(selectedLayerId)[Number(e.key) - 1];
    if (c && c.trigger === 'flash') { if (!e.repeat) flashOn(c); } else if (c && !e.repeat) clickClip(c);
  }
  else if ((e.key === 't' || e.key === 'T') && !e.metaKey && !e.ctrlKey) tapTempo();
  else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && currentTab === 'show') { e.preventDefault(); stepClip(selectedLayerId, e.key === 'ArrowRight' ? 1 : -1); }
  else if (e.key === 'b' || e.key === 'B') setBlackout(!show.settings.blackout);
  else if (e.key === ' ' && currentTab === 'show' && !e.target.matches('button')) { e.preventDefault(); if (e.shiftKey) cueBack(); else cueGo(); }
  else if (e.key === 'Escape' && stageFull) setStageFull(false);   // never fade to black just to leave full screen
  else if ((e.key === 'f' || e.key === 'F') && currentTab === 'stage' && !e.metaKey && !e.ctrlKey && !e.altKey) setStageFull(!stageFull);
  else if (e.key === 'Escape') fadeToBlack();
  else if ((e.key === 'Delete' || e.key === 'Backspace') && currentTab === 'map' && mapSel.size) {
    removeFixtures(selectedFixtures());
  } else if (currentTab === 'map' && (e.metaKey || e.ctrlKey) && (e.key === 'a' || e.key === 'A')) {
    e.preventDefault(); selectFixtures(show.fixtures.map((f) => f.id), selectedId); renderFixtureList(); renderEditor();
  } else if (currentTab === 'map' && e.key.startsWith('Arrow') && mapSel.size) {
    const step = e.shiftKey ? 0.02 : 0.0025;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (d && nudgeSelected(d[0], d[1])) e.preventDefault();
  }
});

document.addEventListener('keyup', (e) => {
  if (e.key >= '1' && e.key <= '9') { const c = clipsIn(selectedLayerId)[Number(e.key) - 1]; if (c?.trigger === 'flash') flashOff(c); }
});

// ================================================================ STARTUP
function loadShow(data) {
  const d = defaultShow();
  show = { ...d, ...data, settings: { ...d.settings, ...(data.settings || {}), sacn: { ...d.settings.sacn, ...(data.settings?.sacn || {}) }, stage: { ...d.settings.stage, ...(data.settings?.stage || {}) } } };
  show.settings.control = { ...d.settings.control, ...(data.settings?.control || {}) };
  show.settings.artnet = { ...d.settings.artnet, ...(data.settings?.artnet || {}) };
  show.settings.osc = { ...d.settings.osc, ...(data.settings?.osc || {}) };
  show.profiles = show.profiles || [];
  // shows from before layers existed: put every clip on the bottom layer
  if (!Array.isArray(show.layers) || !show.layers.length) show.layers = defaultLayers();
  for (const c of show.clips) if (!show.layers.some((l) => l.id === c.layer)) c.layer = show.layers[0].id;
  show.settings.blackout = false;
  engine.clearAll(0);
  syncEngineLayers();
  selectedLayerId = show.layers[0].id;
  controlIn.reset();
  selectFixtures([]);
  applyResolution();
  bindControls(); bindSettings(); bindControlSettings(); setFps();
  setBlackout(false);
  patchChanged(); renderEditor(); renderDeck(); updateLiveLabel(); updateStatus(); placeViz();
  renderCuelist();
}

(async function init() {
  let data = null;
  try {
    data = await (await fetch('/api/show')).json();
    setProject(await (await fetch('/api/project')).json());
  } catch (e) { toast('Could not reach the server'); }
  baselineNext = !!data; // tidying up the loaded show is not a change
  loadShow(data || defaultShow());
  if (!data) save();
  setInterval(() => project && setProject(project), 60000); // keeps "Saved 10:42" and the date current
  connect();
  requestAnimationFrame(drawFrame);
  setTimeout(quietUpdateCheck, 4000); // shows a small badge if a newer version is out
  window.addEventListener('beforeunload', (e) => {
    // Closing this page stops the light output – make sure that's intended.
    if (show.fixtures.length) { e.preventDefault(); e.returnValue = ''; }
  });
})();
