const { app, BrowserWindow, shell, dialog, session, Menu, ipcMain } = require('electron');
const { spawn } = require('child_process');
const fs = require('node:fs');
const path = require('path');
const net = require('net');

const updater = require('./updater.cjs');
const { startResolver } = require('./embed-resolver.cjs');
const bootHelpers = require('./server-boot.cjs');
const { registerStore, readStore, writeStore } = require('./arena-store.cjs');
const { installDesktopPlayer } = require('./desktop-player.cjs');

const ROOT = path.join(__dirname, '..');
const SERVER_SCRIPT = path.join(ROOT, '.next-standalone', 'standalone', 'server.js');
const FILTER_PATH = path.join(__dirname, 'extensions', 'netfilter');
const ISOLATOR_PATH = path.join(__dirname, 'extensions', 'isolator');
const PRELOAD_PATH = path.join(__dirname, 'preload.cjs');

// Windows identity for toast notifications (and taskbar grouping niceties).
app.setAppUserModelId('com.streamed.arena');

// Boot trace: launch the app with ARENA_BOOT_DEBUG=1 and read
// %TEMP%\arena-boot.log — a timestamped hand-off trail (splash → server →
// window → reveal) that makes launch problems diagnosable without a
// debugger attached.
const BOOT_DEBUG = process.env.ARENA_BOOT_DEBUG === '1';
function boot(message) {
  if (!BOOT_DEBUG) return;
  try {
    fs.appendFileSync(path.join(process.env.TEMP || '.', 'arena-boot.log'), `${new Date().toISOString()} ${message}\n`);
  } catch {
    // Diagnostics must never break the boot.
  }
}

let mainWindow = null;
let splashWindow = null;
let serverProcess = null;
let uboExtensionId = null;
let appOrigin = null;

/**
 * The session the app's own window is served from.
 *
 * The extensions that armor the app are loaded on the default session, where
 * the pages of the providers are opened - the ad shield belongs to their
 * world, not to this one. The app's own window is a different story: it
 * serves the app's own scripts from a port of its own, and a filter that
 * reads an address as somebody's advertisement blocks the script it names -
 * a chunk that never runs is a window that never comes to life, and the app
 * is the one thing the shield must never take down.
 *
 * Nothing of the app's own state lives in a session cookie or in this
 * session's localStorage: the favorites and the settings are written by the
 * app's own server (the port changes with every launch, so a renderer's
 * storage was never where they were), and the pages of the window only ever
 * ask this app.
 */
let UI_SESSION = null;

/**
 * The session the app's own window is served from - created when the app is
 * ready, because a partition is a door of a ready app.
 */
function uiSession() {
  if (!UI_SESSION) UI_SESSION = session.fromPartition('persist:arena-ui');
  return UI_SESSION;
}

const debugPort = process.env.ELECTRON_DEBUG_PORT;
if (debugPort) app.commandLine.appendSwitch('remote-debugging-port', debugPort);

// A stray error in the main process must not take the app down with it: a
// dead window is the one failure the user cannot work around. Everything
// unexpected is written to the boot log and the app carries on.
process.on('uncaughtException', (error) => {
  boot(`uncaught: ${error && error.stack ? error.stack : String(error)}`);
});
process.on('unhandledRejection', (reason) => {
  boot(`unhandled rejection: ${reason && reason.stack ? reason.stack : String(reason)}`);
});

/**
 * The file that says which server is running.
 *
 * The server is a child of this process, and a child does not die with its
 * parent when the app is killed - it keeps running, it keeps the files of
 * this installation open, and the next update cannot write them. The pid of
 * the server is written down, so the next launch can stop what the last one
 * left behind.
 */
function stopServer() {
  try {
    bootHelpers.forgetServer({ userData: app.getPath('userData') });
  } catch {
    // The app may already be tearing down its paths.
  }
  if (!serverProcess) return;
  try {
    serverProcess.kill();
  } catch {
    // already gone
  }
  serverProcess = null;
}

/** The frameless window controls need the native maximize state. */
async function sendWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('arena-window-state', { maximized: mainWindow.isMaximized() });
}

ipcMain.on('arena-window', (event, action) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return;
  switch (action) {
    case 'minimize':
      win.minimize();
      break;
    case 'maximize':
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
      break;
    case 'close':
      win.close();
      break;
  }
});

