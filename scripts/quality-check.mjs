// The quality the personal server opens, checked without a network.
import assert from 'node:assert/strict';
import {
  audioRendition,
  bestVariant,
  buildLocalMasterPlaylist,
  buildLocalPlaylist,
  isAmericanFootball,
  requiresEnglish,
  foreignStation,
  nonEnglishAudio,
  nonEnglishLanguage,
  isSpanishAudio,
  parsePlaylist,
  parseVariants,
  qualityOf,
  rankedVariants,
} from '../lib/server/media/playlist.ts';
import { isSpanishLanguage, mpegTsAudioLanguages, mpegTsTimelineIssue } from '../lib/server/media/format.ts';
import {
  currentUpstream,
  doorRank,
  ensureChannel,
  failoverAllowed,
  FAILOVER_INTERVAL_MS,
  forgetSegments,
  hasPlayed,
  holdSegment,
  INITIAL_PUBLISHED_SEGMENTS,
  MAX_PUBLISHED_SEGMENTS,
  newGeneration,
  preferBest,
  playbackWindow,
  publishableWindow,
  retainedSegmentNames,
} from '../lib/server/media/channels.ts';
import { automaticQualityAllowed } from '../lib/server/media/quality.ts';
import { bufferedAheadSeconds, reserveReady, liveSyncSeconds, startupBufferSeconds } from '../lib/playback-startup.ts';

assert.deepEqual(
  ['540p', '480p'].map((quality) => automaticQualityAllowed(quality)),
  [false, false],
  'automatic selection rejects known sub-720p renditions',
);
assert.deepEqual(
  ['720p', '1080p'].map((quality) => automaticQualityAllowed(quality)),
  [true, true],
  'automatic selection keeps 720p and sharper renditions',
);
assert.deepEqual(
  ['', 'auto', 'unknown', 'HD'].map((quality) => automaticQualityAllowed(quality)),
  [true, true, true, true],
  'unmeasured and generic HD labels remain eligible',
);

const master = `#EXTM3U
#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=7000000,BANDWIDTH=8000000,RESOLUTION=1280x720
# a comment between the attributes and the address is legal
720.m3u8
#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=3500000,BANDWIDTH=4000000,RESOLUTION=1920x1080
1080.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080
1080-fast.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=3840x2160
2160.m3u8
`;

const variants = parseVariants(master, 'https://example.test/path/master.m3u8');
assert.equal(variants.length, 4);
assert.equal(variants[0]?.bandwidth, 8_000_000, 'peak bandwidth is not average bandwidth');
assert.equal(variants[0]?.uri, 'https://example.test/path/720.m3u8');
assert.equal(
  bestVariant(variants)?.uri,
  'https://example.test/path/1080-fast.m3u8',
  'Full HD is preferred over UHD for live playback',
);
assert.equal(
  bestVariant(variants.filter((variant) => variant.resolution !== '3840x2160'))?.uri,
  'https://example.test/path/1080-fast.m3u8',
  '1080p beats a higher-bitrate 720p, then bandwidth breaks a same-resolution tie',
);
assert.equal(
  bestVariant([
    { uri: 'https://example.test/720.m3u8', bandwidth: 9_000_000, resolution: '1280x720' },
    { uri: 'https://example.test/1080.m3u8', bandwidth: 0, resolution: '1920x1080' },
  ])?.resolution,
  '1920x1080',
  'missing bandwidth never turns playlist order into a downgrade',
);
assert.deepEqual(
  rankedVariants(variants).map((variant) => variant.resolution),
  ['1920x1080', '1920x1080', '3840x2160', '1280x720'],
);
assert.equal(qualityOf('1920x1080', 4000000), '1080p');
assert.equal(qualityOf('', 4000000), '1080p');

