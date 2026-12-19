// Run with: npm test
'use strict';
const assert = require('assert');
const dgram = require('dgram');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const { SacnSender } = require('../lib/sacn');

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ✓', name); }
  catch (e) { console.error('  ✗', name, '\n   ', e.stack); process.exitCode = 1; }
}

(async () => {
  const M = await import(pathToFileURL(path.join(__dirname, '../public/js/mapper.js')).href);

  console.log('Stage designer');
  const S = await import(pathToFileURL(path.join(__dirname, '../public/js/stage.js')).href);
  const stage = { width: 12, depth: 8 };
  const near = (a, b, eps = 0.002) => assert(Math.abs(a - b) <= eps, `${a} != ${b}`);
  await test('unplaced fixtures sit where they are on the video', () => {
    const bar = { id: 'b', type: 'bar', x1: 0.25, y1: 1, x2: 0.25, y2: 0, z: 0.3 };
    const p = S.placeOf(bar, stage);
    near(p.x1, -3); near(p.y1, 0); near(p.y2, 6.75); near(p.z1, 0.3);
    const light = { id: 'l', type: 'light', x: 0.5, y: 0.5, aim: 'down' };
    const q = S.placeOf(light, stage);
    near(q.x, 0); near(q.y, 3.375); assert.strictEqual(q.tilt, S.AIM_PRESETS.down.tilt);
  });
  await test('matching to the whole stage keeps the mapping of unmoved fixtures', () => {
    const fx = [
      { id: 'b', type: 'bar', x1: 0.2, y1: 0.9, x2: 0.3, y2: 0.1 },
      { id: 'l', type: 'light', x: 0.7, y: 0.2 },
      { id: 'm', type: 'matrix', x: 0.1, y: 0.2, w: 0.3, h: 0.4, cols: 4, rows: 4 },
    ];
    const copy = JSON.parse(JSON.stringify(fx));
    S.matchMappingToStage(fx, stage, 'stage');
    for (const k of ['x1', 'y1', 'x2', 'y2']) near(fx[0][k], copy[0][k]);
    near(fx[1].x, 0.7); near(fx[1].y, 0.2);
    for (const k of ['x', 'y', 'w', 'h']) near(fx[2][k], copy[2][k]);
    assert(fx.every((f) => f.place), 'fixtures are placed afterwards');
  });
  await test('matching to the rig spreads the picture over the fixtures, left to right as seen from the audience', () => {
    const fx = [
      { id: 'a', type: 'light', x: 0, y: 0, place: { x: -2, y: 3, z: 2, pan: 0, tilt: 0 } },
      { id: 'b', type: 'light', x: 0, y: 0, place: { x: 2, y: 3, z: 4, pan: 0, tilt: 0 } },
      { id: 'c', type: 'bar', x1: 0, y1: 0, x2: 0, y2: 0, place: { x1: 0, y1: 1, z1: 1, x2: 0, y2: 2, z2: 1 } },
    ];
    S.matchMappingToStage(fx, stage, 'rig');
    assert(fx[0].x < 0.1 && fx[1].x > 0.9, 'outer lights at the picture edges');
    near(fx[2].x1, 0.5);
    assert(fx[2].y1 > fx[2].y2, 'pixel 1 (lower end) is lower in the picture');
    assert(fx[0].y < 0.15, 'the highest fixtures sample the top of the picture');
  });
  await test('risers raise the floor and lights snap to the nearest truss', () => {
    const objs = [S.newScenery('riser', { x: 0, z: 3 }), S.newScenery('truss', { x: 0, z: 2 })];
    near(S.floorHeightAt(objs, 0.5, 3.2), objs[0].h);
    near(S.floorHeightAt(objs, 5, 3.2), 0);
    const t = S.nearestTruss(objs, 1, 2.2, 0.5);
    assert(t && t.truss === objs[1]); near(t.x, 1); near(t.z, 2);
    assert.strictEqual(S.nearestTruss(objs, 1, 3, 0.5), null);
  });
  await test('stage photos upload and download', async () => {
    const { startServer } = require('../server');
    const os = require('os');
    const srv = await startServer({ port: 0, dataDir: os.tmpdir() + '/ez-test-photo', mediaDir: os.tmpdir() + '/ez-test-photo/media' });
    try {
      const body = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
      const up = await (await fetch(`http://127.0.0.1:${srv.port}/api/stage-photo?name=my%20stage.jpg`, { method: 'POST', body })).json();
      assert(up.ok && /^my stage-.*\.jpg$/.test(up.file), JSON.stringify(up));
      const got = Buffer.from(await (await fetch(`http://127.0.0.1:${srv.port}/stage-photos/${encodeURIComponent(up.file)}`)).arrayBuffer());
      assert(got.equals(body));
      const bad = await fetch(`http://127.0.0.1:${srv.port}/api/stage-photo?name=evil.html`, { method: 'POST', body });
      assert.strictEqual(bad.status, 400);
      const trav = await fetch(`http://127.0.0.1:${srv.port}/stage-photos/..%2Fshow.json`);
      assert.notStrictEqual(trav.status, 200);
    } finally { srv.close(); }
  });

  console.log('Updates');
  await test('compares version numbers', () => {
    const { compareVersions } = require('../server.js');
    assert(compareVersions('1.0.1', '1.0.0') > 0);
    assert(compareVersions('1.10.0', '1.9.3') > 0);
    assert(compareVersions('2.0', '1.99.99') > 0);
    assert.strictEqual(compareVersions('1.0.0', '1.0'), 0);
    assert(compareVersions('1.0.0', '1.0.1') < 0);
  });

  console.log('Mapper');
  await test('parses channel layouts', () => {
    assert.deepStrictEqual(M.parseChannels('GRB'), ['G', 'R', 'B']);
    assert.deepStrictEqual(M.parseChannels('D R G B UV x'), ['D', 'R', 'G', 'B', 'U', 0]);
  });
  await test('pixels never split across universes', () => {
    const f = { id: 'a', type: 'bar', x1: 0, y1: 0, x2: 1, y2: 0, pixels: 200, channels: 'RGB', universe: 1, address: 1 };
    const { patch, universes } = M.computePatch([f]);
    const p = patch.get('a');
    assert.deepStrictEqual(p.cells[169], { u: 1, a: 508 });
    assert.deepStrictEqual(p.cells[170], { u: 2, a: 1 });
    assert.deepStrictEqual(universes, [1, 2]);
    assert.deepStrictEqual(p.last, { u: 2, a: 90 });
  });
  await test('detects overlapping addresses', () => {
    const a = { id: 'a', type: 'light', x: 0, y: 0, channels: 'DRGB', universe: 1, address: 1 };
    const b = { id: 'b', type: 'light', x: 0, y: 0, channels: 'RGB', universe: 1, address: 4 };
    const c = { id: 'c', type: 'light', x: 0, y: 0, channels: 'RGB', universe: 1, address: 7 };
    const { patch } = M.computePatch([a, b, c]);
    assert.ok(patch.get('a').conflict && patch.get('b').conflict);
    assert.ok(!patch.get('c').conflict);
  });
  await test('snake matrix ordering', () => {
    const f = { id: 'm', type: 'matrix', x: 0, y: 0, w: 1, h: 1, cols: 3, rows: 2, wiring: 'rows-snake', start: 'tl' };
    const cells = M.fixtureCells(f).map((c) => [Math.floor(c.x * 3), Math.floor(c.y * 2)]);
    assert.deepStrictEqual(cells, [[0, 0], [1, 0], [2, 0], [2, 1], [1, 1], [0, 1]]);
    const bl = M.fixtureCells({ ...f, start: 'bl', wiring: 'cols' }).map((c) => [Math.floor(c.x * 3), Math.floor(c.y * 2)]);
    assert.deepStrictEqual(bl, [[0, 1], [0, 0], [1, 1], [1, 0], [2, 1], [2, 0]]);
  });
  await test('samples image into DMX with colour order, white and gamma', () => {
    // 2x1 image: left red, right white
    const img = { width: 2, height: 1, data: new Uint8ClampedArray([255, 0, 0, 255, 255, 255, 255, 255]) };
    const bar = { id: 'b', type: 'bar', x1: 0, y1: 0.5, x2: 1, y2: 0.5, pixels: 2, channels: 'GRB', universe: 3, address: 10 };
    const par = { id: 'p', type: 'light', x: 0.75, y: 0.5, size: 0.01, channels: 'DRGBW', universe: 3, address: 1, brightness: 50 };
    const { universes } = M.buildDmx([bar, par], img);
    const u = universes.get(3);
    assert.deepStrictEqual([...u.slice(9, 15)], [0, 255, 0, 255, 255, 255]);
    assert.deepStrictEqual([...u.slice(0, 5)], [255, 0, 0, 0, 128]); // white extracted to W at 50%
  });
  await test('identify forces full white', () => {
    const img = { width: 1, height: 1, data: new Uint8ClampedArray([0, 0, 0, 255]) };
    const f = { id: 'x', type: 'light', x: 0.5, y: 0.5, channels: 'RGB', universe: 1, address: 1 };
    const { universes } = M.buildDmx([f], img, { identify: new Map([['x', Date.now() + 1000]]) });
    assert.deepStrictEqual([...universes.get(1).slice(0, 3)], [255, 255, 255]);
  });

  await test('space-separated layouts with fixed values and intensity', () => {
    assert.deepStrictEqual(M.parseChannels('D R G B W 0 255'), ['D', 'R', 'G', 'B', 'W', 0, 255]);
    assert.deepStrictEqual(M.parseChannels('RGB0'), ['R', 'G', 'B', 0]);
    const img = { width: 1, height: 1, data: new Uint8ClampedArray([200, 100, 50, 255]) };
    const f = { id: 'x', type: 'light', x: 0.5, y: 0.5, channels: 'I 128 R', universe: 1, address: 1 };
    const { universes } = M.buildDmx([f], img);
    assert.deepStrictEqual([...universes.get(1).slice(0, 3)], [200, 128, 200]);
  });
  await test('fixed-colour fixtures follow the master level', () => {
    const img = { width: 1, height: 1, data: new Uint8ClampedArray([0, 0, 0, 255]) };
    const f = { id: 'x', type: 'light', x: 0.5, y: 0.5, channels: 'RGB', universe: 1, address: 1, mode: 'color', color: '#ff8000' };
    const { universes } = M.buildDmx([f], img, { level: 0.5 });
    assert.deepStrictEqual([...universes.get(1).slice(0, 3)], [128, 64, 0]);
  });
  await test('video screens use no DMX', () => {
    const s = { id: 's', type: 'screen', x: 0, y: 0, w: 1, h: 1 };
    const l = { id: 'l', type: 'light', x: 0, y: 0, channels: 'RGB', universe: 1, address: 1 };
    const { patch, universes } = M.computePatch([s, l]);
    assert.ok(!patch.has('s'));
    assert.deepStrictEqual(universes, [1]);
  });

  await test('layer sampling respects transparency and opacity scale', () => {
    const layer = { width: 1, height: 1, data: new Uint8ClampedArray([200, 100, 0, 128]) };
    const f = { id: 'x', type: 'light', x: 0.5, y: 0.5, size: 0.001, channels: 'RGB', universe: 1, address: 1, source: 'L1' };
    const { universes } = M.buildDmx([f], (fx) => (fx.source === 'L1' ? layer : null), { scaleFor: () => 0.5 });
    assert.deepStrictEqual([...universes.get(1).slice(0, 3)], [50, 25, 0]);
  });

  console.log('Control input');
  const C = await import(pathToFileURL(path.join(__dirname, '../public/js/control.js')).href);
  await test('first packet is a baseline, then changes become actions', () => {
    const ci = new C.ControlInput();
    const d = new Uint8Array(512);
    d[9] = 255; // master at address 10
    assert.deepStrictEqual(ci.process(d, 10), []);
    d[9] = 128; d[12] = 3; d[13] = 255; // master, layer 1 clip 3, layer 1 opacity full
    assert.deepStrictEqual(ci.process(d, 10), [
      { type: 'master', value: 50 },
      { type: 'opacity', layer: 0, value: 100 },
      { type: 'clip', layer: 0, number: 3 },
    ]);
    assert.deepStrictEqual(ci.process(d, 10), []); // nothing changed
    d[12] = 0;
    assert.deepStrictEqual(ci.process(d, 10), [{ type: 'clip', layer: 0, number: 0 }]);
  });
  await test('cuelist channels pick a cuelist and run a cue', () => {
    const ci = new C.ControlInput();
    const d = new Uint8Array(512);
    ci.cues = true;
    assert.strictEqual(C.controlChannelCount(true), 13);
    assert.deepStrictEqual(ci.process(d, 8), []);
    d[7 + 11] = 2; d[7 + 12] = 3; // cuelist 2, cue 3
    assert.deepStrictEqual(ci.process(d, 8), [{ type: 'cuelist', number: 2 }, { type: 'cue', cuelist: 2, number: 3 }]);
    d[7 + 12] = 4;
    assert.deepStrictEqual(ci.process(d, 8), [{ type: 'cue', cuelist: 2, number: 4 }]);
    d[7 + 12] = 0;
    assert.deepStrictEqual(ci.process(d, 8), []);
    ci.cues = false; ci.reset(); ci.process(d, 8); d[7 + 12] = 5;
    assert.deepStrictEqual(ci.process(d, 8), []); // channels 12/13 ignored when turned off
  });
  await test('speed and fade scaling', () => {
    assert.strictEqual(C.dmxToSpeed(0), 10);
    assert.strictEqual(C.dmxToSpeed(128), 100);
    assert.strictEqual(C.dmxToSpeed(255), 300);
    assert.strictEqual(C.dmxToFade(255), 10);
    assert.strictEqual(C.CONTROL_CHANNEL_COUNT, 11);
  });

  console.log('Show files');
  {
    const fs = require('fs'), os = require('os');
    const { ShowStore, cleanShowName } = require('../lib/showstore');
    const fresh = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ez-store-')); let t = 1_000_000; const st = new ShowStore(d, { now: () => t }); return { d, st, advance: (ms) => { t += ms; } }; };
    const showJson = (n) => JSON.stringify({ clips: [], fixtures: [], n });
    await test('show names are safe file names', () => {
      assert.strictEqual(cleanShowName('  Sunday / Service: 9am  '), 'Sunday Service 9am');
      assert.strictEqual(cleanShowName('../../etc'), 'etc');
      assert.strictEqual(cleanShowName('Easter.json'), 'Easter');
      assert.strictEqual(cleanShowName('...'), '');
    });
    await test('auto save writes the named show; with it off, changes wait for Save', () => {
      const { d, st } = fresh();
      st.writeWorking(showJson(1));
      assert.strictEqual(st.status().name, null);
      assert.strictEqual(st.status().dirty, true);                    // untitled: never saved
      assert.throws(() => st.save(), (e) => e.code === 'NEEDS_NAME');
      st.save('Sunday Service');
      assert.strictEqual(fs.readFileSync(path.join(d, 'Shows', 'Sunday Service.json'), 'utf8'), showJson(1));
      st.writeWorking(showJson(2));                                    // auto save is on by default
      assert.strictEqual(fs.readFileSync(path.join(d, 'Shows', 'Sunday Service.json'), 'utf8'), showJson(2));
      assert.strictEqual(st.status().dirty, false);
      st.setOptions({ autosave: false });
      st.writeWorking(showJson(3));
      assert.strictEqual(st.status().dirty, true);
      assert.strictEqual(fs.readFileSync(path.join(d, 'Shows', 'Sunday Service.json'), 'utf8'), showJson(2));
      st.writeWorking(showJson(3), { baseline: true });
      assert.strictEqual(st.status().dirty, true);                    // a baseline write keeps it unsaved
      st.save();
      assert.strictEqual(fs.readFileSync(path.join(d, 'Shows', 'Sunday Service.json'), 'utf8'), showJson(3));
      assert.strictEqual(st.status().dirty, false);
      // the state survives a restart
      const again = new ShowStore(d);
      assert.strictEqual(again.status().name, 'Sunday Service');
      assert.strictEqual(again.status().autosave, false);
    });
    await test('save as will not replace another show unless asked', () => {
      const { st } = fresh();
      st.writeWorking(showJson(1)); st.save('A');
      st.writeWorking(showJson(2)); st.save('B');
      assert.throws(() => st.save('A'), (e) => e.code === 'EXISTS');
      st.save('A', { overwrite: true });
      assert.deepStrictEqual(st.list().map((x) => x.name).sort(), ['A', 'B']);
    });
    await test('open loads another show and backs up unsaved changes first', () => {
      const { st } = fresh();
      st.writeWorking(showJson(1)); st.save('A');
      st.newShow(); st.writeWorking(showJson(2)); st.save('B');
      assert.strictEqual(st.backups().length, 0);                     // A was saved, so nothing to back up
      st.setOptions({ autosave: false });
      st.writeWorking(showJson(99));                                   // unsaved change in B
      const r = st.open('A');
      assert.strictEqual(r.show.n, 1);
      assert.strictEqual(st.status().name, 'A');
      assert.strictEqual(st.status().dirty, false);
      const b = st.backups();
      assert.strictEqual(b.length, 1);
      assert.strictEqual(b[0].show, 'B');
      assert.throws(() => st.open('Nope'), (e) => e.code === 'NOT_FOUND');
      // restoring that backup brings the change back, unsaved, into B
      const rr = st.restore(b[0].show, b[0].file);
      assert.strictEqual(rr.show.n, 99);
      assert.strictEqual(st.status().name, 'B');
      assert.strictEqual(st.status().dirty, true);
      assert.throws(() => st.restore('B', '../show.json'), (e) => e.code === 'NOT_FOUND');
    });
    await test('a backup every 10 minutes, only when something changed', () => {
      const { st, advance } = fresh();
      st.writeWorking(showJson(1)); st.save('Christmas');
      advance(9 * 60000); assert.strictEqual(st.tick(), null);         // not due yet
      advance(60000); assert.ok(st.tick());                            // 10 minutes: backup
      advance(10 * 60000); assert.strictEqual(st.tick(), null);       // nothing changed since
      st.writeWorking(showJson(2));
      advance(10 * 60000); assert.ok(st.tick());
      assert.strictEqual(st.backups().filter((b) => b.show === 'Christmas').length, 2);
      st.setOptions({ backupMinutes: 0 });
      st.writeWorking(showJson(3)); advance(60 * 60000); assert.strictEqual(st.tick(), null);
    });
  }

  console.log('BPM effects');
  const E = await import(pathToFileURL(path.join(__dirname, '../public/js/engine.js')).href);
  await test('inverse ramp snaps on at the beat and fades out', () => {
    const c = { offset: 0 };
    assert.strictEqual(E.rampValue(c, 0, 0), 1);
    assert.ok(Math.abs(E.rampValue(c, 0, 0.25) - 0.75) < 1e-9);
    assert.ok(Math.abs(E.rampValue(c, 0, 1.25) - 0.75) < 1e-9);      // repeats every beat
    assert.ok(Math.abs(E.rampValue({ ...c, beats: 4 }, 0, 1) - 0.75) < 1e-9); // 1 bar cycle
    assert.ok(Math.abs(E.rampValue({ ...c, size: 50 }, 0, 0) - 0.5) < 1e-9);
    assert.strictEqual(E.rampValue({ ...c, length: 50 }, 0, 0.6), 0);  // off for the rest of the cycle
    assert.ok(Math.abs(E.rampValue({ ...c, length: 50 }, 0, 0.25) - 0.5) < 1e-9);
  });
  await test('a BPM clip started on the hit snaps in and makes that moment beat 1', () => {
    const ramp = { id: 'r', type: 'generator', generator: 'ramp' };
    assert.strictEqual(E.startsOnHit(ramp), true);
    assert.strictEqual(E.startsOnHit({ ...ramp, hit: false }), false);
    assert.strictEqual(E.startsOnHit({ id: 'w', type: 'generator', generator: 'wash' }), false);
    E.beatClock.anchor = -100000;
    const t0 = performance.now();
    // what Engine.play does for such a clip, with 50 ms of lag compensation
    E.beatClock.resync(t0 - 50);
    const b = E.beatClock.beats(120, t0);
    assert.ok(Math.abs(b - 0.1) < 1e-9, 'counts the beat from 50 ms ago at 120 BPM');
  });
  await test('a clip can have its own fade time', () => {
    assert.strictEqual(E.clipFadeTime({}, 1.5), 1.5);
    assert.strictEqual(E.clipFadeTime({ fade: null }, 1.5), 1.5);
    assert.strictEqual(E.clipFadeTime({ fade: '' }, 1.5), 1.5);
    assert.strictEqual(E.clipFadeTime({ fade: 0 }, 1.5), 0);
    assert.strictEqual(E.clipFadeTime({ fade: 4 }, 1.5), 4);
    assert.strictEqual(E.clipFadeTime(null, 2), 2);
    assert.ok(Object.keys(E.GENERATORS).length >= 20 && E.CLIP_FX.kaleido && E.CLIP_FX.none);
  });
  await test('offset and blocks spread the phase like Hog', () => {
    const c = { offset: 360, blocks: 4 };
    // 4 blocks across 360° = 0°, 90°, 180°, 270°: each block hits a quarter beat later
    assert.strictEqual(E.rampValue(c, 0.1, 0), 1);
    assert.strictEqual(E.rampValue(c, 0.3, 0.25), 1);
    assert.strictEqual(E.rampValue(c, 0.6, 0.5), 1);
    assert.strictEqual(E.rampValue(c, 0.9, 0.75), 1);
    assert.ok(Math.abs(E.rampValue(c, 0.3, 0) - 0.25) < 1e-9);
    assert.strictEqual(E.rampValue({ offset: 0, blocks: 4 }, 0.9, 0), 1); // 0° = all together
  });

  await test('video end modes, show BPM and the new clip settings', () => {
    assert.strictEqual(E.endMode({}), 'loop');
    assert.strictEqual(E.endMode({ loop: false }), 'hold');   // shows from before v1.5
    assert.strictEqual(E.endMode({ loop: false, end: 'fade' }), 'fade');
    assert.strictEqual(E.endMode({ end: 'nonsense' }), 'loop');
    E.beatClock.bpm = 90;
    assert.strictEqual(E.clipBpm({ followBpm: true, bpm: 140 }), 90);
    assert.strictEqual(E.clipBpm({ bpm: 140 }), 140);
    E.beatClock.bpm = 120;
    assert.ok(E.GENERATORS.testcard && E.TEXT_FONTS.sans);
    assert.ok(E.BLEND_MODES.length >= 10 && E.TRANSITIONS.some(([k]) => k === 'cut'));
    for (const k of ['posX', 'scale', 'brightness', 'fx', 'tint']) assert.ok(E.LOOK_KEYS.includes(k));
  });

  console.log('OSC input');
  const { parseOsc, buildOsc, OscReceiver } = require('../lib/osc');
  await test('reads OSC messages with ints, floats, strings and true/false', () => {
    const [m] = parseOsc(buildOsc('/ez/layer/1/clip', [3, 0.5, 'Worship Wash', true]));
    assert.strictEqual(m.address, '/ez/layer/1/clip');
    assert.strictEqual(m.args[0], 3);
    assert.ok(Math.abs(m.args[1] - 0.5) < 1e-6);
    assert.strictEqual(m.args[2], 'Worship Wash');
    assert.strictEqual(m.args[3], true);
    assert.deepStrictEqual(parseOsc(buildOsc('/ez/cue/go')), [{ address: '/ez/cue/go', args: [] }]);
    // a message with no type tags at all (some old senders)
    assert.deepStrictEqual(parseOsc(Buffer.from('/ez/go\0\0')), [{ address: '/ez/go', args: [] }]);
    assert.deepStrictEqual(parseOsc(Buffer.from('junk')), []);
    assert.deepStrictEqual(parseOsc(Buffer.alloc(0)), []);
  });
  await test('reads every message in an OSC bundle', () => {
    const msgs = [buildOsc('/ez/bpm', [128]), buildOsc('/ez/tap')];
    const parts = [Buffer.from('#bundle\0'), Buffer.alloc(8)];
    for (const m of msgs) { const n = Buffer.alloc(4); n.writeInt32BE(m.length); parts.push(n, m); }
    assert.deepStrictEqual(parseOsc(Buffer.concat(parts)).map((m) => m.address), ['/ez/bpm', '/ez/tap']);
  });
  await test('the server hands OSC from the network to the page', async () => {
    const { startServer } = require('../server.js');
    const os = require('os'), fs = require('fs');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ez-osc-'));
    const srv = await startServer({ port: 0, mediaDir: path.join(tmp, 'm'), dataDir: tmp });
    try {
      const port = 17000 + Math.floor(Math.random() * 1000);
      srv.osc.configure({ enabled: true, port });
      const got = new Promise((resolve) => srv.osc.once('message', resolve));
      await new Promise((r) => setTimeout(r, 100));
      const sock = dgram.createSocket('udp4');
      await new Promise((r) => sock.send(buildOsc('/ez/cuelist/2/cue/5', [1]), port, '127.0.0.1', r));
      const m = await Promise.race([got, new Promise((_, rej) => setTimeout(() => rej(new Error('no OSC received')), 2000))]);
      sock.close();
      assert.strictEqual(m.address, '/ez/cuelist/2/cue/5');
      assert.deepStrictEqual(m.args, [1]);
      assert.strictEqual(srv.osc.status().listening, true);
      assert.strictEqual(srv.osc.status().count, 1);
      // a second receiver on the same port reports it instead of crashing
      const other = new OscReceiver();
      other.configure({ enabled: true, port });
      await new Promise((r) => setTimeout(r, 150));
      assert.match(other.status().error, /already used/);
      other.close();
      srv.osc.configure({ enabled: false, port });
      assert.strictEqual(srv.osc.status().listening, false);
    } finally { srv.close(); }
  });

  console.log('sACN');
  await test('builds a valid E1.31 data packet', () => {
    const s = new SacnSender();
    const data = Buffer.alloc(512); data[0] = 11; data[511] = 99;
    const p = s.buildPacket(258, data);
    clearInterval(s.keepAlive); s.socket.close();
    assert.strictEqual(p.length, 638);
    assert.strictEqual(p.toString('ascii', 4, 13), 'ASC-E1.17');
    assert.strictEqual(p.readUInt16BE(16), 0x7000 | 622);
    assert.strictEqual(p.readUInt32BE(18), 4);
    assert.strictEqual(p.readUInt32BE(40), 2);
    assert.strictEqual(p.readUInt8(108), 100);
    assert.strictEqual(p.readUInt16BE(113), 258);
    assert.strictEqual(p.readUInt8(117), 2);
    assert.strictEqual(p.readUInt8(118), 0xa1);
    assert.strictEqual(p.readUInt16BE(123), 513);
    assert.strictEqual(p[125], 0);
    assert.strictEqual(p[126], 11);
    assert.strictEqual(p[637], 99);
  });

  await test('builds a valid Art-Net ArtDmx packet (universe 1 = Art-Net 0)', () => {
    const { ArtNetSender, portAddress, describePortAddress } = require('../lib/artnet');
    const a = new ArtNetSender();
    const data = Buffer.alloc(512); data[0] = 7; data[511] = 9;
    const p = a.buildPacket(1, data);
    a.configure({ offset: 1 });
    const q = a.buildPacket(100, data); // universe 100 -> port address 99 = 0:6:3
    a.close();
    assert.strictEqual(p.toString('ascii', 0, 8), 'Art-Net\0');
    assert.strictEqual(p.readUInt16LE(8), 0x5000);
    assert.strictEqual(p.readUInt16BE(10), 14);
    assert.strictEqual(p[12], 1);                   // sequence starts at 1
    assert.strictEqual(p[14], 0); assert.strictEqual(p[15], 0);
    assert.strictEqual(p.readUInt16BE(16), 512);
    assert.strictEqual(p.length, 18 + 512);
    assert.strictEqual(p[18], 7); assert.strictEqual(p[18 + 511], 9);
    assert.strictEqual(q[14], 0x63); assert.strictEqual(q[15], 0);
    assert.strictEqual(describePortAddress(portAddress(100)), '0:6:3');
    assert.strictEqual(portAddress(1, 0), 1);
    assert.strictEqual(describePortAddress(portAddress(300)), '1:2:11');
  });

  console.log('End to end');
  await test('WebSocket frames come out as sACN unicast packets', async () => {
    const port = 18080 + Math.floor(Math.random() * 1000);
    const srv = spawn(process.execPath, [path.join(__dirname, '../server.js')], { env: { ...process.env, PORT: port, NO_BROWSER: '1' }, stdio: 'pipe' });
    const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    try {
      await new Promise((r) => udp.bind(5568, '127.0.0.1', r));
      await new Promise((r) => srv.stdout.on('data', (d) => { if (String(d).includes('running')) r(); }));
      const sock = await wsConnect(port);
      sock.write(wsFrame(1, Buffer.from(JSON.stringify({ type: 'config', sacn: { mode: 'unicast', unicastIp: '127.0.0.1' } }))));
      await new Promise((r) => setTimeout(r, 100));
      const payload = Buffer.alloc(4 + 512);
      payload.writeUInt16BE(7, 0); payload.writeUInt16BE(512, 2); payload[4] = 200; payload[6] = 42;
      const got = new Promise((resolve, reject) => {
        udp.once('message', resolve);
        setTimeout(() => reject(new Error('no sACN packet received')), 3000);
      });
      sock.write(wsFrame(2, payload));
      const pkt = await got;
      assert.strictEqual(pkt.readUInt16BE(113), 7);
      assert.strictEqual(pkt[126], 200);
      assert.strictEqual(pkt[128], 42);
      sock.destroy();
    } finally { srv.kill(); udp.close(); }
  });

  await test('receiver hears a console on the control universe and ignores its own output', async () => {
    const { SacnSender, SacnReceiver } = require('../lib/sacn');
    const console1 = new SacnSender();
    console1.configure({ mode: 'unicast', unicastIp: '127.0.0.1', sourceName: 'LightKey test', priority: 100 });
    const mine = new SacnSender();
    mine.configure({ mode: 'unicast', unicastIp: '127.0.0.1' });
    const rx = new SacnReceiver(mine.cid);
    rx.configure({ enabled: true, universe: 123 });
    await new Promise((r) => setTimeout(r, 200));
    try {
      const got = new Promise((resolve, reject) => { rx.once('dmx', resolve); setTimeout(() => reject(new Error('nothing received')), 2000); });
      const own = Buffer.alloc(512); own[0] = 1;
      mine.send(123, own);               // must be ignored
      const d = Buffer.alloc(512); d[0] = 77; d[5] = 9;
      console1.send(123, d);
      const cur = await got;
      assert.strictEqual(cur.data[0], 77);
      assert.strictEqual(cur.data[5], 9);
      assert.strictEqual(cur.name, 'LightKey test');
      assert.ok(rx.status().receiving);
    } finally { console1.close(); mine.close(); rx.close(); }
  });

  await test('each universe goes out on its own protocol: sACN and Art-Net at the same time', async () => {
    const { startServer } = require('../server');
    const os = require('os');
    const srv = await startServer({ port: 0, dataDir: os.tmpdir() + '/ez-test-artnet', mediaDir: os.tmpdir() + '/ez-test-artnet/media' });
    const sacnRx = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const artRx = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    try {
      await new Promise((r) => sacnRx.bind(5568, '127.0.0.1', r));
      await new Promise((r) => artRx.bind(6454, '127.0.0.1', r));
      const sacnGot = [], artGot = [];
      sacnRx.on('message', (m) => sacnGot.push(m.readUInt16BE(113)));
      artRx.on('message', (m) => { if (m.toString('ascii', 0, 7) === 'Art-Net') artGot.push(m[14] | (m[15] << 8)); });
      const sock = await wsConnect(srv.port);
      sock.write(wsFrame(1, Buffer.from(JSON.stringify({
        type: 'config', sacn: { mode: 'unicast', unicastIp: '127.0.0.1' },
        routes: { 1: { sacn: true, artnet: false }, 11: { sacn: false, artnet: true }, 12: { sacn: true, artnet: true } },
        artnet: { offset: 1, destinations: { 11: '127.0.0.1', 12: '127.0.0.1' } },
      }))));
      await new Promise((r) => setTimeout(r, 100));
      const frame = Buffer.alloc(3 * (4 + 512));
      [1, 11, 12].forEach((u, i) => { frame.writeUInt16BE(u, i * 516); frame.writeUInt16BE(512, i * 516 + 2); frame[i * 516 + 4] = 50 + u; });
      sock.write(wsFrame(2, frame));
      await new Promise((r) => setTimeout(r, 400));
      sock.destroy();
      assert.deepStrictEqual([...new Set(sacnGot)].sort((a, b) => a - b), [1, 12], 'sACN carries universes 1 and 12 only');
      assert.deepStrictEqual([...new Set(artGot)].sort((a, b) => a - b), [10, 11], 'Art-Net carries universes 11 and 12 (as Art-Net 10 and 11)');
    } finally { sacnRx.close(); artRx.close(); srv.close(); }
  });

  await test('quitting while the page is still sending light data does not crash', async () => {
    const { startServer } = require('../server');
    const errors = [];
    const onErr = (e) => errors.push(e);
    process.on('uncaughtException', onErr);
    const srv = await startServer({ port: 0, dataDir: require('os').tmpdir() + '/ez-test-data', mediaDir: require('os').tmpdir() + '/ez-test-media' });
    try {
      const sock = await wsConnect(srv.port);
      sock.on('error', () => {});
      const frame = Buffer.alloc(4 + 512); frame.writeUInt16BE(1, 0); frame.writeUInt16BE(512, 2);
      await new Promise((r) => setTimeout(r, 100)); // let the UDP socket bind
      let n = 0;
      const timer = setInterval(() => { if (!sock.destroyed) sock.write(wsFrame(2, frame)); n++; }, 2);
      await new Promise((r) => setTimeout(r, 100));
      srv.close();                                   // quit mid-stream
      srv.sacn.send(1, Buffer.alloc(512));           // a late frame straight to the sender
      srv.sacn._open();                              // and a late reconnect attempt
      await new Promise((r) => setTimeout(r, 200));
      clearInterval(timer);
      sock.destroy();
      assert.ok(n > 10, 'frames were streaming');
      assert.deepStrictEqual(errors.map(String), []);
    } finally { process.off('uncaughtException', onErr); srv.close(); }
  });

  console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
})();

function wsConnect(port) {
  return new Promise((resolve, reject) => {
    const req = http.request({ port, path: '/ws', headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'), 'Sec-WebSocket-Version': '13' } });
    req.on('upgrade', (res, socket) => resolve(socket));
    req.on('error', reject);
    req.end();
  });
}
function wsFrame(opcode, payload) {
  const mask = crypto.randomBytes(4);
  const len = payload.length;
  const head = len < 126 ? Buffer.from([0x80 | opcode, 0x80 | len]) : Buffer.from([0x80 | opcode, 0x80 | 126, len >> 8, len & 255]);
  const body = Buffer.from(payload);
  for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
  return Buffer.concat([head, mask, body]);
}
