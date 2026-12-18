'use client';

import * as React from 'react';
import { Suspense } from 'react';
import { usePathname, useParams, useSearchParams } from 'next/navigation';
import { TvSidebar } from '@/components/tv/TvSidebar';
import { useSpatialNav } from '@/components/tv/SpatialNav';

const ACTIVE: { prefix: string; id: string }[] = [
  { prefix: '/tv/preferences', id: 'settings' },
  { prefix: '/tv/search', id: 'search' },
  { prefix: '/tv/teams', id: 'teams' },
  { prefix: '/tv/sports', id: 'sports' },
  { prefix: '/tv/schedule', id: 'schedule' },
  { prefix: '/tv/live', id: 'live' },
  { prefix: '/tv/watch', id: 'home' },
  { prefix: '/tv', id: 'home' },
];

export default function TvLayout({ children }: { children: React.ReactNode }) {
  return <TvLayoutInner>{children}</TvLayoutInner>;
}

function TvSidebarScoped({ active, pathSport }: { active: string; pathSport: string | null }) {
  const search = useSearchParams();
  return <TvSidebar active={active} sport={pathSport ?? search.get('sport')} />;
}

function TvLayoutInner({ children }: { children: React.ReactNode }) {
  useSpatialNav();
  const pathname = usePathname() ?? '/tv';
  const params = useParams();
  const pathSport = typeof params.sport === 'string' ? params.sport : null;

  const watching = pathname.startsWith('/tv/watch');
  if (watching) return <main className="min-h-[100dvh] w-full bg-black">{children}</main>;

  const active = ACTIVE.find((entry) => pathname.startsWith(entry.prefix))?.id ?? 'home';

  return (
    <div className="tv-shell relative min-h-[100dvh] w-full overflow-x-hidden bg-[#08090c] text-white">
      <Suspense fallback={<TvSidebar active={active} sport={pathSport} />}>
        <TvSidebarScoped active={active} pathSport={pathSport} />
      </Suspense>
      <div className="relative pl-60">
        <main data-tv-main="" className="mx-auto min-h-[100dvh] w-full max-w-[1800px] px-8 py-7 xl:px-10 2xl:px-14">
          {children}
        </main>
      </div>
    </div>
  );
}
