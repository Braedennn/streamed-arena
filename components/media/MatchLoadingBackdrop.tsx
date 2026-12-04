'use client';

import { SafeImage } from '@/components/media/SafeImage';
import { badgeUrl } from '@/lib/api';
import type { Team } from '@/lib/types';
import { initials } from '@/lib/utils';

interface MatchLoadingBackdropProps {
  title: string;
  category?: string;
  home: Team | null;
  away: Team | null;
}

function BackdropBadge({ team }: { team: Team | null }) {
  const name = team?.name ?? '';
  return (
    <span className="grid h-14 w-14 place-items-center rounded-full border border-white/10 bg-white/[0.055] shadow-[0_14px_40px_rgba(0,0,0,0.4)] sm:h-20 sm:w-20">
      <SafeImage
        src={badgeUrl(team?.badge)}
        alt={name || 'Team'}
        width={64}
        height={64}
        fallbackText={initials(name)}
        className="h-[68%] w-[68%] rounded-full border-0 bg-transparent"
        fallbackClassName="text-sm text-white/50"
        imgClassName="object-contain drop-shadow-[0_6px_16px_rgba(0,0,0,0.5)]"
      />
    </span>
  );
}

/** Keeps the selected matchup on screen while the local stream is prepared. */
export function MatchLoadingBackdrop({ title, category = '', home, away }: MatchLoadingBackdropProps) {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden bg-black" aria-hidden>
      <div className="absolute inset-0 bg-[radial-gradient(75%_90%_at_50%_30%,rgba(116,24,37,0.2)_0%,rgba(0,0,0,0)_70%)]" />
      <div className="absolute inset-x-0 top-[8%] flex flex-col items-center px-6 text-center">
        <div className="flex items-center justify-center gap-5 sm:gap-8">
          <BackdropBadge team={home} />
          <span className="text-[9px] font-bold uppercase tracking-[0.24em] text-white/25">vs</span>
          <BackdropBadge team={away} />
        </div>
        <p className="mt-3 line-clamp-2 max-w-2xl font-display text-sm font-semibold tracking-[-0.025em] text-white/90 sm:mt-5 sm:text-xl">
          {title}
        </p>
        {category ? (
          <p className="mt-1.5 text-[8px] font-semibold uppercase tracking-[0.2em] text-white/35 sm:text-[9px]">
            {category.replaceAll('-', ' ')}
          </p>
        ) : null}
      </div>
      <div className="absolute inset-x-0 bottom-0 h-2/5 bg-gradient-to-t from-black via-black/75 to-transparent" />
    </div>
  );
}
