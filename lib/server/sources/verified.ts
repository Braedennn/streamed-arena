// The feeds of a match the app has seen answer.
//
// The board tells the user how many feeds a match has, and the user reads
// that number and clicks the card. So the number has to mean one thing: the
// feeds the app has seen answer - the playlist came, it held segments, and
// the newest one was video.
//
// A door that did not answer is not counted. The app keeps it - the provider
// may not have switched the match on yet, and the token may have expired -
// but a door is a way in, not a feed the user can watch yet.
//
// One feed is counted once. A provider serves the same feed from more than
// one host - the site itself and its mirror - and those are doors of one
// feed, not feeds of their own.
//
// The doors and the feeds are described here by what this count needs of
// them, and nothing else: the count is the same whatever the app found them
// in, and it can be checked on its own.

/** The feeds of a match that answered, and whether one of them is sharp. */
export interface VerifiedFeeds {
  /** How many feeds answered. */
  readonly count: number;
  /** True when one of them is served in 720p or better. */
  readonly hd: boolean;
}

/** A door the app resolved for a match. */
export interface VerifiedDoor {
  /** The playlist of the door. */
  readonly manifestUrl: string;
  /** The quality the door is served in. */
  readonly quality: string;
  /** True when the door answered with media. */
  readonly alive: boolean;
}

/** A feed of a provider that the app measured. */
export interface VerifiedFeed {
  /** The quality the feed is served in. */
  readonly quality: string;
  /** True when the feed did not answer when it was asked. */
  readonly unmeasured: boolean;
  /** Where the feed was found. */
  readonly candidate: {
    /** The playlist the app would pull. */
    readonly manifestUrl: string;
    /** What the feed is known by, when its address is not that. */
    readonly identity?: string;
    /** The service and event the feed belongs to. */
    readonly providerId?: string;
    readonly eventId?: string;
    /** The channel name the service gives the feed. */
    readonly title?: string;
  };
}

/** The quality a feed is served in, as the app names it. */
export function isHdQuality(quality: string): boolean {
  const text = quality.trim().toLowerCase();
  if (!text) return false;
  if (text === 'hd' || text === 'fhd' || text === 'uhd' || text === '4k') return true;
  const value = Number.parseInt(text, 10);
  return Number.isFinite(value) && value >= 720;
}

/**
 * The identity of a feed: one feed counted once, however many doors lead to it.
 *
 * A feed that was published on a page is known by that page - the address it
 * leads to carries a token, and the token changes. A feed that came straight
 * from an address is known by the tail of that address: the name of the feed
 * is in the path of the playlist (".../live/<feed>/index.m3u8").
 */
export function feedKey(manifestUrl: string, identity: string): string {
  if (identity) return identity;
  const path = manifestUrl.split('?')[0] ?? '';
  const parts = path.split('/').filter(Boolean);
  const last = parts.at(-1) ?? '';
  const name = last.toLowerCase() === 'index.m3u8' ? parts.at(-2) ?? '' : last;
  return name || manifestUrl;
}

/** The canonical identity of one measured feed. */
function verifiedKey(feed: VerifiedFeed): string {
  const candidate = feed.candidate;
  // DaddyLive's primary and WideIPTV pages are two doors of one channel. The
  // channel name is shared; only the second door adds its player suffix.
  if (candidate.providerId === 'api:daddylive' && candidate.eventId && candidate.title) {
    const channel = candidate.title.replace(/\s+\(mirror player\)$/i, '').trim();
    return `daddylive|${candidate.eventId}|${channel}`;
  }
  return feedKey(candidate.manifestUrl, candidate.identity ?? '');
}

/**
 * The feeds of a match that answered.
 *
 * Two lists are looked at: the doors the app's own scraper resolved for the
 * match, and the feeds the provider APIs published for it. A door counts when
 * it answered with media, and a feed counts when it was measured - which is
 * the same thing: the playlist came, it held segments, and the newest one
 * was video.
 */
export function verifiedOf(
  doors: readonly VerifiedDoor[],
  feeds: readonly VerifiedFeed[],
): VerifiedFeeds {
  const found = new Map<string, string>();

  // The app's own scraper: the doors it resolved for this match, and the ones
  // that answered.
  for (const door of doors) {
    if (!door.alive) continue;
    found.set(feedKey(door.manifestUrl, ''), door.quality);
  }

  // The provider APIs: the feeds that were measured, which are the feeds that
  // played when they were asked.
  for (const feed of feeds) {
    if (feed.unmeasured) continue;
    const key = verifiedKey(feed);
    if (!found.has(key)) found.set(key, feed.quality);
  }

  let hd = false;
  for (const quality of found.values()) {
    if (isHdQuality(quality)) hd = true;
  }
  return { count: found.size, hd };
}
