// The provider's public API, read by the app's own server.
//
// The page used to call the provider's API itself: the fixture list, the
// categories, the per-match sources. The app is the provider now, and the
// page is part of the app — so the page asks this app, and this app asks the
// provider with its own connection pool, its own deadlines and its own cache.
//
// Nothing about the media changes here: the streams still come from the
// app's own server. This is the fixture list — the matches on the board.
//
// What crosses back is scrubbed: the provider's media doors (the embed
// pages) are rewritten to local placeholders before the answer is handed to
// the page. The page only ever counts feeds and reads their quality, so it
// has no use for the provider's addresses — and it should not have them.
//
// When the app is on its own (the "never contact a third party" setting), the
// provider is not asked at all: the board comes from the scoreboards the app
// reads itself, and the feeds come from the broadcaster's own pages.
//
// GET /api/provider/<path>

import { upstreamText } from '@/lib/server/upstream';
import { strictMode } from '@/lib/server/mode';
import { boardCategories, boardWindow, espnBoard, type EspnBoardGame } from '@/lib/server/board';
import { sameTeam } from '@/lib/espn';
import { providerMayMarkLive } from '@/lib/live-status';
import { sourceUrls } from '@/lib/sources';
import { splitTitle } from '@/lib/utils';
import { resolveMatchSources, type ResolvedSource } from '@/lib/server/sources/resolve';
import { providerBoardStreams, type ProviderBoardStream } from '@/lib/server/sources/providers';
import { feedCountOf, requestFeedCount } from '@/lib/server/sources/counts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TIMEOUT_MS = 10_000;
const PROVIDER_API = 'https://strmfree.st/api/v1';

/** The paths the app is allowed to ask for. A provider's own id may carry a colon. */
const ALLOWED = /^(streams|categories|sources\/[a-zA-Z0-9._:\-/]{1,160})$/;

/** How long an answer is reused. The board changes slowly; the client polls. */
const CACHE_TTL_MS = 4_000;
/**
 * The board and the categories are asked for by more than one caller.
 *
 * The page asks for the live list, the full list and the list of refused
 * feeds at the same time, and the shelf of sports asks for the categories.
 * Building any of them costs a read of every provider's board, so the answer
 * is kept for a while and the callers share it - a cold start that asks for
 * four things at once reads the providers once, not four times.
 */
const BOARD_TTL_MS = 10_000;
const BOARD_SOURCE_DEADLINE_MS = 12_000;
const CATEGORY_TTL_MS = 30_000;
const CACHE = new Map<string, { at: number; body: string }>();
const BOARD_PENDING = new Map<string, Promise<string | null>>();

/** One cold board build, shared by every window asking for the same board. */
function boardBody(category: string | null, search: string): Promise<string | null> {
  const key = `streams${search}`;
  const running = BOARD_PENDING.get(key);
  if (running) return running;
  const providerWork = providerBoardStreams();
  const scoreboardWork = espnBoard(category ? [category] : undefined);
  const work = mergeBoards(category, providerWork, scoreboardWork)
    .then(({ complete, ...merged }) => {
      const cached = CACHE.get(key);
      // A timed-out board must not replace a useful answer with an empty one.
      if (!complete && merged.streams.length === 0 && !cached) return null;
      const body = JSON.stringify(scrub(merged));
      if (complete || !cached) CACHE.set(key, { at: Date.now(), body });
      return body;
    })
    .catch(() => null);
  BOARD_PENDING.set(key, work);
  // The response has a deadline; the upstream reads do not. Keep the flight
  // shared until they really settle, then let the next poll use their caches.
  void Promise.allSettled([providerWork, scoreboardWork]).then(() => {
    if (BOARD_PENDING.get(key) === work) BOARD_PENDING.delete(key);
  });
  return work;
}

/** How long an answer of this path is reused. */
function cacheTtl(path: string): number {
  if (path === 'streams') return BOARD_TTL_MS;
  if (path === 'categories') return CATEGORY_TTL_MS;
  return CACHE_TTL_MS;
}

/** The provider's own hosts — nothing of theirs crosses back to the page. */
const PROVIDER_HOSTS = /^(?:[a-z0-9-]+\.)*(?:strmfree\.st|streamfree\.top)$/i;

