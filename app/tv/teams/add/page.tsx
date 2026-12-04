'use client';

import * as React from 'react';
import { ArrowLeft, Check, Plus, Search } from 'lucide-react';
import { useTvBoard } from '@/lib/tv-board';
import { searchTeamNames } from '@/lib/tv-model';
import { loadPreferences, savePreferences, type TvPreferences } from '@/lib/tv-preferences';
import { tvGoBack } from '@/components/tv/SpatialNav';
import { TvPageHeader } from '@/components/tv/TvPageHeader';
import { TvRailEmpty, TvRailSkeleton } from '@/components/tv/TvRail';

interface TeamResult {
  readonly name: string;
  readonly detail: string;
}

export default function TvAddTeamsPage() {
  const { games, isLoading } = useTvBoard();
  const [preferences, setPreferences] = React.useState<TvPreferences | null>(null);
  const [query, setQuery] = React.useState('');
  const [saving, setSaving] = React.useState<string | null>(null);
  const [directory, setDirectory] = React.useState<readonly TeamResult[]>([]);
  const [directoryLoading, setDirectoryLoading] = React.useState(false);
  const [directoryError, setDirectoryError] = React.useState(false);
  const [searchAttempt, setSearchAttempt] = React.useState(0);
  const inputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    let alive = true;
    void loadPreferences().then((stored) => {
      if (!alive) return;
      setPreferences(stored);
      inputRef.current?.focus();
    });
    return () => {
      alive = false;
    };
  }, []);

  React.useEffect(() => {
    const text = query.trim();
    setDirectory([]);
    setDirectoryError(false);
    if (text.length < 2) {
      setDirectoryLoading(false);
      return;
    }

    const controller = new AbortController();
    let alive = true;
    setDirectoryLoading(true);
    const timer = window.setTimeout(() => {
      void fetch(`/api/espn/teams?query=${encodeURIComponent(text)}`, {
        cache: 'no-store',
        signal: controller.signal,
      })
        .then(async (response) => {
          if (!response.ok) throw new Error(`Team search failed (${response.status})`);
          const payload = (await response.json()) as { teams?: readonly TeamResult[] };
          if (alive) setDirectory(payload.teams ?? []);
        })
        .catch((error: unknown) => {
          if (!alive || (error instanceof DOMException && error.name === 'AbortError')) return;
          setDirectoryError(true);
        })
        .finally(() => {
          if (alive) setDirectoryLoading(false);
        });
    }, 250);

    return () => {
      alive = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, searchAttempt]);

  const allFound = React.useMemo(() => {
    const merged = new Map<string, TeamResult>();
    for (const name of searchTeamNames(games, query)) {
      merged.set(name.toLocaleLowerCase(), { name, detail: 'On today’s board' });
    }
    for (const team of directory) {
      const key = team.name.toLocaleLowerCase();
      if (!merged.has(key)) merged.set(key, team);
    }
    return [...merged.values()];
  }, [directory, games, query]);
  const found = allFound.slice(0, 40);

  const toggle = async (team: string) => {
    if (!preferences || saving) return;
    setSaving(team);
    const followed = preferences.teams.includes(team);
    const next = {
      ...preferences,
      teams: followed
        ? preferences.teams.filter((entry) => entry !== team)
        : [...preferences.teams, team],
    };
    await savePreferences(next);
    setPreferences(next);
    setSaving(null);
  };

  const onSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      const result = document.querySelector<HTMLElement>('[data-tv-team-result]');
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
        eyebrow="My teams"
        title="Add teams"
        description="Search for any team by name, even when it has no game today. Your selections save immediately."
        clock={false}
        actions={
          <button
            type="button"
            data-tv-focus=""
            data-tv-back=""
            data-tv-row="add-teams-back"
            onClick={tvGoBack}
            className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.035] px-4 py-3 text-xs font-semibold text-white/55 transition hover:border-white/20 hover:text-white focus-visible:border-white/60 focus-visible:text-white data-[tv-lit=true]:border-white/60 data-[tv-lit=true]:text-white"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
            Back to My Teams
          </button>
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
          data-tv-row="add-teams-input"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onSearchKeyDown}
          aria-label="Search for a team to follow"
          placeholder="Enter a team name"
          autoComplete="off"
          autoCapitalize="words"
          spellCheck={false}
          enterKeyHint="search"
          className="h-16 w-full rounded-2xl border border-white/[0.09] bg-[#121419] pl-14 pr-5 text-lg font-medium tracking-[-0.015em] text-white shadow-[0_12px_40px_rgba(0,0,0,0.14)] outline-none transition placeholder:font-normal placeholder:text-white/25 hover:border-white/15 focus:border-white/60 focus:shadow-[0_0_0_2px_rgba(255,255,255,0.18),0_12px_40px_rgba(0,0,0,0.18)]"
        />
        <p className="mt-3 text-[11px] tracking-wide text-white/30">On a TV, select the search field to use its native keyboard</p>
      </div>

      <p className="sr-only" aria-live="polite">
        {query.trim().length >= 2 && !directoryLoading ? `${allFound.length} teams found` : ''}
      </p>

      {(isLoading || directoryLoading) && query.trim().length >= 2 && allFound.length === 0 ? (
        <TvRailSkeleton cards={3} />
      ) : directoryError && allFound.length === 0 ? (
        <section className="pt-8" role="alert">
          <div className="flex min-h-44 max-w-4xl flex-col items-center justify-center rounded-[22px] border border-white/[0.09] bg-white/[0.018] px-8 py-10 text-center">
            <h2 className="font-display text-xl font-semibold text-white">The team directory could not be reached</h2>
            <p className="mt-2 text-sm text-white/45">Check the connection and try this search again.</p>
            <button
              type="button"
              data-tv-focus=""
              data-tv-row="team-search-retry"
              onClick={() => setSearchAttempt((value) => value + 1)}
              className="mt-6 rounded-xl bg-white px-5 py-3 text-sm font-bold text-[#111216] focus-visible:shadow-[0_0_0_2px_rgba(255,255,255,0.45)] data-[tv-lit=true]:shadow-[0_0_0_2px_rgba(255,255,255,0.45)]"
            >
              Try again
            </button>
          </div>
        </section>
      ) : query.trim().length < 2 ? (
        <TvRailEmpty title="Find a team" hint="Enter at least two letters to search the full team directory. Results appear only after you search." />
      ) : allFound.length === 0 ? (
        <TvRailEmpty title="No teams found" hint={`No teams match “${query.trim()}”. Try a shorter or different name.`} />
      ) : (
        <section className="pt-8" aria-label="Team search results">
          <div className="mb-4 flex items-center gap-3 px-0.5">
            <h2 className="font-display text-[1.25rem] font-semibold tracking-[-0.025em] text-white/95">Matching teams</h2>
            <span className="text-[11px] font-medium tracking-wide text-white/35">
              {allFound.length > found.length ? `${found.length} of ${allFound.length}` : `${found.length} ${found.length === 1 ? 'team' : 'teams'}`}
            </span>
            <span className="ml-2 h-px flex-1 bg-white/[0.055]" aria-hidden />
          </div>
          <div className="max-w-4xl space-y-2.5" data-tv-search-results="">
            {found.map((team) => {
              const followed = preferences?.teams.includes(team.name) ?? false;
              return (
                <button
                  key={team.name}
                  type="button"
                  data-tv-focus=""
                  data-tv-team-result=""
                  data-tv-row={`team-result-${team.name}`}
                  aria-pressed={followed}
                  aria-label={`${followed ? 'Unfollow' : 'Follow'} ${team.name}`}
                  onClick={() => void toggle(team.name)}
                  className={`flex min-h-16 w-full items-center justify-between gap-4 rounded-xl border px-5 py-4 text-left transition-all duration-150 ${
                    followed
                      ? 'border-white/30 bg-white/[0.1] text-white'
                      : 'border-white/[0.075] bg-[#121419] text-white/70 hover:border-white/20 hover:text-white'
                  } focus-visible:border-white/70 focus-visible:shadow-[0_0_0_2px_rgba(255,255,255,0.28)] data-[tv-lit=true]:border-white/70 data-[tv-lit=true]:shadow-[0_0_0_2px_rgba(255,255,255,0.28)]`}
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold">{team.name}</span>
                    <span className="mt-1 block text-[11px] text-white/35">
                      {saving === team.name ? 'Saving…' : `${team.detail} · ${followed ? 'Following · select to remove' : 'Select to follow'}`}
                    </span>
                  </span>
                  <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-full ${followed ? 'bg-white text-[#111216]' : 'bg-white/[0.06] text-white/60'}`}>
                    {followed ? <Check className="h-4 w-4" aria-hidden /> : <Plus className="h-4 w-4" aria-hidden />}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
