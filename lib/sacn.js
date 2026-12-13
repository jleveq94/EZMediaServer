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
    if (this.socket) { try { this.socket.close(); } catch (e) { /* ignore */ } }
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.ready = false;
    sock.on('error', (err) => console.error('[sACN] socket error:', err.message));
    sock.bind(() => {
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
    if (!this.ready) return;
    const pkt = this.buildPacket(universe, buf);
    let ip = this.destinations[universe];
    if (!ip) ip = this.config.mode === 'unicast' && this.config.unicastIp ? this.config.unicastIp : multicastAddress(universe);
    this.socket.send(pkt, PORT, ip, (err) => {
      if (err) console.error(`[sACN] send to ${ip} failed:`, err.message);
    });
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
    clearInterval(this.keepAlive);
    try { this.socket.close(); } catch (e) { /* ignore */ }
  }

  // Forget universes that are no longer patched.
  retain(universes) {
    const keep = new Set(universes);
    for (const u of [...this.lastData.keys()]) if (!keep.has(u)) this.lastData.delete(u);
  }
}

module.exports = { SacnSender, multicastAddress };