/**
 * Rewrites the provider's media doors to local placeholders.
 *
 * The page reads the shape of a feed — how many there are, what quality,
 * whether one is on air — and never the address behind it. The address is
 * the app's business: it is where the app fetches the media from, and the app
 * hides it from the player.
 *
 * The provider's picture goes with it: the page does not show it, so it is
 * not sent. The team badges (ESPN's own images) are ordinary pictures and
 * stay where they are — they are not a server the player talks to.
 */
function scrub(value: unknown): unknown {
  if (typeof value === 'string') {
    if (!/^https?:\/\//i.test(value)) return value;
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return value;
    }
    if (!PROVIDER_HOSTS.test(url.hostname)) return value;
    if (!url.pathname.includes('/embed/')) return value;
    // The tail carries what the page actually reads: the quality and the
    // source number ("...1080p2"). The host is dropped.
    const tail = url.pathname.split('/').filter(Boolean).at(-1) ?? '';
    return `/provider-media/${tail}`;
  }
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      // The provider's own picture is not shown by the app - it is not sent.
      if (key === 'thumbnail_url') {
        out[key] = null;
        continue;
      }
      out[key] = scrub(entry);
    }
    return out;
  }
  return value;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ path?: string[] }> },
) {
  const { path: parts } = await context.params;
  const path = (parts ?? []).join('/');
  if (!ALLOWED.test(path)) {
    return Response.json({ error: 'unsupported provider path' }, { status: 400 });
  }
  // The query string is part of the question (the board is filtered by
  // category), so it travels on.
  const search = new URL(request.url).search;

  // The app on its own: the provider is not contacted at all. The board is
  // the app's own, and the feeds come from the broadcaster's own pages.
  if (await strictMode()) {
    return ownAnswer(path, search);
  }

  const cached = CACHE.get(path + search);
  if (cached && Date.now() - cached.at < cacheTtl(path)) {
    return json(cached.body);
  }

  // The board: every provider API the app knows, and the app's own board.
  //
  // The board is built here rather than copied from one provider: the
  // providers know leagues the scoreboards do not carry (and the other way
  // round), and a board that empties because one provider is down is worse
  // than a board with one service fewer.
  if (path === 'streams') {
    const category = new URLSearchParams(search).get('category');
    // A stale board is more useful than a loading screen while the upstreams
    // are slow. Refresh it in the background; cold callers share one build.
    if (cached) {
      void boardBody(category, search);
      return json(cached.body);
    }
    const body = await boardBody(category, search);
    if (body) return json(body);
    return Response.json({ error: 'the match board is still loading' }, { status: 503 });
  }

  // The categories: the app's own, and the ones the providers publish.
  //
  // One of each: the providers spell the categories their own way ("Soccer",
  // "Ice Hockey"), and two tabs with the same name on them are one tab too
  // many.
  if (path === 'categories') {
    const published = await providerCategories();
    const names = new Map<string, string>();
    for (const category of [...boardCategories(), ...published]) {
      const key = canonicalCategory(category);
      if (!key || NOT_A_SPORT.has(key) || names.has(key)) continue;
      // The name that goes out is the app's own word for the sport - the same
      // word the rows carry. A tab whose id the rows do not have is a tab
      // that shows nothing, and the same sport under two ids is two tabs.
      names.set(key, key);
    }
    const body = JSON.stringify({ categories: [...names.values()] });
    CACHE.set(path + search, { at: Date.now(), body });
    return json(body);
  }

  try {
    const response = await upstreamText(`${PROVIDER_API}/${path}${search}`, {
      headers: { accept: 'application/json' },
      timeoutMs: TIMEOUT_MS,
    });
    const answered = response.status >= 200 && response.status < 300;
    let payload: unknown = null;
    if (answered) {
      try {
        payload = JSON.parse(response.body);
      } catch {
        payload = null;
      }
    }

    // The feeds of a match: the provider's own list and the feeds the app
    // found itself, so the page counts every feed there is.
    //
    // The provider is not the last word here: it has never heard of the games
    // the app found by itself, so its answer for those is nothing at all -
    // and the app's own feeds are the answer then. A match nobody can serve
    // has no feeds, and that is an answer too.
    if (path.startsWith('sources/')) {
      const key = path.slice('sources/'.length);
      const own = await ownSources(key);
      const providerPayload = (payload ?? {}) as { sources?: unknown; live_sources?: unknown };
      const names = ownQualities(key, providerPayload.sources, providerPayload.live_sources, own);
      const body = JSON.stringify({
        stream_key: key,
        sources: names.sources,
        live_sources: names.live,
      });
      CACHE.set(path + search, { at: Date.now(), body });
      return json(body);
    }

    if (!answered || payload === null) {
      // The provider did not answer. The app's own board still does - the
      // fixtures of the day do not depend on one service, and a board that
      // empties because a provider is down is worse than a board with one
      // service fewer.
      return Response.json({ error: `the provider responded ${response.status}` }, { status: 502 });
    }

    const body = JSON.stringify(scrub(payload));
    CACHE.set(path + search, { at: Date.now(), body });
    if (CACHE.size > 64) {
      const cutoff = Date.now() - CATEGORY_TTL_MS * 10;
      for (const [key, entry] of CACHE) {
        if (entry.at < cutoff) CACHE.delete(key);
      }
    }
    return json(body);
  } catch {
    // The provider could not be reached at all. The app's own board answers
    // instead, so the day is still on the screen.
    if (path === 'streams') {
      const own = await ownAnswer(path, search);
      if (own.status === 200) return own;
    }
    return Response.json({ error: 'the provider could not be reached' }, { status: 504 });
  }
}

