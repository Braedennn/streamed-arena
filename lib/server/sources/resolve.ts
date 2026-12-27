// The feeds of a match, from every source the app knows.
//
// The app does not depend on one service any more. It asks all of them:
//   - the app's own mirror scraper (lib/server/mirror) - the schedule of a
//     mirror family, matched to the game by the names of the teams
//   - the provider APIs (lib/server/sources/providers) - the boards those
//     services publish, matched the same way
//   - the broadcaster's own pages (lib/server/direct) - the feed of this very
//     game, taken from the carrier that carries it, when the app is on its own
//
// Every answer is measured the same way - the playlist has to answer, the
// newest segment has to be video, and the age of that segment is the real lag
// - and the best feed wins. A source that is down costs nothing but the time
// it took to say so.
//
// The free channel indexes (iptv-org, Pluto) are no longer asked at all. A
// station that carries the network's name carries its news loop, not its
// game - a national game matched to a local station is a wrong feed that
// plays, and a wrong feed that plays is worse than no feed.

import { sameTeam } from '@/lib/espn';
import { splitTitle } from '@/lib/utils';
import {
  espnBoard,
  espnGameById,
  parseEspnGameId,
  type EspnBoardGame,
} from '@/lib/server/board';
import { scrapersOnly, strictMode } from '@/lib/server/mode';
import { providerMatchName } from '@/lib/server/streamfree';
import { resolveDirectSources } from '@/lib/server/direct/resolve';
import { probeCandidate, refusedByProbe } from '@/lib/server/direct/probe';
import { automaticQualityAllowed } from '@/lib/server/media/quality';
import { isAmericanFootball, isSpanishAudio } from '@/lib/server/media/playlist';
import { isSpanishLanguage } from '@/lib/server/media/format';
import { providerFeedSets, providerMatchById, providerMatchesForMatch } from '@/lib/server/sources/providers';
import { preferNamedBroadcasts } from '@/lib/server/sources/broadcast';
import { isEmbedPage } from '@/lib/server/sources/providers/embed';
import { teamsOfTitle } from '@/lib/server/sources/providers/names';
import type { ProviderFeedCandidate, ProviderMatch } from '@/lib/server/sources/providers';
import type { SourceCandidate } from '@/lib/server/sources/types';
import {
  prepareAk47LiveCatalog,
  resolveAk47LiveCandidates,
} from '@/lib/server/sources/providers/ak47live';
import { selectStartupSources } from '@/lib/server/sources/selection';

const CACHE_TTL_MS = 10_000;
/** How many candidates are measured at the same time. */
const PROBE_CONCURRENCY = 4;
/** How many candidates are measured at all. */
const MAX_PROBES = 12;
/**
 * How long the measurement of a match may take.
 *
 * The measurement opens the playlist of every feed and fetches a segment of
 * it. A provider that does not answer makes that slow - and a match must not
 * wait for the slowest of them: the feeds that were not measured in time are
 * kept as doors all the same, and the server reads them when the doors in
 * front of them are done.
 */
const PROBE_DEADLINE_MS = 8_000;

/**
 * The score of a feed that has not answered yet.
 *
 * It is below every measured feed, so the doors that do answer are read
 * first. The feed is still a door: the app reads it as soon as it answers.
 */
const UNMEASURED_SCORE = -100;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// Prefer Full HD over UHD for sustained live playback. One quality tier is
// worth more than the whole measured freshness penalty, so a healthy 1080p
// feed that is a minute behind is not displaced by a fresh 720p feed.
const QUALITY_WEIGHT: Record<string, number> = {
  '2160p': 150,
  '1080p': 200,
  '720p': 100,
  '540p': 50,
  '480p': 40,
  '400p': 25,
  SD: 30,
};

/**
 * What a feed of a provider's own API is worth over a free channel.
 *
 * The provider APIs are what the app is for: they carry the games behind a
 * subscription, and the free channels do not. So a feed from a provider API
 * is offered first when both are the same quality.
 */
const PROVIDER_BONUS = 5;

/**
 * What the provider's own player is worth under a feed the app hosts.
 *
 * A player is the provider's page with the match inside it: it plays, but the
 * app does not host it and cannot measure it. So it is offered after a feed
 * the app fetches itself - and it is still offered, because a match that
 * plays is a match that plays.
 */
const PLAYER_PENALTY = 4;

