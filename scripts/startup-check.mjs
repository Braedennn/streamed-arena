import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
import { createCipheriv } from 'node:crypto';
import {
  FALLBACK_DELAY_MS,
  HD_PREFERENCE_MS,
  SOURCE_STARTUP_DEADLINE_MS,
  selectStartupSources,
  withinStartup,
} from '../lib/server/sources/selection.ts';
import { safeExternalUrl } from '../lib/server/outbound.ts';

const require = createRequire(import.meta.url);
const source = (id, quality = '1080p', score = 100) => ({ id, quality, score, unmeasured: false });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

assert.equal(FALLBACK_DELAY_MS, 750, 'fallback discovery starts promptly after a click');
assert.equal(HD_PREFERENCE_MS, 3_500, 'native HD retains a short preference window');
assert.equal(SOURCE_STARTUP_DEADLINE_MS, 10_000, 'source discovery has a bounded ten-second outcome');

{
  let finishLatePrimary;
  const latePrimary = new Promise((resolve) => { finishLatePrimary = resolve; });
  const started = Date.now();
  const early = await withinStartup(latePrimary, null, 25);
  assert.equal(early, null, 'a slow primary pool yields to another playable resolver');
  assert.ok(Date.now() - started < 75, 'the primary pool grace period is bounded');
  finishLatePrimary({ servers: ['late-primary'], state: 'ready' });
  assert.equal((await latePrimary).servers[0], 'late-primary', 'the late primary still finishes for its cache');
}

{
  let fallbackCalls = 0;
  const result = await selectStartupSources({
    native: async (note) => {
      await sleep(5);
      note(source('native-hd'));
    },
    fallback: async () => {
      fallbackCalls += 1;
      return [source('fallback-sd', '400p', 25)];
    },
    fallbackDelayMs: 25,
    hdPreferenceMs: 60,
    deadlineMs: 100,
  });
  assert.equal(result.selectedFallback, false);
  assert.equal(result.sources[0]?.id, 'native-hd');
  await sleep(35);
  assert.equal(fallbackCalls, 0, 'early native HD cancels delayed fallback resolution');
}

{
  const started = Date.now();
  const result = await selectStartupSources({
    native: async () => {
      await sleep(120);
    },
    fallback: async () => [source('fallback-sd', '400p', 25)],
    fallbackDelayMs: 5,
    hdPreferenceMs: 35,
    deadlineMs: 90,
  });
  assert.equal(result.selectedFallback, true, 'healthy fallback SD beats an indefinite native HD spinner');
  assert.ok(Date.now() - started >= 30, 'fallback does not prematurely displace the HD preference window');
  assert.ok(Date.now() - started < 90, 'fallback is selected within the bounded startup deadline');
}

{
  const started = Date.now();
  const result = await selectStartupSources({
    native: async () => {
      throw new Error('native failed immediately');
    },
    fallback: async () => [source('early-fallback-sd', '400p', 25)],
    fallbackDelayMs: 0,
    hdPreferenceMs: 30,
    deadlineMs: 70,
  });
  assert.equal(result.sources[0]?.id, 'early-fallback-sd', 'early native failure does not discard healthy fallback SD');
  assert.equal(result.selectedFallback, true);
  assert.ok(Date.now() - started >= 25, 'early fallback SD still leaves native HD its preference window');
  assert.ok(Date.now() - started < 70, 'early fallback SD is selected before the startup deadline');
}

{
  const clickedAt = Date.now();
  await sleep(35);
  let fallbackStartedAt = 0;
  const result = await selectStartupSources({
    startedAtMs: clickedAt,
    native: async () => {
      await sleep(80);
    },
    fallback: async () => {
      fallbackStartedAt = Date.now();
      return [source('click-relative-fallback', '400p', 25)];
    },
    fallbackDelayMs: 25,
    hdPreferenceMs: 55,
    deadlineMs: 90,
  });
  assert.equal(result.sources[0]?.id, 'click-relative-fallback');
  assert.ok(fallbackStartedAt - clickedAt < 50, 'metadata time is included in the fallback delay, not added to it');
  assert.ok(Date.now() - clickedAt < 90, 'metadata time is included in the overall startup deadline');
}

