// The schedule of the mirror, read by the app itself.
//
// DaddyLive publishes every event of the day on its own pages - "all soccer
// events", "college football", "NBA" and so on - together with the channels
// that carry each one. Those pages are plain documents: no frames, no scripts
// and no cloud door in front of them. The app reads them the way a visitor
// would, and keeps the last good answer for a short while.
//
// The pages name hours by the site's own clock; the app does not need those
// hours to be exact. A match is found by the names of its teams - the time
// only orders what is on.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { providerText } from '@/lib/server/sources/providers/http';

const MIRROR_SITES: readonly string[] = [
  'https://thedaddy.li',
  'https://dlhd.st',
];

/**
 * The site the schedule is read from: the one that answered last.
 *
 * The schedule is published on more than one domain - the same pages, the
 * same games, the same channels - and one domain refusing a reader says
 * nothing about the other. A read that fails is taken to the next domain,
 * and the one that answered is kept until it stops answering too.
 */
let site = MIRROR_SITES[0] ?? 'https://thedaddy.li';

/** One page of the schedule, from whichever site answers. */
async function readSchedulePage(path: string, timeoutMs: number): Promise<string> {
  const ordered = [site, ...MIRROR_SITES.filter((candidate) => candidate !== site)];
  for (const candidate of ordered) {
    const body = await readPage(`${candidate}${path}`, timeoutMs);
    if (body) {
      if (candidate !== site) {
        trace(`the schedule is read from ${candidate} from now on`);
        site = candidate;
      }
      return body;
    }
  }
  return '';
}

/** One category of the mirror's schedule, as the site links it. */
export interface MirrorCategory {
  /** The category name, as a visitor reads it ("NBA 🏀"). */
  readonly name: string;
  /** The query the site's own link carries, kept as it was written. */
  readonly query: string;
}

/** The user-facing browser the scraper reads the pages as. */
export const READER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

/** The categories the app keeps its eye on, by the shape of their names. */
const CATEGORY_PATTERNS: readonly RegExp[] = [
  /^All Soccer Events/,
  /College Football/,
  /Am\. Football/,
  /^NBA /,
  /College Basketball/,
  /NHL Ice Hockey/,
  /MMA/,
  /^Boxing/,
];

/** One channel of a mirror event. */
export interface MirrorChannel {
  /** The watch page id ("/watch.php?id=<id>"). */
  readonly id: string;
  /** The channel's name ("TNT Sports 1 UK"). */
  readonly name: string;
}

/** One event of the mirror's board. */
export interface MirrorEvent {
  /** A stable id, built from the channels of the event. */
  readonly id: string;
  /** The names of the two teams, as the mirror spells them. */
  readonly teams: readonly string[];
  /** How the mirror writes the whole line ("australia - a-league"). */
  readonly league: string;
  /** The category the event was found under ("NBA 🏀"). */
  readonly category: string;
  /** The channels that carry the event. */
  readonly channels: readonly MirrorChannel[];
  /** The hour the mirror says, as a unix minute of the day (when given). */
  readonly minuteOfDay: number | null;
}

const SCHEDULE_TTL_MS = 90_000;
const CATEGORY_TTL_MS = 10 * 60_000;

/**
 * How long a good schedule is kept when the site stops answering.
 *
 * The site closes the connection on a reader it does not like - a machine
 * that asks too often, or one whose address it has decided to refuse. That is
 * a state of the door, not of the day's games: the events are still there,
 * the channels of them are still the same channels, and the feeds behind
 * them are still the feeds of those games. So the last good schedule is kept
 * for hours - long enough for the block to pass - and the app keeps serving
 * the matches it knows.
 */
const LAST_GOOD_TTL_MS = 6 * 60 * 60_000;

/**
 * How long the app waits before it asks the site again, after a refusal.
 *
 * The first refusal is followed by a normal pause. More refusals in a row
 * mean the site is not answering this machine at all, and asking again and
 * again is what keeps it that way: the app waits longer each time, up to
 * half an hour.
 */
const BACKOFF_STEPS_MS = [90_000, 3 * 60_000, 10 * 60_000, 30 * 60_000];

const scheduleCache = new Map<string, { at: number; events: MirrorEvent[] }>();
/** The last good answer of every category, kept when the site refuses. */
const lastGood = new Map<string, { at: number; events: MirrorEvent[] }>();
/** The last good answer of the whole board. */
let lastGoodAll: { at: number; events: MirrorEvent[] } | null = null;
/** How many times in a row the site refused to answer. */
let refusals = 0;
/** When the app may ask the site again. */
let nextAttemptAt = 0;
let categoriesAt = 0;
let categoryList: readonly MirrorCategory[] = [];

