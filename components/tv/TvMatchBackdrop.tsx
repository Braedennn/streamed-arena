'use client';

import * as React from 'react';
import type { TvGame } from './TvGameCard';

function ArtworkBadge({ src, name }: { src: string | null; name: string }) {
  const [failed, setFailed] = React.useState(false);
  React.useEffect(() => setFailed(false), [src]);

  return (
    <span className="grid h-28 w-28 place-items-center rounded-full border border-white/10 bg-white/[0.055] shadow-[0_18px_55px_rgba(0,0,0,0.4)] xl:h-36 xl:w-36">
      {src && !failed ? (
        <img
          src={src}
          alt=""
          className="h-[68%] w-[68%] object-contain drop-shadow-[0_8px_20px_rgba(0,0,0,0.5)]"
          decoding="async"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="font-display text-3xl font-bold tracking-tight text-white/50">
          {name ? name.slice(0, 2).toUpperCase() : '?'}
        </span>
      )}
    </span>
  );
}

/** The selected match remains visible while its local stream is prepared. */
export function TvMatchBackdrop({ game }: { game: TvGame | null }) {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden bg-black" aria-hidden>
      <div className="absolute inset-0 bg-[radial-gradient(75%_90%_at_50%_30%,rgba(116,24,37,0.2)_0%,rgba(0,0,0,0)_70%)]" />
      {game ? (
        <div className="absolute inset-x-0 top-[8%] flex flex-col items-center px-12 text-center">
          <div className="flex items-center justify-center gap-8 xl:gap-12">
            <ArtworkBadge src={game.homeBadge} name={game.homeName} />
            <span className="text-xs font-bold uppercase tracking-[0.28em] text-white/25">vs</span>
            <ArtworkBadge src={game.awayBadge} name={game.awayName} />
          </div>
          <p className="mt-6 max-w-4xl font-display text-[2rem] font-semibold tracking-[-0.035em] text-white/90">
            {game.title}
          </p>
          <p className="mt-2 text-[10px] font-semibold uppercase tracking-[0.22em] text-white/35">
            {game.league || game.category}
          </p>
        </div>
      ) : null}
      <div className="absolute inset-x-0 bottom-0 h-2/5 bg-gradient-to-t from-black via-black/75 to-transparent" />
    </div>
  );
}
