// Gemstone ERP — Electron main process (v1.0.10).
//
// AUTO-UPDATE — BUTTON-TRIGGERED, RESTART-FREE, NO NSIS (v1.0.10+):
// The NSIS installer is used ONLY for a first-time install. Normal updates
// never run an installer, never restart the app, and never show the NSIS
// dialog ("Gemstone ERP cannot be closed. Please close it manually and
// click Retry").
//
// How it works:
//   * The user opens System -> Update and clicks "Check for Updates".
//     Nothing happens automatically on launch — no launch check, no timer.
//   * The app fetches update.json from GitHub (repo root, raw URL) and
//     compares its version with the current version.
//   * If a newer version exists, it downloads the new renderer — the whole
//     ERP is one HTML file — verifies its SHA-512, saves it under the
//     app-data folder, and reloads the app window to the new renderer.
//     No app restart. The Update page shows checking -> downloading (with
//     %) -> updated, and the new version number after reload.
//   * User data is never touched. localStorage/sessionStorage are backed up
//     before the reload and restored after it, then the window reloads once
//     more so the app boots with its data.
//   * If an update ever changes main.js/preload.js (the Electron side),
//     update.json marks it "mainChanged": true. That is a separate,
//     explicit case: the app downloads the new app.asar instead and shows a
//     "Restart required" state with a Restart button, which swaps the asar
//     after the app quits (small .bat script, no installer). Normal content
//     updates are always restart-free.
// Test override: GEMSTONE_UPDATE_BASE_URL (base serving update.json /
// latest.yml / .asar), GEMSTONE_UPDATE_INFO_URL (full update.json URL).

const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const https = require('https');
const http = require('http');
const { spawn } = require('child_process');

const UPDATE_INFO_URL =
  process.env.GEMSTONE_UPDATE_INFO_URL ||
  'https://raw.githubusercontent.com/sbhan3967-png/gemstone-erp/main/update.json';
const UPDATE_BASE_URL =
  process.env.GEMSTONE_UPDATE_BASE_URL ||
  'https://github.com/sbhan3967-png/gemstone-erp/releases/latest/download';
const UPDATE_ASAR_PREFIX = 'Gemstone-ERP-Update-';

let mainWindow;
let updateInstalling = false; // true while a restart-required asar swap is starting
let updateInFlight = false; // true while a check/download/apply is running
let pendingAsarPath = '';
let pendingVersion = '';
let lastUpdateStatus = {
  state: 'idle',
  currentVersion: app.getVersion(),
  latestVersion: '',
  updateAvailable: false,
  percent: 0,
  transferred: 0,
  total: 0,
  message: 'Press Check for Updates to see if a new version is available.',
};

function emitUpdateStatus(patch) {
  lastUpdateStatus = Object.assign({}, lastUpdateStatus, patch, {
    currentVersion: getCurrentVersion(),
  });
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('gemstone:update-status', lastUpdateStatus);
  }
}

// ---------- small helpers (pure, testable) ----------
function compareVersions(a, b) {
  const pa = String(a || '0').replace(/^v/, '').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b || '0').replace(/^v/, '').split('.').map((x) => parseInt(x, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

function parseLatestYml(text) {
  const m = String(text || '').match(/^\s*version:\s*([0-9][0-9A-Za-z.\-+]*)\s*$/m);
  return m ? m[1] : '';
}

function sha512File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha512');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('base64')));
  });
}

