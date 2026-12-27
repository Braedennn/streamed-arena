export const START_BUFFER_SECONDS = 10;
/** How far behind the live edge a healthy stream plays when the window allows. */
export const LIVE_DELAY_SECONDS = 75;

/** Give a cold channel time to accumulate media, even with a short upstream
 * playlist. A short but playable feed must still open within a bounded wait. */
export function reserveReady(seconds: number, elapsedMs: number): boolean {
  return seconds > 0 && (seconds >= 36 || elapsedMs >= 16_000);
}

/** A cold player starts with the window that exists, not the one it wants later. */
export function liveSyncSeconds(
  windowSeconds: number,
  targetDuration: number,
  startupMaximumSeconds = START_BUFFER_SECONDS,
): number {
  if (!Number.isFinite(windowSeconds) || windowSeconds <= 0) return targetDuration * 3;
  // HLS measures delay backwards from the edge. Start far enough behind the
  // broadcast that short upstream stalls are absorbed by the local buffer.
  // On a cold window use the whole available window rather than starting on
  // the edge; as the window grows the delay reaches LIVE_DELAY_SECONDS.
  const opening = startupBufferSeconds(windowSeconds, targetDuration, startupMaximumSeconds);
  return Math.min(
    windowSeconds,
    Math.max(LIVE_DELAY_SECONDS, opening + targetDuration, 3 * targetDuration),
  );
}

/** Leave room for a full fragment at the edge of short playlists. */
export function startupBufferSeconds(
  windowSeconds: number,
  targetDuration: number,
  maximumSeconds = START_BUFFER_SECONDS,
): number {
  if (!Number.isFinite(windowSeconds) || windowSeconds <= 0) return Math.min(maximumSeconds, targetDuration * 2);
  return Math.min(maximumSeconds, targetDuration * 3, windowSeconds * 0.6);
}

/** Monitor the media clock: successful playlist reloads alone don't mean playback. */
export function watchPlayback(
  video: HTMLVideoElement,
  onTimeout: (message: string) => boolean | void,
  pausedByViewer: () => boolean,
) {
  let playing = false;
  let position = video.currentTime;
  let deadline = performance.now() + 40_000;
  const started = () => {
    if (playing) return;
    playing = true;
    deadline = performance.now() + 15_000;
  };
  video.addEventListener('playing', started);
  const timer = window.setInterval(() => {
    const now = performance.now();
    if (pausedByViewer() || (playing && (video.ended || video.currentTime !== position))) {
      position = video.currentTime;
      deadline = now + 15_000;
    }
    if (now < deadline) return;
    const keepMonitoring = onTimeout(playing ? 'The feed stopped responding' : 'The feed did not start');
    if (!keepMonitoring) {
      stop();
      return;
    }
    position = video.currentTime;
    deadline = now + 15_000;
  }, 500);
  function stop() {
    window.clearInterval(timer);
    video.removeEventListener('playing', started);
  }
  return stop;
}

/** Contiguous buffered media after the current playback position. */
export function bufferedAheadSeconds(
  video: Pick<HTMLVideoElement, 'buffered' | 'currentTime'>,
  fromBufferedStart = false,
): number {
  if (video.buffered.length === 0) return 0;
  // Before the first play, HLS may already have selected a live-start offset
  // while currentTime is still zero. Measure from that real opening position;
  // requiring a range that contains zero can otherwise block play() forever.
  const position = fromBufferedStart
    ? Math.max(video.currentTime, video.buffered.start(0))
    : video.currentTime;
  for (let index = 0; index < video.buffered.length; index += 1) {
    if (
      video.buffered.start(index) <= position + 0.05 &&
      video.buffered.end(index) >= position
    ) {
      return video.buffered.end(index) - position;
    }
  }
  return 0;
}
