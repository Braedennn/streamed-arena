// What the media bytes look like.
//
// The provider answers a feed it has no video for with a placeholder picture:
// the playlist is fine, the segment URL answers 200, the content type even
// says "image/png" — and the payload is a picture, not video. Such a segment
// must never be published as if it were a video, and a door that serves one
// cannot be offered as a server.
//
// MPEG-TS starts with a sync byte every 188 bytes; an ISO base media file
// (fMP4) starts with a box — "ftyp" for the initialisation segment, "moof"
// for the media itself, "styp" for a segment that opens with a type.
//
// And sometimes the video is packed into something else.
//
// A provider that hands out only its own player serves the match as a WebP:
// older pages put the transport stream in an "EXIF" chunk, while the current
// one puts thirteen bytes of VP8L header directly before the transport
// packets. Its external CDN uses the same technique with a tiny PNG followed
// by a "tsDa" chunk full of transport packets. The content type says "image",
// and the browser's own player takes the stream back out before it plays. An
// app that only asks "is this a picture or a video?" throws the match away.
//
// So the container is opened here: the transport stream is taken out of it,
// and what is left is what the player is given.

/** True when the bytes are video a player can play. */
export function looksLikeMedia(head: Buffer): boolean {
  if (head.length < 4) return false;
  if (head[0] === 0x47 && (head.length < 188 || head[188] === 0x47)) return true;
  if (head.length >= 8) {
    const box = head.subarray(4, 8).toString('latin1');
    if (box === 'ftyp' || box === 'moof' || box === 'styp') return true;
  }
  // A container that holds the video inside it.
  return embeddedTransportStream(head) !== null;
}

/** True for an audio rendition, including a raw ADTS/AAC segment. */
export function looksLikeAudio(head: Buffer): boolean {
  if (looksLikeMedia(head)) return true;
  if (head.length < 7) return false;
  // ADTS starts with twelve sync bits and a zero layer field. A short ID3
  // prefix is also legal before the first AAC frame.
  const adts = (offset: number): boolean =>
    offset + 7 <= head.length &&
    head[offset] === 0xff &&
    (head[offset + 1]! & 0xf6) === 0xf0;
  if (adts(0)) return true;
  if (head.length > 10 && head.subarray(0, 3).toString('latin1') === 'ID3') {
    const size = ((head[6]! & 0x7f) << 21) |
      ((head[7]! & 0x7f) << 14) |
      ((head[8]! & 0x7f) << 7) |
      (head[9]! & 0x7f);
    return adts(10 + size);
  }
  return false;
}

function normalizedLanguage(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9-]/g, '').toLowerCase().replace(/[-_].*$/, '');
}

/** True when an ISO 639 language code names Spanish. */
export function isSpanishLanguage(language: string | null | undefined): boolean {
  const code = normalizedLanguage(language ?? '');
  return code === 'es' || code === 'spa' || code === 'esp' || code === 'spanish';
}

/**
 * Reads the language descriptors of the audio streams in an MPEG-TS segment.
 *
 * Providers often deliver commentary as one muxed transport stream and mark
 * its language in the PMT's ISO 639 descriptor. Reading that descriptor lets
 * the server refuse a Spanish-only football feed before it reaches a player.
 */