{
  const result = await selectStartupSources({
    native: async (note) => {
      await sleep(45);
      note(source('native-after-fallback-failure', '720p', 90));
    },
    fallback: async () => {
      throw new Error('transient fallback failure');
    },
    fallbackDelayMs: 2,
    hdPreferenceMs: 25,
    deadlineMs: 90,
  });
  assert.equal(result.sources[0]?.id, 'native-after-fallback-failure');
  assert.equal(result.selectedFallback, false);
}

{
  const started = Date.now();
  const result = await selectStartupSources({
    native: async () => {
      throw new Error('native failed explicitly');
    },
    fallback: async () => [],
    fallbackDelayMs: 0,
    hdPreferenceMs: 20,
    deadlineMs: 200,
  });
  assert.deepEqual(result.sources, []);
  assert.equal(result.timedOut, false);
  assert.ok(Date.now() - started < 200, 'two explicit failures finish early rather than spinning to the deadline');
}

{
  const started = Date.now();
  const result = await selectStartupSources({
    native: async () => new Promise(() => {}),
    fallback: async () => new Promise(() => {}),
    fallbackDelayMs: 0,
    hdPreferenceMs: 20,
    deadlineMs: 55,
  });
  assert.equal(result.timedOut, true);
  assert.deepEqual(result.sources, []);
  assert.ok(Date.now() - started < 100, 'unresponsive providers have a hard bounded outcome');
}

{
  let fallbackSignal;
  const result = await selectStartupSources({
    native: async (note) => {
      await sleep(25);
      note(source('native-cancel', '1080p', 100));
    },
    fallback: async (signal) => {
      fallbackSignal = signal;
      return new Promise(() => {});
    },
    fallbackDelayMs: 0,
    hdPreferenceMs: 60,
    deadlineMs: 90,
  });
  assert.equal(result.sources[0]?.id, 'native-cancel');
  assert.equal(fallbackSignal?.aborted, true, 'a selected native feed cancels an in-flight fallback');
}

