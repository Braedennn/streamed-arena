import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { keepPreviousData, useQueries, useQuery } from '@tanstack/react-query';
import { matchesApi, sportsApi } from '@/lib/api';
import {
  espnDateParam,
  espnScoreboard,
  espnSummary,
  fixtureTeamNames,
  leaguesForSport,
  matchEvent,
  sameTeam,
  type GameStats,
  type Scoreboard,
} from '@/lib/espn';
import { countdownParts, deriveStatus, type CountdownParts } from '@/lib/utils';
import { favoriteRank, pinFavoritesFirst, useFavorites } from '@/lib/favorites';
import { readPersonalSources, type PersonalSources } from '@/lib/personal-sources';
import type { ApiMatch, Fixture, Sport } from '@/lib/types';

export const LIVE_POLL_MS = 15_000;
export const FIXTURE_POLL_MS = 30_000;

export const queryKeys = {
  sports: ['sports'] as const,
  live: ['matches', 'live'] as const,
  all: ['matches', 'all'] as const,
  today: ['matches', 'today'] as const,
  refused: ['matches', 'refused'] as const,
  personalSources: ['media', 'sources'] as const,
  streams: (source: string, id: string) => ['streams', source, id] as const,
};

const tickValues = new Map<number, number>();
const tickListeners = new Map<number, Set<() => void>>();
const tickTimers = new Map<number, ReturnType<typeof setInterval>>();

function readTick(intervalMs: number): number {
  const cached = tickValues.get(intervalMs);
  if (cached !== undefined) return cached;
  const value = Date.now();
  tickValues.set(intervalMs, value);
  return value;
}

function subscribeTick(intervalMs: number, listener: () => void): () => void {
  // Some views derive their timestamp from query updates only. They must not
  // re-render a playing video's page merely because a wall clock advanced.
  if (intervalMs <= 0) return () => undefined;
  let listeners = tickListeners.get(intervalMs);
  if (!listeners) {
    listeners = new Set();
    tickListeners.set(intervalMs, listeners);
    tickTimers.set(
      intervalMs,
      setInterval(() => {
        tickValues.set(intervalMs, Date.now());
        tickListeners.get(intervalMs)?.forEach((entry) => entry());
      }, intervalMs),
    );
  }
  listeners.add(listener);

  return () => {
    const current = tickListeners.get(intervalMs);
    if (!current) return;
    current.delete(listener);
    if (current.size > 0) return;
    const timer = tickTimers.get(intervalMs);
    if (timer) clearInterval(timer);
    tickTimers.delete(intervalMs);
    tickListeners.delete(intervalMs);
  };
}

