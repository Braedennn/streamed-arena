'use client';

import * as React from 'react';
import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTvBoard } from '@/lib/tv-board';
import { loadPreferences, visibleGames, type TvPreferences } from '@/lib/tv-preferences';
import { sportLabel } from '@/lib/tv-model';
import { TvGameCard, type TvGame } from '@/components/tv/TvGameCard';
import { TvPageHeader } from '@/components/tv/TvPageHeader';
import { TvBoardError, TvRail, TvRailItem, TvRailEmpty, TvRailSkeleton } from '@/components/tv/TvRail';

export default function TvLive() {
  return (
    <Suspense fallback={<TvRailSkeleton cards={5} />}>
      <TvLiveInner />
    </Suspense>
  );
}

function TvLiveInner() {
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

  const live = React.useMemo(
    () => visibleGames(games, preferences, sport)
      .filter((game) => game.live)
      .sort((a, b) => b.kickoff - a.kickoff),
    [games, preferences, sport],
  );

  const bySport = React.useMemo(() => {
    const order: { id: string; games: TvGame[]; count: number }[] = [];
    for (const game of live) {
      const id = (game.category || 'other').toLowerCase();
      const entry = order.find((row) => row.id === id);
      if (entry) {
        entry.games.push(game);
        entry.count += 1;
      } else {
        order.push({ id, games: [game], count: 1 });
      }
    }
    return order.sort((a, b) => b.count - a.count);
  }, [live]);

  const open = React.useCallback(
    (game: TvGame) => router.push(`/tv/watch?id=${encodeURIComponent(game.streamKey)}`),
    [router],
  );
  const label = sport ? sportLabel(sport) : null;

  return (
    <div className="pb-24">
      <TvPageHeader
        eyebrow={label ? `${label} · Happening now` : 'Happening now'}
        title={label ? `${label} live` : 'Live now'}
        description={live.length > 0
          ? label ? `Every live ${label.toLowerCase()} match on your board.` : 'Every live match in your selected sports, grouped for easy browsing.'
          : 'Live matches will appear here as coverage begins.'}
        actions={live.length > 0 ? (
          <span className="inline-flex items-center gap-2 rounded-lg border border-[#e62b3b]/20 bg-[#e62b3b]/10 px-3 py-2 text-xs font-semibold text-[#f4747f]">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#ed4352]" aria-hidden />
            {live.length} live
          </span>
        ) : null}
      />

      {!preferences || (isLoading && live.length === 0) ? (
        <TvRailSkeleton cards={5} />
      ) : isError && live.length === 0 ? (
        <TvBoardError onRetry={refetch} />
      ) : live.length === 0 ? (
        <TvRailEmpty
          title={label ? `${label} live` : 'On air'}
          hint={label
            ? `No ${label.toLowerCase()} matches are live right now. Check the schedule for upcoming coverage.`
            : 'Nothing in your selected sports is live at this moment. Check the schedule for what is coming up next.'}
        />
      ) : (
        bySport.map((group) => (
          <TvRail key={`live-${group.id}`} title={group.id.replace(/-/g, ' ')} meta={`${group.count} on air`}>
            {group.games.map((game, index) => (
              <TvRailItem key={game.streamKey}>
                <TvGameCard game={game} row={`live-${group.id}`} onOpen={open} entry={index === 0} />
              </TvRailItem>
            ))}
          </TvRail>
        ))
      )}
    </div>
  );
}
