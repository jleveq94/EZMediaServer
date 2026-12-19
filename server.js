#!/usr/bin/env node
// EZ Media Server – a simple media server that pixel-maps video onto lights over sACN.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { exec } = require('child_process');
const { SacnSender, SacnReceiver } = require('./lib/sacn');
const { ArtNetSender } = require('./lib/artnet');
const { handleUpgrade } = require('./lib/websocket');
const { ShowStore } = require('./lib/showstore');
const { OscReceiver } = require('./lib/osc');

const APP_VERSION = require('./package.json').version;
const UPDATE_REPO = 'jleveq94/EZMediaServer';

/** Compares "1.2.10" style versions: >0 when a is newer than b. */
function compareVersions(a, b) {
  const pa = String(a).split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.ico': 'image/x-icon',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.ogv': 'video/ogg', '.mkv': 'video/x-matroska',
};
const MEDIA_EXT = new Set(['.mp4', '.m4v', '.mov', '.webm', '.ogv', '.mkv', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp']);

// Starts the web + sACN server. Used by the command line (npm start) and the Mac app.
function startServer(opts = {}) {
  const PORT = opts.port ?? (Number(process.env.PORT) || 8080);
  const HOST = opts.host || process.env.HOST || '127.0.0.1';
  const MEDIA_DIR = opts.mediaDir || path.join(__dirname, 'media');
  const DATA_DIR = opts.dataDir || path.join(__dirname, 'data');
  const SHOW_FILE = path.join(DATA_DIR, 'show.json');
  const PHOTO_DIR = path.join(DATA_DIR, 'Stage Photos'); // reference photos for the Stage Designer
  for (const d of [MEDIA_DIR, DATA_DIR, PHOTO_DIR]) fs.mkdirSync(d, { recursive: true });
  const store = new ShowStore(DATA_DIR);
  const backupTimer = setInterval(() => { try { store.tick(); } catch (e) { console.error('[backup]', e.message); } }, 15000);
  backupTimer.unref?.();
  const sacn = new SacnSender();
  const sacnIn = new SacnReceiver(sacn.cid); // ignores our own output
  const artnet = new ArtNetSender();
  const osc = new OscReceiver();
  // which protocol(s) each universe goes out on: { [universe]: { sacn: bool, artnet: bool } }
  // (a universe with no entry goes out on sACN, as before Art-Net existed)
  let routes = {};
  let closing = false;
  let updateCache = null; // { at, data }

  // Asks GitHub for the newest published release and compares it with this version.
  async function checkForUpdate(force) {
    if (!force && updateCache && Date.now() - updateCache.at < 10 * 60 * 1000) return updateCache.data;
    const current = APP_VERSION;
    const r = await fetch(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
      headers: { 'User-Agent': 'EZMediaServer-update-check', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw new Error(r.status === 404 ? 'No releases published yet' : `GitHub answered ${r.status}`);
    const rel = await r.json();
    const latest = String(rel.tag_name || '').replace(/^v/, '');
    // the download for this Mac: Apple Silicon (arm64) or Intel (x64)
    const dmgs = (rel.assets || []).filter((a) => /\.dmg$/i.test(a.name));
    const dmg = dmgs.find((a) => a.name.includes(`-${process.arch}.`)) || dmgs.find((a) => a.name.includes('-arm64.')) || dmgs[0];
    const data = {
      current, latest, newer: compareVersions(latest, current) > 0,
      page: rel.html_url, download: dmg ? dmg.browser_download_url : rel.html_url,
      notes: String(rel.body || '').slice(0, 4000), published: rel.published_at,
    };
    updateCache = { at: Date.now(), data };
    return data;
  }

  // ---------- helpers ----------
  function sendJson(res, code, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(body);
  }

  function readBody(req, limit = 10 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
      const chunks = []; let size = 0;
      req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  function safeName(name) {
    const base = path.basename(String(name || '')).replace(/[^\w.\- ()]+/g, '_').trim();
    return base && !base.startsWith('.') ? base : null;
  }

  function serveFile(req, res, file) {
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404); res.end('Not found'); return; }
      const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
      const range = req.headers.range;
      if (range) { // needed for video seeking / looping
        const m = /bytes=(\d*)-(\d*)/.exec(range);
        let start = m && m[1] ? parseInt(m[1], 10) : 0;
        let end = m && m[2] ? parseInt(m[2], 10) : st.size - 1;
        if (m && !m[1] && m[2]) { start = Math.max(0, st.size - parseInt(m[2], 10)); end = st.size - 1; }
        if (start >= st.size || end >= st.size || start > end) {
          res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); res.end(); return;
        }
        res.writeHead(206, {
          'Content-Type': type, 'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1,
        });
        fs.createReadStream(file, { start, end }).pipe(res);
      } else {
        res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' });
        if (req.method === 'HEAD') res.end(); else fs.createReadStream(file).pipe(res);
      }
    });
  }

  function listMedia() {
    return fs.readdirSync(MEDIA_DIR)
      .filter((f) => MEDIA_EXT.has(path.extname(f).toLowerCase()))
      .map((f) => {
        const st = fs.statSync(path.join(MEDIA_DIR, f));
        const ext = path.extname(f).toLowerCase();
        const kind = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'].includes(ext) ? 'image' : 'video';
        return { name: f, url: '/media/' + encodeURIComponent(f), kind, size: st.size };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  function listInterfaces() {
    const out = [];
    for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
      for (const a of addrs || []) if (a.family === 'IPv4' || a.family === 4) out.push({ name, address: a.address, internal: a.internal });
    }
    return out;
  }

  // ---------- HTTP ----------
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const p = decodeURIComponent(url.pathname);
    try {
      if (p === '/api/show' && req.method === 'GET') {
        if (!fs.existsSync(SHOW_FILE)) return sendJson(res, 200, null);
        return sendJson(res, 200, JSON.parse(fs.readFileSync(SHOW_FILE, 'utf8')));
      }
      if (p === '/api/show' && req.method === 'PUT') {
        const body = await readBody(req, 64 * 1024 * 1024);
        const project = store.writeWorking(body.toString('utf8'), { baseline: url.searchParams.has('baseline') });
        return sendJson(res, 200, { ok: true, project });
      }
      // ---- show files: save, save as, open, new, backups
      if (p.startsWith('/api/project') || p.startsWith('/api/backups')) {
        const body = req.method === 'POST' ? await readBody(req) : null;
        const args = body && body.length ? JSON.parse(body.toString('utf8')) : {};
        try {
          if (p === '/api/project' && req.method === 'GET') return sendJson(res, 200, store.status());
          if (p === '/api/projects' && req.method === 'GET') return sendJson(res, 200, store.list());
          if (p === '/api/project/save' && req.method === 'POST') return sendJson(res, 200, store.save(args.name, { overwrite: !!args.overwrite }));
          if (p === '/api/project/open' && req.method === 'POST') return sendJson(res, 200, store.open(args.name));
          if (p === '/api/project/new' && req.method === 'POST') return sendJson(res, 200, store.newShow());
          if (p === '/api/project/options' && req.method === 'POST') return sendJson(res, 200, store.setOptions(args));
          if (p === '/api/backups' && req.method === 'GET') return sendJson(res, 200, store.backups());
          if (p === '/api/backups/now' && req.method === 'POST') return sendJson(res, 200, { backup: store.backup(), project: store.status() });
          if (p === '/api/backups/restore' && req.method === 'POST') return sendJson(res, 200, store.restore(args.show, args.file));
        } catch (err) {
          const code = err.code === 'EXISTS' ? 409 : err.code === 'NOT_FOUND' ? 404 : 400;
          return sendJson(res, code, { error: err.message, code: err.code || 'ERROR' });
        }
      }
      if (p === '/api/update' && req.method === 'GET') {
        try { return sendJson(res, 200, await checkForUpdate(url.searchParams.has('force'))); }
        catch (e) { return sendJson(res, 200, { current: APP_VERSION, error: e.message || String(e) }); }
      }
      if (p === '/api/media' && req.method === 'GET') return sendJson(res, 200, listMedia());
      if (p === '/api/upload' && req.method === 'POST') {
        const name = safeName(url.searchParams.get('name'));
        if (!name || !MEDIA_EXT.has(path.extname(name).toLowerCase())) return sendJson(res, 400, { error: 'Unsupported file type' });
        let target = path.join(MEDIA_DIR, name);
        for (let i = 2; fs.existsSync(target); i++) {
          const ext = path.extname(name);
          target = path.join(MEDIA_DIR, `${path.basename(name, ext)} (${i})${ext}`);
        }
        const out = fs.createWriteStream(target);
        req.pipe(out);
        out.on('finish', () => sendJson(res, 200, { ok: true, name: path.basename(target) }));
        out.on('error', (e) => sendJson(res, 500, { error: e.message }));
        return;
      }
      if (p.startsWith('/api/media/') && req.method === 'DELETE') {
        const name = safeName(p.slice('/api/media/'.length));
        if (!name) return sendJson(res, 400, { error: 'bad name' });
        fs.rmSync(path.join(MEDIA_DIR, name), { force: true });
        return sendJson(res, 200, { ok: true });
      }
      if (p === '/api/interfaces') return sendJson(res, 200, listInterfaces());
      if (p === '/api/status') return sendJson(res, 200, { packetsSent: sacn.packetsSent + artnet.packetsSent, universes: [...sacn.lastData.keys()], artnetUniverses: [...artnet.lastData.keys()] });

      if (p === '/api/stage-photo' && req.method === 'POST') {
        const name = safeName(url.searchParams.get('name'));
        if (!name || !/\.(jpe?g|png|webp)$/i.test(name)) return sendJson(res, 400, { error: 'Unsupported file type' });
        const body = await readBody(req, 40 * 1024 * 1024);
        const ext = path.extname(name).toLowerCase();
        const file = `${path.basename(name, ext).slice(0, 60)}-${Date.now().toString(36)}${ext}`;
        fs.writeFileSync(path.join(PHOTO_DIR, file), body);
        return sendJson(res, 200, { ok: true, file });
      }
      if (p.startsWith('/stage-photos/')) {
        const name = safeName(p.slice('/stage-photos/'.length));
        if (!name) { res.writeHead(404); res.end(); return; }
        return serveFile(req, res, path.join(PHOTO_DIR, name));
      }
      if (p.startsWith('/media/')) {
        const name = safeName(p.slice('/media/'.length));
        if (!name) { res.writeHead(404); res.end(); return; }
        return serveFile(req, res, path.join(MEDIA_DIR, name));
      }
      // static files
      let file = path.normalize(path.join(PUBLIC_DIR, p === '/' ? 'index.html' : p));
      if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end(); return; }
      return serveFile(req, res, file);
    } catch (err) {
      console.error(err);
      sendJson(res, 500, { error: err.message });
    }
  });

  // ---------- WebSocket: the control page streams DMX frames here ----------
  // Binary message: repeated [uint16 universe][uint16 length][length bytes of DMX]
  // Text message:   {"type":"config","sacn":{...}}
  const clients = new Set();
  server.on('upgrade', (req, socket) => {
    if (!req.url.startsWith('/ws')) { socket.destroy(); return; }
    handleUpgrade(req, socket, (ws) => {
      clients.add(ws);
      ws.on('close', () => clients.delete(ws));
      ws.on('message', (msg, isBinary) => {
        if (closing) return; // shutting down: ignore late frames from the page
        if (isBinary) {
          const seenSacn = [], seenArt = [];
          let off = 0;
          while (off + 4 <= msg.length) {
            const universe = msg.readUInt16BE(off);
            const len = msg.readUInt16BE(off + 2);
            off += 4;
            const data = msg.subarray(off, off + len);
            const r = routes[universe];
            if (!r || r.sacn) { sacn.send(universe, data); seenSacn.push(universe); }
            if (r && r.artnet) { artnet.send(universe, data); seenArt.push(universe); }
            off += len;
          }
          sacn.retain(seenSacn);
          artnet.retain(seenArt);
        } else {
          try {
            const data = JSON.parse(msg);
            if (data.type === 'config' && data.sacn) sacn.configure(data.sacn);
            if (data.type === 'config' && data.routes) routes = data.routes;
            if (data.type === 'config' && data.artnet) artnet.configure({ ...data.artnet, interfaceIp: data.sacn?.interfaceIp ?? artnet.config.interfaceIp });
            if (data.type === 'config' && data.control) sacnIn.configure({ ...data.control, interfaceIp: data.sacn?.interfaceIp ?? sacnIn.config.interfaceIp });
            if (data.type === 'config' && data.osc) osc.configure(data.osc);
          } catch (e) { /* ignore bad message */ }
        }
      });
    });
  });

  // Forward incoming control DMX to the page.
  // The receiver only reports changes, so each one goes to the page straight away.
  sacnIn.on('dmx', (cur) => {
    const msg = JSON.stringify({ type: 'dmxin', universe: sacnIn.config.universe, source: cur.name, data: [...cur.data] });
    for (const c of clients) c.send(msg);
  });

  // OSC messages go to the page straight away too.
  osc.on('message', (m) => {
    const msg = JSON.stringify({ type: 'osc', address: m.address, args: m.args, from: m.from });
    for (const c of clients) c.send(msg);
  });

  let lastCount = 0;
  const statusTimer = setInterval(() => {
    const total = sacn.packetsSent + artnet.packetsSent;
    const pps = total - lastCount;
    lastCount = total;
    const msg = JSON.stringify({
      type: 'status', packetsPerSec: pps, universes: sacn.lastData.size, artnetUniverses: artnet.lastData.size,
      artnetBroadcast: artnet.lastData.size ? artnet.broadcastAddress() : '', input: sacnIn.status(), osc: osc.status(),
    });
    for (const c of clients) c.send(msg);
  }, 1000);

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, HOST, () => {
      const port = server.address().port;
      resolve({
        port, server, sacn, artnet, osc, store, mediaDir: MEDIA_DIR, dataDir: DATA_DIR,
        close: () => {
          if (closing) return;
          closing = true;
          clearInterval(statusTimer);
          clearInterval(backupTimer);
          for (const c of clients) c.close();
          clients.clear();
          sacn.close(); sacnIn.close(); artnet.close(); osc.close();
          server.close();
        },
      });
    });
  });
}

module.exports = { startServer, compareVersions, APP_VERSION };

if (require.main === module) {
  startServer().then(({ port }) => {
    const url = `http://localhost:${port}`;
    console.log('');
    console.log('  EZ Media Server is running.');
    console.log(`  Open ${url} in Chrome or Edge.`);
    console.log('  Press Ctrl+C to stop.');
    console.log('');
    if (!process.env.NO_BROWSER) {
      const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
      exec(cmd, () => {});
    }
  }).catch((err) => {
    console.error(err.code === 'EADDRINUSE' ? 'Port already in use – is EZ Media Server already running?' : err);
    process.exit(1);
  });
}