const audioMaster = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio_0",NAME="English",LANGUAGE="eng",CHANNELS="2",DEFAULT=YES,AUTOSELECT=YES,URI="audio.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=7000000,RESOLUTION=1920x1080,AUDIO="audio_0"
video.m3u8
`;
const variantsWithAudio = parseVariants(audioMaster, 'https://example.test/live/master.m3u8');
assert.equal(variantsWithAudio[0]?.audioGroup, 'audio_0', 'the video keeps its master audio association');
const english = audioRendition(audioMaster, 'https://example.test/live/master.m3u8', 'audio_0');
assert.equal(english?.uri, 'https://example.test/live/audio.m3u8');
assert.equal(english?.name, 'English');
assert.equal(audioRendition(audioMaster, 'https://example.test/live/master.m3u8', 'missing'), null);

const mixedAudioMaster = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio_0",NAME="Español",LANGUAGE="es",DEFAULT=YES,AUTOSELECT=YES,URI="spanish.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio_0",NAME="English",LANGUAGE="en-US",DEFAULT=NO,AUTOSELECT=YES,URI="english.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=7000000,RESOLUTION=1920x1080,AUDIO="audio_0"
video.m3u8
`;
assert.equal(
  audioRendition(mixedAudioMaster, 'https://example.test/live/master.m3u8', 'audio_0')?.uri,
  'https://example.test/live/english.m3u8',
  'English commentary beats a Spanish commentary track marked DEFAULT=YES',
);
const nameOnlySpanish = mixedAudioMaster.replace('NAME="Español",LANGUAGE="es"', 'NAME="Spanish",LANGUAGE=""');
assert.equal(
  audioRendition(nameOnlySpanish, 'https://example.test/live/master.m3u8', 'audio_0')?.uri,
  'https://example.test/live/english.m3u8',
  'Spanish name is detected even without a language tag',
);
const unlabeledDefault = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio_0",NAME="Audio 1",DEFAULT=NO,URI="first.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio_0",NAME="Audio 2",DEFAULT=YES,URI="second.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=7000000,RESOLUTION=1920x1080,AUDIO="audio_0"
video.m3u8
`;
assert.equal(
  audioRendition(unlabeledDefault, 'https://example.test/live/master.m3u8', 'audio_0')?.uri,
  'https://example.test/live/second.m3u8',
  'without language labels the declared default track still wins',
);
assert.equal(isSpanishAudio({ name: 'Español', language: 'es-419' }), true);
assert.equal(isSpanishAudio({ name: 'English', language: 'eng' }), false);
assert.equal(isAmericanFootball('BYU Cougars vs Indiana Hoosiers', 'espn_football_college-football_401874295'), true);
assert.equal(isAmericanFootball('ncaaf — indiana vs brigham young', 'ncaaf'), true);
assert.equal(isAmericanFootball('Arsenal vs Chelsea', 'soccer'), false);
assert.equal(requiresEnglish('espn_basketball_nba_401910239'), true);
assert.equal(requiresEnglish('NBA Basketball'), true);
assert.equal(requiresEnglish('soccer'), false);
assert.equal(foreignStation('beIN Sports 1 France (mirror player)'), true);
assert.equal(foreignStation('5 STARS Israel HD'), true);
assert.equal(foreignStation('beIN Sports English 2'), false);
assert.equal(foreignStation('NBA League Pass'), false);
for (const language of ['fr-FR', 'fra', 'fre', 'es', 'por', 'ara', 'heb']) {
  assert.equal(nonEnglishLanguage(language), true);
}
for (const language of [undefined, 'und', 'eng', 'en-US']) assert.equal(nonEnglishLanguage(language), false);
assert.equal(nonEnglishAudio({ name: 'Français' }), true);
assert.equal(nonEnglishAudio({ name: 'Audio 1' }), false);

// Minimal PAT + PMT transport packets with an AAC stream language descriptor.
const makePatPacket = () => {
  const p = Buffer.alloc(188, 0xff);
  p[0] = 0x47; p[1] = 0x40; p[2] = 0; p[3] = 0x10; p[4] = 0;
  Buffer.from('00b00d0001c100000001f00000000000', 'hex').copy(p, 5);
  return p;
};
const makePmtPacket = () => {
  const p = Buffer.alloc(188, 0xff);
  p[0] = 0x47; p[1] = 0x50; p[2] = 0; p[3] = 0x10; p[4] = 0;
  Buffer.from('02b01d0001c10000e100f0001be100f0000fe101f0060a0465732d0000000000', 'hex').copy(p, 5);
  return p;
};
assert.deepEqual(
  mpegTsAudioLanguages(Buffer.concat([makePatPacket(), makePmtPacket()])),
  ['es'],
  'Spanish language descriptor is detected in muxed American football TS media',
);

const makePesPacket = (pid, streamId, pts) => {
  const p = Buffer.alloc(188, 0xff);
  p[0] = 0x47;
  p[1] = 0x40 | ((pid >> 8) & 0x1f);
  p[2] = pid & 0xff;
  p[3] = 0x10;
  p[4] = 0; p[5] = 0; p[6] = 1; p[7] = streamId; p[8] = 0; p[9] = 0;
  p[10] = 0x80; p[11] = 0x80; p[12] = 0x05;
  p[13] = 0x21 | (Math.floor(pts / 2 ** 29) & 0x0e);
  p[14] = Math.floor(pts / 2 ** 22) & 0xff;
  p[15] = 0x01 | ((Math.floor(pts / 2 ** 15) * 2) & 0xfe);
  p[16] = Math.floor(pts / 2 ** 7) & 0xff;
  p[17] = 0x01 | ((pts % 128) * 2);
  return p;
};
const videoMap = makePmtPacket();
videoMap[7] = 18; // End the program map after the H.264 entry and CRC.
const videoOnly = Buffer.concat([makePatPacket(), videoMap, makePesPacket(0x100, 0xe0, 90000)]);
assert.equal(mpegTsTimelineIssue(videoOnly), 'video only');
assert.equal(mpegTsTimelineIssue(videoOnly, true), null, 'separate audio is valid for a video-only rendition');

const timelineTs = (videoPts, audioPts) => Buffer.concat([
  makePatPacket(),
  makePmtPacket(),
  makePesPacket(0x100, 0xe0, videoPts),
  ...(audioPts === null ? [] : [makePesPacket(0x101, 0xc0, audioPts)]),
]);

assert.equal(
  mpegTsTimelineIssue(timelineTs(10 * 90_000, 10 * 90_000 + 3_600)),
  null,
  'aligned audio and video clocks pass the transport stream check',
);
assert.equal(
  mpegTsTimelineIssue(timelineTs(10 * 90_000, 30 * 90_000)),
  'the feed audio and video timelines do not match',
  'split audio and video clocks are refused before buffering forever',
);
assert.equal(
  mpegTsTimelineIssue(timelineTs(10 * 90_000, null)),
  'the feed has no audio',
  'a declared audio track with no audio packets is refused',
);
assert.equal(
  mpegTsTimelineIssue(timelineTs(2 ** 33 - 2 * 90_000, 1 * 90_000)),
  null,
  'a clock rolling over the 33-bit boundary still passes when aligned',
);
assert.equal(isSpanishLanguage('es-'), true);
assert.equal(isSpanishLanguage('eng'), false);
const localMaster = buildLocalMasterPlaylist({
  channelId: 'match__src',
  audioChannelId: 'match-audio__src',
  audio: english,
  bandwidth: 7_000_000,
});
assert.ok(localMaster.includes('URI="/api/media/manifest?channel=match-audio__src"'));
assert.ok(localMaster.includes('/api/media/manifest?channel=match__src&media=1'));
assert.equal(localMaster.includes('https://example.test'), false, 'the local master names no third-party host');

const sparseClock = parsePlaylist(`#EXTM3U
#EXT-X-MEDIA-SEQUENCE:74514
#EXT-X-PROGRAM-DATE-TIME:2026-12-06T00:40:00.395Z
#EXTINF:6.156,
74514.ts
#EXTINF:5.889,
74515.ts
#EXTINF:5.522,
74516.ts
#EXT-X-PROGRAM-DATE-TIME:2026-12-06T00:40:17.963Z
#EXTINF:7.007,
74517.ts
`, 'https://example.test/live/index.m3u8');
assert.deepEqual(
  sparseClock.segments.map((segment) => segment.programDateTime),
  [
    '2026-12-06T00:40:00.395Z',
    '2026-12-06T00:40:06.551Z',
    '2026-12-06T00:40:12.440Z',
    '2026-12-06T00:40:17.963Z',
  ],
  'sparse program-date-time tags advance by segment duration instead of repeating one timestamp',
);

const strmfree = { service: 'strmfree' };
const direct = { service: 'direct', direct: true };
assert.ok(
  doorRank(strmfree, 50, true) > doorRank(direct, 200, true),
  'a measured STRMfree backup server leads a sharper direct feed',
);
assert.ok(
  doorRank(strmfree, -100, false) < doorRank(direct, 50, true),
  'an unanswered STRMfree door does not displace a playing direct backup',
);
assert.ok(
  doorRank(strmfree, 50, true) > doorRank(strmfree, 40, true),
  'measurements still order the STRMfree backup servers themselves',
);
assert.equal(doorRank(direct, 50, true), 50, 'direct backup scores are unchanged');

const rotating = ensureChannel({
  streamKey: 'token-refresh-check',
  slot: 'match',
  quality: '1080p',
  upstreams: [{
    serverId: 'strmfree-origin',
    manifestUrl: 'https://strmfree.st/live/game1080p/index.m3u8?_t=old&_s=old',
    referers: [],
    personal: false,
    service: 'strmfree',
  }],
});
const generation = rotating.generation;
rotating.rejected.add('strmfree-origin');
ensureChannel({
  streamKey: 'token-refresh-check',
  slot: 'match',
  quality: '1080p',
  upstreams: [{
    serverId: 'strmfree-origin',
    manifestUrl: 'https://strmfree.st/live/game1080p/index.m3u8?_t=new&_s=new',
    referers: [],
    personal: false,
    service: 'strmfree',
  }],
});
assert.equal(rotating.generation, generation, 'a token-only refresh does not cut the playing feed');
assert.ok(rotating.upstreams[0]?.manifestUrl.includes('_t=new'), 'the fresh token replaces the old one');
assert.ok(rotating.rejected.has('strmfree-origin'), 'a token-only refresh does not resurrect a rejected door');

const primary = (id, backend = 'live') => ({
  serverId: id,
  manifestUrl: `https://strmfree.st/${backend}/game1080p/index.m3u8?_t=one`,
  referers: [],
  personal: false,
  service: 'strmfree',
});
const fallback = {
  serverId: 'source-direct',
  manifestUrl: 'https://direct.example/game/index.m3u8',
  referers: [],
  personal: false,
  service: 'daddylive',
};
const sticky = ensureChannel({
  streamKey: 'sticky-primary-check',
  slot: 'match',
  quality: '1080p',
  upstreams: [primary('strmfree-cdn', 'live-cdn'), fallback],
});
sticky.upstreamIndex = 1;
const promotedGeneration = sticky.generation;
assert.ok(preferBest(sticky), 'a measured primary can replace its temporary fallback');
assert.equal(sticky.generation, promotedGeneration + 1, 'the fallback-to-primary promotion happens once');
assert.equal(currentUpstream(sticky)?.serverId, 'strmfree-cdn');
assert.equal(sticky.failovers, 1);
ensureChannel({
  streamKey: 'sticky-primary-check',
  slot: 'match',
  quality: '1080p',
  upstreams: [primary('strmfree-origin'), primary('strmfree-cdn', 'live-cdn'), fallback],
});
assert.ok(preferBest(sticky), 'the primary remains selected after its rankings change');
assert.equal(sticky.generation, promotedGeneration + 1, 'rank changes do not cut healthy playback');
assert.equal(currentUpstream(sticky)?.serverId, 'strmfree-cdn', 'the playing door is sticky');

