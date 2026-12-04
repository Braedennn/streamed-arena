// Lazy AK47Live fallback, ported from live-sport-plugin at ced30efb.
// Only the selected event's direct HLS candidates leave this module. Catalog
// reads are cached and single-flight; no Stremio server or media proxy is used.

import { createDecipheriv } from 'node:crypto';
import { upstreamText } from '@/lib/server/upstream';
import { safeExternalUrl } from '@/lib/server/outbound';
import { sameEvent, teamsOfTitle } from '@/lib/server/sources/providers/names';
import type { SourceCandidate } from '@/lib/server/sources/types';

const EVENTS_URL = 'https://hellobabu.xyz/events.txt';
const AK47_BASE_URL = 'https://hellobabu.xyz';
const PLAYLIST_FEEDS = ['https://fawasp.pages.dev/playlist.txt', 'https://axsp.pages.dev/playlist.txt'] as const;
const DEFAULT_REFERER = 'http://www.fawanews.sc/';
const DEFAULT_ORIGIN = 'http://www.fawanews.sc';
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';
const AK47_KEY = Buffer.from('az1sUE8zNnNUVXpN', 'ascii');
const AK47_IV = Buffer.from('dz00QVhsNmZZU0Fw', 'ascii');
const CACHE_TTL_MS = 180_000;
const MAX_CANDIDATES = 2;
const DATE_TOLERANCE_MS = 6 * 60 * 60_000;
const NOT_STARTED_GRACE_MS = 10 * 60_000;

interface PlaybackHeaders {
  referer: string;
  origin: string;
  userAgent: string;
}

interface Ak47Source extends Partial<PlaybackHeaders> {
  readonly id: string;
  readonly channelName: string;
  readonly linksPath?: string;
  readonly streamIndex?: number;
  readonly url?: string;
}

export interface Ak47Event {
  readonly id: string;
  readonly title: string;
  readonly teams: readonly [string, string];
  readonly startsAt: number;
  readonly endsAt: number;
  readonly sources: readonly Ak47Source[];
}

export interface Ak47MatchRequest {
  readonly title: string;
  readonly teams: readonly [string, string];
  /** Milliseconds since Unix epoch, or zero when unknown. */
  readonly startsAt: number;
  readonly state?: string;
  readonly signal?: AbortSignal;
  readonly now?: number;
}

interface CatalogEntry {
  at: number;
  events: Ak47Event[];
}

let cached: CatalogEntry | null = null;
let pendingCatalog: Promise<Ak47Event[]> | null = null;

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
}

function pairKey(teams: readonly [string, string]): string {
  return `${normalize(teams[0])}|${normalize(teams[1])}`;
}

function utcStamp(date: unknown, time: unknown): number {
  if (typeof date !== 'string' || typeof time !== 'string') return 0;
  const d = date.split('/').map(Number);
  const t = time.split(':').map(Number);
  if (d.length !== 3 || t.length < 2 || d.some((part) => !Number.isFinite(part))) return 0;
  const stamp = Date.UTC(d[2] ?? 0, (d[1] ?? 1) - 1, d[0] ?? 1, t[0] ?? 0, t[1] ?? 0, t[2] ?? 0);
  return Number.isFinite(stamp) ? stamp : 0;
}

function decrypt(raw: string): unknown {
  try {
    const outer = Buffer.from(raw.trim(), 'base64');
    for (let index = 0; index < outer.length - 1; index += 2) {
      const value = outer[index];
      outer[index] = outer[index + 1] ?? 0;
      outer[index + 1] = value ?? 0;
    }
    outer.reverse();
    const ciphertext = Buffer.from(outer.toString('ascii'), 'base64');
    const decipher = createDecipheriv('aes-128-cbc', AK47_KEY, AK47_IV);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return JSON.parse(plain) as unknown;
  } catch {
    return null;
  }
}

