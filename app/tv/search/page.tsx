'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Search } from 'lucide-react';
import { useTvBoard } from '@/lib/tv-board';
import { tvGoBack } from '@/components/tv/SpatialNav';
import { TvGameCard, type TvGame } from '@/components/tv/TvGameCard';
import { TvPageHeader } from '@/components/tv/TvPageHeader';
import { TvBoardError, TvRail, TvRailItem, TvRailEmpty, TvRailSkeleton } from '@/components/tv/TvRail';

export default function TvSearchPage() {
  const router = useRouter();
  const { games, isLoading, isError, refetch } = useTvBoard();
  const [query, setQuery] = React.useState('');
  const inputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const allFound = React.useMemo(() => {
    const text = query.trim().toLowerCase();
    if (text.length < 2) return [];
    return games
      .filter((game) =>
        game.title.toLowerCase().includes(text) ||
        game.league.toLowerCase().includes(text) ||
        game.category.toLowerCase().includes(text) ||
        game.homeName.toLowerCase().includes(text) ||
        game.awayName.toLowerCase().includes(text))
      .sort((a, b) => Number(b.live) - Number(a.live) || a.kickoff - b.kickoff);
  }, [games, query]);
  const found = allFound.slice(0, 40);

  const open = React.useCallback(
    (game: TvGame) => router.push(`/tv/watch?id=${encodeURIComponent(game.streamKey)}`),
    [router],
  );

  const onSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      const result = document.querySelector<HTMLElement>('[data-tv-row="search-results"] [data-tv-focus]');
      if (result) {
        event.preventDefault();
        result.focus();
      }
    }
    if (event.key === 'ArrowLeft' && event.currentTarget.selectionStart === 0) {
      event.preventDefault();
      document.querySelector<HTMLElement>('[data-tv-nav] [aria-current="page"]')?.focus();
    }
    if (event.key === 'Escape' || event.key === 'GoBack' || event.key === 'BrowserBack') {
      event.preventDefault();
      tvGoBack();
    }
  };

  return (
    <div className="pb-24">
      <TvPageHeader
        eyebrow="Find your match"
        title="Search"
        description="Search by team, league, or sport with your keyboard or the TV’s native keyboard."
        clock={false}
        actions={
          <div
            role="button"
            tabIndex={0}
            data-tv-focus=""
            data-tv-back=""
            data-tv-row="search-back"
            onClick={tvGoBack}
            className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.035] px-4 py-3 text-xs font-semibold text-white/55 hover:border-white/20 hover:text-white focus-visible:border-white/60 focus-visible:text-white data-[tv-lit=true]:border-white/60 data-[tv-lit=true]:text-white"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
            Back
          </div>
        }
      />

      <div className="relative max-w-3xl">
        <span className="pointer-events-none absolute inset-y-0 left-5 flex items-center text-white/30">
          <Search className="h-5 w-5" aria-hidden />
        </span>
        <input
          ref={inputRef}
          data-tv-focus=""
          data-tv-entry=""
          data-tv-row="search-input"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onSearchKeyDown}
          aria-label="Search teams, leagues, and sports"
          placeholder="Team, league, or sport"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          enterKeyHint="search"
          className="h-16 w-full rounded-2xl border border-white/[0.09] bg-[#121419] pl-14 pr-5 text-lg font-medium tracking-[-0.015em] text-white shadow-[0_12px_40px_rgba(0,0,0,0.14)] outline-none transition placeholder:font-normal placeholder:text-white/25 hover:border-white/15 focus:border-white/60 focus:shadow-[0_0_0_2px_rgba(255,255,255,0.18),0_12px_40px_rgba(0,0,0,0.18)]"
        />
        <p className="mt-3 text-[11px] tracking-wide text-white/30">On a TV, select the search field to use its native keyboard</p>
      </div>

      <p className="sr-only" aria-live="polite">
        {query.trim().length >= 2 ? `${allFound.length} matches found` : ''}
      </p>

      {isLoading && query.trim().length >= 2 ? (
        <TvRailSkeleton cards={4} />
      ) : isError && query.trim().length >= 2 && allFound.length === 0 ? (
        <TvBoardError onRetry={refetch} />
      ) : query.trim().length < 2 ? (
        <TvRailEmpty title="Search the board" hint="Enter at least two letters to find matches across every sport on today’s board." />
      ) : allFound.length === 0 ? (
        <TvRailEmpty title="No results" hint={`No matches found for “${query.trim()}”. Try another team, league, or sport.`} />
      ) : (
        <TvRail
          title="Results"
          meta={allFound.length > found.length ? `${found.length} of ${allFound.length} matches` : `${found.length} ${found.length === 1 ? 'match' : 'matches'}`}
        >
          {found.map((game, index) => (
            <TvRailItem key={game.streamKey}>
              <TvGameCard game={game} row="search-results" onOpen={open} entry={index === 0} />
            </TvRailItem>
          ))}
        </TvRail>
      )}
    </div>
  );
}
