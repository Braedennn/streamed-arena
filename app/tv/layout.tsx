'use client';

import * as React from 'react';
import { Suspense } from 'react';
import { usePathname, useParams, useSearchParams } from 'next/navigation';
import { TvSidebar } from '@/components/tv/TvSidebar';
import { useSpatialNav } from '@/components/tv/SpatialNav';
import { UpdatePopup } from '@/components/updater/UpdatePopup';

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

function TvBackground() {
  return (
    <div className="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden>
      <div className="absolute -right-[12rem] -top-[24rem] h-[48rem] w-[48rem] rounded-full bg-[radial-gradient(circle,rgba(114,17,29,0.09)_0%,rgba(114,17,29,0)_70%)]" />
      <div className="absolute bottom-[-28rem] left-[18rem] h-[46rem] w-[46rem] rounded-full bg-[radial-gradient(circle,rgba(36,50,74,0.055)_0%,rgba(36,50,74,0)_70%)]" />
    </div>
  );
}

export default function TvLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <TvLayoutInner>{children}</TvLayoutInner>
      <UpdatePopup />
    </>
  );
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
    <div className="relative min-h-[100dvh] w-full overflow-x-hidden bg-[#08090c] text-white">
      <TvBackground />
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
