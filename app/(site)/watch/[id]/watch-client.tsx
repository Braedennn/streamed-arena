'use client';

import * as React from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeft, RadioTower, Search, ShieldOff, Star } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge, LivePill } from '@/components/ui/badge';
import { MatchCard } from '@/components/fixtures/MatchCard';
import { sportIcon } from '@/components/fixtures/SportsShelf';
import { ArenaWatch } from '@/components/watch/ArenaWatch';
import { useFixtures, usePersonalSourcesQuery, useRefusedKeysQuery, useSportsQuery } from '@/lib/hooks';
import { fixtureTeamNames, useFavorites } from '@/lib/favorites';
import { matchSource } from '@/lib/personal-sources';
import { cn, FALLBACK_SPORTS, kickoffParts, sportName } from '@/lib/utils';
import { watchHref } from '@/lib/links';
import type { Fixture } from '@/lib/types';

export default function WatchClient({ id: idProp }: { id?: string }) {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const id = idProp ?? params?.id ?? '';
  const fixtures = useFixtures(id);
  const sportsQuery = useSportsQuery();
  const refusedQuery = useRefusedKeysQuery();

  const sports = sportsQuery.data && sportsQuery.data.length > 0 ? sportsQuery.data : FALLBACK_SPORTS;
  // A match the user brought themselves does not have to be on anybody's
  // board: the app hosts it from the source the user set, and the page plays
  // it all the same.
  const personalQuery = usePersonalSourcesQuery();
  const ownSource = React.useMemo(
    () => matchSource(personalQuery.data ?? null, id),
    [personalQuery.data, id],
  );
  const fixture = React.useMemo(() => {
    const found = fixtures.allFixtures.find((entry) => entry.id === id) ?? null;
    if (found) return found;
    if (!ownSource) return null;
    return ownFixture(id, ownSource.label ?? ownSource.key);
  }, [fixtures.allFixtures, id, ownSource]);
  // The arena does not carry this feed, so it is not on the board. A link to
  // it still gets a straight answer instead of a puzzle.
  const isRefused = React.useMemo(
    () => (refusedQuery.data ?? []).includes(id),
    [refusedQuery.data, id],
  );

  const upNext = React.useMemo(
    () => fixtures.liveFixtures.filter((entry) => entry.id !== id).slice(0, 4),
    [fixtures.liveFixtures, id],
  );

  if ((fixtures.isLoading || personalQuery.isLoading) && !fixture) {
    return (
      <div className="flex flex-col gap-4 pb-20 pt-6 sm:pt-9">
        <div className="skeleton h-14 w-full rounded-md" />
        <div className="skeleton aspect-video w-full rounded-md" />
        <div className="skeleton h-24 w-full rounded-md" />
      </div>
    );
  }

  if (!fixture) {
    if (isRefused) {
      return (
        <div className="flex flex-col gap-6 pb-20 pt-6 sm:pt-9">
          <div className="surface rounded-md p-10 text-center sm:p-16">
            <span className="mx-auto grid h-16 w-16 place-items-center rounded-md border border-edge bg-void-800">
              <ShieldOff className="h-7 w-7 text-ink-400" />
            </span>
            <h1 className="mt-5 font-display text-2xl font-bold tracking-tight text-white sm:text-4xl">
              Not carried here
            </h1>
            <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-ink-400">
              The arena does not stream this feed, so there is nothing to play. Try another game from
              the board.
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-2">
              <Button variant="primary" onClick={() => router.push('/live')}>
                <RadioTower className="h-4 w-4" />
                Browse live matches
              </Button>
              <Button variant="outline" onClick={() => router.push('/schedule')}>
                Open schedule
              </Button>
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-6 pb-20 pt-6 sm:pt-9">
        <div className="surface rounded-md p-10 text-center sm:p-16">
          <span className="mx-auto grid h-16 w-16 place-items-center rounded-md border border-edge bg-void-800">
            <Search className="h-7 w-7 text-volt" />
          </span>
          <h1 className="mt-5 font-display text-2xl font-bold tracking-tight text-white sm:text-4xl">
            Match not found
          </h1>
          <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-ink-400">
            This fixture is not in the current feed. It may have expired from the schedule — check
            the live board or the full schedule.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            <Button variant="primary" onClick={() => router.push('/live')}>
              <RadioTower className="h-4 w-4" />
              Browse live matches
            </Button>
            <Button variant="outline" onClick={() => router.push('/schedule')}>
              Open schedule
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const SportIcon = sportIcon(fixture.category);
  const kickoff = kickoffParts(fixture.date, Date.now());

  return (
    <div className="flex flex-col gap-6 pb-20 pt-6 sm:pt-9">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" size="sm" onClick={() => router.push('/live')}>
          <ArrowLeft className="h-3.5 w-3.5" />
          Live board
        </Button>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Badge variant="neutral">{sportName(fixture.category, sports)}</Badge>
          {fixture.status === 'live' ? (
            <LivePill label="Live now" />
          ) : fixture.status === 'in-play' ? (
            <Badge variant="volt">In play</Badge>
          ) : fixture.status === 'ended' ? (
            <Badge variant="neutral">Ended</Badge>
          ) : (
            <Badge variant="outline">
              {kickoff.dayLabel} · {kickoff.timeLabel}
            </Badge>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-md border border-volt bg-void-800">
          <SportIcon className="h-5 w-5 text-volt" />
        </span>
        <h1 className="font-display text-xl font-bold tracking-tight text-white sm:text-2xl">
          {fixture.title}
        </h1>
        <FavoriteTeamChips fixture={fixture} />
      </div>

      <ArenaWatch fixture={fixture} />

      {upNext.length > 0 ? (
        <section className="flex flex-col gap-4">
          <div className="flex items-center gap-3 border-b border-edge pb-3">
            <h2 className="font-display text-lg font-bold uppercase tracking-[0.14em] text-white">
              Also live
            </h2>
            <span className="rounded-md border border-edge bg-void-800 px-2 py-0.5 font-mono text-[10px] font-bold text-ink-300">
              {upNext.length}
            </span>
            <Link
              href="/live"
              className="ml-auto text-[11px] font-semibold uppercase tracking-[0.16em] text-volt transition hover:text-white"
            >
              View all live
            </Link>
          </div>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {upNext.map((entry, index) => (
              <MatchCard
                key={entry.id}
                fixture={entry}
                index={index}
                sports={sports}
                compact
                onWatch={(next: Fixture) => router.push(watchHref(next.id))}
              />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}

/**
 * A match that only exists because the user brought it.
 *
 * The app hosts it from the source the user set, so it needs no board, no
 * fixture list and nobody else's bookkeeping: the title is the name the user
 * gave it and the feed is the one they pointed at.
 */
function ownFixture(id: string, title: string): Fixture {
  return {
    id,
    title,
    category: 'other',
    date: Date.now(),
    hasPoster: false,
    status: 'live',
    home: null,
    away: null,
    sources: [],
  };
}

function FavoriteTeamChips({ fixture }: { fixture: Fixture }) {
  const { isFavorite, toggleFavorite } = useFavorites();
  const { home, away } = fixtureTeamNames(fixture);
  const teams = [home, away].filter((name) => name && name !== 'TBD');

  return (
    <div className="flex flex-wrap items-center gap-2">
      {teams.map((name) => {
        const active = isFavorite(name);
        return (
          <button
            key={name}
            type="button"
            title={active ? `Remove ${name} from favorites` : `Favorite ${name}`}
            aria-pressed={active}
            onClick={() => toggleFavorite(name)}
            className={cn(
              'inline-flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold transition',
              active
                ? 'border-volt text-volt'
                : 'border-edge text-ink-400 hover:border-edge-hi hover:text-white',
            )}
          >
            <Star className="h-3.5 w-3.5" fill={active ? 'currentColor' : 'none'} />
            {name}
          </button>
        );
      })}
    </div>
  );
}
