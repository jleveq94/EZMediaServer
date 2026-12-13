// EZ Media Server – control page
import { Engine, GENERATORS, generatorThumbnail } from './engine.js';
import { CHANNEL_PRESETS, computePatch, buildDmx, packUniverses, fixtureCells, cellCount } from './mapper.js';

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

// Generic modal dialog. buttons: [{label, value, class}] -> resolves with value.
function openDialog(title, body, buttons = [{ label: 'Close', value: null }]) {
  const dlg = $('#dialog');
  $('#dialogTitle').textContent = title;
  const b = $('#dialogBody'); b.replaceChildren(body);
  const bb = $('#dialogButtons'); bb.replaceChildren();
  return new Promise((resolve) => {
    for (const btn of buttons) {
      bb.append(h('button', { class: btn.class || '', type: 'button', onclick: () => { resolve(btn.value); dlg.close(); } }, btn.label));
    }
    // ignore a late 'close' event from a previous dialog if a new one is already open
    dlg.onclose = () => { if (!dlg.open) resolve(null); };
    dlg.showModal();
  });
}
const closeDialog = () => $('#dialog').close();

// ---------------------------------------------------------------- show state
function defaultShow() {
  const g = (name, generator, color1, color2) => ({ id: uid(), type: 'generator', name, generator, color1, color2, rate: 1 });
  return {
    version: 1,
    settings: {
      sacn: { mode: 'multicast', unicastIp: '', interfaceIp: '', sourceName: 'EZ Media Server', priority: 100 },
      fps: 40, fade: 1, master: 100, speed: 100, resolution: '960x540', showOverlay: true,
    },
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
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await fetch('/api/show', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(show) });
    } catch (e) { toast('Could not save show – is the server running?'); }
  }, 400);
}

// ---------------------------------------------------------------- engine
let engine = new Engine(960, 540);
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
  engine.canvas.width = w; engine.canvas.height = hgt;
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
      if (m.type === 'status') { serverStatus = m; updateStatus(); }
    } catch (err) { /* ignore */ }
  };
}
function sendConfig() {
  if (!wsOk) return;
  // Per-fixture controller IPs become per-universe unicast destinations.
  const destinations = {};
  for (const f of show.fixtures) {
    if (!f.ip) continue;
    const p = patchInfo.patch.get(f.id);
    if (p) for (const c of p.cells) destinations[c.u] = f.ip.trim();
  }
  ws.send(JSON.stringify({ type: 'config', sacn: { ...show.settings.sacn, destinations } }));
}
function updateStatus() {
  const dot = $('#statusDot'), txt = $('#statusText');
  if (!wsOk) { dot.className = 'dot'; txt.textContent = 'Server not connected'; return; }
  if (!show.fixtures.length) { dot.className = 'dot idle'; txt.textContent = 'Connected – no fixtures yet'; return; }
  dot.className = serverStatus.packetsPerSec > 0 ? 'dot ok' : 'dot idle';
  const n = patchInfo.universes.length;
  txt.textContent = `sACN: ${n} universe${n === 1 ? '' : 's'} · ${serverStatus.packetsPerSec} pkt/s`;
}

// ---------------------------------------------------------------- main loop
// A worker drives the clock so output keeps running when the tab is in the background.
const ticker = new Worker(URL.createObjectURL(new Blob(
  ['let id; onmessage = (e) => { clearInterval(id); id = setInterval(() => postMessage(0), e.data); };'],
  { type: 'text/javascript' })));
ticker.onmessage = tick;
function setFps() { ticker.postMessage(Math.round(1000 / (Number(show.settings.fps) || 40))); }

