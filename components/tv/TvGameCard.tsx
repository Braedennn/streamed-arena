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
          draggable={false}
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

function CardTime({ kickoff, live, ended }: { kickoff: number; live: boolean; ended: boolean }) {
  // Only this tiny leaf ticks every 30 seconds. The card itself and its images
  // never re-render on the clock.
  const now = useTvNow(30);
  const time = live || ended ? startedLabel(kickoff, now) : countdownLabel(kickoff, now);
  return <span className="text-[10px] font-medium tabular-nums text-white/45">{time}</span>;
}

export const TvGameCard = React.memo(function TvGameCard({ game, onOpen, row, feature, entry }: TvGameCardProps) {
  const ended = !game.live && game.kickoff > 0 && game.kickoff <= Date.now() / 1000 - 15 * 60;
  const status = game.live ? 'Live now' : ended ? 'Earlier match' : 'Upcoming match';

  return (
    <div
      role="button"
      tabIndex={0}
      data-tv-focus=""
      data-tv-entry={entry ? '' : undefined}
      data-tv-row={row}
      onClick={() => onOpen?.(game)}
      className="tv-card group block w-full rounded-[18px] text-left outline-none"
      aria-label={`${game.title}, ${game.league || game.category}, ${status}`}
    >
      <div
        className={`tv-card-frame relative overflow-hidden rounded-[16px] border border-white/[0.085] ${
          game.live ? 'bg-[#1a1417]' : 'bg-[#14161b]'
        } ${feature ? 'aspect-[16/10]' : 'aspect-video'}`}
      >
        <div className="absolute inset-x-4 top-4 flex items-center justify-between gap-3">
          {game.live ? (
            <span className="inline-flex items-center gap-1.5 rounded-md bg-[#e62b3b] px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-white">
              <span className="h-1.5 w-1.5 rounded-full bg-white" aria-hidden />
              Live
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-black/20 px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-white/55">
              <Clock3 className="h-3 w-3" aria-hidden />
              {ended ? 'Earlier' : 'Upcoming'}
            </span>
          )}
          <CardTime kickoff={game.kickoff} live={game.live} ended={ended} />
        </div>

        <div className="absolute inset-0 flex items-center justify-center gap-5 px-6 pb-1 pt-5">
          <Badge src={game.homeBadge} name={game.homeName} big={feature} />
          <span aria-hidden className="text-[9px] font-bold uppercase tracking-[0.2em] text-white/25">vs</span>
          <Badge src={game.awayBadge} name={game.awayName} big={feature} />
        </div>
      </div>

      <div className="px-1 pt-3.5">
        <div className="flex items-center gap-2">
          <p className="min-w-0 flex-1 truncate text-[15px] font-semibold tracking-[-0.015em] text-white/85 group-data-[tv-lit=true]:text-white">
            {game.title}
          </p>
          <ChevronRight
            className="h-4 w-4 shrink-0 text-white/70 opacity-0 group-data-[tv-lit=true]:opacity-100"
            aria-hidden
          />
        </div>
        <p className="mt-1.5 truncate text-xs font-medium text-white/35">{game.league || game.category}</p>
      </div>
    </div>
  );
});
