// The provider APIs, and what they know.
//
// Every provider is asked for the board, and the board is matched against the
// match the user opened. The match is found on the names of the teams: the
// providers and the scoreboards write the same match differently and in a
// different order, but they name the same two teams.
//
// The feeds of the match are then taken from every provider that has it. A
// provider that has nothing is not an error - the app simply asks the next
// one.

import { ppvApi } from './ppv';
import { strmfreeApi } from './strmfree';
import { daddyliveApi } from './daddylive';
import { embedReferers, isEmbedPage, resolveEmbed } from './embed';
import { strictMode } from '@/lib/server/mode';
import { isChannelRow } from './channels';
import { sameEvent, teamsOfTitle } from './names';
import type { ProviderApi, ProviderEvent, ProviderFeed } from './types';

/** The provider APIs the app knows. */
export const PROVIDER_APIS: readonly ProviderApi[] = [strmfreeApi, daddyliveApi, ppvApi];

/**
 * The providers the app asks.
 *
 * Android has its own loopback WebView resolver, so PPV remains available as
 * a 720p-or-better fallback there as well as on desktop.
 */
async function askedProviders(): Promise<readonly ProviderApi[]> {
  return PROVIDER_APIS;
}

/** A provider's event, with the provider it came from. */
export interface ProviderMatch {
  readonly api: ProviderApi;
  readonly event: ProviderEvent;
}

/** A feed of a match, with the provider it came from. */
export interface ProviderFeedCandidate {
  readonly providerId: string;
  readonly providerLabel: string;
  readonly event: ProviderEvent;
  readonly feed: ProviderFeed;
}

/** One match of a provider's board, in the shape the app's board uses. */
export interface ProviderBoardStream {
  /** The provider the row came from ("ppv", "strmfree", "daddylive"). */
  readonly providerId: string;
  readonly stream_key: string;
  readonly name: string;
  readonly category: string;
  readonly league: string;
  /** Unix seconds. */
  readonly match_timestamp: number;
  readonly viewers: number;
  readonly team1: { readonly name: string } | null;
  readonly team2: { readonly name: string } | null;
  readonly live: boolean;
}

/** The board of every provider, as the app's board reads it. */
export async function providerBoardStreams(): Promise<ProviderBoardStream[]> {
  const apis = await askedProviders();
  const boards = await Promise.all(
    apis.map(async (api) => {
      try {
        return await api.events();
      } catch {
        return [] as ProviderEvent[];
      }
    }),
  );

  const streams: ProviderBoardStream[] = [];
  for (const [index, api] of apis.entries()) {
    for (const event of boards[index] ?? []) {
      // A channel is not a match. The providers publish the channels of a
      // network beside the games, and the app does not show them: the board
      // is a list of games, and a channel that runs all day is not one.
      if (isChannelRow({ league: event.league })) continue;
      const teams = event.teams.length === 2 && event.teams[0] && event.teams[1]
        ? event.teams
        : teamsOfTitle(event.title);
      streams.push({
        providerId: api.id,
        stream_key: event.id,
        name: event.title,
        category: event.sport,
        league: event.league,
        match_timestamp: event.startsAt,
        viewers: 0,
        team1: teams[0] ? { name: teams[0] } : null,
        team2: teams[1] ? { name: teams[1] } : null,
        live: event.live,
      });
    }
  }
  return streams;
}

/** The event a provider publishes under one id, when it is one of them. */
export async function providerMatchById(id: string): Promise<ProviderMatch | null> {
  if (!id) return null;
  const apis = await askedProviders();
  const boards = await Promise.all(
    apis.map(async (api) => {
      try {
        return await api.events();
      } catch {
        return [] as ProviderEvent[];
      }
    }),
  );

  for (const [index, api] of apis.entries()) {
    for (const event of boards[index] ?? []) {
      if (event.id === id) return { api, event };
    }
  }
  return null;
}

/** Everything the providers know, matched against a match of the app's board. */
export async function providerMatchesFor(
  title: string,
  teams: readonly [string, string],
): Promise<ProviderMatch[]> {
  const apis = await askedProviders();
  const boards = await Promise.all(
    apis.map(async (api) => {
      try {
        return await api.events();
      } catch {
        return [] as ProviderEvent[];
      }
    }),
  );

  const wanted: [string, string] = teams[0] && teams[1] ? [teams[0], teams[1]] : teamsOfTitle(title);
  const matches: ProviderMatch[] = [];

  for (const [index, api] of apis.entries()) {
    for (const event of boards[index] ?? []) {
      const eventTeams = event.teams.length === 2 && event.teams[0] && event.teams[1]
        ? event.teams
        : teamsOfTitle(event.title);
      if (sameEvent(wanted, eventTeams)) {
        matches.push({ api, event });
        break;
      }
    }
  }

  return matches;
}

/**
 * The providers that know a match.
 *
 * The match may be published by one of the provider APIs under its own id, or
 * by the app's own provider. Either way it is the same match, and the feeds
 * are looked up for the match - not for the board the row came from.
 *
 * Every provider board is read in parallel and matched by id or by the two
 * teams. All matches are returned together: STRMfree can name a game while
 * publishing an empty source list, and its backups must already be present
 * when that happens rather than arriving after an empty pool was returned.
 */
