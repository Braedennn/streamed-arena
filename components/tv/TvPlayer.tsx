'use client';

import * as React from 'react';
import { ArrowLeft, Loader2, Pause, Play } from 'lucide-react';
import type HlsType from 'hls.js';
import { tvGoBack } from './SpatialNav';
import type { TvGame } from './TvGameCard';
import { TvMatchBackdrop } from './TvMatchBackdrop';
import { bufferedAheadSeconds, liveSyncSeconds, startupBufferSeconds } from '@/lib/playback-startup';

interface TvPlayerProps {
  src: string;
  onError?: (message: string) => void;
  onPlaying?: () => void;
  title?: string;
  kicker?: string;
  game?: TvGame | null;
}

const CONTROLS_MS = 4_000;
const STALL_GRACE_MS = 10_000;
const STARTUP_TIMEOUT_MS = 30_000;
const PLAY_PENDING_TIMEOUT_MS = 8_000;
// Leave headroom below the TV's sixty-second forward-buffer cap. Requiring
// the cap itself can pause a deep live stream forever at time zero.
const START_BUFFER_SECONDS = 20;

export function TvPlayer({ src, onError, onPlaying, title, kicker, game = null }: TvPlayerProps) {
  const videoRef = React.useRef<HTMLVideoElement>(null);
  const [status, setStatus] = React.useState<'loading' | 'playing' | 'paused' | 'error'>('loading');
  const [error, setError] = React.useState<string | null>(null);
  const [controls, setControls] = React.useState(true);
  const [controlsAge, setControlsAge] = React.useState(0);
  const [startupAttempt, setStartupAttempt] = React.useState(0);
  const onErrorRef = React.useRef(onError);
  const onPlayingRef = React.useRef(onPlaying);
  const lastPointerWake = React.useRef(0);
  const stallTimer = React.useRef<number | null>(null);
  const hasPlayedRef = React.useRef(false);
  const userPausedRef = React.useRef(false);
  const startupBufferRef = React.useRef(START_BUFFER_SECONDS);
  const playWhenBufferedRef = React.useRef<() => void>(() => undefined);

  React.useEffect(() => {
    onErrorRef.current = onError;
    onPlayingRef.current = onPlaying;
  }, [onError, onPlaying]);

  const wakeControls = React.useCallback(() => {
    setControls(true);
    setControlsAge((value) => value + 1);
  }, []);

  const releaseControlsFocus = React.useCallback(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
    videoRef.current?.focus({ preventScroll: true });
  }, []);

  const isPaused = status === 'paused';
  React.useEffect(() => {
    if (isPaused) return;
    const timer = window.setTimeout(() => {
      // Move focus before the controls disappear. Waiting for the render can
      // leave a hidden button focused on television Chromium builds.
      releaseControlsFocus();
      setControls(false);
    }, CONTROLS_MS);
    return () => window.clearTimeout(timer);
  }, [controlsAge, isPaused, releaseControlsFocus]);

  // A focused control must not pin the overlay over the match forever. When
  // the controls go idle, return focus to the video instead of leaving it on
  // a button that is no longer visible.
  React.useEffect(() => {
    if (!controls && !isPaused) releaseControlsFocus();
  }, [controls, isPaused, releaseControlsFocus]);

  React.useEffect(() => {
    window.addEventListener('keydown', wakeControls);
    return () => window.removeEventListener('keydown', wakeControls);
  }, [wakeControls]);

  React.useEffect(() => {
    const video = videoRef.current;
    if (!video || !src) return;

    let cancelled = false;
    let hls: HlsType | null = null;
    let manifestReady = false;
    let openingWindowRead = false;
    let recoveries = 0;
    let failureReported = false;
    let recoveryTimer: number | null = null;
    let playRequestedAt = 0;
    const startedAt = Date.now();
    let startupWatchdog: number | null = null;
    setStatus('loading');
    setError(null);
    hasPlayedRef.current = false;
    userPausedRef.current = false;
    startupBufferRef.current = START_BUFFER_SECONDS;

    // Chromium can leave play() pending forever without emitting an error,
    // even when a complete opening buffer exists. A pending promise is not a
    // playable feed: bound the whole opening and rebuild the HLS session when
    // necessary instead of leaving the match on its starting screen forever.
    startupWatchdog = window.setInterval(() => {
      if (cancelled || userPausedRef.current) return;
      if (hasPlayedRef.current) {
        if (startupWatchdog !== null) window.clearInterval(startupWatchdog);
        startupWatchdog = null;
        return;
      }
      const age = Date.now() - startedAt;
      const playPending = playRequestedAt > 0 && Date.now() - playRequestedAt >= PLAY_PENDING_TIMEOUT_MS;
      if (!playPending && age < STARTUP_TIMEOUT_MS) return;
      if (startupWatchdog !== null) window.clearInterval(startupWatchdog);
      startupWatchdog = null;
      onErrorRef.current?.('The feed did not start');
      setStartupAttempt((attempt) => attempt + 1);
    }, 1_000);

    const fail = (message: string) => {
      if (cancelled) return;
      if (startupWatchdog !== null) window.clearInterval(startupWatchdog);
      startupWatchdog = null;
      setStatus('error');
      setError(message);
    };

    const play = () => {
      if (cancelled || userPausedRef.current) return;
      void video.play().catch(() => {
        if (!cancelled && !userPausedRef.current) setStatus('paused');
      });
    };

    let startupComplete = false;
    const playWhenBuffered = () => {
      if (startupComplete || cancelled || video.buffered.length === 0) return;
      const forward = bufferedAheadSeconds(video, true);
      // A playlist is only a promise of media. Wait until the bytes themselves
      // are buffered so the opening minute cannot immediately run dry.
      if (forward < startupBufferRef.current) return;
      startupComplete = true;
      playRequestedAt = Date.now();
      play();
    };
    playWhenBufferedRef.current = playWhenBuffered;

    const resume = () => {
      if (hasPlayedRef.current) play();
      else playWhenBuffered();
    };

    // Recover inside this HLS session. The server changes upstreams behind
    // the same playlist, so destroying the player would throw away the buffer
    // that lets playback survive the change.
    const scheduleRecovery = (recover: () => void) => {
      if (cancelled) return;
      recoveries += 1;
      const starving = bufferedAheadSeconds(video) < 2;
      if (starving) setStatus('loading');
      // A network or decoder error does not make a healthy upstream dead while
      // the viewer still has real media to play. Let the reserve ride through
      // recovery; only a starving player asks the page to change upstreams.
      if (recoveries >= 3 && starving && !failureReported) {
        failureReported = true;
        onErrorRef.current?.('The feed stopped responding');
      }
      if (recoveryTimer !== null) return;
      const timer = window.setTimeout(() => {
        recoveryTimer = null;
        if (cancelled) return;
        recover();
        // Decode and network recovery can leave Chromium paused even with a
        // full buffer. Resume it unless the viewer deliberately paused.
        resume();
      }, recoveries <= 3 ? 1_000 * recoveries : 5_000);
      recoveryTimer = timer;
    };

    const recovered = () => {
      recoveries = 0;
      failureReported = false;
      if (recoveryTimer !== null) window.clearTimeout(recoveryTimer);
      recoveryTimer = null;
    };

    const attachNative = () => {
      video.src = src;
      video.onerror = () => scheduleRecovery(() => {
        video.load();
        resume();
      });
      resume();
    };

    void import('hls.js').then((module) => {
      if (cancelled) return;
      const Hls = module.default;
      if (Hls.isSupported()) {
        hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
          // A television WebView shares a small memory budget with the media
          // server. Keep enough media to ride out recovery without retaining
          // several minutes of already-played and upcoming video.
          backBufferLength: 30,
          maxBufferLength: 60,
          maxMaxBufferLength: 120,
          // Choose one opening position from the window that actually exists.
          // LEVEL_LOADED adapts it before the first fragment is selected. Once
          // playing there is no maximum-latency seek, playback-rate catch-up,
          // or stall-based target movement: the chosen delay simply stays put.
          startPosition: -1,
          liveSyncDuration: 75,
          liveSyncOnStallIncrease: 0,
          maxLiveSyncPlaybackRate: 1,
          startFragPrefetch: true,
          capLevelToPlayerSize: true,
          abrEwmaDefaultEstimate: 1_000_000,
          progressive: false,
        });
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          manifestReady = true;
          playWhenBuffered();
        });
        hls.on(Hls.Events.LEVEL_LOADED, (_event, data) => {
          if (cancelled) return;
          const target = data.details.targetduration || 4;
          if (!openingWindowRead) {
            openingWindowRead = true;
            startupBufferRef.current = startupBufferSeconds(data.details.totalduration, target, START_BUFFER_SECONDS);
          }
          if (hls) hls.config.liveSyncDuration = liveSyncSeconds(data.details.totalduration, target);
          playWhenBuffered();
        });
        hls.on(Hls.Events.FRAG_BUFFERED, playWhenBuffered);
        hls.on(Hls.Events.FRAG_LOADED, recovered);
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (cancelled || !data.fatal) return;
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            scheduleRecovery(() => hls?.recoverMediaError());
            return;
          }
          scheduleRecovery(() => {
            if (!hls) return;
            if (manifestReady) hls.startLoad();
            else hls.loadSource(src);
          });
        });
        hls.loadSource(src);
        hls.attachMedia(video);
        return;
      }
      if (video.canPlayType('application/vnd.apple.mpegurl')) {
        attachNative();
        return;
      }
      fail('This screen cannot decode the stream');
    }).catch((cause) => {
      console.error('The TV player could not be started', cause);
      fail('The player could not be started');
    });

    return () => {
      cancelled = true;
      if (startupWatchdog !== null) window.clearInterval(startupWatchdog);
      startupWatchdog = null;
      if (recoveryTimer !== null) window.clearTimeout(recoveryTimer);
      recoveryTimer = null;
      playWhenBufferedRef.current = () => undefined;
      hls?.destroy();
      video.onerror = null;
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }, [src, startupAttempt]);

  React.useEffect(
    () => () => {
      if (stallTimer.current !== null) window.clearTimeout(stallTimer.current);
    },
    [],
  );

  const toggle = React.useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    wakeControls();
    if (video.paused) {
      userPausedRef.current = false;
      video.focus({ preventScroll: true });
      const forward = bufferedAheadSeconds(video, true);
      if (!hasPlayedRef.current && forward < startupBufferRef.current) {
        // An early OK asks to start, but does not bypass the opening reserve.
        // FRAG_BUFFERED calls playWhenBuffered when that reserve is real.
        setStatus('loading');
        return;
      }
      void video.play().then(() => setStatus('playing'), () => undefined);
    } else {
      userPausedRef.current = true;
      video.pause();
      setStatus('paused');
    }
  }, [wakeControls]);

  const handlePlaying = () => {
    if (stallTimer.current !== null) window.clearTimeout(stallTimer.current);
    stallTimer.current = null;
    hasPlayedRef.current = true;
    setError(null);
    setStatus('playing');
    onPlayingRef.current?.();
  };
  const onWaiting = () => {
    if (stallTimer.current !== null) window.clearTimeout(stallTimer.current);
    stallTimer.current = window.setTimeout(() => {
      setStatus((value) => (value === 'error' ? value : 'loading'));
    }, STALL_GRACE_MS);
  };

  const showControls = controls || isPaused;
  const starting = status === 'loading' && !hasPlayedRef.current;
  const showChrome = showControls && !starting;
  const onPointerMove = () => {
    const now = Date.now();
    if (now - lastPointerWake.current < 500) return;
    lastPointerWake.current = now;
    wakeControls();
  };

  return (
    <div className="relative h-[100dvh] w-full overflow-hidden bg-black" onPointerMove={onPointerMove}>
      <video
        ref={videoRef}
        tabIndex={-1}
        aria-label={title || 'Live match'}
        className="h-[100dvh] w-full bg-black object-contain outline-none"
        playsInline
        onClick={toggle}
        onCanPlay={() => playWhenBufferedRef.current()}
        onPlaying={handlePlaying}
        onPause={() => setStatus((value) => (value === 'error' ? value : 'paused'))}
        onWaiting={onWaiting}
      />

      {starting ? <TvMatchBackdrop game={game} /> : null}

      <div
        className={`pointer-events-none absolute inset-x-0 top-0 z-10 bg-gradient-to-b from-black/85 via-black/35 to-transparent px-10 pb-20 pt-8 transition-opacity duration-300 ${showChrome ? 'opacity-100' : 'opacity-0'}`}
        aria-hidden={!showChrome}
      >
        <div className="flex items-start justify-between gap-8">
          <div className="min-w-0">
            {kicker ? <p className="mb-2.5 text-[10px] font-semibold uppercase tracking-[0.22em] text-white/50">{kicker}</p> : null}
            {title ? <p className="max-w-4xl font-display text-[1.75rem] font-semibold tracking-[-0.03em] text-white drop-shadow-lg">{title}</p> : null}
          </div>
          <span className="inline-flex shrink-0 items-center gap-2 rounded-md bg-[#e62b3b] px-3 py-2 text-[10px] font-bold uppercase tracking-[0.15em] text-white shadow-lg">
            <span className="h-1.5 w-1.5 rounded-full bg-white" aria-hidden />
            Live
          </span>
        </div>
      </div>

      {status === 'loading' ? (
        <div className={`pointer-events-none absolute inset-0 ${starting ? '' : 'grid place-items-center bg-black/25'}`} role="status">
          <div className={starting ? 'absolute inset-x-0 bottom-20 flex justify-center' : ''}>
            <div className="flex flex-col items-center gap-4 rounded-2xl border border-white/10 bg-black/45 px-8 py-6 text-white/80 shadow-2xl backdrop-blur-md">
              <Loader2 className="h-8 w-8 animate-spin text-[#ef4452]" aria-hidden />
              <p className="text-[10px] font-semibold uppercase tracking-[0.24em]">
                {hasPlayedRef.current ? 'Restoring live coverage' : 'Starting live coverage'}
              </p>
            </div>
          </div>
        </div>
      ) : null}

      {status === 'error' ? (
        <div className="pointer-events-none absolute inset-0 grid place-items-center bg-[#08090c]/95 px-10 text-center" role="alert">
          <div className="max-w-md">
            <p className="font-display text-2xl font-semibold tracking-tight text-white">{error ?? 'The feed went away'}</p>
            <p className="mt-3 text-sm leading-relaxed text-white/40">Trying the next available feed automatically.</p>
          </div>
        </div>
      ) : null}

      <div
        data-tv-controls=""
        className={`absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/85 via-black/35 to-transparent px-10 pb-8 pt-24 transition-all duration-300 ${showChrome ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-3 opacity-0'}`}
        aria-hidden={!showChrome}
        onFocusCapture={wakeControls}
      >
        <div className="flex items-center justify-between gap-6" data-tv-row="player">
          <div className="flex items-center gap-4">
            <button
              type="button"
              data-tv-focus={showChrome ? '' : undefined}
              data-tv-entry={showChrome ? '' : undefined}
              tabIndex={showChrome ? 0 : -1}
              onClick={toggle}
              className="grid h-14 w-14 shrink-0 place-items-center rounded-full border outline-none border-white/20 bg-white/10 text-white shadow-[0_8px_30px_rgba(0,0,0,0.25)] backdrop-blur-md transition hover:bg-white/20 focus-visible:border-white focus-visible:bg-white focus-visible:text-black data-[tv-lit=true]:border-white data-[tv-lit=true]:bg-white data-[tv-lit=true]:text-black"
              aria-label={status === 'playing' ? 'Pause' : 'Play'}
            >
              {status === 'playing' ? <Pause className="h-5 w-5 fill-current" /> : <Play className="ml-0.5 h-5 w-5 fill-current" />}
            </button>
            <div>
              <p className="text-xs font-semibold text-white/85">{status === 'paused' ? 'Paused' : 'Live coverage'}</p>
              <p className="mt-1 text-[10px] uppercase tracking-[0.16em] text-white/35">Press OK to {status === 'playing' ? 'pause' : 'play'}</p>
            </div>
          </div>
          <button
            type="button"
            data-tv-focus={showChrome ? '' : undefined}
            data-tv-back=""
            tabIndex={showChrome ? 0 : -1}
            onClick={tvGoBack}
            className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-black/25 outline-none px-4 py-3 text-[10px] font-medium uppercase tracking-[0.16em] text-white/55 backdrop-blur-md transition hover:border-white/25 hover:bg-white/15 hover:text-white focus-visible:border-white focus-visible:bg-white focus-visible:text-black data-[tv-lit=true]:border-white data-[tv-lit=true]:bg-white data-[tv-lit=true]:text-black"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
            Back to browse
          </button>
        </div>
      </div>
    </div>
  );
}
