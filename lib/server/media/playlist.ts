// Playlist handling for the personal server.
//
// The app is the provider: it takes the upstream playlist apart, keeps the
// segments it has already fetched and publishes a playlist of its own. The
// player only ever sees this app's own URLs - a third-party host is never
// named to it, and the media bytes always travel through the app's server.
//
// Two things are deliberately *not* done here:
//
//   - ordinary segment boundaries are not marked as discontinuities. Only a
//     change of feed generation is marked: that is a new encoding timeline,
//     and the decoder must not try to splice it into the old one silently.
//   - the playlist is never allowed to go backwards. The upstream's live edge
//     wobbles now and then, and a player that is handed an older playlist
//     seeks back with it - which is the picture jumping backwards. The
//     personal server publishes what it has, in order, and nothing older.

export interface PlaylistSegment {
  /** Absolute upstream URI of the segment. */
  readonly uri: string;
  /** The name the segment is cached under. */
  readonly name: string;
  /** Segment duration in seconds, as the upstream states it. */
  readonly duration: number;
  /** Position of the segment in the stream. */
  readonly sequence: number;
  /** Wall-clock stamp, when the upstream publishes one. */
  readonly programDateTime: string | null;
}

export interface ParsedPlaylist {
  readonly mediaSequence: number;
  readonly targetDuration: number;
  readonly segments: readonly PlaylistSegment[];
  /** The initialisation segment (fMP4), when the upstream uses one. */
  readonly initUri: string | null;
  /** The encryption key, when the upstream uses one. */
  readonly keyUri: string | null;
  readonly keyMethod: string | null;
  readonly keyIv: string | null;
  /** True when the playlist is a list of qualities rather than a stream. */
  readonly isMaster: boolean;
}

/** A segment the personal server holds. */
export interface HeldSegment {
  readonly heldAt?: number;
  readonly name: string;
  /**
   * The app's own number for the segment.
   *
   * The upstream numbers its segments in its own space, and two feeds of one
   * match do not share that space. The app moves every feed it reads into
   * one line of its own, so the segments of the feed before and the feed
   * after a switch sit next to each other - and the player sees a cut
   * instead of a jump.
   */
  readonly sequence: number;
  readonly duration: number;
  /** The upstream URI the segment came from. */
  readonly uri: string;
  /** When the upstream says the segment was produced (Last-Modified). */
  readonly publishedAtMs: number | null;
  readonly programDateTime: string | null;
  readonly bytes: number;
}

/**
 * Moves a playlist into the app's own numbering.
 *
 * The offset is what makes the switch between two feeds of one match a cut
 * and not a jump: the new feed's segments continue after the last segment
 * the app held of the old one.
 */
export function withSequenceBase(parsed: ParsedPlaylist, base: number): ParsedPlaylist {
  if (base === 0) return parsed;
  return {
    ...parsed,
    mediaSequence: parsed.mediaSequence + base,
    segments: parsed.segments.map((segment) => ({
      ...segment,
      sequence: segment.sequence + base,
    })),
  };
}

/**
 * Names the segments with the app's own numbering.
 *
 * The name is what the segment is known by on the disk and in the URL, so it
 * has to carry the number the app published it under - and the generation it
 * came from, so the segments of two feeds of one match are never mistaken
 * for one another.
 */
export function withSegmentNames(parsed: ParsedPlaylist, generation: number): ParsedPlaylist {
  return {
    ...parsed,
    segments: parsed.segments.map((segment) => ({
      ...segment,
      name: segmentName(segment.uri, segment.sequence, generation),
    })),
  };
}

/** Reads one attribute out of a tag: `URI="..."`. */
function attribute(tag: string, name: string): string | null {
  const quoted = new RegExp(`${name}="([^"]*)"`, 'i').exec(tag);
  if (quoted?.[1]) return quoted[1];
  const bare = new RegExp(`(?:^|[,:])${name}=([^,\\s]+)`, 'i').exec(tag);
  return bare?.[1] ?? null;
}

/** A file name that is safe to use on disk and in a URL. */
function safeName(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
}

/**
 * The name a segment is cached under.
 *
 * The app's own number leads, so the names sort in stream order and two
 * segments can never share a name. The generation follows it: the segments of
 * two feeds of one match must never be mistaken for one another, and the same
 * feed with a fresh token is a new address as well.
 */