function fetchUrl(url, redirectsLeft) {
  if (redirectsLeft === undefined) redirectsLeft = 5;
  return new Promise((resolve, reject) => {
    const lib = String(url).startsWith('https:') ? https : http;
    const req = lib.get(url, { headers: { 'User-Agent': 'Gemstone-ERP-Updater' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
        const next = new URL(res.headers.location, url).toString();
        res.resume();
        fetchUrl(next, redirectsLeft - 1).then(resolve, reject);
        return;
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(new Error('Update request timed out')));
  });
}

function downloadFile(url, destPath, onProgress) {
  return new Promise((resolve, reject) => {
    const attempt = (u, redirectsLeft) => {
      const lib = String(u).startsWith('https:') ? https : http;
      const req = lib.get(u, { headers: { 'User-Agent': 'Gemstone-ERP-Updater' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
          res.resume();
          attempt(new URL(res.headers.location, u).toString(), redirectsLeft - 1);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error('Download failed, HTTP ' + res.statusCode));
          return;
        }
        const total = parseInt(res.headers['content-length'] || '0', 10) || 0;
        let transferred = 0;
        const out = fs.createWriteStream(destPath);
        res.on('data', (chunk) => {
          transferred += chunk.length;
          if (onProgress) onProgress(transferred, total);
        });
        res.pipe(out);
        out.on('finish', () => out.close(() => resolve({ transferred, total })));
        out.on('error', reject);
        res.on('error', reject);
      });
      req.on('error', reject);
      req.setTimeout(0);
    };
    attempt(url, 5);
  });
}

// ---------- applied renderer version ----------
function appliedUpdateFile() {
  return path.join(app.getPath('userData'), 'applied-update.json');
}

function readAppliedVersion() {
  try {
    const j = JSON.parse(fs.readFileSync(appliedUpdateFile(), 'utf8'));
    return j && j.version ? String(j.version) : '';
  } catch (e) {
    return '';
  }
}

// The version the user is actually running: the applied renderer version
// when it is newer than the packaged app version, else the app version.
function getCurrentVersion() {
  const applied = readAppliedVersion();
  if (applied && compareVersions(applied, app.getVersion()) > 0) return applied;
  return app.getVersion();
}

function downloadedRendererDir() {
  return path.join(app.getPath('userData'), 'renderer');
}

function downloadedRendererPath() {
  return path.join(downloadedRendererDir(), 'index.html');
}

// Use the downloaded renderer only when its version is at least the
// packaged version (so a fresh install of a newer build is never shadowed
// by an older downloaded renderer).
function getRendererPath() {
  const applied = readAppliedVersion();
  const dl = downloadedRendererPath();
  if (applied && compareVersions(applied, app.getVersion()) >= 0 && fs.existsSync(dl)) return dl;
  return path.join(__dirname, 'renderer', 'index.html');
}

// ---------- update info ----------
async function fetchUpdateInfo() {
  // Preferred: update.json in the repo root (raw URL):
  // { version, rendererUrl, rendererSha512, mainChanged, asar, asarSha512 }
  try {
    const res = await fetchUrl(UPDATE_INFO_URL);
    if (res.status === 200) {
      const info = JSON.parse(res.body.toString('utf8'));
      if (info && info.version) {
        return {
          version: String(info.version),
          rendererUrl: info.rendererUrl || 'https://raw.githubusercontent.com/sbhan3967-png/gemstone-erp/main/renderer/index.html',
          rendererSha512: info.rendererSha512 || '',
          mainChanged: !!info.mainChanged,
          asar: info.asar || (UPDATE_ASAR_PREFIX + info.version + '.asar'),
          asarSha512: info.asarSha512 || '',
        };
      }
    }
  } catch (err) {
    console.error('update.json fetch failed, trying latest.yml:', err && err.message ? err.message : err);
  }
  const res = await fetchUrl(UPDATE_BASE_URL + '/latest.yml');
  if (res.status !== 200) throw new Error('Update check failed, HTTP ' + res.status);
  const version = parseLatestYml(res.body.toString('utf8'));
  if (!version) throw new Error('Could not read latest version');
  return {
    version,
    rendererUrl: 'https://raw.githubusercontent.com/sbhan3967-png/gemstone-erp/main/renderer/index.html',
    rendererSha512: '',
    mainChanged: false,
    asar: UPDATE_ASAR_PREFIX + version + '.asar',
    asarSha512: '',
  };
}

// ---------- storage backup / restore (so a reload never loses app data) ----------
async function dumpStorage() {
  try {
    if (!mainWindow || mainWindow.isDestroyed()) return { local: {}, session: {} };
    const out = await mainWindow.webContents.executeJavaScript(
      '(() => { const dump = (s) => { const o = {}; for (let i = 0; i < s.length; i++) { const k = s.key(i); o[k] = s.getItem(k); } return o; }; return { local: dump(localStorage), session: dump(sessionStorage) }; })()'
    );
    return out || { local: {}, session: {} };
  } catch (err) {
    console.error('Storage backup failed:', err && err.message ? err.message : err);
    return { local: {}, session: {} };
  }
}

async function restoreStorage(backup) {
  try {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    await mainWindow.webContents.executeJavaScript(
      '((b) => { const fill = (s, o) => { Object.keys(o || {}).forEach((k) => { try { s.setItem(k, o[k]); } catch (e) {} }); }; fill(localStorage, b.local); fill(sessionStorage, b.session); return true; })(' +
        JSON.stringify(backup || { local: {}, session: {} }) +
        ')'
    );
  } catch (err) {
    console.error('Storage restore failed:', err && err.message ? err.message : err);
  }
}

function waitForLoad() {
  return new Promise((resolve) => {
    if (!mainWindow || mainWindow.isDestroyed()) return resolve();
    mainWindow.webContents.once('did-finish-load', () => resolve());
    // Safety net: never hang the update if the event is missed.
    setTimeout(resolve, 10000);
  });
}

// ---------- restart-free renderer update ----------
async function applyRendererUpdate(info) {
  const dir = downloadedRendererDir();
  fs.mkdirSync(dir, { recursive: true });
  const destNew = path.join(dir, 'index.html.new');
  const dest = downloadedRendererPath();
  if (fs.existsSync(destNew)) fs.unlinkSync(destNew);

  emitUpdateStatus({ state: 'downloading', percent: 0, message: 'Downloading the update… 0%' });
  await downloadFile(info.rendererUrl, destNew, (transferred, total) => {
    const percent = total > 0 ? Math.round((transferred / total) * 100) : 0;
    emitUpdateStatus({
      state: 'downloading',
      percent,
      transferred,
      total,
      message: 'Downloading the update… ' + percent + '%',
    });
  });
  if (info.rendererSha512) {
    const actual = await sha512File(destNew);
    if (actual !== info.rendererSha512) {
      fs.unlinkSync(destNew);
      throw new Error('Update download was damaged (checksum mismatch). Please try again.');
    }
  }

  // Back up the previous downloaded renderer, then put the new one in place.
  const backup = path.join(dir, 'index.html.bak');
  const storageBackup = await dumpStorage();
  try {
    if (fs.existsSync(dest)) fs.copyFileSync(dest, backup);
    fs.renameSync(destNew, dest);
    fs.writeFileSync(
      appliedUpdateFile(),
      JSON.stringify({ version: info.version, appliedAt: new Date().toISOString() }, null, 2),
      'utf8'
    );
  } catch (err) {
    try { if (fs.existsSync(destNew)) fs.unlinkSync(destNew); } catch (e) { /* ignore */ }
    throw err;
  }

  // Reload the window to the new renderer — no app restart.
  // Restore storage after the new page loads, then reload once more so the
  // app boots with its data. The "updated" status is emitted only after
  // that reload finishes, so the new page is listening and shows it.
  try {
    const loadPromise = waitForLoad();
    await mainWindow.loadFile(dest);
    await loadPromise;
    await restoreStorage(storageBackup);
    const reloadPromise = waitForLoad();
    mainWindow.webContents.reload();
    await reloadPromise;
  } catch (err) {
    // Roll back to the previous renderer and reload it.
    console.error('Reload to new renderer failed, rolling back:', err && err.message ? err.message : err);
    try {
      if (fs.existsSync(backup)) fs.copyFileSync(backup, dest);
      else if (fs.existsSync(dest)) fs.unlinkSync(dest);
      fs.writeFileSync(appliedUpdateFile(), JSON.stringify({ version: app.getVersion(), appliedAt: new Date().toISOString() }, null, 2), 'utf8');
      await mainWindow.loadFile(getRendererPath());
    } catch (e) { /* best effort */ }
    throw new Error('Could not load the new version. The previous version was restored.');
  }

  const done = {
    state: 'updated',
    latestVersion: info.version,
    updateAvailable: false,
    percent: 100,
    message: 'Updated to v' + info.version + '. No restart needed.',
  };
  emitUpdateStatus(done);
  return done;
}

// ---------- restart-required path (only when mainChanged is true) ----------
function pendingDir() {
  const dir = path.join(app.getPath('userData'), 'pending-update');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function writeSwapScript(relaunch) {
  const dir = pendingDir();
  const batPath = path.join(dir, 'apply-update.bat');
  const resourcesDir = process.resourcesPath;
  const exePath = app.getPath('exe');
  const lines = [
    '@echo off',
    'setlocal',
    'set "PID=%~1"',
    'set "NEWASAR=%~2"',
    'set "RESOURCES=%~3"',
    'set "EXE=%~4"',
    'set "RELAUNCH=%~5"',
    ':waitloop',
    'tasklist /FI "PID eq %PID%" 2>nul | find "%PID%" >nul',
    'if %ERRORLEVEL%==0 (timeout /t 1 /nobreak >nul & goto waitloop)',
    'if not exist "%NEWASAR%" exit /b 1',
    'if exist "%RESOURCES%\\app.asar.bak" del /F /Q "%RESOURCES%\\app.asar.bak"',
    'move /Y "%RESOURCES%\\app.asar" "%RESOURCES%\\app.asar.bak" >nul',
    'move /Y "%NEWASAR%" "%RESOURCES%\\app.asar" >nul',
    'if not exist "%RESOURCES%\\app.asar" (',
    '  move /Y "%RESOURCES%\\app.asar.bak" "%RESOURCES%\\app.asar" >nul',
    '  exit /b 1',
    ')',
    'del /F /Q "%RESOURCES%\\app.asar.bak"',
    'if "%RELAUNCH%"=="1" start "" "%EXE%"',
    '(goto) 2>nul & del "%~f0"',
    '',
  ];
  fs.writeFileSync(batPath, lines.join('\r\n'), 'utf8');
  return batPath;
}

function startSwapAndQuit(relaunch) {
  if (!pendingAsarPath || !fs.existsSync(pendingAsarPath)) {
    return { ok: false, message: 'No downloaded update to install yet. Download it first.' };
  }
  if (!app.isPackaged) {
    return { ok: false, message: 'This update needs the installed app.' };
  }
  updateInstalling = true;
  const batPath = writeSwapScript(relaunch);
  const child = spawn(
    'cmd.exe',
    ['/c', batPath, String(process.pid), pendingAsarPath, process.resourcesPath, app.getPath('exe'), relaunch ? '1' : '0'],
    { detached: true, stdio: 'ignore', windowsHide: true }
  );
  if (child && child.unref) child.unref();
  emitUpdateStatus({ state: 'installing', message: 'Installing the update. The app will restart.' });
  setTimeout(() => { try { app.quit(); } catch (e) { /* already quitting */ } }, 300);
  return { ok: true, state: 'installing', message: 'Installing the update. The app will restart.' };
}

async function downloadAsarUpdate(info) {
  if (!app.isPackaged) {
    const s = { state: 'error', message: 'This update needs the installed app.' };
    emitUpdateStatus(s);
    return s;
  }
  emitUpdateStatus({ state: 'downloading', percent: 0, message: 'Downloading the update… 0%' });
  const dest = path.join(pendingDir(), 'app.asar.new');
  if (fs.existsSync(dest)) fs.unlinkSync(dest);
  const url = UPDATE_BASE_URL + '/' + info.asar;
  await downloadFile(url, dest, (transferred, total) => {
    const percent = total > 0 ? Math.round((transferred / total) * 100) : 0;
    emitUpdateStatus({
      state: 'downloading',
      percent,
      transferred,
      total,
      message: 'Downloading the update… ' + percent + '%',
    });
  });
  if (info.asarSha512) {
    const actual = await sha512File(dest);
    if (actual !== info.asarSha512) {
      fs.unlinkSync(dest);
      const s = { state: 'error', message: 'Update download was damaged. Please try again.' };
      emitUpdateStatus(s);
      return s;
    }
  }
  pendingAsarPath = dest;
  pendingVersion = info.version;
  const done = {
    state: 'restart-required',
    latestVersion: info.version,
    updateAvailable: false,
    percent: 100,
    message: 'Update v' + info.version + ' is downloaded. This update changes the app itself, so a restart is required. Press Restart to install it.',
  };
  emitUpdateStatus(done);
  if (mainWindow && !mainWindow.isDestroyed()) {
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'info',
      title: 'Restart Required',
      message: 'Gemstone ERP ' + info.version + ' has been downloaded.',
      detail: 'This update changes the app itself, so the app needs to restart once to install it.',
      buttons: ['Restart Now', 'Later'],
      defaultId: 0,
      cancelId: 1,
    });
    if (choice === 0) startSwapAndQuit(true);
  }
  return done;
}

