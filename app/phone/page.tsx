'use client';

import * as React from 'react';
import styles from './phone.module.css';
import Link from 'next/link';
import { Bookmark, CalendarDays, ChevronRight, Radio, RefreshCw, Search, X } from 'lucide-react';
import { useTvBoard } from '@/lib/tv-board';
import { useTvNow } from '@/lib/tv-clock';
import { sportLabel } from '@/lib/tv-model';

const tabs = [['Games', CalendarDays], ['Live', Radio], ['Saved', Bookmark]] as const;
const savedKey = 'arena.savedGames';

function Team({ name, badge }: { name: string; badge: string | null }) {
  const [failed, setFailed] = React.useState(false);
  return (
    <div className="flex items-center gap-3">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-white/[.06] text-xs text-white/70">
        {badge && !failed ? (
          <img src={badge} alt="" loading="lazy" className="h-7 w-7 object-contain" onError={() => setFailed(true)} />
        ) : name.slice(0, 2).toUpperCase()}
      </span>
      <span className="break-words text-[15px] font-semibold leading-5 [overflow-wrap:anywhere]">{name}</span>
    </div>
  );
}

export default function PhoneBoard() {
  const { games, isLoading, isError, refetch } = useTvBoard();
  const now = useTvNow(30);
  const [tab, setTab] = React.useState('Games');
  const [sport, setSport] = React.useState('');
  const [search, setSearch] = React.useState('');
  const [saved, setSaved] = React.useState<string[]>([]);
  React.useEffect(() => {
    try {
      const ids: unknown = JSON.parse(localStorage.getItem(savedKey) || '[]');
      if (Array.isArray(ids)) setSaved(ids.filter(id => typeof id === 'string'));
      setTab(sessionStorage.getItem('arena.tab') || 'Games');
      setSport(sessionStorage.getItem('arena.sport') || '');
      setSearch(sessionStorage.getItem('arena.search') || '');
    } catch { /* Storage may be disabled. */ }
  }, []);
  function bookmark(id: string) {
    const next = saved.includes(id) ? saved.filter(key => key !== id) : [...saved, id];
    setSaved(next);
    try { localStorage.setItem(savedKey, JSON.stringify(next)); } catch { /* Keep in memory. */ }
  }
  function remember() {
    try {
      sessionStorage.setItem('arena.tab', tab);
      sessionStorage.setItem('arena.sport', sport);
      sessionStorage.setItem('arena.search', search);
    } catch { /* Browsing works without storage. */ }
  }

  const sports = Array.from(new Set(games.map(g => g.category).filter(Boolean))).sort();
  const query = search.trim().toLowerCase();
  const matches = games.filter(g => (!sport || g.category === sport)
    && (tab !== 'Saved' || saved.includes(g.streamKey)) && (tab !== 'Live' || g.live)
    && [g.title, g.homeName, g.awayName, g.league, g.category].join(' ').toLowerCase().includes(query))
    .sort((a, b) => Number(b.live) - Number(a.live) || a.kickoff - b.kickoff);
  return (
    <main className={`${styles.board} min-h-[100dvh] bg-[#090a0e] text-white`}>
      <div className="mx-auto max-w-5xl px-4 pb-24 pt-3">
        <header className="flex items-center justify-between">
          <h1 className="text-xl font-black italic tracking-tight">STREAMED <span className="text-[#ff4556]">ARENA</span></h1>
          <button aria-label="Refresh games" className="grid h-12 w-12 place-items-center" onClick={refetch}>
            <RefreshCw size={19} className={isLoading ? 'animate-spin' : ''} />
          </button>
        </header>
        <div className={`${styles.search} my-3 flex h-12 items-center gap-3 rounded-2xl border border-white/10 bg-white/[.045] pl-4 text-white/60`}>
          <Search size={19} />
          <input aria-label="Search games" className="min-w-0 flex-1 bg-transparent text-base text-white outline-none" placeholder="Search teams or leagues" value={search} onChange={e => setSearch(e.target.value)} />
          {search && <button aria-label="Clear search" onClick={() => setSearch('')} className="grid h-12 w-12 place-items-center"><X size={19} /></button>}
        </div>
        <div className={`${styles.filters} -mx-4 flex gap-2 overflow-x-auto px-4 py-1 [scrollbar-width:none]`}>
          {['', ...sports].map(s => (
            <button key={s} aria-pressed={s === sport} className="h-11 shrink-0 rounded-full bg-white/[.065] px-4 text-sm font-semibold text-white/75 aria-pressed:bg-white aria-pressed:text-black" onClick={() => setSport(s)}>
              {s ? sportLabel(s) : 'All sports'}
            </button>
          ))}
        </div>
        <div className={`${styles.heading} mb-4 mt-6 flex items-baseline justify-between`}>
          <h2 className="text-2xl font-bold tracking-tight">{tab} <span className="text-base text-white/45">{matches.length}</span></h2>
          <span className="text-sm text-white/60">{now ? new Date(now * 1000).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) : ''}</span>
        </div>
        {isError && <button onClick={refetch} className="mb-4 w-full rounded-xl bg-red-500/15 p-4 text-sm">Couldn’t refresh games. Tap to retry.</button>}
        {isLoading ? <p role="status">Loading games…</p> : !matches.length && !isError && (
          <div className="py-12 text-center text-white/65">
            {sport || query ? <button className="p-4" onClick={() => { setSport(''); setSearch(''); }}>No matches. Clear filters</button>
              : tab === 'Saved' ? 'Tap a bookmark to save a game here.' : tab === 'Live' ? 'No games are live right now.' : 'No games scheduled.'}
          </div>
        )}
        <div className={`${styles.games} grid gap-3 sm:grid-cols-2 lg:grid-cols-3`}>
          {matches.map(g => (
            <article key={g.streamKey} className="relative rounded-2xl border border-white/[.075] bg-[#15161c]">
              <Link prefetch={false} href={'/phone/watch?id=' + encodeURIComponent(g.streamKey)} onClick={remember} className="block h-full rounded-2xl p-4 active:bg-white/10">
                <div className="flex items-center gap-2 pr-9 text-xs text-white/60">
                  {g.live ? <span className="shrink-0 font-bold uppercase text-[#ff5362]">● Live</span>
                    : <span className="shrink-0 font-semibold text-white/90">{g.kickoff ? new Date(g.kickoff * 1000).toLocaleString(undefined, {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}) : 'TBD'}</span>}
                  <span className="truncate">{g.league}</span>
                </div>
                <div className="mt-4 flex items-center justify-between gap-2">
                  <div className="min-w-0 space-y-2">
                    {g.homeName && g.awayName ? <><Team name={g.homeName} badge={g.homeBadge} /><Team name={g.awayName} badge={g.awayBadge} /></> : <p className="font-semibold [overflow-wrap:anywhere]">{g.title}</p>}
                  </div>
                  <ChevronRight className="shrink-0 text-white/40" size={19} />
                </div>
              </Link>
              <button aria-label={'Save ' + g.title} aria-pressed={saved.includes(g.streamKey)} className="absolute right-1 top-0 grid h-12 w-12 place-items-center text-white/55 aria-pressed:text-[#ff5362]" onClick={() => bookmark(g.streamKey)}>
                <Bookmark size={19} fill={saved.includes(g.streamKey) ? 'currentColor' : 'none'} />
              </button>
            </article>
          ))}
        </div>
      </div>
      <nav className="fixed inset-x-0 bottom-0 flex justify-center border-t border-white/10 bg-[#101116]">
        {tabs.map(([name, Icon]) => (
          <button key={name} aria-pressed={tab === name} className="flex h-16 max-w-48 flex-1 flex-col items-center justify-center gap-1 text-xs font-semibold text-white/55 aria-pressed:text-[#ff5362]" onClick={() => { setTab(name); window.scrollTo(0, 0); }}>
            <Icon size={21} />{name}
          </button>
        ))}
      </nav>
    </main>
  );
}