async function loadAk47(upstreamText) {
  const normalize = (value) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
  const mocks = {
    '@/lib/server/upstream': { upstreamText },
    '@/lib/server/outbound': { safeExternalUrl },
    '@/lib/server/sources/providers/names': {
      sameEvent: (first, second) =>
        first.every(Boolean) && second.every(Boolean) &&
        ((normalize(first[0]) === normalize(second[0]) && normalize(first[1]) === normalize(second[1])) ||
          (normalize(first[0]) === normalize(second[1]) && normalize(first[1]) === normalize(second[0]))),
      teamsOfTitle: (title) => {
        const match = /^(.+?)\s+(?:vs\.?|v\.?|@)\s+(.+?)$/i.exec(title);
        return match ? [match[1], match[2]] : [title, ''];
      },
    },
  };
  const filename = new URL('../lib/server/sources/providers/ak47live.ts', import.meta.url);
  const compiled = ts.transpileModule(await readFile(filename, 'utf8'), {
    compilerOptions: { esModuleInterop: true, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const context = vm.createContext({
    console,
    process,
    Buffer,
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    exports: module.exports,
    module,
    require: (id) => (Object.hasOwn(mocks, id) ? mocks[id] : require(id)),
  });
  vm.runInContext(compiled, context, { filename: 'ak47live.ts' });
  return module.exports;
}

function encrypt(value) {
  const key = Buffer.from('az1sUE8zNnNUVXpN', 'ascii');
  const iv = Buffer.from('dz00QVhsNmZZU0Fw', 'ascii');
  const cipher = createCipheriv('aes-128-cbc', key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]).toString('base64');
  const outer = Buffer.from(encrypted, 'ascii');
  outer.reverse();
  for (let index = 0; index < outer.length - 1; index += 2) {
    const current = outer[index];
    outer[index] = outer[index + 1];
    outer[index + 1] = current;
  }
  return outer.toString('base64');
}

const now = Date.now();
const stamp = now - 30 * 60_000;
const date = new Date(stamp);
const pad = (value) => String(value).padStart(2, '0');
const scheduleDate = `${pad(date.getUTCDate())}/${pad(date.getUTCMonth() + 1)}/${date.getUTCFullYear()}`;
const scheduleTime = `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
const scheduled = (first, second, path) => ({
  event: JSON.stringify({
    visible: true,
    teamAName: first,
    teamBName: second,
    date: scheduleDate,
    time: scheduleTime,
    links: path,
    link_names: ['HD'],
  }),
});
const eventsBody = encrypt([
  scheduled('Alpha United', 'Beta City', 'pro/alpha.txt'),
  scheduled('Gamma FC', 'Delta FC', 'pro/gamma.txt'),
  scheduled('Other One', 'Other Two', 'pro/unrelated.txt'),
]);
const proBody = encrypt([{ name: 'HD', link: 'https://media.example.test/live/index.m3u8|Referer=https://context.example.test/&Origin=https://context.example.test&user-agent=TestAgent/1.0' }]);
const calls = [];
const ak47 = await loadAk47(async (url) => {
  calls.push(url);
  if (url === 'https://hellobabu.xyz/events.txt') return { status: 200, headers: {}, body: eventsBody };
  if (url.endsWith('/playlist.txt')) return { status: 200, headers: {}, body: '' };
  if (url === 'https://hellobabu.xyz/pro/alpha.txt' || url === 'https://hellobabu.xyz/pro/gamma.txt') {
    return { status: 200, headers: {}, body: proBody };
  }
  throw new Error(`unexpected request ${url}`);
});

const request = (teams) => ({ title: teams.join(' vs '), teams, startsAt: stamp, state: 'in', now });
const [alpha, gamma] = await Promise.all([
  ak47.resolveAk47LiveCandidates(request(['Alpha United', 'Beta City'])),
  ak47.resolveAk47LiveCandidates(request(['Gamma FC', 'Delta FC'])),
]);
assert.equal(calls.filter((url) => url === 'https://hellobabu.xyz/events.txt').length, 1, 'catalog loading is single-flight');
assert.equal(alpha.length, 1);
assert.equal(gamma.length, 1);
assert.equal(alpha[0].quality, 'SD', 'provider HD labels are not trusted as measured quality');
assert.equal(alpha[0].requestHeaders.origin, 'https://context.example.test');
assert.equal(alpha[0].requestHeaders['user-agent'], 'TestAgent/1.0');
assert.equal(alpha[0].guardExternal, true);
assert.ok(!calls.some((url) => url.includes('unrelated')), 'no source of an unrelated event is resolved');
assert.ok(!calls.some((url) => url.includes('media.example.test')), 'resolving candidates does not ingest media');

const wrong = await ak47.resolveAk47LiveCandidates(request(['Alpha United', 'Beta City Reserves']));
assert.equal(wrong.length, 0, 'a loosely similar title is not the same event');
const future = { ...request(['Alpha United', 'Beta City']), startsAt: now + 2 * 60 * 60_000, state: 'pre' };
assert.equal((await ak47.resolveAk47LiveCandidates(future)).length, 0, 'an event that has not started is not a provider failure');

{
  let healthy = false;
  let catalogCalls = 0;
  const recovering = await loadAk47(async (url) => {
    if (url === 'https://hellobabu.xyz/events.txt') catalogCalls += 1;
    if (!healthy) return { status: 503, headers: {}, body: '' };
    if (url === 'https://hellobabu.xyz/events.txt') return { status: 200, headers: {}, body: eventsBody };
    if (url.endsWith('/playlist.txt')) return { status: 200, headers: {}, body: '' };
    if (url === 'https://hellobabu.xyz/pro/alpha.txt') return { status: 200, headers: {}, body: proBody };
    throw new Error(`unexpected recovery request ${url}`);
  });
  assert.equal((await recovering.resolveAk47LiveCandidates(request(['Alpha United', 'Beta City']))).length, 0);
  healthy = true;
  assert.equal((await recovering.resolveAk47LiveCandidates(request(['Alpha United', 'Beta City']))).length, 1, 'a failed catalog answer is retried instead of cached as empty');
  assert.equal(catalogCalls, 2, 'catalog recovery performs a fresh lookup');
}

for (const rejected of [
  'https://media.example.test/live/index.mpd',
  'https://127.0.0.1/live/index.m3u8',
  'https://192.168.1.8/live/index.m3u8',
  'https://user:secret@media.example.test/live/index.m3u8',
  'https://embed.st/live/index.m3u8',
  'https://media.example.test/live/index.html',
]) {
  assert.equal(ak47.hostableAk47Url(rejected), false, `non-hostable result rejected: ${rejected}`);
}
assert.equal(ak47.hostableAk47Url('https://media.example.test/live/index.m3u8?token=hidden'), true);

const parsed = ak47.parseAk47M3u(`#EXTM3U
#EXTINF:-1 group-title="Football",Soccer: Alpha United vs Beta City --- CH 2
#EXTVLCOPT:http-referrer=https://context.example.test/
#EXTVLCOPT:http-origin=https://context.example.test
#EXTVLCOPT:http-user-agent=PlaylistAgent/2.0
https://media.example.test/live/index.m3u8
#EXTINF:-1,Alpha United vs Beta City
https://media.example.test/live/index.mpd
`);
assert.equal(parsed.length, 1, 'DASH rows are not treated as HLS');
assert.equal(parsed[0].source.channelName, 'CH 2');
assert.equal(parsed[0].source.userAgent, 'PlaylistAgent/2.0');

{
  let startupSelections = 0;
  let fallbackCalls = 0;
  let preparedAt = 0;
  const mocks = {
    '@/lib/espn': { sameTeam: () => false },
    '@/lib/utils': { splitTitle: () => ({ home: '', away: '' }) },
    '@/lib/server/board': {
      espnBoard: async () => [],
      espnGameById: async () => {
        await sleep(3_500);
        return {
          id: 'delayed-metadata',
          title: 'Alpha United vs Beta City',
          date: Date.now(),
          state: 'in',
          home: { name: 'Alpha United' },
          away: { name: 'Beta City' },
          networks: [],
        };
      },
      parseEspnGameId: (key) => key === 'delayed-metadata-check'
        ? { sport: 'basketball', league: 'nba', eventId: 'delayed-metadata' }
        : null,
    },
    '@/lib/server/mode': { scrapersOnly: () => false, strictMode: async () => false },
    '@/lib/server/streamfree': { providerMatchName: async () => '' },
    '@/lib/server/direct/resolve': { resolveDirectSources: async () => ({ sources: [] }) },
    '@/lib/server/direct/probe': { probeCandidate: async () => ({ ok: false }), refusedByProbe: () => false },
    '@/lib/server/media/quality': { automaticQualityAllowed: () => true },
    '@/lib/server/media/playlist': await import('../lib/server/media/playlist.ts'),
    '@/lib/server/sources/providers': {
      providerFeedSets: async () => ({ first: [], remaining: Promise.resolve([]) }),
      providerFeedsFor: async () => [],
      providerMatchById: async () => null,
      providerMatchesForMatch: async () => [],
    },
    '@/lib/server/sources/broadcast': await import('../lib/server/sources/broadcast.ts'),
    '@/lib/server/sources/providers/embed': { isEmbedPage: () => false },
    '@/lib/server/sources/providers/names': { teamsOfTitle: (title) => [title, ''] },
    '@/lib/server/sources/providers/ak47live': {
      prepareAk47LiveCatalog: async () => {
        fallbackCalls += 1;
        preparedAt = Date.now();
      },
      resolveAk47LiveCandidates: async () => {
        fallbackCalls += 1;
        return [];
      },
    },
    '@/lib/server/sources/selection': {
      selectStartupSources: async () => {
        startupSelections += 1;
        return { sources: [], selectedFallback: false, timedOut: false };
      },
    },
  };
  const filename = new URL('../lib/server/sources/resolve.ts', import.meta.url);
  const compiled = ts.transpileModule(await readFile(filename, 'utf8'), {
    compilerOptions: { esModuleInterop: true, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  const context = vm.createContext({
    console,
    process,
    Buffer,
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    exports: module.exports,
    module,
    require: (id) => (Object.hasOwn(mocks, id) ? mocks[id] : require(id)),
  });
  vm.runInContext(compiled, context, { filename: 'resolve.ts' });
  await module.exports.resolveNativeMatchSources('board-only-native-check');
  assert.equal(startupSelections, 0, 'board-native resolution never enters clicked-match startup selection');
  assert.equal(fallbackCalls, 0, 'board-native resolution never resolves AK47');

  mocks['@/lib/server/sources/selection'].selectStartupSources = selectStartupSources;
  const clickedAt = Date.now();
  await module.exports.resolveMatchSources('delayed-metadata-check');
  assert.ok(preparedAt - clickedAt >= 650, 'the clicked fallback does not start before its delay');
  assert.ok(preparedAt - clickedAt < 1_600, 'slow match metadata does not postpone the clicked AK47 catalog');

  const coldEvent = {
    id: 'cold-football',
    title: 'Alpha United at Beta City',
    sport: 'football',
    league: 'NFL',
    network: 'CBS',
    startsAt: now,
    endsAt: now + 3600,
    live: true,
    teams: ['Alpha United', 'Beta City'],
  };
  mocks['@/lib/server/sources/providers'].providerMatchesForMatch = async () => [{ api: { id: 'ppv' }, event: coldEvent }];
  mocks['@/lib/server/sources/providers'].providerFeedSets = async () => ({
    first: [{
      providerId: 'ppv',
      providerLabel: 'PPV',
      event: coldEvent,
      feed: {
        eventId: coldEvent.id,
        quality: '1080p',
        title: coldEvent.title,
        manifestUrl: null,
        playerUrl: 'https://taifood-blog.asia/embed/cold-football',
        referers: [],
      },
    }],
    remaining: Promise.resolve([]),
  });
  mocks['@/lib/server/sources/providers/embed'].isEmbedPage = () => true;
  mocks['@/lib/server/sources/selection'].selectStartupSources = async (options) => {
    await options.native(() => undefined);
    return { sources: [], selectedFallback: false, timedOut: true };
  };
  const cold = await module.exports.resolveMatchSources('cold-football-check');
  assert.equal(cold.sources.length, 1, 'a slow provider door survives the bounded discovery deadline');
  assert.equal(cold.sources[0].unmeasured, true, 'the surviving door can finish warming through its manifest');
  assert.equal(cold.detail, 'provider feeds are still warming');

  mocks['@/lib/server/board'].parseEspnGameId = () => ({ sport: 'football', league: 'nfl', eventId: 'backup' });
  mocks['@/lib/server/board'].espnGameById = async () => ({
    ...coldEvent, home: { name: 'Alpha United' }, away: { name: 'Beta City' }, networks: ['CBS'],
  });
  mocks['@/lib/server/sources/providers'].providerFeedSets = async () => ({
    first: ['CBS USA', 'NFL Sunday Ticket'].map((title, index) => ({
      providerId: 'test', providerLabel: 'Test', event: coldEvent,
      feed: { title, eventId: coldEvent.id, quality: 'HD', referers: [],
        embedUrl: 'https://example.test/' + index,
        manifestUrl: index ? 'https://example.test/backup.m3u8' : null },
    })),
    remaining: Promise.resolve([]),
  });
  mocks['@/lib/server/direct/probe'].probeCandidate = async () => ({
    ok: true, variants: [{ quality: '720p' }], latencyMs: 100, edgeAgeSeconds: 4, mediaSequence: 100,
  });
  const backup = await module.exports.resolveMatchSources('backup-football-check');
  assert.equal(backup.sources[0]?.candidate.title, 'NFL Sunday Ticket', 'an offline named station cannot hide a playable event backup');
  assert.equal(backup.sources[0]?.unmeasured, false);

  const nba = { ...coldEvent, id: 'rockets', sport: 'basketball', league: 'NBA', title: 'Dallas Mavericks vs Houston Rockets' };
  mocks['@/lib/server/board'].espnGameById = async () => ({
    ...nba, home: { name: 'Houston Rockets' }, away: { name: 'Dallas Mavericks' }, networks: ['beIN Sports 1'],
  });
  mocks['@/lib/server/sources/providers'].providerFeedSets = async () => ({
    first: ['beIN Sports 1 France (mirror player)', 'Backup Stream', nba.title].map((title, index) => ({
      providerId: 'test', providerLabel: 'Test', event: nba,
      feed: { title, eventId: nba.id, quality: 'HD', referers: [], manifestUrl: 'https://example.test/' + index },
    })),
    remaining: Promise.resolve([]),
  });
  mocks['@/lib/server/direct/probe'].probeCandidate = async url => ({
    ok: true, variants: [{ quality: '1080p' }], latencyMs: 100, edgeAgeSeconds: 4, mediaSequence: 100,
    audioLanguage: url.endsWith('/1') ? 'fra' : 'eng',
  });
  const rockets = await module.exports.resolveMatchSources('espn_basketball_nba_401910239');
  assert.equal(rockets.sources.length, 1, 'French commentary is excluded from startup and fallback');
  assert.equal(rockets.sources[0].candidate.title, nba.title);
}

console.log('startup selection and AK47 checks passed');