/** A feed the app can host, and what it measured. */
export interface ResolvedSource {
  /** The channel's own id - it does not move when the ranking moves. */
  readonly id: string;
  readonly candidate: SourceCandidate;
  /** The quality the feed was measured at. */
  readonly quality: string;
  readonly latencyMs: number;
  /** Seconds between the newest segment and now. */
  readonly edgeAgeSeconds: number;
  readonly mediaSequence: number;
  /** The ranking: the sharper and the fresher, the better. */
  readonly score: number;
  /**
   * True when the feed did not answer when it was asked.
   *
   * The feed is not thrown away: it is the right feed of the right match -
   * the provider published it for these two teams - and it is kept as a door
   * of the match. The provider may not have switched the match on yet, the
   * token may have expired, the edge may be cold. The server reads the door
   * again and again, and the game plays the moment the feed answers.
   */
  readonly unmeasured: boolean;
  readonly videoOnly?: boolean;
}

/**
 * The id of a feed.
 *
 * It is derived from the service and the address of the feed, so the same
 * channel keeps the same id however the measurements move - and the player
 * that is watching it is never restarted because a list changed places.
 */
export function sourceId(candidate: SourceCandidate): string {
  let hash = 0x811c9dc5;
  // STRMfree rotates the signatures in its playlist query. They unlock the
  // same backend; they are not a new feed and must not accumulate duplicate
  // doors or move the player to another id on every token refresh.
  const address = candidate.providerId === 'api:strmfree'
    ? candidate.manifestUrl.split('?')[0]
    : candidate.manifestUrl;
  const text = `${candidate.providerId}|${candidate.identity ?? address}|${candidate.playerUrl ?? ''}`;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `s${hash.toString(16).padStart(8, '0')}`;
}

export interface SourceResolution {
  readonly sources: readonly ResolvedSource[];
  /** The game the feeds belong to, when the app found it. */
  readonly game: EspnBoardGame | null;
  /** The name the provider gives the match, when it knows one. */
  readonly providerName: string;
  /** Bounded startup outcome, when no playable feed was found. */
  readonly detail?: string;
}

/* ------------------------------------------------------------------ */
/* The match                                                           */
/* ------------------------------------------------------------------ */

/**
 * The game a match really is.
 *
 * A match of the app's own board is asked for by its id. A match of the
 * provider's board carries the names of the teams, and the scoreboard is read
 * to find the game that carries those names - the same way the carriers' own
 * feeds are matched to a game.
 *
 * The provider is only asked when the app is allowed to ask it: the app on
 * its own never contacts a third party, not even to learn the name of a
 * match.
 */
/**
 * The name a provider gives the match, whichever provider it is.
 *
 * The match may be published by one of the provider APIs under its own id, or
 * by the app's own provider. Either way the name comes from a board - and the
 * name is what the scoreboards are searched with.
 */
async function providerNameFor(streamKey: string): Promise<string> {
  try {
    const own = await providerMatchById(streamKey);
    if (own?.event.title) return own.event.title;
  } catch {
    // A provider that does not answer is asked again later.
  }
  if (await scrapersOnly()) return '';
  return providerMatchName(streamKey);
}

/**
 * What the app knows about a match: the game of its own board, and the name
 * the providers give it.
 *
 * Both are asked for the same way the feeds are asked for: the scoreboards
 * first, the providers only when the app is allowed to ask them. A match the
 * scoreboards do not carry still has a name - the one the provider gives it -
 * and that name is what the other providers are matched with.
 */
export interface MatchContext {
  readonly game: EspnBoardGame | null;
  readonly providerName: string;
}

export async function matchContext(
  streamKey: string,
  allowProvider: boolean,
): Promise<MatchContext> {
  const game = await gameFor(streamKey, allowProvider);
  const providerName = allowProvider ? await providerNameFor(streamKey) : '';
  return { game, providerName };
}

