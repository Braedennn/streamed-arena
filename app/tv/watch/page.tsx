'use client';

import * as React from 'react';
import { Suspense } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { AlertCircle, ArrowLeft, Loader2, RotateCcw } from 'lucide-react';
import { IPhonePlayer } from '@/components/tv/IPhonePlayer';
import { TvPlayer } from '@/components/tv/TvPlayer';
import { TvMatchBackdrop } from '@/components/tv/TvMatchBackdrop';
import type { TvGame } from '@/components/tv/TvGameCard';
import { tvGoBack } from '@/components/tv/SpatialNav';
import { useMediaReady, useServerPool } from '@/lib/servers';
import { useTvBoard } from '@/lib/tv-board';
import { useTvNow } from '@/lib/tv-clock';
import type { ServerCandidate } from '@/lib/types';
import { countdownLabel } from '@/lib/tv-model';

const HEARTBEAT_MS = 10_000;

function watchSession(): string {
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2);
  return `tv-${Date.now().toString(36)}-${random}`;
}

function WatchLoading() {
  return (
    <div className="grid min-h-[100dvh] place-items-center bg-black">
      <Loader2 className="h-7 w-7 animate-spin text-[#e52d3c]" aria-label="Loading" />
    </div>
  );
}

export default function TvWatch() {
  return (
    <Suspense fallback={<WatchLoading />}>
      <TvWatchInner />
    </Suspense>
  );
}

