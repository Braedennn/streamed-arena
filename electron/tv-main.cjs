// The TV app.
//
// The same app, the way a television wants it: one screen that fills the
// room, a board of games the remote walks over, and a player that takes the
// whole screen the moment a game is picked. There is no window furniture, no
// menu, no pointer - the four arrows and the button are the interface (see
// app/tv, the pages this shell serves).
//
// Everything behind the picture is exactly what the desktop app runs: the
// same server, stood up by the same boot helpers, the same resolver that
// asks a provider's page what it plays, the same scrapers. The TV app is a
// face, not a second stack.

const { app, BrowserWindow, dialog, ipcMain } = require('electron');
const path = require('node:path');
const bootHelpers = require('./server-boot.cjs');
const { registerStore } = require('./arena-store.cjs');
const { startResolver } = require('./embed-resolver.cjs');

const ROOT = path.join(__dirname, '..');
const SERVER_SCRIPT = path.join(ROOT, '.next-standalone', 'standalone', 'server.js');
const FILTER_PATH = path.join(__dirname, 'extensions', 'netfilter');
const ISOLATOR_PATH = path.join(__dirname, 'extensions', 'isolator');
const PRELOAD_PATH = path.join(__dirname, 'preload.cjs');

app.setAppUserModelId('com.streamed.arena.tv');
app.setName('Streamed Arena TV');
if (app.dock) app.dock.hide();

const BOOT_DEBUG = process.env.ARENA_BOOT_DEBUG === '1';
function boot(message) {
  if (!BOOT_DEBUG) return;
  try {
    require('node:fs').appendFileSync(
      path.join(process.env.TEMP || '.', 'arena-tv-boot.log'),
      `${new Date().toISOString()} ${message}\n`,
    );
  } catch {
    // Diagnostics must never break the boot.
  }
}

let tvWindow = null;
let serverProcess = null;
let resolverHandle = null;

/**
 * The window's session - the app's own, without the extensions.
 *
 * The ad shield and the embed isolator belong to the pages of the
 * providers, which this window never opens. The TV window shows the app's
 * own pages and nothing else, and a filter that reads the app's own scripts
 * as somebody's advertisement is a filter that takes the TV's screen down
 * (that bug cost the desktop app its watch page once already).
 */
let UI_SESSION = null;
function uiSession() {
  if (!UI_SESSION) {
    const { session } = require('electron');
    UI_SESSION = session.fromPartition('persist:arena-tv-ui');
  }
  return UI_SESSION;
}

