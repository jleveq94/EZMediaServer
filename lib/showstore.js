// Show files: named shows, auto save and timed backups.
//
//   <data>/show.json      the working copy: every change lands here at once, so nothing is lost
//   <data>/project.json   which show is loaded, auto save on/off, backup interval, unsaved changes
//   <data>/Shows/<name>.json            saved shows (Save, Save As, or auto save)
//   <data>/Backups/<name>/<name> <date time>.json   timed backups, newest BACKUP_KEEP kept per show
'use strict';
const fs = require('fs');
const path = require('path');

const BACKUP_KEEP = 50;
const UNTITLED = 'Untitled';

/** A show name that is safe as a file name ("" when nothing usable is left). */
function cleanShowName(name) {
  return String(name ?? '')
    .replace(/[/\\:*?"<>|\x00-\x1f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+/, '')
    .replace(/\.json$/i, '')
    .slice(0, 80)
    .trim();
}

const pad = (n) => String(n).padStart(2, '0');
/** "2026-12-18 10.40.05" in local time (no colons, so it works as a file name on every system). */
function stamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}.${pad(d.getSeconds())}`;
}

function writeAtomic(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

class ShowStore {
  constructor(dataDir, { now = () => Date.now() } = {}) {
    this.dataDir = dataDir;
    this.showFile = path.join(dataDir, 'show.json');
    this.stateFile = path.join(dataDir, 'project.json');
    this.showsDir = path.join(dataDir, 'Shows');
    this.backupsDir = path.join(dataDir, 'Backups');
    for (const d of [dataDir, this.showsDir, this.backupsDir]) fs.mkdirSync(d, { recursive: true });
    this.now = now;
    this.state = { name: null, autosave: true, backupMinutes: 10, dirty: false, savedAt: null, changedAt: null, backedUpAt: null };
    try { Object.assign(this.state, JSON.parse(fs.readFileSync(this.stateFile, 'utf8'))); } catch (e) { /* first run */ }
    if (this.state.name && !fs.existsSync(this.fileFor(this.state.name))) {
      // the saved show was moved or deleted: keep working on the copy, as unsaved
      this.state.dirty = true;
    }
    this.lastBackupCheck = now(); // the first timed backup comes one interval after starting
  }

  fileFor(name) { return path.join(this.showsDir, cleanShowName(name) + '.json'); }
  persist() { writeAtomic(this.stateFile, JSON.stringify(this.state, null, 2)); }

  status() {
    const s = this.state;
    return {
      name: s.name, autosave: !!s.autosave, backupMinutes: Number(s.backupMinutes) || 0,
      dirty: !!s.dirty || !s.name, savedAt: s.savedAt, backedUpAt: s.backedUpAt,
      showsDir: this.showsDir, backupsDir: this.backupsDir,
    };
  }

  readWorking() {
    try { return fs.readFileSync(this.showFile, 'utf8'); } catch (e) { return null; }
  }

  /**
   * A change from the page. Writes the working copy; with auto save on and a named show, the show file too.
   * baseline: just store it (the page tidied up a show it has just loaded), leaving saved/unsaved as it is.
   */
  writeWorking(text, { baseline = false } = {}) {
    JSON.parse(text); // must be valid JSON
    const same = this.readWorking() === text;
    writeAtomic(this.showFile, text);
    if (baseline || same) return this.status();
    const s = this.state;
    s.changedAt = this.now();
    if (s.autosave && s.name) this._writeShowFile(s.name, text);
    else s.dirty = true;
    this.persist();
    return this.status();
  }

  _writeShowFile(name, text) {
    writeAtomic(this.fileFor(name), text);
    this.state.name = cleanShowName(name);
    this.state.dirty = false;
    this.state.savedAt = this.now();
  }

  /** Save (no name) or Save As (name). Returns the status, or throws with .code 'NEEDS_NAME' / 'EXISTS'. */
  save(name, { overwrite = false } = {}) {
    const target = name === undefined || name === null ? this.state.name : cleanShowName(name);
    if (!target) throw Object.assign(new Error('Give the show a name first'), { code: 'NEEDS_NAME' });
    const renaming = !this.state.name || target.toLowerCase() !== this.state.name.toLowerCase();
    if (renaming && !overwrite && fs.existsSync(this.fileFor(target))) {
      throw Object.assign(new Error(`A show called "${target}" already exists`), { code: 'EXISTS' });
    }
    const text = this.readWorking();
    if (text === null) throw new Error('There is no show to save yet');
    this._writeShowFile(target, text);
    this.persist();
    return this.status();
  }

  list() {
    let files = [];
    try { files = fs.readdirSync(this.showsDir); } catch (e) { /* none */ }
    return files.filter((f) => f.toLowerCase().endsWith('.json') && !f.startsWith('.')).map((f) => {
      const st = fs.statSync(path.join(this.showsDir, f));
      return { name: f.slice(0, -5), modified: st.mtimeMs, size: st.size };
    }).sort((a, b) => b.modified - a.modified);
  }

  /** Makes another saved show the working copy. Unsaved changes are backed up first. */
  open(name) {
    const file = this.fileFor(name);
    if (!cleanShowName(name) || !fs.existsSync(file)) throw Object.assign(new Error('That show was not found'), { code: 'NOT_FOUND' });
    const text = fs.readFileSync(file, 'utf8');
    JSON.parse(text);
    this._backupIfUnsaved('before opening another show');
    writeAtomic(this.showFile, text);
    Object.assign(this.state, { name: cleanShowName(name), dirty: false, savedAt: fs.statSync(file).mtimeMs, changedAt: this.now() });
    this.persist();
    return { status: this.status(), show: JSON.parse(text) };
  }

  /** Starts an untitled show (the page sends its contents next). Unsaved changes are backed up first. */
  newShow() {
    this._backupIfUnsaved('before starting a new show');
    Object.assign(this.state, { name: null, dirty: false, savedAt: null, changedAt: this.now() });
    this.persist();
    return this.status();
  }

  setOptions({ autosave, backupMinutes } = {}) {
    const s = this.state;
    if (autosave !== undefined) s.autosave = !!autosave;
    if (backupMinutes !== undefined) s.backupMinutes = Math.max(0, Math.min(24 * 60, Math.round(Number(backupMinutes) || 0)));
    // turning auto save on saves what is waiting
    if (autosave && s.name && s.dirty) { const t = this.readWorking(); if (t !== null) this._writeShowFile(s.name, t); }
    this.persist();
    return this.status();
  }

  _backupIfUnsaved(why) {
    const s = this.state;
    if (this.readWorking() !== null && (s.dirty || !s.name)) this.backup(why);
  }

  /** Copies the working copy into Backups/<show>/ and keeps the newest BACKUP_KEEP there. */
  backup() {
    const text = this.readWorking();
    if (text === null) return null;
    const show = cleanShowName(this.state.name) || UNTITLED;
    const dir = path.join(this.backupsDir, show);
    fs.mkdirSync(dir, { recursive: true });
    let file = `${show} ${stamp(new Date(this.now()))}.json`;
    for (let i = 2; fs.existsSync(path.join(dir, file)); i++) file = `${show} ${stamp(new Date(this.now()))} (${i}).json`;
    writeAtomic(path.join(dir, file), text);
    const old = fs.readdirSync(dir).filter((f) => f.endsWith('.json'))
      .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t || (a.f < b.f ? 1 : -1));
    for (const { f } of old.slice(BACKUP_KEEP)) fs.rmSync(path.join(dir, f), { force: true });
    this.state.backedUpAt = this.now();
    this.persist();
    return { show, file };
  }

  backups() {
    const out = [];
    let dirs = [];
    try { dirs = fs.readdirSync(this.backupsDir, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch (e) { /* none */ }
    for (const d of dirs) {
      for (const f of fs.readdirSync(path.join(this.backupsDir, d.name))) {
        if (!f.endsWith('.json')) continue;
        const st = fs.statSync(path.join(this.backupsDir, d.name, f));
        out.push({ show: d.name, file: f, time: st.mtimeMs, size: st.size });
      }
    }
    return out.sort((a, b) => b.time - a.time);
  }

  /** Loads a backup as the working copy (unsaved, so Save puts it back into its show). */
  restore(show, file) {
    const dirName = cleanShowName(show), fileName = path.basename(String(file || ''));
    const full = path.join(this.backupsDir, dirName, fileName);
    if (!dirName || !fileName.endsWith('.json') || fileName.startsWith('.') || !fs.existsSync(full)) {
      throw Object.assign(new Error('That backup was not found'), { code: 'NOT_FOUND' });
    }
    const text = fs.readFileSync(full, 'utf8');
    JSON.parse(text);
    this._backupIfUnsaved('before restoring a backup');
    writeAtomic(this.showFile, text);
    Object.assign(this.state, { name: dirName === UNTITLED ? null : dirName, dirty: true, changedAt: this.now() });
    this.persist();
    return { status: this.status(), show: JSON.parse(text) };
  }

  /** Call regularly: makes the timed backup when one is due and something changed since the last one. */
  tick() {
    const s = this.state, mins = Number(s.backupMinutes) || 0;
    if (!mins) return null;
    const now = this.now();
    if (now - this.lastBackupCheck < mins * 60000) return null;
    this.lastBackupCheck = now;
    if (!s.changedAt || (s.backedUpAt && s.changedAt <= s.backedUpAt)) return null; // nothing new
    return this.backup();
  }
}

module.exports = { ShowStore, cleanShowName, BACKUP_KEEP };