function safeContext(raw: unknown, fallback: string, originOnly = false): string {
  if (typeof raw !== 'string' || raw.length > 2048 || /[\u0000-\u0020\u007f]/.test(raw)) return fallback;
  if (!safeExternalUrl(raw, false)) return fallback;
  try {
    const parsed = new URL(raw);
    return originOnly ? parsed.origin : parsed.href;
  } catch {
    return fallback;
  }
}

function safeUserAgent(raw: unknown): string {
  return typeof raw === 'string' && raw.length <= 512 && /^[\x20-\x7e]+$/.test(raw) ? raw : DEFAULT_UA;
}

/** Direct HLS only: no DASH, DRM, embed/WASM, local addresses or credentials. */
export function hostableAk47Url(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length > 8192 || /[\u0000-\u0020\u007f]/.test(raw)) return false;
  if (!safeExternalUrl(raw)) return false;
  try {
    const url = new URL(raw);
    if (!/\.m3u8$/i.test(url.pathname)) return false;
    return !/(?:\/dash\/|cenc|embed\.st|embedindia\.st|strmd\.st|gasm|wasm)/i.test(raw);
  } catch {
    return false;
  }
}

function cleanTitle(raw: string): { title: string; channelName: string } {
  let title = raw.trim();
  let channelName = 'HLS';
  const suffix = /[-–—\s]+(CH\s*\d+|Server\s*\d+|HD\s*SERVER\s*\d+|PPV\s*\d*)/i.exec(title);
  if (suffix) {
    channelName = suffix[1]?.trim() || channelName;
    title = title.replace(suffix[0], '').trim();
  }
  title = title.replace(/^(?:Boxing|MMA|UFC|AEW|WWE|Football|Soccer|Basketball|Baseball|Hockey)\s*:\s*/i, '');
  return { title: title.replace(/[-–—\s]+$/, '').trim() || raw.trim(), channelName };
}

function teamsOf(raw: string): [string, string] {
  const teams = teamsOfTitle(raw);
  if (teams[0] && teams[1]) return teams;
  const matched = /^(.+?)\s+(?:vs\.?|v\.?|@)\s+(.+?)$/i.exec(raw);
  return matched?.[1] && matched[2] ? [matched[1].trim(), matched[2].trim()] : ['', ''];
}

/** Parses the two public M3U indexes without treating their HD labels as measurements. */
export function parseAk47M3u(content: string): { title: string; group: string; source: Ak47Source }[] {
  const rows: { title: string; group: string; source: Ak47Source }[] = [];
  let headers: Partial<PlaybackHeaders> = {};
  const lines = content.split(/\r?\n/);
  const readOption = (line: string) => {
    const option = line.slice('#EXTVLCOPT:'.length);
    const equals = option.indexOf('=');
    if (equals < 0) return;
    const key = option.slice(0, equals).trim().toLowerCase();
    const value = option.slice(equals + 1).trim();
    if (key === 'http-referrer' || key === 'http-referer') headers.referer = value;
    else if (key === 'http-origin') headers.origin = value;
    else if (key === 'http-user-agent') headers.userAgent = value;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]?.trim() ?? '';
    if (line.startsWith('#EXTVLCOPT:')) {
      readOption(line);
      continue;
    }
    if (!line.startsWith('#EXTINF:')) continue;
    const group = /group-title="([^"]*)"/i.exec(line)?.[1]?.trim() ?? '';
    const comma = line.lastIndexOf(',');
    const display = (comma >= 0 ? line.slice(comma + 1) : '').trim();
    let url = '';
    while (index + 1 < lines.length) {
      index += 1;
      const next = lines[index]?.trim() ?? '';
      if (next.startsWith('#EXTINF:')) {
        index -= 1;
        break;
      }
      if (next.startsWith('#EXTVLCOPT:')) {
        readOption(next);
        continue;
      }
      if (next && !next.startsWith('#')) {
        url = next;
        break;
      }
    }
    const cleaned = cleanTitle(display);
    if (hostableAk47Url(url)) {
      rows.push({
        title: cleaned.title,
        group,
        source: {
          id: url,
          url,
          channelName: cleaned.channelName,
          referer: headers.referer ?? DEFAULT_REFERER,
          origin: headers.origin ?? DEFAULT_ORIGIN,
          userAgent: headers.userAgent ?? DEFAULT_UA,
        },
      });
    }
    headers = {};
  }
  return rows;
}

