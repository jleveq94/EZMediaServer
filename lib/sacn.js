// Minimal sACN (ANSI E1.31) sender. No dependencies.
'use strict';
const dgram = require('dgram');
const crypto = require('crypto');

const PORT = 5568;
const ACN_ID = Buffer.from([0x41, 0x53, 0x43, 0x2d, 0x45, 0x31, 0x2e, 0x31, 0x37, 0x00, 0x00, 0x00]);

function multicastAddress(universe) {
  return `239.255.${(universe >> 8) & 0xff}.${universe & 0xff}`;
}

class SacnSender {
  constructor() {
    this.cid = crypto.randomBytes(16);
    this.sequence = new Map();      // universe -> seq number
    this.lastData = new Map();      // universe -> Buffer(512)
    this.lastSent = new Map();      // universe -> timestamp
    this.destinations = {};         // universe -> unicast ip (optional)
    this.config = {
      mode: 'multicast',            // 'multicast' | 'unicast'
      unicastIp: '',
      interfaceIp: '',
      sourceName: 'EZ Media Server',
      priority: 100,
    };
    this.packetsSent = 0;
    this.socket = null;
    this._open();
    // sACN keep-alive: re-send every universe at least once a second,
    // so fixtures hold their look even if the control page pauses.
    this.keepAlive = setInterval(() => this._keepAlive(), 250);
  }

  _open() {
    if (this.closed) return;
    if (this.socket) { try { this.socket.close(); } catch (e) { /* ignore */ } }
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.ready = false;
    sock.on('close', () => { if (this.socket === sock) this.ready = false; });
    sock.on('error', (err) => console.error('[sACN] socket error:', err.message));
    sock.bind(() => {
      if (this.socket !== sock) return; // replaced while binding
      try {
        sock.setMulticastTTL(8);
        sock.setBroadcast(true);
        if (this.config.interfaceIp) sock.setMulticastInterface(this.config.interfaceIp);
      } catch (err) {
        console.error('[sACN] could not use network interface', this.config.interfaceIp, '-', err.message);
      }
      this.ready = true;
    });
    this.socket = sock;
  }

  configure(cfg = {}) {
    const old = this.config.interfaceIp;
    Object.assign(this.config, cfg);
    if (cfg.destinations) this.destinations = cfg.destinations;
    delete this.config.destinations;
    if (this.config.interfaceIp !== old) this._open();
  }

  buildPacket(universe, data) {
    const pkt = Buffer.alloc(638);
    // Root layer
    pkt.writeUInt16BE(0x0010, 0);
    pkt.writeUInt16BE(0x0000, 2);
    ACN_ID.copy(pkt, 4);
    pkt.writeUInt16BE(0x7000 | (638 - 16), 16);
    pkt.writeUInt32BE(0x00000004, 18);
    this.cid.copy(pkt, 22);
    // Framing layer
    pkt.writeUInt16BE(0x7000 | (638 - 38), 38);
    pkt.writeUInt32BE(0x00000002, 40);
    pkt.write(String(this.config.sourceName || 'EZ Media Server').slice(0, 63), 44, 'utf8');
    pkt.writeUInt8(Math.max(0, Math.min(200, this.config.priority | 0)), 108);
    pkt.writeUInt16BE(0, 109); // sync address
    const seq = ((this.sequence.get(universe) || 0) + 1) & 0xff;
    this.sequence.set(universe, seq);
    pkt.writeUInt8(seq, 111);
    pkt.writeUInt8(0, 112); // options
    pkt.writeUInt16BE(universe, 113);
    // DMP layer
    pkt.writeUInt16BE(0x7000 | (638 - 115), 115);
    pkt.writeUInt8(0x02, 117);
    pkt.writeUInt8(0xa1, 118);
    pkt.writeUInt16BE(0x0000, 119);
    pkt.writeUInt16BE(0x0001, 121);
    pkt.writeUInt16BE(513, 123);
    pkt.writeUInt8(0x00, 125); // DMX start code
    data.copy(pkt, 126, 0, Math.min(512, data.length));
    return pkt;
  }

  send(universe, data) {
    if (universe < 1 || universe > 63999) return;
    const buf = Buffer.alloc(512);
    data.copy(buf, 0, 0, Math.min(512, data.length));
    this.lastData.set(universe, buf);
    this._transmit(universe, buf);
  }

  _transmit(universe, buf) {
    if (!this.ready || this.closed) return;
    const pkt = this.buildPacket(universe, buf);
    let ip = this.destinations[universe];
    if (!ip) ip = this.config.mode === 'unicast' && this.config.unicastIp ? this.config.unicastIp : multicastAddress(universe);
    try {
      this.socket.send(pkt, PORT, ip, (err) => {
        if (err) console.error(`[sACN] send to ${ip} failed:`, err.message);
      });
    } catch (err) {
      // e.g. the socket closed while quitting or switching network adapter – just skip this frame
      return;
    }
    this.lastSent.set(universe, Date.now());
    this.packetsSent++;
  }

  _keepAlive() {
    const now = Date.now();
    for (const [u, buf] of this.lastData) {
      if (now - (this.lastSent.get(u) || 0) > 900) this._transmit(u, buf);
    }
  }

