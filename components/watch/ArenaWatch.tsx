'use client';

import * as React from 'react';
import { Loader2, Radio, RotateCcw, ShieldAlert, ShieldOff, Sparkles } from 'lucide-react';
import { HlsPlayer } from '@/components/arena/HlsPlayer';
import { ProviderPlayer } from '@/components/arena/ProviderPlayer';
import { StreamSwitcher } from '@/components/arena/StreamSwitcher';
import { GameStats } from '@/components/watch/GameStats';
import { MatchLoadingBackdrop } from '@/components/media/MatchLoadingBackdrop';
import { useCountdown } from '@/lib/hooks';
import { isFresh, useServerPool } from '@/lib/servers';
import { compactCountdown } from '@/lib/utils';
import type { Fixture, ServerCandidate } from '@/lib/types';

/** How often a watching page says "still here". */
const WATCH_HEARTBEAT_MS = 10_000;

/**
 * The name a watching page goes by.
 *
 * Every page that opens a match has a name of its own, so the server can
 * tell one page from another: the feed of a match is pulled for as long as
 * one of the pages that opened it is still there.
 */
function watchSession(): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2);
  return `${Date.now().toString(36)}-${random}`;
}

export function ArenaWatch({ fixture }: { fixture: Fixture }) {
  // The app is the provider.
  //
  // There is one player here and it is the app's own server: it fetches the
  // media ahead of the player, holds it on disk, publishes a playlist of its
  // own and serves every segment itself. The provider is only the way the app
  // reaches the media - it is never named to the player, and its own player
  // is never put on the screen.
  //
  // The pool is resolved even before kick-off: a match that has not started
  // costs one cheap check (no candidate is probed until there is media), and
  // the page switches to the app's own server the moment the feed goes live.
  const pool = useServerPool(fixture.id);
  const [activeDirectId, setActiveDirectId] = React.useState<string | null>(null);
  const [failedDirectIds, setFailedDirectIds] = React.useState<readonly string[]>([]);
  /** Bumped to remount the player (a fresh start on the same server). */
  const [reloadToken, setReloadToken] = React.useState(0);
  /** The timer that asks the player to try again after a hiccup. */
  const retryTimerRef = React.useRef<number | null>(null);
  /**
   * The last server the pool actually named, kept between polls.
   *
   * A poll that comes back empty - one resolver hiccup, one provider that
   * closed its door for a moment - must not take the player off the screen:
   * the game is behind the last address the pool gave, and the next poll
   * names it again. The player keeps its address and the picture stays.
   */
  const lastGoodServerRef = React.useRef<ServerCandidate | null>(null);
  /**
   * True once this match had media on the screen, for as long as it is open.
   *
   * The channel's own state moves between feeds - a token refresh, a door
   * that went quiet, the look-up that follows - and the row reports what it
   * is doing at that moment. None of that is a reason to tear the player
   * down: the player holds its window, the app serves what it has, and the
   * hunt for the next feed runs behind the same playlist.
   */
  const [everReady, setEverReady] = React.useState(false);

  React.useEffect(() => {
    setEverReady(false);
    lastGoodServerRef.current = null;
  }, [fixture.id]);

  React.useEffect(
    () => () => {
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    },
    [],
  );

  const healthyDirect = React.useMemo(
    () => pool.servers.filter((server) => !failedDirectIds.includes(server.id)),
    [pool.servers, failedDirectIds],
  );

  const directServer = React.useMemo(() => {
    // Stickiness matters: the pool refreshes every 30s and the ranking moves
    // as the measured lag fluctuates. Re-picking the "best" server on every
    // refresh would restart the player mid-match, so the running one stays
    // until it actually fails. The one on the screen is the only one shown.
    if (activeDirectId) {
      const current = healthyDirect.find((server) => server.id === activeDirectId);
      if (current) return current;
    }
    return healthyDirect.find((server) => isFresh(server.edgeAgeSeconds)) ?? healthyDirect[0] ?? null;
  }, [activeDirectId, healthyDirect]);

  // Remember the server we started on so a later refresh keeps it.
  React.useEffect(() => {
    if (directServer && directServer.id !== activeDirectId) setActiveDirectId(directServer.id);
  }, [directServer, activeDirectId]);

  // The server the screen is built on: the pool's pick, or the last one it
  // named. A poll that comes back empty does not take the player away.
  React.useEffect(() => {
    if (directServer) lastGoodServerRef.current = directServer;
  }, [directServer]);
  const shownServer = directServer ?? lastGoodServerRef.current;

  React.useEffect(() => {
    if (shownServer?.state === 'ready') setEverReady(true);
  }, [shownServer?.state]);

  // A server that comes back to life is tried again.
  //
  // The failure list is a list of servers that were down when the player
  // gave up on them. A feed that comes back — the provider switched it on
  // late, or the app's server fetched it after a hiccup — has to be tried
  // again, and the player has to be remounted to ask for it.
  React.useEffect(() => {
    if (failedDirectIds.length === 0) return;
    const recovered = failedDirectIds.some((id) => {
      const server = pool.servers.find((entry) => entry.id === id);
      return server && server.state !== 'error';
    });
    if (!recovered) return;
    setFailedDirectIds((previous) =>
      previous.filter((id) => {
        const server = pool.servers.find((entry) => entry.id === id);
        return server ? server.state === 'error' : false;
      }),
    );
    setReloadToken((value) => value + 1);
  }, [pool.servers, failedDirectIds]);

  // The app's own server starts fetching the feed as soon as the page is
  // open, so the first playlist is there when the player asks for it. When
  // the page is closed the server stops - a feed nobody watches is not worth
  // pulling.
  //
  // The page registers itself under a name of its own. It says "still here"
  // every few seconds, and says goodbye when it is closed: the feed of this
  // match stops being pulled the moment the last watching page is gone.
  React.useEffect(() => {
    const key = fixture.id;
    const session = watchSession();
    const url = `/api/media/subscribe?key=${encodeURIComponent(key)}&session=${encodeURIComponent(session)}`;
    let watching = true;

    const subscribe = () => {
      if (!watching) return;
      void fetch(url, { method: 'POST' }).catch(() => undefined);
    };
    subscribe();
    const heartbeat = window.setInterval(subscribe, WATCH_HEARTBEAT_MS);

    const leave = () => {
      if (!watching) return;
      watching = false;
      window.clearInterval(heartbeat);
      // keepalive: the goodbye goes out even while the page is going away.
      void fetch(url, { method: 'DELETE', keepalive: true }).catch(() => undefined);
    };
    window.addEventListener('pagehide', leave);

    return () => {
      window.removeEventListener('pagehide', leave);
      leave();
    };
  }, [fixture.id]);

  const effectiveUrl = shownServer?.playerUrl ?? shownServer?.proxyUrl ?? '';
  // While the app's own server is still starting, wait for it instead of
  // showing anything else - the app's server is the only player there is.
  const waitingForServers = pool.isLoading && !directServer && fixture.status !== 'upcoming';
  const isLoadingStreams = waitingForServers;
  // The provider has not switched this match on yet: there is no media to
  // host, so the server list stays empty on purpose.
  const feedNotStarted = pool.state === 'waiting';
  // The app's server has media once it has fetched its first segments - and
  // it stays on the screen for the rest of the session: a channel that is
  // moving between feeds is not a channel with nothing to serve.
  const serverHasMedia = Boolean(shownServer) && (shownServer?.state === 'ready' || everReady);
  // The app does not carry this feed at all (see lib/broadcasters.ts). It is
  // not a failure and it will not change, so no player is started.
  const feedRefused = pool.state === 'refused';
  // The app is looking for a feed the provider has no video for right now.
  const feedMissing = pool.state === 'unknown';
  const countdown = useCountdown(fixture.status === 'upcoming' ? fixture.date : null);

  // A dead feed must not end the session: walk to the next server the app
  // runs, and keep looking for one when there is none left.
  //
  // When there is no other server, the player is not thrown away: the app's
  // own server may be moving to another feed of this match at that very
  // moment - a feed that died in the middle of a game is a cut, not the end
  // of the game. The address of the playlist does not change when the app
  // moves to another feed, so the player is simply asked again in a moment.
  const handlePlaybackError = React.useCallback(() => {
    if (!directServer) {
      pool.refresh();
      return;
    }
    const next = healthyDirect.find((server) => server.id !== directServer.id);
    if (next) {
      setFailedDirectIds((previous) => [...previous, directServer.id]);
      setActiveDirectId(next.id);
      return;
    }
    if (retryTimerRef.current !== null) window.clearTimeout(retryTimerRef.current);
    retryTimerRef.current = window.setTimeout(() => {
      retryTimerRef.current = null;
      setReloadToken((value) => value + 1);
    }, 4_000);
  }, [directServer, healthyDirect, pool]);

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="min-w-0 space-y-4">
        <div className="relative aspect-video w-full overflow-hidden rounded-md border border-edge bg-void-950">
          {isLoadingStreams ? (
            <div className="absolute inset-0 bg-black px-6 text-center">
              <MatchLoadingBackdrop
                title={fixture.title}
                category={fixture.category}
                home={fixture.home}
                away={fixture.away}
              />
              <div className="absolute inset-x-0 bottom-4 mx-auto flex max-w-md flex-col items-center gap-2">
                <Loader2 className="h-5 w-5 animate-spin text-live" />
                <p className="text-[10px] uppercase tracking-[0.24em] text-ink-400">
                  Starting the app’s own server
                </p>
                <div className="hidden sm:block">
                  <LoadingNotice />
                </div>
              </div>
            </div>
          ) : feedRefused && !shownServer ? (
            /* The app does not carry this feed. Starting a third party's own
               player would only put a feed nobody asked for on the screen. */
            <StreamNotCarried />
          ) : (feedNotStarted || fixture.status === 'upcoming') && !serverHasMedia ? (
            /* The provider has not switched the feed on. Its own player would
               only load ads and an offline message, so the app says what is
               really going on and keeps checking for the feed. */
            <StreamStartingSoon countdownLabel={compactCountdown(countdown)} status={fixture.status} />
          ) : !shownServer ? (
            /* The app's server is looking for the feed. It hosts the match
               itself - there is no third-party player to fall back to. */
            <StreamNoMedia
              onRetry={() => pool.refresh()}
              status={fixture.status}
              countdownLabel={compactCountdown(countdown)}
              missing={feedMissing}
              detail={pool.detail}
            />
          ) : shownServer?.playerUrl ? (
            /* The provider publishes the match inside its own page: there is
               nothing for the app to host, so the app shows the provider's
               player. */
            <ProviderPlayer
              key={`${reloadToken}-${shownServer.playerUrl}`}
              src={shownServer.playerUrl}
              label={shownServer.backendLabel}
            />
          ) : (
            <HlsPlayer
              key={`${reloadToken}-${effectiveUrl}`}
              src={effectiveUrl}
              fixture={fixture}
              onError={handlePlaybackError}
            />
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <ActionChip
            onClick={() => setReloadToken((value) => value + 1)}
            icon={RotateCcw}
            label="Reload player"
            disabled={!effectiveUrl}
          />
          {shownServer ? (
            <span className="ml-auto font-mono text-[10px] uppercase tracking-[0.16em] text-volt">
              {shownServer.backendLabel}
              {shownServer.quality ? ` · ${shownServer.quality}` : ''} · {shownServer.slotLabel}
            </span>
          ) : null}
        </div>
      </div>

      {/* Phones get player -> server -> stats; desktop keeps the server as a side rail. */}
      <aside className="min-w-0 rounded-md border border-edge bg-void-800 p-4 lg:col-start-2 lg:row-span-2 lg:row-start-1">
        <StreamSwitcher
          server={directServer}
          loading={pool.isLoading}
          state={pool.state}
          detail={pool.detail}
          services={pool.services}
          choice={pool.choice}
          onChoose={pool.choose}
        />
      </aside>

      <div className="min-w-0 lg:col-start-1">
        <GameStats fixture={fixture} />
      </div>
    </div>
  );
}

/**
 * The wait, explained.
 *
 * The app fetches the feed ahead of the player and fills its own window
 * before the picture starts, and the first window of a match can take a
 * minute. Saying so is better than a spinner that looks broken.
 */
function LoadingNotice() {
  return (
    <p className="text-xs leading-relaxed text-ink-400">
      Loading a stream can take up to a minute: the app fetches the feed ahead of the player and
      fills its own window first. Please be patient — it starts on its own.
    </p>
  );
}

function ActionChip({
  onClick,
  icon: Icon,
  label,
  disabled = false,
}: {
  onClick: () => void;
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="inline-flex items-center gap-2 rounded-md border border-edge bg-void-800 px-3 py-2 text-xs text-ink-300 transition-all duration-300 hover:-translate-y-0.5 hover:border-edge-hi hover:text-white disabled:pointer-events-none disabled:opacity-40"
    >
      <Icon className="h-3.5 w-3.5" />
      {label}
    </button>
  );
}

function StreamStartingSoon({
  countdownLabel,
  status,
}: {
  countdownLabel: string;
  status: string;
}) {
  return (
    <div className="absolute inset-0 grid place-items-center bg-void-950 px-6 text-center">
      <div className="max-w-md space-y-4">
        {status === 'upcoming' ? (
          <p className="font-mono text-4xl font-bold tabular-nums text-white sm:text-5xl">
            {countdownLabel}
          </p>
        ) : (
          <span className="mx-auto grid h-14 w-14 place-items-center rounded-md border border-edge bg-void-800">
            <Radio className="h-6 w-6 text-volt" />
          </span>
        )}
        <h3 className="font-display text-lg font-semibold text-white">Stream starting soon</h3>
        <p className="text-xs leading-relaxed text-ink-400">
          The feed has not started yet, so there is nothing to host. This app runs the server
          itself — it starts hosting the feed the moment it goes live, with no reload and no
          third-party player.
        </p>
      </div>
    </div>
  );
}

function StreamNotCarried() {
  return (
    <div className="absolute inset-0 grid place-items-center bg-void-950 px-6 text-center">
      <div className="max-w-md space-y-4">
        <span className="mx-auto grid h-14 w-14 place-items-center rounded-md border border-edge bg-void-800">
          <ShieldOff className="h-6 w-6 text-ink-400" />
        </span>
        <h3 className="font-display text-lg font-semibold text-white">Not carried here</h3>
        <p className="text-xs leading-relaxed text-ink-400">
          The arena does not stream this feed, so there is nothing to host. Try another game from
          the arena.
        </p>
      </div>
    </div>
  );
}

function StreamNoMedia({
  onRetry,
  status,
  countdownLabel,
  missing,
  detail,
}: {
  onRetry: () => void;
  status: string;
  countdownLabel: string;
  missing: boolean;
  detail: string | null;
}) {
  return (
    <div className="absolute inset-0 grid place-items-center bg-void-950 px-6 text-center">
      <div className="max-w-md space-y-4">
        <span className="mx-auto grid h-14 w-14 place-items-center rounded-md border border-edge bg-void-800">
          {missing ? <ShieldAlert className="h-6 w-6 text-volt" /> : <Sparkles className="h-6 w-6 text-volt" />}
        </span>
        <h3 className="font-display text-lg font-semibold text-white">The app is hosting this feed</h3>
        <p className="text-xs leading-relaxed text-ink-400">
          {status === 'upcoming'
            ? `The feed opens at kick-off — ${countdownLabel} to go. The app's own server starts fetching it as soon as there is media.`
            : detail
              ? `${detail}. Use Look again to start a new bounded attempt.`
              : missing
                ? 'There is no video for this feed right now. The app checks again by itself and starts playing the moment there is media — there is no third-party player to fall back to.'
                : 'The app’s own server is looking for this feed. It fetches the media ahead of the player and serves it from its own disk — the moment there is media, it starts playing.'}
        </p>
        {detail ? null : <LoadingNotice />}
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-2 rounded-md border border-edge px-4 py-2.5 text-xs font-semibold text-white transition hover:border-edge-hi"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Look again
        </button>
      </div>
    </div>
  );
}