export function segmentName(uri: string, sequence: number, generation = 0): string {
  let base = '';
  try {
    const url = new URL(uri);
    base = url.pathname.split('/').filter(Boolean).pop() ?? '';
  } catch {
    base = uri.split('/').filter(Boolean).pop() ?? '';
  }
  const clean = safeName(base) || 'segment';
  return `${sequence}-${generation}-${clean}`;
}

function resolveUri(raw: string, baseUrl: string): string | null {
  try {
    return new URL(raw, baseUrl).toString();
  } catch {
    return null;
  }
}

/** Reads an upstream playlist. */
export function parsePlaylist(body: string, baseUrl: string): ParsedPlaylist {
  let mediaSequence = 0;
  let targetDuration = 0;
  let duration = 0;
  let programDateTime: string | null = null;
  let initUri: string | null = null;
  let keyUri: string | null = null;
  let keyMethod: string | null = null;
  let keyIv: string | null = null;
  let isMaster = false;
  let afterVariant = false;
  const segments: PlaylistSegment[] = [];

  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;

    if (line.startsWith('#')) {
      if (line.startsWith('#EXT-X-STREAM-INF')) {
        // The address below this tag is a quality, not a segment.
        isMaster = true;
        afterVariant = true;
      } else if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
        mediaSequence = Number(line.slice('#EXT-X-MEDIA-SEQUENCE:'.length)) || 0;
      } else if (line.startsWith('#EXT-X-TARGETDURATION:')) {
        targetDuration = Number(line.slice('#EXT-X-TARGETDURATION:'.length)) || 0;
      } else if (line.startsWith('#EXTINF:')) {
        duration = Number(line.slice('#EXTINF:'.length).split(',')[0]) || 0;
      } else if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) {
        programDateTime = line.slice('#EXT-X-PROGRAM-DATE-TIME:'.length).trim() || null;
      } else if (line.startsWith('#EXT-X-MAP:')) {
        initUri = attribute(line, 'URI');
      } else if (line.startsWith('#EXT-X-KEY:')) {
        keyUri = attribute(line, 'URI');
        keyMethod = attribute(line, 'METHOD');
        keyIv = attribute(line, 'IV');
      }
      continue;
    }

    // The address of a quality is not a segment of the stream.
    if (afterVariant) {
      afterVariant = false;
      continue;
    }

    const uri = resolveUri(line, baseUrl);
    if (!uri) continue;
    const sequence = mediaSequence + segments.length;
    segments.push({
      uri,
      name: segmentName(uri, sequence),
      duration,
      sequence,
      programDateTime,
    });
    // The tag applies to the segment immediately after it. Later segments
    // inherit an advancing clock from their durations; repeating the explicit
    // stamp would put several media segments at the same playback instant.
    if (programDateTime) {
      const stamp = Date.parse(programDateTime);
      programDateTime = Number.isNaN(stamp)
        ? null
        : new Date(stamp + duration * 1000).toISOString();
    }
  }

  return {
    mediaSequence,
    targetDuration,
    segments,
    initUri,
    keyUri,
    keyMethod,
    keyIv,
    isMaster,
  };
}

/* ------------------------------------------------------------------ */
/* The list of qualities                                               */
/* ------------------------------------------------------------------ */

/** One alternate audio rendition of a master playlist. */
export interface PlaylistAudio {
  readonly uri: string;
  readonly groupId: string;
  readonly name: string;
  readonly language?: string;
  readonly channels?: string;
}

/** One quality of a master playlist. */
export interface PlaylistVariant {
  /** The media playlist of this quality. */
  readonly uri: string;
  readonly bandwidth: number;
  readonly resolution: string;
  readonly audioGroup?: string;
}

/**
 * Reads the qualities out of a master playlist.
 *
 * A master playlist is a list of qualities, not a stream: it holds no
 * segments of its own. The app has to open one of the qualities before it
 * can fetch anything - and the best one it can, because that is the one a
 * viewer would pick.
 */
