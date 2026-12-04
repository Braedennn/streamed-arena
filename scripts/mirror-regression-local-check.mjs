// Local regression checks for the mirror's cold cache, event clock and media probe.
// No app server or external network is used.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import ts from 'typescript';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const HOUR = 60 * 60_000;

function clockDate(clock) {
  return class ClockDate extends Date {
    constructor(...args) {
      super(...(args.length === 0 ? [clock.at] : args));
    }

    static now() {
      return clock.at;
    }
  };
}

async function loadTypeScript(relative, mocks, clock) {
  const filename = path.join(ROOT, relative);
  const source = await readFile(filename, 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: {
      esModuleInterop: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const module = { exports: {} };
  const localRequire = (id) => (Object.hasOwn(mocks, id) ? mocks[id] : require(id));
  const context = vm.createContext({
    __dirname: path.dirname(filename),
    __filename: filename,
    console,
    Date: clockDate(clock),
    AbortController,
    setTimeout,
    clearTimeout,
    exports: module.exports,
    module,
    process,
    require: localRequire,
  });
  vm.runInContext(output, context, { filename });
  return module.exports;
}

function mirrorEvent(id, category = 'NBA 🏀') {
  return {
    id: `daddylive-${id}`,
    teams: ['Home', 'Away'],
    league: 'NBA',
    category,
    channels: [{ id, name: 'Network' }],
    minuteOfDay: 23 * 60,
  };
}

function categoryPage(id = '99') {
  return `<div class="schedule__event"><div data-title="NBA : Home vs Away 23:00"><a href="watch.php?id=${id}" title="Network"></a></div></div>`;
}

async function scheduleHarness({ stored = null, clock, deferredRead = false, answer = () => null }) {
  let contents = stored === null ? null : JSON.stringify(stored);
  let pendingWrite = null;
  let releaseRead = null;
  const gate = deferredRead
    ? new Promise((resolve) => {
        releaseRead = resolve;
      })
    : null;
  const writes = [];
  const calls = [];
  let reads = 0;
  const fs = {
    mkdir: async () => {},
    readFile: async () => {
      reads += 1;
      if (gate) await gate;
      if (contents === null) throw new Error('no schedule');
      return contents;
    },
    writeFile: async (_file, data) => {
      pendingWrite = String(data);
      writes.push(JSON.parse(pendingWrite));
    },
    rename: async () => {
      contents = pendingWrite;
    },
  };
  const providerText = async (url) => {
    calls.push(url);
    return answer(url);
  };
  const api = await loadTypeScript(
    'lib/server/mirror/schedule.ts',
    {
      'node:fs/promises': fs,
      '@/lib/server/sources/providers/http': { providerText },
    },
    clock,
  );
  return {
    api,
    calls,
    writes,
    get reads() {
      return reads;
    },
    releaseRead() {
      releaseRead?.();
    },
  };
}

const turn = () => new Promise((resolve) => setImmediate(resolve));
async function waitFor(condition) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (condition()) return;
    await turn();
  }
  assert.ok(condition(), 'condition was not reached');
}

async function checkColdLoad() {
  const clock = { at: Date.parse('2026-01-02T01:00:00Z') };
  const query = 'NBA+%F0%9F%8F%80';
  const category = { name: 'NBA 🏀', query };
  const harness = await scheduleHarness({
    clock,
    deferredRead: true,
    stored: {
      at: clock.at - HOUR,
      categories: [{ ...category, events: [mirrorEvent('1')] }],
    },
  });
  const board = harness.api.mirrorEvents();
  const direct = harness.api.mirrorEventsByCategory(category);
  await turn();
  assert.equal(harness.reads, 1);
  assert.equal(harness.calls.length, 0, 'network started before the disk read completed');
  harness.releaseRead();
  const [boardEvents, directEvents] = await Promise.all([board, direct]);
  assert.equal(boardEvents[0]?.id, 'daddylive-1');
  assert.equal(directEvents[0]?.id, 'daddylive-1');
  assert.equal(harness.reads, 1, 'cold callers did not share one disk read');
}