let sentEmpty = false;
function tick() {
  engine.render();
  if (show.fixtures.length) {
    const [sw, sh] = sampleSize();
    if (sampleCanvas.width !== sw || sampleCanvas.height !== sh) { sampleCanvas.width = sw; sampleCanvas.height = sh; }
    sampleCtx.drawImage(engine.canvas, 0, 0, sw, sh);
    const img = sampleCtx.getImageData(0, 0, sw, sh);
    const { universes, colors } = buildDmx(show.fixtures, img, { patchInfo, identify });
    lastColors = colors;
    if (wsOk && ws.bufferedAmount < 200000) ws.send(packUniverses(universes));
    sentEmpty = false;
  } else if (wsOk && !sentEmpty) {
    ws.send(new Uint8Array(0)); // tells the server to stop sending old universes
    sentEmpty = true;
  }
  if (!document.hidden) {
    if (currentTab === 'show') drawPreview($('#showPreview'), show.settings.showOverlay, false);
    else if (currentTab === 'map') drawPreview($('#mapCanvas'), true, true);
  }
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
  for (const f of show.fixtures) drawFixture(ctx, f, W, H, dpr, editing && f.id === selectedId, editing);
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
  if (f.type === 'matrix') return { x: f.x, y: f.y - 0.01 };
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
  if (name === 'settings') loadInterfaces();
}
document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));

// ================================================================ SHOW TAB
const thumbs = new Map(); // clip id -> data url
function clipThumb(clip, el) {
  if (clip.type === 'generator') { el.style.backgroundImage = `url(${generatorThumbnail(clip)})`; return; }
  if (clip.type === 'image') { el.style.backgroundImage = `url("${clip.src}")`; return; }
  if (clip.type === 'camera') { el.textContent = '🎥'; return; }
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

const TYPE_LABEL = { video: 'VIDEO', image: 'IMAGE', camera: 'LIVE IN', generator: 'EFFECT' };
let dragIndex = null;
function renderDeck() {
  const deck = $('#deck');
  deck.replaceChildren();
  if (!show.clips.length) deck.append(h('div', { class: 'empty' }, 'No clips yet. Add videos, live inputs or color effects with the buttons above.'));
  show.clips.forEach((clip, i) => {
    const thumb = h('div', { class: 'thumb' });
    clipThumb(clip, thumb);
    const isLive = engine.live && engine.live.clip.id === clip.id;
    const card = h('div', {
      class: 'clip' + (isLive ? ' live' : ''), draggable: 'true', title: 'Click to go live',
      onclick: () => playClip(clip),
      ondragstart: (e) => { dragIndex = i; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); },
      ondragover: (e) => { if (dragIndex != null) e.preventDefault(); },
      ondrop: (e) => {
        if (dragIndex == null) return;
        e.preventDefault(); e.stopPropagation();
        const [moved] = show.clips.splice(dragIndex, 1);
        show.clips.splice(i, 0, moved);
        dragIndex = null; save(); renderDeck();
      },
      ondragend: () => { dragIndex = null; },
    },
    thumb,
    h('div', { class: 'name' }, clip.name),
    i < 9 ? h('span', { class: 'badge' }, String(i + 1)) : null,
    h('span', { class: 'type' }, TYPE_LABEL[clip.type] || ''),
    h('button', { class: 'edit', title: 'Edit clip', onclick: (e) => { e.stopPropagation(); editClip(clip); } }, '✎'));
    deck.append(card);
  });
}