assert.equal(INITIAL_PUBLISHED_SEGMENTS, 3, 'the initial publication threshold defaults to three');
assert.equal(liveSyncSeconds(12, 4), 12, 'a cold window starts as far behind the edge as it can');
assert.equal(liveSyncSeconds(160, 4), 75, 'a deep cache starts 75 seconds behind the live edge');
assert.equal(reserveReady(0, 60000), false);
assert.equal(reserveReady(12, 15000), false);
assert.equal(reserveReady(12, 16000), true);
assert.equal(reserveReady(36, 0), true);
for (const duration of [0.5, 1, 2, 4, 6, 10]) {
  for (const count of [3, 4, 8, 40]) {
    const window = duration * count;
    const delay = liveSyncSeconds(window, duration);
    const opening = startupBufferSeconds(window, duration);
    assert.ok(delay <= window, 'the start is inside the playlist');
    assert.ok(delay >= opening + duration, 'a full segment of headroom exists before the live edge');
    assert.ok(opening > 0 && opening <= Math.min(10, duration * 3), 'opening reserve is bounded');
  }
}

const videoWithBuffer = (currentTime, ranges) => ({
  currentTime,
  buffered: {
    length: ranges.length,
    start: (index) => ranges[index][0],
    end: (index) => ranges[index][1],
  },
});
const offsetOpening = videoWithBuffer(0, [[6, 24]]);
assert.equal(
  bufferedAheadSeconds(offsetOpening),
  0,
  'a zero timestamp outside the opening range has no buffer at that exact position',
);
assert.equal(
  bufferedAheadSeconds(offsetOpening, true),
  18,
  'first play measures from the HLS live-start offset instead of deadlocking at zero',
);
assert.equal(
  bufferedAheadSeconds(videoWithBuffer(12, [[6, 24]]), true),
  12,
  'an established position inside the range is preserved',
);

