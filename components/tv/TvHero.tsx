'use client';

import * as React from 'react';
import { CalendarClock, Play } from 'lucide-react';
import { countdownLabel, startedLabel, type TvGame } from './TvGameCard';
import { useTvNow } from '@/lib/tv-clock';

interface TvHeroProps {
  readonly game: TvGame;
  readonly onOpen?: (game: TvGame) => void;
}

function HeroBadge({ src, name }: { src: string | null; name: string }) {
  return (
    <span className="grid h-[4.75rem] w-[4.75rem] place-items-center rounded-full border border-white/10 bg-black/15 shadow-[0_16px_40px_rgba(0,0,0,0.22)] xl:h-20 xl:w-20">
      {src ? (
        <img src={src} alt={name} className="h-[68%] w-[68%] object-contain drop-shadow-[0_8px_20px_rgba(0,0,0,0.45)]" />
      ) : (
        <span className="text-xl font-bold text-white/55">{name.slice(0, 2).toUpperCase()}</span>
      )}
    </span>
  );
}

function kickoffLabel(kickoff: number): string {
  if (!kickoff) return 'Start time to be confirmed';
  const date = new Date(kickoff * 1000);
  const today = new Date();
  const tomorrow = new Date(today.getTime() + 86_400_000);
  const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  const day = sameDay(date, today)
    ? 'Today'
    : sameDay(date, tomorrow)
      ? 'Tomorrow'
      : date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  return `${day} · ${date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}

export function TvHero({ game, onOpen }: TvHeroProps) {
  const now = useTvNow(game.live ? 30 : 1);
  return (
    <section className="relative isolate overflow-hidden rounded-[26px] border border-white/[0.085] bg-[#141519] shadow-[0_24px_80px_rgba(0,0,0,0.22)]">
      <div className={`absolute inset-0 ${game.live ? 'bg-[linear-gradient(102deg,#17181d_0%,#17181d_40%,#42141c_78%,#661521_115%)]' : 'bg-[linear-gradient(102deg,#17181d_0%,#17181d_44%,#252b35_100%)]'}`} />
      <div className="absolute inset-0 bg-[radial-gradient(70%_140%_at_100%_0%,rgba(255,255,255,0.075),transparent_62%)]" />
      <div className="absolute -right-24 -top-44 h-[32rem] w-[32rem] rounded-full border border-white/[0.055]" aria-hidden />
      <div className="absolute -right-4 -top-28 h-[23rem] w-[23rem] rounded-full border border-white/[0.045]" aria-hidden />
      <div className="absolute bottom-0 left-0 h-[2px] w-full bg-gradient-to-r from-[#e52d3c] via-[#e52d3c]/25 to-transparent" aria-hidden />

      <div className="relative flex min-h-[18.5rem] items-center gap-8 px-9 py-8 xl:min-h-[20rem] xl:px-11 xl:py-9">
        <div className="min-w-0 flex-1">
          <div className="mb-5 flex flex-wrap items-center gap-3">
            {game.live ? (
              <span className="inline-flex items-center gap-2 rounded-md bg-[#e62b3b] px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-[0.16em] text-white shadow-[0_6px_24px_rgba(230,43,59,0.25)]">
                <span className="h-1.5 w-1.5 rounded-full bg-white" aria-hidden />
                Live now
              </span>
            ) : (
              <span className="inline-flex items-center gap-2 rounded-md border border-white/10 bg-white/[0.055] px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-white/65">
                <CalendarClock className="h-3.5 w-3.5" aria-hidden />
                Up next
              </span>
            )}
            <span className="text-[10px] font-semibold uppercase tracking-[0.2em] text-white/40">Featured match</span>
          </div>

          <p className="mb-3 truncate text-xs font-medium uppercase tracking-[0.13em] text-white/45">{game.league || game.category}</p>
          <h1 className="max-w-[42rem] font-display text-[2rem] font-semibold leading-[1.12] tracking-[-0.04em] text-white xl:text-[2.5rem]">
            {game.title}
          </h1>

          <div className="mt-6 flex items-center gap-5">
            <HeroBadge src={game.homeBadge} name={game.homeName} />
            <span aria-hidden className="text-[10px] font-bold uppercase tracking-[0.2em] text-white/25">vs</span>
            <HeroBadge src={game.awayBadge} name={game.awayName} />
            <div className="ml-2 border-l border-white/10 pl-5">
              <p className="text-sm font-medium text-white/75">{game.live ? 'On air now' : kickoffLabel(game.kickoff)}</p>
              <p className="mt-1.5 text-xs tabular-nums text-white/35">
                {game.live ? startedLabel(game.kickoff, now) : `Starts in ${countdownLabel(game.kickoff, now).toLowerCase()}`}
              </p>
            </div>
          </div>
        </div>

        <div className="relative flex w-[12.5rem] shrink-0 flex-col items-stretch gap-4 self-end pb-1">
          <button
            type="button"
            data-tv-focus=""
            data-tv-entry=""
            data-tv-row="hero"
            onClick={() => onOpen?.(game)}
            className="inline-flex items-center justify-center gap-3 rounded-xl border border-white bg-white px-6 py-3.5 text-sm font-bold text-[#111216] shadow-[0_14px_40px_rgba(0,0,0,0.25)] transition-all duration-200 hover:bg-white/90 focus-visible:shadow-[0_0_0_2px_rgba(255,255,255,0.45),0_16px_45px_rgba(0,0,0,0.35)] data-[tv-lit=true]:shadow-[0_0_0_2px_rgba(255,255,255,0.45),0_16px_45px_rgba(0,0,0,0.35)]"
          >
            <Play className="h-4 w-4 fill-current" aria-hidden />
            {game.live ? 'Watch live' : 'View match'}
          </button>
        </div>
      </div>
    </section>
  );
}
