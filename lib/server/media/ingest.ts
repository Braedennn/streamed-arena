// The fetch loop of the personal server.
//
// This is what turns the app from a client of somebody else's servers into
// the server itself: the app fetches the media, keeps it, and publishes its
// own playlist. The player asks the app - never a third-party host - and the
// bytes it gets were fetched a moment ago instead of being fetched while it
// waits.
//
// Why fetch ahead at all?
//
// The provider publishes a segment every few seconds. A player that asks for
// a segment the moment it appears waits for the whole segment to travel from
// the provider's edge - one to three seconds, longer when the edge is cold.
// The picture freezes while that happens, again and again, all match.
//
// The server fetches the segments as they appear and keeps them on disk. The
// player's request is then answered from the disk, in milliseconds, and the
// provider's edge is never in the player's critical path.
//
// The floor the server cannot go below is the upstream's own delay: if the
// feed behind the provider is thirty seconds behind the stadium, every copy
// of it is thirty seconds behind too. What the server removes is the jitter
// and the stalling - the part that was ours to fix.

import { upstreamBuffer, upstreamText } from '@/lib/server/upstream';
import {
  audioRendition,
  requiresEnglish,
  nonEnglishAudio,
  nonEnglishLanguage,
  parsePlaylist,
  parseVariants,
  qualityOf,
  rankedVariants,
  withSegmentNames,
  withSequenceBase,
  type HeldSegment,
  type PlaylistAudio,
  type PlaylistSegment,
} from '@/lib/server/media/playlist';
import { pruneChannel, pruneOldRuns, purgeChannel, writeSegment } from '@/lib/server/media/cache';
import {
  allChannels,
  channelsForStream,
  currentUpstream,
  ensureChannel,
  forgetChannel,
  forgetSegments,
  hasPlayed,
  holdSegment,
  publishableWindow,
  replaceUpstream,
  retainedSegmentNames,
  sourceChannelId,
  STEADY_STATE_RESERVE_SEGMENTS,
  type ChannelUpstream,
  type MediaChannel,
} from '@/lib/server/media/channels';
import { refreshUpstream, rescueMatch, rotateUpstream, tokenExpiryMs } from '@/lib/server/media/upstream';
import { watcherCount } from '@/lib/server/media/watchers';
import {
  looksLikeAudio,
  looksLikeMedia,
  primaryAudioLanguage,
  unwrapMedia,
} from '@/lib/server/media/format';
import { advertisementReason } from '@/lib/server/media/ad';

export interface IngestSettings {
  /** How often the upstream playlist is read. */
  readonly pollMs: number;
  /** How many segments are fetched ahead of the player. */
  readonly prefetchDepth: number;
  /** How many segments are kept on disk. */
  readonly keepSegments: number;
  /** How long a channel keeps fetching after the last client left. */
  readonly idleTtlMs: number;
  /** How many segments are fetched at the same time. */
  readonly concurrency: number;
}

function numberFromEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function ingestSettings(): IngestSettings {
  return {
    // How often the upstream playlist is read. The provider publishes a
    // segment every few seconds, and the server wants to know about it
    // before the player asks for it.
    pollMs: numberFromEnv('ARENA_INGEST_POLL_MS', 1_000),
    // Keep a deep local reserve. These are older segments that already exist
    // upstream, so they can be fetched in parallel instead of waiting for
    // them to be produced in real time.
    prefetchDepth: numberFromEnv('ARENA_INGEST_PREFETCH', STEADY_STATE_RESERVE_SEGMENTS),
    // More than the published window: playback stays seventy-five seconds
    // behind without being forced forward when the upstream has a bad patch.
    keepSegments: numberFromEnv('ARENA_INGEST_KEEP', 48),
    idleTtlMs: numberFromEnv('ARENA_INGEST_IDLE_TTL_MS', 3 * 60_000),
    concurrency: numberFromEnv('ARENA_INGEST_CONCURRENCY', 3),
  };
}

const MANIFEST_BUDGET_MS = 6_000;
const SEGMENT_TIMEOUT_MS = 20_000;
const ACCEPT = 'application/vnd.apple.mpegurl,application/x-mpegURL,*/*';

/**
 * How long a feed may bring nothing new before the app gives up on it.
 *
 * A live feed publishes a segment every few seconds. A feed that answers
 * but brings nothing for half a minute is a feed that has stopped - the
 * door is serving a stream that is over, or one that is stuck. The app does
 * not wait for the player to notice: it moves to the next feed of the match
 * by itself.
 */
const STALL_MS = 30_000;

/**
 * How long a match may go unwatched before the feed is not pulled.
 *
 * The player keeps the channel alive while it asks for playlists and
 * segments, so this only fires when nobody is there at all: the page was
 * closed and the feed it was pulling is not needed by anybody.
 */
const UNWATCHED_IDLE_MS = 30_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseStamp(raw: string | string[] | undefined): number | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return null;
  const stamp = Date.parse(value);
  return Number.isNaN(stamp) ? null : stamp;
}

/**
 * How many times a door is asked before the cycle gives up on it.
 *
 * Some of the provider's doors answer 200, 403 and nothing at all from one
 * moment to the next, because the request lands on one of several edges and
 * only some of them know the address. Asking again is what turns a refused
 * feed into a playing one.
 */
const DOOR_ATTEMPTS = 3;
const DOOR_PAUSE_MS = 350;

