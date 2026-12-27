'use client';

import * as React from 'react';
import type HlsType from 'hls.js';
import {
  Loader2,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  Settings2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { MatchLoadingBackdrop } from '@/components/media/MatchLoadingBackdrop';
import { cn } from '@/lib/utils';
import { loadVolumePreference, saveVolumePreference } from '@/lib/volume';
import { bufferedAheadSeconds, LIVE_DELAY_SECONDS, liveSyncSeconds, startupBufferSeconds, START_BUFFER_SECONDS, watchPlayback } from '@/lib/playback-startup';
import type { Fixture } from '@/lib/types';

interface Level {
  height: number;
  bitrate: number;
}

interface HlsPlayerProps {
  src: string;
  onError?: (message: string) => void;
  onStarved?: () => void;
  onPlaying?: () => void;
  fixture?: Fixture;
}

/** How long the controls may sit untouched before they get out of the way. */
const IDLE_HIDE_MS = 3_000;

/**
 * How long a buffering hiccup may last before the player admits it.
 *
 * A live feed drops a frame every few seconds and the video element reports
 * that as a "waiting" event even though playback resumes a moment later.
 * Treating every one of those as a stall brought the whole control bar back
 * — the player un-idled itself for a hiccup nobody can even see.
 */
const STALL_GRACE_MS = 2_000;
const DEFAULT_TARGET_SECONDS = 4;

export function HlsPlayer({ src, onError, onStarved, onPlaying, fixture }: HlsPlayerProps) {
  const videoRef = React.useRef<HTMLVideoElement>(null);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const hlsRef = React.useRef<HlsType | null>(null);
  const idleTimerRef = React.useRef<number | null>(null);
  /** Arms the "this is a real stall" countdown after a buffering event. */
  const stallTimerRef = React.useRef<number | null>(null);

  const [status, setStatus] = React.useState<'loading' | 'playing' | 'paused' | 'error'>('loading');
  const [error, setError] = React.useState<string | null>(null);
  const [levels, setLevels] = React.useState<Level[]>([]);
  const [levelIndex, setLevelIndex] = React.useState(-1);
  const [muted, setMuted] = React.useState(false);
  const [volume, setVolume] = React.useState(1);
  const [live, setLive] = React.useState(true);
  const [duration, setDuration] = React.useState(0);
  const [currentTime, setCurrentTime] = React.useState(0);
  const [menuOpen, setMenuOpen] = React.useState(false);
  const [fullscreen, setFullscreen] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  /** True once the stream has played at least once — separates the first
   *  "locking onto the feed" from a later buffering hiccup. */
  const [started, setStarted] = React.useState(false);
  /** Controls visibility: they fade out when the pointer goes quiet. */
  const [controlsVisible, setControlsVisible] = React.useState(true);
  /** True while the keyboard focus sits inside the control bar — then the bar
   *  must stay put, no matter how long the pointer rests. */
  const [barFocused, setBarFocused] = React.useState(false);
  /** Only mouse-driven devices get the idle behaviour (touch has no cursor). */
  const [finePointer, setFinePointer] = React.useState(true);
  const onErrorRef = React.useRef(onError);
  const pausedByViewer = React.useRef(false);
  const playWhenBufferedRef = React.useRef<() => void>(() => undefined);

  React.useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  React.useEffect(() => {
    let cancelled = false;
    const video = videoRef.current;
    if (!video) return;
    setStarted(false);
    setStatus('loading');
    setError(null);
    const fail = (message: string) => {
      if (cancelled) return;
      cancelled = true;
      stopWatching();
      hlsRef.current?.destroy();
      hlsRef.current = null;
      setError(message);
      setStatus('error');
      onErrorRef.current?.(message);
    };
    pausedByViewer.current = false;
    let hasPlayed = false;
    let stallRetries = 0;
    const markPlayed = () => {
      hasPlayed = true;
      stallRetries = 0;
    };
    video.addEventListener('playing', markPlayed);
    const stopWatching = watchPlayback(video, (message) => {
      if (cancelled) return false;
      if (onStarved && (!hasPlayed || stallRetries > 0)) {
        onStarved();
        return false;
      }
      if (!hasPlayed) {
        fail(message);
        return false;
      }
      stallRetries += 1;
      if (stallRetries <= 1) {
        try {
          hlsRef.current?.startLoad();
        } catch {
          // Keep watching; the server also fails over upstreams behind the playlist.
        }
        setStatus((value) => (value === 'error' ? value : 'loading'));
        return true;
      }
      fail(message);
      return false;
    }, () => pausedByViewer.current);

    const boot = async () => {

      // Open at the level the user left the last stream at — never at 100%,
      // that is how a new game ends up deafening. The desktop app keeps that
      // level in its own store, so the answer is waited for.
      const preference = await loadVolumePreference();
      if (cancelled) return;
      video.volume = preference.volume;
      video.muted = preference.muted;

      setLevels([]);
      setLevelIndex(-1);

      let startupComplete = false;
      let openingBuffer = START_BUFFER_SECONDS;
      const playWhenBuffered = () => {
        if (startupComplete || cancelled) return;
        const forward = bufferedAheadSeconds(video, true);
        if (forward < openingBuffer) return;
        startupComplete = true;
        void video.play().catch((cause) => {
          if (cancelled) return;
          if (cause.name !== 'NotAllowedError') return fail('The feed could not start.');
          pausedByViewer.current = true;
          setStatus('paused');
        });
      };
      playWhenBufferedRef.current = playWhenBuffered;

      const module = await import('hls.js');
      if (cancelled) return;
      const Hls = module.default;

      if (Hls.isSupported()) {
        const hls = new Hls({
          enableWorker: true,
          // The stream is served by this app, out of this app's own disk: the
          // bytes are already there when the player asks for them, so there is
          // nothing to gain from chasing the live edge and a lot to lose.
          //
          // Low-latency mode asks the player to sit right on the edge, which
          // means every hiccup upstream is a stall on the screen. The player
          // starts inside the media window that actually exists.
          lowLatencyMode: false,
          backBufferLength: 60,
          maxBufferLength: 90,
          maxMaxBufferLength: 240,
          startPosition: -1,
          liveSyncDuration: LIVE_DELAY_SECONDS,
          liveSyncOnStallIncrease: 0,
          maxLiveSyncPlaybackRate: 1,
          // There is deliberately no liveMaxLatencyDuration here. A limit
          // makes the player seek to the edge whenever the lag grows past it,
          // and a seek throws the whole buffer away. Playback-rate catch-up
          // and stall-based target changes are disabled for the same reason:
          // the chosen delay stays put and the player simply plays on.
          // The next fragment is fetched while the current one is still
          // playing, so the buffer never runs down to nothing.
          startFragPrefetch: true,
          capLevelToPlayerSize: false,
          progressive: false,
        });
        hlsRef.current = hls;

        let manifestReady = false;
        let openingWindowRead = false;
        hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
          if (cancelled) return;
          manifestReady = true;
          setLevels(data.levels.map((level) => ({ height: level.height, bitrate: level.bitrate })));
          playWhenBuffered();
        });
        hls.on(Hls.Events.FRAG_BUFFERED, playWhenBuffered);

        hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
          if (cancelled) return;
          setLevelIndex(hls.autoLevelEnabled ? -1 : data.level);
        });

        hls.on(Hls.Events.LEVEL_LOADED, (_event, data) => {
          if (cancelled) return;
          setLive(data.details.live);
          const target = data.details.targetduration || DEFAULT_TARGET_SECONDS;
          if (!openingWindowRead) {
            openingWindowRead = true;
            openingBuffer = startupBufferSeconds(data.details.totalduration, target);
          }
          hls.targetLatency = liveSyncSeconds(data.details.totalduration, target);
          playWhenBuffered();
        });

        // A dead source used to sit behind the spinner forever: startLoad()
        // does nothing when the manifest itself never loaded, and a dying
        // stream retried without limit. Recovery reloads the manifest when
        // needed and is capped; the budget refills when a fragment arrives.
        let recoveries = 0;
        hls.on(Hls.Events.FRAG_LOADED, () => {
          recoveries = 0;
        });

        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (cancelled || !data.fatal) return;
          recoveries += 1;
          if (recoveries <= 3 && data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            setTimeout(() => {
              if (cancelled) return;
              if (manifestReady) hls.startLoad();
              else hls.loadSource(src);
            }, 1000 * recoveries);
            return;
          }
          if (recoveries <= 3 && data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            hls.recoverMediaError();
            return;
          }
          if (onStarved && data.type === Hls.ErrorTypes.NETWORK_ERROR) return onStarved();
          fail('HLS playback failed — source may be offline.');
        });

        hls.loadSource(src);
        hls.attachMedia(video);
        return;
      }

      if (video.canPlayType('application/vnd.apple.mpegurl')) {
        // Native HLS may stop preloading until play() is requested.
        openingBuffer = 0;
        video.onerror = () => fail('The live feed could not be loaded.');
        video.src = src;
        playWhenBuffered();
        return;
      }

      fail('This browser cannot decode HLS streams.');
    };

    void boot().catch(() => fail('The player could not be started.'));

    return () => {
      cancelled = true;
      stopWatching();
      video.removeEventListener('playing', markPlayed);
      playWhenBufferedRef.current = () => undefined;
      hlsRef.current?.destroy();
      hlsRef.current = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.load();
    };
  }, [src, attempt, onStarved]);

  React.useEffect(() => {
    const onFullscreenChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  React.useEffect(() => {
    const query = window.matchMedia('(hover: hover) and (pointer: fine)');
    setFinePointer(query.matches);
  }, []);

  // Adopt the remembered volume (the element already got it in boot()).
  React.useEffect(() => {
    let cancelled = false;
    void loadVolumePreference().then((preference) => {
      if (cancelled) return;
      setVolume(preference.volume);
      setMuted(preference.muted);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  /** Sets the volume on the element, in the UI and in the store — the next
   *  stream opens at this level. */
  const applyVolume = React.useCallback((nextVolume: number, nextMuted: boolean) => {
    setVolume(nextVolume);
    setMuted(nextMuted);
    const video = videoRef.current;
    if (video) {
      video.volume = nextVolume;
      video.muted = nextMuted;
    }
    saveVolumePreference({ volume: nextVolume, muted: nextMuted });
  }, []);

  // A buffering event only counts as a stall once it lasts a moment.
  const clearStallTimer = React.useCallback(() => {
    if (stallTimerRef.current !== null) {
      window.clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
    }
  }, []);

  const noteStall = React.useCallback(() => {
    if (stallTimerRef.current !== null) return;
    stallTimerRef.current = window.setTimeout(() => {
      stallTimerRef.current = null;
      setStatus((value) => (value === 'error' || value === 'paused' ? value : 'loading'));
    }, STALL_GRACE_MS);
  }, []);

  // Idle handling: the controls (and the cursor) get out of the way when the
  // pointer stops moving — even while it is still resting on the player, so a
  // big control bar never sits over the action.
  const clearIdleTimer = React.useCallback(() => {
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
  }, []);

  /** Gives the visible controls their three seconds before they fade out. */
  const armIdleTimer = React.useCallback(() => {
    clearIdleTimer();
    if (!finePointer) return;
    idleTimerRef.current = window.setTimeout(() => {
      idleTimerRef.current = null;
      setControlsVisible(false);
    }, IDLE_HIDE_MS);
  }, [clearIdleTimer, finePointer]);

  /** Something the user did: show the controls and restart their timer. */
  const wakeControls = React.useCallback(() => {
    setControlsVisible(true);
    armIdleTimer();
  }, [armIdleTimer]);

  // The bar follows the pointer, not the playback state. A hiccup in the feed
  // must not bring it back: the bar only stays put while the user is clearly
  // busy with it (a menu, the keyboard, a touch screen), while the stream is
  // paused, or before it ever started.
  const controlsPinned =
    !started || status === 'paused' || status === 'error' || menuOpen || !finePointer || barFocused;

  React.useEffect(() => {
    if (controlsPinned) {
      clearIdleTimer();
      setControlsVisible(true);
      return;
    }
    // Playing: the bar keeps its own schedule. This must not show the bar
    // again — that is exactly what made every stall un-idle the player.
    armIdleTimer();
    return clearIdleTimer;
  }, [controlsPinned, armIdleTimer, clearIdleTimer]);

  React.useEffect(
    () => () => {
      clearIdleTimer();
      clearStallTimer();
    },
    [clearIdleTimer, clearStallTimer],
  );

  // A mouse click must not park the keyboard focus on a control. That focus
  // used to keep the whole bar alive (a `focus-within` rule pinned it open),
  // so the chrome only went away after you clicked somewhere else. Keyboard
  // users keep their focus — only the mouse gives it up.
  const releaseMouseFocus = React.useCallback((event: React.MouseEvent<HTMLElement>) => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && event.currentTarget.contains(active)) active.blur();
  }, []);

  // Focus moving in or out of the bar (React's onFocus/onBlur bubble, so
  // this sees every control).
  const handleBarFocus = React.useCallback((event: React.FocusEvent<HTMLElement>) => {
    const previous = event.relatedTarget as Node | null;
    if (previous && event.currentTarget.contains(previous)) return;
    setBarFocused(true);
  }, []);

  const handleBarBlur = React.useCallback((event: React.FocusEvent<HTMLElement>) => {
    const next = event.relatedTarget as Node | null;
    if (next && event.currentTarget.contains(next)) return;
    setBarFocused(false);
  }, []);

  const togglePlay = React.useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    pausedByViewer.current = !video.paused;
    if (!video.paused) video.pause();
    else if (started || status === 'paused') void video.play().catch(() => {
      pausedByViewer.current = true;
      setStatus('paused');
    });
    else playWhenBufferedRef.current();
  }, [started, status]);

  const selectLevel = React.useCallback((index: number) => {
    const hls = hlsRef.current;
    if (!hls) return;
    hls.loadLevel = index;
    setLevelIndex(index);
    setMenuOpen(false);
  }, []);

  const toggleFullscreen = React.useCallback(() => {
    if (document.fullscreenElement) return void document.exitFullscreen();
    const container = containerRef.current;
    // iPhone has no element fullscreen, only the native video player.
    if (container?.requestFullscreen) void container.requestFullscreen();
    else (videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null)?.webkitEnterFullscreen?.();
  }, []);

  const togglePip = React.useCallback(async () => {
    const video = videoRef.current;
    if (!video) return;
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await video.requestPictureInPicture();
    } catch {
      setError(null);
    }
  }, []);

  const progressPercent = live ? 100 : duration > 0 ? (currentTime / duration) * 100 : 0;
  // The player is running even while the feed hiccups: the cursor must not
  // come back just because the picture paused for a moment.
  const running = started && status !== 'paused' && status !== 'error';
  const starting = status === 'loading' && !started;
  const showControls = controlsVisible && !starting;

  return (
    <div
      ref={containerRef}
      className={cn(
        'group/player relative h-full w-full bg-black',
        // The cursor leaves with the controls — otherwise the arrow keeps
        // pointing at a player that is not showing anything.
        !controlsVisible && running && 'cursor-none',
      )}
      onMouseEnter={wakeControls}
      onMouseMove={wakeControls}
      onMouseDown={wakeControls}
      onWheel={wakeControls}
      onTouchStart={wakeControls}
      onKeyDown={wakeControls}
      // Tabbing into the controls must bring them back.
      onFocus={wakeControls}
      onMouseLeave={() => {
        // A keyboard user is still working with the player — keep the bar.
        if (barFocused) return;
        setControlsVisible(false);
      }}
    >
      <video
        ref={videoRef}
        playsInline
        className="h-full w-full bg-black object-contain"
        onClick={togglePlay}
        onPlaying={() => {
          pausedByViewer.current = false;
          clearStallTimer();
          setStarted(true);
          setStatus('playing');
          onPlaying?.();
        }}
        onPause={() => {
          clearStallTimer();
          setStatus((value) => value === 'error' ? value : 'paused');
        }}
        onWaiting={noteStall}
        onCanPlay={() => {
          clearStallTimer();
          playWhenBufferedRef.current();
        }}
        onLoadedMetadata={(event) => setDuration(event.currentTarget.duration)}
        onTimeUpdate={(event) => {
          const video = event.currentTarget;
          setCurrentTime(video.currentTime);
          if (Number.isFinite(video.duration)) setDuration(video.duration);
          // Native HLS (no hls.js) reports live streams as an infinite duration;
          // with hls.js the playlist itself says so (LEVEL_LOADED).
          if (!hlsRef.current) setLive(!Number.isFinite(video.duration));
        }}
      />

      {status === 'loading' ? (
        started ? (
          // Mid-playback stall: the stream is live, it just needs a moment —
          // a quiet spinner instead of the full "locking feed" banner.
          <div className="pointer-events-none absolute inset-0 grid place-items-center">
            <Loader2 className="h-7 w-7 animate-spin text-live-400/70" />
          </div>
        ) : (
          <>
            {fixture ? (
              <MatchLoadingBackdrop
                title={fixture.title}
                category={fixture.category}
                home={fixture.home}
                away={fixture.away}
              />
            ) : (
              <div className="pointer-events-none absolute inset-0 bg-black" />
            )}
            <div className="pointer-events-none absolute inset-x-0 bottom-5 flex justify-center">
              <div className="flex items-center gap-3 rounded-md border border-edge bg-void-950 px-5 py-3">
                <Loader2 className="h-5 w-5 animate-spin text-live-400" />
                <p className="text-[10px] uppercase tracking-[0.24em] text-ink-400">Locking feed</p>
              </div>
            </div>
          </>
        )
      ) : null}

      {status === 'error' ? (
        <div className="absolute inset-0 grid place-items-center bg-void-950 px-6 text-center">
          <div className="space-y-3">
            <p className="text-sm text-flare">{error ?? 'Stream unavailable'}</p>
            <button
              type="button"
              onClick={() => setAttempt((value) => value + 1)}
              className="inline-flex items-center gap-2 rounded-xl border border-edge px-4 py-2 text-xs text-white transition hover:border-edge-hi"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Retry feed
            </button>
          </div>
        </div>
      ) : null}

      <div
        className={cn(
          'pointer-events-none absolute inset-x-0 bottom-0 z-10 border-t border-edge bg-void-950 p-3 transition-all duration-300',
          showControls ? 'translate-y-0 opacity-100' : 'translate-y-1 opacity-0',
          showControls && '[@media(hover:none)]:translate-y-0 [@media(hover:none)]:opacity-100',
        )}
        onMouseUpCapture={releaseMouseFocus}
        onFocus={handleBarFocus}
        onBlur={handleBarBlur}
      >
        <div className={cn('space-y-2', showControls ? 'pointer-events-auto' : 'pointer-events-none')}>
          <div
            className={cn('relative h-1.5 w-full rounded-full bg-void-700', !live && 'cursor-pointer')}
            onClick={(event) => {
              const video = videoRef.current;
              if (!video || live || !(duration > 0)) return;
              const box = event.currentTarget.getBoundingClientRect();
              video.currentTime = ((event.clientX - box.left) / box.width) * duration;
            }}
          >
            <div
              className="absolute inset-y-0 left-0 rounded-full bg-live"
              style={{ width: `${Math.min(100, Math.max(0, progressPercent))}%` }}
            />
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={togglePlay}
              className="grid h-9 w-9 place-items-center rounded-lg bg-void-800 text-white transition hover:bg-void-700"
              aria-label={status === 'playing' ? 'Pause' : 'Play'}
            >
              {status === 'playing' ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            </button>

            <button
              type="button"
              onClick={() => {
                const nextMuted = !muted;
                // Unmuting from zero needs a level again.
                const nextVolume = !nextMuted && volume === 0 ? 0.5 : volume;
                applyVolume(nextVolume, nextMuted);
              }}
              className="grid h-9 w-9 place-items-center rounded-lg bg-void-800 text-white transition hover:bg-void-700"
              aria-label={muted ? 'Unmute' : 'Mute'}
            >
              {muted || volume === 0 ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            </button>

            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : volume}
              onChange={(event) => {
                const value = Number(event.target.value);
                applyVolume(value, value === 0);
              }}
              className="h-1 w-20 cursor-pointer accent-live-500"
              aria-label="Volume"
            />

            <span className="ml-1 font-mono text-[11px] tabular-nums text-ink-200">
              {live ? 'LIVE EDGE' : formatTime(currentTime)}
            </span>

            <div className="ml-auto flex items-center gap-1.5">
              <span className="hidden rounded-md border border-live bg-live px-2 py-1 text-[9px] font-bold uppercase tracking-[0.16em] text-void sm:inline">
                HLS · ABR
              </span>

              <div className="relative">
                <button
                  type="button"
                  onClick={() => setMenuOpen((value) => !value)}
                  className="grid h-9 w-9 place-items-center rounded-lg bg-void-800 text-white transition hover:bg-void-700"
                  aria-label="Quality"
                >
                  <Settings2 className="h-4 w-4" />
                </button>
                {menuOpen ? (
                  <div className="absolute bottom-11 right-0 z-20 w-44 overflow-hidden rounded-xl border border-edge bg-void-950 p-1.5">
                    <QualityOption
                      active={levelIndex === -1}
                      label="Auto"
                      onClick={() => selectLevel(-1)}
                    />
                    {levels.map((level, index) => (
                      <QualityOption
                        key={`${level.height}-${index}`}
                        active={levelIndex === index}
                        label={`${level.height}p`}
                        hint={`${Math.round(level.bitrate / 1000)} kbps`}
                        onClick={() => selectLevel(index)}
                      />
                    ))}
                    {levels.length === 0 ? (
                      <p className="px-2 py-3 text-center text-[10px] uppercase tracking-[0.14em] text-ink-500">
                        Detecting levels
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>

              <button
                type="button"
                onClick={() => void togglePip()}
                className="hidden h-9 w-9 place-items-center rounded-lg bg-void-800 text-white transition hover:bg-void-700 sm:grid"
                aria-label="Picture in picture"
              >
                <PictureInPicture2 className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={toggleFullscreen}
                className="grid h-9 w-9 place-items-center rounded-lg bg-void-800 text-white transition hover:bg-void-700"
                aria-label="Fullscreen"
              >
                {fullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
              </button>
            </div>
          </div>
        </div>
      </div>

      {status === 'paused' ? (
        <button
          type="button"
          onClick={togglePlay}
          className="absolute inset-0 z-20 grid place-items-center"
          aria-label="Play"
        >
          <span className="grid h-16 w-16 place-items-center rounded-md border border-live bg-live text-void transition-transform duration-300 hover:scale-105">
            <Play className="h-6 w-6 translate-x-0.5" fill="currentColor" />
          </span>
        </button>
      ) : null}
    </div>
  );
}

function QualityOption({
  active,
  label,
  hint,
  onClick,
}: {
  active: boolean;
  label: string;
  hint?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors',
        active ? 'bg-void-700 text-live' : 'text-ink-300 hover:bg-void-800 hover:text-white',
      )}
    >
      {label}
      {hint ? <span className="font-mono text-[10px] text-ink-500">{hint}</span> : null}
    </button>
  );
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  const pad = (value: number) => String(value).padStart(2, '0');
  return hours > 0 ? `${pad(hours)}:${pad(minutes)}:${pad(secs)}` : `${pad(minutes)}:${pad(secs)}`;
}