// ---------- the button-triggered update (System -> Update page) ----------
// One click does the whole thing: check -> download -> apply (restart-free,
// unless the update changes the app itself — see above). Nothing runs
// automatically on launch and there is no timer.
async function runButtonUpdate() {
  if (updateInFlight) return lastUpdateStatus;
  updateInFlight = true;
  try {
    emitUpdateStatus({ state: 'checking', message: 'Checking for updates…' });
    const info = await fetchUpdateInfo();
    const current = getCurrentVersion();
    if (compareVersions(info.version, current) <= 0) {
      const status = {
        state: 'up-to-date',
        currentVersion: current,
        latestVersion: info.version,
        updateAvailable: false,
        percent: 0,
        message: 'You are already on the latest version.',
      };
      emitUpdateStatus(status);
      return status;
    }
    emitUpdateStatus({
      state: 'available',
      latestVersion: info.version,
      updateAvailable: true,
      message: 'A new version v' + info.version + ' is available. Downloading…',
    });
    if (info.mainChanged) return await downloadAsarUpdate(info);
    return await applyRendererUpdate(info);
  } catch (err) {
    const status = {
      state: 'error',
      message: 'Update failed: ' + (err && err.message ? err.message : err),
    };
    emitUpdateStatus(status);
    return status;
  } finally {
    updateInFlight = false;
  }
}

