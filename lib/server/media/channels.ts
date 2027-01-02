// The personal servers the app runs.
//
// A "channel" is one feed the app's own server is hosting: a source slot at
// a quality. The channel is the thing the player talks to - it is the app
// that serves the playlist and the media, and the upstream behind it is the
// app's business, not the player's.
//
// The registry lives on `globalThis` on purpose: Next.js bundles every route
// separately, and a module-level map would give each route its own copy of
// the registry - which would mean a channel that one route ingests is
// invisible to the route that serves it.

import type { HeldSegment, PlaylistAudio } from '@/lib/server/media/playlist';

export type ChannelState = 'warming' | 'ready' | 'error';

/** One way of reaching the media behind a channel. */
export interface ChannelUpstream {
  readonly englishOnly?: boolean;
  /** The server the app resolved it: "<slot>-<quality>-<backend>". */
  readonly serverId: string;
  readonly videoOnly?: boolean;
  /** The upstream playlist, token included. */
  readonly manifestUrl: string;
  /** Separate audio paired with this video by its master playlist. */
  readonly audio?: PlaylistAudio;
  /** The referers to try, best first. */
  readonly referers: readonly string[];
  /** Additional sanitized headers required by this feed's playlists and media. */
  readonly requestHeaders?: Readonly<Record<string, string>>;
  /** Validate every provider-supplied request and redirect as public HTTPS. */
  readonly guardExternal?: boolean;
  /** A user-configured source, when the app is not reading a third party. */
  readonly personal: boolean;
  /**
   * A feed the app took from the broadcaster's own pages.
   *
   * Such a feed is found again when it has to be: the broadcaster's address
   * changes, and the app reads the new one instead of giving up.
   */
  readonly direct?: boolean;
  /**
   * An address that does not change.
   *
   * The free channels are addressed by their own playlist, and that address
   * stays the same - so the app does not resolve it again, it just uses it.
   */
  readonly fixed?: boolean;
  /**
   * The provider API this feed came from.
   *
   * The address of a provider's feed carries a token, and the token expires.
   * The provider is asked for the match again when the feed stops answering,
   * and the new address is used from then on.
   */
  readonly provider?: {
    readonly providerId: string;
    readonly eventId: string;
    readonly quality: string;
    /**
     * The page the address came from, when it came from one.
     *
     * A provider that publishes only its own player gives the app a page
     * and nothing else. The page is opened to find the address, and the
     * address carries a token that expires - so when the feed stops
     * answering, the page is opened again. The page is named here so that
     * the server knows which one to open.
     */
    readonly embedUrl?: string;
  };
  /** The quality this feed was measured at - the channel follows the feed. */
  readonly quality?: string;
  /** The name the feed is known by, for the server list. */
  readonly label?: string;
  /** The service the feed comes from, for the server list. */
  readonly providerLabel?: string;
  /**
   * The service this door belongs to ("strmfree", "ppv", "daddylive").
   *
   * A match is served by more than one service, and the app reads the best
   * door of any of them by itself. This is what says which service a door
   * came from - so the user can say "that one instead" and the app reads that
   * service's door of the match first.
   */
  readonly service?: string;
}