function json(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

/* ------------------------------------------------------------------ */
/* The two boards, put together                                        */
/* ------------------------------------------------------------------ */

/** One match of the provider's board, as the provider prints it. */
interface ProviderStream {
  readonly stream_key?: string;
  readonly name?: string;
  readonly category?: string;
  readonly league?: string;
  /** Unix seconds. */
  readonly match_timestamp?: number;
  readonly viewers?: number;
  readonly thumbnail_url?: string | null;
  readonly team1?: { readonly name?: string; readonly logo?: string | null } | null;
  readonly team2?: { readonly name?: string; readonly logo?: string | null } | null;
  readonly sources?: unknown;
  readonly live_sources?: unknown;
  /**
   * How many feeds the app found for this match.
   *
   * The number is missing while the app is still looking - a live match
   * never claims to have no feeds before the app has looked.
   */
  readonly feed_count?: number;
  /** True when one of those feeds is served in 720p or better. */
  readonly feed_hd?: boolean;
}

function isProviderStream(value: unknown): value is ProviderStream {
  return Boolean(value && typeof value === 'object');
}

/** The matches of a board, whatever shape the board arrives in. */
function streamsOf(payload: unknown): ProviderStream[] | null {
  if (Array.isArray(payload)) {
    const streams = payload.filter(isProviderStream);
    return streams.length > 0 ? streams : null;
  }
  if (payload && typeof payload === 'object') {
    const streams = (payload as { streams?: unknown }).streams;
    if (Array.isArray(streams)) {
      const list = streams.filter(isProviderStream);
      return list.length > 0 ? list : null;
    }
  }
  return null;
}

/** The teams of a match of the provider's board. */
function teamsOfStream(stream: ProviderStream): [string, string] {
  const first = stream.team1?.name ?? '';
  const second = stream.team2?.name ?? '';
  if (first && second) return [first, second];
  // The provider names the teams in the title when it does not structure them.
  const { home, away } = splitTitle(stream.name ?? '');
  return [home, away === 'TBD' ? '' : away];
}

/** The teams of a game of the app's own board. */
function teamsOfGame(game: EspnBoardGame): [string, string] {
  return [game.home?.name ?? '', game.away?.name ?? ''];
}

/**
 * Are these two the same match?
 *
 * The provider and the scoreboard do not agree on which side is the home team
 * for a good many games, so both orders are tried.
 */
function sameMatch(first: [string, string], second: [string, string]): boolean {
  const [a, b] = first;
  const [c, d] = second;
  if (!a || !b || !c || !d) return false;
  const straight = sameTeam(a, c) && sameTeam(b, d);
  const crossed = sameTeam(a, d) && sameTeam(b, c);
  return straight || crossed;
}

/** The name a game is shown under. */
function gameName(game: EspnBoardGame): string {
  const home = game.home?.name ?? '';
  const away = game.away?.name ?? '';
  if (home && away) return `${home} vs ${away}`;
  return game.title;
}

/** A game of the app's own board, in the shape the page reads. */
function ownStream(game: EspnBoardGame, providerLive = false): ProviderStream {
  const count = feedCountOf(game.id);
  return {
    stream_key: game.id,
    name: gameName(game),
    // The app's own word for the sport, like every other row: the scoreboard
    // says "football" where the tab says "american-football", and a row under
    // a name the shelf does not have is a game nobody can find.
    category: canonicalCategory(game.category),
    league: game.league,
    // The page works in milliseconds; the wire shape is in seconds.
    match_timestamp: Math.floor(game.date / 1000),
    viewers: 0,
    // The picture's address stays in the app's server: the page only needs
    // to know that there is one.
    thumbnail_url: null,
    team1: game.home ? { name: game.home.name, logo: game.home.logo } : null,
    team2: game.away ? { name: game.away.name, logo: game.away.logo } : null,
    // The feeds of a match are found when the match is opened - the app
    // does not walk every game of the day to find out what it could play.
    sources: [],
    // A game that is on is live: that is what the live board is made of. A
    // provider often knows a game has started before the scoreboard does, so
    // what it says about the game is kept as well.
    live_sources: game.state === 'in' || providerLive ? ['live'] : [],
    feed_count: count?.known ? count.count : undefined,
    feed_hd: count?.known ? count.hd : undefined,
  };
}

/**
 * One match of a provider's board, in the shape the page reads.
 *
 * The feeds of a provider's match are found when the match is opened - the
 * app does not walk every game of the day to find out what it could play.
 */
function providerStreamOf(stream: ProviderBoardStream): ProviderStream {
  const count = feedCountOf(stream.stream_key);
  return {
    stream_key: stream.stream_key,
    name: stream.name,
    // The app's own word for the sport: the providers name it their own way,
    // and the page's tabs are the app's.
    category: canonicalCategory(stream.category ?? ''),
    league: stream.league,
    match_timestamp: stream.match_timestamp,
    viewers: stream.viewers,
    thumbnail_url: null,
    team1: stream.team1,
    team2: stream.team2,
    sources: [],
    // A match that is on is live: that is what the live board is made of.
    live_sources: stream.live ? ['live'] : [],
    feed_count: count?.known ? count.count : undefined,
    feed_hd: count?.known ? count.hd : undefined,
  };
}

/**
 * The categories that are not sports.
 *
 * The providers publish television channels beside the matches: news and
 * cartoons, on a channel that runs all day. They are not matches, and this
 * is a board of matches - a news loop is not the game the user came for.
 */
const NOT_A_SPORT = new Set(['tv']);

/**
 * The app's own word for a category.
 *
 * The providers name the sports their own way, and the app has an alias for
 * some of them: the same sport under two names is two tabs on the page, and a
 * game under the wrong tab is a game nobody finds.
 */
const CATEGORY_ALIASES: Record<string, string> = {
  football: 'american-football',
  fight: 'combat',
  'motor-sports': 'racing',
  'ice hockey': 'hockey',
};

/** The app's own name for a category, whatever the provider calls it. */
function canonicalCategory(category: string): string {
  const text = category.trim().toLowerCase();
  return CATEGORY_ALIASES[text] ?? text;
}

/** The categories the providers publish. */
async function providerCategories(): Promise<string[]> {
  try {
    const streams = await providerBoardStreams();
    const names = streams
      .map((stream) => stream.category)
      .filter((category): category is string => Boolean(category))
      .map((category) => canonicalCategory(category))
      .filter((category) => category && !NOT_A_SPORT.has(category));
    return [...new Set(names)];
  } catch {
    return [];
  }
}

/**
 * The board of every provider and the board of the app, together.
 *
 * One row per match. The same game is published by several boards - the
 * app's own (the scoreboards it reads itself) and the providers' - and they
 * are one match: three rows for one game is three chances to open the wrong
 * one, and the wrong one is often the provider whose door is shut today.
 *
 * The app's own row is the one that is kept when the app's own board knows
 * the game. Its names are the real ones, its key is the app's own, and the
 * feeds of a match are looked up by the names of its teams - so every
 * provider is asked for the game, not only the one the row came from. A
 * provider's row is kept for a game the app's own board does not know: a
 * league the scoreboards do not carry is still a game worth showing.
 *
 * The category is the one the page asked for: the app's own games are read
 * for that category, and the providers' matches are filtered the same way.
 */

/**
 * How far apart two kick-off times may be and still be the same match when
 * the two rows come from two different boards.
 *
 * The boards date the same game in their own way: one writes the day the
 * game is played in its own time zone, the other writes the day it starts in
 * the one the user is in. A game that starts at one in the morning is
 * yesterday's game on one board and today's on the other - and the two rows
 * then look like two matches, so the user is given a second row for a game
 * that is already on the board, and the row they click first is often the one
 * whose provider has nothing.
 *
 * A day and a half is the window. Two games of the same two teams more than
 * a day and a half apart are two games, and both are shown.
 */
const SAME_MATCH_WINDOW_ACROSS_BOARDS_SECONDS = 36 * 60 * 60;

/**
 * Which of two rows of the same game is the one to show?
 *
 * The row that is on air wins: it is the game the user came for, and the
 * provider that knows it has started is the one whose feed is worth reading.
 * When neither or both are on air, the one that starts soonest wins - the
 * board is read as "what is on now, and what is next".
 */
function betterRow(first: ProviderStream, second: ProviderStream): boolean {
  const firstLive = liveOf(first);
  const secondLive = liveOf(second);
  if (firstLive !== secondLive) return firstLive;
  const firstTime = first.match_timestamp ?? 0;
  const secondTime = second.match_timestamp ?? 0;
  const now = Math.floor(Date.now() / 1000);
  // On air: the game that started last is the one being watched.
  if (firstLive) return firstTime >= secondTime;
  // Not on air: the game that starts next is the one worth showing.
  return Math.abs(firstTime - now) <= Math.abs(secondTime - now);
}

/**
 * The game of the app's own board that a provider's row is, when it is one.
 *
 * The rows are matched on the names of the teams, and the time is only there
 * to pick between two games of the same two teams - the board carries a week
 * of games, and the same two teams can be on it twice.
 *
 * The time is compared with a wide window on purpose: the boards date the
 * same game in their own way, and a provider that writes the day the game is
 * played in its own time zone is a day out from the scoreboard's. A row
 * that is a day out is still the same game - and showing it as a second
 * match is how the user ends up with two rows for one game and clicks the
 * one whose provider has nothing.
 */
function gameOfRow(
  stream: ProviderStream,
  games: readonly EspnBoardGame[],
): EspnBoardGame | null {
  const teams = teamsOfStream(stream);
  const time = stream.match_timestamp;
  let best: { game: EspnBoardGame; distance: number } | null = null;
  for (const game of games) {
    if (!sameMatch(teams, teamsOfGame(game))) continue;
    const gameTime = Math.floor(game.date / 1000);
    const distance = time ? Math.abs(time - gameTime) : 0;
    if (!best || distance < best.distance) best = { game, distance };
  }
  if (!best) return null;
  if (time && best.distance > SAME_MATCH_WINDOW_ACROSS_BOARDS_SECONDS) return null;
  return best.game;
}

/**
 * Are two provider rows the same match, when they come from two boards?
 *
 * The boards date the same game in their own way, so the two rows of one
 * game can be a day apart. Two rows of the same two teams that are less than
 * a day and a half apart are one match - the app shows the better of the
 * two, and the feeds of both are behind the one row.
 */
function sameRowAcrossBoards(first: ProviderStream, second: ProviderStream): boolean {
  if (!sameMatch(teamsOfStream(first), teamsOfStream(second))) return false;
  const firstTime = first.match_timestamp;
  const secondTime = second.match_timestamp;
  if (!firstTime || !secondTime) return true;
  return (
    Math.abs(firstTime - secondTime) <= SAME_MATCH_WINDOW_ACROSS_BOARDS_SECONDS
  );
}

/** Is a row on air? */
function liveOf(stream: ProviderStream): boolean {
  return sourceUrls(stream.live_sources).length > 0;
}

interface BoardSourceAnswer<T> {
  readonly value: T;
  /** False when the source failed or is still working past the response deadline. */
  readonly complete: boolean;
}

/** A source gets a bounded share of the board's time, not the whole request. */
async function withinBoardDeadline<T>(work: Promise<T>, fallback: T): Promise<BoardSourceAnswer<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const answered = work.then(
    (value) => ({ value, complete: true }),
    () => ({ value: fallback, complete: false }),
  );
  try {
    return await Promise.race([
      answered,
      new Promise<BoardSourceAnswer<T>>((resolve) => {
        timer = setTimeout(() => resolve({ value: fallback, complete: false }), BOARD_SOURCE_DEADLINE_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function mergeBoards(
  category: string | null | undefined,
  providerWork: Promise<ProviderBoardStream[]>,
  scoreboardWork: Promise<EspnBoardGame[]>,
): Promise<{ count: number; streams: ProviderStream[]; complete: boolean }> {
  // These boards are independent. Reading them together keeps a slow mirror
  // and a slow scoreboard from adding their whole waits to every cold start.
  const [providerBoard, scoreboard] = await Promise.all([
    withinBoardDeadline(providerWork, []),
    withinBoardDeadline(scoreboardWork, []),
  ]);
  let providerRows: { providerId: string; stream: ProviderStream }[] = providerBoard.value.map((row) => ({
    providerId: row.providerId,
    stream: providerStreamOf(row),
  }));

  if (category) {
    const wanted = canonicalCategory(category);
    providerRows = providerRows.filter(
      (row) => canonicalCategory(row.stream.category ?? '') === wanted,
    );
  }

  // Television is not a sport: a channel that runs all day is not a match,
  // and a news loop is not the game the user came for.
  providerRows = providerRows.filter(
    (row) => !NOT_A_SPORT.has((row.stream.category ?? '').trim().toLowerCase()),
  );

  const games = boardWindow(scoreboard.value);

  // The app's own rows, and what the providers said about each of them.
  const ownRows = new Map<string, { game: EspnBoardGame; live: boolean }>();
  for (const game of games) ownRows.set(game.id, { game, live: false });

  // The providers' rows for games the app's own board does not know.
  const providerOnly: ProviderStream[] = [];

  for (const row of providerRows) {
    const game = gameOfRow(row.stream, games);
    if (game) {
      // The app's own board knows this match: its row is the one that is
      // shown. A provider can notice a start before the scoreboard does, but
      // it cannot move a future-dated ESPN fixture into the live rail.
      const entry = ownRows.get(game.id);
      if (entry && providerMayMarkLive(game)) entry.live = entry.live || liveOf(row.stream);
      continue;
    }
    // A game the scoreboards do not carry: one row for it as well, even when
    // two providers publish it. The boards date the same game in their own
    // way, so the two rows can be a day apart - and the row that is on air
    // is the one that is shown.
    const kept = providerOnly.findIndex((other) => sameRowAcrossBoards(other, row.stream));
    if (kept >= 0) {
      const other = providerOnly[kept];
      if (other && betterRow(row.stream, other)) providerOnly[kept] = row.stream;
      continue;
    }
    providerOnly.push(row.stream);
  }

  const streams: ProviderStream[] = [
    ...providerOnly,
    ...[...ownRows.values()].map((entry) => ownStream(entry.game, entry.live)),
  ];

  // On air first, and the game that started last on top of them: the board
  // is read as "what is on now, and what is next".
  streams.sort((a, b) => {
    const aLive = liveOf(a);
    const bLive = liveOf(b);
    if (aLive !== bLive) return aLive ? -1 : 1;
    const aTime = a.match_timestamp ?? 0;
    const bTime = b.match_timestamp ?? 0;
    return aLive ? bTime - aTime : aTime - bTime;
  });

  /*
   * The number of feeds of every match that is on.
   *
   * The providers are asked what they publish for these matches, in the
   * background and one match at a time - the board does not wait for it and
   * the matches do not queue up in the browser. The number turns up in the
   * next answer of the board, and the card says "looking" until it does.
   */
  for (const row of streams) {
    if (!liveOf(row)) continue;
    const key = row.stream_key;
    if (!key) continue;
    requestFeedCount(key);
  }

  return {
    count: streams.length,
    streams,
    complete: providerBoard.complete && scoreboard.complete,
  };
}

/* ------------------------------------------------------------------ */
/* The feeds the app found itself                                      */
/* ------------------------------------------------------------------ */

/**
 * The feeds of a match the app found itself.
 *
 * These are the broadcaster's own pages and the free channels of the network
 * that carries the game. Every one of them was measured before it got here,
 * so everything in this list actually plays.
 */
async function ownSources(key: string): Promise<ResolvedSource[]> {
  try {
    const resolution = await resolveMatchSources(key);
    return [...resolution.sources];
  } catch {
    return [];
  }
}

/**
 * The name the provider gives one of its feeds.
 *
 * The provider names a feed by the quality it is served in, and numbers it
 * when there is more than one feed at that quality ("1080p", "1080p2"). The
 * page counts the feeds and asks whether one of them is in HD - that is all
 * it needs to know about them.
 */
function feedName(url: string, streamKey: string): string {
  const segment = url.split('/').pop() ?? '';
  if (streamKey && segment.startsWith(streamKey)) {
    const tail = segment.slice(streamKey.length);
    if (tail) return tail;
  }
  const match = segment.match(/(\d{3,4}p\d*)$/i);
  return match?.[1]?.toLowerCase() ?? '';
}

/**
 * The feeds of a match, by the names the page knows them by.
 *
 * The provider's own feeds come first, then the ones the app found: both
 * lists are named the same way, so the page can count them together and read
 * the quality of each. The app's own feeds are live by the time they get
 * here - they were measured, and only a feed with media is offered.
 */
function ownQualities(
  streamKey: string,
  providerSources: unknown,
  providerLiveSources: unknown,
  own: readonly ResolvedSource[],
): { sources: string[]; live: string[] } {
  const sources: string[] = [];
  const live: string[] = [];
  const used = new Set<string>();

  const add = (name: string, isLive: boolean): void => {
    if (!name) return;
    if (!used.has(name)) {
      used.add(name);
      sources.push(name);
    }
    if (isLive && !live.includes(name)) live.push(name);
  };

  for (const url of sourceUrls(providerSources)) {
    add(feedName(url, streamKey), false);
  }
  for (const url of sourceUrls(providerLiveSources)) {
    add(feedName(url, streamKey), true);
  }

  for (const source of own) {
    const quality = source.quality || 'auto';
    let name = quality;
    let number = 1;
    while (used.has(name)) {
      number += 1;
      name = `${quality}${number}`;
    }
    used.add(name);
    sources.push(name);
    // A feed that has not answered yet is not on air: the provider may not
    // have switched the match on. It is a feed of the match all the same -
    // the app is reading it - but it is not live yet.
    if (!source.unmeasured) live.push(name);
  }

  return { sources, live };
}

/* ------------------------------------------------------------------ */
/* The app's own board                                                 */
/* ------------------------------------------------------------------ */

/**
 * The answer the app gives when it is on its own.
 *
 * The shape is the one the page already reads - the page does not have to
 * know where the list came from. What is inside is the app's own: the games
 * come from the scoreboards the app reads itself, and the feeds of a match
 * come from the broadcaster's own pages.
 */
async function ownAnswer(path: string, search: string): Promise<Response> {
  if (path === 'categories') {
    // The app's own sports, in the app's own words: the list holds the old
    // names of some of them for the old links, and two names for one sport is
    // two tabs on the shelf.
    const names = new Set<string>();
    for (const category of boardCategories()) {
      const key = canonicalCategory(category);
      if (key && !NOT_A_SPORT.has(key)) names.add(key);
    }
    return json(JSON.stringify({ categories: [...names] }));
  }

  if (path === 'streams') {
    const category = new URLSearchParams(search).get('category');
    const games = boardWindow(await espnBoard(category ? [category] : undefined));
    const streams = games.map((game) => ownStream(game));
    return json(JSON.stringify({ count: streams.length, streams }));
  }

  if (path.startsWith('sources/')) {
    const key = path.slice('sources/'.length);
    const own = await ownSources(key);
    // The feeds are named by their quality, the same way the app names the
    // feeds of a match anywhere else: "1080p", "720p", ...
    const ids: string[] = [];
    const counts = new Map<string, number>();
    for (const source of own) {
      const seen = counts.get(source.quality) ?? 0;
      counts.set(source.quality, seen + 1);
      ids.push(seen === 0 ? source.quality : `${source.quality}${seen + 1}`);
    }
    return json(JSON.stringify({ stream_key: key, sources: ids, live_sources: ids }));
  }

  return Response.json({ error: 'unsupported provider path' }, { status: 400 });
}
