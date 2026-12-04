'use client';

import * as React from 'react';
import Link from 'next/link';
import { CalendarClock, Home, Radio, Search, Settings, Star, Trophy } from 'lucide-react';

// The permanent, remote-first spine of the TV experience.

export interface TvNavItem {
  readonly id: string;
  readonly label: string;
  readonly href: string;
  readonly icon: React.ComponentType<{ className?: string }>;
}

export const TV_NAV: readonly TvNavItem[] = [
  { id: 'home', label: 'Home', href: '/tv', icon: Home },
  { id: 'live', label: 'Live now', href: '/tv/live', icon: Radio },
  { id: 'schedule', label: 'Schedule', href: '/tv/schedule', icon: CalendarClock },
  { id: 'sports', label: 'Sports', href: '/tv/sports', icon: Trophy },
  { id: 'teams', label: 'My teams', href: '/tv/teams', icon: Star },
  { id: 'search', label: 'Search', href: '/tv/search', icon: Search },
  { id: 'settings', label: 'Settings', href: '/tv/preferences', icon: Settings },
];

export function TvSidebar({ active, sport }: { active: string; sport?: string | null }) {
  const scope = (href: string): string => (sport ? `${href}?sport=${encodeURIComponent(sport)}` : href);

  return (
    <nav
      aria-label="TV navigation"
      data-tv-nav=""
      className="fixed inset-y-0 left-0 z-30 flex w-60 flex-col border-r border-white/[0.065] bg-[#0b0c10]/95 px-4 py-6 shadow-[20px_0_70px_rgba(0,0,0,0.16)]"
    >
      <div className="mb-9 flex items-center gap-3 px-2">
        <span className="relative grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-xl bg-[#e52635] text-white shadow-[0_8px_28px_rgba(229,38,53,0.24)]">
          <span className="absolute -right-3 -top-3 h-8 w-8 rounded-full bg-white/15" aria-hidden />
          <span className="relative font-display text-lg font-black italic tracking-[-0.08em]">S</span>
        </span>
        <div className="min-w-0">
          <p className="font-display text-[13px] font-bold leading-none tracking-[0.17em] text-white">STREAMED</p>
          <p className="mt-1.5 flex items-center gap-1.5 text-[9px] font-semibold uppercase tracking-[0.23em] text-white/40">
            Arena <span className="rounded bg-white/[0.07] px-1.5 py-0.5 text-[8px] text-white/65">TV</span>
          </p>
        </div>
      </div>

      <p className="mb-3 px-3 text-[9px] font-semibold uppercase tracking-[0.25em] text-white/25">Browse</p>
      <div className="flex flex-1 flex-col gap-1.5">
        {TV_NAV.map((item) => {
          const on = item.id === active;
          const Icon = item.icon;
          return (
            <Link
              key={item.id}
              href={item.id === 'live' || item.id === 'schedule' ? scope(item.href) : item.href}
              data-tv-focus=""
              data-tv-row={`nav-${item.id}`}
              aria-current={on ? 'page' : undefined}
              className={`group relative flex h-12 items-center gap-3.5 rounded-xl border px-3.5 text-left transition-all duration-200 ${
                on
                  ? 'border-white/[0.07] bg-white/[0.075] text-white'
                  : 'border-transparent text-white/45 hover:bg-white/[0.035] hover:text-white/80'
              } focus-visible:border-white/25 focus-visible:bg-white/[0.09] focus-visible:text-white data-[tv-lit=true]:border-white/20 data-[tv-lit=true]:bg-white/[0.1] data-[tv-lit=true]:text-white`}
            >
              {on ? <span className="absolute -left-4 h-5 w-[3px] rounded-r-full bg-[#ed3443]" aria-hidden /> : null}
              <Icon
                className={`h-[19px] w-[19px] shrink-0 transition-colors ${
                  on ? 'text-[#f05462]' : 'text-white/40 group-hover:text-white/70 group-focus-visible:text-white group-data-[tv-lit=true]:text-white'
                }`}
              />
              <span className={`text-[14px] tracking-[-0.01em] ${on ? 'font-semibold' : 'font-medium'}`}>{item.label}</span>
              {on ? <span className="ml-auto h-1.5 w-1.5 rounded-full bg-[#ed3443]" aria-hidden /> : null}
            </Link>
          );
        })}
      </div>

    </nav>
  );
}