export async function providerMatchesForMatch(
  streamKey: string,
  title: string,
  teams: readonly [string, string],
): Promise<ProviderMatch[]> {
  const apis = await askedProviders();
  const wanted: [string, string] = teams[0] && teams[1] ? [teams[0], teams[1]] : teamsOfTitle(title);

  const work = apis.map(async (api): Promise<ProviderMatch | null> => {
    try {
      const events = await api.events();
      const own = events.find((event) => event.id === streamKey);
      if (own) return { api, event: own };
      const event = events.find((candidate) => {
        const eventTeams = candidate.teams.length === 2 && candidate.teams[0] && candidate.teams[1]
          ? candidate.teams
          : teamsOfTitle(candidate.title);
        return sameEvent(wanted, eventTeams);
      });
      return event ? { api, event } : null;
    } catch {
      return null;
    }
  });

  const matches = await Promise.all(work);
  return matches.filter((match): match is ProviderMatch => Boolean(match));
}

/**
 * The feeds the app can host itself.
 *
 * A provider that publishes only its own player gives the app a page and
 * nothing else. The app opens that page and takes the playlist out of it
 * (see lib/server/sources/providers/embed.ts), and the feed becomes one the
 * app hosts like any other: the media is fetched, kept on disk and published
 * by the app's own server.
 *
 * When the page cannot be opened, the feed stays what it was - the provider's
 * own player - because a match that plays is a match that plays.
 */
/**
 * Discovery must not outlast the clicked match's startup window. The resolver
 * keeps running after this short wait and shares its answer with the channel;
 * an unresolved page remains a usable door instead of becoming an empty pool.
 */
const EMBED_DISCOVERY_WAIT_MS = 8_000;