/** Share one deadline across retries, master and rendition requests. */
async function readManifest(
  manifestUrl: string,
  referers: readonly string[],
  upstream: ChannelUpstream,
  deadline: number,
): Promise<{ body: string; url: string } | null> {
  // A door that is still a page has no address to read: the page is what
  // hands the playlist out, and the app opens it first.
  if (!manifestUrl) return null;
  for (const referer of referers) {
    const headers: Record<string, string> = { accept: ACCEPT, ...upstream?.requestHeaders };
    if (referer) headers.referer = referer;
    for (let attempt = 1; attempt <= DOOR_ATTEMPTS; attempt += 1) {
      const timeoutMs = Math.min(3_000, deadline - Date.now());
      if (timeoutMs <= 0) return null;
      const controller = new AbortController();
      // Some transports only enforce socket inactivity, not total elapsed time.
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await Promise.race([
          upstreamText(manifestUrl, {
            headers, timeoutMs, retries: 0, signal: controller.signal,
            guardExternal: upstream.guardExternal,
          }),
          new Promise<null>((resolve) => controller.signal.addEventListener('abort', () => resolve(null), { once: true })),
        ]);
        if (!response) return null;
        if (response.status >= 200 && response.status < 300) {
          // The address a playlist is read from is not always the address
          // that was asked for: the browser reads it from the door's own
          // book of addresses, and the answer says which one answered. The
          // addresses inside the playlist are relative to that one, so it is
          // the base they are read against.
          const source = response.headers['x-arena-source'];
          return {
            body: response.body,
            url: typeof source === 'string' && source ? source : manifestUrl,
          };
        }
        // The door says no: the next edge may say yes.
        if (response.status !== 403 && response.status !== 405) return null;
      } catch {
        // A door that did not answer at all is asked again.
      } finally {
        clearTimeout(timer);
      }
      if (attempt < DOOR_ATTEMPTS) await sleep(Math.min(DOOR_PAUSE_MS * attempt, Math.max(0, deadline - Date.now())));
    }
  }
  return null;
}

/** Fetches one segment into the cache. */
async function fetchSegment(
  channel: MediaChannel,
  segment: PlaylistSegment,
  referer: string,
  upstream: ChannelUpstream | undefined,
  signal: AbortSignal,
  shouldWrite: () => boolean,
): Promise<HeldSegment | null> {
  const headers: Record<string, string> = { ...upstream?.requestHeaders };
  if (referer) headers.referer = referer;
  try {
    const response = await upstreamBuffer(segment.uri, {
      headers,
      timeoutMs: SEGMENT_TIMEOUT_MS,
      guardExternal: upstream?.guardExternal,
      signal,
      // A slow segment must not occupy a worker for another whole timeout.
      // The next playlist cycle can retry it without blocking live discovery.
      retries: 0,
    });
    if (response.status < 200 || response.status >= 300) {
      debugSegment(channel, segment, `the segment answered ${response.status}`);
      return null;
    }
    if (response.body.length === 0) {
      debugSegment(channel, segment, 'the segment was empty');
      return null;
    }
    // The video may be packed into something else: a provider that hands out
    // only its own player serves the match as a picture with the transport
    // stream hidden inside it. The container is opened here, so what is kept
    // and what is published is the video itself.
    const media = unwrapMedia(response.body);
    // The provider answers a feed it has no video for with a placeholder
    // picture. Publishing that as a segment would put a still image where the
    // video should be, so it is dropped here - the feed simply has no media
    // yet, and the app keeps looking.
    const validMedia = channel.slot.endsWith('-audio') ? looksLikeAudio(media) : looksLikeMedia(media);
    if (!validMedia) {
      debugSegment(
        channel,
        segment,
        `the segment is not media (${media.subarray(0, 8).toString('hex')})`,
      );
      // A placeholder image from the CDN is not a slow feed: it will never
      // become the match. Two in a row is enough to leave this door instead
      // of waiting out a full stall window.
      if (upstream?.serverId && currentUpstream(channel)?.serverId === upstream.serverId) {
        channel.invalidMediaCount += 1;
        if (channel.invalidMediaCount >= 2) {
          channel.invalidMediaCount = 0;
          channel.rejected.add(upstream.serverId);
          channel.lastError = 'the feed is not video';
          if (!rotateUpstream(channel, true)) channel.state = 'warming';
        }
      }
      return null;
    }
    if (!channel.slot.endsWith('-audio') && !upstream?.audio &&
      (upstream?.englishOnly || requiresEnglish(channel.streamKey))) {
      const language = primaryAudioLanguage(media);
      if (nonEnglishLanguage(language)) {
        debugSegment(channel, segment, `the feed has Non-English commentary (${language})`);
        if (upstream?.serverId && currentUpstream(channel)?.serverId === upstream.serverId) {
          channel.rejected.add(upstream.serverId);
          channel.lastError = 'Non-English commentary feed skipped';
          if (!rotateUpstream(channel, true)) channel.state = 'warming';
        }
        return null;
      }
    }
    await writeSegment(channel.id, segment.name, media, shouldWrite);
    return {
      name: segment.name,
      sequence: segment.sequence,
      duration: segment.duration,
      uri: segment.uri,
      publishedAtMs: parseStamp(response.headers['last-modified']),
      programDateTime: segment.programDateTime,
      bytes: media.length,
    };
  } catch (error) {
    if (!signal.aborted) {
      debugSegment(channel, segment, `the segment could not be fetched: ${errorMessage(error)}`);
    }
    return null;
  }
}