export function parseVariants(body: string, baseUrl: string): PlaylistVariant[] {
  const variants: PlaylistVariant[] = [];
  const lines = body.split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]?.trim() ?? '';
    if (!line.startsWith('#EXT-X-STREAM-INF')) continue;

    // BANDWIDTH is its own attribute: without the delimiter, the expression
    // also matches the tail of AVERAGE-BANDWIDTH and reads the wrong number.
    const bandwidth = Number(
      line.match(/(?:^|[,:])BANDWIDTH=(\d+)/i)?.[1] ??
        line.match(/(?:^|[,:])AVERAGE-BANDWIDTH=(\d+)/i)?.[1] ??
        0,
    );
    const resolution = line.match(/(?:^|[,:])RESOLUTION=(\d+x\d+)/i)?.[1] ?? '';
    const audioGroup = attribute(line, 'AUDIO') ?? undefined;

    // The URI is on the next line that is not a tag.
    let uri = '';
    for (let next = index + 1; next < lines.length; next += 1) {
      const candidate = lines[next]?.trim() ?? '';
      if (!candidate) continue;
      if (candidate.startsWith('#')) continue;
      uri = candidate;
      break;
    }
    if (!uri) continue;

    try {
      variants.push({
        uri: new URL(uri, baseUrl).toString(),
        bandwidth,
        resolution,
        audioGroup,
      });
    } catch {
      // A line that is not an address is not a quality.
    }
  }

  return variants;
}

function normalizeAudioText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/** True for Spanish commentary tracks, regardless of how the provider labels them. */
export function isSpanishAudio(rendition: Pick<PlaylistAudio, 'name' | 'language'>): boolean {
  const language = rendition.language?.trim().toLowerCase() ?? '';
  if (/^(es|spa|esp)(?:[-_]|$)/.test(language) || language === 'spanish') return true;
  const name = normalizeAudioText(rendition.name);
  return /\b(spanish|espanol|castellano|latino|latina|mexico|mexicano)\b/.test(name);
}

/** True when any string names American football (NFL or college football). */
export function isAmericanFootball(...values: readonly (string | null | undefined)[]): boolean {
  const text = values.filter(Boolean).join(' ').toLowerCase();
  if (!text) return false;
  return (
    /\bamerican[\s-]*football\b/.test(text) ||
    /\bcollege[\s-]*football\b/.test(text) ||
    /(?:^|[^a-z])ncaaf(?:[^a-z]|$)/.test(text) ||
    /(?:^|[^a-z])nfl(?:[^a-z]|$)/.test(text) ||
    /espn_football_(?:nfl|college-football)_/.test(text)
  );
}

/** The game ID carries the league even when the station only lists a market. */
export function requiresEnglish(...values: readonly (string | null | undefined)[]): boolean {
  return isAmericanFootball(...values) || /(?:^|[^a-z])w?nba(?:[^a-z]|$)/i.test(values.join(' '));
}

export function foreignStation(title: string): boolean {
  const name = normalizeAudioText(title);
  if (/\b(english|ingles)\b/.test(name)) return false;
  return /\b(deportes|espanol|spanish|latino|latina|univision|telemundo|france|french|francais|brazil|brasil|portugal|portuguese|deutsch|german|italiano|italian|arabic|turkish|russian|polish|dutch|swedish|norwegian|danish|finnish|greek|japanese|korean|chinese|israel|hebrew|serbia|poland|greece|baloncesto|tudn)\b/.test(name) ||
    /\b(?:sky sport (?:basket|uno) it|nova sport \d+ cz|eurosport \d+ dk)\b/.test(name);
}

/** Unknown language tags are common on US feeds and are not evidence against them. */
export function nonEnglishLanguage(language?: string | null): boolean {
  const code = language?.trim().toLowerCase().split(/[-_]/)[0] ?? '';
  if (!code || ['en', 'eng', 'english', 'und', 'zxx', 'mul', 'mis', 'unk'].includes(code)) return false;
  return /^[a-z]{2,3}$/.test(code) || foreignStation(code);
}

export function nonEnglishAudio(track: Pick<PlaylistAudio, 'name' | 'language'>): boolean {
  if (nonEnglishLanguage(track.language)) return true;
  return !isEnglishAudio(track) && (isSpanishAudio(track) || foreignStation(track.name));
}

function isEnglishAudio(rendition: Pick<PlaylistAudio, 'name' | 'language'>): boolean {
  const language = rendition.language?.trim().toLowerCase() ?? '';
  if (/^(en|eng)(?:[-_]|$)/.test(language) || language === 'english') return true;
  const name = normalizeAudioText(rendition.name);
  return /\b(english|ingles)\b/.test(name);
}

/**
 * Picks the external audio track paired with a video variant.
 *
 * Providers frequently mark a Spanish commentary rendition as DEFAULT=YES or
 * list it first. Prefer an explicit English track, then an unlabelled
 * default, before falling back to other languages.
 */