function playClip(clip) {
  engine.play(clip, Number(show.settings.fade));
  updateLiveLabel();
  renderDeck();
}
function updateLiveLabel() {
  const l = $('#liveLabel');
  if (engine.live) { l.textContent = engine.live.clip.name; l.classList.add('on'); }
  else { l.textContent = 'Nothing playing'; l.classList.remove('on'); }
}
function fadeToBlack() { engine.clear(Number(show.settings.fade)); updateLiveLabel(); renderDeck(); }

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
  const upd = () => {
    s.master = Number(master.value); s.speed = Number(speed.value); s.fade = Number(fade.value) / 10;
    $('#masterVal').textContent = s.master + '%';
    $('#speedVal').textContent = s.speed + '%';
    $('#fadeVal').textContent = s.fade.toFixed(1) + ' s';
    engine.master = s.master / 100;
    engine.setSpeed(s.speed / 100);
  };
  upd();
  for (const el of [master, speed, fade]) el.oninput = () => { upd(); save(); };
  speed.ondblclick = () => { speed.value = 100; upd(); save(); };
  $('#showOverlay').onchange = (e) => { s.showOverlay = e.target.checked; save(); };
}
$('#btnClear').onclick = fadeToBlack;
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
  const clip = { id: uid(), type: m.kind, name: m.name.replace(/\.[^.]+$/, ''), src: m.url, fit: 'cover', loop: true };
  show.clips.push(clip);
  save(); renderDeck();
  return clip;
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
        show.clips.push({ id: uid(), type: 'camera', name: d.label || `Live input ${i + 1}`, deviceId: d.deviceId, fit: 'cover' });
        save(); renderDeck(); closeDialog(); toast('Live input added');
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
  };
  for (const [key, g] of Object.entries(GENERATORS)) {
    const clip = { id: uid(), type: 'generator', name: g.label, generator: key, color1: presets[key][0], color2: presets[key][1], rate: 1 };
    grid.append(h('button', {
      type: 'button', onclick: () => { show.clips.push(clip); save(); renderDeck(); closeDialog(); editClip(clip); },
    }, h('img', { src: generatorThumbnail(clip) }), h('span', {}, g.label), h('small', {}, g.desc)));
  }
  await openDialog('Add Color Effect', grid, [{ label: 'Cancel', value: null }]);
}

function editClip(clip) {
  const update = () => { engine.refresh(clip); save(); renderDeck(); if (engine.live?.clip.id === clip.id) updateLiveLabel(); };
  const field = (label, input) => h('label', {}, label, input);
  const body = h('div', { class: 'editor-grid' });
  body.append(h('div', { class: 'full' }, field('Name', h('input', { value: clip.name, oninput: (e) => { clip.name = e.target.value; update(); } }))));
  if (clip.type === 'generator') {
    const sel = h('select', { onchange: (e) => { clip.generator = e.target.value; update(); rebuild(); } },
      Object.entries(GENERATORS).map(([k, g]) => h('option', { value: k, selected: k === clip.generator }, g.label)));
    body.append(h('div', { class: 'full' }, field('Effect', sel)));
    const ncol = GENERATORS[clip.generator]?.colors ?? 2;
    if (ncol >= 1) body.append(field(ncol === 2 ? 'Color 1' : 'Color', h('input', { type: 'color', value: clip.color1, oninput: (e) => { clip.color1 = e.target.value; update(); } })));
    if (ncol >= 2) body.append(field('Color 2', h('input', { type: 'color', value: clip.color2, oninput: (e) => { clip.color2 = e.target.value; update(); } })));
    body.append(h('div', { class: 'full' }, field('Effect speed', h('input', { type: 'range', min: 0.1, max: 4, step: 0.1, value: clip.rate ?? 1, oninput: (e) => { clip.rate = Number(e.target.value); update(); } }))));
  } else {
    body.append(field('Fit to output', h('select', { onchange: (e) => { clip.fit = e.target.value; update(); } },
      [['cover', 'Fill (crop edges)'], ['contain', 'Fit (show all, black bars)'], ['stretch', 'Stretch']].map(([v, l]) => h('option', { value: v, selected: clip.fit === v }, l)))));
    if (clip.type === 'video') body.append(h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: clip.loop !== false, onchange: (e) => { clip.loop = e.target.checked; update(); } }), 'Loop video'));
    if (clip.type === 'camera') body.append(h('p', { class: 'hint full' }, 'The input opens when the clip goes live, so the device is free the rest of the time.'));
  }
  function rebuild() { closeDialog(); setTimeout(() => editClip(clip), 0); }
  openDialog('Edit Clip', body, [
    { label: '🗑 Delete', value: 'delete', class: 'danger' },
    { label: '⧉ Duplicate', value: 'dup' },
    { label: 'Done', value: null, class: 'primary' },
  ]).then((v) => {
    if (v === 'delete') {
      if (engine.live?.clip.id === clip.id) fadeToBlack();
      show.clips = show.clips.filter((c) => c !== clip); save(); renderDeck();
    } else if (v === 'dup') {
      const copy = { ...structuredClone(clip), id: uid(), name: clip.name + ' copy' };
      show.clips.splice(show.clips.indexOf(clip) + 1, 0, copy); save(); renderDeck();
    }
  });
}

