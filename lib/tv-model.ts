// Shared, platform-independent rules for the TV board.

export interface TvPreferences {
  /** The sports shown on the front page; empty means every sport. */
  readonly sports: readonly string[];
  /** The teams followed, as the board names them. */
  readonly teams: readonly string[];
  /** True once the question has been answered or skipped. */
  readonly asked: boolean;
}

export const DEFAULT_PREFERENCES: TvPreferences = { sports: [], teams: [], asked: false };

function stringsOf(value: unknown, lower = false): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value
        .filter((entry): entry is string => typeof entry === 'string')
        .map((entry) => (lower ? entry.trim().toLowerCase() : entry.trim()))
        .filter(Boolean),
    ),
  ];
}

/** Keeps old or damaged store values from breaking the board. */
export function normalizePreferences(value: unknown): TvPreferences {
  const stored = value && typeof value === 'object' ? (value as Partial<TvPreferences>) : {};
  return {
    sports: stringsOf(stored.sports, true),
    teams: stringsOf(stored.teams),
    asked: stored.asked === true,
  };
}

/**
 * The matches a shelf shows. An explicit sport wins over stored preferences;
 * no explicit sport and no selected sports means the whole board.
 */
export function visibleGames<T extends { category: string }>(
  games: readonly T[],
  preferences: TvPreferences | null,
  sport?: string | null,
): T[] {
  if (sport?.trim()) {
    const wanted = sport.trim().toLowerCase();
    return games.filter((game) => (game.category || 'other').toLowerCase() === wanted);
  }
  if (!preferences || preferences.sports.length === 0) return [...games];
  const wanted = new Set(preferences.sports);
  return games.filter((game) => wanted.has((game.category || 'other').toLowerCase()));
}

/**
 * Team names matching a search. An empty query deliberately returns nothing:
 * Add teams is a search, not another alphabetical directory of every club.
 */
export function searchTeamNames(
  games: readonly { homeName: string; awayName: string }[],
  query: string,
): string[] {
  const text = query.trim().toLocaleLowerCase();
  if (text.length < 2) return [];
  const names = new Map<string, string>();
  for (const game of games) {
    for (const value of [game.homeName, game.awayName]) {
      const name = value.trim();
      if (name.length > 2 && !names.has(name.toLocaleLowerCase())) {
        names.set(name.toLocaleLowerCase(), name);
      }
    }
  }
  return [...names.values()]
    .filter((name) => name.toLocaleLowerCase().includes(text))
    .sort((a, b) => {
      const left = a.toLocaleLowerCase();
      const right = b.toLocaleLowerCase();
      const rank = (name: string) => name === text ? 0 : name.startsWith(text) ? 1 : 2;
      return rank(left) - rank(right) || a.localeCompare(b);
    });
}

/** A match that belongs in an upcoming rail, rather than an ended one. */
export function isUpcoming(
  game: { live: boolean; kickoff: number },
  now = Date.now() / 1000,
): boolean {
  return !game.live && (game.kickoff === 0 || game.kickoff > now - 15 * 60);
}

export function countdownLabel(kickoff: number, now = Date.now() / 1000): string {
  if (!kickoff) return 'TBD';
  const left = Math.round(kickoff - now);
  if (left <= 0) return 'NOW';
  if (left < 45) return 'SOON';
  const hours = Math.floor(left / 3600);
  const minutes = Math.floor((left % 3600) / 60);
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  const seconds = left % 60;
  if (minutes > 0) return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
  return `${seconds}s`;
}

export function startedLabel(kickoff: number, now = Date.now() / 1000): string {
  if (!kickoff) return '';
  const since = Math.max(0, Math.round(now - kickoff));
  if (since < 60) return 'just now';
  const minutes = Math.floor(since / 60);
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m ago`;
}

export function sportLabel(sport: string): string {
  return sport
    .replace(/-/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}
