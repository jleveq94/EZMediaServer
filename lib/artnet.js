// Minimal Art-Net 4 (ArtDmx) sender. No dependencies.
//
// Universe numbering: Art-Net counts universes from 0 (a 15-bit "port address" made of
// Net 0–127, Sub-Net 0–15 and Universe 0–15). Lighting desks and EZ Media Server count from 1,
// so by default app universe 1 goes out as Art-Net 0:0:0 (the same as most consoles).
'use strict';
const dgram = require('dgram');
const os = require('os');

const PORT = 6454;
const HEADER = Buffer.from('Art-Net\0', 'ascii');

/** Directed broadcast address of the network the given IPv4 address is on (e.g. 10.0.0.5/8 -> 10.255.255.255). */
function broadcastFor(ip) {
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if ((a.family === 'IPv4' || a.family === 4) && a.address === ip && a.netmask) {
        const i = ip.split('.').map(Number), m = a.netmask.split('.').map(Number);
        return i.map((v, k) => (v | (~m[k] & 255)) & 255).join('.');
      }
    }
  }
  return null;
}

/** First non-internal IPv4 address (used when no network adapter was picked). */
function firstLanAddress() {
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) if ((a.family === 'IPv4' || a.family === 4) && !a.internal) return a.address;
  }
  return null;
}

/** Port address (0–32767) for an app universe, given the numbering offset (1 = standard, 0 = same numbers). */
function portAddress(universe, offset = 1) {
  return Math.max(0, Math.min(32767, universe - offset));
}

function describePortAddress(pa) {
  return `${(pa >> 8) & 0x7f}:${(pa >> 4) & 0xf}:${pa & 0xf}`;
}

class ArtNetSender {
  constructor() {
    this.sequence = new Map();      // universe -> 1..255
    this.lastData = new Map();      // universe -> Buffer(512)
    this.lastSent = new Map();
    this.destinations = {};         // universe -> unicast ip (optional)
    this.config = { broadcast: '', offset: 1, interfaceIp: '' };
    this.packetsSent = 0;
    this.socket = null;
    this._open();
    // nodes hold their last look, but Art-Net expects a refresh at least every 4 s
    this.keepAlive = setInterval(() => this._keepAlive(), 250);
  }

  _open() {
    if (this.closed) return;
    if (this.socket) { try { this.socket.close(); } catch (e) { /* ignore */ } }
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.ready = false;
    sock.on('close', () => { if (this.socket === sock) this.ready = false; });
    sock.on('error', (err) => console.error('[Art-Net] socket error:', err.message));
    const onBound = () => {
      if (this.socket !== sock) return;
      try { sock.setBroadcast(true); } catch (err) { console.error('[Art-Net] broadcast not available:', err.message); }
      this.ready = true;
    };
    // send from the chosen network adapter, so broadcasts go out on the lighting network
    try {
      if (this.config.interfaceIp) sock.bind({ port: 0, address: this.config.interfaceIp }, onBound);
      else sock.bind(onBound);
    } catch (err) {
      sock.bind(onBound);
    }
    this.socket = sock;
  }

  configure(cfg = {}) {
    const oldIf = this.config.interfaceIp;
    if (cfg.destinations) this.destinations = cfg.destinations;
    for (const k of ['broadcast', 'offset', 'interfaceIp']) if (cfg[k] !== undefined) this.config[k] = cfg[k];
    this.config.offset = this.config.offset === 0 ? 0 : 1;
    if (this.config.interfaceIp !== oldIf) this._open();
  }

  /** Where broadcasts go: the address set in Settings, or the chosen network's broadcast address. */
  broadcastAddress() {
    const b = String(this.config.broadcast || '').trim();
    if (b) return b;
    const ip = this.config.interfaceIp || firstLanAddress();
    return (ip && broadcastFor(ip)) || '255.255.255.255';
  }

  buildPacket(universe, data) {
    const len = Math.max(2, Math.min(512, data.length + (data.length & 1))); // even length, 2..512
    const pkt = Buffer.alloc(18 + len);
    HEADER.copy(pkt, 0);
    pkt.writeUInt16LE(0x5000, 8);                 // OpDmx
    pkt.writeUInt16BE(14, 10);                    // protocol version 14
    const seq = ((this.sequence.get(universe) || 0) % 255) + 1; // 1..255 (0 = sequencing off)
    this.sequence.set(universe, seq);
    pkt.writeUInt8(seq, 12);
    pkt.writeUInt8(0, 13);                        // physical port
    const pa = portAddress(universe, this.config.offset);
    pkt.writeUInt8(pa & 0xff, 14);                // SubUni: sub-net (high nibble) + universe (low nibble)
    pkt.writeUInt8((pa >> 8) & 0x7f, 15);         // Net
    pkt.writeUInt16BE(len, 16);
    data.copy(pkt, 18, 0, Math.min(len, data.length));
    return pkt;
  }

  send(universe, data) {
    if (universe < 1 || universe > 32768) return;
    const buf = Buffer.alloc(512);
    data.copy(buf, 0, 0, Math.min(512, data.length));
    this.lastData.set(universe, buf);
    this._transmit(universe, buf);
  }

  _transmit(universe, buf) {
    if (!this.ready || this.closed) return;
    const pkt = this.buildPacket(universe, buf);
    const ip = this.destinations[universe] || this.broadcastAddress();
    try {
      this.socket.send(pkt, PORT, ip, (err) => {
        if (err) console.error(`[Art-Net] send to ${ip} failed:`, err.message);
      });
    } catch (err) {
      return; // socket closed while quitting / switching adapter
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

  retain(universes) {
    const keep = new Set(universes);
    for (const u of [...this.lastData.keys()]) if (!keep.has(u)) this.lastData.delete(u);
  }

  close() {
    this.closed = true;
    this.ready = false;
    clearInterval(this.keepAlive);
    try { this.socket.close(); } catch (e) { /* ignore */ }
  }
}

module.exports = { ArtNetSender, portAddress, describePortAddress, broadcastFor };