export function audioRendition(
  body: string,
  baseUrl: string,
  groupId: string,
): PlaylistAudio | null {
  if (!groupId) return null;
  const renditions: (PlaylistAudio & { score: number; order: number })[] = [];
  let order = 0;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line.startsWith('#EXT-X-MEDIA:') || (attribute(line, 'TYPE') ?? '').toUpperCase() !== 'AUDIO') continue;
    if (attribute(line, 'GROUP-ID') !== groupId) continue;
    const rawUri = attribute(line, 'URI');
    if (!rawUri) continue;
    const uri = resolveUri(rawUri, baseUrl);
    if (!uri) continue;
    const name = attribute(line, 'NAME') ?? 'Audio';
    const language = attribute(line, 'LANGUAGE') ?? undefined;
    let score = 0;
    if (nonEnglishAudio({ name, language })) score -= 1_000;
    else if (isEnglishAudio({ name, language })) score += 1_000;
    if ((attribute(line, 'DEFAULT') ?? '').toUpperCase() === 'YES') score += 100;
    else if ((attribute(line, 'AUTOSELECT') ?? '').toUpperCase() === 'YES') score += 50;
    renditions.push({
      uri,
      groupId,
      name,
      language,
      channels: attribute(line, 'CHANNELS') ?? undefined,
      score,
      order: order++,
    });
  }
  renditions.sort((a, b) => b.score - a.score || a.order - b.order);
  const selected = renditions[0];
  if (!selected) return null;
  const { score: _score, order: _order, ...rendition } = selected;
  return rendition;
}

/** The quality a resolution amounts to. */
export function qualityOf(resolution: string, bandwidth: number): string {
  const height = Number(resolution.split('x')[1] ?? 0);
  if (height >= 2000) return '2160p';
  if (height >= 1000) return '1080p';
  if (height >= 700) return '720p';
  if (height >= 500) return '540p';
  if (bandwidth >= 4_000_000) return '1080p';
  if (bandwidth >= 1_500_000) return '720p';
  if (bandwidth >= 700_000) return '540p';
  return 'auto';
}

/** The picture height a variant describes, stated or inferred. */
function heightOf(variant: PlaylistVariant): number {
  const stated = Number(variant.resolution.split('x')[1] ?? 0);
  if (Number.isFinite(stated) && stated > 0) return stated;
  return Number.parseInt(qualityOf('', variant.bandwidth), 10) || 0;
}

/**
 * Prefer a declared Full HD stream to the extra bandwidth of UHD.
 *
 * Resolution leads. A 720p rendition with a higher advertised bitrate is
 * still a 720p picture, and a missing bandwidth must not make playlist order
 * choose SD over HD. Bitrate breaks a tie between two copies of one picture.
 */
export function rankedVariants(
  variants: readonly PlaylistVariant[],
): PlaylistVariant[] {
  const fullHD = (variant: PlaylistVariant) => Number(variant.resolution.endsWith('x1080'));
  return [...variants].sort(
    (a, b) => fullHD(b) - fullHD(a) || heightOf(b) - heightOf(a) || b.bandwidth - a.bandwidth,
  );
}

/** Picks the preferred quality the app hosts. */
export function bestVariant(
  variants: readonly PlaylistVariant[],
): PlaylistVariant | undefined {
  return rankedVariants(variants)[0];
}

export interface LocalPlaylistOptions {
  readonly videoTimeline?: HeldSegment;
  readonly channelId: string;
  readonly mediaSequence: number;
  readonly targetDuration: number;
  readonly segments: readonly HeldSegment[];
  /**
   * The app's own sequence number for each segment, in the same order.
   *
   * The published MEDIA-SEQUENCE is the player's continuity: it must never
   * jump, whatever the upstream behind it does. When it is not given, the
   * upstream's own numbers are used.
   */
  readonly appSequences?: readonly number[];
  /** The cached name of the initialisation segment, when there is one. */
  readonly initName?: string | null;
  /** The cached name of the encryption key, when there is one. */
  readonly keyName?: string | null;
  readonly keyMethod?: string | null;
  readonly keyIv?: string | null;
}

/** Where the player fetches a segment from - this app, never a third party. */
export function segmentUrl(channelId: string, name: string): string {
  return `/api/media/segment?channel=${encodeURIComponent(channelId)}&name=${encodeURIComponent(name)}`;
}

/** Where the player fetches an encryption key from. */
export function keyUrl(channelId: string, name: string): string {
  return `/api/media/key?channel=${encodeURIComponent(channelId)}&name=${encodeURIComponent(name)}`;
}