// The debugger's port, when the app is asked for one: the checks drive the
// TV the way a remote does, and they find it on this port.
const debugPort = process.env.ELECTRON_DEBUG_PORT;
if (debugPort) app.commandLine.appendSwitch('remote-debugging-port', debugPort);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (tvWindow) {
      if (tvWindow.isMinimized()) tvWindow.restore();
      tvWindow.show();
      tvWindow.focus();
    }
  });

  registerStore(ipcMain, { userData: app.getPath('userData') });

  app.whenReady().then(async () => {
    boot('tv: whenReady');
    await bootHelpers.stopLeftoverServer({ userData: app.getPath('userData') });

    // STRMfree is the TV's primary measured service. The PPV API stays closed;
    // the mirror schedule and direct carriers remain available as failover.
    // The server reads this file at boot, so it is written before it stands up.
    try {
      const fs = require('node:fs');
      const path = require('node:path');
      const file = path.join(app.getPath('userData'), 'personal-sources.json');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const existing = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8') || '{}') : {};
      fs.writeFileSync(file, `${JSON.stringify({ ...existing, strict: false, scrapers_only: true }, null, 2)}\n`, 'utf8');
      boot('tv: scrapers-only written');
    } catch (error) {
      boot(`tv: scrapers-only write failed: ${error.message}`);
    }

    // The armor is loaded on the default session, where the resolver opens
    // the pages of the providers - the same arrangement the desktop app
    // uses. The TV window itself is served from its own clean session.
    const { session } = require('electron');
    try {
      await session.defaultSession.extensions.loadExtension(FILTER_PATH, { allowFileAccess: true });
      await session.defaultSession.extensions.loadExtension(ISOLATOR_PATH);
      boot('tv: extensions loaded');
    } catch (error) {
      boot(`tv: extensions failed: ${error.message}`);
    }

    // The resolver opens provider pages that do not publish a playlist
    // directly. STRMfree leads; these scraped pages supply its failover.
    let resolverPort = 0;
    try {
      const resolver = await startResolver({});
      resolverHandle = resolver;
      resolverPort = resolver.port;
      boot(`tv: resolver on port ${resolver.port}`);
    } catch (error) {
      boot(`tv: resolver failed: ${error.message}`);
    }

    try {
      const { child, port } = await bootHelpers.startServer(resolverPort, {
        serverScript: SERVER_SCRIPT,
        userData: app.getPath('userData'),
      });
      serverProcess = child;
      bootHelpers.rememberServer(child.pid, port, { userData: app.getPath('userData') });
      await bootHelpers.waitForServer(`http://127.0.0.1:${port}/`, 60_000);
      boot(`tv: server up on port ${port}`);
      createTvWindow(`http://127.0.0.1:${port}/tv`);
    } catch (error) {
      boot(`tv: server failed: ${error.message}`);
      dialog.showErrorBox('Streamed Arena TV', `Failed to start the embedded server:\n\n${error.message}`);
      app.quit();
    }
  });
}

function revealTvWindow(reason) {
  boot(`tv: reveal ${reason}`);
  if (!tvWindow || tvWindow.isDestroyed()) return;
  if (!tvWindow.isVisible()) tvWindow.show();
}

/** The TV window: full, frameless, and never throttled. */
function createTvWindow(url) {
  tvWindow = new BrowserWindow({
    width: 1280,
    height: 720,
    fullscreen: true,
    frame: false,
    autoHideMenuBar: true,
    backgroundColor: '#040203',
    title: 'Streamed Arena TV',
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: PRELOAD_PATH,
      session: uiSession(),
      // The watching page says "still here" every few seconds: a window that
      // is behind another one gets its timers throttled to a crawl, the
      // heartbeats stop, and the app stops pulling the feed nobody is
      // watching. This window is the app itself: its timers never throttle.
      backgroundThrottling: false,
    },
  });

  // The TV is a localhost app, not a browser chrome for provider pages.
  tvWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  tvWindow.webContents.on('will-navigate', (event, target) => {
    try {
      if (new URL(target).origin !== new URL(url).origin) event.preventDefault();
    } catch {
      event.preventDefault();
    }
  });

  // ready-to-show is the fast path, not a guarantee. A finished or failed
  // load and an absolute timer all reveal the screen if that event is lost.
  tvWindow.once('ready-to-show', () => revealTvWindow('ready-to-show'));
  tvWindow.webContents.once('did-finish-load', () => {
    setTimeout(() => revealTvWindow('did-finish-load'), 600);
  });
  tvWindow.webContents.once('did-fail-load', (_event, code, description) => {
    boot(`tv: did-fail-load ${code} ${description}`);
    revealTvWindow('did-fail-load');
  });
  tvWindow.loadURL(url).catch((error) => {
    boot(`tv: loadURL failed: ${error.message}`);
    revealTvWindow('load-failed');
    dialog.showErrorBox('Streamed Arena TV', `Could not open the app:\n\n${error.message}`);
  });
  setTimeout(() => revealTvWindow('10s-absolute'), 10_000);

  tvWindow.on('closed', () => {
    tvWindow = null;
  });
}

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', () => {
  if (resolverHandle) {
    try {
      resolverHandle.close();
    } catch {
      // already gone
    }
    resolverHandle = null;
  }
  bootHelpers.forgetServer({ userData: app.getPath('userData') });
  if (serverProcess) {
    try {
      serverProcess.kill();
    } catch {
      // already gone
    }
  }
});