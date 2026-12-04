export interface StartupSource {
  readonly quality: string;
  readonly score: number;
  readonly unmeasured: boolean;
}

export interface StartupSelection<T extends StartupSource> {
  readonly sources: T[];
  readonly selectedFallback: boolean;
  readonly timedOut: boolean;
}

export const FALLBACK_DELAY_MS = 2_500;
export const HD_PREFERENCE_MS = 7_000;
export const SOURCE_STARTUP_DEADLINE_MS = 15_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function qualityHeight(quality: string | undefined): number {
  const text = quality?.trim() ?? '';
  return Number(/\d{2,5}\s*[x×]\s*(\d{3,4})/i.exec(text)?.[1] ?? /(\d{3,4})\s*[pi]/i.exec(text)?.[1] ?? 0);
}

/** Starts both paths with one shared lifecycle and never lets a spinner outlive the deadline. */
export async function selectStartupSources<T extends StartupSource>(options: {
  readonly native: (measured: (source: T) => void) => Promise<void>;
  readonly fallback: (signal: AbortSignal) => Promise<readonly T[]>;
  readonly fallbackDelayMs?: number;
  readonly hdPreferenceMs?: number;
  readonly deadlineMs?: number;
  /** The click that started match resolution, including metadata lookup time. */
  readonly startedAtMs?: number;
}): Promise<StartupSelection<T>> {
  const started = options.startedAtMs ?? Date.now();
  const hdPreferenceMs = options.hdPreferenceMs ?? HD_PREFERENCE_MS;
  const deadlineMs = Math.max(options.deadlineMs ?? SOURCE_STARTUP_DEADLINE_MS, hdPreferenceMs);
  const fallbackDelayMs = options.fallbackDelayMs ?? FALLBACK_DELAY_MS;
  const controller = new AbortController();
  const nativeSources: T[] = [];
  let fallbackSources: readonly T[] = [];
  let nativeDone = false;
  let fallbackDone = false;

  const noteNative = (source: T) => {
    if (!source.unmeasured && !nativeSources.some((known) => known === source)) nativeSources.push(source);
  };
  const native = options.native(noteNative)
    .catch(() => undefined)
    .finally(() => {
      nativeDone = true;
    });

  const fallback = (async () => {
    const delay = Math.max(0, fallbackDelayMs - (Date.now() - started));
    if (delay > 0) await sleep(delay);
    if (controller.signal.aborted) return;
    try {
      fallbackSources = await options.fallback(controller.signal);
    } catch {
      fallbackSources = [];
    } finally {
      fallbackDone = true;
    }
  })();

  try {
    for (;;) {
      const elapsed = Date.now() - started;
      const nativeHd = nativeSources.some((source) => qualityHeight(source.quality) >= 720);
      if (nativeHd && elapsed < hdPreferenceMs) {
        controller.abort();
        return { sources: [...nativeSources], selectedFallback: false, timedOut: false };
      }

      if (elapsed >= hdPreferenceMs) {
        const playable = [...nativeSources, ...fallbackSources].filter((source) => !source.unmeasured);
        if (playable.length > 0) {
          playable.sort((a, b) => b.score - a.score);
          const best = playable[0];
          controller.abort();
          return {
            sources: playable,
            selectedFallback: Boolean(best && fallbackSources.includes(best)),
            timedOut: false,
          };
        }
      }

      const hasPlayable = [...nativeSources, ...fallbackSources].some((source) => !source.unmeasured);
      if ((nativeDone && fallbackDone && !hasPlayable) || elapsed >= deadlineMs) {
        controller.abort();
        return { sources: [], selectedFallback: false, timedOut: elapsed >= deadlineMs };
      }
      await sleep(Math.min(10, Math.max(1, deadlineMs - elapsed)));
    }
  } finally {
    // Late native measurements are intentionally allowed to join the source
    // cache. They can expose an HD action, but never restart selected playback.
    void native;
    void fallback;
  }
}
