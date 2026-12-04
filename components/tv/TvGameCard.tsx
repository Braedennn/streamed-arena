'use client';

import * as React from 'react';
import { ChevronRight, Clock3 } from 'lucide-react';
import { useTvNow } from '@/lib/tv-clock';
import { countdownLabel, startedLabel } from '@/lib/tv-model';

export { countdownLabel, startedLabel } from '@/lib/tv-model';

export interface TvGame {
  readonly streamKey: string;
  readonly title: string;
  readonly league: string;
  readonly category: string;
  /** Unix seconds, 0 when the board does not say. */
  readonly kickoff: number;
  readonly live: boolean;
  readonly homeBadge: string | null;
  readonly awayBadge: string | null;
  readonly homeName: string;
  readonly awayName: string;
}

function Badge({ src, name, big }: { src: string | null; name: string; big?: boolean }) {
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => setFailed(false), [src]);
  const size = big ? 'h-20 w-20' : 'h-16 w-16 xl:h-[4.5rem] xl:w-[4.5rem]';
  return (
    <span
      aria-hidden
      className={`grid ${size} place-items-center rounded-full border border-white/[0.08] bg-white/[0.055] shadow-[0_12px_30px_rgba(0,0,0,0.2)]`}
    >
      {src && !failed ? (
        <img
          src={src}
          alt=""
          className="h-[72%] w-[72%] object-contain"
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className={`${big ? 'text-xl' : 'text-base'} font-bold tracking-tight text-white/55`}>
          {name ? name.slice(0, 2).toUpperCase() : '?'}
        </span>
      )}
    </span>
  );
}

interface TvGameCardProps {
  readonly game: TvGame;
  readonly onOpen?: (game: TvGame) => void;
  readonly row: string;
  readonly feature?: boolean;
  readonly entry?: boolean;
}

export const TvGameCard = React.memo(function TvGameCard({ game, onOpen, row, feature, entry }: TvGameCardProps) {
  // Dense rails do not need one-second countdown precision. The hero and the
  // watch page still tick every second; cards settle for two updates a minute.
  const now = useTvNow(30);
  const ended = !game.live && game.kickoff > 0 && game.kickoff <= now - 15 * 60;
  const time = game.live || ended
    ? startedLabel(game.kickoff, now)
    : countdownLabel(game.kickoff, now);
  const status = game.live ? 'Live now' : ended ? 'Earlier match' : `Starts in ${time}`;

  return (
    <button
      type="button"
      data-tv-focus=""
      data-tv-entry={entry ? '' : undefined}
      data-tv-row={row}
      onClick={() => onOpen?.(game)}
      className="group block w-full rounded-[22px] text-left outline-none"
      aria-label={`${game.title}, ${game.league || game.category}, ${status}`}
    >
      <div
        className={`relative overflow-hidden rounded-[20px] border border-white/[0.085] bg-[#14161b] shadow-[0_12px_35px_rgba(0,0,0,0.16)] transition-colors duration-150 ${
          feature ? 'aspect-[16/10]' : 'aspect-video'
        } group-hover:border-white/20 group-focus-visible:border-white/70 group-focus-visible:shadow-[0_0_0_2px_rgba(255,255,255,0.28),0_20px_55px_rgba(0,0,0,0.5)] group-data-[tv-lit=true]:border-white/75 group-data-[tv-lit=true]:shadow-[0_0_0_2px_rgba(255,255,255,0.28),0_20px_55px_rgba(0,0,0,0.5)]`}
      >
        <div className={`absolute inset-0 ${game.live ? 'bg-[radial-gradient(110%_130%_at_85%_0%,rgba(166,27,42,0.27)_0%,rgba(20,22,27,0)_62%)]' : 'bg-[radial-gradient(110%_130%_at_85%_0%,rgba(79,91,112,0.16)_0%,rgba(20,22,27,0)_62%)]'}`} />
        <div className="absolute -bottom-24 -right-14 h-52 w-52 rounded-full border border-white/[0.035]" aria-hidden />
        <div className="absolute -bottom-16 -right-8 h-36 w-36 rounded-full border border-white/[0.035]" aria-hidden />

        <div className="absolute inset-x-4 top-4 flex items-center justify-between gap-3">
          {game.live ? (
            <span className="inline-flex items-center gap-1.5 rounded-md bg-[#e62b3b] px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-white shadow-[0_5px_20px_rgba(230,43,59,0.22)]">
              <span className="h-1.5 w-1.5 rounded-full bg-white" aria-hidden />
              Live
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-black/20 px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-white/55">
              <Clock3 className="h-3 w-3" aria-hidden />
              {ended ? 'Earlier' : 'Upcoming'}
            </span>
          )}
          <span className="text-[10px] font-medium tabular-nums text-white/45">{time}</span>
        </div>

        <div className="absolute inset-0 flex items-center justify-center gap-5 px-6 pb-1 pt-5">
          <Badge src={game.homeBadge} name={game.homeName} big={feature} />
          <span aria-hidden className="text-[9px] font-bold uppercase tracking-[0.2em] text-white/25">vs</span>
          <Badge src={game.awayBadge} name={game.awayName} big={feature} />
        </div>
      </div>

      <div className="px-1 pt-3.5">
        <div className="flex items-center gap-2">
          <p className="min-w-0 flex-1 truncate text-[15px] font-semibold tracking-[-0.015em] text-white/85 transition-colors group-hover:text-white group-focus-visible:text-white group-data-[tv-lit=true]:text-white">
            {game.title}
          </p>
          <ChevronRight className="h-4 w-4 shrink-0 text-white/70 opacity-0 transition-opacity group-focus-visible:opacity-100 group-data-[tv-lit=true]:opacity-100" aria-hidden />
        </div>
        <p className="mt-1.5 truncate text-xs font-medium text-white/35">{game.league || game.category}</p>
      </div>
    </button>
  );
});
