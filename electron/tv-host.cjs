// Production Next.js and resolver host for the Android TV companion.
// The Android app loads this server's /tv page over the trusted home LAN.

const { app } = require('electron');
const path = require('node:path');
const os = require('node:os');
const bootHelpers = require('./server-boot.cjs');
const { startResolver } = require('./embed-resolver.cjs');

const ROOT = path.join(__dirname, '..');
const SERVER_SCRIPT = path.join(ROOT, '.next-standalone', 'standalone', 'server.js');
const FILTER_PATH = path.join(__dirname, 'extensions', 'netfilter');
const ISOLATOR_PATH = path.join(__dirname, 'extensions', 'isolator');
const PORT = Number(process.env.ARENA_TV_PORT || 3000);
const HOST = process.env.ARENA_TV_HOST || '0.0.0.0';

app.setName('Streamed Arena TV');
app.setAppUserModelId('com.streamed.arena.tv.host');

// Resolver windows are implementation details, not the host's lifecycle.
app.on('window-all-closed', () => {});

let serverProcess = null;
let resolverHandle = null;
let serverOptions = null;

app.whenReady().then(async () => {
  const userData = app.getPath('userData');
  serverOptions = { userData, pidFileName: 'tv-host-server.pid' };
  await bootHelpers.stopLeftoverServer(serverOptions);

  const fs = require('node:fs');
  const sources = path.join(userData, 'personal-sources.json');
  fs.mkdirSync(path.dirname(sources), { recursive: true });
  const existing = fs.existsSync(sources) ? JSON.parse(fs.readFileSync(sources, 'utf8') || '{}') : {};
  fs.writeFileSync(sources, `${JSON.stringify({ ...existing, strict: false, scrapers_only: true }, null, 2)}\n`, 'utf8');

  const { session } = require('electron');
  try {
    await session.defaultSession.extensions.loadExtension(FILTER_PATH, { allowFileAccess: true });
    await session.defaultSession.extensions.loadExtension(ISOLATOR_PATH);
  } catch (error) {
    console.warn('[tv-host] Resolver extensions could not be loaded:', error.message);
  }

  let resolverPort = 0;
  try {
    resolverHandle = await startResolver({});
    resolverPort = resolverHandle.port;
  } catch (error) {
    console.warn('[tv-host] Browser resolver could not start:', error.message);
  }

  const { child, port } = await bootHelpers.startServer(resolverPort, {
    serverScript: SERVER_SCRIPT,
    userData,
    host: HOST,
    port: PORT,
  });
  serverProcess = child;
  bootHelpers.rememberServer(child.pid, port, serverOptions);
  await bootHelpers.waitForServer(`http://127.0.0.1:${port}/tv`, 60_000);

  console.log(`[tv-host] Streamed Arena TV is ready on port ${port}.`);
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses || []) {
      if (address.family === 'IPv4' && !address.internal) {
        console.log(`[tv-host] Android URL: http://${address.address}:${port}/tv`);
      }
    }
  }
}).catch((error) => {
  console.error('[tv-host] Could not start:', error);
  app.quit();
});

function shutdown() {
  if (resolverHandle) {
    try { resolverHandle.close(); } catch { /* already closed */ }
    resolverHandle = null;
  }
  if (serverOptions) bootHelpers.forgetServer(serverOptions);
  if (serverProcess) {
    try { serverProcess.kill(); } catch { /* already gone */ }
    serverProcess = null;
  }
}

app.on('before-quit', shutdown);
process.on('SIGINT', () => app.quit());
process.on('SIGTERM', () => app.quit());