// Instantly-themed launch placeholder: the embedded Next server takes a few
// seconds to boot, and a blank taskbar-less gap reads as "app did nothing".
// The splash paints immediately and is dismissed by revealMainWindow() the
// moment the main window takes over. No exotic window flags here — plain
// frameless + skipTaskbar; focusable/movable quirks bought nothing.
function createSplash() {
  const splash = new BrowserWindow({
    width: 480,
    height: 300,
    frame: false,
    resizable: false,
    skipTaskbar: true,
    show: true,
    center: true,
    backgroundColor: '#070405',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  splash.webContents.once('did-finish-load', () => boot('splash: painted'));
  splash.webContents.once('did-fail-load', (_event, code, desc) => boot(`splash: did-fail-load ${code} ${desc}`));
  splash.loadFile(path.join(__dirname, 'splash.html')).then(
    () => boot('splash: loadFile resolved'),
    (error) => boot(`splash: loadFile rejected: ${error.message}`),
  );
  return splash;
}

function closeSplash() {
  const splash = splashWindow;
  splashWindow = null;
  if (!splash) return;
  try {
    if (!splash.isDestroyed()) splash.close();
  } catch {
    try {
      splash.destroy();
    } catch {
      // already gone
    }
  }
}

// The reveal is deliberately multi-signal. ready-to-show is the fast path,
// but it is a compositor promise, not a guarantee — if it never fires
// (GPU/driver quirks, a stalled first paint), the did-finish-load fallback
// and an absolute timer still surface the window. Every path shows the
// window FIRST and closes the splash second: a closed splash with a hidden
// window behind it is an invisible zombie app.
function revealMainWindow(reason) {
  boot(`reveal: ${reason}`);
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!mainWindow.isVisible()) mainWindow.show();
  boot(`reveal done: visible=${mainWindow.isVisible()} focused=${mainWindow.isFocused()}`);
  closeSplash();
}

/** Desktop has no TV setup gate; keep any existing sport and team choices. */
function prepareDesktopPreferences(userData) {
  const key = 'streamed-arena.tv.preferences';
  const store = readStore(userData);
  let preferences = {};
  try {
    const stored = store[key];
    const parsed = typeof stored === 'string' ? JSON.parse(stored) : stored;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) preferences = parsed;
  } catch {
    // A malformed old preference is replaced with the show-everything default.
  }
  if (preferences.asked === true) return;
  store[key] = JSON.stringify({
    sports: Array.isArray(preferences.sports) ? preferences.sports : [],
    teams: Array.isArray(preferences.teams) ? preferences.teams : [],
    asked: true,
  });
  writeStore(userData, store);
}