async function checkCategoryFreshness() {
  const clock = { at: Date.parse('2026-01-02T01:00:00Z') };
  const first = { name: 'NBA 🏀', query: 'NBA' };
  const second = { name: 'NHL Ice Hockey', query: 'NHL' };
  const secondAt = clock.at - 5 * HOUR;
  const harness = await scheduleHarness({
    clock,
    stored: {
      at: clock.at,
      categories: [
        { ...first, at: clock.at - HOUR, events: [mirrorEvent('1')] },
        { ...second, at: secondAt, events: [mirrorEvent('2', second.name)] },
      ],
    },
    answer: (url) => (url.includes(`cat=${first.query}`) ? categoryPage('99') : null),
  });
  const fresh = await harness.api.mirrorEventsByCategory(first);
  assert.equal(fresh[0]?.id, 'daddylive-99');
  await waitFor(() => harness.writes.length > 0);
  const saved = harness.writes.at(-1);
  const savedSecond = saved.categories.find((entry) => entry.query === second.query);
  assert.equal(savedSecond.at, secondAt, 'saving one category refreshed another category');

  clock.at += 2 * HOUR;
  const reloaded = await scheduleHarness({ clock, stored: saved });
  const expired = await reloaded.api.mirrorEventsByCategory(second);
  assert.equal(expired.length, 0, 'the old category was revived by the whole-file save stamp');
  const stillFresh = await reloaded.api.mirrorEventsByCategory(first);
  assert.equal(stillFresh[0]?.id, 'daddylive-99');
}

async function checkFallbackFreshness() {
  const clock = { at: Date.parse('2026-01-02T01:00:00Z') };
  const category = { name: 'NBA 🏀', query: 'NBA' };
  const oldAt = clock.at - 6 * HOUR + 10 * 60_000;
  const harness = await scheduleHarness({
    clock,
    stored: {
      at: oldAt,
      categories: [{ ...category, at: oldAt, events: [mirrorEvent('1')] }],
    },
  });
  const fallback = await harness.api.mirrorEvents();
  assert.equal(fallback[0]?.id, 'daddylive-1');
  clock.at += 20 * 60_000;
  const expired = await harness.api.mirrorEvents();
  assert.equal(expired.length, 0, 'cached fallback pages advanced the whole board freshness');
  assert.equal(harness.reads, 1);
}

async function checkEventClock() {
  const clock = { at: Date.parse('2026-01-02T01:00:00Z') };
  const entry = mirrorEvent('1');
  const api = await loadTypeScript(
    'lib/server/sources/providers/daddylive.ts',
    {
      '@/lib/server/mirror/schedule': {
        mirrorEventChannels: () => [],
        mirrorEvents: async () => [entry],
      },
      '@/lib/server/mirror/edge': {
        mirrorChannelPage: () => null,
        mirrorManifestUrl: async () => null,
      },
      '@/lib/server/mirror/wideiptv': {
        wideIptvManifestUrl: async () => null,
        wideIptvPlayer: async () => null,
      },
      './names': { teamsOfTitle: () => [] },
    },
    clock,
  );
  let events = await api.daddyliveApi.events();
  assert.equal(new Date(events[0].startsAt * 1000).toISOString(), '2026-01-01T23:00:00.000Z');
  assert.equal(events[0].live, true);

  entry.minuteOfDay = 60;
  events = await api.daddyliveApi.events();
  assert.equal(new Date(events[0].startsAt * 1000).toISOString(), '2026-01-02T01:00:00.000Z');
  clock.at = Date.parse('2026-01-02T23:00:00Z');
  events = await api.daddyliveApi.events();
  assert.equal(new Date(events[0].startsAt * 1000).toISOString(), '2026-01-03T01:00:00.000Z');
  assert.equal(events[0].live, false, 'the pre-broadcast window does not mark a future game live');

  entry.minuteOfDay = 23 * 60;
  clock.at = Date.parse('2026-01-02T12:00:00Z');
  events = await api.daddyliveApi.events();
  assert.equal(new Date(events[0].startsAt * 1000).toISOString(), '2026-01-02T23:00:00.000Z');
  assert.equal(events[0].live, false, 'a future game is upcoming, not live');

}

