// The second door of a channel of the mirror.
//
// A channel of the mirror is reachable in more than one way. The embed page
// the app has always read is one of them - and when the edge it hands out is
// refusing this machine, the channel is not gone: it is behind a door the app
// was not opening.
//
// The mirror's own player pages name that second door. A channel's player
// page points at a player of its own, which serves the plain address of the
// channel's playlist - the same picture, from a different machine, read the
// way that machine wants to be read.
//
// Two steps, both pages the site itself publishes:
//   - the channel's player page names the player and its slug
//   - the player's page hands out the address of the playlist, token and all
//
// The token in that address carries the slug and the time it was minted, and
// it is minted again whenever the page is read - so a feed that lives a
// while is fed by tokens that are still young, the same as the other door.
//
// The slug of a channel is the same on every read: it is kept, one page read
// for the whole life of the channel, and the playlist is minted fresh each
// time the channel's feeds are asked for.

import { providerText } from '@/lib/server/sources/providers/http';

/** The sites the mirror's schedule and pages are read from, best first. */
const SITES: readonly string[] = ['https://thedaddy.li', 'https://dlhd.st'];

/** The player the second door is read from. */
const WIDEIPTV = 'https://wideiptv.top';

/** How long the slug of a channel is kept. The name never changes. */
const SLUG_TTL_MS = 60 * 60_000;

interface SlugEntry {
  readonly slug: string;
  readonly at: number;
}

/** The slug of every channel the app has read, by the channel's id. */
const slugs = new Map<string, SlugEntry>();
/** One slug lookup in flight per channel, shared by both door callers. */
const slugInFlight = new Map<string, Promise<string | null>>();

function cachedSlug(channelId: number | string): string | null {
  const entry = slugs.get(String(channelId));
  if (!entry) return null;
  if (Date.now() - entry.at > SLUG_TTL_MS) {
    slugs.delete(String(channelId));
    return null;
  }
  return entry.slug;
}

/** The player named by a schedule's wrapper page, when it wraps the address. */
function wrapperSlug(body: string): string | null {
  const player = (text: string) => text.match(/https?:\/\/wideiptv\.top\/player\/([a-z0-9_-]+)/i)?.[1] ?? null;
  const direct = player(body);
  if (direct) return direct;

  // Some schedule pages now point at a small Blogspot wrapper. Its script
  // contains one Base64 program whose inner atob holds the ordinary player URL.
  const outer = body.match(/zdec\s*=\s*["']([a-z0-9+/=]+)["']/i)?.[1];
  if (!outer) return null;
  try {
    const program = Buffer.from(outer, 'base64').toString('utf8');
    const nested = program.match(/atob\(\s*["']([a-z0-9+/=]+)["']\s*\)/i)?.[1];
    const decoded = nested ? Buffer.from(nested, 'base64').toString('utf8') : program;
    return player(decoded);
  } catch {
    return null;
  }
}

/** Reads a page, and answers with nothing when it does not. */
async function readPage(url: string, referer: string): Promise<string | null> {
  return providerText(url, { timeoutMs: 10_000, headers: { referer, 'accept-language': 'en-US,en;q=0.9' } });
}

/** The slug of the player page of a channel, kept once it is known. */
async function slugOf(channelId: number | string): Promise<string | null> {
  const kept = cachedSlug(channelId);
  if (kept) return kept;
  const key = String(channelId);
  const running = slugInFlight.get(key);
  if (running) return running;

  const work = (async (): Promise<string | null> => {
    for (const site of SITES) {
      const body = await readPage(`${site}/player/stream-${channelId}.php`, `${site}/watch.php?id=${channelId}`);
      if (!body) continue;
      const iframe =
        body.match(/<iframe[^>]+id="thatframe"[^>]+src="([^"]+)"/i)?.[1] ??
        body.match(/<iframe[^>]+src="([^"]+)"[^>]+id="thatframe"/i)?.[1];
      if (!iframe) continue;
      try {
        const frame = new URL(iframe, `${site}/`);
        let slug = frame.searchParams.get('stream');
        if (!slug) {
          const wrapper = await readPage(frame.toString(), `${site}/player/stream-${channelId}.php`);
          slug = wrapper ? wrapperSlug(wrapper) : null;
        }
        if (!slug) continue;
        slugs.set(key, { slug, at: Date.now() });
        return slug;
      } catch {
        // A malformed wrapper is only this door failing; the other mirror door
        // and the next schedule domain remain available.
      }
    }
    return null;
  })();

  slugInFlight.set(key, work);
  try {
    return await work;
  } finally {
    slugInFlight.delete(key);
  }
}

/**
 * The player page of a channel, the way that door is known.
 *
 * The address in it carries a token that changes whenever the page is read,
 * so it is not what the door is called: the page itself is. The same page is
 * read for the whole life of the channel, and the app opens it again when the
 * door is read - which is what hands out a fresh address.
 */
export async function wideIptvPlayer(channel: number | string): Promise<string | null> {
  const slug = await slugOf(channel);
  return slug ? `${WIDEIPTV}/player/${encodeURIComponent(slug)}` : null;
}

function playlistFromPlayerPage(body: string): string | null {
  // The address, the way the player of that page is given it.
  const address = body.match(/streamUrl:\s*"((?:\\\/|[^"])+)"/)?.[1];
  if (!address) return null;
  const manifestUrl = address.replace(/\\\//g, '/');
  return manifestUrl.startsWith('http') && manifestUrl.includes('.m3u8') ? manifestUrl : null;
}

/**
 * Renews the playlist of a player page directly.
 *
 * The provider's token lives for a few minutes; asking only that player page
 * mints a fresh one without re-reading the schedule or every other channel
 * of the event. This is the path used when a playing feed is nearing its
 * token expiry.
 */
export async function wideIptvManifestFromPlayer(playerUrl: string): Promise<string | null> {
  let url: URL;
  try {
    url = new URL(playerUrl);
  } catch {
    return null;
  }
  if (!/(^|\.)wideiptv\.top$/i.test(url.hostname) || !url.pathname.startsWith('/player/')) return null;
  const slug = decodeURIComponent(url.pathname.slice('/player/'.length)).replace(/\/+$/, '');
  if (!slug) return null;
  const body = await readPage(
    `${WIDEIPTV}/player/${encodeURIComponent(slug)}`,
    `${WIDEIPTV}/daddy.php?stream=${encodeURIComponent(slug)}`,
  );
  return body ? playlistFromPlayerPage(body) : null;
}

/**
 * The playlist of a channel, minted by its second door.
 *
 * Answers with null when the door is not there: the channel is still a
 * channel of the mirror - the other door carries it - and a door that cannot
 * be read right now is not a door that is gone.
 */
export async function wideIptvManifestUrl(channel: number | string): Promise<string | null> {
  const slug = await slugOf(channel);
  if (!slug) return null;

  const playerUrl = `${WIDEIPTV}/player/${encodeURIComponent(slug)}`;
  const body = await readPage(playerUrl, `${WIDEIPTV}/daddy.php?stream=${encodeURIComponent(slug)}`);
  return body ? playlistFromPlayerPage(body) : null;
}