/** Ordinary mouse and keyboard behavior for the TV interface on desktop. */
function attachDesktopTvUi(window) {
  window.webContents.on('dom-ready', () => {
    if (window.isDestroyed()) return;
    let pathname;
    try {
      pathname = new URL(window.webContents.getURL()).pathname;
    } catch {
      return;
    }
    if (!/^\/tv(?:\/|$)/.test(pathname)) return;

    // TV hides its rail scrollbars because the remote moves them. A desktop
    // wheel should move the rail under the pointer, then fall through to the
    // page when that rail reaches either end. This belongs to the desktop
    // shell only; the Android and television interfaces stay unchanged.
    void window.webContents.insertCSS(`
      body { padding-top: 36px !important; }
      [data-tv-nav] { top: 36px !important; }
      #arena-desktop-titlebar {
        position: fixed;
        inset: 0 0 auto 0;
        z-index: 100;
        display: flex;
        align-items: center;
        height: 36px;
        padding: 0 150px 0 16px;
        border-bottom: 1px solid rgba(255,255,255,.055);
        background: #08090c;
        color: rgba(255,255,255,.42);
        font: 600 9px/1 Inter, sans-serif;
        letter-spacing: .19em;
        user-select: none;
        -webkit-app-region: drag;
      }
      body.arena-desktop-watch { padding-top: 0 !important; }
      body.arena-desktop-watch #arena-desktop-titlebar {
        border-bottom-color: transparent;
        background: transparent;
        color: transparent;
      }
      [data-tv-focus], [data-tv-nav] a[data-tv-focus] {
        animation: none !important;
        transform: none !important;
      }
      [data-tv-main] .overflow-x-auto {
        scrollbar-width: thin !important;
        scrollbar-color: rgba(255,255,255,.24) transparent !important;
      }
      [data-tv-main] .overflow-x-auto::-webkit-scrollbar {
        display: block !important;
        height: 6px !important;
      }
      [data-tv-main] .overflow-x-auto::-webkit-scrollbar-track { background: transparent; }
      [data-tv-main] .overflow-x-auto::-webkit-scrollbar-thumb {
        background: rgba(255,255,255,.24);
        border: 0;
        border-radius: 999px;
      }
    `).catch(() => {});
    void window.webContents.executeJavaScript(`(() => {
      if (window.__arenaDesktopTvUi) return;
      window.__arenaDesktopTvUi = true;

      if (!document.getElementById('arena-desktop-titlebar')) {
        const titlebar = document.createElement('div');
        titlebar.id = 'arena-desktop-titlebar';
        titlebar.textContent = 'STREAMED ARENA';
        document.body.prepend(titlebar);
      }
      const syncTitlebar = () => {
        document.body.classList.toggle('arena-desktop-watch', location.pathname.startsWith('/tv/watch'));
      };
      syncTitlebar();

      // SpatialNav is a television remote controller, not a desktop router.
      // Remove its focus targets so it cannot move focus, restore a previous
      // control, or activate a different link than the pointer selected.
      const remoteAttributes = ['data-tv-focus', 'data-tv-lit', 'data-tv-back'];
      const remoteSelector = remoteAttributes.map((name) => '[' + name + ']').join(',');
      const stripElement = (element) => {
        for (const name of remoteAttributes) {
          if (element.hasAttribute(name)) element.removeAttribute(name);
        }
      };
      const stripTree = (root) => {
        if (root instanceof Element) {
          stripElement(root);
          for (const element of root.querySelectorAll(remoteSelector)) stripElement(element);
        } else if (root instanceof Document) {
          for (const element of root.querySelectorAll(remoteSelector)) stripElement(element);
        }
      };
      stripTree(document);
      const remoteObserver = new MutationObserver((records) => {
        syncTitlebar();
        for (const record of records) {
          if (record.type === 'attributes') {
            if (record.target instanceof Element) stripElement(record.target);
          } else {
            for (const node of record.addedNodes) stripTree(node);
          }
        }
      });
      remoteObserver.observe(document.documentElement, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: remoteAttributes,
      });

      // Back and arrow handling lives outside SpatialNav's focus-target scan.
      // Stop those keys before its bubble listener while retaining their
      // native desktop defaults (text editing, scrolling, and fullscreen).
      window.addEventListener('keydown', (event) => {
        const arrows = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];
        if (arrows.includes(event.key) && event.target instanceof HTMLVideoElement) return;
        if ([...arrows, 'Escape', 'Backspace', 'GoBack', 'BrowserBack', 'XF86Back'].includes(event.key)) {
          event.stopImmediatePropagation();
        }
      }, true);

      document.addEventListener('wheel', (event) => {
        if (event.ctrlKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
        if (!(event.target instanceof Element)) return;
        const rail = event.target.closest('[data-tv-main] .overflow-x-auto');
        if (!(rail instanceof HTMLElement) || rail.scrollWidth <= rail.clientWidth) return;
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rail.clientWidth : 1;
        const delta = event.deltaY * unit;
        const maximum = rail.scrollWidth - rail.clientWidth;
        const next = Math.max(0, Math.min(maximum, rail.scrollLeft + delta));
        if (next === rail.scrollLeft) return;
        event.preventDefault();
        rail.scrollLeft = next;
      }, { passive: false });
    })()`).catch(() => {});
    void window.webContents.executeJavaScript(`(${installDesktopPlayer.toString()})()`).catch(() => {});
  });
}

