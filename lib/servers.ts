'use client';

import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ServerCandidate } from '@/lib/types';
import { reserveReady } from '@/lib/playback-startup';

// Client side of the server pool. The heavy lifting (reading the embed pages,
// probing every quality/slot/backend combination, measuring live-edge lag) all
// happens in the app's own server — see lib/server/streamfree.ts. The renderer
// only ever sees the survivors, already ranked.
//
// What the list shows are the servers the app runs itself: one personal
// server per feed, hosted by the app's own server. The provider is behind
// them and is never named to the player.

export interface ServerPool {
  /** Every server the app is hosting, ranked. Used for failover. */
  readonly servers: readonly ServerCandidate[];
  /**
   * The servers the list shows: one row per feed, capped so the rail stays
   * short.
   */
  readonly rows: readonly ServerCandidate[];
  /**
   * Why the pool looks the way it does.
   *
   * `waiting` means the provider has not switched the match on yet — there is
   * no media to play, and the pool keeps checking so the feed appears by
   * itself the moment it starts.
   *
   * `refused` means the app does not carry this feed at all (see
   * lib/broadcasters.ts) — it is not a failure and it will not change.
   */
  readonly state: 'ready' | 'waiting' | 'unknown' | 'refused';
  /**
   * The services this match can be served from.
   *
   * The app reads the best one by itself. These are the others the user can
   * pick instead — "this one, please" — and the app keeps them behind it.
   */
  readonly services: readonly ServerService[];
  /** The service the user picked, or "auto" when the app decides. */
  readonly choice: string;
  readonly detail: string | null;
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly refresh: () => void;
  /** Picks the service this match is served from ("auto" to let the app decide). */
  readonly choose: (service: string) => void;
}

/** One service a match can be served from. */
export interface ServerService {
  readonly id: string;
  readonly label: string;
  /** How many doors of this service the app found. */
  readonly doors: number;
  /** A sharper door can be selected explicitly without automatic playback restart. */
  readonly hdAvailable?: boolean;
}

/** How many servers the server list shows at most. */
export const MAX_SERVER_ROWS = 6;

/** The feed a personal server belongs to: slot + quality. */
export function serverGroupId(server: Pick<ServerCandidate, 'slot' | 'quality'>): string {
  return `${server.slot}-${server.quality}`;
}

/**
 * The rows the list shows.
 *
 * One row per feed: a personal server hosts one feed, and the user picks
 * between the feeds. The list is capped so a match with many feeds cannot
 * turn the rail into a wall of buttons — the servers that do not fit stay
 * behind the scenes for automatic failover.
 */
export function serverRows(
  servers: readonly ServerCandidate[],
  limit = MAX_SERVER_ROWS,
): ServerCandidate[] {
  return servers.slice(0, limit);
}

/** Start HLS only after ingest has published media. Once mounted, let the
 * player keep its buffer through temporary upstream changes. */