export function mpegTsAudioLanguages(body: Buffer): string[] {
  if (body.length < 188 || body[0] !== 0x47) return [];
  const pmtPids = new Set<number>();
  const languages: string[] = [];
  const seen = new Set<string>();
  const pending = new Map<number, { data: Buffer; total: number }>();

  const parseProgramMap = (section: Buffer) => {
    if (section.length < 16) return;
    const sectionLength = ((section[1]! & 0x0f) << 8) | section[2]!;
    const end = Math.min(section.length, 3 + sectionLength - 4);
    const programInfoLength = ((section[10]! & 0x0f) << 8) | section[11]!;
    let index = 12 + programInfoLength;
    while (index + 5 <= end) {
      const streamType = section[index]!;
      const infoLength = ((section[index + 3]! & 0x0f) << 8) | section[index + 4]!;
      let descriptor = index + 5;
      const descriptorEnd = Math.min(end, descriptor + infoLength);
      while (descriptor + 2 <= descriptorEnd) {
        const tag = section[descriptor]!;
        const length = section[descriptor + 1]!;
        const value = descriptor + 2;
        if (tag === 0x0a && length >= 4 && value + 3 <= descriptorEnd) {
          const language = normalizedLanguage(section.subarray(value, value + 3).toString('latin1'));
          const audio = streamType === 0x03 || streamType === 0x04 ||
            streamType === 0x0f || streamType === 0x11 || streamType === 0x81;
          if (audio && language && !seen.has(language)) {
            seen.add(language);
            languages.push(language);
          }
        }
        descriptor = value + length;
      }
      index += 5 + infoLength;
    }
  };

  const handleSection = (pid: number, section: Buffer) => {
    if (section.length < 3) return;
    const sectionLength = ((section[1]! & 0x0f) << 8) | section[2]!;
    const total = 3 + sectionLength;
    if (total > section.length) return;
    const clean = section.subarray(0, total);
    if (pid === 0) {
      if (clean.length < 12) return;
      const end = Math.min(clean.length, total - 4);
      for (let index = 8; index + 4 <= end; index += 4) {
        const program = (clean[index]! << 8) | clean[index + 1]!;
        const mapPid = ((clean[index + 2]! & 0x1f) << 8) | clean[index + 3]!;
        if (program !== 0) pmtPids.add(mapPid);
      }
      return;
    }
    if (!pmtPids.has(pid)) return;
    parseProgramMap(clean);
  };

  for (let offset = 0; offset + 188 <= body.length; offset += 188) {
    if (body[offset] !== 0x47) continue;
    const pusi = (body[offset + 1]! & 0x40) !== 0;
    const pid = ((body[offset + 1]! & 0x1f) << 8) | body[offset + 2]!;
    const adaptation = (body[offset + 3]! >> 4) & 0x03;
    let start = offset + 4;
    if (adaptation === 2 || adaptation === 3) {
      if (start >= offset + 188) continue;
      start += 1 + body[start]!;
    }
    if (start >= offset + 188) continue;
    let payload = body.subarray(start, offset + 188);
    if (pusi) {
      if (payload.length === 0) continue;
      const pointer = payload[0]!;
      const sectionStart = 1 + pointer;
      if (sectionStart >= payload.length) continue;
      payload = payload.subarray(sectionStart);
      if (payload.length < 3) continue;
      const sectionLength = ((payload[1]! & 0x0f) << 8) | payload[2]!;
      const total = 3 + sectionLength;
      if (total <= payload.length) {
        handleSection(pid, payload.subarray(0, total));
        pending.delete(pid);
      } else {
        pending.set(pid, { data: Buffer.from(payload), total });
      }
    } else {
      const partial = pending.get(pid);
      if (partial) {
        const needed = partial.total - partial.data.length;
        partial.data = Buffer.concat([partial.data, payload.subarray(0, Math.max(0, needed))]);
        if (partial.data.length >= partial.total) {
          handleSection(pid, partial.data);
          pending.delete(pid);
        }
      }
    }
    if (languages.length > 0) break;
  }
  return languages;
}

/** The language of the first audio stream described in the media, when known. */
export function primaryAudioLanguage(body: Buffer): string | null {
  return mpegTsAudioLanguages(unwrapMedia(body))[0] ?? null;
}

const VIDEO_STREAM_TYPES = new Set([0x01, 0x02, 0x10, 0x1b, 0x24, 0xea]);
const AUDIO_STREAM_TYPES = new Set([0x03, 0x04, 0x0f, 0x11, 0x1c, 0x81, 0x87]);
const MPEG_TS_PTS_PERIOD = 2 ** 33;
const MAX_AV_TIMELINE_OFFSET = 10 * 90_000;

function pesPts(payload: Buffer): number | null {
  if (payload.length < 14) return null;
  if (payload[0] !== 0 || payload[1] !== 0 || payload[2] !== 1) return null;
  if ((payload[7]! & 0x80) === 0) return null;
  return (
    (payload[9]! & 0x0e) * 536870912 +
    payload[10]! * 4194304 +
    (payload[11]! & 0xfe) * 16384 +
    payload[12]! * 128 +
    (payload[13]! & 0xfe) / 2
  );
}

/**
 * Why an MPEG-TS segment cannot play as a normal audio/video feed, if it cannot.
 *
 * Some providers re-mux a match with audio and video on unrelated 33-bit
 * clocks, or with the audio packets delayed behind most of a segment. Both
 * look like valid transport streams to a byte sniff and to the player, which
 * then buffers forever without decoding a frame. The first PES timestamp of
 * each track is enough to spot the broken clock relationship. Non-TS media
 * (fMP4) is left to the caller's codec checks.
 */
