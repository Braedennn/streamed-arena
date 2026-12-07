// A playable station is not necessarily carrying the selected game. When the
// scoreboard names the broadcaster, prefer the provider doors for that station
// over an unrelated station that happens to be sharper or less latent.

/** True when a feed's station is one of the broadcasters named by the board. */
export function isNamedBroadcast(title: string, networks: readonly string[]): boolean {
  for (const network of networks) {
    const name = network.trim();
    if (!name) continue;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // A national feed commonly adds a market ("ESPN USA"). Do not let ESPN
    // match ESPN2 or ESPN+, which are different stations and different games.
    if (new RegExp(`(?:^|[^A-Z0-9+])${escaped}(?=$|[^A-Z0-9+])`, 'i').test(title)) return true;
  }
  return false;
}

/**
 * Keep the named stations when the provider publishes one. If none of its
 * doors names a station the board knows, retain the provider's original list
 * rather than dropping coverage solely because its station names differ.
 */
export function preferNamedBroadcasts<T>(
  feeds: readonly T[],
  networks: readonly string[],
  titleOf: (feed: T) => string,
): readonly T[] {
  if (networks.length === 0 || feeds.length === 0) return feeds;
  const named = feeds.filter((feed) => isNamedBroadcast(titleOf(feed), networks));
  // "FOX" also matches FOX Deportes, but that is a different commentary
  // track, not an English-market variant like "FOX USA". Keep the English
  // station whenever this provider carries it; Deportes remains a last resort.
  const english = named.filter((feed) => !/\bdeportes\b/i.test(titleOf(feed)));
  if (english.length > 0) return english;
  return named.length > 0 ? named : feeds;
}
