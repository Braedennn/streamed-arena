// Regression checks for request aborts and resets. No external network is used.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const source = await readFile(new URL('../lib/server/upstream.ts', import.meta.url), 'utf8');
const output = ts.transpileModule(source, {
  compilerOptions: {
    esModuleInterop: true,
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;
const module = { exports: {} };
const mocks = {
  '@/lib/server/outbound': await loadMediaModule('lib/server/outbound.ts'),
  '@/lib/server/resolver': {
    isBrowserDoor: () => false,
    movedAddress: () => '',
    noteBrowserDoor: () => {},
    pageForAddress: () => null,
    resolverFetch: async () => null,
    resolverMediaFetch: async () => null,
    resolverResolve: async () => null,
  },
};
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
vm.runInContext(output, context, { filename: 'lib/server/upstream.ts' });

async function loadMediaModule(relative, mocks = {}) {
  const filename = new URL(`../${relative}`, import.meta.url);
  const source = await readFile(filename, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      esModuleInterop: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const mediaModule = { exports: {} };
  const mediaContext = vm.createContext({
    console,
    process,
    Buffer,
    URL,
    AbortController,
    setTimeout,
    clearTimeout,
    exports: mediaModule.exports,
    module: mediaModule,
    require: (id) => (Object.hasOwn(mocks, id) ? mocks[id] : require(id)),
  });
  vm.runInContext(compiled, mediaContext, { filename: relative });
  return mediaModule.exports;
}

function livePlaylist(base, first, count = 20) {
  const segments = Array.from({ length: count }, (_, index) => (
    `#EXTINF:6,\n${base}${first + index}.ts`
  )).join('\n');
  return `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n#EXT-X-MEDIA-SEQUENCE:${first}\n${segments}\n`;
}

async function waitUntil(predicate, message) {
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(predicate(), message);
}

let requests = 0;
let noteSlowBody;
const slowBody = new Promise((resolve) => {
  noteSlowBody = resolve;
});
const server = createServer((request, response) => {
  requests += 1;
  if (request.url === '/redirect') {
    response.writeHead(302, { location: '/final', 'content-length': '128' });
    response.flushHeaders();
    setImmediate(() => response.socket?.destroy());
    return;
  }
  if (request.url === '/slow-body') {
    response.writeHead(200, { 'content-length': '1024' });
    response.flushHeaders();
    noteSlowBody();
    const timer = setTimeout(() => response.end(), 5_000);
    timer.unref();
    return;
  }
  if (request.url === '/feed/index.m3u8') {
    response.writeHead(302, { location: '/media/live/index.m3u8' });
    response.end();
    return;
  }
  if (request.url === '/media/live/index.m3u8') {
    response.end('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n#EXT-X-MEDIA-SEQUENCE:8\n#EXTINF:6,\nsegment.ts\n');
    return;
  }
  if (request.url === '/media/live/segment.ts') {
    response.end(Buffer.alloc(376, 0x47));
    return;
  }
  response.end('#EXTM3U\n');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
const port = typeof address === 'object' && address ? address.port : 0;
const base = `http://127.0.0.1:${port}`;
const uncaught = [];
const onUncaught = (error) => uncaught.push(error);
process.on('uncaughtException', onUncaught);
const cacheSandbox = await mkdtemp(resolve('.debug/upstream-cache-'));
const previousCache = process.env.ARENA_MEDIA_CACHE;
process.env.ARENA_MEDIA_CACHE = cacheSandbox;

try {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    module.exports.upstreamText(`${base}/aborted`, { signal: controller.signal, retries: 0 }),
    /aborted/,
  );
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(requests, 0, 'an already-aborted retry does not open another upstream request');
  assert.deepEqual(uncaught, [], 'destroying an aborted request does not leak ECONNRESET');

  const bodyController = new AbortController();
  const bodyWork = module.exports.upstreamText(`${base}/slow-body`, { signal: bodyController.signal, retries: 0 });
  await slowBody;
  bodyController.abort();
  await assert.rejects(bodyWork, /aborted/i, 'aborting after response headers also terminates the body read');

  const redirected = await module.exports.upstreamText(`${base}/redirect`, { retries: 0 });
  assert.equal(redirected.status, 200);
  assert.equal(redirected.body, '#EXTM3U\n');
  assert.equal(redirected.headers['x-arena-source'], `${base}/final`, 'the final redirect URL is retained as the relative-media base');
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(uncaught, [], 'a reset while draining a redirect is contained');

  const playlist = await loadMediaModule('lib/server/media/playlist.ts');
  const probe = await loadMediaModule('lib/server/direct/probe.ts', {
    '@/lib/server/upstream': module.exports,
    '@/lib/server/media/playlist': playlist,
    '@/lib/server/media/format': await loadMediaModule('lib/server/media/format.ts'),
  });
  const redirectedProbe = await probe.probeCandidate(`${base}/feed/index.m3u8`, ['']);
  assert.equal(redirectedProbe.ok, true, redirectedProbe.reason || 'relative media is resolved against the redirect target');
  assert.equal(redirectedProbe.variants[0]?.manifestUrl, `${base}/media/live/index.m3u8`, 'the probed variant keeps its final redirect address');

  const channels = await loadMediaModule('lib/server/media/channels.ts');
  const cache = await loadMediaModule('lib/server/media/cache.ts');
  await cache.writeSegment('cache-race-check', 'arriving.ts', Buffer.alloc(188, 0x47));
  await cache.writeSegment('cache-race-check', 'stale.ts', Buffer.alloc(188, 0x47));
  const partial = `${cache.segmentPath('cache-race-check', 'pending.ts')}.part`;
  await writeFile(partial, Buffer.alloc(188, 0x47));
  let cacheKeep = [];
  const pruning = cache.pruneChannel('cache-race-check', () => cacheKeep);
  cacheKeep = ['arriving.ts'];
  await pruning;
  assert.ok(await cache.readSegment('cache-race-check', 'arriving.ts'), 'a segment retained after the directory read survives pruning');
  assert.equal(await cache.readSegment('cache-race-check', 'stale.ts'), null, 'an evicted segment is still pruned');
  assert.equal((await readFile(partial)).length, 188, 'pruning never removes an in-flight partial write');
  let firstWriteAllowed = true;
  const firstWrite = cache.writeSegment(
    'cache-race-check',
    'owned.ts',
    Buffer.alloc(188, 0x11),
    () => firstWriteAllowed,
  );
  firstWriteAllowed = false;
  const ownedWrite = cache.writeSegment('cache-race-check', 'owned.ts', Buffer.alloc(188, 0x47));
  await assert.rejects(firstWrite, /cancelled/);
  await ownedWrite;
  assert.equal((await cache.readSegment('cache-race-check', 'owned.ts'))?.[0], 0x47, 'a cancelled writer cannot remove its replacement');

  const oldManifest = 'https://old.test/index.m3u8';
  const newManifest = 'https://new.test/index.m3u8';
  let releaseOldAnswer;
  let noteOldRequest;
  const oldRequested = new Promise((resolve) => {
    noteOldRequest = resolve;
  });
  const oldAnswer = new Promise((resolve) => {
    releaseOldAnswer = resolve;
  });
  let replacementBody = livePlaylist('https://new.test/', 200);
  const slowManifest = 'https://slow.test/index.m3u8';
  let slowPlaylist = livePlaylist('https://slow.test/', 300);
  let slowSegmentRequests = 0;
  let noteSlowSegment;
  const slowSegmentRequested = new Promise((resolve) => {
    noteSlowSegment = resolve;
  });
  let releaseSlowSegment;
  const slowSegmentAnswer = new Promise((resolve) => {
    releaseSlowSegment = resolve;
  });
  const stoppedManifest = 'https://stopped.test/index.m3u8';
  const audioMasterManifest = 'https://master.test/index.m3u8';
  const audioVideoManifest = 'https://video.test/index.m3u8';
  const alternateAudioManifest = 'https://audio.test/index.m3u8';
  let noteStoppedSegment;
  const stoppedSegmentRequested = new Promise((resolve) => {
    noteStoppedSegment = resolve;
  });
  let releaseStoppedSegment;
  const stoppedSegmentAnswer = new Promise((resolve) => {
    releaseStoppedSegment = resolve;
  });
  let stoppedSegmentSignal;
  let replacementSegmentSignal;
  let noteReplacementSegment;
  const replacementSegmentRequested = new Promise((resolve) => {
    noteReplacementSegment = resolve;
  });
  let releaseReplacementSegment;
  const replacementSegmentAnswer = new Promise((resolve) => {
    releaseReplacementSegment = resolve;
  });
  const deniedWrites = [];
  let rescueCalls = 0;
  let activeRescues = 0;
  let maximumActiveRescues = 0;
  const ingest = await loadMediaModule('lib/server/media/ingest.ts', {
    '@/lib/server/upstream': {
      upstreamText: async (url) => {
        if (url === oldManifest) {
          noteOldRequest();
          return oldAnswer;
        }
        if (url === newManifest) {
          return {
            status: 200,
            headers: {},
            body: replacementBody,
          };
        }
        if (url === slowManifest) {
          return {
            status: 200,
            headers: {},
            body: slowPlaylist,
          };
        }
        if (url === stoppedManifest) {
          return {
            status: 200,
            headers: {},
            body: livePlaylist('https://stopped.test/', 400),
          };
        }
        if (url === audioMasterManifest) {
          return {
            status: 200,
            headers: {},
            body: `#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="english",NAME="English",DEFAULT=YES,AUTOSELECT=YES,URI="${alternateAudioManifest}"\n#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1280x720,AUDIO="english"\n${audioVideoManifest}\n`,
          };
        }
        if (url === audioVideoManifest) {
          return { status: 200, headers: {}, body: livePlaylist('https://video.test/', 500, 3) };
        }
        if (url === alternateAudioManifest) {
          return { status: 200, headers: {}, body: livePlaylist('https://audio.test/', 700, 3) };
        }
        if (url === 'https://stuck.test/index.m3u8') return { status: 503, headers: {}, body: '' };
        throw new Error(`unexpected playlist: ${url}`);
      },
      upstreamBuffer: async (url, options) => {
        if (url === 'https://slow.test/300.ts') {
          slowSegmentRequests += 1;
          noteSlowSegment();
          return slowSegmentAnswer;
        }
        if (url === 'https://stopped.test/400.ts') {
          stoppedSegmentSignal = options?.signal;
          noteStoppedSegment();
          return stoppedSegmentAnswer;
        }
        if (url === 'https://replace.test/900.ts') {
          replacementSegmentSignal = options?.signal;
          noteReplacementSegment();
          return replacementSegmentAnswer;
        }
        return {
          status: 200,
          headers: {},
          body: Buffer.alloc(188, 0x47),
        };
      },
    },
    '@/lib/server/media/playlist': playlist,
    '@/lib/server/media/cache': {
      pruneChannel: async () => {},
      pruneOldRuns: async () => {},
      purgeChannel: async () => {},
      writeSegment: async (channelId, name, body, shouldWrite) => {
        if (shouldWrite && !shouldWrite()) {
          deniedWrites.push(`${channelId}/${name}`);
          throw new Error('segment write was cancelled');
        }
      },
    },
    '@/lib/server/media/channels': channels,
    '@/lib/server/media/upstream': {
      refreshUpstream: async (channel, entry) => channel.streamKey === 'failed-renewal' ? entry : null,
      tokenExpiryMs: () => null,
      rescueMatch: async () => {
        rescueCalls += 1;
        activeRescues += 1;
        maximumActiveRescues = Math.max(maximumActiveRescues, activeRescues);
        await new Promise((resolve) => setTimeout(resolve, 20));
        activeRescues -= 1;
        return null;
      },
      rotateUpstream: (channel) => {
        if (channel.streamKey === 'failed-renewal') {
          channel.upstreamIndex++;
          channels.newGeneration(channel);
          return true;
        }
        throw new Error('the successful replacement must not rotate again');
      },
    },
    '@/lib/server/media/watchers': { watcherCount: () => 1 },
    '@/lib/server/media/format': {
      looksLikeAudio: () => true,
      looksLikeMedia: () => true,
      unwrapMedia: (body) => body,
    },
    '@/lib/server/media/ad': { advertisementReason: () => null },
  });
  const stuck = channels.ensureChannel({
    streamKey: 'failed-renewal', slot: 'match', quality: '720p',
    upstreams: [
      { serverId: 'stuck', manifestUrl: 'https://stuck.test/index.m3u8', referers: [''], personal: false },
      { serverId: 'backup', manifestUrl: newManifest, referers: [''], personal: false },
    ],
  });
  stuck.lastSegmentAt = Date.now();
  await ingest.ingestOnce(stuck);
  await ingest.ingestOnce(stuck);
  assert.equal(stuck.upstreamIndex, 0, 'allow one renewal on a previously working playlist');
  await ingest.ingestOnce(stuck);
  assert.equal(stuck.upstreamIndex, 1, 'an unchanged dead URL cannot reset the failure count forever');

  const channel = channels.ensureChannel({
    streamKey: 'stale-ingest-check',
    slot: 'match',
    quality: '720p',
    upstreams: [
      {
        serverId: 'old',
        manifestUrl: oldManifest,
        referers: [''],
        personal: false,
        fixed: true,
      },
      {
        serverId: 'new',
        manifestUrl: newManifest,
        referers: [''],
        personal: false,
        fixed: true,
      },
    ],
  });
  channels.holdSegment(channel, {
    name: '100-0-old.ts',
    sequence: 100,
    duration: 6,
    uri: 'https://old.test/100.ts',
    publishedAtMs: null,
    programDateTime: null,
    bytes: 188,
  });

  const stale = ingest.ingestOnce(channel);
  await oldRequested;
  channel.rejected.add('old');
  channel.upstreamIndex = 1;
  channels.newGeneration(channel);
  await ingest.ingestOnce(channel);
  await waitUntil(
    () => Math.max(...[...channel.segments.values()].map((segment) => segment.sequence)) === 120,
    'background downloads fill the replacement playlist',
  );
  const namesBefore = [...channel.segments.keys()].sort();
  const manifestAt = channel.lastManifestAt;
  const sequenceBase = channel.sequenceBase;
  assert.equal(channel.generation, 1);
  assert.equal(Math.max(...[...channel.segments.values()].map((segment) => segment.sequence)), 120);

  releaseOldAnswer({
    status: 200,
    headers: {},
    body: livePlaylist('https://old.test/', 700000),
  });
  await stale;
  assert.deepEqual(
    [...channel.segments.keys()].sort(),
    namesBefore,
    'a late playlist from the dropped door adds no segments to its replacement',
  );
  assert.equal(channel.lastManifestAt, manifestAt, 'the late answer does not replace fresh channel state');
  assert.equal(channel.sequenceBase, sequenceBase, 'the late answer does not renumber the replacement');

  replacementBody = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n';
  const emptyReplacement = channels.ensureChannel({
    streamKey: 'empty-replacement-check',
    slot: 'match',
    quality: '720p',
    upstreams: [{ serverId: 'new', manifestUrl: newManifest, referers: [''], personal: false, fixed: true }],
  });
  channels.holdSegment(emptyReplacement, {
    name: '100-0-old.ts',
    sequence: 100,
    duration: 6,
    uri: 'https://old.test/100.ts',
    publishedAtMs: null,
    programDateTime: null,
    bytes: 188,
  });
  channels.newGeneration(emptyReplacement);
  await ingest.ingestOnce(emptyReplacement);
  assert.equal(emptyReplacement.baseGeneration, 0, 'an empty replacement playlist does not commit a sequence base');
  assert.equal(emptyReplacement.sequenceBase, 0, 'an empty replacement playlist leaves numbering untouched');
  replacementBody = livePlaylist('https://new.test/', 200);
  await ingest.ingestOnce(emptyReplacement);
  await waitUntil(
    () => [...emptyReplacement.segments.values()].some((segment) => segment.sequence === 120),
    'the replacement reserve fills without blocking playlist reads',
  );
  const replacementSequences = [...emptyReplacement.segments.values()]
    .filter((segment) => segment.name.includes('-1-'))
    .map((segment) => segment.sequence);
  assert.equal(Math.min(...replacementSequences), 101, 'the first nonempty replacement continues after the played prefix');
  assert.equal(Math.max(...replacementSequences), 120, 'the replacement receives one contiguous application sequence range');

  const overlap = channels.ensureChannel({
    streamKey: 'overlap-check', slot: 'match', quality: '720p',
    upstreams: [{ serverId: 'new', manifestUrl: newManifest, referers: [''], personal: false, fixed: true }],
  });
  const stamp = Date.now() - 30_000;
  channels.holdSegment(overlap, {
    name: '50-0-old.ts', sequence: 50, duration: 6, uri: 'https://old.test/50.ts',
    programDateTime: new Date(stamp + 6_000).toISOString(), publishedAtMs: null, bytes: 188,
  });
  channels.newGeneration(overlap);
  const stamped = (count) => livePlaylist('https://new.test/', 200, count)
    .replace('#EXTINF:', `#EXT-X-PROGRAM-DATE-TIME:${new Date(stamp).toISOString()}\n#EXTINF:`);
  replacementBody = stamped(2);
  await ingest.ingestOnce(overlap);
  assert.equal(overlap.baseGeneration, 0, 'a replacement containing only old footage stays unpublished');
  replacementBody = stamped(5);
  await ingest.ingestOnce(overlap);
  await waitUntil(() => overlap.lastAppSequence >= 53, 'new footage arrives after the overlap');
  await ingest.ingestOnce(overlap);
  assert.equal(overlap.segments.size, 4, 'the next poll cannot reinsert old footage');
  assert.equal([...overlap.segments.values()].find(s => s.sequence === 51)?.uri, 'https://new.test/202.ts');
  replacementBody = livePlaylist('https://new.test/', 200);

  const audioParent = channels.ensureChannel({
    streamKey: 'alternate-audio-check',
    slot: 'match',
    quality: '720p',
    upstreams: [{ serverId: 'master', manifestUrl: audioMasterManifest, referers: [''], personal: false, fixed: true }],
  });
  await ingest.ingestOnce(audioParent);
  const audioId = audioParent.audio?.channelId;
  assert.ok(audioId, 'a master audio rendition creates a hidden local channel');
  const audioChannel = channels.getChannel(audioId);
  assert.ok(audioChannel, 'the hidden audio channel is registered');
  await waitUntil(() => audioChannel.segments.size === 3, 'the alternate audio is prefetched alongside video');
  assert.equal(audioChannel.upstreams.map((entry) => entry.serverId).join(','), 'audio', 'the hidden channel has no parent or provider door');
  assert.equal(audioChannel.upstreams[0]?.manifestUrl, alternateAudioManifest);
  assert.equal(audioChannel.upstreams[0]?.fixed, true);
  const audioGeneration = audioChannel.generation;
  // A pool poll reports the master URL without its discovered rendition.
  channels.ensureChannel({
    streamKey: audioParent.streamKey,
    slot: audioParent.slot,
    quality: '720p',
    upstreams: [{ ...audioParent.upstreams[0], audio: undefined }],
  });
  await ingest.ingestOnce(audioParent);
  assert.equal(audioParent.audio?.channelId, audioId, 'audio remains attached after the master becomes a cached media URI');
  assert.equal(channels.currentUpstream(audioParent)?.audio?.uri, alternateAudioManifest, 'the active media upstream retains its audio association');
  assert.equal(audioChannel.generation, audioGeneration, 'refreshing an unchanged rendition does not restart audio');
  ingest.stopIngest(audioChannel.id);
  const rescuesBeforeAudioRetry = rescueCalls;
  audioChannel.rejected.add('audio');
  await ingest.ingestOnce(audioChannel);
  assert.equal(rescueCalls, rescuesBeforeAudioRetry, 'a rejected audio rendition retries itself instead of resolving the parent match');
  assert.equal(audioChannel.upstreams.map((entry) => entry.serverId).join(','), 'audio', 'an audio retry cannot acquire a master playlist door');
  assert.equal(channels.currentUpstream(audioChannel)?.serverId, 'audio');
  await ingest.resetStream('alternate-audio-check');

  const liveChannel = channels.ensureChannel({
    streamKey: 'download-liveness-check',
    slot: 'match',
    quality: '720p',
    upstreams: [{ serverId: 'slow', manifestUrl: slowManifest, referers: [''], personal: false, fixed: true }],
  });
  await ingest.ingestOnce(liveChannel);
  await slowSegmentRequested;
  await waitUntil(
    () => [...liveChannel.segments.values()].some((segment) => segment.sequence === 319),
    'one unresolved oldest fragment does not block later background downloads',
  );
  const beforeSecondPoll = liveChannel.lastManifestAt;
  slowPlaylist = livePlaylist('https://slow.test/', 301);
  await ingest.ingestOnce(liveChannel);
  assert.ok(liveChannel.lastManifestAt > beforeSecondPoll, 'playlist polling continues while an old segment is unresolved');
  await waitUntil(
    () => [...liveChannel.segments.values()].some((segment) => segment.sequence === 320),
    'the next live-edge fragment downloads behind the unresolved old request',
  );
  await ingest.ingestOnce(liveChannel);
  assert.equal(slowSegmentRequests, 1, 'in-flight segments are deduplicated across playlist cycles');
  const beforeLateDownload = [...liveChannel.segments.keys()];
  liveChannel.rejected.add('slow');
  channels.newGeneration(liveChannel);
  releaseSlowSegment({ status: 200, headers: {}, body: Buffer.alloc(188, 0x47) });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(
    [...liveChannel.segments.keys()],
    beforeLateDownload,
    'a late segment download cannot write into a replacement generation',
  );

  slowPlaylist = livePlaylist('https://replace.test/', 900, 1);
  const replacing = channels.ensureChannel({
    streamKey: 'replacement-download-check',
    slot: 'match',
    quality: '1080p',
    upstreams: [
      { serverId: 'slow', manifestUrl: slowManifest, referers: [''], personal: false, fixed: true },
      { serverId: 'new', manifestUrl: newManifest, referers: [''], personal: false, fixed: true },
    ],
  });
  replacing.lastSegmentAt = Date.now() - 10_000;
  await ingest.ingestOnce(replacing);
  await replacementSegmentRequested;
  assert.equal(replacing.failovers, 0, 'an active replacement download is not rotated away during the stall window');
  replacing.rejected.add('slow');
  replacing.upstreamIndex = 1;
  channels.newGeneration(replacing);
  await ingest.ingestOnce(replacing);
  await waitUntil(
    () => [...replacing.segments.values()].some((segment) => segment.sequence === 19),
    'a failover aborts old downloads and fills the new feed without waiting for them',
  );
  assert.equal(replacementSegmentSignal?.aborted, true, 'a failover aborts the previous generation download');
  releaseReplacementSegment({ status: 200, headers: {}, body: Buffer.alloc(188, 0x47) });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(
    [...replacing.segments.keys()].some((name) => name.startsWith('900-')),
    false,
    'a late old-generation segment cannot enter after failover',
  );

  const stopped = channels.ensureChannel({
    streamKey: 'stopped-download-check',
    slot: 'match',
    quality: '720p',
    upstreams: [{ serverId: 'stopped', manifestUrl: stoppedManifest, referers: [''], personal: false, fixed: true }],
  });
  const stoppedPass = ingest.ingestOnce(stopped);
  await stoppedSegmentRequested;
  await stoppedPass;
  await ingest.resetStream('stopped-download-check');
  assert.equal(stoppedSegmentSignal?.aborted, true, 'reset aborts the active segment request');
  const afterReset = channels.ensureChannel({
    streamKey: 'stopped-download-check',
    slot: 'match',
    quality: '720p',
    upstreams: [{ serverId: 'new', manifestUrl: newManifest, referers: [''], personal: false, fixed: true }],
  });
  await ingest.ingestOnce(afterReset);
  await waitUntil(() => afterReset.segments.size === 20, 'the replacement channel fills after reset');
  releaseStoppedSegment({ status: 200, headers: {}, body: Buffer.alloc(188, 0x47) });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(stopped.segments.size, 0, 'a stopped segment cannot enter the old channel after reset');
  assert.equal(afterReset.segments.size, 20, 'a late stopped download does not disturb the replacement channel');
  assert.ok(
    deniedWrites.some((name) => name.startsWith(`${stopped.id}/400-0-`)),
    'a response that ignores abort is still rejected before its disk write',
  );

  let noteRefreshRequest;
  const refreshRequested = new Promise((resolve) => {
    noteRefreshRequest = resolve;
  });
  let releaseRefresh;
  const refreshAnswer = new Promise((resolve) => {
    releaseRefresh = resolve;
  });
  let noteRescueRequest;
  const rescueRequested = new Promise((resolve) => {
    noteRescueRequest = resolve;
  });
  let releaseRescue;
  const rescueAnswer = new Promise((resolve) => {
    releaseRescue = resolve;
  });
  let rescuePersonal = false;
  const mediaUpstream = await loadMediaModule('lib/server/media/upstream.ts', {
    '@/lib/server/media/playlist': playlist,
    '@/lib/server/provider': { providerReferers: () => [''] },
    '@/lib/server/streamfree': {
      isProviderMatch: () => false,
      resolveManifestUrl: async () => {
        noteRefreshRequest();
        return refreshAnswer;
      },
      resolveServers: async () => null,
    },
    '@/lib/server/media/channels': channels,
    '@/lib/server/media/sources': {
      personalSourceFor: async () => {
        if (!rescuePersonal) return null;
        noteRescueRequest();
        await rescueAnswer;
        return { url: newManifest, kind: 'match' };
      },
    },
    '@/lib/server/media/quality': { automaticQualityAllowed: () => true },
    '@/lib/server/mode': { strictMode: () => false },
    '@/lib/server/direct/resolve': { resolveDirectSources: async () => ({ sources: [] }) },
    '@/lib/server/sources/resolve': { invalidateMatchSources: () => {}, resolveMatchSources: async () => ({ sources: [] }), sourceById: async () => null },
    '@/lib/server/sources/providers': { refreshProviderFeed: async () => null },
    '@/lib/server/sources/providers/embed': { forgetEmbed: () => {}, isEmbedPage: () => false },
    '@/lib/server/resolver': { resolverForget: async () => {} },
  });
  const pregame = channels.ensureChannel({
    streamKey: 'pregame-recovery',
    slot: 'match',
    quality: '1080p',
    upstreams: ['played', 'page1', 'page2', 'page3'].map((serverId, index) => ({
      serverId, manifestUrl: index ? '' : oldManifest, referers: [''], personal: false,
    })),
  });
  pregame.retryServerId = 'played';
  for (const expected of ['page1', 'played', 'page2', 'page3']) {
    assert.equal(mediaUpstream.rotateUpstream(pregame, true), true);
    assert.equal(channels.currentUpstream(pregame)?.serverId, expected, 'retry the proven feed only once before exhausting unresolved pages');
  }
  assert.equal(mediaUpstream.rotateUpstream(pregame, true), false);

  assert.equal(await mediaUpstream.refreshUpstream(emptyReplacement, emptyReplacement.upstreams[0]), null, 'an unchanged fixed door is not a successful refresh');
  assert.equal(
    mediaUpstream.tokenExpiryMs('https://cdn.test/ESPN/index.m3u8?token=RVNQTnxub19jaGVja19pcHwxNzk3NjUwMjgw.signature'),
    1797650280000,
    'a signed playlist token reports its expiry timestamp',
  );
  assert.equal(
    mediaUpstream.tokenExpiryMs('https://cdn.test/ESPN/index.m3u8'),
    null,
    'a plain playlist address has no token expiry',
  );
  const refreshChannel = channels.ensureChannel({
    streamKey: 'cancelled-refresh-check',
    slot: 'match',
    quality: '720p',
    upstreams: [{ serverId: 'moving', manifestUrl: oldManifest, referers: [''], personal: false, fixed: false }],
  });
  let refreshAllowed = true;
  const refreshing = mediaUpstream.refreshUpstream(
    refreshChannel,
    refreshChannel.upstreams[0],
    () => refreshAllowed,
  );
  await refreshRequested;
  refreshAllowed = false;
  releaseRefresh('https://fresh.test/index.m3u8');
  assert.equal(await refreshing, null, 'a cancelled refresh returns no committed door');
  assert.equal(refreshChannel.upstreams[0]?.manifestUrl, oldManifest, 'a late refresh cannot replace the current door');
  assert.equal(refreshChannel.generation, 0, 'a late refresh cannot advance the generation');

  const tokenChannel = channels.ensureChannel({
    streamKey: 'token-refresh-check',
    slot: 'match',
    quality: '720p',
    upstreams: [{
      serverId: 'moving-token',
      manifestUrl: 'https://fresh.test/index.m3u8?token=old',
      referers: [''],
      personal: false,
      fixed: false,
    }],
  });
  const tokenRefreshed = await mediaUpstream.refreshUpstream(tokenChannel, tokenChannel.upstreams[0]);
  assert.equal(tokenRefreshed?.manifestUrl, 'https://fresh.test/index.m3u8', 'a successful refresh returns the fresh door');
  assert.equal(tokenChannel.upstreams[0]?.manifestUrl, 'https://fresh.test/index.m3u8', 'a successful refresh updates the current door');
  assert.equal(tokenChannel.generation, 0, 'a token-only refresh keeps the playing feed generation');

  const movedChannel = channels.ensureChannel({
    streamKey: 'moved-refresh-check',
    slot: 'match',
    quality: '720p',
    upstreams: [{ serverId: 'moving-path', manifestUrl: oldManifest, referers: [''], personal: false, fixed: false }],
  });
  const movedRefreshed = await mediaUpstream.refreshUpstream(movedChannel, movedChannel.upstreams[0]);
  assert.equal(movedRefreshed?.manifestUrl, 'https://fresh.test/index.m3u8', 'a moved feed is refreshed to its new address');
  assert.equal(movedChannel.upstreams[0]?.manifestUrl, 'https://fresh.test/index.m3u8', 'a moved feed replaces the old address');
  assert.equal(movedChannel.generation, 1, 'a different media path advances the feed generation');

  const rescueChannel = channels.ensureChannel({
    streamKey: 'cancelled-rescue-check',
    slot: 'match',
    quality: '720p',
  });
  rescuePersonal = true;
  let rescueAllowed = true;
  const rescuing = mediaUpstream.rescueMatch(rescueChannel, () => rescueAllowed);
  await rescueRequested;
  rescueAllowed = false;
  releaseRescue();
  assert.equal(await rescuing, null, 'a cancelled rescue returns no committed door');
  assert.equal(rescueChannel.upstreams.length, 0, 'a late rescue cannot replace the door list');
  assert.equal(rescueChannel.failovers, 0, 'a late rescue cannot record a failover');
  rescuePersonal = false;

  let boardWatching = true;
  let nativeCountCalls = 0;
  let finishNativeCount;
  const counts = await loadMediaModule('lib/server/sources/counts.ts', {
    '@/lib/server/mode': { strictMode: async () => false },
    '@/lib/server/streamfree': { isProviderMatch: async () => false, resolveServers: async () => null },
    '@/lib/server/sources/resolve': {
      resolveNativeMatchSources: async () => {
        nativeCountCalls += 1;
        return new Promise((resolve) => {
          finishNativeCount = resolve;
        });
      },
    },
    '@/lib/server/sources/verified': {
      isHdQuality: () => false,
      verifiedOf: () => ({ count: 0, hd: false }),
    },
    '@/lib/server/media/watchers': { hasWatchers: () => boardWatching },
  });
  counts.requestFeedCount('playback-count-pause');
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(nativeCountCalls, 0, 'watching a match prevents unrelated board media probes');
  boardWatching = false;
  counts.requestFeedCount('playback-count-pause');
  await waitUntil(() => nativeCountCalls === 1, 'the queued board count resumes after playback');
  for (let request = 0; request < 5; request += 1) counts.requestFeedCount('playback-count-pause');
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(nativeCountCalls, 1, 'a board count stays pending until its real resolver settles');
  finishNativeCount({ sources: [], game: null, providerName: '' });
  await waitUntil(
    () => counts.feedCountOf('playback-count-pause') !== undefined,
    'a late empty count is recorded for retry suppression',
  );
  counts.requestFeedCount('playback-count-pause');
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(nativeCountCalls, 1, 'a late empty count is not immediately retried underneath playback');
  process.env.ARENA_BOARD_COUNTS = '0';
  try {
    counts.requestFeedCount('disabled-board-count');
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(nativeCountCalls, 1, 'constrained TV boards do not resolve unused feed counts');
    assert.equal(counts.feedCountOf('disabled-board-count'), undefined);
  } finally {
    delete process.env.ARENA_BOARD_COUNTS;
  }

  const duplicate = channels.ensureChannel({ streamKey: 'duplicate-ingest-check', slot: 'match', quality: '720p' });
  duplicate.createdAt = 1;
  ingest.ensureIngest(duplicate);
  assert.ok(duplicate.createdAt > 1, 'the cold-start deadline begins with ingest, not with an earlier server-list offer');
  ingest.ensureIngest(duplicate);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(rescueCalls, 1, 'concurrent manifest starts share one channel ingest loop');
  assert.equal(maximumActiveRescues, 1, 'duplicate starts never overlap fallback rescue resolution');
  ingest.stopIngest(duplicate.id);
  assert.equal(ingest.isIngesting(duplicate.id), false);
  ingest.ensureIngest(duplicate);
  ingest.stopIngest(duplicate.id);
  ingest.ensureIngest(duplicate);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(ingest.isIngesting(duplicate.id), true, 'an old stopped loop cannot unregister its replacement');
  assert.equal(duplicate.ingesting, true, 'an old stopped loop cannot mark a restarted channel idle');
  ingest.stopIngest(duplicate.id);

  console.log('upstream checks passed: requests, ingest liveness, recovery and board scheduling');
} finally {
  process.off('uncaughtException', onUncaught);
  if (previousCache === undefined) delete process.env.ARENA_MEDIA_CACHE;
  else process.env.ARENA_MEDIA_CACHE = previousCache;
  await rm(cacheSandbox, { recursive: true, force: true });
  await new Promise((resolve) => server.close(resolve));
}