export function useMediaReady(key: string, server: ServerCandidate | null) {
  const channel = server?.playerUrl ? undefined : server?.channelId;
  const [readyUrl, setReadyUrl] = React.useState('');
  const [bufferSeconds, setBufferSeconds] = React.useState(0);
  const [retry, setRetry] = React.useState({ channel, at: 0 });
  const retryAt = retry.channel === channel ? retry.at : 0;
  const suffix = retryAt ? '&since=' + retryAt : '';
  const recheck = React.useCallback(() => {
    setReadyUrl('');
    setRetry({ channel, at: Date.now() });
  }, [channel]);
  const url = channel && key
    ? '/api/media/subscribe?' + new URLSearchParams({ key, channel }) + suffix
    : '';
  React.useEffect(() => {
    setReadyUrl('');
    setBufferSeconds(0);
    if (!url) return;
    let stopped = false;
    let firstMediaAt = 0;
    let timer: number;
    const check = async () => {
      try {
        const response = await fetch(url, { method: 'POST', signal: AbortSignal.timeout(5_000) });
        const status = response.ok ? await response.json() : null;
        if (stopped) return;
        const seconds = status?.lastSegmentAt > retryAt ? Number(status.seconds) || 0 : 0;
        setBufferSeconds(Math.floor(seconds));
        if (seconds > 0 && !firstMediaAt) firstMediaAt = performance.now();
        if (reserveReady(seconds, performance.now() - firstMediaAt)) {
          setReadyUrl(url);
          return;
        }
      } catch {
        // The local server may still be starting.
      }
      if (!stopped) timer = window.setTimeout(check, 2_000);
    };
    void check();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [url, retryAt]);
  const ready = url ? readyUrl === url : Boolean(server && (server.playerUrl || server.state === 'ready'));
  const playbackUrl = server?.playerUrl ?? (server?.proxyUrl ? server.proxyUrl + suffix : '');
  return { ready, bufferSeconds, playbackUrl, recheck: url ? recheck : undefined };
}

export function useServerPool(streamKey: string | null, enabled = true): ServerPool {
  const query = useQuery({
    queryKey: ['servers', streamKey ?? 'none'],
    queryFn: async () => {
      const response = await fetch(`/api/servers?key=${encodeURIComponent(streamKey ?? '')}`, {
        cache: 'no-store',
        // A cold match may probe several providers and an embedded PPV page
        // before it has a row; the startup deadline is ten seconds on the
        // server, so leave headroom instead of flashing "could not resolve".
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new Error(`Server resolution failed (${response.status})`);
      const payload = (await response.json()) as {
        servers?: ServerCandidate[];
        state?: 'ready' | 'waiting' | 'unknown' | 'refused';
        services?: ServerService[];
        choice?: string;
        detail?: string | null;
      };
      return {
        servers: payload.servers ?? [],
        state: payload.state ?? 'unknown',
        services: payload.services ?? [],
        choice: payload.choice ?? 'auto',
        detail: payload.detail ?? null,
      };
    },
    enabled: enabled && Boolean(streamKey),
    // The pool is a live health report: refresh it while the page is open so
    // a server that dies gets dropped from the list. A match that has not
    // started yet is checked faster, because that is the moment the feed
    // appears and the page should pick it up without a reload.
    staleTime: 5_000,
    refetchInterval: (report) => {
      const state = report.state.data?.state;
      // A feed that is not up yet is checked every few seconds - the provider
      // switches it on without warning, and the rows should be there the
      // moment it happens. A refused feed never changes, so it is not polled
      // again at all.
      if (state === 'refused') return false;
      if (state === 'waiting') return 2_000;
      return 15_000;
    },
    retry: false,
  });

  // Picking a service is a question the app's own server answers: it reads
  // that service's door of the match first and keeps the other doors behind
  // it. The player keeps its address, so nothing on the screen restarts.
  const refetch = query.refetch;
  const refresh = React.useCallback(() => {
    void refetch();
  }, [refetch]);
  const choose = React.useCallback(
    (service: string) => {
      if (!streamKey) return;
      void fetch('/api/servers', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: streamKey, service }),
      })
        .then(() => refetch())
        .catch(() => undefined);
    },
    [streamKey, refetch],
  );

  // Order: the best feed first — quality, and a feed that has fallen behind
  // the live edge goes below the ones that are still fresh. Inside a feed the
  // servers keep their place: the measured lag wobbles by a second or two
  // between health checks, and rows that swap places on every refresh read as
  // the player switching servers when it is only the ranking moving.
  const orderRef = React.useRef<string[]>([]);
  const servers = React.useMemo(() => {
    // The same server can arrive twice if the resolver changed shape — the id
    // is the identity, so keep the first and drop the rest.
    const seen = new Set<string>();
    const list: ServerCandidate[] = [];
    for (const server of query.data?.servers ?? []) {
      if (seen.has(server.id)) continue;
      seen.add(server.id);
      list.push(server);
    }
    const position = new Map(orderRef.current.map((id, index) => [id, index]));
    // The feeds stay together: the list reads as "this feed, served by this
    // app" instead of mixing the feeds up.
    const slotOrder = new Map<string, number>();
    orderRef.current.forEach((id, index) => {
      const slot = id.split('-')[0] ?? '';
      if (slot && !slotOrder.has(slot)) slotOrder.set(slot, index);
    });
    const qualityRank: Record<string, number> = { '2160p': 2, '1080p': 3, '720p': 1, '540p': 0 };
    const tier = (server: ServerCandidate) =>
      // A server that is already serving is worth a little more than one
      // that still has to fetch its first segments - a warm server starts
      // playing at once, a cold one makes the player wait.
      (server.state === 'ready' ? 2 : 0) +
      (isFresh(server.edgeAgeSeconds) ? 10 : 0) +
      (qualityRank[server.quality] ?? 1);
    list.sort((a, b) => {
      const tierA = tier(a);
      const tierB = tier(b);
      if (tierA !== tierB) return tierB - tierA;
      const slotA = slotOrder.get(a.slot) ?? Number.MAX_SAFE_INTEGER;
      const slotB = slotOrder.get(b.slot) ?? Number.MAX_SAFE_INTEGER;
      if (slotA !== slotB) return slotA - slotB;
      return (position.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (position.get(b.id) ?? Number.MAX_SAFE_INTEGER);
    });
    orderRef.current = list.map((server) => server.id);
    return list;
  }, [query.data]);

  return {
    servers,
    rows: serverRows(servers),
    state: query.data?.state ?? 'unknown',
    services: query.data?.services ?? [],
    choice: query.data?.choice ?? 'auto',
    detail: query.data?.detail ?? null,
    isLoading: query.isPending && Boolean(streamKey),
    isError: query.isError,
    refresh,
    choose,
  };
}

/** Human-readable lag badge: fresh feeds read as "LIVE", stale ones in seconds. */
export function lagLabel(edgeAgeSeconds: number): string {
  if (!Number.isFinite(edgeAgeSeconds)) return 'STALE';
  if (edgeAgeSeconds <= 3) return 'LIVE';
  if (edgeAgeSeconds < 60) return `+${Math.round(edgeAgeSeconds)}s`;
  const minutes = Math.floor(edgeAgeSeconds / 60);
  return `+${minutes}m`;
}

/** True when a server is close enough to the live edge to be worth showing first. */
export function isFresh(edgeAgeSeconds: number): boolean {
  return Number.isFinite(edgeAgeSeconds) && edgeAgeSeconds <= 12;
}
