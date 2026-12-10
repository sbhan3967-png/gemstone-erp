const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const path = require('path');
const { autoUpdater } = require('electron-updater');

// Manual download flow: the Update page (System -> Update) drives the
// check / download / restart steps, so auto-download is off. The app
// still checks automatically on launch and every 4 hours, and when that
// automatic check finds an update it starts the download in the
// background and notifies the user when it is ready.
autoUpdater.autoDownload = false;
autoUpdater.autoInstallOnAppQuit = true;

let mainWindow;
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
let manualCheckInFlight = false;
let updateReadyDialogShownFor = '';

function emitUpdateStatus(patch) {
  lastUpdateStatus = Object.assign({}, lastUpdateStatus, patch, {
    currentVersion: app.getVersion(),
  });
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('gemstone:update-status', lastUpdateStatus);
  }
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

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // Block external navigation inside the app; open external links in the browser.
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

// ---- gemstone-erp:// approval links (e.g. gemstone-erp://approve?signup=...&decision=approve) ----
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

function setupAutoUpdate() {
  autoUpdater.on('checking-for-update', () => {
    emitUpdateStatus({ state: 'checking', message: 'Checking for updates…' });
  });
  autoUpdater.on('update-available', (info) => {
    const version = info && info.version ? String(info.version) : '';
    emitUpdateStatus({
      state: 'available',
      latestVersion: version,
      updateAvailable: true,
      message: 'A new version v' + version + ' is available.',
    });
    // Automatic (launch / 4-hour) checks download in the background.
    // Manual checks from the Update page leave the download to the user.
    if (!manualCheckInFlight) {
      autoUpdater.downloadUpdate().catch((err) => {
        console.error('Auto-update download error:', err && err.message ? err.message : err);
      });
    }
  });
  autoUpdater.on('update-not-available', (info) => {
    const version = info && info.version ? String(info.version) : app.getVersion();
    emitUpdateStatus({
      state: 'up-to-date',
      latestVersion: version,
      updateAvailable: false,
      percent: 0,
      message: 'You are already on the latest version.',
    });
  });
  autoUpdater.on('download-progress', (progress) => {
    const percent = progress && progress.percent != null ? Math.round(progress.percent) : 0;
    emitUpdateStatus({
      state: 'downloading',
      percent,
      transferred: progress ? progress.transferred || 0 : 0,
      total: progress ? progress.total || 0 : 0,
      message: 'Downloading the update… ' + percent + '%',
    });
  });
  autoUpdater.on('update-downloaded', (info) => {
    const version = info && info.version ? String(info.version) : lastUpdateStatus.latestVersion;
    emitUpdateStatus({
      state: 'downloaded',
      latestVersion: version,
      percent: 100,
      message: 'Update v' + version + ' is downloaded. Restart to install it.',
    });
    if (updateReadyDialogShownFor !== version && mainWindow && !mainWindow.isDestroyed()) {
      updateReadyDialogShownFor = version;
      const choice = dialog.showMessageBoxSync(mainWindow, {
        type: 'info',
        title: 'Update Ready',
        message: 'Gemstone ERP ' + version + ' has been downloaded.',
        detail: 'Restart now to install the update, or it will install when you quit the app.',
        buttons: ['Restart Now', 'Later'],
        defaultId: 0,
        cancelId: 1,
      });
      if (choice === 0) {
        autoUpdater.quitAndInstall();
      }
    }
  });
  autoUpdater.on('error', (err) => {
    const message = err && err.message ? err.message : String(err);
    console.error('Auto-update error:', message);
    emitUpdateStatus({ state: 'error', message: 'Update check failed: ' + message });
  });

  // Check on launch, then every 4 hours. The interval is stored and
  // unref'd so it can never keep the process alive after the window is
  // closed, and it is cleared on before-quit (see below).
  autoUpdater.checkForUpdates().catch((err) => {
    console.error('Auto-update check error:', err && err.message ? err.message : err);
  });
  global.__gemstoneUpdateInterval = setInterval(() => {
    autoUpdater.checkForUpdates().catch(() => {});
  }, 4 * 60 * 60 * 1000);
  if (global.__gemstoneUpdateInterval && global.__gemstoneUpdateInterval.unref) {
    global.__gemstoneUpdateInterval.unref();
  }

  // ---- Renderer bridge (System -> Update page, signup approval email) ----
  ipcMain.handle('gemstone:get-version', () => app.getVersion());

  ipcMain.handle('gemstone:check-updates', async () => {
    manualCheckInFlight = true;
    emitUpdateStatus({ state: 'checking', message: 'Checking for updates…' });
    try {
      const result = await autoUpdater.checkForUpdates();
      const info = result && result.updateInfo;
      const latest = info && info.version ? String(info.version) : '';
      const current = app.getVersion();
      const available = !!latest && latest !== current;
      const status = {
        state: available ? 'available' : 'up-to-date',
        currentVersion: current,
        latestVersion: latest || current,
        updateAvailable: available,
        message: available
          ? 'A new version v' + latest + ' is available.'
          : 'You are already on the latest version.',
      };
      emitUpdateStatus(status);
      return status;
    } catch (err) {
      const status = {
        state: 'error',
        currentVersion: app.getVersion(),
        updateAvailable: false,
        message: 'Update check failed. Check your internet connection and try again.',
      };
      emitUpdateStatus(status);
      return status;
    } finally {
      manualCheckInFlight = false;
    }
  });

  ipcMain.handle('gemstone:download-update', async () => {
    emitUpdateStatus({ state: 'downloading', message: 'Downloading the update. Please keep the app open.' });
    try {
      await autoUpdater.downloadUpdate();
      return lastUpdateStatus;
    } catch (err) {
      const status = {
        state: 'error',
        message: 'Update download failed. Check your internet connection and try again.',
      };
      emitUpdateStatus(status);
      return status;
    }
  });

  ipcMain.handle('gemstone:restart-install', () => {
    emitUpdateStatus({ state: 'installing', message: 'Installing the update. The app will restart.' });
    setTimeout(() => autoUpdater.quitAndInstall(), 300);
    return { state: 'installing', message: 'Installing the update. The app will restart.' };
  });

  ipcMain.handle('gemstone:print-document', async () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.print({ silent: false, printBackground: true });
      return { opened: true };
    }
    return { opened: false };
  });

  ipcMain.handle('gemstone:send-signup-email', async (_event, payload) => {
    // Opens the user's default mail app with the approval email ready to
    // send (to / subject / body supplied by the renderer). No credentials
    // or tokens are involved.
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

app.whenReady().then(() => {
  app.setAsDefaultProtocolClient('gemstone-erp');
  createWindow();
  setupAutoUpdate();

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
    // Normal quit path. A forced-exit fallback runs 2 seconds later so
    // the process can never linger in Task Manager after the window is
    // closed (e.g. a stuck auto-updater download or a renderer
    // beforeunload handler blocking quit). A lingering process is what
    // made the NSIS installer show "cannot be closed, click Retry".
    app.quit();
    setTimeout(() => {
      try { app.exit(0); } catch (e) { /* already gone */ }
    }, 2000);
  }
});

// Clear timers/listeners on quit so nothing can hold the process open.
app.on('before-quit', () => {
  if (global.__gemstoneUpdateInterval) {
    clearInterval(global.__gemstoneUpdateInterval);
    global.__gemstoneUpdateInterval = null;
  }
});