const heldSegment = (sequence) => ({
  name: `${sequence}-0-segment.ts`,
  sequence,
  duration: 4,
  uri: `https://strmfree.st/live/game1080p/${sequence}.ts`,
  publishedAtMs: null,
  programDateTime: null,
  bytes: 1,
});
const recovery = ensureChannel({ streamKey: 'recovery-history-check', slot: 'match', quality: '1080p' });
assert.equal(hasPlayed(recovery), false, 'a new channel has not played yet');
holdSegment(recovery, heldSegment(4));
newGeneration(recovery);
assert.equal(recovery.lastSegmentAt, 0, 'a new door gets its own stall clock');
assert.equal(hasPlayed(recovery), true, 'a door change does not erase the channel playback history');
recovery.lastFailoverAt = 10_000;
assert.equal(
  failoverAllowed(recovery, 10_000 + FAILOVER_INTERVAL_MS - 1),
  false,
  'an immediate overlapping failover is held back',
);
assert.equal(
  failoverAllowed(recovery, 10_000 + FAILOVER_INTERVAL_MS),
  true,
  'the replacement gets the full cooldown window to recover',
);

const refreshed = ensureChannel({
  streamKey: 'active-address-check',
  slot: 'match',
  quality: '720p',
  upstreams: [{
    serverId: 'source-active',
    manifestUrl: 'https://scraper.example/live/old.m3u8',
    referers: [],
    personal: false,
    service: 'daddylive',
  }],
});
holdSegment(refreshed, heldSegment(4));
const refreshedGeneration = refreshed.generation;
ensureChannel({
  streamKey: 'active-address-check',
  slot: 'match',
  quality: '720p',
  upstreams: [{
    serverId: 'source-active',
    manifestUrl: 'https://scraper.example/live/new.m3u8',
    referers: [],
    personal: false,
    service: 'daddylive',
  }],
});
assert.equal(refreshed.generation, refreshedGeneration, 'a background URL refresh does not reset a playing door');
assert.equal(refreshed.upstreams[0]?.manifestUrl, 'https://scraper.example/live/old.m3u8', 'the healthy address stays in use');
refreshed.lastSegmentAt = 1;
ensureChannel({
  streamKey: 'active-address-check',
  slot: 'match',
  quality: '720p',
  upstreams: [{
    serverId: 'source-active',
    manifestUrl: 'https://scraper.example/live/new.m3u8',
    referers: [],
    personal: false,
    service: 'daddylive',
  }],
});
assert.equal(refreshed.generation, refreshedGeneration + 1, 'a stalled address can still be refreshed');
assert.equal(refreshed.upstreams[0]?.manifestUrl, 'https://scraper.example/live/new.m3u8', 'a real refresh opens the new address');