/** Says what went wrong with a segment, when the app is asked to be loud. */
function debugSegment(channel: MediaChannel, segment: PlaylistSegment, message: string): void {
  if (process.env.ARENA_MEDIA_DEBUG !== '1') return;
  let address = '(invalid address)';
  try {
    const url = new URL(segment.uri);
    address = `${url.origin}${url.pathname}`;
  } catch {
    // The diagnostic deliberately excludes the query and fragment.
  }
  console.log(`[personal-server] ${channel.id}: ${message} - ${address}`);
}

/** Says what the upstream turned out to be, when the app is asked to be loud. */
function debugManifest(channel: MediaChannel, message: string): void {
  if (process.env.ARENA_MEDIA_DEBUG !== '1') return;
  console.log(`[personal-server] ${channel.id}: ${message}`);
}

/** Fetches the initialisation segment of an fMP4 feed. */
async function fetchInit(
  channel: MediaChannel,
  uri: string,
  referer: string,
  upstream: ChannelUpstream | undefined,
  signal: AbortSignal,
  shouldWrite: () => boolean,
): Promise<string | null> {
  const headers: Record<string, string> = { ...upstream?.requestHeaders };
  if (referer) headers.referer = referer;
  try {
    const response = await upstreamBuffer(uri, {
      headers,
      timeoutMs: SEGMENT_TIMEOUT_MS,
      guardExternal: upstream?.guardExternal,
      signal,
    });
    if (response.status < 200 || response.status >= 300) return null;
    const name = 'init';
    await writeSegment(channel.id, name, response.body, shouldWrite);
    return name;
  } catch {
    return null;
  }
}

/** Fetches the encryption key of a protected feed. */
async function fetchKey(
  channel: MediaChannel,
  uri: string,
  referer: string,
  upstream: ChannelUpstream | undefined,
  signal: AbortSignal,
  shouldWrite: () => boolean,
): Promise<string | null> {
  const headers: Record<string, string> = { ...upstream?.requestHeaders };
  if (referer) headers.referer = referer;
  try {
    const response = await upstreamBuffer(uri, {
      headers,
      timeoutMs: SEGMENT_TIMEOUT_MS,
      guardExternal: upstream?.guardExternal,
      signal,
    });
    if (response.status < 200 || response.status >= 300) return null;
    const name = 'key';
    await writeSegment(channel.id, name, response.body, shouldWrite);
    return name;
  } catch {
    return null;
  }
}

/** True while an asynchronous ingest still belongs to the door being read. */
function readingCurrent(
  channel: MediaChannel,
  serverId: string,
  generation: number,
  downloads?: DownloadState,
): boolean {
  return !downloads?.cancelled &&
    channel.generation === generation &&
    currentUpstream(channel)?.serverId === serverId;
}

interface SegmentDownload {
  readonly segment: PlaylistSegment;
  readonly referer: string;
  readonly upstream: ChannelUpstream;
  readonly serverId: string;
  readonly generation: number;
}

interface DownloadState {
  readonly owner: MediaChannel;
  /** A failover invalidates this state and its in-flight requests. */
  readonly generation: number;
  readonly queue: SegmentDownload[];
  readonly pending: Set<string>;
  readonly controller: AbortController;
  active: number;
  cancelled: boolean;
}

const DOWNLOADS_KEY = '__arena_personal_segment_downloads__';

function downloadStates(): Map<string, DownloadState> {
  const store = globalThis as unknown as Record<string, unknown>;
  let states = store[DOWNLOADS_KEY] as Map<string, DownloadState> | undefined;
  if (!(states instanceof Map)) {
    states = new Map<string, DownloadState>();
    store[DOWNLOADS_KEY] = states;
  }
  return states;
}

function cancelDownloadState(state: DownloadState): void {
  state.cancelled = true;
  state.controller.abort();
  state.queue.length = 0;
  state.pending.clear();
}

function invalidateDownloads(channelId: string): void {
  const states = downloadStates();
  const state = states.get(channelId);
  if (state) cancelDownloadState(state);
  states.delete(channelId);
}

function downloadState(channel: MediaChannel): DownloadState {
  const states = downloadStates();
  let state = states.get(channel.id);
  if (!state || state.owner !== channel || state.cancelled || state.generation !== channel.generation) {
    if (state) cancelDownloadState(state);
    state = {
      owner: channel,
      generation: channel.generation,
      queue: [],
      pending: new Set<string>(),
      controller: new AbortController(),
      active: 0,
      cancelled: false,
    };
    states.set(channel.id, state);
  }
  return state;
}

/**
 * Runs downloads independently of playlist reads. A stalled old fragment can
 * occupy its own worker, but it cannot stop new segments being discovered,
 * downloaded, published, or used by stall recovery.
 */