/** Says what the mirror did, when the app is asked to be loud. */
function trace(message: string): void {
  if (process.env.ARENA_MEDIA_DEBUG !== '1') return;
  console.log(`[mirror] ${message}`);
}

/**
 * Where the last good schedule is kept.
 *
 * The file sits in the app's own data directory: the install directory
 * belongs to the installer, and the data directory is where the app keeps
 * what it learns.
 */
export function mirrorScheduleFilePath(): string {
  const configured = process.env.ARENA_MIRROR_SCHEDULE_FILE?.trim();
  if (configured) return path.resolve(configured);
  const sources = process.env.ARENA_PERSONAL_SOURCES_FILE?.trim();
  if (sources) return path.join(path.dirname(path.resolve(sources)), 'mirror-schedule.json');
  return path.join(process.cwd(), 'mirror-schedule.json');
}

interface StoredSchedule {
  readonly at?: number;
  readonly categories?: readonly {
    readonly at?: unknown;
    readonly name?: unknown;
    readonly query?: unknown;
    readonly events?: unknown;
  }[];
}

/**
 * Writes the last good schedule down.
 *
 * The app is restarted when it is updated, and the site is refused for a
 * while at the same time - so the schedule is written down, and the next
 * start reads it back instead of starting blind.
 */
async function saveSchedule(): Promise<void> {
  const categories = [...lastGood.entries()].map(([query, entry]) => ({
    at: entry.at,
    query,
    name: categoryList.find((category) => category.query === query)?.name ?? query,
    events: entry.events,
  }));
  if (categories.length === 0) return;
  const file = mirrorScheduleFilePath();
  try {
    await mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.tmp`;
    await writeFile(
      temporary,
      // The old whole-file stamp remains for older readers; each category's
      // own stamp is the one that preserves its age across a save.
      JSON.stringify({ at: Math.max(...categories.map((category) => category.at)), categories }),
      'utf8',
    );
    await rename(temporary, file);
  } catch {
    // A schedule that cannot be written down is still a schedule.
  }
}

/**
 * Reads the schedule that was written down.
 *
 * The answer is used when the site does not answer: the events of a day that
 * has not changed much are better than an empty board, and the app can still
 * mint the feeds of the channels it knows.
 */
async function loadSchedule(): Promise<void> {
  const file = mirrorScheduleFilePath();
  let stored: StoredSchedule;
  try {
    stored = JSON.parse(await readFile(file, 'utf8')) as StoredSchedule;
  } catch {
    return;
  }
  const storedAt = typeof stored.at === 'number' ? stored.at : 0;
  for (const category of stored.categories ?? []) {
    const query = typeof category.query === 'string' ? category.query : '';
    if (!query) continue;
    const at = typeof category.at === 'number' ? category.at : storedAt;
    if (!at || Date.now() - at > LAST_GOOD_TTL_MS) continue;
    const events = (Array.isArray(category.events) ? category.events : []).filter(isMirrorEvent);
    if (events.length === 0) continue;
    const name = typeof category.name === 'string' ? category.name : query;
    lastGood.set(query, { at, events });
    if (!categoryList.some((entry) => entry.query === query)) {
      categoryList = [...categoryList, { name, query }];
    }
  }
  const entries = [...lastGood.values()];
  const all = entries.flatMap((entry) => entry.events);
  if (all.length > 0) {
    // The board cannot be fresher than its oldest category.
    lastGoodAll = { at: Math.min(...entries.map((entry) => entry.at)), events: dedupeEvents(all) };
    trace(`read ${lastGoodAll.events.length} event(s) from the schedule on disk`);
  }
}

/** True when a thing read from disk is an event of the schedule. */
function isMirrorEvent(value: unknown): value is MirrorEvent {
  if (!value || typeof value !== 'object') return false;
  const event = value as Partial<MirrorEvent>;
  if (typeof event.id !== 'string' || !event.id) return false;
  if (!Array.isArray(event.teams)) return false;
  if (!Array.isArray(event.channels)) return false;
  return true;
}

/** One event of each id. */
function dedupeEvents(events: readonly MirrorEvent[]): MirrorEvent[] {
  const seen = new Set<string>();
  const all: MirrorEvent[] = [];
  for (const event of events) {
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    all.push(event);
  }
  return all;
}

let loading: Promise<void> | null = null;
/** The schedule on disk, read once and shared by every cold caller. */
function ensureLoaded(): Promise<void> {
  loading ??= loadSchedule();
  return loading;
}

/** The read of a page, as a visitor's browser sends it. */
function readPage(url: string, timeoutMs: number): Promise<string | null> {
  return providerText(url, {
    timeoutMs,
    headers: {
      'user-agent': READER_UA,
      'accept-language': 'en-US,en;q=0.9',
      // The pages shrink tenfold on the way, and only a reader that asks
      // like a browser receives the signs as they were written.
      'accept-encoding': 'gzip',
    },
  });
}

/**
 * The categories of today's schedule.
 *
 * The site's list changes with the season and the day, so the names are
 * re-read now and then and matched against the shapes the app cares about.
 * The query a link carries is kept exactly as the site wrote it - the names
 * carry flags and signs that must not pass through a decode and an encode
 * again on the way back.
 */
async function categories(): Promise<readonly MirrorCategory[]> {
  await ensureLoaded();
  if (Date.now() - categoriesAt < CATEGORY_TTL_MS) return categoryList;
  // The site is refusing this machine: asking again now would only make it
  // refuse for longer. The list the app knows is still the right one.
  if (Date.now() < nextAttemptAt) return categoryList;
  const home = await readSchedulePage('/', 12_000);
  if (!home) {
    // An old list is better than an empty one.
    categoriesAt = Date.now() - (CATEGORY_TTL_MS - 30_000);
    refused();
    return categoryList;
  }
  const found = new Map<string, string>();
  for (const m of home.matchAll(/index\.php\?cat=([^"']+)"/g)) {
    const query = m[1] ?? '';
    if (!query) continue;
    let name = query;
    try {
      name = decodeURIComponent(query).replace(/\+/g, ' ').trim();
    } catch {
      name = query.replace(/\+/g, ' ').trim();
    }
    if (CATEGORY_PATTERNS.some((pattern) => pattern.test(name))) found.set(query, name);
  }
  categoriesAt = Date.now();
  // A discovery miss keeps the old list; an empty one starts with the
  // category that is always there.
  if (found.size > 0) {
    categoryList = [...found].map(([query, name]) => ({ query, name }));
    answered();
  } else if (categoryList.length === 0) {
    categoryList = [{ name: 'All Soccer Events ⚽', query: 'All+Soccer+Events+%E2%9A%BD' }];
  }
  return categoryList;
}

/**
 * The site refused to answer.
 *
 * The app waits longer before it asks again, and says so when it is asked to
 * be loud.
 */
function refused(): void {
  refusals += 1;
  const step = BACKOFF_STEPS_MS[Math.min(refusals, BACKOFF_STEPS_MS.length) - 1] ?? 90_000;
  nextAttemptAt = Date.now() + step;
  trace(`the site refused to answer; the next attempt is in ${Math.round(step / 1000)}s`);
}

/** The site answered. */
function answered(): void {
  if (refusals > 0) trace('the site answered again');
  refusals = 0;
  nextAttemptAt = 0;
}

/** Strips the emoji, the flag signs and the doubled spaces a name carries. */
function cleanName(raw: string): string {
  return raw
    // A flag is a pair of regional indicator signs.
    .replace(/[\u{1F1E6}-\u{1F1FF}]{2}/gu, '')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
    .replace(/&#(?:0?39|0?020|#x27);?/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The two teams of a mirror line, without the league and the time.
 *
 * The line reads "⚽ australia - a-league : auckland vs wellington phoenix 04:00";
 * the league is everything before the last " : ", the time is the tail.
 */
function lineParts(raw: string): { league: string; teams: string; minute: number | null } {
  const text = cleanName(raw);
  const colon = text.lastIndexOf(' : ');
  const league = colon >= 0 ? text.slice(0, colon).trim() : '';
  let tail = colon >= 0 ? text.slice(colon + 3).trim() : text;
  const time = tail.match(/(\d{1,2}):(\d{2})\s*$/);
  let minute: number | null = null;
  if (time) {
    minute = Number(time[1]) * 60 + Number(time[2]);
    tail = tail.slice(0, time.index).trim();
  }
  return { league, teams: tail, minute };
}

/**
 * One schedule page, read and remembered.
 *
 * A category's events arrive as server-rendered blocks: a line for the event
 * and, under it, every channel that carries it.
 */
export async function mirrorEventsByCategory(category: MirrorCategory): Promise<readonly MirrorEvent[]> {
  await ensureLoaded();
  const cached = scheduleCache.get(category.query);
  if (cached && Date.now() - cached.at < SCHEDULE_TTL_MS) return cached.events;

  // The site is refusing this machine and the app is waiting it out: the
  // schedule it knows is served instead of asking again.
  if (Date.now() < nextAttemptAt) {
    const known = lastGood.get(category.query) ?? (cached ? { at: cached.at, events: cached.events } : null);
    if (known && Date.now() - known.at < LAST_GOOD_TTL_MS) return known.events;
    return cached?.events ?? [];
  }

  const events: MirrorEvent[] = [];
  const page = await readSchedulePage(`/index.php?cat=${category.query}`, 15_000);

  if (page) {
    const blocks = [...page.matchAll(/<div class="schedule__event">([\s\S]*?)<\/div>\s*<\/div>/g)];
    for (const block of blocks) {
      const body = block[1] ?? '';
      const title = body.match(/data-title="([^"]*)"/)?.[1];
      if (!title) continue;
      const channels = [...body.matchAll(/watch\.php\?id=(\d+)[^>]*?title="([^"]*)"/g)]
        .map((m) => ({ id: m[1] ?? '', name: cleanName(m[2] ?? '') }))
        .filter((channel) => channel.name.length > 0 && channel.id.length > 0);
      if (channels.length === 0) continue;
      const parts = lineParts(title);
      const teams = parts.teams.split(/\s+vs\.?\s+/i).filter(Boolean);
      if (teams.length !== 2) continue;
      events.push({
        // The ids of the channels name the event again and again: the same
        // event on the next read of the schedule gives the same id, which
        // is what the feed refresh looks for. The id stays inside the key
        // alphabet every route accepts - no colons, no flags.
        id: `daddylive-${[...channels].map((channel) => channel.id).sort().join('-')}`,
        league: parts.league,
        teams,
        category: category.name,
        channels,
        minuteOfDay: parts.minute,
      });
    }
  }

  if (events.length > 0) {
    // A good answer: the site is answering again.
    scheduleCache.set(category.query, { at: Date.now(), events });
    lastGood.set(category.query, { at: Date.now(), events });
    answered();
    void saveSchedule();
    return events;
  }

  // The site did not answer - it closed the connection, or it sent a page
  // that is not the schedule. The last good schedule still names the games
  // and the channels that carry them, and the app can still mint the feeds
  // of those channels - so it is kept, and the app waits before it asks
  // again.
  refused();
  const known = lastGood.get(category.query) ?? (cached ? { at: cached.at, events: cached.events } : null);
  if (known && Date.now() - known.at < LAST_GOOD_TTL_MS) {
    // The cache is written with an old stamp so the next read tries again.
    scheduleCache.set(category.query, {
      at: Date.now() - (SCHEDULE_TTL_MS - 20_000),
      events: known.events,
    });
    return known.events;
  }
  if (cached) {
    scheduleCache.set(category.query, {
      at: Date.now() - (SCHEDULE_TTL_MS - 20_000),
      events: cached.events,
    });
    return cached.events;
  }
  return events;
}

/** The events of every category the app follows. */
export async function mirrorEvents(): Promise<readonly MirrorEvent[]> {
  await ensureLoaded();
  const list = await categories();
  if (list.length === 0) {
    // Nothing could be read at all: the schedule that was read last is
    // better than an empty board, as long as it is not older than a day of
    // games.
    const known = lastGoodAll;
    if (known && Date.now() - known.at < LAST_GOOD_TTL_MS) return known.events;
    return [];
  }
  const pages = await Promise.all(list.map((category) => mirrorEventsByCategory(category).catch(() => [] as MirrorEvent[])));
  const all = dedupeEvents(pages.flat());
  if (all.length > 0) {
    // Keep the age of the answers that actually produced this board. Cached
    // fallback pages still name good events, but they do not make them fresh.
    const stamps = pages.flatMap((events, index) => {
      if (events.length === 0) return [];
      const query = list[index]?.query;
      const known = query ? lastGood.get(query) : undefined;
      return known?.events === events ? [known.at] : [];
    });
    if (stamps.length === pages.filter((events) => events.length > 0).length) {
      lastGoodAll = { at: Math.min(...stamps), events: all };
    }
    return all;
  }
  const known = lastGoodAll;
  if (known && Date.now() - known.at < LAST_GOOD_TTL_MS) return known.events;
  return [];
}

/** The channels of an event, by the event's own id. */
export function mirrorEventChannels(eventId: string): readonly MirrorChannel[] | null {
  for (const entry of scheduleCache.values()) {
    const event = entry.events.find((candidate) => candidate.id === eventId);
    if (event) return event.channels;
  }
  // The schedule that was read last still knows the channels of the event,
  // even when the site is refusing to answer.
  for (const entry of lastGood.values()) {
    const event = entry.events.find((candidate) => candidate.id === eventId);
    if (event) return event.channels;
  }
  return null;
}