  close() {
    this.closed = true;
    this.ready = false;
    clearInterval(this.keepAlive);
    try { this.socket.close(); } catch (e) { /* ignore */ }
  }

  // Forget universes that are no longer patched.
  retain(universes) {
    const keep = new Set(universes);
    for (const u of [...this.lastData.keys()]) if (!keep.has(u)) this.lastData.delete(u);
  }
}

// Parse an E1.31 data packet. Returns null if it isn't one.
function parsePacket(buf) {
  if (buf.length < 126) return null;
  if (buf.readUInt16BE(0) !== 0x0010 || !buf.subarray(4, 16).equals(ACN_ID)) return null;
  if (buf.readUInt32BE(18) !== 0x00000004) return null;      // root vector: data
  if (buf.readUInt32BE(40) !== 0x00000002) return null;      // framing vector: DMP data
  if (buf[117] !== 0x02 || buf[125] !== 0x00) return null;   // DMP set property, DMX start code 0
  const options = buf[112];
  const count = Math.min(513, buf.readUInt16BE(123), buf.length - 125);
  const data = Buffer.alloc(512);
  buf.copy(data, 0, 126, 125 + count);
  return {
    cid: buf.toString('hex', 22, 38),
    sourceName: buf.toString('utf8', 44, 108).replace(/\0.*$/s, ''),
    priority: buf[108],
    universe: buf.readUInt16BE(113),
    terminated: (options & 0x40) !== 0,
    data,
  };
}

// Listens for sACN on one control universe (e.g. from LightKey) and reports the
// winning source's DMX whenever it changes.
const { EventEmitter } = require('events');
class SacnReceiver extends EventEmitter {
  constructor(ignoreCid) {
    super();
    this.ignoreCid = ignoreCid ? Buffer.from(ignoreCid).toString('hex') : '';
    this.config = { enabled: false, universe: 100, interfaceIp: '' };
    this.sources = new Map(); // cid -> { priority, last, data, name }
    this.current = null;
    this.socket = null;
    this.lastPacket = 0;
    this.sweep = setInterval(() => this._expire(), 500);
  }

  configure(cfg = {}) {
    const before = JSON.stringify(this.config);
    Object.assign(this.config, cfg);
    this.config.universe = Math.max(1, Math.min(63999, this.config.universe | 0));
    if (JSON.stringify(this.config) === before && (this.socket || !this.config.enabled)) return;
    this._close();
    this.sources.clear();
    this.current = null;
    if (this.config.enabled && !this.closed) this._open();
  }

  _open() {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const group = multicastAddress(this.config.universe);
    sock.on('error', (err) => { console.error('[sACN in] socket error:', err.message); this.emit('error', err); });
    sock.on('message', (msg, rinfo) => this._onMessage(msg, rinfo));
    sock.bind(PORT, () => {
      const join = (iface) => { try { sock.addMembership(group, iface); return true; } catch (e) { return false; } };
      // Join on the chosen adapter, plus loopback so apps on this same Mac (LightKey) are heard.
      let ok = this.config.interfaceIp ? join(this.config.interfaceIp) : join();
      join('127.0.0.1');
      if (!ok) console.error(`[sACN in] could not join ${group}`);
    });
    this.socket = sock;
  }

  _close() {
    if (this.socket) { try { this.socket.close(); } catch (e) { /* ignore */ } }
    this.socket = null;
  }

  _onMessage(msg) {
    const p = parsePacket(msg);
    if (!p || p.universe !== this.config.universe || p.cid === this.ignoreCid) return;
    this.lastPacket = Date.now();
    if (p.terminated) { this.sources.delete(p.cid); this._pick(); return; }
    this.sources.set(p.cid, { priority: p.priority, last: Date.now(), data: p.data, name: p.sourceName });
    this._pick(p.cid);
  }

  _expire() {
    const now = Date.now();
    let changed = false;
    for (const [cid, s] of this.sources) if (now - s.last > 2500) { this.sources.delete(cid); changed = true; }
    if (changed) this._pick();
  }

  // Highest priority wins; between equal priorities the most recent packet wins.
  _pick(latestCid) {
    let best = null;
    for (const [cid, s] of this.sources) {
      if (!best || s.priority > best.priority || (s.priority === best.priority && cid === latestCid)) best = { cid, ...s };
    }
    if (!best) {
      if (this.current) { this.current = null; this.emit('lost'); }
      return;
    }
    if (!this.current || !this.current.data.equals(best.data) || this.current.cid !== best.cid) {
      this.current = { cid: best.cid, data: Buffer.from(best.data), name: best.name, priority: best.priority };
      this.emit('dmx', this.current);
    }
  }

  status() {
    return {
      enabled: this.config.enabled, universe: this.config.universe,
      receiving: !!this.current && Date.now() - this.lastPacket < 2500,
      source: this.current ? this.current.name : '',
    };
  }

  close() { this.closed = true; clearInterval(this.sweep); this._close(); }
}

module.exports = { SacnSender, SacnReceiver, parsePacket, multicastAddress };