async function read(
  url: string,
  timeoutMs: number,
  signal?: AbortSignal,
  headers: Record<string, string> = {},
): Promise<string> {
  try {
    const response = await upstreamText(url, {
      headers: { 'user-agent': 'okhttp/4.9.2', ...headers },
      timeoutMs,
      retries: 1,
      signal,
      guardExternal: true,
    });
    return response.status >= 200 && response.status < 300 ? response.body : '';
  } catch {
    return '';
  }
}

function eventId(title: string): string {
  return `ak47_${normalize(title).replace(/\s+/g, '_') || 'match'}`;
}

async function loadCatalog(): Promise<Ak47Event[]> {
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 9_000);
  try {
    const [eventsBody, ...playlistBodies] = await Promise.all([
      read(EVENTS_URL, 8_000, controller.signal),
      ...PLAYLIST_FEEDS.map((url) => read(url, 6_000, controller.signal)),
    ]);
    // A complete transport failure is not an empty catalog. Do not cache it
    // for three minutes and hide an event that a retry can already reach.
    if (!eventsBody && playlistBodies.every((body) => !body)) {
      throw new Error('AK47 catalog did not answer');
    }
    const events = new Map<string, Ak47Event>();
    const knownByTitle = new Map<string, { startsAt: number; endsAt: number }>();
    const knownByPair = new Map<string, { startsAt: number; endsAt: number }>();
    const now = Date.now();
    const payload = eventsBody ? decrypt(eventsBody) : null;
    if (Array.isArray(payload)) {
      for (const item of payload) {
        try {
          const raw = item && typeof item === 'object' ? (item as { event?: unknown }).event : null;
          const event = typeof raw === 'string' ? JSON.parse(raw) as Record<string, unknown> : raw as Record<string, unknown>;
          if (!event || event.visible === false) continue;
          const first = typeof event.teamAName === 'string' ? event.teamAName.trim() : '';
          const second = typeof event.teamBName === 'string' ? event.teamBName.trim() : '';
          if (!first || !second || first.toLowerCase() === second.toLowerCase()) continue;
          const startsAt = utcStamp(event.date, event.time);
          const endsAt = utcStamp(event.end_date, event.end_time);
          if ((endsAt > 0 && now > endsAt + 30 * 60_000) || (endsAt === 0 && startsAt > 0 && now > startsAt + 4 * 60 * 60_000)) continue;
          const title = `${first} vs ${second}`;
          const teams: [string, string] = [first, second];
          const path = typeof event.links === 'string' && /^pro\/[a-z0-9._/-]+$/i.test(event.links) && !event.links.includes('..')
            ? event.links
            : '';
          const names = Array.isArray(event.link_names) ? event.link_names.filter((name): name is string => typeof name === 'string') : [];
          const sources: Ak47Source[] = path
            ? (names.length > 0 ? names : ['HLS']).slice(0, 12).map((name, streamIndex) => ({
                id: `${path}#${streamIndex}`,
                channelName: name.trim() || 'HLS',
                linksPath: path,
                streamIndex,
              }))
            : [];
          const id = eventId(title);
          const previous = events.get(id);
          const seen = new Set(previous?.sources.map((source) => source.id) ?? []);
          const merged = [...(previous?.sources ?? [])];
          for (const source of sources) if (!seen.has(source.id)) merged.push(source);
          const value = { id, title, teams, startsAt, endsAt, sources: merged };
          events.set(id, value);
          knownByTitle.set(normalize(title), { startsAt, endsAt });
          knownByPair.set(pairKey(teams), { startsAt, endsAt });
          knownByPair.set(pairKey([second, first]), { startsAt, endsAt });
        } catch {
          // One malformed scheduled row does not discard the other providers' rows.
        }
      }
    }

    for (const body of playlistBodies) {
      for (const row of parseAk47M3u(body)) {
        const teams = teamsOf(row.title);
        if (!teams[0] || !teams[1]) continue;
        const id = eventId(row.title);
        const previous = events.get(id);
        const known = knownByTitle.get(normalize(row.title)) ?? knownByPair.get(pairKey(teams)) ?? knownByPair.get(pairKey([teams[1], teams[0]]));
        const value: Ak47Event = previous ?? {
          id,
          title: row.title,
          teams,
          startsAt: known?.startsAt ?? 0,
          endsAt: known?.endsAt ?? 0,
          sources: [],
        };
        if (!value.sources.some((source) => source.id === row.source.id)) {
          events.set(id, { ...value, sources: [...value.sources, row.source] });
        }
      }
    }
    return [...events.values()];
  } finally {
    clearTimeout(deadline);
  }
}

