'use client';

import * as React from 'react';

// One clock for every countdown on the screen. A board can contain hundreds
// of cards; giving each one its own one-second interval makes the whole TV
// redraw hundreds of times a second for the same piece of information.

let now = Math.floor(Date.now() / 1000);
let timer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!timer) {
    timer = setInterval(() => {
      now = Math.floor(Date.now() / 1000);
      for (const listener of listeners) listener();
    }, 1_000);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

/** Unix seconds, rounded to the update interval the caller actually needs. */
export function useTvNow(stepSeconds = 1): number {
  const step = Math.max(1, Math.round(stepSeconds));
  return React.useSyncExternalStore(
    subscribe,
    () => Math.floor(now / step) * step,
    () => 0,
  );
}