async function gameFor(
  streamKey: string,
  allowProvider: boolean,
): Promise<EspnBoardGame | null> {
  const parsed = parseEspnGameId(streamKey);
  if (parsed) {
    const game = await espnGameById(parsed.sport, parsed.league, parsed.eventId);
    if (game) return game;
  }

  if (!allowProvider) return null;

  const providerName = await providerNameFor(streamKey);
  if (!providerName) return null;

  const { home, away } = splitTitle(providerName);
  if (away === 'TBD' || !home || !away) return null;

  const games = await espnBoard();
  for (const game of games) {
    const gameHome = game.home?.name ?? '';
    const gameAway = game.away?.name ?? '';
    if (!gameHome || !gameAway) continue;
    const straight = sameTeam(gameHome, home) && sameTeam(gameAway, away);
    const crossed = sameTeam(gameHome, away) && sameTeam(gameAway, home);
    if (straight || crossed) return game;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* The feeds                                                           */
/* ------------------------------------------------------------------ */

/** True when a feed came from one of the provider APIs. */
function isProviderFeed(candidate: SourceCandidate): boolean {
  return candidate.providerId.startsWith('api:');
}

/**
 * The candidates of the provider APIs, before they are measured.
 *
 * Every provider that knows the match is asked for its feeds. A feed is
 * either a playlist the app can fetch itself, or the provider's own player -
 * and both are doors: the first is hosted by the app as it is, the second is
 * opened in the app's own browser when the door is read.
 *
 * A feed that is only a page is kept even when the page cannot be opened yet.
 * The match may not have started - the provider's page answers with its
 * "offline" notice until it does - and that is a state of the door, not of the
 * feed. The door is kept, the app opens the page again and again, and the game
 * plays the moment the page answers.
 */
function providerCandidatesOf(
  feeds: readonly ProviderFeedCandidate[],
  networks: readonly string[] = [],
): SourceCandidate[] {
  const candidates: SourceCandidate[] = [];
  const seen = new Set<string>();
  // Station names are compared within each provider. DaddyLive names actual
  // stations ("ESPN USA" or "TSN3"), while STRMfree names its feed after the
  // match; comparing across providers would discard STRMfree for not calling
  // itself ESPN. Each provider keeps its own fallback when no station matches.
  const selected = [...new Set(feeds.map((candidate) => candidate.providerId))].flatMap((providerId) => {
    const group = feeds.filter((candidate) => candidate.providerId === providerId);
    const named = preferNamedBroadcasts(
      group,
      networks,
      (candidate) => candidate.feed.title || candidate.event.title,
    );
    // A station listed without a playlist must not hide playable alternatives
    // from the same matched event. Probe resolved URLs before unopened pages.
    const alternatives = group.filter((candidate) => !named.includes(candidate) &&
      (!named.some((entry) => entry.feed.manifestUrl) ||
        /\b(backup stream|sunday ticket|event (?:hd|sd) stream)\b/i.test(candidate.feed.title)));
    return [...named, ...alternatives].sort((a, b) =>
      Number(Boolean(b.feed.manifestUrl)) - Number(Boolean(a.feed.manifestUrl)));
  });

  const foreignCommentaryStation = /\b(deportes|espanol|spanish|latino|latina|univision|telemundo|france|francais|brazil|brasil|portugal|portuguese|deutsch|german|italiano|italian|arabic|turkish|russian|polish|dutch|swedish|norwegian|danish|finnish|greek|japanese|korean|chinese)\b/i;

  for (const candidate of selected) {
    const feed = candidate.feed;
    if (
      isAmericanFootball(candidate.event.sport, candidate.event.league, candidate.event.title, feed.title) &&
      foreignCommentaryStation.test(feed.title || '')
    ) {
      trace(`skipped foreign-language commentary station ${feed.title}`);
      continue;
    }
    // The page of a feed the app has to open for itself. It is a door when
    // the page is one the app's own browser is allowed to open.
    const page =
      !feed.manifestUrl && feed.playerUrl && isEmbedPage(feed.playerUrl)
        ? feed.playerUrl
        : '';
    // The page of a feed the provider publishes on one of its own pages: the
    // app opens that page itself and takes the address out of it.
    const ownPage = !feed.manifestUrl && !page ? (feed.embedUrl ?? '') : '';
    // A feed the app can neither fetch nor open is not offered at all: there
    // is no door to it. The page of somebody else's player carries their ads
    // and their bookkeeping, and the user asked for the match, not for that.
    if (!feed.manifestUrl && !page && !ownPage) continue;
    const key = `${candidate.providerId}|${feed.manifestUrl ?? ''}|${feed.playerUrl ?? ''}|${feed.embedUrl ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({
      providerId: `api:${candidate.providerId}`,
      providerLabel: candidate.providerLabel,
      title: feed.title || candidate.event.title,
      manifestUrl: feed.manifestUrl ?? '',
      // A feed that came from a page is known by the page, not by the
      // address the page led to: that address carries a token, and the token
      // changes when the page is opened again. A feed that came straight from
      // an address is known by that address - and by nothing else, so two
      // feeds of the same service do not share an id.
      identity: feed.embedUrl ?? (page || undefined),
      referers: feed.referers,
      quality: feed.quality,
      network: candidate.event.network,
      sport: candidate.event.sport,
      league: candidate.event.league,
      eventId: candidate.event.id,
    });
  }

  return candidates;
}

/** The candidates of every source, before they are measured. */
async function candidatesFor(
  game: EspnBoardGame | null,
  streamKey: string,
  providerName: string,
): Promise<SourceCandidate[]> {
  if (!game) return [];

  /*
   * The candidates here are the ones that are known to be the game itself:
   * the provider feeds above, matched by the names of the teams. The free
   * channel indexes were tried here once - the network's own channel and its
   * local stations - and they taught the app one thing: a station that
   * carries the network's name carries its news loop, not its game. A
   * national game matched to a local station is a wrong feed that plays, and
   * a wrong feed that plays is worse than no feed. The app no longer asks
   * them.
   */
  void streamKey;
  void providerName;
  return [];
}

function debugAddress(raw: string): string {
  try {
    const url = new URL(raw);
    return `${url.origin}${url.pathname}`;
  } catch {
    return '(invalid address)';
  }
}

/** What the resolver did, when the app is asked to say it out loud. */
function trace(message: string): void {
  if (process.env.ARENA_MEDIA_DEBUG === '1') console.log(`[sources] ${message}`);
}

/** The score of a measured feed: the sharper and the fresher, the better. */
function scoreOf(quality: string, edgeAgeSeconds: number, latencyMs: number): number {
  const qualityWeight = QUALITY_WEIGHT[quality] ?? 60;
  const lag = Number.isFinite(edgeAgeSeconds) ? Math.min(edgeAgeSeconds, 90) : 90;
  return qualityWeight - lag * 0.5 - Math.min(latencyMs, 5_000) / 1_000;
}

/**
 * A feed that did not answer, kept as a door of the match.
 *
 * The probe asks the door a question the door may not be able to answer right
 * now: the provider may not have switched the match on yet, the token may
 * have expired, the edge may be cold. That is the state of the door, not the
 * state of the feed - so the feed is not thrown away. It stays behind the
 * doors that do answer, and the app reads it as soon as it answers.
 */
function unmeasuredOf(candidate: SourceCandidate): ResolvedSource {
  return {
    id: sourceId(candidate),
    candidate,
    quality: candidate.quality || 'auto',
    latencyMs: 0,
    edgeAgeSeconds: Number.NaN,
    mediaSequence: 0,
    score: UNMEASURED_SCORE,
    unmeasured: true,
  };
}

/** Measures a few candidates at a time. */
async function measure(
  candidates: readonly SourceCandidate[],
  onMeasured?: (source: ResolvedSource) => void,
  signal?: AbortSignal,
  options: { readonly rejectSpanishAudio?: boolean } = {},
): Promise<ResolvedSource[]> {
  const results: ResolvedSource[] = [];
  const isFallback = (candidate: SourceCandidate) => candidate.providerId === 'api:ak47live';
  const eligible = candidates.filter((candidate) => isFallback(candidate) || automaticQualityAllowed(candidate.quality));
  if (eligible.length === 0) return results;

  // The feeds that are not measured are still doors of the match. They are
  // measured the next time the match is looked up - and the server reads them
  // when the doors in front of them stop answering.
  const deadline = Date.now() + PROBE_DEADLINE_MS;
  const toProbe = eligible.slice(0, MAX_PROBES);
  for (const candidate of eligible.slice(MAX_PROBES)) {
    results.push(unmeasuredOf(candidate));
  }

  let cursor = 0;

  const runners = Array.from(
    { length: Math.min(PROBE_CONCURRENCY, toProbe.length) },
    async () => {
      for (;;) {
        const index = cursor++;
        if (index >= toProbe.length) return;
        const candidate = toProbe[index];
        if (!candidate) return;
        const rejectSpanish = options.rejectSpanishAudio === true ||
          isAmericanFootball(candidate.sport, candidate.league, candidate.title, candidate.eventId);
        if (rejectSpanish && candidate.audio && isSpanishAudio(candidate.audio)) {
          trace(`skipped Spanish commentary feed ${candidate.providerId} ${candidate.title}`);
          continue;
        }

        // The provider's own player: there is nothing to fetch and nothing to
        // measure - the feed is inside the provider's page. It is still
        // offered, because a match that plays is a match that plays.
        if (candidate.playerUrl) {
          const quality = candidate.quality || 'auto';
          results.push({
            id: sourceId(candidate),
            candidate,
            quality,
            latencyMs: 0,
            edgeAgeSeconds: 30,
            mediaSequence: 0,
            score:
              scoreOf(quality, 30, 0) +
              (isProviderFeed(candidate) ? PROVIDER_BONUS : 0) -
              PLAYER_PENALTY,
            unmeasured: true,
          });
          continue;
        }

        // The measurement has a deadline: a provider that does not answer must
        // not keep the match waiting. The feed is kept as a door all the same.
        const left = deadline - Date.now();
        if (left <= 0) {
          results.push(unmeasuredOf(candidate));
          continue;
        }

        // A feed the app has not opened yet: the page of the feed has to be
        // opened before the feed can be measured. The door is kept all the
        // same - the app opens the page when it reads the door.
        if (!candidate.manifestUrl) {
          results.push(unmeasuredOf(candidate));
          continue;
        }

        const probeController = new AbortController();
        const abortProbe = () => probeController.abort();
        if (signal?.aborted) probeController.abort();
        else signal?.addEventListener('abort', abortProbe, { once: true });
        const probeTimer = setTimeout(abortProbe, left);
        try {
          const probe = await Promise.race([
            probeCandidate(candidate.manifestUrl, candidate.referers, {
              separateAudio: Boolean(candidate.audio),
              headers: candidate.requestHeaders,
              guardExternal: candidate.guardExternal,
              signal: probeController.signal,
            }).catch(() => null),
            sleep(left).then(() => null),
          ]);
          if (!probe) {
            // Native doors remain retryable. The bounded fallback is offered
            // only after it has proved a playlist and actual media bytes.
            if (!isFallback(candidate)) results.push(unmeasuredOf(candidate));
            continue;
          }
          if (probe.ok && rejectSpanish && isSpanishLanguage(probe.audioLanguage)) {
            trace(`skipped Spanish commentary feed ${candidate.providerId} ${candidate.title} (${probe.audioLanguage})`);
            continue;
          }
          trace(
            `probe ${candidate.providerId} ${candidate.quality}: ok=${probe.ok} ${probe.reason} ${probe.variants
              .map((variant) => variant.quality)
              .join(',')} ${debugAddress(candidate.manifestUrl)}`,
          );
          if (!probe.ok) {
            // A silent picture can cover a pregame gap, but must never win
            // the startup race or cancel discovery of a feed with audio.
            if (probe.reason === 'video only' && !isFallback(candidate)) {
              results.push({ ...unmeasuredOf(candidate), videoOnly: true, score: UNMEASURED_SCORE + 1 });
              continue;
            }
            // The door did not answer. A feed that is not on yet, a token
            // that has expired and an edge that is cold all look like this,
            // and none of them means the feed is not the match. The feed is
            // kept as a door; only a feed the probe knows is not the live
            // game - a recording of a game that is over - is left out.
            if (!isFallback(candidate) && !refusedByProbe(probe.reason)) results.push(unmeasuredOf(candidate));
            continue;
          }
          const best = probe.variants[0];
          // The resolution the feed was measured at, when the feed names one.
          //
          // A feed that is a plain playlist - not a list of qualities - does
          // not name its resolution, and the probe says "auto" for it. That
          // is not a resolution: the provider published this feed as 1080p,
          // and its own word is the truth. So "auto" never overrules what
          // the provider said the feed was - otherwise a 1080p feed is called
          // unknown, ranked below the ones it is equal to, and marked as SD.
          const measured = best?.quality ?? '';
          const quality = measured && measured !== 'auto' ? measured : candidate.quality || 'auto';
          if (!isFallback(candidate) && !automaticQualityAllowed(quality)) continue;
          const measuredSource: ResolvedSource = {
            id: sourceId(candidate),
            candidate,
            quality,
            latencyMs: probe.latencyMs,
            edgeAgeSeconds: Number.isFinite(probe.edgeAgeSeconds) ? probe.edgeAgeSeconds : 30,
            mediaSequence: probe.mediaSequence,
            score:
              scoreOf(quality, probe.edgeAgeSeconds, probe.latencyMs) +
              (isProviderFeed(candidate) ? PROVIDER_BONUS : 0),
            unmeasured: false,
          };
          results.push(measuredSource);
          if (!isFallback(candidate)) onMeasured?.(measuredSource);
        } catch {
          if (!isFallback(candidate)) results.push(unmeasuredOf(candidate));
        } finally {
          clearTimeout(probeTimer);
          signal?.removeEventListener('abort', abortProbe);
        }
      }
    },
  );

  await Promise.all(runners);
  results.sort((a, b) => b.score - a.score);
  return results;
}

/* ------------------------------------------------------------------ */
/* The answer                                                          */
/* ------------------------------------------------------------------ */

const CACHE_KEY = '__arena_match_sources__';
const NATIVE_CACHE_KEY = '__arena_native_match_sources__';

interface CacheEntry {
  at: number;
  resolution: SourceResolution;
  /** The build that is still running, when one is. */
  pending?: Promise<SourceResolution>;
}

function cache(nativeOnly = false): Map<string, CacheEntry> {
  const store = globalThis as unknown as Record<string, unknown>;
  const key = nativeOnly ? NATIVE_CACHE_KEY : CACHE_KEY;
  const existing = store[key];
  if (existing instanceof Map) return existing as Map<string, CacheEntry>;
  const created = new Map<string, CacheEntry>();
  store[key] = created;
  return created;
}

/** Forgets what is known about a match. */
export function invalidateMatchSources(streamKey?: string): void {
  for (const nativeOnly of [false, true]) {
    if (streamKey) cache(nativeOnly).delete(streamKey);
    else cache(nativeOnly).clear();
  }
}

/** The best feed first. The id breaks the tie. */
function sortSources(sources: ResolvedSource[]): void {
  sources.sort((a, b) => (b.score - a.score) || a.id.localeCompare(b.id));
}

function appendSources(target: ResolvedSource[], additions: readonly ResolvedSource[]): void {
  for (const source of additions) {
    if (!target.some((known) => known.id === source.id)) target.push(source);
  }
}

/** Adds newly measured doors without replacing the answer already in use. */
function mergeLaterSources(
  streamKey: string,
  store: Map<string, CacheEntry>,
  measured: readonly ResolvedSource[],
): void {
  if (measured.length === 0) return;
  const entry = store.get(streamKey);
  if (!entry) return;
  const sources = entry.resolution.sources as ResolvedSource[];
  for (const source of measured) {
    if (sources.some((known) => known.id === source.id)) continue;
    sources.push(source);
  }
  sortSources(sources);
  entry.at = Date.now();
}

/** The broadcaster's own feeds, in the same shape as every other source. */
function resolvedDirectSources(
  direct: Awaited<ReturnType<typeof resolveDirectSources>> | null,
): ResolvedSource[] {
  if (!direct) return [];
  return direct.sources
    .filter((source) => automaticQualityAllowed(source.quality))
    .map((source) => {
      const candidate: SourceCandidate = {
        providerId: 'direct',
        providerLabel: source.carrierLabel,
        title: source.title || source.carrierLabel,
        manifestUrl: source.manifestUrl,
        audio: source.audio,
        referers: source.referers,
        quality: source.quality,
        network: source.carrierLabel,
      };
      return {
        id: sourceId(candidate),
        candidate,
        quality: source.quality,
        latencyMs: source.latencyMs,
        edgeAgeSeconds: source.edgeAgeSeconds,
        mediaSequence: source.mediaSequence,
        score: scoreOf(source.quality, source.edgeAgeSeconds, source.latencyMs),
        unmeasured: false,
      };
    });
}

/**
 * The feeds of a provider that answered late.
 *
 * They are measured and added to the answer the app is already giving out:
 * the channel takes them as doors the next time it is asked, and the player
 * has been watching the first feed all along.
 */
async function addLaterFeeds(
  streamKey: string,
  store: Map<string, CacheEntry>,
  feeds: readonly ProviderFeedCandidate[],
  networks: readonly string[],
  rejectSpanishAudio = false,
): Promise<void> {
  const candidates = providerCandidatesOf(feeds, networks);
  if (candidates.length === 0) return;
  const measured = await measure(candidates, undefined, undefined, { rejectSpanishAudio });
  mergeLaterSources(streamKey, store, measured);
}

/**
 * The feeds of a match, from every source, ranked.
 *
 * STRMfree leads when its media answers. Other provider APIs, free channels
 * and direct carrier pages join as failover. Strict mode remains the explicit
 * exception: it asks the direct carrier and nobody else.
 */
async function resolveSources(streamKey: string, nativeOnly: boolean): Promise<SourceResolution> {
  const store = cache(nativeOnly);
  const cached = store.get(streamKey);
  if (cached) {
    // A build that is still running is shared. Later provider and backup
    // answers join the same cached resolution as they arrive.
    if (cached.pending) return cached.pending;
    if (Date.now() - cached.at < CACHE_TTL_MS) return cached.resolution;
  }

  // The answer is put in the book before the providers are asked, so the feeds
  // of a provider that answers late have somewhere to go: they are added to
  // this very answer, and they are there the next time the match is looked
  // up. The book holds the build as well, so a second caller waits for the
  // answer instead of starting a second one and reading a half-filled book.
  const sources: ResolvedSource[] = [];
  let finish: (resolution: SourceResolution) => void = () => undefined;
  const pending = new Promise<SourceResolution>((resolve) => {
    finish = resolve;
  });
  const entry: CacheEntry = {
    at: Date.now(),
    resolution: { sources, game: null, providerName: '' },
    pending,
  };
  store.set(streamKey, entry);
  if (store.size > 32) {
    const oldest = [...store.entries()].sort((a, b) => a[1].at - b[1].at);
    for (const [key] of oldest.slice(0, store.size - 32)) store.delete(key);
  }

  void buildMatchSources(streamKey, store, entry, nativeOnly).then(
    (resolution) => {
      entry.pending = undefined;
      finish(resolution);
    },
    () => {
      entry.pending = undefined;
      finish(entry.resolution);
    },
  );
  return pending;
}

/** Resolves the clicked match, including its bounded lazy fallback. */
export function resolveMatchSources(streamKey: string): Promise<SourceResolution> {
  return resolveSources(streamKey, false);
}

/**
 * Resolves native feeds for board counts without touching AK47. Its cache and
 * pending work are separate, so a board lookup can never suppress the clicked
 * match's fallback or pre-populate the fallback catalog.
 */
export function resolveNativeMatchSources(streamKey: string): Promise<SourceResolution> {
  return resolveSources(streamKey, true);
}

/** Runs native resolution and the lazy fallback under one bounded startup policy. */
async function buildMatchSources(
  streamKey: string,
  store: Map<string, CacheEntry>,
  entry: CacheEntry,
  nativeOnly: boolean,
): Promise<SourceResolution> {
  const resolved = entry.resolution.sources as ResolvedSource[];
  const startedAtMs = Date.now();
  const strict = strictMode();
  const context = (async () => {
    const isStrict = await strict;
    const game = await gameFor(streamKey, !isStrict);
    const providerName = isStrict || game ? '' : await providerNameFor(streamKey);
    entry.resolution = { sources: resolved, game, providerName };
    return { strict: isStrict, game, providerName };
  })();

  if (nativeOnly) {
    await buildNativeMatchSources(streamKey, store, entry, await context);
    entry.at = Date.now();
    return entry.resolution;
  }

  const selection = await selectStartupSources<ResolvedSource>({
    startedAtMs,
    native: async (onMeasured) => {
      await buildNativeMatchSources(streamKey, store, entry, await context, onMeasured);
    },
    fallback: async (signal) => {
      if (await strict || signal.aborted) return [];
      // The clicked event's catalog starts on the 2.5-second timer even when
      // scoreboard/provider metadata is slow. Event links and media still wait
      // for exact team matching below.
      const prepared = prepareAk47LiveCatalog(signal).catch(() => undefined);
      const { game, providerName } = await context;
      if (signal.aborted) return [];
      await prepared;
      const teams: [string, string] = game
        ? [game.home?.name ?? '', game.away?.name ?? '']
        : teamsOfTitle(providerName);
      const candidates = await resolveAk47LiveCandidates({
        title: game?.title ?? providerName,
        teams,
        startsAt: game?.date ?? 0,
        state: game?.state,
        signal,
      });
      trace(`${streamKey}: AK47 matched candidates=${candidates.length}`);
      const measured = await measure(candidates, undefined, signal, {
        rejectSpanishAudio: isAmericanFootball(
          game?.sport,
          game?.league,
          game?.category,
          game?.title,
          streamKey,
          providerName,
        ),
      });
      trace(`${streamKey}: AK47 playable candidates=${measured.length}`);
      return measured;
    },
  });

  // Do not add another unbounded metadata wait after the selection deadline.
  // Late context and native measurements still join this cache entry.
  const { game } = entry.resolution;
  appendSources(resolved, selection.sources);
  if (selection.sources.length === 0) {
    // A slow embed is still a real door of this match. The bounded selection
    // deadline stops the metadata/probe wait; it must not erase that door and
    // leave the watch page with no player whose manifest request could finish
    // warming it. Truly absent providers still return an empty pool.
    entry.resolution = {
      ...entry.resolution,
      sources: resolved,
      detail: resolved.length > 0
        ? 'provider feeds are still warming'
        : game?.state === 'pre' && game.date > Date.now()
          ? 'the event has not started'
          : selection.timedOut
            ? 'no provider delivered playable media before the startup deadline'
            : 'no provider delivered playable media',
    };
    sortSources(resolved);
  } else {
    sortSources(resolved);
  }
  entry.at = Date.now();
  return entry.resolution;
}

/**
 * Asks every native source about a match and fills the answer in. Late answers
 * join the same cache but do not restart a feed that is already playing.
 */
async function buildNativeMatchSources(
  streamKey: string,
  store: Map<string, CacheEntry>,
  entry: CacheEntry,
  context: { strict: boolean; game: EspnBoardGame | null; providerName: string },
  onMeasured?: (source: ResolvedSource) => void,
): Promise<SourceResolution> {
  const resolved = entry.resolution.sources as ResolvedSource[];
  const { strict, game, providerName } = context;
  const americanFootball = isAmericanFootball(
    game?.sport,
    game?.league,
    game?.category,
    game?.title,
    streamKey,
    providerName,
  );

  // The carrier's own feed of this game - only when the app is on its own.
  if (strict && game) {
    try {
      const direct = await resolveDirectSources(game.id);
      const measured = resolvedDirectSources(direct);
      appendSources(resolved, measured);
      for (const source of measured) onMeasured?.(source);
    } catch {
      // The carrier could not be reached - there is nothing else to offer.
    }
  }

  if (!strict) {
    // The provider APIs: every provider that knows this match is asked for its
    // feeds, and the feeds are measured the same way as any other.
    const teams: [string, string] = game
      ? [game.home?.name ?? '', game.away?.name ?? '']
      : teamsOfTitle(providerName);
    // Start independent carrier and free-channel lookups before provider
    // matching. Their measured feeds can open the match immediately; a slow
    // provider API must not postpone a broadcaster that is already healthy.
    const carriers = game
      ? resolveDirectSources(game.id).catch(() => null)
      : Promise.resolve(null);
    const freeChannels = candidatesFor(game, streamKey, providerName).catch(() => []);
    const directBackup = carriers.then((direct) => {
      const measured = resolvedDirectSources(direct);
      mergeLaterSources(streamKey, store, measured);
      for (const source of measured) onMeasured?.(source);
      if (direct && direct.sources.length > 0) {
        trace(`${streamKey}: carrier ${direct.sources[0]?.carrierLabel} answered with ${direct.sources.length} feed(s)`);
      }
    });
    const freeBackup = freeChannels.then(async (candidates) => {
      mergeLaterSources(streamKey, store, await measure(candidates, onMeasured, undefined, {
        rejectSpanishAudio: americanFootball,
      }));
    });
    const backups = Promise.all([directBackup, freeBackup]).then(() => undefined);

    const matches = await providerMatchesForMatch(streamKey, providerName, teams);
    const networks = game?.networks ?? [];
    // STRMfree is preferred when it carries the match. The other providers
    // resolve in parallel; if the preferred answer has no playable door (for
    // example, a Spanish-only StreamFree feed), wait for those backups instead
    // of returning an empty "unknown" pool while they are still warming.
    const { first, remaining } = await providerFeedSets(matches);
    const firstCandidates = providerCandidatesOf(first, networks);
    const firstMeasured = firstCandidates.length > 0
      ? await measure(firstCandidates, onMeasured, undefined, { rejectSpanishAudio: americanFootball })
      : [];
    appendSources(resolved, firstMeasured);
    const firstPlayable = firstMeasured.some((source) => !source.unmeasured);
    trace(
      `${streamKey}: strict=${strict} provider=${providerName || '(none)'} matches=${
        matches.length
      } [${matches.map((match) => match.api.id).join(',')}] candidates=${firstCandidates.length} playable=${firstPlayable}`,
    );
    if (firstPlayable) {
      void remaining.then((rest) => {
        if (rest.length === 0) return;
        void addLaterFeeds(streamKey, store, rest, networks, americanFootball);
      });
    } else {
      const rest = await remaining;
      if (rest.length > 0) {
        const restCandidates = providerCandidatesOf(rest, networks);
        appendSources(resolved, await measure(restCandidates, onMeasured, undefined, {
          rejectSpanishAudio: americanFootball,
        }));
      }
    }

    // Direct carriers and free channels are failover. A playable STRMfree
    // answer is returned immediately; those slower lookups join the same
    // answer when they finish instead of holding the primary picture back.
    if (resolved.some((source) => !source.unmeasured)) {
      void backups;
    } else {
      // With no playable provider feed, the backups are the way in and are
      // worth waiting for rather than returning an empty server pool.
      await backups;
    }
  }

  // The best feed first. The id breaks the tie, so the order of two feeds
  // that measure the same does not wobble from one poll to the next.
  sortSources(resolved);

  // The answer is newer now: the feeds that came with it are newer too.
  entry.at = Date.now();
  return entry.resolution;
}

/**
 * One feed of a match, by its own id.
 *
 * The app needs this when a channel is rebuilt - after a restart, or after
 * the app forgot it - and the channel knows the feed it was hosting by its
 * id alone.
 */
export async function sourceById(
  streamKey: string,
  id: string,
): Promise<ResolvedSource | null> {
  const resolution = await resolveMatchSources(streamKey);
  return resolution.sources.find((source) => source.id === id) ?? null;
}
