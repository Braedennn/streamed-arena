// How many feeds a match has.
//
// The board shows the number of feeds of every match that is on, and the
// number is the number of feeds the app has seen answer: the playlist came,
// it held segments, and the newest one was video. That is the same question
// the app asks when it opens a match - so the number on the card is the
// number the user gets when they click it.
//
// A provider's own list is not that number. A provider publishes a door for a
// match that has not started yet, a door whose token has expired, a door on
// an edge that is cold - and a card that says "12 feeds" over a match that
// plays nothing is exactly the bug this number used to be.
//
// The work happens in the background, one match at a time, so the board is
// never waiting for it: the board answers with the numbers it has, and the
// rest fill in as they are found. While the app is still looking, the card
// says "looking for feeds" - never "0 feeds".

import { strictMode } from '@/lib/server/mode';
import { isProviderMatch, resolveServers } from '@/lib/server/streamfree';
import { resolveNativeMatchSources } from '@/lib/server/sources/resolve';
import { isHdQuality, verifiedOf, type VerifiedFeeds } from '@/lib/server/sources/verified';
import { hasWatchers } from '@/lib/server/media/watchers';

export { isHdQuality, verifiedOf };
export type { VerifiedFeeds };

export interface FeedCount {
  /** How many feeds there are. */
  readonly count: number;
  /** True when one of them is served in 720p or better. */
  readonly hd: boolean;
  /** When the number was taken. */
  readonly at: number;
  /** True when the app itself played the feeds of the match. */
  readonly measured: boolean;
  /** False when the app has not found a feed that answered yet. */
  readonly known: boolean;
}

/** How long a number is used before it is looked up again. */
const COUNT_TTL_MS = 5 * 60_000;
/** How long the app waits between two matches it counts. */
const JOB_PAUSE_MS = 400;
/** How many matches may wait to be counted. */
const MAX_QUEUE = 64;
/** Board measurements run one at a time; selected playback owns the network. */
const MAX_WORKERS = 1;
/**
 * How long the app waits before it looks again for a number it does not have.
 *
 * A count that found nothing means the feeds did not answer - and looking
 * again means opening the pages of the match and asking its feeds once more.
 * That is worth doing now and then, and worth doing when the user opens the
 * match; it is not worth doing every few seconds for every match on the
 * board.
 */
const RETRY_AFTER_MS = 2 * 60_000;

const STORE_KEY = '__arena_feed_counts__';

interface Store {
  readonly counts: Map<string, FeedCount>;
  readonly queue: string[];
  readonly working: Set<string>;
  running: boolean;
}

function store(): Store {
  const global = globalThis as unknown as Record<string, unknown>;
  const existing = global[STORE_KEY];
  if (existing) return existing as Store;
  const created: Store = { counts: new Map(), queue: [], working: new Set(), running: false };
  global[STORE_KEY] = created;
  return created;
}

/** What the app knows about the feeds of a match right now. */
export function feedCountOf(streamKey: string): FeedCount | undefined {
  const entry = store().counts.get(streamKey);
  if (!entry) return undefined;
  if (Date.now() - entry.at > COUNT_TTL_MS) {
    store().counts.delete(streamKey);
    return undefined;
  }
  if (process.env.ARENA_MEDIA_DEBUG === '1') {
    console.log(
      `[counts] read ${streamKey}: ${entry.count} feeds (known=${entry.known}, measured=${entry.measured}, age=${Date.now() - entry.at}ms)`,
    );
  }
  return entry;
}

/* ------------------------------------------------------------------ */
/* The feeds the app has verified                                       */
/* ------------------------------------------------------------------ */

/**
 * The feeds of a match that answered, looked up now.
 *
 * The native providers are asked who knows the match, every feed they publish
 * is measured, and the ones that played are counted. The clicked-match-only
 * fallback is deliberately excluded: loading the board never resolves AK47.
 */
export async function verifiedFeedsFor(streamKey: string): Promise<VerifiedFeeds> {
  const [pool, resolution] = await Promise.all([
    isProviderMatch(streamKey)
      .then((known) => (known ? resolveServers(streamKey) : null))
      .catch(() => null),
    resolveNativeMatchSources(streamKey).catch(() => null),
  ]);
  if (!resolution) return { count: 0, hd: false };
  return verifiedOf(pool?.servers ?? [], resolution.sources);
}

/**
 * Writes down what the app measured.
 *
 * A measured number is the truth: the app fetched the media of that match
 * and counted the feeds that played. It is not overwritten by a number that
 * was only looked up in the background.
 *
 * One exception: a measurement that found nothing is not written down. It is
 * not a statement about the match - it says that the app could not play any
 * of its feeds from this machine. The board should not tell the user that a
 * match that is on has no feeds: it says "looking" until the app has
 * something to show.
 */
export function noteFeedCount(streamKey: string, count: number, hd: boolean): void {
  const s = store();
  const existing = s.counts.get(streamKey);
  if (existing && existing.measured && Date.now() - existing.at < COUNT_TTL_MS) return;
  /*
   * A measurement that found nothing is not written down.
   *
   * It is not a statement about the match: it says that the app could not
   * play any of its feeds from this machine. The providers still publish
   * them, and the board should not tell the user that a match that is on has
   * no feeds - it says "looking" until the app has something to show.
   */
  if (count <= 0) return;
  s.counts.set(streamKey, { count, hd, at: Date.now(), measured: true, known: true });
}