function catalog(signal?: AbortSignal): Promise<Ak47Event[]> {
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return Promise.resolve(cached.events);
  if (!pendingCatalog) {
    pendingCatalog = loadCatalog()
      .then((events) => {
        cached = { at: Date.now(), events };
        return events;
      })
      .catch(() => cached?.events ?? [])
      .finally(() => {
        pendingCatalog = null;
      });
  }
  const work = pendingCatalog;
  if (!signal) return work;
  return new Promise<Ak47Event[]>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('aborted'));
      return;
    }
    const abort = () => reject(new Error('aborted'));
    signal.addEventListener('abort', abort, { once: true });
    void work.then(
      (events) => {
        signal.removeEventListener('abort', abort);
        resolve(events);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', abort);
        reject(error instanceof Error ? error : new Error('catalog failed'));
      },
    );
  });
}

/** Starts only the clicked event's shared catalog lookup, before team metadata is ready. */
export async function prepareAk47LiveCatalog(signal?: AbortSignal): Promise<void> {
  await catalog(signal);
}

/** Exact event identity plus schedule safeguards; title similarity alone never matches. */
export function selectAk47Event(events: readonly Ak47Event[], request: Ak47MatchRequest): Ak47Event | null {
  if (!request.teams[0] || !request.teams[1]) return null;
  const now = request.now ?? Date.now();
  if (request.state === 'pre' && request.startsAt > now + NOT_STARTED_GRACE_MS) return null;
  for (const event of events) {
    if (!sameEvent(request.teams, event.teams)) continue;
    if (event.startsAt > now + NOT_STARTED_GRACE_MS) continue;
    if (event.endsAt > 0 && now > event.endsAt + 30 * 60_000) continue;
    if (request.startsAt > 0 && event.startsAt > 0 && Math.abs(request.startsAt - event.startsAt) > DATE_TOLERANCE_MS) continue;
    if (event.startsAt === 0 && request.startsAt > now + NOT_STARTED_GRACE_MS) continue;
    return event;
  }
  return null;
}

function headersOf(source: Partial<PlaybackHeaders>): PlaybackHeaders {
  const referer = safeContext(source.referer, DEFAULT_REFERER);
  const origin = safeContext(source.origin, new URL(referer).origin, true);
  return { referer, origin, userAgent: safeUserAgent(source.userAgent) };
}