export interface MediaChannel {
  readonly id: string;
  readonly streamKey: string;
  readonly slot: string;
  /** The quality the feed was measured at; it changes when the feed does. */
  quality: string;
  /** The name of the service the feed came from, for the server list. */
  sourceLabel: string;
  /**
   * The name of the feed that is being read right now.
   *
   * The channel follows the feed: when the app moves to another door of the
   * same match, the name in the server list moves with it.
   */
  feedLabel: string;
  /** The ways to reach the media, best first. */
  upstreams: ChannelUpstream[];
  /**
   * The media playlist actually being read.
   *
   * A broadcaster's address is often a list of qualities rather than a
   * stream. The app opens the quality it hosts and remembers it here, so the
   * list is read once and not on every cycle.
   */
  mediaUri: string | null;
  /** The locally cached alternate audio paired with this video, if any. */
  audio: { channelId: string; rendition: PlaylistAudio } | null;
  videoChannelId?: string;
  state: ChannelState;
  mediaSequence: number;
  targetDuration: number;
  /** The cached initialisation segment, when the feed uses one. */
  initName: string | null;
  initUri: string | null;
  /** The cached encryption key, when the feed uses one. */
  keyName: string | null;
  keyUri: string | null;
  keyMethod: string | null;
  keyIv: string | null;
  /** The segments the server holds, by name. */
  readonly segments: Map<string, HeldSegment>;
  /** The names of the held segments, oldest first. */
  order: string[];
  /** How far behind the live edge the newest held segment is. */
  edgeAgeSeconds: number;
  /** What the probe measured before the server started fetching. */
  measuredAgeSeconds: number;
  /** How long the upstream took to answer, in milliseconds. */
  latencyMs: number;
  lastError: string | null;
  lastManifestAt: number;
  /** How many times in a row the upstream did not answer. */
  failures: number;
  /**
   * The media sequence of the oldest segment the server has published.
   *
   * The window only ever moves forward: a live playlist that goes backwards
   * makes the player seek back with it, which is the picture jumping
   * backwards. Segments older than the floor are cached but never published.
   */
  publishFloor: number;
  /** When the floor was set - used to recover from a gap in the upstream. */
  floorSetAt: number;
  /** When an established window first became separated from a later run. */
  publishGapAt: number;
  /**
   * The sequence numbers the app publishes under, by segment name.
   *
   * The player's continuity is the published MEDIA-SEQUENCE: if it jumps,
   * the player throws its buffer away and re-buffers from nothing. The
   * upstream's own sequence jumps whenever its token is refreshed - so the
   * app numbers the segments it publishes with a counter of its own, and an
   * upstream jump becomes a clean cut instead of a re-buffer.
   */
  readonly publishedAs: Map<string, number>;
  /** The next app-side sequence number to hand out. */
  nextPublishSequence: number;
  /** How many times a drifted feed has been re-resolved to the live edge. */
  driftRefreshes: number;
  /** When the current bounded cold-start ingest attempt began. */
  createdAt: number;
  /** When a client last asked this channel for something. */
  lastRequestAt: number;
  bytesServed: number;
  /**
   * The segments the upstream has announced, by name, with their upstream
   * URI.
   *
   * A segment is announced before its file is really there, and it can be
   * announced a moment before the server has fetched it. The player must
   * never be told about a segment the server cannot serve - but when the
   * player asks for one anyway, the server fetches it on the spot rather
   * than answering with a hole.
   */
  readonly announced: Map<string, string>;
  /** True while the fetch loop is running. */
  ingesting: boolean;
  /**
   * True once the channel's directory was emptied.
   *
   * A channel starts with an empty window, so the directory it writes into is
   * emptied first: what the server serves is always what it has just
   * fetched, never what a previous run of the app left behind.
   */
  purged: boolean;
  /** The upstream index currently in use. */
  upstreamIndex: number;
  /**
   * The service the user picked for this match; empty means the app's own
   * choice - the best door of any service.
   *
   * The doors stay in the order they were measured in, best first. The
   * choice does not move them around: it says which service is read first,
   * and the doors of the other services stay behind it, to be used when the
   * chosen one stops answering.
   */
  preferredService: string;
  /**
   * The upstreams that turned out to be something else.
   *
   * A door that answers with an advertisement, or with a recording of a game
   * that is over, is not a door that gets better by trying again: it is
   * remembered here so the server moves on to the next one instead of
   * serving the advert a second time. A door that stopped answering is
   * remembered here as well - the app does not spend the time of asking a
   * dead door again while another one is still there.
   */
  readonly rejected: Set<string>;
  /**
   * The generation of the address the channel is reading.
   *
   * Every time the channel moves to another address - another feed of the
   * same match, or the same feed with a fresh token - the generation moves
   * with it. The names of the segments carry it, so two feeds of one match
   * can never be mistaken for one another, and the app's own numbering
   * continues where the last one ended.
   */
  generation: number;
  /**
   * The app's own numbering: the upstream's sequence plus this.
   *
   * The upstream numbers its segments in its own space, and two feeds of one
   * match do not share that space. The app adds its own offset to it, so the
   * segments of every feed the channel has read sit in one line - and the
   * player sees a cut when the app moves to another feed, not a jump.
   */
  sequenceBase: number;
  generationFloor: number;
  /** The generation the offset belongs to. */
  baseGeneration: number;
  /** The highest number the app has handed out so far. */
  lastAppSequence: number;
  /** When the last new segment was fetched. */
  lastSegmentAt: number;
  /** One retry of a proven feed if the next unresolved provider fails. */
  retryServerId?: string;
  /** When the channel started reading its current address. */
  readingSince: number;
  /** When the match was looked up again for fresh doors. */
  lastRescueAt: number;
  /** How many times the channel moved to another feed. */
  failovers: number;
  /** When the channel last moved; prevents overlapping recovery loops. */
  lastFailoverAt: number;
  /** When the current door last asked for a renewed token. */
  lastRefreshAttemptAt: number;
  /** Consecutive non-video segments served by the current door. */
  invalidMediaCount: number;
}

const REGISTRY_KEY = '__arena_personal_servers__';

type Registry = Map<string, MediaChannel>;

function registry(): Registry {
  const store = globalThis as unknown as Record<string, unknown>;
  const existing = store[REGISTRY_KEY];
  if (existing instanceof Map) return existing as Registry;
  const created: Registry = new Map();
  store[REGISTRY_KEY] = created;
  return created;
}

/**
 * A match's key, in a form a channel name can hold.
 *
 * Most keys are plain. A provider that publishes its matches under names like
 * "cfb/2026-11-07/byu-utah" has a key a channel name cannot hold - so that
 * key is written in hexadecimal behind a marker, and read back when the
 * channel is rebuilt after a restart.
 */
function encodeStreamKey(streamKey: string): string {
  if (/^[a-zA-Z0-9._-]+$/.test(streamKey)) return streamKey;
  return `x${Buffer.from(streamKey, 'utf8').toString('hex')}`;
}

/** The match's key, read back out of a channel name. */
function decodeStreamKey(text: string): string {
  if (!text.startsWith('x')) return text;
  const hex = text.slice(1);
  if (!/^[0-9a-f]+$/.test(hex) || hex.length % 2 !== 0) return text;
  try {
    const decoded = Buffer.from(hex, 'hex').toString('utf8');
    // Only a key that really carried a character a name cannot hold is read
    // back - a plain key that happens to look like hexadecimal is left alone.
    return decoded.includes('/') ? decoded : text;
  } catch {
    return text;
  }
}