$('#btnAddMedia').onclick = mediaLibrary;
$('#btnAddCamera').onclick = addCamera;
$('#btnAddGenerator').onclick = addGenerator;

// drag & drop files onto the deck
const deckEl = $('#deck');
deckEl.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); deckEl.classList.add('dragover'); } });
deckEl.addEventListener('dragleave', () => deckEl.classList.remove('dragover'));
deckEl.addEventListener('drop', async (e) => {
  deckEl.classList.remove('dragover');
  if (!e.dataTransfer.files.length) return;
  e.preventDefault();
  const names = await uploadFiles([...e.dataTransfer.files]);
  const media = await (await fetch('/api/media')).json();
  for (const n of names) { const m = media.find((x) => x.name === n); if (m) addMediaClip(m); }
});

// ================================================================ MAP TAB
let selectedId = null;
const selected = () => show.fixtures.find((f) => f.id === selectedId);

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
function nameFor(base) {
  let n = 1;
  while (show.fixtures.some((f) => f.name === `${base} ${n}`)) n++;
  return `${base} ${n}`;
}
function addFixture(f) {
  show.fixtures.push(f);
  selectedId = f.id;
  patchChanged(); renderEditor(); save(); updateStatus();
}

$('#addBar').onclick = () => {
  const { u, a } = nextFreeAddress(3);
  addFixture({ id: uid(), type: 'bar', name: nameFor('Pixel Bar'), x1: 0.5, y1: 0.85, x2: 0.5, y2: 0.15, pixels: 30, channels: 'RGB', universe: u, address: a, brightness: 100, gamma: 1, ip: '' });
};
$('#addLight').onclick = () => {
  const { u, a } = nextFreeAddress(4);
  addFixture({ id: uid(), type: 'light', name: nameFor('Light'), x: 0.5, y: 0.5, size: 0.04, channels: 'DRGB', universe: u, address: a, brightness: 100, gamma: 1, ip: '' });
};
$('#addMatrix').onclick = () => {
  const nx = nextFreeAddress(3);
  const u = nx.a === 1 ? nx.u : nx.u + 1; // a matrix gets its own universe(s)
  addFixture({ id: uid(), type: 'matrix', name: nameFor('Matrix'), x: 0.1, y: 0.1, w: 0.8, h: 0.8, cols: 32, rows: 18, wiring: 'rows-snake', start: 'tl', channels: 'RGB', universe: u, address: 1, brightness: 100, gamma: 1, ip: '' });
};
$('#addBarRow').onclick = async () => {
  const v = { count: 8, pixels: 30, channels: 'RGB', orient: 'vertical', newUniverse: true, ...nextFreeAddress(3) };
  const body = h('div', { class: 'editor-grid' },
    h('label', {}, 'How many bars', h('input', { type: 'number', min: 1, max: 64, value: v.count, oninput: (e) => { v.count = Number(e.target.value); } })),
    h('label', {}, 'Pixels per bar', h('input', { type: 'number', min: 1, max: 1000, value: v.pixels, oninput: (e) => { v.pixels = Number(e.target.value); } })),
    h('label', {}, 'Bars stand', h('select', { onchange: (e) => { v.orient = e.target.value; } },
      h('option', { value: 'vertical' }, 'Upright (vertical)'), h('option', { value: 'horizontal' }, 'Lying down (horizontal)'))),
    h('label', {}, 'Color order', channelSelect('RGB', (val) => { v.channels = val; })),
    h('label', {}, 'First universe', h('input', { type: 'number', min: 1, max: 63999, value: v.u, oninput: (e) => { v.u = Number(e.target.value); } })),
    h('label', {}, 'First address', h('input', { type: 'number', min: 1, max: 512, value: v.a, oninput: (e) => { v.a = Number(e.target.value); } })),
    h('label', { class: 'check full' }, h('input', { type: 'checkbox', checked: true, onchange: (e) => { v.newUniverse = e.target.checked; } }), 'Start each bar on its own universe (most pixel controllers expect this)'),
    h('p', { class: 'hint full' }, 'Check your pixel controller or product manual for the number of pixels per bar and the color order. If the colors come out wrong (e.g. red shows as green), change the color order.'));
  const ok = await openDialog('Add a Row of Pixel Bars', body, [{ label: 'Cancel', value: false }, { label: 'Add Bars', value: true, class: 'primary' }]);
  if (!ok) return;
  const n = Math.max(1, Math.min(64, v.count | 0));
  const chans = v.channels.length;
  let u = v.u, a = v.a;
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    const geo = v.orient === 'vertical'
      ? { x1: t, y1: 0.9, x2: t, y2: 0.1 }
      : { x1: 0.1, y1: t, x2: 0.9, y2: t };
    show.fixtures.push({ id: uid(), type: 'bar', name: nameFor('Pixel Bar'), ...geo, pixels: v.pixels | 0, channels: v.channels, universe: u, address: a, brightness: 100, gamma: 1, ip: '' });
    // work out where the next bar starts
    const p = computePatch(show.fixtures).patch.get(show.fixtures[show.fixtures.length - 1].id);
    if (v.newUniverse) { u = p.last.u + 1; a = 1; }
    else { u = p.last.u; a = p.last.a + 1; if (a + chans - 1 > 512) { u++; a = 1; } }
  }
  selectedId = show.fixtures[show.fixtures.length - 1].id;
  patchChanged(); renderEditor(); save(); updateStatus();
  toast(`Added ${n} pixel bars`);
};