async function resolveSource(source: Ak47Source, signal?: AbortSignal): Promise<{ url: string; headers: PlaybackHeaders; channelName: string } | null> {
  let url = source.url ?? '';
  const headers = headersOf(source);
  if (source.linksPath) {
    const body = await read(`${AK47_BASE_URL}/${source.linksPath}`, 6_000, signal);
    const payload = body ? decrypt(body) : null;
    if (!Array.isArray(payload)) return null;
    const selected = (payload[source.streamIndex ?? 0] ?? payload.find((row) => row?.name === source.channelName) ?? payload[0]) as Record<string, unknown> | undefined;
    if (!selected || selected.drm_scheme || selected.key || selected.kid) return null;
    const tokenText = typeof selected.tokenApi === 'string' ? selected.tokenApi : JSON.stringify(selected.tokenApi ?? '');
    if (/(?:embed\.st|embedindia\.st|strmd\.st|gasm|wasm)/i.test(`${String(selected.link ?? '')} ${tokenText}`)) return null;
    if (typeof selected.link === 'string' && selected.link) {
      const [link = '', ...context] = selected.link.split('|');
      url = link.trim();
      for (const pair of context.join('|').split('&')) {
        const equals = pair.indexOf('=');
        if (equals < 0) continue;
        const key = pair.slice(0, equals).trim().toLowerCase();
        const value = pair.slice(equals + 1).trim();
        if (key === 'referer' || key === 'http-referrer') headers.referer = safeContext(value, headers.referer);
        else if (key === 'origin' || key === 'http-origin') headers.origin = safeContext(value, headers.origin, true);
        else if (key === 'user-agent' || key === 'http-user-agent') headers.userAgent = safeUserAgent(value);
      }
      if (headers.origin === DEFAULT_ORIGIN && headers.referer !== DEFAULT_REFERER) headers.origin = new URL(headers.referer).origin;
    } else if (selected.tokenApi) {
      try {
        const token = typeof selected.tokenApi === 'string' ? JSON.parse(selected.tokenApi) as { api?: unknown } : selected.tokenApi as { api?: unknown };
        if (!token || !safeExternalUrl(String(token.api ?? ''))) return null;
        const body = await read(String(token.api), 5_000, signal, {
          'user-agent': DEFAULT_UA,
          referer: 'https://hellobabu.xyz/',
        });
        try {
          const parsed = JSON.parse(body) as { playback_url?: unknown; url?: unknown };
          url = String(parsed.playback_url ?? parsed.url ?? '');
        } catch {
          url = /hlsManifestUrl":"([^"]+)"/.exec(body)?.[1]?.replace(/\\\//g, '/') ??
            /"src"\s*:\s*"(https?:\/\/[^"]+\.m3u8[^"]*)"/i.exec(body)?.[1] ?? '';
          if (url) {
            headers.referer = safeContext(String(token.api), headers.referer);
            headers.origin = new URL(headers.referer).origin;
          }
        }
      } catch {
        return null;
      }
    }
  }
  return hostableAk47Url(url) ? { url, headers, channelName: source.channelName } : null;
}

/** Resolves at most two feeds of the exact requested event; nothing is ingested here. */
export async function resolveAk47LiveCandidates(request: Ak47MatchRequest): Promise<SourceCandidate[]> {
  try {
    const events = await catalog(request.signal);
    const event = selectAk47Event(events, request);
    if (!event) return [];
    const candidates: SourceCandidate[] = [];
    for (const source of event.sources) {
      if (request.signal?.aborted || candidates.length >= MAX_CANDIDATES) break;
      const resolved = await resolveSource(source, request.signal);
      if (!resolved) continue;
      candidates.push({
        providerId: 'api:ak47live',
        providerLabel: 'AK47Live',
        title: `${event.title} · ${resolved.channelName}`,
        manifestUrl: resolved.url,
        identity: `ak47live:${event.id}:${source.id}`,
        referers: [resolved.headers.referer],
        requestHeaders: {
          referer: resolved.headers.referer,
          origin: resolved.headers.origin,
          'user-agent': resolved.headers.userAgent,
        },
        guardExternal: true,
        // The provider's HD label is not evidence. A direct media playlist is
        // reported as SD/unknown unless its actual master rendition is sharper.
        quality: 'SD',
        network: '',
        eventId: event.id,
      });
    }
    return candidates;
  } catch {
    return [];
  }
}
