// The embedded server, stood up.
//
// The app is a client of nobody: it runs its own server, on the loopback
// interface by default (the Android LAN host explicitly opts into LAN access),
// and the window asks it. The server is a plain Node process
// running the app's own standalone bundle - no daemon, no install, no
// service - so both of the app's own shells (the desktop one and the TV
// one) stand it up exactly the same way, from here.
//
// The helpers take what they need: the userData directory of the shell that
// calls them (the TV shell has its own) and the path of the server bundle.

const http = require('node:http');
const { spawn } = require('child_process');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');

const BOOT_DEBUG = process.env.ARENA_BOOT_DEBUG === '1';
function boot(message) {
  if (!BOOT_DEBUG) return;
  try {
    fs.appendFileSync(
      path.join(process.env.TEMP || '.', 'arena-boot.log'),
      `${new Date().toISOString()} ${message}\n`,
    );
  } catch {
    // Diagnostics must never break the boot.
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function waitForServer(url, timeoutMs = 30000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = async () => {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
        if (response.ok || response.status === 404) return resolve();
      } catch {
        // not up yet
      }
      if (Date.now() - started > timeoutMs) return reject(new Error('Server did not start in time'));
      setTimeout(attempt, 250);
    };
    attempt();
  });
}

function startServer(resolverPort, options = {}) {
  const SERVER_SCRIPT = options.serverScript;
  const userData = options.userData;
  const requestedPort = Number(options.port);
  const portReady = Number.isInteger(requestedPort) && requestedPort > 0
    ? Promise.resolve(requestedPort)
    : freePort();
  return portReady.then((port) => {
    const child = spawn(process.execPath, [SERVER_SCRIPT], {
      cwd: path.dirname(SERVER_SCRIPT),
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        NODE_ENV: 'production',
        PORT: String(port),
        HOSTNAME: options.host || '127.0.0.1',
        // The resolver runs in the shell's own process - it needs a browser,
        // and that process is the one that has one. The server is told where
        // to find it; without it the providers that publish only their own
        // player are offered as they are, in their own frame.
        ...(resolverPort ? { ARENA_RESOLVER_PORT: String(resolverPort) } : {}),
        // The sources the user brought themselves live in the shell's own
        // data directory, next to the settings store. The server writes and
        // reads them there - the install directory belongs to the installer.
        ARENA_PERSONAL_SOURCES_FILE: path.join(userData, 'personal-sources.json'),
        // The schedule of the mirror is written down as well: the site
        // refuses readers now and then, and the app keeps the games it
        // knows while the refusal lasts.
        ARENA_MIRROR_SCHEDULE_FILE: path.join(userData, 'mirror-schedule.json'),
      },
      stdio: ['ignore', 'ignore', 'ignore'],
    });

    // An async spawn failure ('error' event) must never escape as an
    // uncaught exception - waitForServer's timeout already covers the UX.
    child.once('error', (error) => {
      boot(`server: spawn error ${error.code ?? ''} ${error.message}`);
    });

    return { child, port };
  });
}

/**
 * The file that says which server is running.
 *
 * The server is a child of the shell's process, and a child does not die
 * with its parent when the app is killed - it keeps running, it keeps the
 * files of this installation open, and the next update cannot write them.
 * The pid of the server is written down, so the next launch can stop what
 * the last one left behind.
 */
function serverPidFile(options) {
  const userData = options?.userData;
  if (!userData) return null;
  return path.join(userData, options?.pidFileName || 'server.pid');
}

function rememberServer(pid, port, options = {}) {
  const file = serverPidFile(options);
  if (!file || !pid) return;
  try {
    fs.writeFileSync(file, `${pid} ${port}`);
  } catch {
    // The pid is a convenience, not a requirement.
  }
}

function forgetServer(options = {}) {
  const file = serverPidFile(options);
  if (!file) return;
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // Nothing to do.
  }
}

/** Stops a server that an earlier launch left running. */
async function stopLeftoverServer(options = {}) {
  const file = serverPidFile(options);
  if (!file) return;
  let pid = 0;
  let port = 0;
  try {
    const parts = fs.readFileSync(file, 'utf8').trim().split(/\s+/);
    pid = Number.parseInt(parts[0] ?? '', 10);
    port = Number.parseInt(parts[1] ?? '', 10);
  } catch {
    return;
  }
  if (!Number.isInteger(pid) || pid <= 0) return;
  // The server has to answer on the port that was written down: a pid alone
  // is not enough, because the number may have been given to something else
  // in the meantime.
  if (!Number.isInteger(port) || port <= 0 || !(await answers(port))) {
    forgetServer(options);
    return;
  }
  try {
    process.kill(pid, 'SIGTERM');
    boot(`leftover server stopped: pid ${pid} on port ${port}`);
  } catch {
    // It is already gone - nothing to stop.
  }
  forgetServer(options);
}

/** True when something of this app answers on the port. */
function answers(port) {
  return new Promise((resolve) => {
    const request = http.request(
      { host: '127.0.0.1', port, path: '/', timeout: 1500 },
      (response) => {
        response.resume();
        resolve(true);
      },
    );
    request.on('error', () => resolve(false));
    request.on('timeout', () => {
      request.destroy();
      resolve(false);
    });
    request.end();
  });
}

module.exports = {
  freePort,
  waitForServer,
  startServer,
  stopLeftoverServer,
  answers,
  rememberServer,
  forgetServer,
};