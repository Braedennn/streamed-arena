'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useTvBoard } from '@/lib/tv-board';
import { loadPreferences, visibleGames, type TvPreferences } from '@/lib/tv-preferences';
import { isUpcoming } from '@/lib/tv-model';
import { sameTeam } from '@/lib/espn';
import { TvGameCard, type TvGame } from '@/components/tv/TvGameCard';
import { TvHero } from '@/components/tv/TvHero';
import { TvPageHeader } from '@/components/tv/TvPageHeader';
import { TvBoardError, TvRail, TvRailItem, TvRailSkeleton, TvRailEmpty } from '@/components/tv/TvRail';

export default function TvHome() {
  const router = useRouter();
  const { games, isLoading, isError, refetch } = useTvBoard();
  const [preferences, setPreferences] = React.useState<TvPreferences | null>(null);

  React.useEffect(() => {
    let alive = true;
    void loadPreferences().then((stored) => {
      if (!alive) return;
      if (stored.asked) setPreferences(stored);
      else router.replace('/tv/preferences?first=1');
    });
    return () => {
      alive = false;
    };
  }, [router]);

  const shown = React.useMemo(
    () => (preferences ? visibleGames(games, preferences) : []),
    [games, preferences],
  );

  const live = React.useMemo(
    () => shown.filter((game) => game.live).sort((a, b) => b.kickoff - a.kickoff),
    [shown],
  );

  const upcoming = React.useMemo(
    () => shown.filter((game) => isUpcoming(game)).sort((a, b) => a.kickoff - b.kickoff),
    [shown],
  );

  const followed = React.useMemo(() => {
    if (!preferences || preferences.teams.length === 0) return [];
    const wanted = preferences.teams;
    return shown
      .filter((game) => wanted.some((team) => sameTeam(team, game.homeName) || sameTeam(team, game.awayName)))
      .sort((a, b) => Number(b.live) - Number(a.live) || a.kickoff - b.kickoff);
  }, [shown, preferences]);

  const sports = React.useMemo(() => {
    const order: { id: string; games: TvGame[]; live: number }[] = [];
    const relevant = shown
      .filter((game) => game.live || isUpcoming(game))
      .sort((a, b) => Number(b.live) - Number(a.live) || a.kickoff - b.kickoff);
    for (const game of relevant) {
      const id = (game.category || 'other').toLowerCase();
      const entry = order.find((row) => row.id === id);
      if (entry) {
        entry.games.push(game);
        if (game.live) entry.live += 1;
      } else {
        order.push({ id, games: [game], live: game.live ? 1 : 0 });
      }
    }
    return order.sort((a, b) => b.live - a.live || a.id.localeCompare(b.id));
  }, [shown]);

  const open = React.useCallback(
    (game: TvGame) => router.push(`/tv/watch?id=${encodeURIComponent(game.streamKey)}`),
    [router],
  );

  const header = (
    <TvPageHeader
      eyebrow="Streamed Arena"
      title="Home"
      description="Your live and upcoming matches, all in one place."
    />
  );

  if (!preferences || (isLoading && shown.length === 0)) {
    return (
      <div className="pb-24">
        {header}
        <div className="skeleton h-[18.5rem] rounded-[26px] bg-white/[0.045] xl:h-[20rem]" />
        <TvRailSkeleton />
        <TvRailSkeleton />
      </div>
    );
  }

  if (isError && shown.length === 0) {
    return <div className="pb-24">{header}<TvBoardError onRetry={refetch} /></div>;
  }

  const hero = live[0] ?? upcoming[0] ?? null;

  return (
    <div className="pb-24">
      {header}
      {hero ? <TvHero game={hero} onOpen={open} /> : null}

      {followed.length > 0 ? (
        <TvRail title="My teams" meta={`${followed.length} ${followed.length === 1 ? 'match' : 'matches'}`}>
          {followed.slice(0, 30).map((game, index) => (
            <TvRailItem key={game.streamKey}>
              <TvGameCard game={game} row="your-teams" onOpen={open} entry={!hero && index === 0} />
            </TvRailItem>
          ))}
        </TvRail>
      ) : null}

      {live.length > 0 ? (
        <TvRail title="Live now" meta={`${live.length} on air`}>
          {live.slice(0, 30).map((game, index) => (
            <TvRailItem key={game.streamKey}>
              <TvGameCard game={game} row="live" onOpen={open} entry={!hero && index === 0} />
            </TvRailItem>
          ))}
        </TvRail>
      ) : (
        <TvRailEmpty
          title="Live now"
          hint="Nothing in your selected sports is on air right now. Upcoming matches are below, and live coverage will appear as soon as it begins."
        />
      )}

      {upcoming.length > 0 ? (
        <TvRail title="Coming up" meta={`${upcoming.length} scheduled`}>
          {upcoming.slice(0, 30).map((game, index) => (
            <TvRailItem key={game.streamKey}>
              <TvGameCard game={game} row="upcoming" onOpen={open} entry={!hero && live.length === 0 && index === 0} />
            </TvRailItem>
          ))}
        </TvRail>
      ) : null}

      {sports.map((sport) => (
        <TvRail
          key={`sport-${sport.id}`}
          title={sport.id.replace(/-/g, ' ')}
          meta={sport.live > 0 ? `${sport.live} live` : `${sport.games.length} matches`}
        >
          {sport.games.slice(0, 30).map((game, index) => (
            <TvRailItem key={game.streamKey}>
              <TvGameCard game={game} row={`sport-${sport.id}`} onOpen={open} entry={!hero && live.length === 0 && upcoming.length === 0 && index === 0} />
            </TvRailItem>
          ))}
        </TvRail>
      ))}
    </div>
  );
}
