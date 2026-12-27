// Starts the same standalone Next.js server used by the desktop app, but
// entirely inside the Android application's private storage.
// Node 24's ARMv7 V8 can abort when young and full GC phases overlap.
require('node:v8').setFlagsFromString('--no-separate-gc-phases');
const fs = require('node:fs');
const path = require('node:path');
const { app } = require('bridge');

const dataDir = path.join(app.datadir(), 'arena-data');
const mediaDir = path.join(dataDir, 'media');
fs.mkdirSync(mediaDir, { recursive: true });

const sourcesFile = path.join(dataDir, 'personal-sources.json');
if (!fs.existsSync(sourcesFile)) {
  fs.writeFileSync(sourcesFile, `${JSON.stringify({ strict: false, scrapers_only: true }, null, 2)}\n`);
}

process.env.NODE_ENV = 'production';
const phone = fs.existsSync(path.join(__dirname, 'phone.flag'));
process.env.PORT = phone ? '3002' : '3000';
process.env.ARENA_RESOLVER_PORT = phone ? '3913' : '3911';
process.env.HOSTNAME = '127.0.0.1';
process.env.HOME = dataDir;
process.env.ARENA_MEDIA_CACHE = mediaDir;
process.env.ARENA_PERSONAL_SOURCES_FILE = sourcesFile;
process.env.ARENA_MIRROR_SCHEDULE_FILE = path.join(dataDir, 'mirror-schedule.json');
process.env.ARENA_SCRAPERS_ONLY = '1';
// TV cards do not show speculative feed counts. Resolve a match only when it
// is opened, and bound simultaneous media buffers on the 2 GB device.
process.env.ARENA_BOARD_COUNTS = '0';
process.env.ARENA_INGEST_CONCURRENCY = '4';
// There is no Electron binary on Android. The direct HTTP scrapers work
// locally; a browser-only resolver must never try to launch a desktop app.
delete process.env.ARENA_RESOLVER_ELECTRON;

require('./server.js');