/** The name a channel is known by. */
export function channelIdFor(streamKey: string, slot: string, quality: string): string {
  return `${encodeStreamKey(streamKey)}__${slot}__${quality}`;
}

/**
 * The name a free channel is known by.
 *
 * The identity of a free channel is the channel itself, not its place in a
 * list: the list moves when the measurements move, and a channel that changes
 * its name every time the ranking moves would make the player start over. So
 * the name carries the channel's own id, and the quality is kept beside it
 * rather than in it.
 */
export function sourceChannelId(streamKey: string, sourceId: string): string {
  return `${encodeStreamKey(streamKey)}__${sourceId}__src`;
}

/** True when a channel name belongs to a free channel. */
export function isSourceChannel(id: string): boolean {
  return id.endsWith('__src');
}

/**
 * The slot of the match's own channel.
 *
 * A match is hosted by one channel. The doors behind it are the feeds of
 * that match - the ones the providers publish and the ones the broadcaster's
 * own pages carry - and the app moves between them by itself when one of
 * them stops answering.
 */
export const MATCH_SLOT = 'match';

/** Reads a channel name back into the match it belongs to. */
export function parseChannelId(
  id: string,
): { streamKey: string; slot: string; quality: string } | null {
  const parts = id.split('__');
  if (parts.length < 3) return null;
  const quality = parts.pop() ?? '';
  const slot = parts.pop();
  const streamKey = decodeStreamKey(parts.join('__'));
  if (!streamKey || !slot) return null;
  return { streamKey, slot, quality };
}

export function getChannel(id: string): MediaChannel | undefined {
  return registry().get(id);
}

/** The channel of a match at a quality, created when it is not there yet. */
export function ensureChannel(options: {
  streamKey: string;
  slot: string;
  quality: string;
  upstreams?: readonly ChannelUpstream[];
  /** The name of the service the feed came from, for the server list. */
  sourceLabel?: string;
  /** An explicit name - the identity of a free channel is the channel. */
  id?: string;
}): MediaChannel {
  const id = options.id ?? channelIdFor(options.streamKey, options.slot, options.quality);
  const existing = registry().get(id);
  if (existing) {
    if (options.upstreams && options.upstreams.length > 0) {
      mergeUpstreams(existing, options.upstreams);
    }
    if (options.quality && !existing.quality) existing.quality = options.quality;
    if (options.sourceLabel && !existing.feedLabel) existing.sourceLabel = options.sourceLabel;
    return existing;
  }

  const channel: MediaChannel = {
    id,
    streamKey: options.streamKey,
    slot: options.slot,
    quality: options.quality,
    sourceLabel: options.sourceLabel ?? '',
    feedLabel: '',
    upstreams: options.upstreams ? [...options.upstreams] : [],
    mediaUri: null,
    audio: null,
    state: 'warming',
    mediaSequence: 0,
    targetDuration: 0,
    initName: null,
    initUri: null,
    keyName: null,
    keyUri: null,
    keyMethod: null,
    keyIv: null,
    segments: new Map(),
    order: [],
    edgeAgeSeconds: Number.NaN,
    measuredAgeSeconds: Number.NaN,
    latencyMs: 0,
    lastError: null,
    lastManifestAt: 0,
    failures: 0,
    publishFloor: -1,
    floorSetAt: 0,
    publishGapAt: 0,
    publishedAs: new Map(),
    nextPublishSequence: 0,
    driftRefreshes: 0,
    createdAt: Date.now(),
    lastRequestAt: Date.now(),
    bytesServed: 0,
    announced: new Map(),
    ingesting: false,
    purged: false,
    upstreamIndex: 0,
    preferredService: '',
    rejected: new Set<string>(),
    generation: 0,
    sequenceBase: 0,
    generationFloor: 0,
    baseGeneration: 0,
    lastAppSequence: -1,
    lastSegmentAt: 0,
    readingSince: 0,
    lastRescueAt: 0,
    failovers: 0,
    lastFailoverAt: 0,
    lastRefreshAttemptAt: 0,
    invalidMediaCount: 0,
  };
  registry().set(id, channel);
  return channel;
}

/**
 * Puts a new list of doors on a channel without losing the one it reads.
 *
 * The pool is asked again every so often, and the answer is a fresh list of
 * the same doors. The channel keeps reading the door it was reading: a
 * ranking that moves must not throw away the feed that is playing.
 *
 * A door whose address changed is a door the channel has not read yet: the
 * generation moves with it, so the segments of the old address and the ones
 * of the new address are never mistaken for one another.
 *
 * Only the door being read moves the generation. A door that is still ahead
 * of the one being read may change its address as often as the provider
 * likes - the player is not watching it yet, and moving the generation for a
 * door nobody reads would cut the stream for nothing.
 */
/**
 * The stable media identity of an address. Query tokens and browser-door
 * path tokens (`/secure/<token>/<start>/<end>/<channel>/...`) change on every
 * renewal but name the same feed and timeline.
 */