function setupUpdateBridge() {
  // Same IPC names as before, so the Update page works unchanged.
  ipcMain.handle('gemstone:get-version', () => getCurrentVersion());

  ipcMain.handle('gemstone:check-updates', async () => runButtonUpdate());

  ipcMain.handle('gemstone:download-update', async () => runButtonUpdate());

  ipcMain.handle('gemstone:restart-install', () => {
    // Only for the explicit restart-required case.
    if (!pendingAsarPath || !fs.existsSync(pendingAsarPath)) {
      return { ok: false, state: 'error', message: 'No restart-required update is downloaded.' };
    }
    return startSwapAndQuit(true);
  });

  ipcMain.handle('gemstone:print-document', async () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.print({ silent: false, printBackground: true });
      return { opened: true };
    }
    return { opened: false };
  });

  ipcMain.handle('gemstone:send-signup-email', async (_event, payload) => {
    const to = (payload && payload.to) || '';
    const subject = (payload && payload.subject) || 'New Gemstone ERP signup needs approval';
    const body = (payload && payload.body) || '';
    const mailto =
      'mailto:' + encodeURIComponent(to) +
      '?subject=' + encodeURIComponent(subject) +
      '&body=' + encodeURIComponent(body);
    await shell.openExternal(mailto);
    return { opened: true };
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 600,
    title: 'Gemstone ERP',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  // Load the downloaded renderer when one is applied, else the packaged one.
  mainWindow.loadFile(getRendererPath());

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ---- gemstone-erp:// approval links ----
function handleApprovalLink(url) {
  try {
    const parsed = new URL(url);
    const decision = parsed.hostname || parsed.pathname.replace(/^\//, '');
    const params = parsed.searchParams;
    const data = {
      decision,
      signupId: params.get('signup') || params.get('id') || '',
      action: params.get('decision') || decision,
    };
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      mainWindow.webContents.send('gemstone:approval-link', data);
    } else {
      global.__pendingApprovalLink = data;
    }
    console.log('Approval link received:', data);
  } catch (err) {
    console.error('Could not parse approval link:', url, err && err.message);
  }
}

if (process.platform === 'win32' || process.platform === 'linux') {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', (_event, argv) => {
      const link = argv.find((a) => a && a.toLowerCase().startsWith('gemstone-erp://'));
      if (link) handleApprovalLink(link);
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
    });
  }
}
app.on('open-url', (event, url) => {
  event.preventDefault();
  handleApprovalLink(url);
});