function pumpDownloads(channel: MediaChannel, state: DownloadState): void {
  if (state.cancelled) return;
  const settings = ingestSettings();
  while (!state.cancelled && state.active < settings.concurrency && state.queue.length > 0) {
    const task = state.queue.shift();
    if (!task) break;
    const { segment, referer, upstream, serverId, generation } = task;
    if (
      state.cancelled ||
      !readingCurrent(channel, serverId, generation, state) ||
      channel.segments.has(segment.name) ||
      segment.sequence < channel.publishFloor
    ) {
      state.pending.delete(segment.name);
      continue;
    }

    state.active += 1;
    void fetchSegment(
      channel,
      segment,
      referer,
      upstream,
      state.controller.signal,
      () => !state.cancelled && readingCurrent(channel, serverId, generation, state),
    )
      .then((held) => {
        if (
          held &&
          !state.cancelled &&
          held.sequence >= channel.publishFloor &&
          readingCurrent(channel, serverId, generation, state)
        ) {
          if (held.sequence > channel.lastAppSequence) channel.retryServerId = serverId;
          holdSegment(channel, held);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        state.active -= 1;
        state.pending.delete(segment.name);
        pumpDownloads(channel, state);
      });
  }
}

/** Queues each announced fragment once and lets the playlist loop continue. */
function queueDownloads(
  channel: MediaChannel,
  missing: readonly PlaylistSegment[],
  referer: string,
  upstream: ChannelUpstream,
  serverId: string,
  generation: number,
  state: DownloadState,
): void {
  if (state.cancelled) return;
  const priority: SegmentDownload[] = [];
  // During cold start the oldest contiguous prefix opens the player and the
  // rest of the reserve follows it. Once playing, the newest few fragments
  // preempt backfill so an old slow download cannot starve the live edge.
  const priorityFloor = (missing.at(-1)?.sequence ?? 0) - ingestSettings().concurrency + 1;
  for (const segment of missing) {
    if (state.pending.has(segment.name) || channel.segments.has(segment.name)) continue;
    if (segment.sequence < channel.publishFloor) continue;
    const task = { segment, referer, upstream, serverId, generation };
    state.pending.add(segment.name);
    if (channel.nextPublishSequence > 0 && segment.sequence >= priorityFloor) priority.push(task);
    else state.queue.push(task);
  }
  state.queue.unshift(...priority);
  pumpDownloads(channel, state);
}

/** Stops an alternate rendition when the newly selected video does not use it. */
function detachAudio(channel: MediaChannel): void {
  const attached = channel.audio;
  if (!attached) return;
  channel.audio = null;
  stopIngest(attached.channelId);
  forgetChannel(attached.channelId);
  void purgeChannel(attached.channelId).catch(() => undefined);
}

/** Keeps separate audio on the same local prefetch path as its video. */
function syncAudio(
  channel: MediaChannel,
  upstream: ChannelUpstream,
  rendition: PlaylistAudio | null,
): void {
  if (!rendition) {
    detachAudio(channel);
    return;
  }
  const slot = `${channel.slot}-audio`;
  const channelId = sourceChannelId(channel.streamKey, slot);
  const door: ChannelUpstream = {
    serverId: 'audio',
    manifestUrl: rendition.uri,
    referers: upstream.referers,
    requestHeaders: upstream.requestHeaders,
    guardExternal: upstream.guardExternal,
    personal: false,
    fixed: true,
    quality: '',
    label: rendition.name,
    providerLabel: upstream.providerLabel,
  };
  const audio = ensureChannel({
    id: channelId,
    streamKey: channel.streamKey,
    slot,
    quality: 'src',
    sourceLabel: upstream.providerLabel ?? '',
    upstreams: [door],
  });
  replaceUpstream(audio, 'audio', door);
  audio.videoChannelId = channel.id;
  // This internal channel has exactly one legitimate door. In particular it
  // must never rescue itself into the parent's master playlist or another
  // match source after a transient audio failure.
  audio.upstreams.splice(0, audio.upstreams.length, door);
  audio.upstreamIndex = 0;
  // The parent refreshes the pair together. A failed audio attempt must not
  // leave this internal, fixed door rejected after the next video poll.
  audio.rejected.clear();
  channel.audio = { channelId, rendition };
  ensureIngest(audio);
}

/**
 * One cycle: read the upstream playlist, fetch what is new, publish what is
 * held.
 */
export async function ingestOnce(channel: MediaChannel): Promise<void> {
  const downloads = downloadState(channel);
  const settings = ingestSettings();

  // The door the channel is reading. The doors that are known to be dead are
  // skipped: the app remembers them, so it does not spend the time of asking
  // a door that stopped answering while another one is still there.
  const attemptedGeneration = channel.generation;
  let upstream = currentUpstream(channel);
  if (!upstream && channel.slot.endsWith('-audio')) {
    // An alternate rendition has no unrelated door to fall back to. Retry its
    // own address; rescuing it as though it were a match could otherwise turn
    // the hidden audio channel into another copy of the parent's master feed.
    channel.rejected.clear();
    channel.upstreamIndex = 0;
    upstream = currentUpstream(channel);
  }
  if (!upstream && !channel.slot.endsWith('-audio')) {
    // Every door the app knew is dead. The match is looked up again - the
    // providers are asked for their feeds, the pages are opened again - and
    // the addresses that are fresh now are given to the channel.
    upstream = await rescueMatch(
      channel,
      () => !downloads.cancelled && channel.generation === attemptedGeneration && !currentUpstream(channel),
    );
    if (downloads.cancelled) return;
    if (!upstream) {
      // Another pass may have recovered this channel while the lookup was in
      // flight. Its newer door and state belong to that pass, not this one.
      if (currentUpstream(channel) || channel.generation !== attemptedGeneration) return;
      // No door answered and the lookup found nothing - yet. The hunt goes
      // on: the lookup runs again on the next cycles, and the channel is a
      // channel that is warming, not one that has given up.
      channel.state = 'warming';
      channel.lastError = 'no feed to read';
      return;
    }
  }
  if (!upstream) {
    channel.state = 'warming';
    channel.lastError = 'no audio feed to read';
    return;
  }

  // A stopped loop can finish its network answer after a replacement loop has
  // moved the channel on. That answer belongs to the old door, not to the
  // generation that happens to be current when it arrives.
  const generation = channel.generation;
  const serverId = upstream.serverId;

  // Signed provider playlists expire after a few minutes. Renew shortly before
  // the token dies so the next manifest read never turns into a 403 and a
  // stall. A token-only refresh keeps the feed generation and its buffer.
  const expiry = tokenExpiryMs(upstream.manifestUrl);
  if (
    expiry !== null &&
    expiry - Date.now() <= 90_000 &&
    Date.now() - channel.lastRefreshAttemptAt >= 15_000
  ) {
    const refreshed = await refreshUpstream(
      channel,
      upstream,
      () => readingCurrent(channel, serverId, generation, downloads),
    );
    if (!readingCurrent(channel, serverId, generation, downloads)) return;
    if (refreshed?.manifestUrl) upstream = refreshed;
  }

  const started = Date.now();
  // The channel follows the feed it is reading: the name and the quality in
  // the server list move with it when the app moves to another door.
  // Once a rendition is open, its measured resolution is the truth. Do not
  // replace it with the provider's generic "HD" label on every poll.
  if (upstream.quality && !channel.mediaUri) channel.quality = upstream.quality;
  if (upstream.providerLabel) channel.sourceLabel = upstream.providerLabel;
  if (upstream.label) channel.feedLabel = upstream.label;

  // The quality that was opened last time is read directly: the list of
  // qualities does not change from one cycle to the next.
  const deadline = started + MANIFEST_BUDGET_MS;
  let manifest = channel.mediaUri
    ? await readManifest(channel.mediaUri, upstream.referers, upstream, deadline)
    : null;
  if (!readingCurrent(channel, serverId, generation, downloads)) return;
  if (!manifest) {
    channel.mediaUri = null;
    if (upstream.quality) channel.quality = upstream.quality;
    manifest = await readManifest(upstream.manifestUrl, upstream.referers, upstream, deadline);
  }
  if (!readingCurrent(channel, serverId, generation, downloads)) return;

  if (!manifest) {
    channel.failures += 1;
    channel.lastError = 'the upstream did not answer';
    // A rotating token is the usual reason: ask for a fresh URL before
    // blaming the feed.
    //
    // A door that is still a page is asked to be opened: the app has the
    // page, not the playlist behind it, and the page is what hands the
    // playlist out. The match may not have started yet - the provider's page
    // says so until it does - so the door is kept and opened again.
    //
    // A door that has not played yet is not given three chances, though: the
    // match has other doors, and the one that is playing is the one that
    // matters. A door that *has* played is given a few tries and then a fresh
    // address - a feed that dies in the middle of a game is a cut, not the
    // end of the game.
    const played = channel.lastSegmentAt > 0;
    const unresolved = !upstream.manifestUrl;
    const attempts = played ? 2 : 1;
    // A renewed URL is only an attempt. If that read fails too, move on
    // instead of renewing the same dead playlist indefinitely.
    if (!unresolved && channel.failures > attempts && channel.upstreams.length > 1) {
      if (!rotateUpstream(channel, true)) channel.state = 'warming';
      channel.failures = 0;
      return;
    }
    if (unresolved || channel.failures >= attempts) {
      const refreshed = await refreshUpstream(
        channel,
        upstream,
        () => readingCurrent(channel, serverId, generation, downloads),
      );
      if (downloads.cancelled) return;
      if (refreshed && refreshed.manifestUrl) {
        if (currentUpstream(channel)?.serverId === serverId) channel.failures = unresolved ? 0 : attempts;
      } else {
        if (!readingCurrent(channel, serverId, generation, downloads)) return;
        // The door already had its retries and its renewal attempt failed:
        // move on now rather than sitting behind a cooldown while the
        // player's buffer drains.
        if (!rotateUpstream(channel, true)) {
          if (!currentUpstream(channel)) channel.state = 'warming';
        } else {
          channel.failures = 0;
        }
      }
    }
    return;
  }

  channel.failures = 0;
  channel.lastError = null;
  channel.latencyMs = Date.now() - started;
  channel.lastManifestAt = Date.now();
  if (!channel.readingSince) channel.readingSince = Date.now();

  let parsed = parsePlaylist(manifest.body, manifest.url);

  // A master playlist is a list of qualities, not a stream. Open the
  // preferred one that answers and remember it, so the list is read once and
  // not on every cycle. If the top rendition is broken, the next one is a
  // fallback - not a reason to leave the match warming forever.
  const master = parsed.isMaster ? manifest : null;
  let separateAudio = master ? null : (upstream.audio ?? null);
  if (parsed.isMaster) {
    const variants = rankedVariants(parseVariants(manifest.body, manifest.url));
    let selected = false;
    for (const variant of variants.slice(0, 3)) {
      const opened = await readManifest(variant.uri, upstream.referers, upstream, deadline);
      if (!readingCurrent(channel, serverId, generation, downloads)) return;
      if (!opened) continue;
      const openedParsed = parsePlaylist(opened.body, opened.url);
      if (openedParsed.isMaster || openedParsed.segments.length === 0) continue;

      channel.mediaUri = variant.uri;
      const measuredQuality = qualityOf(variant.resolution, variant.bandwidth);
      if (measuredQuality !== 'auto') channel.quality = measuredQuality;
      separateAudio = audioRendition(manifest.body, manifest.url, variant.audioGroup ?? '');
      manifest = opened;
      parsed = openedParsed;
      selected = true;
      break;
    }
    if (!selected) {
      channel.mediaUri = null;
      channel.state = 'warming';
      channel.lastError = 'no quality of the feed answered';
      if (channel.upstreams.length > 1) rotateUpstream(channel);
      return;
    }
  }
  if (separateAudio && (upstream.englishOnly || requiresEnglish(channel.streamKey)) && nonEnglishAudio(separateAudio)) {
    debugManifest(channel, 'the feed only carries Non-English commentary');
    channel.mediaUri = null;
    channel.rejected.add(serverId);
    channel.lastError = 'Non-English commentary feed skipped';
    if (!rotateUpstream(channel, true)) channel.state = 'warming';
    return;
  }
  if (master) {
    // Remember the association after the master itself has been left behind
    // for its selected media playlist. The next poll reads only that media
    // playlist, so without this it would detach the audio on its second pass.
    const associated = { ...upstream, audio: separateAudio ?? undefined };
    replaceUpstream(channel, serverId, associated);
    upstream = associated;
  }
  syncAudio(channel, upstream, separateAudio);

  /*
   * The app's own numbering.
   *
   * The upstream numbers its segments in its own space, and two feeds of one
   * match do not share that space. The app moves every feed it reads into
   * one line of its own: the first segment of a new feed continues after
   * the last segment the app held of the old one. The player then sees a cut
   * when the app moves to another feed - not a jump, and not a re-buffer.
   */
  const isNewAddress = channel.baseGeneration !== channel.generation;
  if (isNewAddress && channel.lastAppSequence >= 0) {
    // A replacement often includes the tail of the previous broadcast.
    // Drop overlapping footage before assigning fresh local numbers.
    const last = [...channel.segments.values()].find(s => s.sequence === channel.lastAppSequence);
    const stamp = last?.programDateTime ? Date.parse(last.programDateTime) : NaN;
    if (last && Number.isFinite(stamp)) {
      const cutoff = stamp + last.duration * 1000 - 250;
      const first = parsed.segments.findIndex(s => !s.programDateTime || !(Date.parse(s.programDateTime) < cutoff));
      if (first < 0) {
        channel.lastError = 'replacement has no newer footage';
        if (Date.now() - channel.readingSince > STALL_MS) rotateUpstream(channel, true);
        return;
      }
      if (first > 0) parsed = { ...parsed, mediaSequence: parsed.mediaSequence + first, segments: parsed.segments.slice(first) };
    }
  }
  if (isNewAddress && parsed.segments.length > 0) {
    channel.sequenceBase = channel.lastAppSequence + 1 - parsed.mediaSequence;
    channel.baseGeneration = channel.generation;
  }
  parsed = withSequenceBase(parsed, channel.sequenceBase);
  // The names carry the app's own number and the generation the segments
  // came from: two feeds of one match must never be mistaken for one
  // another, and the same feed with a fresh token is a new address as well.
  parsed = withSegmentNames(parsed, generation);

  /*
   * The header of the feed.
   *
   * The initialisation segment and the key belong to the address they came
   * from, so they are fetched again. When the new feed is packed the same
   * way, the segments of the old feed still play with them. When it is not -
   * one is a plain transport stream and the other is a fragmented one, or
   * one is encrypted and the other is not - the old segments are dropped:
   * they would be decoded with the wrong header, and a wrong picture is
   * worse than a cut.
   */
  if (isNewAddress) {
    const sameShape =
      Boolean(parsed.initUri) === Boolean(channel.initUri) &&
      (parsed.keyMethod ?? '') === (channel.keyMethod ?? '');
    channel.initName = null;
    channel.keyName = null;
    if (!sameShape) {
      channel.segments.clear();
      channel.order.length = 0;
      channel.announced.clear();
      channel.initUri = null;
      channel.keyUri = null;
      channel.keyMethod = null;
      channel.keyIv = null;
      channel.publishFloor = -1;
      channel.floorSetAt = 0;
      channel.publishGapAt = 0;
    }
  }

  channel.mediaSequence = parsed.mediaSequence;
  channel.targetDuration = parsed.targetDuration;
  channel.keyMethod = parsed.keyMethod;
  channel.keyIv = parsed.keyIv;

  /*
   * A feed that has quietly fallen minutes behind the live edge.
   *
   * Some doors bind a stream to the session that opened it: the playlist
   * keeps advancing, but its content is a replay from the moment the session
   * began - the picture plays smoothly and drifts further and further behind
   * the game. The stamps tell it apart: a live feed's newest segment is
   * seconds old, and a drifted one's is minutes old. When the drift passes a
   * few minutes, the page is opened again - once, twice at most - and the
   * feed jumps back to the edge. With the app's own numbering, that jump
   * costs the player nothing.
   */
  const newestStamp = parsed.segments.reduce<string | null>((latest, segment) => {
    if (!segment.programDateTime) return latest;
    if (!latest || segment.programDateTime > latest) return segment.programDateTime;
    return latest;
  }, null);
  if (newestStamp) {
    const stamp = Date.parse(newestStamp);
    if (!Number.isNaN(stamp)) {
      const driftMs = Date.now() - stamp - (parsed.targetDuration || 6) * 1000;
      if (driftMs > 5 * 60_000 && channel.driftRefreshes < 2) {
        channel.driftRefreshes += 1;
        channel.mediaUri = null;
        channel.failures = 3; // the refresh path asks for a fresh address
        const refreshed = await refreshUpstream(
          channel,
          upstream,
          () => readingCurrent(channel, serverId, generation, downloads),
        );
        if (refreshed || readingCurrent(channel, serverId, generation, downloads)) {
          channel.failures = 0;
        }
        return;
      }
    }
  }

  // What the upstream actually is.
  //
  // A provider that asks for something answers with an advertisement, and the
  // advertisement is a real video: the playlist is fine, the segments
  // download, the bytes are a valid MPEG-TS stream - it just is not the
  // match. A recording of a game that is over looks the same way.
  //
  // Neither is published. The door is remembered as something else, and the
  // server moves on to the next one it knows - the free channels of the
  // network that carries the game, most of the time, and the user keeps
  // watching the match instead of an advert for an API.
  const advert = advertisementReason(manifest.body, manifest.url);
  if (advert) {
    debugManifest(channel, advert);
    channel.rejected.add(upstream.serverId);
    channel.lastError = advert;
    channel.failures += 1;
    channel.mediaUri = null;
    if (rotateUpstream(channel, true)) {
      channel.failures = 0;
    } else {
      channel.state = 'warming';
    }
    return;
  }

  // What the upstream has announced. The player may ask for a segment the
  // server has not fetched yet - it is announced a moment before its file is
  // really there - and the server fetches it on the spot rather than
  // answering with a hole.
  channel.announced.clear();
  for (const segment of parsed.segments) {
    channel.announced.set(segment.name, segment.uri);
  }

  const referer = upstream.referers[0] ?? '';

  // The initialisation segment and the key are fetched once and then kept.
  if (parsed.initUri && !channel.initName) {
    const name = await fetchInit(
      channel,
      parsed.initUri,
      referer,
      upstream,
      downloads.controller.signal,
      () => readingCurrent(channel, serverId, generation, downloads),
    );
    if (!readingCurrent(channel, serverId, generation, downloads)) return;
    if (name) {
      channel.initName = name;
      channel.initUri = parsed.initUri;
    }
  }
  if (parsed.keyUri && !channel.keyName) {
    const name = await fetchKey(
      channel,
      parsed.keyUri,
      referer,
      upstream,
      downloads.controller.signal,
      () => readingCurrent(channel, serverId, generation, downloads),
    );
    if (!readingCurrent(channel, serverId, generation, downloads)) return;
    if (name) {
      channel.keyName = name;
      channel.keyUri = parsed.keyUri;
    }
  }

  // What to fetch.
  //
  // The newest segments of the upstream playlist - the ones the player is
  // waiting for. The server keeps them on disk and publishes the newest run
  // it holds, so the published window follows the live edge.
  //
  // Only the newest few are fetched per cycle, oldest first: the oldest
  // missing segment is the one the player will need next, and the newest one
  // is often not downloadable yet - chasing it first would spend the fetch
  // slots on segments the player is not asking for.
  // Later reloads can still list the overlap trimmed on the first pass.
  const wanted = parsed.segments.slice(-settings.prefetchDepth).filter(s => s.sequence >= channel.generationFloor);
  const missing = wanted.filter((segment) => !channel.segments.has(segment.name));

  if (missing.length > 0) {
    queueDownloads(channel, missing, referer, upstream, serverId, generation, downloads);
  }

  /*
   * A feed that answers but brings nothing new.
   *
   * The playlist keeps coming and the segments keep failing: the door is
   * serving a stream that has stopped, and the player would sit on a frozen
   * picture until it gave up. The app does not wait for that - it moves to
   * the next feed of the match by itself, and the player keeps its address:
   * the feed changes behind the playlist, not in it.
   */
  const since = channel.lastSegmentAt || channel.readingSince;
  // A rotation cancels in-flight downloads. Give a replacement long enough
  // to finish a segment before calling that door stalled too; rotating a
  // slow door repeatedly makes every generation fail to publish anything.
  const downloading = downloads.active > 0 || downloads.pending.size > 0;
  const stallMs = channel.upstreams.length > 1
    ? Math.max(downloading ? SEGMENT_TIMEOUT_MS : 8_000, (parsed.targetDuration || 4) * 2_000)
    : STALL_MS;
  if (since > 0 && Date.now() - since > stallMs) {
    debugManifest(channel, 'the feed brought nothing new - moving to the next one');
    channel.lastError = 'the feed stopped';
    if (rotateUpstream(channel, true)) {
      channel.failures = 0;
    } else if (!currentUpstream(channel)) {
      // Nothing left to try: the match is looked up again on the next cycle.
      // The channel stays a channel that is warming - the hunt goes on, and
      // a half-time pause is not the end of the game.
      channel.state = 'warming';
    }
    return;
  }

  if (process.env.ARENA_MEDIA_DEBUG === '1') {
    console.log(
      `[personal-server] ${channel.id}: floor ${channel.publishFloor} held ${[...channel.segments.values()]
        .map((segment) => segment.sequence)
        .sort((a, b) => a - b)
        .join(',')} missing ${missing.length}`,
    );
  }

  // The live edge of the feed, as the server sees it.
  const newest = channel.order
    .map((name) => channel.segments.get(name))
    .filter((segment): segment is HeldSegment => Boolean(segment))
    .sort((a, b) => a.sequence - b.sequence)
    .at(-1);
  if (newest?.publishedAtMs) {
    channel.edgeAgeSeconds = Math.max(0, (Date.now() - newest.publishedAtMs) / 1_000);
  } else if (Number.isFinite(channel.measuredAgeSeconds)) {
    channel.edgeAgeSeconds = channel.measuredAgeSeconds;
  }

  // The published identities are protected before old media is pruned. One
  // sequence has one cache identity: renamed copies cannot consume the
  // reserve or replace a segment whose app number the player already knows.
  const published = publishableWindow(channel);
  const keep = retainedSegmentNames(channel, settings.keepSegments, published);
  forgetSegments(channel, keep);
  await pruneChannel(channel.id, () => [...keep, ...channel.order, ...downloads.pending]);
  if (!readingCurrent(channel, serverId, generation, downloads)) return;

  // The floor follows the window the player is shown, so it is fresh even
  // when nobody is asking for a playlist at the moment. A couple of held but
  // non-contiguous fragments are not a ready feed yet.
  channel.state = published.length > 0 ? 'ready' : 'warming';
}

const LOOPS_KEY = '__arena_personal_ingest_loops__';

interface Loop {
  stop: () => void;
}

function loops(): Map<string, Loop> {
  const store = globalThis as unknown as Record<string, unknown>;
  const existing = store[LOOPS_KEY];
  if (existing instanceof Map) return existing as Map<string, Loop>;
  const created = new Map<string, Loop>();
  store[LOOPS_KEY] = created;
  return created;
}

/** Starts fetching a channel, if it is not already fetching. */
export function ensureIngest(channel: MediaChannel): void {
  if (channel.ingesting) return;
  // Merely offering a server on the watch page must not spend its warmup
  // deadline. The bounded attempt starts when media is actually requested.
  if (!hasPlayed(channel)) channel.createdAt = Date.now();
  channel.ingesting = true;
  const running = loops();

  let stopped = false;
  const loop: Loop = {
    stop: () => {
      stopped = true;
      channel.ingesting = false;
    },
  };
  running.set(channel.id, loop);

  void (async () => {
    const settings = ingestSettings();

    // The cache of an earlier run of the app is not this run's cache: the
    // directories of runs that are long gone are removed, and the channel's
    // own directory is emptied before the first segment is written into it.
    void pruneOldRuns();
    if (!channel.purged) {
      try {
        await purgeChannel(channel.id);
      } catch {
        // The directory could not be emptied - the fetch continues anyway,
        // and every segment is written over what was there.
      }
      channel.purged = true;
    }

    while (!stopped) {
      // Nobody asked for this channel for a while: stop pulling a feed that
      // nobody is watching. The next request starts it again.
      const idleFor = Date.now() - channel.lastRequestAt;
      // Nobody is watching this match either. A page that was watching it
      // and is gone does not keep the feed running - the app does not pull a
      // game into the disk for nobody.
      const unwatched = watcherCount(channel.streamKey) === 0 && idleFor > UNWATCHED_IDLE_MS;
      if (idleFor > settings.idleTtlMs || unwatched) {
        channel.state = channel.segments.size > 0 ? 'ready' : 'warming';
        break;
      }
      try {
        await ingestOnce(channel);
      } catch (error) {
        if (!stopped && running.get(channel.id) === loop) {
          channel.lastError = errorMessage(error);
        }
      }
      if (stopped) break;
      await sleep(settings.pollMs);
    }
    // A stopped loop can finish after the same channel has been started again.
    // Only the loop still registered here may clear or cancel its replacement.
    if (running.get(channel.id) === loop) {
      channel.ingesting = false;
      running.delete(channel.id);
      invalidateDownloads(channel.id);
    }
  })();
}

/** Stops fetching a channel and invalidates every download it owns. */
export function stopIngest(channelId: string): void {
  const running = loops();
  const loop = running.get(channelId);
  loop?.stop();
  running.delete(channelId);
  invalidateDownloads(channelId);
}

/**
 * Throws away everything a match was hosting.
 *
 * The source of a match changed: the segments on the disk belong to the old
 * source and must never be served as if they belonged to the new one. The
 * channel is stopped, forgotten and emptied - the next request builds it
 * again, from the source that is in force now.
 */
export async function resetStream(streamKey: string): Promise<void> {
  for (const channel of channelsForStream(streamKey)) {
    stopIngest(channel.id);
    forgetChannel(channel.id);
    try {
      await purgeChannel(channel.id);
    } catch {
      // The directory could not be emptied - it is emptied again when the
      // channel is built anew.
    }
  }
}

/** True while the channel is being fetched. */
export function isIngesting(channelId: string): boolean {
  return loops().has(channelId);
}

/**
 * Throws away everything the app was hosting.
 *
 * The way the app reaches the media changed - the app is on its own now, or
 * it is not. The segments on the disk belong to the old way and must never
 * be served as if they belonged to the new one, so every channel is stopped,
 * forgotten and emptied. The next request builds them again, from the source
 * that is in force now.
 */
export async function resetAllStreams(): Promise<void> {
  for (const channel of allChannels()) {
    stopIngest(channel.id);
    forgetChannel(channel.id);
    try {
      await purgeChannel(channel.id);
    } catch {
      // The directory could not be emptied - it is emptied again when the
      // channel is built anew.
    }
  }
}