function channelSelect(value, onChange) {
  const known = CHANNEL_PRESETS.some((p) => p.value === value);
  const custom = h('input', { value, placeholder: 'e.g. D R G B 0', style: known ? 'display:none;margin-top:6px' : 'margin-top:6px', oninput: (e) => onChange(e.target.value) });
  const sel = h('select', {
    onchange: (e) => {
      if (e.target.value === '__custom') { custom.style.display = ''; custom.focus(); }
      else { custom.style.display = 'none'; custom.value = e.target.value; onChange(e.target.value); }
    },
  }, CHANNEL_PRESETS.map((p) => h('option', { value: p.value, selected: p.value === value }, p.label)),
  h('option', { value: '__custom', selected: !known }, 'Custom…'));
  return h('div', {}, sel, custom);
}

function addrText(p) {
  if (!p) return '';
  const s = `U${p.first.u}.${p.first.a}`;
  return p.last.u === p.first.u ? `${s}–${p.last.a}` : `${s} → U${p.last.u}.${p.last.a}`;
}
const ICON = { bar: '▮', light: '●', matrix: '▦' };
function renderFixtureList() {
  const list = $('#fixtureList');
  list.replaceChildren();
  if (!show.fixtures.length) list.append(h('p', { class: 'hint' }, 'No fixtures yet. Add your pixel bars, lights or LED matrix above, then drag them onto the picture where they are on stage.'));
  for (const f of show.fixtures) {
    const p = patchInfo.patch.get(f.id);
    list.append(h('div', {
      class: 'fixture-item' + (f.id === selectedId ? ' selected' : '') + (p?.conflict ? ' conflict' : '') + (f.enabled === false ? ' off' : ''),
      onclick: () => { selectedId = f.id; renderFixtureList(); renderEditor(); },
    }, h('span', {}, ICON[f.type]), h('span', {}, f.name), h('span', { class: 'addr', title: p?.conflict ? 'Address overlaps another fixture!' : 'Universe.Address' }, (p?.conflict ? '⚠ ' : '') + addrText(p))));
  }
}

