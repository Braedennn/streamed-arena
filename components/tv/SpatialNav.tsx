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
  else window.location.assign('/tv');
}

interface Spot {
  readonly element: HTMLElement;
  readonly row: string;
  readonly box: DOMRect;
}

function spots(): Spot[] {
  const found: Spot[] = [];
  const elements = document.querySelectorAll<HTMLElement>('[data-tv-focus]');
  for (const element of elements) {
    if (element.hasAttribute('disabled')) continue;
    let node: HTMLElement | null = element;
    let hidden = false;
    while (node) {
      if (node.getAttribute('aria-hidden') === 'true' || node.hasAttribute('inert')) {
        hidden = true;
        break;
      }
      node = node.parentElement;
    }
    if (hidden) continue;
    // Read geometry once. Repeating getClientRects(), getBoundingClientRect()
    // and getComputedStyle() for every card forced a full style/layout pass on
    // each remote press, which is especially expensive on television WebViews.
    const box = element.getBoundingClientRect();
    if (box.width < 4 || box.height < 4) continue;
    found.push({
      element,
      row: element.closest('[data-tv-row]')?.getAttribute('data-tv-row') ?? `${Math.round(box.top)}`,
      box,
    });
  }
  return found;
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

function initialSpot(found: readonly Spot[]): Spot | null {
  return (
    found.find((spot) => spot.element.hasAttribute('data-tv-entry')) ??
    found.find(
      (spot) => spot.element.closest('[data-tv-nav]') && spot.element.getAttribute('aria-current') === 'page',
    ) ??
    found[0] ??
    null
  );
}

const COLUMN_TOLERANCE = 48;

function neighbours(
  found: readonly Spot[],
  current: Spot,
  direction: 'left' | 'right' | 'up' | 'down',
): Spot[] {
  const side = (spot: Spot): number =>
    direction === 'left'
      ? current.box.left - spot.box.right
      : direction === 'right'
        ? spot.box.left - current.box.right
        : direction === 'up'
          ? current.box.top - spot.box.bottom
          : spot.box.top - current.box.bottom;

  if (direction === 'up' || direction === 'down') {
    const inNav = Boolean(current.element.closest('[data-tv-nav]'));
    const inMain = Boolean(current.element.closest('[data-tv-main]'));
    const candidates = found
      .filter((spot) => {
        if (spot.element === current.element || side(spot) <= -COLUMN_TOLERANCE) return false;
        return Boolean(spot.element.closest('[data-tv-nav]')) === inNav
          && Boolean(spot.element.closest('[data-tv-main]')) === inMain;
      })
      .sort((a, b) => side(a) - side(b));
    const nearest = candidates[0];
    if (!nearest) return [];

    // A farther row must never win just because one of its cards overlaps the
    // current button horizontally. Enter the immediate row first. Spotlight
    // is a single action at the right edge, so its first vertical step lands
    // at the left of the rail instead of jumping to whichever card is below it.
    const row = candidates.filter((spot) => spot.row === nearest.row);
    if (current.row === 'hero') return row.sort((a, b) => a.box.left - b.box.left);
    const center = (current.box.left + current.box.right) / 2;
    const distance = (spot: Spot) => Math.abs((spot.box.left + spot.box.right) / 2 - center);
    return row.sort((a, b) => distance(a) - distance(b) || a.box.left - b.box.left);
  }

  const overlap = (spot: Spot): number =>
    Math.min(current.box.bottom, spot.box.bottom) - Math.max(current.box.top, spot.box.top);
  const beside = found.filter(
    (spot) => spot.element !== current.element && side(spot) > -COLUMN_TOLERANCE && overlap(spot) > 0,
  );
  if (beside.length > 0) return beside.sort((a, b) => side(a) - side(b));

  // Crossing out of the spine or a partially populated grid must never be a
  // dead press, even when no control shares the current control's exact band.
  return found
    .filter((spot) => spot.element !== current.element && side(spot) > -COLUMN_TOLERANCE)
    .sort((a, b) => side(a) - side(b));
}

export function walk(event: KeyboardEvent): boolean {
  if (ACTIVATE_KEYS.has(event.key)) {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !active.matches('[data-tv-focus]')) return false;
    // Native Enter activation differs between television keyboards and
    // Chromium key injection. The focused control is the contract either way.
    event.preventDefault();
    if (!event.repeat) active.click();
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
  const found = spots();
  if (found.length === 0) return false;
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const current = found.find((spot) => spot.element === active) ?? null;
  if (!current) {
    focusSpot(initialSpot(found));
    event.preventDefault();
    return true;
  }

  const sameRow = found.filter(
    (spot) => spot.row === current.row && Math.abs(spot.box.top - current.box.top) < 24,
  );
  if (direction === 'left' || direction === 'right') {
    const step = direction === 'left' ? -1 : 1;
    const at = sameRow.findIndex((spot) => spot.element === current.element);
    const next = sameRow[at + step];
    if (next) {
      focusSpot(next);
      event.preventDefault();
      return true;
    }
  }

  if (direction === 'right' && current.element.closest('[data-tv-nav]')) {
    const entry = found.find(
      (spot) => spot.element.closest('[data-tv-main]') && spot.element.hasAttribute('data-tv-entry'),
    );
    const first = found.find((spot) => spot.element.closest('[data-tv-main]'));
    const next = entry ?? first;
    if (next) {
      focusSpot(next);
      event.preventDefault();
      return true;
    }
  }
  if (direction === 'left' && current.element.closest('[data-tv-main]')) {
    const activePage = found.find(
      (spot) => spot.element.closest('[data-tv-nav]') && spot.element.getAttribute('aria-current') === 'page',
    );
    if (activePage) {
      focusSpot(activePage);
      event.preventDefault();
      return true;
    }
  }

  const next = neighbours(found, current, direction)[0];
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
      const found = spots();
      if (found.length === 0) return;
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const current = found.find((spot) => spot.element === active);
      if (current) {
        markLit(current.element);
        return;
      }
      const wasContent = Boolean(lastContentElement && !document.contains(lastContentElement));
      const content = found.find(
        (spot) => spot.element.closest('[data-tv-main]') && spot.element.hasAttribute('data-tv-entry'),
      ) ?? found.find((spot) => spot.element.closest('[data-tv-main]'));
      focusSpot(wasContent ? (content ?? initialSpot(found)) : initialSpot(found));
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
