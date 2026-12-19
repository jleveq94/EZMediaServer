'use strict';
// OSC input over UDP: AbleSet, Ableton (via Max/OSC devices), QLab, TouchOSC and consoles can
// send messages like /ez/cue/go or /ez/layer/1/clip 3. Each message is handed to the page.
const dgram = require('dgram');
const { EventEmitter } = require('events');

/** Reads a 4-byte padded OSC string at off. Returns [string, next offset]. */
function readString(buf, off) {
  let end = off;
  while (end < buf.length && buf[end] !== 0) end++;
  const str = buf.toString('utf8', off, end);
  return [str, (end + 4) & ~3];
}

/**
 * Parses one OSC packet (a message or a bundle) into a list of { address, args }.
 * Unknown argument types stop the reading of that message; bad packets give [].
 */
function parseOsc(buf, out = []) {
  try {
    if (buf.length < 4) return out;
    if (buf.toString('ascii', 0, 8) === '#bundle\0') {
      let off = 16; // "#bundle\0" + 8-byte time tag
      while (off + 4 <= buf.length) {
        const size = buf.readInt32BE(off); off += 4;
        if (size <= 0 || off + size > buf.length) break;
        parseOsc(buf.subarray(off, off + size), out);
        off += size;
      }
      return out;
    }
    let [address, off] = readString(buf, 0);
    if (!address.startsWith('/')) return out;
    const args = [];
    if (off < buf.length && buf[off] === 0x2c) { // ','
      let tags; [tags, off] = readString(buf, off);
      for (const t of tags.slice(1)) {
        if (t === 'i') { args.push(buf.readInt32BE(off)); off += 4; }
        else if (t === 'f') { args.push(buf.readFloatBE(off)); off += 4; }
        else if (t === 'd') { args.push(buf.readDoubleBE(off)); off += 8; }
        else if (t === 'h') { args.push(Number(buf.readBigInt64BE(off))); off += 8; }
        else if (t === 's' || t === 'S') { let v; [v, off] = readString(buf, off); args.push(v); }
        else if (t === 'T') args.push(true);
        else if (t === 'F') args.push(false);
        else if (t === 'N' || t === 'I') args.push(null);
        else if (t === 'b') { const n = buf.readInt32BE(off); off += 4 + ((n + 3) & ~3); }
        else break;
      }
    }
    out.push({ address, args });
  } catch (e) { /* truncated packet: keep what was read */ }
  return out;
}

/** Builds an OSC message (used by the tests, and handy for sending replies). */
function buildOsc(address, args = []) {
  const str = (s) => { const b = Buffer.from(s + '\0', 'utf8'); return Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]); };
  let tags = ',';
  const parts = [];
  for (const a of args) {
    if (typeof a === 'string') { tags += 's'; parts.push(str(a)); }
    else if (typeof a === 'boolean') tags += a ? 'T' : 'F';
    else if (Number.isInteger(a)) { tags += 'i'; const b = Buffer.alloc(4); b.writeInt32BE(a); parts.push(b); }
    else { tags += 'f'; const b = Buffer.alloc(4); b.writeFloatBE(Number(a)); parts.push(b); }
  }
  return Buffer.concat([str(address), str(tags), ...parts]);
}

class OscReceiver extends EventEmitter {
  constructor() {
    super();
    this.config = { enabled: false, port: 7000 };
    this.socket = null;
    this.error = '';
    this.count = 0;
    this.last = null; // { address, args, from, at }
  }
  configure(cfg = {}) {
    const next = { enabled: !!cfg.enabled, port: Math.max(1, Math.min(65535, Number(cfg.port) || 7000)) };
    if (next.enabled === this.config.enabled && next.port === this.config.port && (this.socket || !next.enabled)) return;
    this.config = next;
    this._close();
    if (next.enabled) this._open();
  }
  _open() {
    this.error = '';
    const sock = dgram.createSocket({ type: 'udp4' }) // no port sharing: another app on the port is reported;
    sock.on('error', (err) => {
      this.error = err.code === 'EADDRINUSE' ? `Port ${this.config.port} is already used by another app` : err.message;
      if (this.socket === sock) { this.socket = null; try { sock.close(); } catch (e) { /* closed */ } }
    });
    sock.on('message', (msg, rinfo) => {
      for (const m of parseOsc(msg)) {
        this.count++;
        this.last = { ...m, from: rinfo.address, at: Date.now() };
        this.emit('message', { ...m, from: rinfo.address });
      }
    });
    sock.bind(this.config.port);
    this.socket = sock;
  }
  _close() {
    if (this.socket) { try { this.socket.close(); } catch (e) { /* closed */ } }
    this.socket = null;
  }
  status() {
    return {
      enabled: this.config.enabled, port: this.config.port, listening: !!this.socket && !this.error, error: this.error,
      count: this.count, last: this.last ? { address: this.last.address, args: this.last.args, from: this.last.from, ago: Date.now() - this.last.at } : null,
    };
  }
  close() { this._close(); this.removeAllListeners(); }
}

module.exports = { OscReceiver, parseOsc, buildOsc };