app.whenReady().then(() => {
  app.setAsDefaultProtocolClient('gemstone-erp');
  createWindow();
  setupUpdateBridge();

  if (global.__pendingApprovalLink && mainWindow) {
    mainWindow.webContents.once('did-finish-load', () => {
      mainWindow.webContents.send('gemstone:approval-link', global.__pendingApprovalLink);
      global.__pendingApprovalLink = null;
    });
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    // The forced-exit fallback must NOT run while a restart-required
    // update install is in progress.
    app.quit();
    if (!updateInstalling) {
      setTimeout(() => {
        try { app.exit(0); } catch (e) { /* already gone */ }
      }, 2000);
    }
  }
});

// If a restart-required update was downloaded and the user just quits,
// install it now (swap only, no relaunch — the user closed the app).
app.on('before-quit', () => {
  if (pendingAsarPath && fs.existsSync(pendingAsarPath) && !updateInstalling) {
    updateInstalling = true;
    try {
      const batPath = writeSwapScript(false);
      const child = spawn(
        'cmd.exe',
        ['/c', batPath, String(process.pid), pendingAsarPath, process.resourcesPath, app.getPath('exe'), '0'],
        { detached: true, stdio: 'ignore', windowsHide: true }
      );
      if (child && child.unref) child.unref();
    } catch (err) {
      console.error('Could not start pending update install:', err && err.message ? err.message : err);
    }
  }
});