function renderUniverseSummary() {
  const el = $('#universeSummary');
  const us = patchInfo.universes;
  if (!us.length) { el.textContent = 'None'; return; }
  const conflicts = show.fixtures.filter((f) => patchInfo.patch.get(f.id)?.conflict);
  el.replaceChildren(
    h('div', {}, `${us.length} universe${us.length > 1 ? 's' : ''}: ${compactRanges(us)}`),
    conflicts.length ? h('div', { class: 'error' }, `⚠ Overlapping addresses: ${conflicts.map((f) => f.name).join(', ')}`) : null);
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
  if (!f) { box.append(h('h3', {}, 'Fixture Settings'), h('p', { class: 'hint' }, 'Select a fixture to edit it.')); return; }
  const changed = (repatch) => { if (repatch) patchChanged(); else renderFixtureList(); save(); updateStatus(); };
  const num = (label, key, opts = {}, repatch = true) => h('label', {}, label, h('input', {
    type: 'number', value: f[key], min: opts.min, max: opts.max, step: opts.step || 1,
    oninput: (e) => { const v = Number(e.target.value); if (!Number.isNaN(v)) { f[key] = v; changed(repatch); } },
  }));
  const sel = (label, key, options, repatch = false) => h('label', {}, label, h('select', {
    onchange: (e) => { f[key] = e.target.value; changed(repatch); },
  }, options.map(([v, l]) => h('option', { value: v, selected: f[key] === v }, l))));

  const p = patchInfo.patch.get(f.id);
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
  grid.append(h('label', { class: 'full' }, f.type === 'light' ? 'Channel layout' : 'Color order (per pixel)', channelSelect(f.channels, (v) => { f.channels = v; changed(true); })));
  grid.append(num('Universe', 'universe', { min: 1, max: 63999 }), num('Start address', 'address', { min: 1, max: 512 }));
  grid.append(h('div', { class: 'full hint', id: 'patchHint' }));
  grid.append(h('label', { class: 'full' }, 'Brightness', h('input', { type: 'range', min: 0, max: 100, value: f.brightness ?? 100, oninput: (e) => { f.brightness = Number(e.target.value); save(); } })));
  const gammaSel = h('select', { onchange: (e) => { f.gamma = Number(e.target.value); save(); } },
    [['1', 'Linear (normal)'], ['1.8', 'Punchy (gamma 1.8)'], ['2.2', 'Pixel LEDs (gamma 2.2)']].map(([v, l]) => h('option', { value: v }, l)));
  gammaSel.value = String(f.gamma ?? 1);
  grid.append(h('label', {}, 'Color response', gammaSel));
  grid.append(h('label', {}, 'Controller IP (optional)', h('input', { value: f.ip || '', placeholder: 'uses Settings', onchange: (e) => { f.ip = e.target.value.trim(); changed(true); } })));
  grid.append(h('label', { class: 'check full' }, h('input', { type: 'checkbox', checked: f.enabled !== false, onchange: (e) => { f.enabled = e.target.checked; changed(false); } }), 'Output enabled'));

  const actions = h('div', { class: 'row' },
    h('button', { title: 'Light this fixture up full white for 3 seconds', onclick: () => { identify.set(f.id, Date.now() + 3000); } }, '💡 Identify'),
    f.type === 'bar' ? h('button', { title: 'Swap which end is pixel 1', onclick: () => { [f.x1, f.y1, f.x2, f.y2] = [f.x2, f.y2, f.x1, f.y1]; save(); } }, '⇅ Flip Direction') : null,
    h('button', {
      onclick: () => {
        const copy = { ...structuredClone(f), id: uid(), name: nameFor(f.name.replace(/\s*\d+$/, '')) };
        const nx = nextFreeAddress(p?.channelsPerCell || 3);
        Object.assign(copy, f.type === 'matrix' ? { universe: nx.a === 1 ? nx.u : nx.u + 1, address: 1 } : { universe: nx.u, address: nx.a });
        if (copy.type === 'bar') { copy.x1 = clamp01(copy.x1 + 0.05); copy.x2 = clamp01(copy.x2 + 0.05); }
        else copy.x = clamp01(copy.x + 0.05);
        addFixture(copy);
      },
    }, '⧉ Duplicate'),
    h('button', {
      class: 'danger', onclick: () => {
        if (!confirm(`Remove ${f.name}?`)) return;
        show.fixtures = show.fixtures.filter((x) => x !== f); selectedId = null;
        patchChanged(); renderEditor(); save(); updateStatus();
      },
    }, '🗑 Remove'));
  updatePatchHint();
  box.append(h('h3', {}, 'Fixture Settings'), grid, actions,
    f.type === 'bar' ? h('p', { class: 'hint' }, 'The green handle is pixel 1 (where the data cable plugs in).') : null,
    f.type === 'matrix' ? h('p', { class: 'hint' }, 'For an LED wall driven by its own video processor (Novastar, Brompton…), use the Output Window instead – no mapping needed.') : null);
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
  const order = [...show.fixtures].sort((a, b) => (a.id === selectedId) - (b.id === selectedId)).reverse();
  for (const f of order) {
    if (f.type === 'bar') {
      if (near(f.x1, f.y1)) return { f, part: 'p1' };
      if (near(f.x2, f.y2)) return { f, part: 'p2' };
    } else if (f.type === 'matrix') {
      if (near(f.x + f.w, f.y + f.h)) return { f, part: 'corner' };
    } else if (near(f.x + (f.size ?? 0.04), f.y)) return { f, part: 'radius' };
  }
  for (const f of order) {
    if (f.type === 'bar') {
      const ax = f.x1 * m.pxW, ay = f.y1 * m.pxH, bx = f.x2 * m.pxW, by = f.y2 * m.pxH, px = m.x * m.pxW, py = m.y * m.pxH;
      const L = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
      const t = Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / L));
      if (Math.hypot(px - (ax + t * (bx - ax)), py - (ay + t * (by - ay))) < 10) return { f, part: 'body' };
    } else if (f.type === 'matrix') {
      if (m.x >= f.x && m.x <= f.x + f.w && m.y >= f.y && m.y <= f.y + f.h) return { f, part: 'body' };
    } else {
      const r = Math.max((f.size ?? 0.04) * m.pxW, 10);
      if (Math.hypot((m.x - f.x) * m.pxW, (m.y - f.y) * m.pxH) <= r) return { f, part: 'body' };
    }
  }
  return null;
}
mapCanvas.addEventListener('pointerdown', (e) => {
  const m = norm(e);
  const hit = hitTest(m);
  if (!hit) { selectedId = null; renderFixtureList(); renderEditor(); return; }
  if (selectedId !== hit.f.id) { selectedId = hit.f.id; renderFixtureList(); renderEditor(); }
  drag = { ...hit, start: m, orig: structuredClone(hit.f) };
  mapCanvas.setPointerCapture(e.pointerId);
});
mapCanvas.addEventListener('pointermove', (e) => {
  const m = norm(e);
  if (!drag) { const hit = hitTest(m); mapCanvas.style.cursor = hit ? (hit.part === 'body' ? 'move' : 'crosshair') : 'default'; return; }
  const { f, orig, part } = drag;
  let dx = m.x - drag.start.x, dy = m.y - drag.start.y;
  const snap = (v) => (e.shiftKey ? v : Math.round(v * 200) / 200); // snap to 0.5% grid unless Shift held
  if (part === 'body') {
    if (f.type === 'bar') {
      dx = Math.max(-Math.min(orig.x1, orig.x2), Math.min(1 - Math.max(orig.x1, orig.x2), dx));
      dy = Math.max(-Math.min(orig.y1, orig.y2), Math.min(1 - Math.max(orig.y1, orig.y2), dy));
      f.x1 = snap(orig.x1 + dx); f.x2 = snap(orig.x2 + dx); f.y1 = snap(orig.y1 + dy); f.y2 = snap(orig.y2 + dy);
    } else if (f.type === 'matrix') {
      f.x = snap(Math.max(0, Math.min(1 - f.w, orig.x + dx))); f.y = snap(Math.max(0, Math.min(1 - f.h, orig.y + dy)));
    } else { f.x = snap(clamp01(orig.x + dx)); f.y = snap(clamp01(orig.y + dy)); }
  } else if (part === 'p1') { f.x1 = snap(clamp01(m.x)); f.y1 = snap(clamp01(m.y)); }
  else if (part === 'p2') { f.x2 = snap(clamp01(m.x)); f.y2 = snap(clamp01(m.y)); }
  else if (part === 'corner') { f.w = snap(Math.max(0.01, Math.min(1 - f.x, m.x - f.x))); f.h = snap(Math.max(0.01, Math.min(1 - f.y, m.y - f.y))); }
  else if (part === 'radius') { f.size = Math.max(0.005, Math.min(0.25, Math.hypot(m.x - f.x, (m.y - f.y) * m.pxH / m.pxW))); }
});
mapCanvas.addEventListener('pointerup', () => { if (drag) { drag = null; save(); } });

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
  $('#fps').onchange = (e) => { s.fps = Number(e.target.value); setFps(); save(); };
  $('#resolution').onchange = (e) => { s.resolution = e.target.value; applyResolution(); save(); };
}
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
  const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(show, null, 2)], { type: 'application/json' })), download: `ez-show-${new Date().toISOString().slice(0, 10)}.json` });
  a.click();
};
$('#importFile').onchange = async (e) => {
  const file = e.target.files[0]; if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data.clips || !data.fixtures) throw new Error('not an EZ Media Server show file');
    loadShow(data); save(); toast('Show imported');
  } catch (err) { toast('Import failed: ' + err.message, 4000); }
  e.target.value = '';
};
$('#btnNewShow').onclick = () => {
  if (!confirm('Start a new show? This removes all clips and fixtures (media files stay on disk). Export first if you want a backup.')) return;
  loadShow(defaultShow()); save(); toast('New show started');
};

