'use client';

import * as React from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useTvBoard } from '@/lib/tv-board';
import { isUpcoming, sportLabel } from '@/lib/tv-model';
import { TvGameCard, type TvGame } from '@/components/tv/TvGameCard';
import { TvPageHeader } from '@/components/tv/TvPageHeader';
import { TvBoardError, TvRail, TvRailItem, TvRailEmpty, TvRailSkeleton } from '@/components/tv/TvRail';

export default function TvSportPage() {
  const router = useRouter();
  const params = useParams();
  const sport = String(params.sport ?? '').toLowerCase();
  const { games, isLoading, isError, refetch } = useTvBoard();

  const rows = React.useMemo(
    () =>
      games
        .filter((game) =>
          (game.category || 'other').toLowerCase() === sport &&
          (game.live || isUpcoming(game)))
        .sort((a, b) => Number(b.live) - Number(a.live) || a.kickoff - b.kickoff),
    [games, sport],
  );

  const open = React.useCallback(
    (game: TvGame) => router.push(`/tv/watch?id=${encodeURIComponent(game.streamKey)}`),
    [router],
  );

  const live = rows.filter((game) => game.live);
  const rest = rows.filter((game) => !game.live);
  const label = sport.replace(/-/g, ' ');
  const title = sportLabel(sport);

  return (
    <div className="pb-24">
      <TvPageHeader
        eyebrow="Sports"
        title={title}
        description={`${live.length > 0 ? `${live.length} live now · ` : ''}${rows.length} ${rows.length === 1 ? 'match' : 'matches'} on the board`}
      />

      {isLoading && rows.length === 0 ? (
        <TvRailSkeleton />
      ) : isError && rows.length === 0 ? (
        <TvBoardError onRetry={refetch} />
      ) : rows.length === 0 ? (
        <TvRailEmpty title={label} hint="There are no live or upcoming matches for this sport on the board right now." />
      ) : (
        <>
          {live.length > 0 ? (
            <TvRail title="Live now" meta={`${live.length} on air`}>
              {live.map((game, index) => (
                <TvRailItem key={game.streamKey}>
                  <TvGameCard game={game} row="sport-live" onOpen={open} entry={index === 0} />
                </TvRailItem>
              ))}
            </TvRail>
          ) : null}
          {rest.length > 0 ? (
            <TvRail title="Coming up" meta={`${rest.length} scheduled`}>
              {rest.map((game, index) => (
                <TvRailItem key={game.streamKey}>
                  <TvGameCard game={game} row="sport-all" onOpen={open} entry={live.length === 0 && index === 0} />
                </TvRailItem>
              ))}
            </TvRail>
          ) : null}
        </>
      )}
    </div>
  );
}