function mediaAddressIdentity(raw: string): string {
  try {
    const url = new URL(raw);
    const secure = '/secure/';
    if (url.pathname.startsWith(secure)) {
      const parts = url.pathname.slice(secure.length).split('/');
      if (parts.length > 4) {
        return `${url.origin}${secure}${parts.slice(4).join('/')}`;
      }
    }
    return `${url.origin}${url.pathname}`;
  } catch {
    return (raw.split('?')[0] ?? raw).replace(/\/secure\/[^/]+\/[^/]+\/[^/]+\//, '/secure/');
  }
}

/** Token/signature refresh of the same media path is not a new feed generation. */
function sameMediaAddress(first: string, second: string): boolean {
  return mediaAddressIdentity(first) === mediaAddressIdentity(second);
}

function mergeUpstreams(channel: MediaChannel, upstreams: readonly ChannelUpstream[]): void {
  const current = channel.upstreams[channel.upstreamIndex];
  const known = new Map(channel.upstreams.map((entry) => [entry.serverId, entry]));

  const merged: ChannelUpstream[] = [];
  let moved = false;
  for (const next of upstreams) {
    const before = known.get(next.serverId);
    if (before && before.manifestUrl !== next.manifestUrl) {
      const activeAndFresh =
        current?.serverId === next.serverId &&
        channel.lastSegmentAt > 0 &&
        Date.now() - channel.lastSegmentAt < 45_000;
      if (activeAndFresh) {
        // Pool refreshes mint new scraper URLs constantly. They are not a
        // failure signal. Keep the address that is producing media; the
        // ingest path opens a fresh one only after this address really fails.
        merged.push(before);
        continue;
      }

      // A new address is a door that is alive again - the old one is not
      // tried any more, but the new one is. STRMfree rotates the signatures
      // in its query on every lookup; that is still the same media at the
      // same path, so refreshing its token must not cut the playing feed.
      const tokenRefresh = sameMediaAddress(before.manifestUrl, next.manifestUrl);
      if (!tokenRefresh) channel.rejected.delete(next.serverId);
      if (!tokenRefresh && current && current.serverId === next.serverId) moved = true;
      if (tokenRefresh && current && current.serverId === next.serverId) channel.mediaUri = null;
    }
    // Pool results describe the master. Keep the audio discovered by ingest
    // while the cached video rendition still belongs to that same master.
    if (before?.audio && !next.audio && before.manifestUrl === next.manifestUrl) {
      merged.push({ ...before, ...next, audio: before.audio });
    } else {
      merged.push(before ? { ...before, ...next } : next);
    }
  }
  // A door that is not in the new list is not a door that is dead: it is kept
  // at the end, as the way out when the doors of the new list are done. Only
  // a few of them are kept - the list is read on every cycle, and a list that
  // grows on its own is a list that is read for ever.
  let carried = 0;
  for (const entry of channel.upstreams) {
    if (merged.some((candidate) => candidate.serverId === entry.serverId)) continue;
    if (carried >= 6) break;
    carried += 1;
    merged.push(entry);
  }

  channel.upstreams.splice(0, channel.upstreams.length, ...merged);
  const index = current
    ? merged.findIndex((entry) => entry.serverId === current.serverId)
    : -1;
  channel.upstreamIndex = index >= 0 ? index : 0;
  if (moved) newGeneration(channel);

  // The doors that are gone are forgotten - the ones that died with them
  // included. The list of the doors of a match is short, and it is read on
  // every cycle: a list that grows on its own is a list that is read for
  // ever.
  const alive = new Set(merged.map((entry) => entry.serverId));
  for (const dead of [...channel.rejected]) {
    if (!alive.has(dead)) channel.rejected.delete(dead);
  }
}

/**
 * The door the channel is reading.
 *
 * The doors that are known to be dead are skipped: the app remembers them,
 * so it does not spend the time of asking a door that stopped answering
 * while another one is still there.
 */
export function currentUpstream(channel: MediaChannel): ChannelUpstream | null {
  const total = channel.upstreams.length;
  for (let step = 0; step < total; step += 1) {
    const index = (channel.upstreamIndex + step) % total;
    const upstream = channel.upstreams[index];
    if (!upstream) continue;
    if (channel.rejected.has(upstream.serverId)) continue;
    return upstream;
  }
  return null;
}

/**
 * Marks that the channel is reading another address.
 *
 * The generation moves with it, so the segments of the old address and the
 * ones of the new address never share a name. The quality that was opened
 * belongs to the old address as well, so it is forgotten and opened again.
 */
export function newGeneration(channel: MediaChannel): void {
  channel.generationFloor = channel.lastAppSequence + 1;
  channel.failures = 0;
  channel.generation += 1;
  channel.baseGeneration = channel.generation - 1;
  channel.mediaUri = null;
  channel.announced.clear();
  channel.readingSince = 0;
  channel.lastSegmentAt = 0;
  channel.publishGapAt = 0;
  channel.invalidMediaCount = 0;
}

/** True once this channel has fetched media, including before a door change. */
export function hasPlayed(channel: MediaChannel): boolean {
  return channel.lastAppSequence >= 0;
}

/** Minimum spacing between automatic door changes. */
export const FAILOVER_INTERVAL_MS = 15_000;

/** A recent move is still being given time to produce media. */
export function failoverAllowed(channel: MediaChannel, now = Date.now()): boolean {
  return now - channel.lastFailoverAt >= FAILOVER_INTERVAL_MS;
}

/**
 * Puts a fresh address on a door.
 *
 * The address of a feed changes when its token expires. The door keeps its
 * place in the list - the feed behind it is the same feed - but the
 * generation moves, because the segments of the old address and the ones of
 * the new address are not the same segments.
 */
export function replaceUpstream(
  channel: MediaChannel,
  serverId: string,
  upstream: ChannelUpstream,
): void {
  const index = channel.upstreams.findIndex((entry) => entry.serverId === serverId);
  if (index >= 0) {
    const before = channel.upstreams[index];
    channel.upstreams[index] = upstream;
    if (before && before.manifestUrl !== upstream.manifestUrl) {
      const tokenRefresh = sameMediaAddress(before.manifestUrl, upstream.manifestUrl);
      if (tokenRefresh) {
        // Renewing the signature does not make another feed. Keep the playing
        // generation and its buffer, but reopen the playlist so a master URL
        // with the old signature is not kept behind the fresh upstream URL.
        channel.mediaUri = null;
      } else {
        newGeneration(channel);
      }
    }
    return;
  }
  channel.upstreams.push(upstream);
  channel.upstreamIndex = channel.upstreams.length - 1;
}

/** Every channel the app is hosting for a match. */
export function channelsForStream(streamKey: string): MediaChannel[] {
  return [...registry().values()].filter((channel) => channel.streamKey === streamKey);
}

/**
 * The service a door belongs to.
 *
 * A door of a provider's API says so itself. A door of the provider's own
 * pages says so by its name - the pages are the provider's, whichever
 * service published them.
 */
export function serviceOf(upstream: ChannelUpstream): string {
  if (upstream.service) return upstream.service;
  if (upstream.provider?.providerId) return upstream.provider.providerId;
  if (upstream.direct) return 'direct';
  if (upstream.personal) return 'personal';
  return '';
}

/**
 * A measured STRMfree door is the primary service. Its CDN, external CDN,
 * origin and mirror have proved steadier than the direct scrapers, so picture
 * sharpness alone must not put a direct feed ahead of a healthy STRMfree feed.
 *
 * The bonus applies only after media has actually answered. An unmeasured
 * STRMfree door stays below a working direct feed, which remains the failover.
 * Within STRMfree, quality, freshness and latency still order the doors.
 */
export const STRMFREE_DOOR_BONUS = 1_000;

/** The rank a door is tried at: measured STRMfree first, then every fallback. */
export function doorRank(upstream: ChannelUpstream, score: number, measured: boolean): number {
  if (measured && serviceOf(upstream) === 'strmfree') return score + STRMFREE_DOOR_BONUS;
  return score;
}

/**
 * Reads another service's door of this match.
 *
 * The app picks the best door of a match by itself. This is the way to say
 * "this service instead": the channel reads a door of that service first and
 * keeps the doors of the other services behind it, to be used when the chosen
 * one stops answering.
 *
 * The doors keep the order they were measured in - the order says how sharp
 * each feed is, and that does not change because the user picked a service.
 * The choice says which service is read first, so the door that is read is
 * the sharpest door of that service.
 *
 * The player keeps its address: the playlist the app publishes does not
 * change, so the switch is a cut behind the same URL.
 */
export function preferService(channel: MediaChannel, service: string): boolean {
  const wanted = service.trim().toLowerCase();
  if (!wanted) return false;
  channel.preferredService = wanted;

  // The door being read stays being read when it is already a door of the
  // service that was asked for: a choice that is already in force is not a
  // change, and the picture must not move because the list moved.
  const current = currentUpstream(channel);
  if (current && serviceOf(current) === wanted) return true;

  const index = channel.upstreams.findIndex(
    (upstream) => serviceOf(upstream) === wanted && !channel.rejected.has(upstream.serverId),
  );
  if (index < 0) return false;
  const target = channel.upstreams[index];
  if (!target) return false;

  channel.upstreamIndex = index;
  channel.rejected.delete(target.serverId);
  newGeneration(channel);
  channel.failovers += 1;
  channel.lastFailoverAt = Date.now();
  return true;
}

/**
 * Reads the best door again - the app's own choice.
 *
 * The doors of a channel are kept in the order they were measured, best
 * first, so the best door is the first of the list.
 */
export function preferBest(channel: MediaChannel): boolean {
  channel.preferredService = '';
  const best = channel.upstreams[0];
  if (!best) return false;
  const current = currentUpstream(channel);
  if (current && current.serverId === best.serverId) return true;
  // CDN, origin and mirror measurements reorder on every poll. They are
  // doors of the same primary feed, not a reason to cut a picture that is
  // already playing. Only a fallback is promoted back to STRMfree; within
  // STRMfree, ingest moves doors when the active one actually fails.
  if (current && serviceOf(current) === 'strmfree' && serviceOf(best) === 'strmfree') return true;
  channel.upstreamIndex = 0;
  channel.rejected.delete(best.serverId);
  newGeneration(channel);
  channel.failovers += 1;
  channel.lastFailoverAt = Date.now();
  return true;
}

/**
 * The names the services are shown under.
 *
 * A service is named by the same word everywhere - in the list of servers, in
 * the choice the user makes, and in the badge that says where a feed came
 * from. The name is a name and not an address: the player is never sent to
 * somebody else's host.
 */
const SERVICE_LABELS: Record<string, string> = {
  strmfree: 'STR',
  ppv: 'PPV',
  daddylive: 'DaddyLive',
  direct: 'Direct',
  personal: 'Your own source',
  ak47live: 'AK47Live',
};

/**
 * The services this channel has a door of, by their own name.
 *
 * The order is the order the app reads them in: STRMfree first when its media
 * answered, then the mirror, PPV pages and direct carriers as failover.
 */
function qualityHeight(quality: string | undefined): number {
  const text = quality?.trim() ?? '';
  return Number(/\d{2,5}\s*[x×]\s*(\d{3,4})/i.exec(text)?.[1] ?? /(\d{3,4})\s*[pi]/i.exec(text)?.[1] ?? 0);
}

export function servicesOf(channel: MediaChannel): { id: string; label: string; doors: number; hdAvailable?: boolean }[] {
  const services = new Map<string, { id: string; label: string; doors: number; hdAvailable?: boolean }>();
  for (const upstream of channel.upstreams) {
    const id = serviceOf(upstream);
    if (!id) continue;
    const entry = services.get(id);
    if (entry) {
      entry.doors += 1;
      continue;
    }
    services.set(id, {
      id,
      label: SERVICE_LABELS[id] ?? upstream.providerLabel ?? id,
      doors: 1,
    });
  }
  if (hasPlayed(channel) && qualityHeight(channel.quality) < 720) {
    for (const [id, entry] of services) {
      entry.hdAvailable = channel.upstreams.some((upstream) =>
        serviceOf(upstream) === id &&
        qualityHeight(upstream.quality) >= 720 &&
        !channel.rejected.has(upstream.serverId)
      );
    }
  }
  // STRMfree is the primary service; the others are its failover. Within one
  // group, the service with the most doors comes first.
  const rank = (id: string): number => (id === 'strmfree' ? 0 : 1);
  return [...services.values()].sort((a, b) => rank(a.id) - rank(b.id) || b.doors - a.doors);
}

/** Every channel the app is hosting. */
export function allChannels(): MediaChannel[] {
  return [...registry().values()];
}

/** Records that a client asked for something - the channel stays alive. */
export function touchChannel(id: string): void {
  const channel = registry().get(id);
  if (channel) channel.lastRequestAt = Date.now();
}

/** Forgets a channel and everything it cached. */
export function forgetChannel(id: string): void {
  registry().delete(id);
}

/**
 * The segments the server holds, oldest first.
 *
 * Only the segments that are really cached are listed: the player must never
 * be told about a segment the server has not fetched yet.
 */
export function heldSegments(channel: MediaChannel): HeldSegment[] {
  const held: HeldSegment[] = [];
  for (const name of channel.order) {
    const segment = channel.segments.get(name);
    if (segment) held.push(segment);
  }
  return held;
}

/** Adds a segment to the channel and keeps the order right. */
export function holdSegment(channel: MediaChannel, segment: HeldSegment): void {
  channel.invalidMediaCount = 0;
  if (!channel.segments.has(segment.name)) {
    channel.order.push(segment.name);
    channel.order.sort((a, b) => {
      const left = channel.segments.get(a)?.sequence ?? 0;
      const right = channel.segments.get(b)?.sequence ?? 0;
      return left - right;
    });
  }
  channel.segments.set(segment.name, { ...segment, heldAt: channel.segments.get(segment.name)?.heldAt ?? Date.now() });
  // The app's own numbering follows what it holds: the next feed the channel
  // reads continues after the last segment of this one. Downloading another
  // filename for a sequence already held is not live-edge progress and must
  // not keep a stalled door alive.
  if (segment.sequence > channel.lastAppSequence) {
    channel.lastAppSequence = segment.sequence;
    channel.lastSegmentAt = Date.now();
  }
}

/** Forgets the segments that fell out of the window. */
export function forgetSegments(channel: MediaChannel, keep: readonly string[]): void {
  const wanted = new Set(keep);
  for (const name of [...channel.order]) {
    if (wanted.has(name)) continue;
    channel.order = channel.order.filter((entry) => entry !== name);
    channel.segments.delete(name);
  }
}

/** How many segments the server publishes at most.
 *
 * The published window is the player's entire world: a player that wants a
 * deep buffer can only ever buffer what this window lists. Forty segments
 * leave room for the fixed seventy-five-second delay, media ahead to play,
 * and a bad patch upstream without forcing playback forward to the live edge.
 */
export const MAX_PUBLISHED_SEGMENTS = 40;

/**
 * The contiguous window needed before the first playlist is published.
 *
 * This is deliberately separate from the steady-state reserve: three typical
 * four-second segments are enough to start while the older segments are still
 * being prefetched. Established reloads never wait for this threshold again.
 */
export const INITIAL_PUBLISHED_SEGMENTS = (() => {
  const configured = Number(process.env.ARENA_INITIAL_PUBLISHED_SEGMENTS ?? 3);
  return Number.isInteger(configured) && configured > 0
    ? Math.min(configured, MAX_PUBLISHED_SEGMENTS)
    : 3;
})();

/** The deeper reserve the ingest loop keeps filling after playback starts. */
export const STEADY_STATE_RESERVE_SEGMENTS = 32;

/** How long a gap in the upstream is tolerated before the window restarts. */
const GAP_RESET_MS = 12_000;

/** The feed generation encoded in a held segment's cache name. */
function heldGeneration(segment: HeldSegment): number {
  return Number(/^-?\d+-(\d+)-/.exec(segment.name)?.[1] ?? 0);
}

/** The longest run of segments that sits next to itself in the stream. */
function longestRun(held: readonly HeldSegment[]): HeldSegment[] {
  let best: HeldSegment[] = [];
  let current: HeldSegment[] = [];
  for (let index = 0; index < held.length; index++) {
    const segment = held[index];
    const previous = held[index - 1];
    if (!segment) continue;
    if (previous && segment.sequence !== previous.sequence + 1) current = [];
    current.push(segment);
    if (current.length > best.length) best = [...current];
  }
  return best;
}

/**
 * The window the server publishes.
 *
 * The window is the newest run of segments the server holds, without a hole
 * in it. A player that is told about a segment that does not exist waits for
 * it - and waiting is exactly what this server exists to prevent - so a hole
 * is never published: the window starts after it.
 *
 * The window ends at the newest segment the server has. That is the live edge
 * the server can serve, and the window follows it.
 *
 * The window only moves forward. A live playlist that goes backwards makes
 * the player seek back with it - that is the picture jumping backwards.
 *
 * Each segment comes back with the app's own sequence number for it: the
 * number the player tracks the window by, continuous even when the upstream
 * behind it jumps.
 */
export interface PublishedSegment {
  readonly segment: HeldSegment;
  readonly appSequence: number;
}

// Recovery is per player. Keep the existing window for other viewers, and
// take only a continuous suffix so out-of-order downloads cannot create gaps.
export function playbackWindow(channel: MediaChannel, since: number): PublishedSegment[] {
  const window = publishableWindow(channel);
  if (!Number.isSafeInteger(since) || since <= 0) return window;
  let start = window.length;
  while (start && (window[start - 1]?.segment.heldAt ?? 0) > since) start--;
  return window.slice(start);
}

export function publishableWindow(channel: MediaChannel): PublishedSegment[] {
  // A provider can rename the same segment when a playlist or token changes.
  // Such duplicates are not holes in the stream. Keep the identity already
  // shown to the player; otherwise use the newest downloaded copy.
  const uniqueBySequence = new Map<number, HeldSegment>();
  for (const segment of channel.segments.values()) {
    const existing = uniqueBySequence.get(segment.sequence);
    if (!existing || !channel.publishedAs.has(existing.name)) {
      uniqueBySequence.set(segment.sequence, segment);
    }
  }
  const held = [...uniqueBySequence.values()].sort((a, b) => a.sequence - b.sequence);
  if (held.length === 0) {
    // Nothing at all came in - the floor is released so the server can start
    // the window again from whatever arrives next.
    channel.publishGapAt = 0;
    if (channel.publishFloor >= 0 && Date.now() - channel.floorSetAt > GAP_RESET_MS) {
      channel.publishFloor = -1;
      channel.floorSetAt = 0;
    }
    return [];
  }

  // A new feed generation is a hard cut: never publish fragments from two
  // encoding timelines in one live window. Keep the old window until the new
  // generation has an opening run, then switch the window entirely to it. The
  // discontinuity-sequence advances cleanly at the playlist edge instead of
  // asking the decoder to splice a mid-window timeline change.
  let pool = held;
  const newestHeld = held[held.length - 1];
  if (!newestHeld) return [];
  const newestGeneration = heldGeneration(newestHeld);
  const generations = new Set(held.map(heldGeneration));
  if (generations.size > 1) {
    const latest = held.filter((segment) => heldGeneration(segment) === newestGeneration);
    const openingRun = longestRun(latest);
    if (openingRun.length >= INITIAL_PUBLISHED_SEGMENTS) {
      pool = openingRun;
    } else {
      const previous = held.filter((segment) => heldGeneration(segment) !== newestGeneration);
      if (previous.length > 0) pool = previous;
    }
  }
  const newest = pool[pool.length - 1];
  if (!newest) return [];
  const bySequence = new Map(pool.map((segment) => [segment.sequence, segment]));

  // The run of segments that ends at the newest one: the live edge, with no
  // hole in it. A segment that is missing in the middle ends the run.
  let runStart = newest.sequence;
  for (let index = pool.length - 2; index >= 0; index--) {
    const segment = pool[index];
    const next = pool[index + 1];
    if (!segment || !next) continue;
    if (segment.sequence !== next.sequence - 1) break;
    runStart = segment.sequence;
  }

  // An established run keeps its place while a later run is still separated
  // by a hole. Selecting that later run merely because it has three segments
  // would throw away media the player has already seen and strand the hole.
  const established = channel.nextPublishSequence > 0
    ? pool.find((segment) => segment.sequence >= channel.publishFloor && channel.publishedAs.has(segment.name))
    : undefined;

  // The window starts at the established run - or at the newest run when the
  // old one has completely left the cache. Never before the floor: the window
  // only moves forward.
  let start = established?.sequence ?? Math.max(channel.publishFloor, runStart);
  if (!bySequence.has(start) || start > newest.sequence) start = runStart;

  const window: HeldSegment[] = [];
  for (let sequence = start; bySequence.has(sequence); sequence++) {
    const segment = bySequence.get(sequence);
    if (!segment) break;
    window.push(segment);
  }

  // The segments do not arrive in the order they are played: the newest one
  // is the one the upstream announces first, and it is often not downloadable
  // yet. A window of one segment cannot be played, so the longest run the
  // server holds is used instead - the window catches up with the live edge
  // as soon as the missing segment is there.
  if (!established && window.length < INITIAL_PUBLISHED_SEGMENTS) {
    const longest = longestRun(pool);
    if (longest.length > window.length) {
      const longestStart = longest[0]?.sequence ?? start;
      if (longestStart >= channel.publishFloor) {
        window.length = 0;
        window.push(...longest);
        start = longestStart;
      }
    }
  }

  // A permanent hole must not freeze the established window forever. Give the
  // missing segment a bounded chance to arrive; after that, a complete later
  // run replaces the window under new, monotonic application numbers. The old
  // identities stay cached and keep their numbers for any forward seek still
  // referring to them.
  const separated = Boolean(established && (window.at(-1)?.sequence ?? start) < newest.sequence);
  if (separated) {
    if (!channel.publishGapAt) channel.publishGapAt = Date.now();
    const replacement = pool.filter((segment) => segment.sequence >= runStart);
    const windowTail = window.at(-1);
    const newerGeneration = Boolean(
      windowTail &&
      replacement[0] &&
      heldGeneration(replacement[0]) !== heldGeneration(windowTail),
    );
    if (
      replacement.length >= INITIAL_PUBLISHED_SEGMENTS &&
      (newerGeneration || Date.now() - channel.publishGapAt > GAP_RESET_MS)
    ) {
      window.length = 0;
      window.push(...replacement);
      start = runStart;
      channel.publishGapAt = 0;
    }
  } else {
    channel.publishGapAt = 0;
  }

  // The newest segments of the run: the player is closest to the action, and
  // the window slides with them.
  while (window.length > MAX_PUBLISHED_SEGMENTS) {
    const dropped = window.shift();
    if (!dropped) break;
    start = dropped.sequence + 1;
  }

  if (window.length === 0) return [];

  // Segments finish downloading out of order. Do not publish a one-fragment
  // newest run and move the floor past a usable contiguous run that is still
  // arriving. Once the small initial window exists, the deeper reserve grows
  // behind the same monotonic floor without blocking playback again.
  if (channel.publishFloor < 0 && window.length < INITIAL_PUBLISHED_SEGMENTS) return [];

  // The app's own sequence numbers, handed out in publish order.
  //
  // A segment keeps its number for as long as the app knows it, so a
  // playlist never renumbers what it has already shown; a segment the app
  // has never published gets the next number in line. When the upstream
  // jumps - a refreshed token, a re-opened page - the new segments simply
  // continue the count, and the player sees a cut where it would have seen
  // a re-buffer.
  const published: PublishedSegment[] = [];
  for (const segment of window) {
    let appSequence = channel.publishedAs.get(segment.name);
    if (appSequence === undefined) {
      appSequence = channel.nextPublishSequence;
      channel.nextPublishSequence += 1;
      channel.publishedAs.set(segment.name, appSequence);
    }
    published.push({ segment, appSequence });
  }
  // The numbers of segments the server no longer holds are forgotten with
  // them, so the map stays as small as the cache is.
  if (channel.publishedAs.size > channel.segments.size + 64) {
    for (const name of [...channel.publishedAs.keys()]) {
      if (!channel.segments.has(name)) channel.publishedAs.delete(name);
    }
  }

  // The floor follows the window: it is the first segment the player sees.
  if (start > channel.publishFloor) {
    channel.publishFloor = start;
    channel.floorSetAt = Date.now();
  }

  return published;
}

/**
 * Keeps one cache identity per sequence, with the published window protected.
 * Renamed copies neither consume the reserve nor evict the identity whose
 * application sequence the player already knows.
 */
export function retainedSegmentNames(
  channel: MediaChannel,
  limit: number,
  published: readonly PublishedSegment[],
): string[] {
  const required = new Set(published.map((entry) => entry.segment.name));
  const preferred = new Map<number, HeldSegment>();
  const rank = (segment: HeldSegment): number =>
    required.has(segment.name) ? 2 : channel.publishedAs.has(segment.name) ? 1 : 0;

  for (const segment of channel.segments.values()) {
    const existing = preferred.get(segment.sequence);
    if (!existing || rank(segment) >= rank(existing)) preferred.set(segment.sequence, segment);
  }

  const keep = new Set(required);
  const target = Math.max(required.size, Math.floor(limit));
  for (const segment of [...preferred.values()].sort((a, b) => b.sequence - a.sequence)) {
    if (keep.size >= target) break;
    keep.add(segment.name);
  }
  return [...keep];
}

/**
 * The app's own sequence number of a held segment, when it has been published.
 */
export function publishedSequenceOf(channel: MediaChannel, name: string): number | undefined {
  return channel.publishedAs.get(name);
}
