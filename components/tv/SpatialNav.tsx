'use client';

import * as React from 'react';
import { usePathname } from 'next/navigation';

// The remote control's navigation. Every actionable element is a real focus
// target, so Enter, assistive technology, and pointer input share the same
// controls as the four arrows.

const ARROW_KEYS: Record<string, 'left' | 'right' | 'up' | 'down'> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'up',
  ArrowDown: 'down',
};

const BACK_KEYS = new Set(['Escape', 'Backspace', 'GoBack', 'BrowserBack', 'XF86Back']);
const ACTIVATE_KEYS = new Set(['Enter', 'Accept', 'Select', 'OK']);

// Content focus is remembered only to put the light back after a route render.
// Remote movement itself is deterministic: it never recalls a different page
// in the spine or an arbitrary card the viewer happened to leave selected.
let lastContentElement: HTMLElement | null = null;
let litElement: HTMLElement | null = null;

function remember(element: HTMLElement): void {
  if (element.closest('[data-tv-main]')) lastContentElement = element;
}

export function tvGoBack(): void {
  if (window.history.length > 1) window.history.back();
  else window.location.assign(window.location.pathname.startsWith('/phone/') ? '/phone' : '/tv');
}

interface Spot {
  readonly element: HTMLElement;
  readonly row: string;
  readonly box: DOMRect;
}

function spot(element: HTMLElement): Spot | null {
  if (element.hasAttribute('disabled') || element.getAttribute('aria-disabled') === 'true') return null;
  if (element.closest('[aria-hidden="true"], [inert]')) return null;
  // Read geometry once. Repeating getClientRects(), getBoundingClientRect()
  // and getComputedStyle() for every card forced a full style/layout pass on
  // each remote press, which is especially expensive on television WebViews.
  const box = element.getBoundingClientRect();
  if (box.width < 4 || box.height < 4) return null;
  return {
    element,
    row: element.getAttribute('data-tv-row') ?? `${Math.round(box.top)}`,
    box,
  };
}

