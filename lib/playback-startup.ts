/** Desired delay once a deep live window is available. */
export const STEADY_STATE_DELAY_SECONDS = 75;

/** A cold player starts with the window that exists, not the one it wants later. */
export function liveSyncSeconds(windowSeconds: number, targetDuration: number): number {
  if (!Number.isFinite(windowSeconds) || windowSeconds <= 0) return targetDuration * 3;
  const usable = Math.max(targetDuration, windowSeconds - targetDuration);
  return Math.min(STEADY_STATE_DELAY_SECONDS, usable);
}

/**
 * How much real forward media must be buffered before the first play().
 *
 * A three-segment window starts after roughly two segments are buffered. The
 * old sixty-second target still applies automatically once a deep window is
 * present, but it can no longer make a valid small window impossible to play.
 */
export function startupBufferSeconds(
  windowSeconds: number,
  targetDuration: number,
  maximumSeconds = 60,
): number {
  if (!Number.isFinite(windowSeconds) || windowSeconds <= 0) return Math.min(maximumSeconds, targetDuration * 2);
  return Math.min(maximumSeconds, Math.max(1, windowSeconds - targetDuration));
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