const continuousPlaylist = buildLocalPlaylist({
  channelId: 'quality-check',
  mediaSequence: 0,
  targetDuration: 4,
  segments: [heldSegment(5), heldSegment(6)],
  appSequences: [0, 1],
});
assert.equal(continuousPlaylist.includes('#EXT-X-DISCONTINUITY'), false, 'ordinary segments are not split into discontinuities');
const switchedPlaylist = buildLocalPlaylist({
  channelId: 'quality-check',
  mediaSequence: 0,
  targetDuration: 4,
  segments: [heldSegment(5), { ...heldSegment(6), name: '6-1-segment.ts' }],
  appSequences: [0, 1],
});
assert.equal((switchedPlaylist.match(/#EXT-X-DISCONTINUITY\n/g) ?? []).length, 1, 'a real feed change has one decoder discontinuity');
const alternateAfterSwitch = buildLocalPlaylist({
  channelId: 'quality-check-audio',
  mediaSequence: 5,
  targetDuration: 4,
  segments: [heldSegment(5), heldSegment(6)],
  videoTimeline: { ...heldSegment(5), name: '5-2-segment.ts' },
});
assert.match(alternateAfterSwitch, /#EXT-X-DISCONTINUITY-SEQUENCE:2\n/,
  'audio follows video discontinuity numbering even if its own source never switched');

for (const count of [0, 1, 2, 3, 19, 20]) {
  const channel = ensureChannel({ streamKey: `startup-count-${count}`, slot: 'match', quality: '1080p' });
  let window = [];
  for (let sequence = 1; sequence <= count; sequence += 1) {
    holdSegment(channel, heldSegment(sequence));
    window = publishableWindow(channel);
  }
  assert.equal(
    window.length,
    count < INITIAL_PUBLISHED_SEGMENTS ? 0 : count,
    `${count} held segments produce the correct initial window`,
  );
  if (count >= INITIAL_PUBLISHED_SEGMENTS) {
    assert.deepEqual(window.map((entry) => entry.appSequence), Array.from({ length: count }, (_, index) => index));
  }
}

const outOfOrder = ensureChannel({ streamKey: 'startup-out-of-order', slot: 'match', quality: '1080p' });
holdSegment(outOfOrder, heldSegment(5));
holdSegment(outOfOrder, heldSegment(7));
assert.equal(publishableWindow(outOfOrder).length, 0, 'a hole does not publish as two contiguous segments');
holdSegment(outOfOrder, heldSegment(6));
const assembled = publishableWindow(outOfOrder);
assert.deepEqual(assembled.map((entry) => entry.segment.sequence), [5, 6, 7], 'out-of-order downloads publish once their hole is filled');
assert.deepEqual(assembled.map((entry) => entry.appSequence), [0, 1, 2], 'the first window spends stable app sequences');

const holes = ensureChannel({ streamKey: 'startup-holes', slot: 'match', quality: '1080p' });
for (const sequence of [1, 2, 4, 5, 6]) holdSegment(holes, heldSegment(sequence));
const contiguous = publishableWindow(holes);
assert.deepEqual(contiguous.map((entry) => entry.segment.sequence), [4, 5, 6], 'a valid run after a hole can start playback');
holdSegment(holes, heldSegment(3));
assert.deepEqual(publishableWindow(holes).map((entry) => entry.segment.sequence), [4, 5, 6], 'a late segment behind the floor is never inserted');

holdSegment(outOfOrder, heldSegment(8));
const reloaded = publishableWindow(outOfOrder);
assert.deepEqual(reloaded.map((entry) => entry.appSequence), [0, 1, 2, 3], 'reloads keep the original application numbering');
forgetSegments(outOfOrder, ['8-0-segment.ts']);
const shortReload = publishableWindow(outOfOrder);
assert.equal(shortReload.length, 1, 'an established reload does not wait for three segments again');
assert.equal(shortReload[0]?.appSequence, 3, 'the short reload keeps its established sequence');

const coldDuplicates = ensureChannel({ streamKey: 'cold-duplicate-window-check', slot: 'match', quality: '1080p' });
for (const sequence of [5, 6, 7]) {
  holdSegment(coldDuplicates, heldSegment(sequence));
  holdSegment(coldDuplicates, {
    ...heldSegment(sequence),
    name: `${sequence}-0-renamed.ts`,
    uri: `https://strmfree.st/live/game1080p/${sequence}-renamed.ts`,
  });
}
const coldDuplicateWindow = publishableWindow(coldDuplicates);
assert.deepEqual(coldDuplicateWindow.map((entry) => entry.segment.sequence), [5, 6, 7], 'renamed copies are not holes in a cold window');
assert.deepEqual(coldDuplicateWindow.map((entry) => entry.appSequence), [0, 1, 2], 'renamed copies do not spend extra app sequences');

const playedDuplicates = ensureChannel({ streamKey: 'played-duplicate-window-check', slot: 'match', quality: '1080p' });
for (const sequence of [5, 6, 7]) holdSegment(playedDuplicates, heldSegment(sequence));
const playedPrefix = publishableWindow(playedDuplicates).map((entry) => entry.segment.name);
const cutoff = Date.now();
assert.equal(playbackWindow(playedDuplicates, cutoff).length, 0, 'a stuck playlist cannot restart at its old beginning');
assert.equal(playbackWindow(playedDuplicates, 0).length, 3, 'other viewers retain their original window');
await new Promise(resolve => setTimeout(resolve, 5));
playedDuplicates.lastSegmentAt = 1_234;
holdSegment(playedDuplicates, { ...heldSegment(6), name: '6-0-renamed.ts' });
assert.equal(playedDuplicates.lastSegmentAt, 1_234, 'a duplicate download does not refresh the live-edge stall clock');
holdSegment(playedDuplicates, { ...heldSegment(7), name: '7-0-renamed.ts' });
const preserved = publishableWindow(playedDuplicates);
assert.deepEqual(preserved.map((entry) => entry.segment.name), playedPrefix, 'duplicates never replace the prefix already shown to the player');
assert.deepEqual(preserved.map((entry) => entry.appSequence), [0, 1, 2], 'the played prefix is not renumbered');
holdSegment(playedDuplicates, heldSegment(8));
assert.deepEqual(playbackWindow(playedDuplicates, cutoff).map(entry => entry.appSequence), [3],
  'recovery starts at the first new segment and retains HLS numbering');
assert.ok(playedDuplicates.lastSegmentAt > 1_234, 'a genuinely newer live edge restarts the stall clock');
for (const sequence of [10, 11, 12]) {
  holdSegment(playedDuplicates, { ...heldSegment(sequence), name: `${sequence}-0-segment.ts` });
}
assert.deepEqual(
  publishableWindow(playedDuplicates).map((entry) => entry.segment.sequence),
  [5, 6, 7, 8],
  'a future run behind a same-feed gap does not discard the established forward window',
);
holdSegment(playedDuplicates, { ...heldSegment(9), name: '9-0-segment.ts' });
const acrossGap = publishableWindow(playedDuplicates);
assert.deepEqual(acrossGap.map((entry) => entry.segment.sequence), [5, 6, 7, 8, 9, 10, 11, 12], 'filling the gap joins the replacement generation');
assert.deepEqual(acrossGap.map((entry) => entry.appSequence), [0, 1, 2, 3, 4, 5, 6, 7], 'forward recovery keeps every app sequence monotonic');
assert.deepEqual(acrossGap.slice(0, 3).map((entry) => entry.segment.name), playedPrefix, 'forward recovery retains the played prefix');
assert.equal(playedDuplicates.publishGapAt, 0, 'filling the hole cancels replacement-gap recovery');

const permanentGap = ensureChannel({ streamKey: 'permanent-gap-window-check', slot: 'match', quality: '1080p' });
for (const sequence of [5, 6, 7]) holdSegment(permanentGap, heldSegment(sequence));
const permanentPrefix = publishableWindow(permanentGap);
for (const sequence of [10, 11, 12]) {
  holdSegment(permanentGap, { ...heldSegment(sequence), name: `${sequence}-0-segment.ts` });
}
assert.deepEqual(
  publishableWindow(permanentGap).map((entry) => entry.segment.sequence),
  [5, 6, 7],
  'a same-feed hole gets a bounded chance to join the established window',
);
assert.ok(permanentGap.publishGapAt > 0, 'a separated later run starts the gap recovery clock');
permanentGap.publishGapAt = Date.now() - 13_000;
const recoveredGap = publishableWindow(permanentGap);
assert.deepEqual(recoveredGap.map((entry) => entry.segment.sequence), [10, 11, 12], 'a permanent gap yields to a complete later run');
assert.deepEqual(recoveredGap.map((entry) => entry.appSequence), [3, 4, 5], 'gap recovery never reuses or moves application sequences backwards');
for (const entry of permanentPrefix) {
  assert.equal(
    permanentGap.publishedAs.get(entry.segment.name),
    entry.appSequence,
    'gap recovery does not renumber the played prefix',
  );
}
const recoveredKeep = retainedSegmentNames(permanentGap, 6, recoveredGap);
for (const entry of permanentPrefix) {
  assert.ok(recoveredKeep.includes(entry.segment.name), 'the played prefix remains addressable after gap recovery');
}
forgetSegments(permanentGap, recoveredKeep);
assert.deepEqual(
  publishableWindow(permanentGap).map((entry) => entry.appSequence),
  [3, 4, 5],
  'pruning after gap recovery leaves the replacement numbering stable',
);

const switchedGap = ensureChannel({ streamKey: 'failover-gap-window-check', slot: 'match', quality: '1080p' });
for (const sequence of [5, 6, 7]) holdSegment(switchedGap, heldSegment(sequence));
assert.deepEqual(publishableWindow(switchedGap).map((entry) => entry.segment.sequence), [5, 6, 7]);
for (const sequence of [10, 11, 12]) {
  holdSegment(switchedGap, { ...heldSegment(sequence), name: `${sequence}-1-segment.ts` });
}
const switched = publishableWindow(switchedGap);
assert.deepEqual(switched.map((entry) => entry.segment.sequence), [10, 11, 12], 'a complete replacement feed cuts over without the same-feed hole grace period');
assert.ok(switched.every((entry) => entry.appSequence >= 3), 'an immediate feed cut keeps application sequences monotonic');

const prunedDuplicates = ensureChannel({ streamKey: 'pruned-duplicate-window-check', slot: 'match', quality: '1080p' });
for (const sequence of [5, 6, 7]) holdSegment(prunedDuplicates, heldSegment(sequence));
const beforePrune = publishableWindow(prunedDuplicates);
for (const sequence of [5, 6, 7]) {
  holdSegment(prunedDuplicates, { ...heldSegment(sequence), name: `${sequence}-0-renamed.ts` });
}
const retained = retainedSegmentNames(prunedDuplicates, 3, beforePrune);
assert.deepEqual(new Set(retained), new Set(beforePrune.map((entry) => entry.segment.name)), 'retention protects published identities instead of renamed copies');
forgetSegments(prunedDuplicates, retained);
const afterPrune = publishableWindow(prunedDuplicates);
assert.deepEqual(afterPrune.map((entry) => entry.segment.name), beforePrune.map((entry) => entry.segment.name), 'pruning cannot replace the played prefix');
assert.deepEqual(afterPrune.map((entry) => entry.appSequence), [0, 1, 2], 'pruning cannot renumber the played prefix');

const replacement = ensureChannel({ streamKey: 'replacement-startup-window-check', slot: 'match', quality: '1080p' });
for (const sequence of [5, 6, 7]) holdSegment(replacement, heldSegment(sequence));
publishableWindow(replacement);
forgetSegments(replacement, []);
replacement.publishFloor = -1;
replacement.floorSetAt = 0;
holdSegment(replacement, { ...heldSegment(10), name: '10-1-segment.ts' });
assert.equal(publishableWindow(replacement).length, 0, 'a replacement generation cannot publish one fragment and strand earlier arrivals');
holdSegment(replacement, { ...heldSegment(8), name: '8-1-segment.ts' });
holdSegment(replacement, { ...heldSegment(9), name: '9-1-segment.ts' });
assert.deepEqual(publishableWindow(replacement).map((entry) => entry.segment.sequence), [8, 9, 10], 'a replacement starts only when its own opening run is contiguous');

const delayed = ensureChannel({ streamKey: 'fixed-delay-window-check', slot: 'match', quality: '1080p' });
for (let sequence = 1; sequence <= MAX_PUBLISHED_SEGMENTS + 8; sequence += 1) {
  holdSegment(delayed, heldSegment(sequence));
}
const delayedWindow = publishableWindow(delayed);
assert.equal(
  delayedWindow.length,
  MAX_PUBLISHED_SEGMENTS,
  'the published reserve stays deep enough for delayed playback and forward media',
);

console.log('quality checks passed: startup windows, quality and failover');