function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replace(/["\\]/g, '\\$&');
}

/** Queries only the requested row instead of filtering every focusable on the page. */
function rowElements(row: string): HTMLElement[] {
  if (!row) return [];
  return [...document.querySelectorAll<HTMLElement>(`[data-tv-focus][data-tv-row="${cssEscape(row)}"]`)];
}

function spots(elements: Iterable<HTMLElement> = document.querySelectorAll<HTMLElement>('[data-tv-focus]')): Spot[] {
  const found: Spot[] = [];
  for (const element of elements) {
    const candidate = spot(element);
    if (candidate) found.push(candidate);
  }
  return found;
}

function firstSpot(selectors: readonly string[]): Spot | null {
  for (const selector of selectors) {
    const element = document.querySelector<HTMLElement>(selector);
    if (!element) continue;
    const candidate = spot(element);
    if (candidate) return candidate;
  }
  return null;
}

function initialTarget(): Spot | null {
  return firstSpot([
    '[data-tv-main] [data-tv-entry]',
    '[data-tv-nav] [aria-current="page"]',
    '[data-tv-main] [data-tv-focus]',
    '[data-tv-nav] [data-tv-focus]',
    '[data-tv-focus]',
  ]);
}

function horizontalTarget(active: HTMLElement, current: Spot, direction: 'left' | 'right'): Spot | null {
  const elements = rowElements(current.row);
  const at = elements.indexOf(active);
  if (at < 0) return null;
  const step = direction === 'left' ? -1 : 1;
  const grid = Boolean(active.closest('[data-tv-grid]'));
  for (let index = at + step; index >= 0 && index < elements.length; index += step) {
    const element = elements[index];
    if (!element) continue;
    const candidate = spot(element);
    if (!candidate) continue;
    if (Math.abs(candidate.box.top - current.box.top) < 24) return candidate;
    if (grid) break;
  }
  return null;
}

function verticalTarget(current: Spot, direction: 'up' | 'down'): Spot | null {
  const active = current.element;
  if (active.closest('[data-tv-nav]')) {
    const links = [...document.querySelectorAll<HTMLElement>('[data-tv-nav] [data-tv-focus]')];
    const at = links.indexOf(active);
    if (at < 0) return null;
    const step = direction === 'down' ? 1 : -1;
    for (let index = at + step; index >= 0 && index < links.length; index += step) {
      const element = links[index];
      if (!element) continue;
      const candidate = spot(element);
      if (candidate) return candidate;
    }
    return null;
  }

  const main = active.closest('[data-tv-main]');
  if (!main) return null;
  const sideOf = (candidate: Spot): number => direction === 'down'
    ? candidate.box.top - current.box.bottom
    : current.box.top - candidate.box.bottom;

  // Multi-line grids (settings options) share one row id; walk their visual rows.
  if (active.closest('[data-tv-grid]')) {
    const candidates = spots(rowElements(current.row)).filter(
      (candidate) => candidate.element !== active && sideOf(candidate) > -COLUMN_TOLERANCE,
    );
    if (candidates.length === 0) return null;
    const nearestSide = Math.min(...candidates.map(sideOf));
    const band = candidates.filter((candidate) => Math.abs(sideOf(candidate) - nearestSide) < 24);
    const center = (current.box.left + current.box.right) / 2;
    const distance = (candidate: Spot) => Math.abs((candidate.box.left + candidate.box.right) / 2 - center);
    return band.sort((a, b) => distance(a) - distance(b) || a.box.left - b.box.left)[0] ?? null;
  }

  // Rails each have a unique row id. Measure one representative per row to
  // find the nearest row, then only measure that row's cards.
  const rowNames: string[] = [];
  const seen = new Set<string>();
  for (const element of main.querySelectorAll<HTMLElement>('[data-tv-focus]')) {
    const row = element.getAttribute('data-tv-row');
    if (!row || seen.has(row)) continue;
    seen.add(row);
    rowNames.push(row);
  }
  let bestRow = '';
  let bestSide = Number.POSITIVE_INFINITY;
  for (const row of rowNames) {
    if (row === current.row) continue;
    const representative = rowElements(row)[0];
    if (!representative) continue;
    const candidate = spot(representative);
    if (!candidate) continue;
    const side = sideOf(candidate);
    if (side <= -COLUMN_TOLERANCE || side >= bestSide) continue;
    bestSide = side;
    bestRow = row;
  }
  if (!bestRow) return null;
  const candidates = spots(rowElements(bestRow));
  if (candidates.length === 0) return null;
  if (current.row === 'hero') {
    return candidates.sort((a, b) => a.box.left - b.box.left)[0] ?? null;
  }
  const center = (current.box.left + current.box.right) / 2;
  const distance = (candidate: Spot) => Math.abs((candidate.box.left + candidate.box.right) / 2 - center);
  return candidates.sort((a, b) => distance(a) - distance(b) || a.box.left - b.box.left)[0] ?? null;
}

function markLit(element: HTMLElement): void {
  // focusSpot() and the following focusin event both reach this function. The
  // second call must not touch the DOM again or invalidate the same styles.
  if (litElement === element) return;
  litElement?.removeAttribute('data-tv-lit');
  litElement = element;
  element.setAttribute('data-tv-lit', 'true');
}

function focusSpot(spot: Spot | null): void {
  if (!spot) return;
  remember(spot.element);
  markLit(spot.element);
  spot.element.focus({ preventScroll: true });

  // Native focus scrolling and the rail's own scrolling used to compete. Keep
  // vertical movement deterministic; TvRail handles the horizontal axis.
  if (spot.row === 'hero') {
    window.scrollTo({ top: 0, behavior: 'instant' });
    return;
  }
  const inset = 64;
  let delta = 0;
  if (spot.box.top < inset) delta = spot.box.top - inset;
  else if (spot.box.bottom > window.innerHeight - inset) {
    delta = spot.box.bottom - window.innerHeight + inset;
  }
  if (delta !== 0) window.scrollBy({ top: delta, behavior: 'instant' });
}

const COLUMN_TOLERANCE = 48;

export function walk(event: KeyboardEvent): boolean {
  if (ACTIVATE_KEYS.has(event.key)) {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !active.matches('[data-tv-focus]')) return false;
    // Native Enter activation differs between television keyboards and
    // Chromium key injection. The focused control is the contract either way.
    event.preventDefault();
    if (!event.repeat && active.getAttribute('aria-disabled') !== 'true' && !active.hasAttribute('disabled')) {
      active.click();
    }
    return true;
  }

  if (BACK_KEYS.has(event.key)) {
    event.preventDefault();
    if (event.repeat) return true;
    const explicit = document.querySelector<HTMLElement>('[data-tv-back]');
    if (explicit) explicit.click();
    else tvGoBack();
    return true;
  }

  const direction = ARROW_KEYS[event.key];
  if (!direction) return false;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !active.isConnected || !active.matches('[data-tv-focus]')) {
    const first = initialTarget();
    if (first) focusSpot(first);
    event.preventDefault();
    return true;
  }

  const current = spot(active);
  if (!current) {
    const first = initialTarget();
    if (first) focusSpot(first);
    event.preventDefault();
    return true;
  }

  let next: Spot | null = null;
  if (direction === 'left' || direction === 'right') {
    next = horizontalTarget(active, current, direction);
    if (!next && direction === 'right' && active.closest('[data-tv-nav]')) {
      next = firstSpot(['[data-tv-main] [data-tv-entry]', '[data-tv-main] [data-tv-focus]']);
    } else if (!next && direction === 'left' && active.closest('[data-tv-main]')) {
      next = firstSpot(['[data-tv-nav] [aria-current="page"]', '[data-tv-nav] [data-tv-focus]']);
    }
  } else {
    next = verticalTarget(current, direction);
  }
  if (next) focusSpot(next);
  event.preventDefault();
  return true;
}

export function useSpatialNav(): void {
  const pathname = usePathname();

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement) {
        if (target.getAttribute('data-tv-arrows') === 'self' && !BACK_KEYS.has(event.key)) return;
        if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
      }
      walk(event);
    };
    const onFocusIn = (event: FocusEvent) => {
      if (!(event.target instanceof HTMLElement) || !event.target.matches('[data-tv-focus]')) return;
      remember(event.target);
      markLit(event.target);
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('focusin', onFocusIn);
    };
  }, []);

  // Restore the light after route changes, delayed server answers, and player
  // controls mounting. A valid focus is never moved out from under the user.
  React.useEffect(() => {
    let frame = 0;
    const restore = () => {
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      // Countdown text and other routine mutations do not move a valid focus.
      // Keep the existing light without measuring the whole page again.
      if (
        active?.isConnected &&
        active.matches('[data-tv-focus]') &&
        !active.hasAttribute('disabled') &&
        !active.closest('[aria-hidden="true"], [inert]')
      ) {
        markLit(active);
        return;
      }
      focusSpot(initialTarget());
    };
    const schedule = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(restore);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-tv-focus', 'aria-hidden', 'disabled'],
    });
    const timer = window.setTimeout(restore, 60);
    return () => {
      window.clearTimeout(timer);
      window.cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [pathname]);
}