// ================================================================ OUTPUT WINDOW
function attachOutput(win) {
  outputWin = win;
  if (!outputStream) outputStream = engine.canvas.captureStream(30);
  try { win.attachStream(outputStream); } catch (e) { /* window still loading */ }
}
window.ezAttachOutput = attachOutput;
$('#btnOutput').onclick = () => {
  if (outputWin && !outputWin.closed) { outputWin.focus(); return; }
  outputWin = window.open('output.html', 'ezoutput', 'width=960,height=540');
  if (!outputWin) toast('Pop-up blocked – allow pop-ups for this page to open the output window.', 5000);
};

// ================================================================ KEYBOARD
document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, select, textarea') || $('#dialog').open) return;
  if (e.key >= '1' && e.key <= '9') { const c = show.clips[Number(e.key) - 1]; if (c) playClip(c); }
  else if (e.key === 'b' || e.key === 'B') setBlackout(!show.settings.blackout);
  else if (e.key === 'Escape') fadeToBlack();
  else if (e.key === 'Delete' && currentTab === 'map' && selected()) {
    const f = selected();
    if (confirm(`Remove ${f.name}?`)) { show.fixtures = show.fixtures.filter((x) => x !== f); selectedId = null; patchChanged(); renderEditor(); save(); }
  }
});

// ================================================================ STARTUP
function loadShow(data) {
  const d = defaultShow();
  show = { ...d, ...data, settings: { ...d.settings, ...(data.settings || {}), sacn: { ...d.settings.sacn, ...(data.settings?.sacn || {}) } } };
  show.settings.blackout = false;
  engine.clear(0);
  selectedId = null;
  applyResolution();
  bindControls(); bindSettings(); setFps();
  setBlackout(false);
  patchChanged(); renderEditor(); renderDeck(); updateLiveLabel(); updateStatus();
}

(async function init() {
  let data = null;
  try { data = await (await fetch('/api/show')).json(); } catch (e) { toast('Could not reach the server'); }
  loadShow(data || defaultShow());
  if (!data) save();
  connect();
  window.addEventListener('beforeunload', (e) => {
    // Closing this page stops the light output – make sure that's intended.
    if (show.fixtures.length) { e.preventDefault(); e.returnValue = ''; }
  });
})();
