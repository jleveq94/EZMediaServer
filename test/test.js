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
  await test('speed and fade scaling', () => {
    assert.strictEqual(C.dmxToSpeed(0), 10);
    assert.strictEqual(C.dmxToSpeed(128), 100);
    assert.strictEqual(C.dmxToSpeed(255), 300);
    assert.strictEqual(C.dmxToFade(255), 10);
    assert.strictEqual(C.CONTROL_CHANNEL_COUNT, 11);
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