async function checkProviderDeadline() {
  const api = await loadTypeScript(
    'lib/server/sources/providers/http.ts',
    {
      '@/lib/server/upstream': {
        upstreamText: async (_url, options) => new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        }),
      },
    },
    { at: Date.parse('2026-01-02T01:00:00Z') },
  );
  let watchdog;
  try {
    const answer = await Promise.race([
      api.providerText('https://provider.test/never-ends', { timeoutMs: 20 }),
      new Promise((_, reject) => {
        watchdog = setTimeout(() => reject(new Error('provider deadline was not enforced')), 250);
      }),
    ]);
    assert.equal(answer, null);
  } finally {
    clearTimeout(watchdog);
  }
}

async function runMirrorCheck(mode) {
  const now = Math.floor(Date.now() / 1000);
  const server = createServer((request, response) => {
    const url = request.url ?? '/';
    if (url === '/api/provider/streams') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({
        streams: [{
          stream_key: 'daddylive-1',
          team1: { name: 'Home' },
          team2: { name: 'Away' },
          match_timestamp: now,
          live_sources: ['live'],
        }],
      }));
      return;
    }
    if (url.startsWith('/api/servers')) {
      const rows = mode === 'missing'
        ? []
        : [{ proxyUrl: '/api/media/manifest?channel=1', label: 'Network HD' }];
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ servers: rows }));
      return;
    }
    if (url.startsWith('/api/media/manifest')) {
      if (mode === '503') {
        response.writeHead(503);
        response.end('not ready');
      } else if (mode === 'empty') {
        response.end('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:7\n#EXTINF:4,\n');
      } else {
        response.end('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:7\n#EXTINF:4,\n/api/media/segment?channel=1&n=1\n');
      }
      return;
    }
    if (url.startsWith('/api/media/segment')) {
      const bytes = Buffer.alloc(188);
      bytes[0] = 0x47;
      response.setHeader('content-type', 'video/mp2t');
      response.end(bytes);
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(ROOT, 'scripts/mirror-check.mjs')], {
        env: { ...process.env, BASE: base },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      child.stdout.on('data', (chunk) => {
        output += chunk;
      });
      child.stderr.on('data', (chunk) => {
        output += chunk;
      });
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, output }));
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function checkMediaProbe() {
  const unavailable = await runMirrorCheck('503');
  assert.equal(unavailable.code, 1);
  assert.match(unavailable.output, /status 503/);
  const empty = await runMirrorCheck('empty');
  assert.equal(empty.code, 1);
  assert.match(empty.output, /no hosted video segments/);
  const missing = await runMirrorCheck('missing');
  assert.equal(missing.code, 1);
  assert.match(missing.output, /no hosted playlist/);
  const playable = await runMirrorCheck('playable');
  assert.equal(playable.code, 0, playable.output);
  assert.match(playable.output, /9\/9 checks passed/);
}

const checks = [
  ['cold callers await one shared disk load', checkColdLoad],
  ['category freshness survives save and reload', checkCategoryFreshness],
  ['cached fallback does not refresh the board', checkFallbackFreshness],
  ['event hours use yesterday, today or tomorrow', checkEventClock],
  ['provider reads have a hard body deadline', checkProviderDeadline],
  ['the media probe requires a playable playlist and video', checkMediaProbe],
];
for (const [name, check] of checks) {
  await check();
  console.log(`ok ${name}`);
}
console.log(`${checks.length}/${checks.length} local regression checks passed`);
