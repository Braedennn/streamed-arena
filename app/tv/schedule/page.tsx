'use client';

import * as React from 'react';
import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTvBoard } from '@/lib/tv-board';
import { loadPreferences, visibleGames, type TvPreferences } from '@/lib/tv-preferences';
import { countdownLabel, isUpcoming, sportLabel } from '@/lib/tv-model';
import { TvGameCard, type TvGame } from '@/components/tv/TvGameCard';
import { TvPageHeader } from '@/components/tv/TvPageHeader';
import { TvBoardError, TvRail, TvRailItem, TvRailEmpty, TvRailSkeleton } from '@/components/tv/TvRail';

function dayLabel(stamp: number): string {
  if (!stamp) return 'Time to be confirmed';
  const date = new Date(stamp * 1000);
  const today = new Date();
  const tomorrow = new Date(today.getTime() + 24 * 60 * 60 * 1000);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (same(date, today)) return 'Today';
  if (same(date, tomorrow)) return 'Tomorrow';
  return date.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
}

export default function TvSchedule() {
  return (
    <Suspense fallback={<TvRailSkeleton cards={5} />}>
      <TvScheduleInner />
    </Suspense>
  );
}

function TvScheduleInner() {
  const router = useRouter();
  const params = useSearchParams();
  const sport = params.get('sport')?.trim().toLowerCase() || null;
  const { games, isLoading, isError, refetch } = useTvBoard();
  const [preferences, setPreferences] = React.useState<TvPreferences | null>(null);

  React.useEffect(() => {
    let alive = true;
    void loadPreferences().then((stored) => {
      if (alive) setPreferences(stored);
    });
    return () => {
      alive = false;
    };
  }, []);

  const days = React.useMemo(() => {
    const order: { label: string; games: TvGame[]; stamp: number }[] = [];
    const ahead = visibleGames(games, preferences, sport)
      .filter((game) => game.live || isUpcoming(game))
      .sort((a, b) => a.kickoff - b.kickoff);
    for (const game of ahead) {
      const label = dayLabel(game.kickoff);
      const entry = order.find((row) => row.label === label);
      if (entry) entry.games.push(game);
      else order.push({ label, games: [game], stamp: game.kickoff });
    }
    return order;
  }, [games, preferences, sport]);

  const open = React.useCallback(
    (game: TvGame) => router.push(`/tv/watch?id=${encodeURIComponent(game.streamKey)}`),
    [router],
  );
  const label = sport ? sportLabel(sport) : null;

  return (
    <div className="pb-24">
      <TvPageHeader
        eyebrow={label ? `${label} · Plan your viewing` : 'Plan your viewing'}
        title={label ? `${label} schedule` : 'Schedule'}
        description={label ? `Upcoming ${label.toLowerCase()} matches, organized by day.` : 'Upcoming matches in your selected sports, organized by day.'}
      />

      {!preferences || (isLoading && days.length === 0) ? (
        <TvRailSkeleton cards={5} />
      ) : isError && days.length === 0 ? (
        <TvBoardError onRetry={refetch} />
      ) : days.length === 0 ? (
        <TvRailEmpty
          title={label ? `${label} schedule` : 'Upcoming'}
          hint={label ? `There are no upcoming ${label.toLowerCase()} matches on the board right now.` : 'There are no upcoming matches in your selected sports right now.'}
        />
      ) : (
        days.map((day) => {
          const liveCount = day.games.filter((game) => game.live).length;
          const next = day.games.find((game) => !game.live);
          const shown = day.games.slice(0, 40);
          const timing = next ? `Next in ${countdownLabel(next.kickoff)}` : `${day.games.length} matches`;
          return (
            <TvRail
              key={day.label}
              title={day.label}
              meta={`${liveCount > 0 ? `${liveCount} live · ` : ''}${timing}${day.games.length > shown.length ? ` · ${shown.length} of ${day.games.length}` : ''}`}
            >
              {shown.map((game, index) => (
                <TvRailItem key={game.streamKey}>
                  <TvGameCard game={game} row={`day-${day.label}`} onOpen={open} entry={index === 0} />
                </TvRailItem>
              ))}
            </TvRail>
          );
        })
      )}
    </div>
  );
}