function createWindow(url) {
  appOrigin = new URL(url).origin;
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 720,
    minHeight: 560,
    backgroundColor: '#070405',
    // Keep the familiar Windows controls, but paint their title-bar area as
    // part of the app instead of using the bright system title bar.
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#08090c',
      symbolColor: '#d7d7db',
      height: 36,
    },
    autoHideMenuBar: true,
    title: 'Streamed Arena',
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: PRELOAD_PATH,
      // The app's own window is served from a session of its own, without
      // the extensions that armor the pages of the providers: a filter that
      // reads the app's own scripts as somebody's advertisement is a filter
      // that takes the app's own window down.
      session: uiSession(),
      // The watching page says "still here" every few seconds and the player
      // keeps its fetch timers running. A window that is minimized or behind
      // another one gets its timers throttled to a crawl - the heartbeats
      // stop, the server decides nobody is watching and the feed goes quiet.
      // This window is the app itself: its timers are never throttled.
      backgroundThrottling: false,
    },
  });

  boot('main: window created');
  attachDesktopTvUi(mainWindow);
  mainWindow.once('ready-to-show', () => revealMainWindow('ready-to-show'));
  mainWindow.loadURL(url).then(
    () => boot('main: loadURL resolved'),
    (error) => boot(`main: loadURL rejected: ${error.message}`),
  );
  // Fallback #1: the page finished loading — paint follows within moments,
  // so if ready-to-show is late or lost, don't keep waiting for it.
  mainWindow.webContents.once('did-finish-load', () => {
    setTimeout(() => revealMainWindow('did-finish-load+600ms'), 600);
  });
  // If the first render dies outright, surface whatever there is instead of
  // leaving an invisible window behind the splash.
  mainWindow.webContents.once('did-fail-load', (event, code, desc, target, isMainFrame) => {
    boot(`main: did-fail-load ${code} ${desc} mainFrame=${isMainFrame}`);
    revealMainWindow('did-fail-load');
  });
  mainWindow.webContents.on('render-process-gone', (_event, details) => boot(`main: render-process-gone (${details.reason})`));
  mainWindow.webContents.on('unresponsive', () => boot('main: renderer unresponsive'));
  mainWindow.on('maximize', sendWindowState);
  mainWindow.on('unmaximize', sendWindowState);

  // Popup-ad shield: Electron's reduced extension API means uBlock Origin
  // cannot see or close popup windows itself, so popups are adjudicated here.
  // Popups opened by the app's own UI (referrer = app origin) are legit links
  // and are handed to the system browser; anything opened from a third-party
  // frame (stream-embed iframes, ad scripts — the classic popup/popunder ads)
  // is denied outright, so it never spawns an app window nor a browser tab.
  mainWindow.webContents.setWindowOpenHandler(({ url: target, referrer }) => {
    // `referrer` is an object ({ url, policy }), not a string — parsing it
    // directly always threw, so even the app's own links were denied.
    let fromAppUI = false;
    try {
      fromAppUI = new URL((referrer && referrer.url) || '').origin === appOrigin;
    } catch {
      fromAppUI = false;
    }
    if (fromAppUI && /^https?:\/\//.test(target)) void shell.openExternal(target);
    return { action: 'deny' };
  });

  // The window never leaves the app origin. A stream embed can still try to
  // redirect the whole window (`top.location = <ad>`); that used to be handed
  // to the system browser, i.e. an ad tab opening itself. Now an off-origin
  // navigation is only passed on when the app's own page started it.
  mainWindow.webContents.on('will-navigate', (event, target) => {
    let next;
    try {
      next = new URL(target);
    } catch {
      event.preventDefault();
      return;
    }
    if (next.origin === appOrigin) return;
    event.preventDefault();
    let fromAppUI = false;
    try {
      fromAppUI = Boolean(event.initiator) && new URL(event.initiator.url).origin === appOrigin;
    } catch {
      fromAppUI = false;
    }
    if (fromAppUI && /^https?:$/.test(next.protocol)) void shell.openExternal(target);
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function openUBODashboard() {
  if (!uboExtensionId) return;
  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    backgroundColor: '#070405',
    autoHideMenuBar: true,
    title: 'uBlock Origin — Dashboard',
  });
  win.loadURL(`chrome-extension://${uboExtensionId}/dashboard.html`);
}

function buildMenu() {
  const menu = Menu.buildFromTemplate([
    {
      // App menu: the update surface. "Restart to install update" stays
      // hidden until a verified installer sits on disk, so deferred
      // updates remain one menu click away for the whole session.
      label: 'Streamed Arena',
      submenu: [
        { label: 'Check for Updates…', click: () => void updater.checkNow({ manual: true }) },
        {
          label: `Restart to install ${updater.pendingTag() ?? 'update'}`,
          visible: updater.hasPendingUpdate(),
          click: () => updater.restartAndInstall(),
        },
        { label: 'Roll Back to a Previous Version…', click: () => void updater.rollback() },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'uBlock Origin',
      submenu: [
        {
          label: 'Open dashboard',
          click: () => openUBODashboard(),
        },
      ],
    },
    { role: 'viewMenu' },
  ]);
  Menu.setApplicationMenu(menu);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  prepareDesktopPreferences(app.getPath('userData'));
  registerStore(ipcMain, { userData: app.getPath('userData') });

  app.whenReady().then(async () => {
    boot('boot: whenReady');
    // A server that an earlier launch left behind is stopped before this one
    // starts: it would hold the files of this installation, and the next
    // update could not write them.
    await bootHelpers.stopLeftoverServer({ userData: app.getPath('userData') });
    splashWindow = createSplash();
    buildMenu();
    updater.onStateChange(buildMenu);

    // uBlock is armor, not a dependency: a hung or failed extension load must
    // never block the boot, so it is raced against a timeout and the app
    // proceeds (with a visible complaint) if the engine misbehaves.
    try {
      uboExtensionId = await Promise.race([
        session.defaultSession.extensions
          .loadExtension(FILTER_PATH, { allowFileAccess: true })
          .then((ext) => {
            boot('boot: uBlock loaded');
            return ext.id;
          }),
        new Promise((_, reject) => {
          setTimeout(() => reject(new Error('extension load timed out after 15 s')), 15_000);
        }),
      ]);
    } catch (error) {
      boot(`boot: uBlock load failed: ${error.message}`);
      dialog.showErrorBox(
        'Streamed Arena',
        `Failed to load the ad blocker (uBlock Origin):\n\n${error.message}`,
      );
    }

    // Embed storage isolation: every StreamFree/legacy embed frame gets private
    // in-memory storage so parallel players cannot share mute/volume/quality
    // state across multistream slots (one server change used to cut audio on
    // every stream at once). Failure here only means the old shared-storage
    // behavior — degraded, never fatal, so it logs instead of nagging.
    try {
      await session.defaultSession.extensions.loadExtension(ISOLATOR_PATH);
      boot('boot: embed isolator loaded');
    } catch (error) {
      boot(`boot: embed isolator failed: ${error.message}`);
      console.warn('[arena] embed isolator extension failed to load:', error.message);
    }

    // The resolver: the app's own way of asking a provider's page what it
    // plays. It is a service of its own, on the loopback interface, and the
    // server is told where to find it. A resolver that does not start is not
    // a reason to refuse the app: the providers that need it are then offered
    // in their own frame, as they were before.
    let resolverPort = 0;
    try {
      const resolver = await startResolver({});
      resolverPort = resolver.port;
      boot(`boot: resolver on port ${resolver.port}`);
    } catch (error) {
      boot(`boot: resolver failed: ${error.message}`);
      console.warn('[arena] the embed resolver did not start:', error.message);
    }

    try {
      const { child, port } = await bootHelpers.startServer(resolverPort, {
        serverScript: SERVER_SCRIPT,
        userData: app.getPath('userData'),
      });
      bootHelpers.rememberServer(child.pid, port, { userData: app.getPath('userData') });
      serverProcess = child;
      await bootHelpers.waitForServer(`http://127.0.0.1:${port}/tv`);
      boot(`boot: server up on port ${port}`);
      createWindow(`http://127.0.0.1:${port}/tv`);
    } catch (error) {
      closeSplash();
      dialog.showErrorBox('Streamed Arena', `Failed to start the embedded server:\n\n${error.message}`);
      app.quit();
      return;
    }

    // Fallback #2 — absolute. Whatever happened above, the app shows itself
    // and never strands the user behind a splash.
    setTimeout(() => revealMainWindow('10s-absolute'), 10_000);

    // Auto-update: periodic release checks start shortly after the window is
    // up, so a slow network never delays app startup.
    updater.start(() => mainWindow);
  });

  app.on('window-all-closed', () => {
    boot('quit: window-all-closed');
    stopServer();
    app.quit();
  });

  app.on('before-quit', () => {
    boot('quit: before-quit');
    stopServer();
  });

  process.on('exit', () => {
    boot('quit: process exit');
    stopServer();
  });
}
