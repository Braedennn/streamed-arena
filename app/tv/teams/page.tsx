'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Plus, Trash2, X } from 'lucide-react';
import { useTvBoard } from '@/lib/tv-board';
import { sameTeam } from '@/lib/espn';
import { loadPreferences, savePreferences, type TvPreferences } from '@/lib/tv-preferences';
import { TvGameCard, type TvGame } from '@/components/tv/TvGameCard';
import { TvPageHeader } from '@/components/tv/TvPageHeader';
import { TvBoardError, TvRail, TvRailItem, TvRailEmpty, TvRailSkeleton } from '@/components/tv/TvRail';

export default function TvTeams() {
  const router = useRouter();
  const { games, isLoading, isError, refetch } = useTvBoard();
  const [preferences, setPreferences] = React.useState<TvPreferences | null>(null);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    let alive = true;
    void loadPreferences().then((stored) => {
      if (alive) setPreferences(stored);
    });
    return () => {
      alive = false;
    };
  }, []);

  const followed = React.useMemo(() => {
    if (!preferences || preferences.teams.length === 0) return [];
    const wanted = preferences.teams;
    return games
      .filter((game) => wanted.some((team) => sameTeam(team, game.homeName) || sameTeam(team, game.awayName)))
      .sort((a, b) => Number(b.live) - Number(a.live) || a.kickoff - b.kickoff);
  }, [games, preferences]);

  const open = React.useCallback(
    (game: TvGame) => router.push(`/tv/watch?id=${encodeURIComponent(game.streamKey)}`),
    [router],
  );

  const updateTeams = async (teams: readonly string[]) => {
    if (!preferences || saving) return;
    setSaving(true);
    const next = { ...preferences, teams };
    await savePreferences(next);
    setPreferences(next);
    setSaving(false);
  };

  const live = followed.filter((game) => game.live);

  return (
    <div className="pb-24">
      <TvPageHeader
        eyebrow="Your favorites"
        title="My teams"
        description={preferences && preferences.teams.length > 0
          ? `${preferences.teams.length} ${preferences.teams.length === 1 ? 'team' : 'teams'} followed. Their matches always come first.`
          : 'Follow teams to keep their matches close at hand.'}
        clock={false}
        actions={
          <div className="flex gap-3" data-tv-row="teams-actions">
            {preferences && preferences.teams.length > 0 ? (
              <button
                type="button"
                data-tv-focus=""
                disabled={saving}
                onClick={() => void updateTeams([])}
                className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.035] px-4 py-3 text-xs font-semibold text-white/55 transition hover:border-white/20 hover:text-white focus-visible:border-white/60 focus-visible:text-white data-[tv-lit=true]:border-white/60 data-[tv-lit=true]:text-white"
              >
                <Trash2 className="h-4 w-4" aria-hidden />
                {saving ? 'Saving…' : 'Clear'}
              </button>
            ) : null}
            <button
              type="button"
              data-tv-focus=""
              data-tv-entry={preferences?.teams.length === 0 ? '' : undefined}
              disabled={saving}
              onClick={() => router.push('/tv/teams/add')}
              className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-3 text-xs font-bold text-[#111216] transition hover:bg-white/90 focus-visible:shadow-[0_0_0_2px_rgba(255,255,255,0.45)] data-[tv-lit=true]:shadow-[0_0_0_2px_rgba(255,255,255,0.45)]"
            >
              <Plus className="h-4 w-4" aria-hidden />
              Add teams
            </button>
          </div>
        }
      />

      {preferences && preferences.teams.length > 0 ? (
        <section className="pt-2" aria-label="Followed teams">
          <div className="mb-4 flex items-center gap-3">
            <h2 className="font-display text-[1.25rem] font-semibold tracking-[-0.025em] text-white/95">Following</h2>
            <span className="text-[11px] text-white/35">Select a team to remove it</span>
            <span className="ml-2 h-px flex-1 bg-white/[0.055]" aria-hidden />
          </div>
          <div className="flex flex-wrap gap-2.5" data-tv-row="followed-teams">
            {preferences.teams.map((team) => (
              <button
                key={team}
                type="button"
                data-tv-focus=""
                disabled={saving}
                aria-label={`Unfollow ${team}`}
                onClick={() => void updateTeams(preferences.teams.filter((entry) => entry !== team))}
                className="inline-flex items-center gap-2.5 rounded-xl border border-white/[0.09] bg-white/[0.045] px-4 py-3 text-sm font-medium text-white/75 transition hover:border-white/20 hover:text-white focus-visible:border-white/70 focus-visible:shadow-[0_0_0_2px_rgba(255,255,255,0.28)] data-[tv-lit=true]:border-white/70 data-[tv-lit=true]:text-white data-[tv-lit=true]:shadow-[0_0_0_2px_rgba(255,255,255,0.28)]"
              >
                {team}
                <X className="h-3.5 w-3.5 text-white/40" aria-hidden />
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {!preferences ? (
        <TvRailSkeleton cards={4} />
      ) : isError && followed.length === 0 ? (
        <TvBoardError onRetry={refetch} />
      ) : preferences.teams.length === 0 ? (
        <TvRailEmpty
          title="No teams followed"
          hint="Select Add teams and search for a team. Its matches will appear here and at the top of your home screen."
        />
      ) : followed.length === 0 && isLoading ? (
        <TvRailSkeleton cards={4} />
      ) : followed.length === 0 ? (
        <TvRailEmpty
          title="No matches right now"
          hint="None of your teams has a match on the board right now. New matches will appear here when they are scheduled."
        />
      ) : (
        <>
          {live.length > 0 ? (
            <TvRail title="Live now" meta={`${live.length} on air`}>
              {live.map((game, index) => (
                <TvRailItem key={game.streamKey}>
                  <TvGameCard game={game} row="teams-live" onOpen={open} entry={index === 0} />
                </TvRailItem>
              ))}
            </TvRail>
          ) : null}
          <TvRail title="All matches" meta={`${followed.length} total`}>
            {followed.map((game, index) => (
              <TvRailItem key={game.streamKey}>
                <TvGameCard game={game} row="teams-all" onOpen={open} entry={live.length === 0 && index === 0} />
              </TvRailItem>
            ))}
          </TvRail>
        </>
      )}
    </div>
  );
}