/**
 * Asks for the number of feeds of a match.
 *
 * The number is found in the background: the board does not wait for it, and
 * the match is only counted once.
 */
export function requestFeedCount(streamKey: string): void {
  // The Android TV cards do not display feed counts. Resolving every live
  // match anyway opened provider embeds and consumed the device's memory
  // while the viewer was only browsing. Opening a match still measures and
  // records its real count; desktop keeps the background count behaviour.
  if (!streamKey || process.env.ARENA_BOARD_COUNTS === '0' || hasWatchers()) return;
  const s = store();
  const existing = s.counts.get(streamKey);
  if (existing) {
    const age = Date.now() - existing.at;
    // A number that is known is used for a while; a number the app could not
    // find is asked for again, but not on every poll of the board.
    if (existing.known && age < COUNT_TTL_MS) return;
    if (!existing.known && age < RETRY_AFTER_MS) return;
  }
  if (s.working.has(streamKey)) return;
  if (s.queue.includes(streamKey)) return;
  s.queue.push(streamKey);
  while (s.queue.length > MAX_QUEUE) s.queue.shift();
  void pump();
}

/** Counts the matches that are waiting, a few at a time. */
async function pump(): Promise<void> {
  const s = store();
  if (s.running) return;
  s.running = true;
  try {
    for (;;) {
      if (s.queue.length === 0) break;
      if (hasWatchers()) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        continue;
      }
      const key = s.queue.shift();
      if (!key) break;
      const work = countOne(key);
      s.working.add(key);
      void work
        .catch(() => undefined)
        .finally(() => {
          s.working.delete(key);
        });
      // The workers do the work; the pump only keeps a few of them busy and
      // takes the next match when there is room for it.
      while (s.working.size >= MAX_WORKERS) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await new Promise((resolve) => setTimeout(resolve, JOB_PAUSE_MS));
    }
  } finally {
    s.running = false;
  }
}

/**
 * Writes down a number that was counted.
 *
 * A number that was measured - the app fetched the media of that match and
 * counted the feeds that really played - is the truth about it, and a number
 * that was only read from a provider's list does not take its place.
 *
 * A number that was found is not thrown away by a later look that found
 * nothing: a feed that was answered a minute ago was a feed, and the app
 * that cannot play it now does not make it a feed that never existed. The
 * number stays until it is old enough to be looked up again.
 */
function writeCount(s: Store, streamKey: string, count: FeedCount): void {
  const existing = s.counts.get(streamKey);
  if (existing && Date.now() - existing.at < COUNT_TTL_MS) {
    if (existing.measured) return;
    if (existing.known && !count.known) return;
  }
  s.counts.set(streamKey, count);
}

/**
 * Counts one match and writes down what it found. The board never waits on
 * this asynchronous work, and its worker stays occupied until the real media
 * measurements finish so the concurrency limit cannot be bypassed.
 */
async function countOne(streamKey: string): Promise<void> {
  // Keep the key in `working` until the actual resolver settles. Returning at
  // a wrapper deadline while its probes continue would admit more board work
  // and let the same match start a second measurement underneath the first.
  writeCount(store(), streamKey, await lookForFeeds(streamKey));
}

/**
 * The feeds of a match that answered.
 *
 * Every provider that knows the match is asked for its feeds, every feed is
 * measured the way the app measures a feed when it plays it, and the ones
 * that played are counted. The answer is the same one the app gives when the
 * user opens the match - so the board can say the number before the click.
 */
async function lookForFeeds(streamKey: string): Promise<FeedCount> {
  try {
    // The app on its own asks nobody but the carrier, and the carrier's own
    // pages are read when the match is opened. There is nothing to count
    // here, and the board says "looking" rather than a number it cannot
    // stand behind.
    if (hasWatchers() || (await strictMode()) || hasWatchers()) {
      return { count: 0, hd: false, at: Date.now(), measured: false, known: false };
    }

    const verified = await verifiedFeedsFor(streamKey);
    if (process.env.ARENA_MEDIA_DEBUG === '1') {
      console.log(
        `[counts] ${streamKey}: ${verified.count} feeds answered (hd=${verified.hd})`,
      );
    }

    // A match that is on never claims to have no feeds.
    //
    // A feed that did not answer - because the provider has not switched the
    // match on yet, or because the token has expired - has not said that the
    // match has no feeds. It has said nothing. The board says "looking" then,
    // and the number turns up when the feed answers.
    if (verified.count === 0) {
      return { count: 0, hd: false, at: Date.now(), measured: false, known: false };
    }

    return {
      count: verified.count,
      hd: verified.hd,
      at: Date.now(),
      measured: false,
      known: true,
    };
  } catch (error) {
    // The app could not look. The board says "looking" and asks again later.
    if (process.env.ARENA_MEDIA_DEBUG === '1') {
      console.log(
        `[counts] ${streamKey}: the count failed - ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    return { count: 0, hd: false, at: Date.now(), measured: false, known: false };
  }
}