export function mpegTsTimelineIssue(raw: Buffer, separateAudio = false): string | null {
  const body = unwrapMedia(raw);
  if (body.length < 188 || body[0] !== 0x47) return null;
  const pmtPids = new Set<number>();
  const trackKinds = new Map<number, 'video' | 'audio'>();
  const firstPts = new Map<'video' | 'audio', number>();
  let declaresVideo = false;
  let declaresAudio = false;
  const pending = new Map<number, { data: Buffer; total: number }>();

  const handleProgramMap = (section: Buffer) => {
    if (section.length < 16) return;
    const sectionLength = ((section[1]! & 0x0f) << 8) | section[2]!;
    const end = Math.min(section.length, 3 + sectionLength - 4);
    const programInfoLength = ((section[10]! & 0x0f) << 8) | section[11]!;
    let index = 12 + programInfoLength;
    while (index + 5 <= end) {
      const streamType = section[index]!;
      const pid = ((section[index + 1]! & 0x1f) << 8) | section[index + 2]!;
      const infoLength = ((section[index + 3]! & 0x0f) << 8) | section[index + 4]!;
      if (VIDEO_STREAM_TYPES.has(streamType)) {
        declaresVideo = true;
        trackKinds.set(pid, 'video');
      } else if (AUDIO_STREAM_TYPES.has(streamType)) {
        declaresAudio = true;
        trackKinds.set(pid, 'audio');
      }
      index += 5 + infoLength;
    }
  };

  const handleSection = (pid: number, section: Buffer) => {
    if (section.length < 3) return;
    const sectionLength = ((section[1]! & 0x0f) << 8) | section[2]!;
    const total = 3 + sectionLength;
    if (total > section.length) return;
    if (pid === 0) {
      if (section.length < 12) return;
      const end = Math.min(section.length, total - 4);
      for (let index = 8; index + 4 <= end; index += 4) {
        const program = (section[index]! << 8) | section[index + 1]!;
        const mapPid = ((section[index + 2]! & 0x1f) << 8) | section[index + 3]!;
        if (program !== 0) pmtPids.add(mapPid);
      }
      return;
    }
    if (!pmtPids.has(pid)) return;
    handleProgramMap(section.subarray(0, total));
  };

  for (let offset = 0; offset + 188 <= body.length; offset += 188) {
    if (body[offset] !== 0x47) continue;
    const pusi = (body[offset + 1]! & 0x40) !== 0;
    const pid = ((body[offset + 1]! & 0x1f) << 8) | body[offset + 2]!;
    const adaptation = (body[offset + 3]! >> 4) & 0x03;
    let start = offset + 4;
    if (adaptation === 2 || adaptation === 3) {
      if (start >= offset + 188) continue;
      start += 1 + body[start]!;
    }
    if (start >= offset + 188) continue;
    const payload = body.subarray(start, offset + 188);
    if (!pusi) {
      if (pid === 0 || pmtPids.has(pid)) {
        const partial = pending.get(pid);
        if (partial) {
          const needed = partial.total - partial.data.length;
          partial.data = Buffer.concat([partial.data, payload.subarray(0, Math.max(0, needed))]);
          if (partial.data.length >= partial.total) {
            handleSection(pid, partial.data);
            pending.delete(pid);
          }
        }
      }
      continue;
    }
    if (trackKinds.has(pid)) {
      const kind = trackKinds.get(pid)!;
      if (!firstPts.has(kind)) {
        const pts = pesPts(payload);
        if (pts !== null) firstPts.set(kind, pts);
      }
      continue;
    }
    if (pid !== 0 && !pmtPids.has(pid)) continue;
    if (payload.length < 1) continue;
    const pointer = payload[0]!;
    const sectionStart = 1 + pointer;
    if (sectionStart >= payload.length) continue;
    const sectionPayload = payload.subarray(sectionStart);
    if (sectionPayload.length < 3) continue;
    const sectionLength = ((sectionPayload[1]! & 0x0f) << 8) | sectionPayload[2]!;
    const total = 3 + sectionLength;
    if (total <= sectionPayload.length) {
      handleSection(pid, sectionPayload.subarray(0, total));
      pending.delete(pid);
    } else {
      pending.set(pid, { data: Buffer.from(sectionPayload), total });
    }
  }

  if (declaresVideo && !firstPts.has('video')) return 'the feed has no video';
  if (declaresVideo && !declaresAudio && !separateAudio) return 'video only';
  if (declaresAudio && !firstPts.has('audio')) return 'the feed has no audio';
  const videoPts = firstPts.get('video');
  const audioPts = firstPts.get('audio');
  if (videoPts !== undefined && audioPts !== undefined) {
    let delta = (videoPts - audioPts) % MPEG_TS_PTS_PERIOD;
    if (delta > MPEG_TS_PTS_PERIOD / 2) delta -= MPEG_TS_PTS_PERIOD;
    if (Math.abs(delta) > MAX_AV_TIMELINE_OFFSET) {
      return 'the feed audio and video timelines do not match';
    }
  }
  return null;
}

/**
 * True when a transport stream starts here.
 *
 * Two sync bytes 188 apart are the mark of one; a whole run of them is the
 * proof. The short form is what a peek of the first bytes of a segment can
 * answer, the long form is what the whole segment answers.
 */
