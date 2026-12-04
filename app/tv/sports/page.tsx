'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { ArrowUpRight, Trophy } from 'lucide-react';
import { useTvBoard } from '@/lib/tv-board';
import { TvPageHeader } from '@/components/tv/TvPageHeader';
import { TvBoardError, TvRailEmpty } from '@/components/tv/TvRail';

export default function TvSports() {
  const router = useRouter();
  const { games, isLoading, isError, refetch } = useTvBoard();

  const sports = React.useMemo(() => {
    const order: { id: string; label: string; count: number; live: number }[] = [];
    for (const game of games) {
      const id = (game.category || 'other').toLowerCase();
      const entry = order.find((row) => row.id === id);
      if (entry) {
        entry.count += 1;
        if (game.live) entry.live += 1;
      } else {
        order.push({ id, label: id.replace(/-/g, ' '), count: 1, live: game.live ? 1 : 0 });
      }
    }
    return order.sort((a, b) => b.live - a.live || b.count - a.count);
  }, [games]);

  return (
    <div className="pb-24">
      <TvPageHeader
        eyebrow="Explore"
        title="Sports"
        description="Choose a sport to see every live and upcoming match."
      />

      {isLoading && sports.length === 0 ? (
        <div className="grid grid-cols-3 gap-5">
          {Array.from({ length: 9 }, (_, index) => (
            <div key={index} className="skeleton h-40 rounded-[22px] bg-white/[0.045]" />
          ))}
        </div>
      ) : isError && sports.length === 0 ? (
        <TvBoardError onRetry={refetch} />
      ) : sports.length === 0 ? (
        <TvRailEmpty title="Sports" hint="No sports are on the board right now." />
      ) : (
        <div className="grid grid-cols-3 gap-5">
          {sports.map((sport, index) => (
            <button
              key={sport.id}
              type="button"
              data-tv-focus=""
              data-tv-entry={index === 0 ? '' : undefined}
              data-tv-row={`sports-${Math.floor(index / 3)}`}
              onClick={() => router.push(`/tv/sports/${sport.id}`)}
              className="group relative min-h-40 overflow-hidden rounded-[22px] border border-white/[0.08] bg-[#121419] p-5 text-left shadow-[0_12px_35px_rgba(0,0,0,0.12)] transition-all duration-200 hover:border-white/20 hover:bg-[#16181e] focus-visible:border-white/70 focus-visible:shadow-[0_0_0_2px_rgba(255,255,255,0.28),0_18px_50px_rgba(0,0,0,0.35)] data-[tv-lit=true]:border-white/70 data-[tv-lit=true]:shadow-[0_0_0_2px_rgba(255,255,255,0.28),0_18px_50px_rgba(0,0,0,0.35)]"
            >
              <div className="absolute -bottom-16 -right-12 h-40 w-40 rounded-full bg-white/[0.018] ring-1 ring-white/[0.035]" aria-hidden />
              <div className="relative flex items-start justify-between">
                <span className="grid h-11 w-11 place-items-center rounded-xl border border-white/[0.07] bg-white/[0.045] text-white/55 transition-colors group-hover:text-white group-focus-visible:bg-white group-focus-visible:text-[#111216] group-data-[tv-lit=true]:bg-white group-data-[tv-lit=true]:text-[#111216]">
                  <Trophy className="h-5 w-5" aria-hidden />
                </span>
                {sport.live > 0 ? (
                  <span className="inline-flex items-center gap-1.5 rounded-md bg-[#e62b3b]/10 px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-[#f16b77] ring-1 ring-[#e62b3b]/20">
                    <span className="h-1.5 w-1.5 rounded-full bg-[#ed4352]" aria-hidden />
                    {sport.live} live
                  </span>
                ) : null}
              </div>
              <div className="relative mt-6 flex items-end justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-semibold capitalize tracking-[-0.025em] text-white/90">{sport.label}</h2>
                  <p className="mt-1.5 text-xs text-white/35">{sport.count} {sport.count === 1 ? 'match' : 'matches'}</p>
                </div>
                <ArrowUpRight className="h-5 w-5 text-white/20 transition-all group-hover:text-white/60 group-focus-visible:translate-x-0.5 group-focus-visible:text-white group-data-[tv-lit=true]:translate-x-0.5 group-data-[tv-lit=true]:text-white" aria-hidden />
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