export function useNow(intervalMs = 1000): number {
  const subscribe = useCallback((listener: () => void) => subscribeTick(intervalMs, listener), [intervalMs]);
  const snapshot = useCallback(() => readTick(intervalMs), [intervalMs]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

// Countdowns more than an hour out only show hours + minutes, so they ride the
// shared 30 s clock; the 1 s clock is only subscribed inside the final hour.
// Keeps a schedule page with hundreds of cards from re-rendering every second.
export function useCountdown(target: number | null | undefined): CountdownParts {
  const coarse = useNow(30_000);
  const precise = target != null && target - coarse < 3_600_000 && target - coarse > -30_000;
  const fine = useNow(precise ? 1000 : 30_000);
  const now = precise ? fine : coarse;
  return useMemo(() => countdownParts(target ?? now, now), [target, now]);
}

export function useDebouncedValue<T>(value: T, delayMs = 250): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}

export function useSportsQuery() {
  return useQuery({
    queryKey: queryKeys.sports,
    queryFn: sportsApi.all,
    staleTime: 1000 * 60 * 30,
    refetchOnWindowFocus: false,
    retry: 1,
  });
}

export function useLiveMatchesQuery() {
  return useQuery({
    queryKey: queryKeys.live,
    queryFn: matchesApi.live,
    refetchInterval: LIVE_POLL_MS,
    staleTime: 5_000,
    placeholderData: keepPreviousData,
    retry: 2,
  });
}

export function useAllMatchesQuery() {
  return useQuery({
    queryKey: queryKeys.all,
    queryFn: matchesApi.all,
    refetchInterval: FIXTURE_POLL_MS,
    staleTime: 10_000,
    placeholderData: keepPreviousData,
    retry: 2,
  });
}

/**
 * The feeds the arena does not carry.
 *
 * A feed the provider labels with a blocked broadcaster, and a feed for a
 * game ESPN offers as SkyCast - the college football alternate with the
 * picture and the crowd but no announcers. They are left out of the board so
 * they never reach the player.
 */
export function useRefusedKeysQuery() {
  return useQuery({
    queryKey: queryKeys.refused,
    queryFn: async () => {
      const response = await fetch('/api/refused', { cache: 'no-store' });
      if (!response.ok) return [] as string[];
      const payload = (await response.json()) as { keys?: string[] };
      return payload.keys ?? [];
    },
    // The list changes when the provider's board changes, not every second.
    staleTime: 5 * 60_000,
    refetchInterval: 10 * 60_000,
    retry: 1,
  });
}

function toFixture(match: ApiMatch, isLive: boolean, now: number): Fixture {
  return {
    ...match,
    status: deriveStatus(match.date, isLive, now),
    home: match.teams?.home ?? null,
    away: match.teams?.away ?? null,
  };
}

/**
 * How far apart two kick-off times may be and still be the same match.
 *
 * The boards date the same game in their own way: one writes the day the
 * game is played in its own time zone, the other writes the day it starts in
 * the one the user is in. A game that starts at one in the morning is
 * yesterday's game on one board and today's on the other - and the two rows
 * then look like two matches.
 */
const SAME_MATCH_WINDOW_MS = 36 * 60 * 60 * 1000;

/**
 * Are these two rows the same match?
 *
 * The rows are matched on the names of the teams and on the time: the same
 * two teams, a day and a half apart at most, are one game - published by two
 * boards, seen under two ids. One row for one game is the rule: two rows are
 * two chances to open the wrong one, and the wrong one is often the board
 * whose door is shut today.
 */
function sameMatch(first: ApiMatch, second: ApiMatch): boolean {
  // The time first: it is one number, and two games a week apart are two
  // games however much their names look alike.
  if (Math.abs(first.date - second.date) > SAME_MATCH_WINDOW_MS) return false;
  const firstHome = first.teams?.home?.name ?? '';
  const firstAway = first.teams?.away?.name ?? '';
  const secondHome = second.teams?.home?.name ?? '';
  const secondAway = second.teams?.away?.name ?? '';
  if (!firstHome || !firstAway || !secondHome || !secondAway) return false;
  const straight = sameTeam(firstHome, secondHome) && sameTeam(firstAway, secondAway);
  const crossed = sameTeam(firstHome, secondAway) && sameTeam(firstAway, secondHome);
  return straight || crossed;
}

export interface FixturesState {
  readonly liveFixtures: readonly Fixture[];
  readonly inPlayFixtures: readonly Fixture[];
  readonly upcomingFixtures: readonly Fixture[];
  readonly allFixtures: readonly Fixture[];
  readonly featured: Fixture | null;
  readonly nextKickoff: Fixture | null;
  readonly liveIds: ReadonlySet<string>;
  readonly isLoading: boolean;
  /** Both feeds have answered at least once — safe to treat a missing id as gone. */
  readonly isReady: boolean;
  readonly isFetching: boolean;
  readonly isError: boolean;
  readonly refetch: () => void;
}

export function useFixtures(onlyFixtureId?: string): FixturesState {
  const liveQuery = useLiveMatchesQuery();
  const allQuery = useAllMatchesQuery();
  const refusedQuery = useRefusedKeysQuery();
  const clock = useNow(onlyFixtureId ? 0 : 30_000);
  const now = useMemo(
    () => (onlyFixtureId ? Date.now() : clock),
    [onlyFixtureId, clock, liveQuery.dataUpdatedAt, allQuery.dataUpdatedAt],
  );
  const { favorites } = useFavorites();

  // The feeds the arena does not carry are left out of every board.
  const refused = useMemo(() => new Set(refusedQuery.data ?? []), [refusedQuery.data]);
  const kept = useMemo(
    () => (matches: readonly ApiMatch[] | undefined) =>
      (matches ?? []).filter((match) => !refused.has(match.id)),
    [refused],
  );

  const liveIds = useMemo(
    () => new Set(kept(liveQuery.data).map((match) => match.id)),
    [liveQuery.data, kept],
  );

  const liveFixtures = useMemo(() => {
    const pinned = pinFavoritesFirst(
      kept(liveQuery.data).map((match) => toFixture(match, true, now)),
      favorites,
      now,
    );
    if (!onlyFixtureId) return pinned;
    // Only four "Also live" cards are rendered. Keep those and the selected
    // fixture instead of rebuilding and merging every other live match.
    const visible = new Set([onlyFixtureId]);
    for (const fixture of pinned) {
      if (fixture.id === onlyFixtureId) continue;
      visible.add(fixture.id);
      if (visible.size >= 5) break;
    }
    return pinned.filter((fixture) => visible.has(fixture.id));
  }, [liveQuery.data, now, favorites, kept, onlyFixtureId]);

  // A watch page needs one non-live fixture. Merging several hundred unrelated
  // rows here used to block its renderer for seconds on every board refresh.
  const boardMatches = useMemo(() => {
    const matches = kept(allQuery.data);
    return onlyFixtureId ? matches.filter((match) => match.id === onlyFixtureId) : matches;
  }, [allQuery.data, kept, onlyFixtureId]);

  const allFixtures = useMemo(() => {
    const seen = new Set<string>();
    const merged: Fixture[] = [];
    const add = (match: ApiMatch, isLive: boolean): void => {
      if (seen.has(match.id)) return;
      // One row per match: the same game published by two boards is one
      // game, and two rows for it are two chances to open the wrong one.
      if (merged.some((fixture) => sameMatch(fixture, match))) return;
      seen.add(match.id);
      merged.push(toFixture(match, isLive, now));
    };
    const liveMatches = onlyFixtureId ? liveFixtures : kept(liveQuery.data);
    for (const match of liveMatches) add(match, true);
    for (const match of boardMatches) add(match, false);
    return merged;
  }, [liveQuery.data, liveFixtures, boardMatches, now, kept, onlyFixtureId]);

  // Favorited teams pin to the top of every board while their fixture is on
  // or starting soon; ended favorites keep their usual place. The base sort
  // stays intact inside each rank.
  const upcomingFixtures = useMemo(
    () =>
      allFixtures
        .filter((fixture) => fixture.status === 'upcoming')
        .sort(
          (a, b) => favoriteRank(a, favorites, now) - favoriteRank(b, favorites, now) || a.date - b.date,
        ),
    [allFixtures, favorites, now],
  );

  const inPlayFixtures = useMemo(
    () =>
      allFixtures
        .filter(
          (fixture) =>
            fixture.status === 'in-play' && !liveIds.has(fixture.id),
        )
        .sort(
          (a, b) => favoriteRank(a, favorites, now) - favoriteRank(b, favorites, now) || b.date - a.date,
        ),
    [allFixtures, favorites, liveIds, now],
  );

  const featured = useMemo(() => {
    const pool = liveFixtures.length > 0 ? liveFixtures : upcomingFixtures;
    if (pool.length === 0) return null;
    // A favorite's on/soon fixture claims the hero spotlight.
    const favoritePick = pool.find((fixture) => favoriteRank(fixture, favorites, now) === 0);
    const withPoster = pool.filter((fixture) => Boolean(fixture.hasPoster));
    const source = favoritePick ? [favoritePick] : withPoster.length > 0 ? withPoster : pool;
    return [...source].sort((a, b) => Number(b.popular ?? false) - Number(a.popular ?? false))[0] ?? null;
  }, [liveFixtures, upcomingFixtures, favorites, now]);

  const nextKickoff = useMemo(
    () => upcomingFixtures.find((fixture) => fixture.status === 'upcoming') ?? null,
    [upcomingFixtures],
  );

  return {
    liveFixtures,
    inPlayFixtures,
    upcomingFixtures,
    allFixtures,
    featured,
    nextKickoff,
    liveIds,
    isLoading: liveQuery.isLoading && allQuery.isLoading,
    isFetching: liveQuery.isFetching || allQuery.isFetching,
    isReady: liveQuery.isSuccess && allQuery.isSuccess,
    isError: Boolean(liveQuery.isError && allQuery.isError),
    refetch: () => {
      void liveQuery.refetch();
      void allQuery.refetch();
    },
  };
}

/**
 * The sources the user brought themselves.
 *
 * The app hosts every stream itself. Where the bytes come from is the user's
 * call, and this is the page's view of that setting.
 */
export function usePersonalSourcesQuery() {
  return useQuery<PersonalSources | null>({
    queryKey: queryKeys.personalSources,
    queryFn: async () => (await readPersonalSources()) ?? null,
    staleTime: 30_000,
    retry: 1,
  });
}

export function usePrevious<T>(value: T): T | undefined {
  const ref = useRef<T | undefined>(undefined);
  useEffect(() => {
    ref.current = value;
  }, [value]);
  return ref.current;
}

export const GAME_STATS_REFRESH_MS = 15_000;

export interface GameStatsState {
  readonly supported: boolean;
  readonly matched: boolean;
  readonly isLoading: boolean;
  readonly stats: GameStats | null;
}

export function useGameStats(fixture: Fixture | null): GameStatsState {
  const leagues = useMemo(
    () => (fixture ? leaguesForSport(fixture.category) : []),
    [fixture],
  );
  const supported = leagues.length > 0;

  const boardDate = useMemo(
    () => (fixture ? espnDateParam(fixture.date) : undefined),
    [fixture],
  );

  const scoreboards = useQueries({
    queries: leagues.map(({ sport, league }) => ({
      queryKey: ['espn', 'scoreboard', sport, league, boardDate ?? ''],
      queryFn: () => espnScoreboard(sport, league, boardDate),
      staleTime: 30_000,
      refetchInterval: 60_000,
      retry: 0,
    })),
    combine: (results) => ({
      pending: results.some((result) => result.isPending),
      boards: results.map((result, index) => ({
        sport: leagues[index]?.sport ?? '',
        league: leagues[index]?.league ?? '',
        events: result.data ?? [],
      })) as Scoreboard[],
    }),
  });

  const match = useMemo(() => {
    if (!fixture || scoreboards.boards.length === 0) return null;
    const { home, away } = fixtureTeamNames(fixture);
    if (!home || !away) return null;
    return matchEvent(home, away, scoreboards.boards);
  }, [fixture, scoreboards.boards]);

  const summaryQuery = useQuery({
    queryKey: ['espn', 'summary', match?.sport ?? '', match?.league ?? '', match?.eventId ?? ''],
    queryFn: () => espnSummary(match!.sport, match!.league, match!.eventId),
    enabled: Boolean(match),
    staleTime: 10_000,
    refetchInterval: GAME_STATS_REFRESH_MS,
    retry: 0,
  });

  const boardsStillLoading =
    supported &&
    match === null &&
    scoreboards.pending &&
    scoreboards.boards.every((board) => board.events.length === 0);

  return {
    supported,
    matched: Boolean(match),
    // isLoading, not isPending: a disabled query (no ESPN match) stays
    // "pending" forever, which pinned the panel on its skeleton.
    isLoading: summaryQuery.isLoading || boardsStillLoading,
    stats: summaryQuery.data ?? null,
  };
}