/** The feed generation encoded by withSegmentNames. */
function generationOf(segment: HeldSegment): number {
  return Number(/^-?\d+-(\d+)-/.exec(segment.name)?.[1] ?? 0);
}

export interface LocalMasterPlaylistOptions {
  readonly since?: number;
  readonly channelId: string;
  readonly audioChannelId: string;
  readonly audio: PlaylistAudio;
  readonly bandwidth: number;
}

/** A local master playlist joining a video and its separately cached audio. */
export function buildLocalMasterPlaylist(options: LocalMasterPlaylistOptions): string {
  const quote = (value: string) => value.replace(/["\r\n]/g, '');
  const suffix = options.since ? '&since=' + options.since : '';
  const audioUrl = `/api/media/manifest?channel=${encodeURIComponent(options.audioChannelId)}${suffix}`;
  const videoUrl = `/api/media/manifest?channel=${encodeURIComponent(options.channelId)}&media=1${suffix}`;
  const language = options.audio.language ? `,LANGUAGE="${quote(options.audio.language)}"` : '';
  const channels = options.audio.channels ? `,CHANNELS="${quote(options.audio.channels)}"` : '';
  return [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="arena-audio",NAME="${quote(options.audio.name)}"${language}${channels},DEFAULT=YES,AUTOSELECT=YES,URI="${audioUrl}"`,
    `#EXT-X-STREAM-INF:BANDWIDTH=${Math.max(1, Math.round(options.bandwidth))},AUDIO="arena-audio"`,
    videoUrl,
    '',
  ].join('\n');
}

/**
 * The playlist the personal server publishes.
 *
 * Only the segments the server actually holds are listed: a segment that is
 * announced but not fetched yet would make the player wait for it - which is
 * exactly the stall this server exists to remove.
 */
export function buildLocalPlaylist(options: LocalPlaylistOptions): string {
  const lines: string[] = ['#EXTM3U', '#EXT-X-VERSION:3'];

  const longest = options.segments.reduce((max, segment) => Math.max(max, segment.duration), 0);
  const target = Math.max(1, Math.ceil(options.targetDuration || longest || 1));
  lines.push(`#EXT-X-TARGETDURATION:${target}`);

  // The sequence the player tracks the window by. The app's own numbers are
  // used when they are given: they are continuous even when the upstream's
  // own numbering jumps, and a jump is what makes a player throw its buffer
  // away and re-buffer from nothing.
  const first = options.segments[0];
  const firstApp = options.appSequences?.[0];
  const mediaSequence = typeof firstApp === 'number' ? firstApp : first ? first.sequence : options.mediaSequence;
  lines.push(`#EXT-X-MEDIA-SEQUENCE:${mediaSequence}`);

  const firstGeneration = first ? generationOf(first) : 0;
  const crossesGeneration = options.segments.some((segment) => generationOf(segment) !== firstGeneration);
  // A separate audio rendition can keep its URL through a video failover.
  // The decoder still needs matching discontinuity numbers on both tracks.
  const timeline = options.videoTimeline ? generationOf(options.videoTimeline) : firstGeneration;
  if (timeline > 0 || crossesGeneration) {
    // Keep discontinuity numbering stable as older feeds leave the window.
    lines.push(`#EXT-X-DISCONTINUITY-SEQUENCE:${timeline}`);
  }

  if (options.initName) {
    lines.push(`#EXT-X-MAP:URI="${segmentUrl(options.channelId, options.initName)}"`);
  }
  if (options.keyName && options.keyMethod) {
    const iv = options.keyIv ? `,IV=${options.keyIv}` : '';
    lines.push(
      `#EXT-X-KEY:METHOD=${options.keyMethod},URI="${keyUrl(options.channelId, options.keyName)}"${iv}`,
    );
  }

  let previousGeneration: number | null = null;
  for (const segment of options.segments) {
    const generation = generationOf(segment);
    if (previousGeneration !== null && generation !== previousGeneration) {
      lines.push('#EXT-X-DISCONTINUITY');
    }
    previousGeneration = generation;
    if (segment.programDateTime) {
      lines.push(`#EXT-X-PROGRAM-DATE-TIME:${segment.programDateTime}`);
    }
    lines.push(`#EXTINF:${segment.duration.toFixed(3)},`);
    lines.push(segmentUrl(options.channelId, segment.name));
  }

  return `${lines.join('\n')}\n`;
}