async function resolveEmbedForDiscovery(page: string, fresh: boolean): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waitMs = fresh ? 15_000 : EMBED_DISCOVERY_WAIT_MS;
  const answer = resolveEmbed(page, { fresh }).catch(() => null);
  try {
    return await Promise.race([
      answer,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), waitMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function hostableFeeds(
  feeds: readonly ProviderFeed[],
  options: { fresh?: boolean } = {},
): Promise<ProviderFeed[]> {
  const pages = new Set<string>();
  for (const feed of feeds) {
    if (feed.manifestUrl || !feed.playerUrl) continue;
    if (isEmbedPage(feed.playerUrl)) pages.add(feed.playerUrl);
  }
  if (pages.size === 0) return [...feeds];

  // The app on its own asks nobody but the carrier - not even a page.
  if (await strictMode()) return [...feeds];

  const resolved = new Map<string, string>();
  await Promise.all(
    [...pages].map(async (page) => {
      const url = await resolveEmbedForDiscovery(page, options.fresh === true);
      if (url) resolved.set(page, url);
    }),
  );
  if (resolved.size === 0) return [...feeds];

  return feeds.map((feed) => {
    if (feed.manifestUrl || !feed.playerUrl) return feed;
    const url = resolved.get(feed.playerUrl);
    if (!url) return feed;
    return {
      ...feed,
      manifestUrl: url,
      playerUrl: null,
      embedUrl: feed.playerUrl,
      referers: embedReferers(),
    };
  });
}

/** The feeds one provider has for a match. */
async function feedsOf(match: ProviderMatch): Promise<ProviderFeedCandidate[]> {
  let providerFeeds: ProviderFeed[] = [];
  try {
    providerFeeds = await hostableFeeds(await match.api.feeds(match.event));
  } catch (error) {
    providerFeeds = [];
    if (process.env.ARENA_MEDIA_DEBUG === '1') {
      console.log(
        `[sources] provider ${match.api.id} answered nothing: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
  const feeds: ProviderFeedCandidate[] = [];
  for (const feed of providerFeeds) {
    feeds.push({
      providerId: match.api.id,
      providerLabel: match.api.label,
      event: match.event,
      feed,
    });
  }
  return feeds;
}

/**
 * The feeds of a match, from every provider that has it.
 *
 * Every provider answers in parallel. STRMfree is preferred when it carries
 * the match; otherwise the first provider with a feed brings the match on.
 * The remaining answers are handed over as failover when they arrive.
 */
export interface ProviderFeedSets {
  /** The first provider(s) that answered, preferred STRMfree first. */
  readonly first: ProviderFeedCandidate[];
  /** Every other provider's feeds, resolving when all providers settle. */
  readonly remaining: Promise<ProviderFeedCandidate[]>;
}

export async function providerFeedSets(
  matches: readonly ProviderMatch[],
): Promise<ProviderFeedSets> {
  if (matches.length === 0) return { first: [], remaining: Promise.resolve([]) };

  const work = matches.map((match) => feedsOf(match));
  const firstAny = new Promise<ProviderFeedCandidate[]>((resolve) => {
    let waiting = work.length;
    for (const request of work) {
      void request.then((feeds) => {
        waiting -= 1;
        if (feeds.length > 0) resolve(feeds);
        else if (waiting === 0) resolve([]);
      });
    }
  });

  const preferred = work.filter((_request, index) => matches[index]?.api.id === 'strmfree');
  let firstFeeds: ProviderFeedCandidate[];
  if (preferred.length > 0) {
    // A preferred provider gets a short head start; if it has not answered
    // with a feed in time, the first real provider wins so a slow or empty
    // preferred board cannot hold up the match. Its late feeds still join as
    // failover below.
    let preferredFeeds: ProviderFeedCandidate[] | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const allPreferred = Promise.all(preferred).then((answers) => answers.flat()).catch(() => []);
    preferredFeeds = await Promise.race([
      allPreferred,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 2_500);
      }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
    firstFeeds = preferredFeeds && preferredFeeds.length > 0 ? preferredFeeds : await firstAny;
  } else {
    firstFeeds = await firstAny;
  }

  const feedKey = (entry: ProviderFeedCandidate) =>
    `${entry.providerId}|${entry.feed.manifestUrl ?? ''}|${entry.feed.playerUrl ?? ''}|${entry.feed.embedUrl ?? ''}|${entry.feed.title ?? ''}|${entry.feed.quality ?? ''}`;
  const seen = new Set(firstFeeds.map(feedKey));
  const remaining = Promise.all(
    work.map((request) =>
      request.then((feeds) => {
        const more: ProviderFeedCandidate[] = [];
        for (const entry of feeds) {
          const key = feedKey(entry);
          if (seen.has(key)) continue;
          seen.add(key);
          more.push(entry);
        }
        return more;
      }),
    ),
  ).then((groups) => groups.flat());

  return { first: firstFeeds, remaining };
}

export async function providerFeedsFor(
  matches: readonly ProviderMatch[],
  onMore?: (feeds: readonly ProviderFeedCandidate[]) => void,
): Promise<ProviderFeedCandidate[]> {
  const { first, remaining } = await providerFeedSets(matches);
  if (onMore) {
    void remaining.then((feeds) => {
      if (feeds.length > 0) onMore(feeds);
    });
  }
  return first;
}

export { sameEvent, teamsOfTitle };
export type { ProviderApi, ProviderEvent, ProviderFeed };

/**
 * A fresh address for a feed of a provider.
 *
 * The providers' addresses carry a token, and the token expires. When a feed
 * stops answering, the provider is asked for the match again and the feed is
 * taken from the new answer - the same way the app reads a new address from a
 * broadcaster instead of giving up on the game.
 *
 * A feed that came from a page is taken from that page: the page is the
 * feed's own identity, and the quality is only a name - two feeds of the
 * same match can carry the same one.
 */
export async function refreshProviderFeed(
  providerId: string,
  eventId: string,
  quality: string,
  embedUrl?: string,
  currentUrl?: string,
): Promise<string | null> {
  const api = (await askedProviders()).find((entry) => entry.id === providerId);
  if (!api || !eventId) return null;

  // A provider that can renew one feed directly does so without touching
  // its whole board. This keeps a token renewal fast even when the board or
  // other channels are slow to answer.
  if (api.refreshFeed) {
    try {
      const fresh = await api.refreshFeed(eventId, quality, embedUrl, currentUrl);
      if (fresh) return fresh;
    } catch {
      // Fall through to the full event lookup below.
    }
  }

  let events: ProviderEvent[] = [];
  try {
    events = await api.events();
  } catch {
    return null;
  }
  const event = events.find((entry) => entry.id === eventId);
  if (!event) return null;

  let feeds: ProviderFeed[] = [];
  try {
    // A fresh address: the one that stopped answering is the one the app
    // has, so the page is asked again rather than asked about.
    //
    // Only the page of the feed that stopped answering is asked again: a
    // provider that publishes a match in several qualities publishes a page
    // for each of them, and the app has no reason to open the others.
    const published = await api.feeds(event);
    const wanted = embedUrl
      ? published.filter(
          (feed) => feed.playerUrl === embedUrl || feed.embedUrl === embedUrl,
        )
      : [];
    feeds = await hostableFeeds(wanted.length > 0 ? wanted : published, { fresh: true });
  } catch {
    return null;
  }

  const withPlaylist = feeds.filter((feed) => Boolean(feed.manifestUrl));
  const fromPage = embedUrl
    ? withPlaylist.find(
        (feed) => feed.embedUrl === embedUrl || feed.playerUrl === embedUrl,
      )
    : undefined;
  let currentPath = '';
  if (currentUrl) {
    try {
      currentPath = new URL(currentUrl).pathname;
    } catch {
      // A malformed old address cannot identify a door; quality is the fallback.
    }
  }
  const fromSameDoor = currentPath
    ? withPlaylist.find((entry) => {
        try {
          return new URL(entry.manifestUrl ?? '').pathname === currentPath;
        } catch {
          return false;
        }
      })
    : undefined;
  const feed =
    fromPage ??
    fromSameDoor ??
    withPlaylist.find((entry) => entry.quality === quality) ??
    withPlaylist[0] ??
    null;
  return feed?.manifestUrl ?? null;
}
