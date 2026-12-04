'use client';

// What the TV shows, remembered once.
//
// The first time the TV app is opened it asks which sports belong on the
// front page and which teams the user follows - and it asks once. The
// answer lives in the app's own store, so it is the same the next morning
// whatever port the window was served from. Skipping is a real answer: the
// TV then shows what is on, and it can be asked again from the board.

import { readValue, writeValueAsync } from './store';
import {
  DEFAULT_PREFERENCES,
  normalizePreferences,
  type TvPreferences,
} from './tv-model';

const KEY = 'streamed-arena.tv.preferences';

export { DEFAULT_PREFERENCES, normalizePreferences, visibleGames } from './tv-model';
export type { TvPreferences } from './tv-model';

/** The stored answer, or the default when there is none yet. */
export async function loadPreferences(): Promise<TvPreferences> {
  return normalizePreferences(await readValue<unknown>(KEY, DEFAULT_PREFERENCES));
}

/** The answer, written down before navigation so it is never asked again. */
export async function savePreferences(preferences: TvPreferences): Promise<void> {
  const normalized = normalizePreferences({ ...preferences, asked: true });
  await writeValueAsync(KEY, { ...normalized, asked: true });
}
