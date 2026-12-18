// EZ Media Server – standalone desktop app (macOS, also runs on Windows/Linux).
'use strict';
const { app, BrowserWindow, screen, shell, dialog, powerSaveBlocker, session, systemPreferences, Menu, ipcMain } = require('electron');
const path = require('path');
const { startServer } = require('../server');

// Keep rendering and sACN timing steady even when the window is behind LightKey or another app.
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('force_high_performance_gpu');

// During a service an unexpected error must never pop up a dialog over the show:
// write it to a log file in the show folder instead and keep running.
const fs = require('fs');
function logError(kind, err) {
  const line = `[${new Date().toISOString()}] ${kind}: ${err && err.stack || err}\n`;
  console.error(line);
  try {
    const dir = path.join(app.getPath('documents'), 'EZ Media Server');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'error-log.txt'), line);
  } catch (e) { /* nothing more we can do */ }
}
process.on('uncaughtException', (err) => logError('Uncaught exception', err));
process.on('unhandledRejection', (err) => logError('Unhandled rejection', err));

let mainWindow = null;
let outputWindow = null;
let srv = null;

// Only one copy may run: two copies would send conflicting sACN.
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); } });

function userFolder() {
  return path.join(app.getPath('documents'), 'EZ Media Server');
}

function displaysInfo() {
  const primary = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((d, i) => ({
    id: d.id,
    label: `${d.label || 'Display ' + (i + 1)} – ${d.size.width}×${d.size.height}${d.id === primary ? ' (main screen)' : ''}`,
    primary: d.id === primary,
  }));
}

function outputWindowOptions(displayId) {
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  let target = displays.find((d) => String(d.id) === String(displayId));
  if (!target) target = displays.find((d) => d.id !== primary.id); // default: first external screen
  const external = target && target.id !== primary.id;
  const b = (target || primary).bounds;
  return {
    title: 'EZ Media Server – Output',
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    x: external ? b.x : b.x + 80, y: external ? b.y : b.y + 80,
    width: external ? b.width : 960, height: external ? b.height : 540,
    frame: !external,
    fullscreen: external,
    webPreferences: { backgroundThrottling: false },
  };
}

// File menu commands are carried out by the page (it holds the show).
function menuCommand(cmd) { if (mainWindow) mainWindow.webContents.send('ez:menu', cmd); }

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{
      label: app.name,
      submenu: [
        { role: 'about' },
        { label: 'Check for Updates…', click: () => mainWindow && mainWindow.webContents.send('ez:checkForUpdates') },
        { type: 'separator' }, { role: 'services' }, { type: 'separator' },
        { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' },
      ],
    }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Show', accelerator: 'CmdOrCtrl+N', click: () => menuCommand('new') },
        { label: 'Open Show…', accelerator: 'CmdOrCtrl+O', click: () => menuCommand('open') },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => menuCommand('save') },
        { label: 'Save As…', accelerator: 'Shift+CmdOrCtrl+S', click: () => menuCommand('saveAs') },
        { label: 'Backups…', click: () => menuCommand('backups') },
        { type: 'separator' },
        { label: 'Open Media Folder', click: () => shell.openPath(srv.mediaDir) },
        { label: 'Open Show Folder', click: () => shell.openPath(srv.dataDir) },
        ...(isMac ? [] : [{ label: 'Check for Updates…', click: () => mainWindow && mainWindow.webContents.send('ez:checkForUpdates') }]),
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createWindow() {
  const folder = userFolder();
  srv = await startServer({
    port: 0, host: '127.0.0.1',
    mediaDir: path.join(folder, 'Media'),
    dataDir: folder,
  });
  const url = `http://127.0.0.1:${srv.port}/`;

  // Allow camera / capture card access for our own page only.
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => {
    cb(wc.getURL().startsWith(url) && ['media', 'mediaKeySystem', 'fullscreen'].includes(permission));
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission, origin) => origin.startsWith(url.slice(0, -1)) && permission === 'media');
  if (process.platform === 'darwin') systemPreferences.askForMediaAccess('camera').catch(() => {});

  mainWindow = new BrowserWindow({
    title: 'EZ Media Server',
    width: 1440, height: 900, minWidth: 1000, minHeight: 650,
    backgroundColor: '#121418',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      backgroundThrottling: false,
      contextIsolation: true,
    },
  });
  mainWindow.once('ready-to-show', () => { mainWindow.maximize(); mainWindow.show(); });

  // Output window (opened from the page so it can receive the video feed).
  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (target.startsWith(url) && target.includes('output.html')) {
      const displayId = new URL(target).searchParams.get('display');
      return { action: 'allow', overrideBrowserWindowOptions: outputWindowOptions(displayId) };
    }
    shell.openExternal(target);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('did-create-window', (win) => {
    outputWindow = win;
    win.on('closed', () => { if (outputWindow === win) outputWindow = null; });
  });

  // Ask before quitting while lights are running.
  mainWindow.webContents.on('will-prevent-unload', (e) => {
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'question', buttons: ['Quit', 'Cancel'], defaultId: 1, cancelId: 1,
      message: 'Quit EZ Media Server?', detail: 'The lights will stop receiving video.',
    });
    if (choice === 0) e.preventDefault();
  });
  mainWindow.on('closed', () => { mainWindow = null; if (outputWindow && !outputWindow.isDestroyed()) outputWindow.close(); });

  buildMenu();
  if (process.env.EZ_SMOKE_TEST) mainWindow.webContents.on('console-message', (e) => console.log('PAGE:', e.level, e.message));
  await mainWindow.loadURL(url);

  // `EZ_SMOKE_TEST=1` launches, checks the page came up and talks to the server, then quits (used by CI).
  if (process.env.EZ_SMOKE_TEST) {
    setTimeout(async () => {
      try {
        const status = await mainWindow.webContents.executeJavaScript('document.querySelector("#statusText").textContent');
        const clips = await mainWindow.webContents.executeJavaScript('document.querySelectorAll(".clip").length');
        await mainWindow.webContents.executeJavaScript('document.querySelector("#btnOutput").click()', true);
        await new Promise((r) => setTimeout(r, 1500));
        const outputOk = !!outputWindow && await outputWindow.webContents.executeJavaScript('!!document.querySelector("video").srcObject');
        console.log(`SMOKE_TEST url=${url} folder=${folder} status="${status}" clips=${clips} output=${outputOk}`);
        process.exitCode = status.includes('Connected') && clips > 0 && outputOk ? 0 : 1;
      } catch (err) { console.log('SMOKE_TEST failed', err); process.exitCode = 1; }
      mainWindow.webContents.removeAllListeners('will-prevent-unload');
      app.exit(process.exitCode);
    }, 4000);
  }
}

ipcMain.handle('ez:displays', () => displaysInfo());
ipcMain.handle('ez:folders', () => ({ media: srv.mediaDir, show: srv.dataDir }));
ipcMain.handle('ez:openFolder', (e, which) => shell.openPath(
  which === 'media' ? srv.mediaDir : which === 'shows' ? srv.store.showsDir : which === 'backups' ? srv.store.backupsDir : srv.dataDir));

app.whenReady().then(() => {
  // Stop macOS App Nap / sleep from slowing the show down.
  powerSaveBlocker.start('prevent-app-suspension');
  powerSaveBlocker.start('prevent-display-sleep');
  createWindow().catch((err) => {
    dialog.showErrorBox('EZ Media Server could not start', String(err && err.stack || err));
    app.quit();
  });
});

app.on('window-all-closed', () => { if (srv) srv.close(); app.quit(); });
app.on('will-quit', () => { if (srv) srv.close(); });