function WatchMessage({
  title,
  message,
  countdown,
  error = false,
  onRetry,
  game = null,
}: {
  title: string;
  message: string;
  countdown?: string;
  error?: boolean;
  onRetry?: () => void;
  game?: TvGame | null;
}) {
  if (usePathname() === '/phone/watch') {
    return (
      <main className="grid min-h-[100dvh] place-items-center bg-[#090a0e] p-5 text-center text-white">
        <div className="max-w-md" role={error ? 'alert' : 'status'}>
          <p className="text-xs font-bold uppercase tracking-widest text-red-400">{game?.league || 'Streamed Arena'}</p>
          <h1 className="mt-3 text-xl font-bold">{game?.title || title}</h1>
          <p className="mt-3 text-sm text-white/70">{message}</p>
          {countdown && <p className="mt-3 font-mono text-3xl" aria-label={`Starts in ${countdown}`}>{countdown}</p>}
          <div className="mt-6 flex flex-wrap justify-center gap-3 text-sm font-semibold">
            <button className="flex h-12 items-center gap-2 rounded-xl bg-white/10 px-5" onClick={tvGoBack}><ArrowLeft size={18} /> Games</button>
            {onRetry && <button className="h-12 rounded-xl bg-red-600 px-5" onClick={onRetry}>Try again</button>}
          </div>
        </div>
      </main>
    );
  }
  return (
    <div className="relative grid min-h-[100dvh] place-items-center overflow-hidden bg-black px-10 text-center">
      {game ? (
        <TvMatchBackdrop game={game} />
      ) : (
        <div className="absolute left-1/2 top-1/2 h-[32rem] w-[32rem] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#7a1622]/10 blur-[100px]" aria-hidden />
      )}
      <div className={`${game ? 'absolute inset-x-0 bottom-0 mx-auto pb-10' : 'relative'} flex max-w-2xl flex-col items-center`} role={error ? 'alert' : 'status'}>
        {game ? null : (
          <>
            <div className={`mb-7 grid h-14 w-14 place-items-center rounded-2xl ${error ? 'border border-[#e52d3c]/25 bg-[#e52d3c]/10 text-[#f16b77]' : 'bg-[#e52635] text-white shadow-[0_12px_45px_rgba(229,38,53,0.25)]'}`}>
              {error ? <AlertCircle className="h-6 w-6" aria-hidden /> : <span className="font-display text-2xl font-black italic">S</span>}
            </div>
            <p className="font-display text-[2rem] font-semibold tracking-[-0.035em] text-white">{title}</p>
          </>
        )}
        <div className="mt-5 flex items-center justify-center gap-3 text-white/45">
          {!error && !countdown && !onRetry ? <Loader2 className="h-4 w-4 animate-spin text-[#ed4352]" aria-hidden /> : null}
          <p className="text-[11px] font-semibold uppercase tracking-[0.2em]">{message}</p>
        </div>
        {countdown ? (
          <div className="mt-8 min-w-64 rounded-2xl border border-white/[0.08] bg-white/[0.035] px-8 py-5">
            <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-white/35">Starts in</p>
            <p className="mt-2 font-mono text-4xl font-medium tabular-nums text-white">{countdown}</p>
          </div>
        ) : null}
        <div className="mt-10 flex items-center justify-center gap-3">
          <div
            role="button"
            tabIndex={0}
            data-tv-focus=""
            data-tv-back=""
            data-tv-entry={onRetry ? undefined : ''}
            onClick={tvGoBack}
            className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.035] px-5 py-3 text-sm font-semibold text-white/60 focus-visible:border-white focus-visible:text-white data-[tv-lit=true]:border-white data-[tv-lit=true]:text-white"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
            Back to browse
          </div>
          {onRetry ? (
            <div
              role="button"
              tabIndex={0}
              data-tv-focus=""
              data-tv-entry=""
              onClick={onRetry}
              className="inline-flex items-center gap-2 rounded-xl bg-white px-5 py-3 text-sm font-bold text-[#111216]"
            >
              <RotateCcw className="h-4 w-4" aria-hidden />
              Try again
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function TvWatchInner() {
  const params = useSearchParams();
  const [iphone, setIphone] = React.useState(false);
  React.useEffect(() => { setIphone(navigator.userAgent.includes('ArenaIOS')); }, []);
  const key = params.get('id') ?? '';
  const pool = useServerPool(key || null);
  const { games } = useTvBoard();
  const now = useTvNow(1);
  const [session] = React.useState(watchSession);
  const lastGoodRef = React.useRef<ServerCandidate | null>(null);
  const [resolveSlow, setResolveSlow] = React.useState(false);

  const boardRow = games.find((game) => game.streamKey === key) ?? null;

  React.useEffect(() => {
    lastGoodRef.current = null;
    setResolveSlow(false);
  }, [key]);

  React.useEffect(() => {
    if (!key) return;
    const pending = new Set<Promise<void>>();
    const subscribe = () => {
      const request = fetch(`/api/media/subscribe?key=${encodeURIComponent(key)}&session=${session}`, { method: 'POST' })
        .then(() => undefined)
        .catch(() => undefined);
      pending.add(request);
      void request.finally(() => pending.delete(request));
    };
    subscribe();
    const timer = window.setInterval(subscribe, HEARTBEAT_MS);
    const goodbye = () => {
      void fetch(`/api/media/subscribe?key=${encodeURIComponent(key)}&session=${session}`, {
        method: 'DELETE',
        keepalive: true,
      }).catch(() => undefined);
    };
    window.addEventListener('pagehide', goodbye);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('pagehide', goodbye);
      // A heartbeat already on the wire must not recreate this watcher after
      // Back has removed it. Say goodbye again once those requests settle.
      const inFlight = [...pending];
      goodbye();
      if (inFlight.length > 0) void Promise.allSettled(inFlight).then(goodbye);
    };
  }, [key, session]);

  const server = pool.servers[0] ?? null;
  React.useEffect(() => {
    if (!server) return;
    if (server.state !== 'error') {
      lastGoodRef.current = server;
    }
  }, [server]);

  const candidate = server?.state === 'error' ? null : server;
  const shown = candidate ?? lastGoodRef.current;
  const { ready: hasMedia, bufferSeconds, recheck, playbackUrl: url } = useMediaReady(key, shown);
  const title = boardRow?.title || shown?.backendLabel || '';
  const kickoff = boardRow?.kickoff ?? 0;
  const isUpcoming = kickoff > now;

  // Provider fallback can take a few seconds (for example when the primary
  // feed is rejected for language and another provider is still warming).
  // Do not flash "could not resolve" during that normal warm-up window.
  React.useEffect(() => {
    if (!key || isUpcoming || hasMedia || pool.state === 'refused') {
      setResolveSlow(false);
      return;
    }
    const timer = window.setTimeout(() => setResolveSlow(true), 35_000);
    return () => window.clearTimeout(timer);
  }, [key, isUpcoming, hasMedia, pool.state === 'refused']);

  const retry = React.useCallback(() => {
    // Let the server decide whether the upstream is actually dead. Dropping
    // the current door from the player caused healthy feeds to be rotated
    // away and the player to restart in a loop.
    pool.refresh();
  }, [pool.refresh]);

  if (!key) {
    return <WatchMessage title="Match not found" message="This watch link is missing its match" error onRetry={undefined} />;
  }
  if (!shown && pool.state === 'refused') {
    return <WatchMessage title={title || 'Coverage unavailable'} message="This match is not carried by the TV scrapers" error />;
  }
  if (!shown || !url || !hasMedia) {
    return (
      <WatchMessage
        title={title || 'Preparing your match'}
        message={bufferSeconds ? `Preparing playback · ${bufferSeconds}s buffered`
          : isUpcoming ? 'Waiting for coverage · Playback will start automatically'
          : resolveSlow ? 'No video available yet · Checking automatically'
          : shown || pool.state === 'waiting' ? 'Waiting for coverage to begin' : 'Finding the best available feed'}
        onRetry={resolveSlow && !isUpcoming && !bufferSeconds ? retry : undefined}
        countdown={isUpcoming && !bufferSeconds ? countdownLabel(kickoff, now) : undefined}
        game={boardRow}
      />
    );
  }

  if (iphone) return <IPhonePlayer src={url} title={title} onStarved={recheck} />;
  return (
    <div className="relative min-h-[100dvh] w-full bg-black">
      <TvPlayer
        src={url}
        title={title}
        kicker={[boardRow?.league, shown.quality].filter(Boolean).join(' · ')}
        game={boardRow}
        onError={retry}
        onStarved={recheck}
      />
    </div>
  );
}
