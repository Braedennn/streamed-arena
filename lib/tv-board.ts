'use client';

import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { TvGame } from '@/components/tv/TvGameCard';

// The board of the TV app - the same board the desktop app reads.
//
// The TV app is not a second app with its own idea of what is on: it asks
// the app's own server for the day, exactly as the desktop does, and the
// rows are the same rows - the same matches, the same feeds, the same
// servers behind them. What is different here is only the picture the rows
// are drawn with.

/** One row of the provider board, in the shape the board answers with. */
interface BoardRow {
  readonly stream_key: string;
  readonly name: string;
  readonly category: string;
  readonly league: string;
  readonly match_timestamp: number;
  readonly live_sources: readonly string[];
  readonly team1: { readonly name?: string; readonly logo?: string | null } | null;
  readonly team2: { readonly name?: string; readonly logo?: string | null } | null;
}

/** Cards draw badges around 56px; asking ESPN for the 500px master wastes memory and decode time. */
function compactBadge(url: string | null | undefined): string | null {
  const trimmed = url?.trim();
  if (!trimmed) return null;
  const master = /^https?:\/\/a\.espncdn\.com(\/i\/teamlogos\/[^/]+\/500\/[^?#]+)(?:[?#].*)?$/i.exec(trimmed);
  if (!master?.[1]) return trimmed;
  return `https://a.espncdn.com/combiner/i?img=${encodeURIComponent(master[1])}&w=80&h=80`;
}

function toGame(row: BoardRow): TvGame {
  const home = row.team1?.name?.trim() ?? '';
  const away = row.team2?.name?.trim() ?? '';
  const title = row.name?.trim() || [home, away].filter(Boolean).join(' vs ') || 'Match';
  return {
    streamKey: row.stream_key,
    title,
    league: row.league?.trim() || row.category,
    category: row.category,
    kickoff: Number(row.match_timestamp) || 0,
    live: (row.live_sources ?? []).length > 0,
    homeBadge: compactBadge(row.team1?.logo),
    awayBadge: compactBadge(row.team2?.logo),
    homeName: home,
    awayName: away,
  };
}

/** The day's board, as games the TV cards can show. */
export function useTvBoard(): {
  games: TvGame[];
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
} {
  const query = useQuery({
    queryKey: ['tv-board'],
    queryFn: async () => {
      // A slow upstream must not leave the whole TV on a skeleton forever.
      // The server keeps refreshing its caches, and the next poll tries again.
      const response = await fetch('/api/provider/streams', {
        cache: 'no-store',
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error(`board failed (${response.status})`);
      const payload = (await response.json()) as { streams?: BoardRow[] };
      return (payload.streams ?? []).map(toGame);
    },
    retry: false,
    // A cold upstream answers 503 while its shared build finishes. Poll that
    // recovery promptly instead of leaving an empty TV for another 30 seconds.
    refetchInterval: (board) => (board.state.error ? 8_000 : 60_000),
    staleTime: 45_000,
  });

  return {
    games: query.data ?? [],
    isLoading: query.isPending,
    isError: query.isError,
    refetch: () => void query.refetch(),
  };
}