function transportStreamAt(body: Buffer, at: number, length: number): boolean {
  if (length < 189) return false;
  if (body[at] !== 0x47 || body[at + 188] !== 0x47) return false;

  const packets = Math.floor(length / 188);
  if (packets < 5) return true;
  let syncs = 0;
  for (let index = 0; index < packets; index += 1) {
    if (body[at + index * 188] === 0x47) syncs += 1;
  }
  return syncs / packets >= 0.98;
}

/** The chunks a WebP file is made of. */
const WEBP_CHUNKS = new Set([
  'VP8 ',
  'VP8L',
  'VP8X',
  'ANIM',
  'ANMF',
  'ALPH',
  'EXIF',
  'XMP ',
  'ICCP',
]);

function chunkName(body: Buffer, at: number): string {
  if (at < 0 || at + 4 > body.length) return '';
  return body.subarray(at, at + 4).toString('latin1');
}

/**
 * The chunk that follows, and where it starts.
 *
 * A chunk is normally padded to an even length - but not always, and a file
 * that does not pad its chunks would be walked into the wrong place if the
 * app assumed it. So the chunk that is really there is looked for, rather
 * than calculated.
 */
function nextChunk(body: Buffer, from: number): number {
  for (const candidate of [from, from + 1]) {
    if (candidate + 8 > body.length) continue;
    if (WEBP_CHUNKS.has(chunkName(body, candidate))) return candidate;
  }
  return -1;
}

/** The transport packets carried by the external CDN's PNG container. */
function embeddedPngTransportStream(body: Buffer): Buffer | null {
  if (body.length < 8) return null;
  if (body.readUInt32BE(0) !== 0x89504e47 || body.readUInt32BE(4) !== 0x0d0a1a0a) return null;

  let offset = 8;
  for (let guard = 0; guard < 32; guard += 1) {
    // Some CDN carriers wrap transport packets in a minimal PNG header and
    // then append the MPEG-TS immediately after the last PNG chunk, without a
    // custom chunk name. The packet sync chain at the boundary identifies it.
    if (body.length - offset >= 189 && transportStreamAt(body, offset, body.length - offset)) {
      return body.subarray(offset);
    }
    if (offset + 12 > body.length) break;
    const size = body.readUInt32BE(offset);
    const at = offset + 8;
    if (chunkName(body, offset + 4) === 'tsDa') {
      // A probe deliberately holds only the first few hundred bytes. The
      // chunk is allowed to extend past that peek; its first two packets are
      // enough to recognise the stream, and a full read returns it all.
      const payload = body.subarray(at, Math.min(at + size, body.length));
      if (transportStreamAt(body, at, payload.length)) return payload;
    }
    const next = at + size + 4; // payload plus CRC
    if (next <= offset || next > body.length) break;
    offset = next;
  }
  return null;
}

/**
 * The transport stream inside a container, when there is one.
 *
 * Only the containers the app has met are opened: a RIFF/WEBP image or a PNG.
 * Their chunks are walked one by one, and the chunk that holds a transport
 * stream is the one that is taken out.
 */
function embeddedTransportStream(body: Buffer): Buffer | null {
  const png = embeddedPngTransportStream(body);
  if (png) return png;
  if (body.length < 12) return null;
  if (body.subarray(0, 4).toString('latin1') !== 'RIFF') return null;
  if (body.subarray(8, 12).toString('latin1') !== 'WEBP') return null;

  let offset = 12;
  for (let guard = 0; guard < 32; guard += 1) {
    if (offset + 8 > body.length) break;
    if (!WEBP_CHUNKS.has(chunkName(body, offset))) break;

    const size = body.readUInt32LE(offset + 4);
    const at = offset + 8;
    if (size <= 0) break;
    const payload = body.subarray(at, Math.min(at + size, body.length));
    if (transportStreamAt(body, at, payload.length)) return payload;
    // The current VP8L door puts its thirteen-byte image header in front of
    // an otherwise ordinary transport stream, in the same chunk. Older pages
    // used a separate EXIF chunk; both layouts carry the same video.
    const vp8lHeader = 13;
    if (
      chunkName(body, offset) === 'VP8L' &&
      transportStreamAt(body, at + vp8lHeader, payload.length - vp8lHeader)
    ) {
      return payload.subarray(vp8lHeader);
    }

    const next = nextChunk(body, at + size);
    if (next < 0) break;
    offset = next;
  }
  return null;
}

/**
 * The media inside a segment.
 *
 * A segment that is video is returned as it is. A segment that carries its
 * video inside a picture is opened, and the video is returned on its own -
 * because that is what the player is given, and what is written to disk.
 */
export function unwrapMedia(body: Buffer): Buffer {
  return embeddedTransportStream(body) ?? body;
}
