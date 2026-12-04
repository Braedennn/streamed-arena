'use client';

import * as React from 'react';
import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowRight, Check, Trophy } from 'lucide-react';
import { useTvBoard } from '@/lib/tv-board';
import {
  DEFAULT_PREFERENCES,
  loadPreferences,
  savePreferences,
  type TvPreferences,
} from '@/lib/tv-preferences';
import { TvPageHeader } from '@/components/tv/TvPageHeader';

const SPORTS: readonly string[] = [
  'soccer', 'basketball', 'american-football', 'hockey', 'baseball', 'combat', 'racing',
  'golf', 'tennis', 'wrestling', 'darts', 'rugby', 'cricket', 'aussie-rules',
];

export default function TvPreferencesPage() {
  return (
    <Suspense fallback={<div className="skeleton h-40 rounded-[22px] bg-white/[0.04]" />}>
      <TvPreferencesInner />
    </Suspense>
  );
}

function TvPreferencesInner() {
  const router = useRouter();
  const params = useSearchParams();
  const gate = params.get('first') === '1';
  const { games } = useTvBoard();
  const [stored, setStored] = React.useState<TvPreferences>(DEFAULT_PREFERENCES);
  const [sports, setSports] = React.useState<readonly string[]>([]);
  const [loaded, setLoaded] = React.useState(false);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    let alive = true;
    void loadPreferences().then((preferences) => {
      if (!alive) return;
      if (preferences.asked && gate) {
        router.replace('/tv');
        return;
      }
      setStored(preferences);
      setSports(preferences.sports);
      setLoaded(true);
    });
    return () => {
      alive = false;
    };
  }, [gate, router]);

  React.useEffect(() => {
    if (!gate || !loaded) return;
    // Slow local storage can let the shell focus its Home link while this
    // button is disabled. Put the first-run remote on its declared entry once
    // the button really exists instead of leaving Enter on a navigation link.
    document.querySelector<HTMLElement>('[data-tv-back]')?.focus({ preventScroll: true });
  }, [gate, loaded]);

  const availableSports = React.useMemo(() => {
    const on = [...new Set(games.map((game) => (game.category || 'other').toLowerCase()))].sort();
    return [...new Set([...on, ...SPORTS, ...sports])];
  }, [games, sports]);

  const finish = React.useCallback(
    async (sportsChosen: readonly string[], destination?: string) => {
      if (saving) return;
      setSaving(true);
      await savePreferences({ ...stored, sports: sportsChosen, asked: true });
      router.replace(destination ?? (gate ? '/tv/teams' : '/tv'));
    },
    [gate, router, saving, stored],
  );

  return (
    <div className="pb-16">
      <TvPageHeader
        eyebrow={gate ? 'Welcome to Streamed Arena' : 'App settings'}
        title={gate ? 'Choose your sports' : 'Settings'}
        description="Pick the sports you want on Home, Live, and Schedule. Leave all unselected to show everything."
        clock={false}
        actions={
          <button
            type="button"
            data-tv-focus=""
            data-tv-row="preferences-exit"
            data-tv-back=""
            data-tv-entry=""
            disabled={saving || !loaded}
            onClick={() => gate ? void finish([], '/tv') : router.push('/tv')}
            className="rounded-xl border border-white/10 bg-white/[0.035] px-4 py-3 text-xs font-semibold text-white/55 transition hover:border-white/20 hover:text-white focus-visible:border-white/60 focus-visible:text-white data-[tv-lit=true]:border-white/60 data-[tv-lit=true]:text-white"
          >
            {gate ? 'Skip setup' : 'Cancel'}
          </button>
        }
      />

      <div className="mb-6 flex items-center gap-3 text-xs font-semibold text-white/65">
        <span className="grid h-8 w-8 place-items-center rounded-lg bg-white/[0.07] text-white/75">
          <Trophy className="h-4 w-4" aria-hidden />
        </span>
        Sports on your board
        <span className="text-[11px] font-medium text-white/30">{sports.length} selected</span>
      </div>

      {!loaded ? (
        <div className="grid grid-cols-4 gap-3">
          {Array.from({ length: 12 }, (_, index) => <div key={index} className="skeleton h-14 rounded-xl bg-white/[0.04]" />)}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-3 2xl:grid-cols-4">
          {availableSports.map((value) => {
            const on = sports.includes(value);
            return (
              <button
                key={value}
                type="button"
                data-tv-focus=""
                data-tv-row="sports-options"
                aria-pressed={on}
                onClick={() => setSports((current) => on ? current.filter((entry) => entry !== value) : [...current, value])}
                className={`group flex min-h-14 items-center justify-between gap-3 rounded-xl border px-4 py-3.5 text-left text-sm transition-all duration-150 ${
                  on
                    ? 'border-[#e52d3c]/45 bg-[#e52d3c]/[0.11] text-white'
                    : 'border-white/[0.075] bg-[#121419] text-white/55 hover:border-white/15 hover:text-white/85'
                } focus-visible:border-white/70 focus-visible:shadow-[0_0_0_2px_rgba(255,255,255,0.28)] data-[tv-lit=true]:border-white/70 data-[tv-lit=true]:shadow-[0_0_0_2px_rgba(255,255,255,0.28)]`}
              >
                <span className="truncate font-medium capitalize">{value.replace(/-/g, ' ')}</span>
                <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full border ${on ? 'border-[#e52d3c] bg-[#e52d3c] text-white' : 'border-white/10 text-transparent group-hover:border-white/20'}`}>
                  <Check className="h-3.5 w-3.5" aria-hidden />
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className="mt-8 flex items-center gap-3 border-t border-white/[0.065] pt-6" data-tv-row="preferences-actions">
        <button
          type="button"
          data-tv-focus=""
          disabled={saving || !loaded}
          onClick={() => void finish(sports)}
          className="inline-flex items-center gap-2 rounded-xl bg-white px-5 py-3.5 text-sm font-bold text-[#111216] transition hover:bg-white/90 focus-visible:shadow-[0_0_0_2px_rgba(255,255,255,0.45)] data-[tv-lit=true]:shadow-[0_0_0_2px_rgba(255,255,255,0.45)]"
        >
          {gate ? <ArrowRight className="h-4 w-4" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />}
          {saving ? 'Saving…' : gate ? 'Continue to My Teams' : 'Save settings'}
        </button>
        {gate ? <p className="text-xs text-white/35">You can add or skip teams on the next screen.</p> : null}
      </div>
    </div>
  );
}
