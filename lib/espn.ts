import type { Fixture } from '@/lib/types';
import { splitTitle } from '@/lib/utils';
import { leaguesForSport } from '@/lib/board-leagues';

// Live game stats via ESPN's public JSON API (no key required, CORS open).
// The fixtures the app shows are matched to ESPN games by team name.

const ESPN_BASE = 'https://site.api.espn.com/apis/site/v2/sports';
const TIMEOUT_MS = 8_000;

// Same-origin proxy route via the app's own server — ESPN rejects fetches
// from the app origin (no ACAO header), while the server reaches ESPN fine.
const PROXY_BASE = '/api/espn';

export { leaguesForSport };

interface EspnTeam {
  id?: string;
  displayName?: string;
  logo?: string;
}

interface EspnScoreboardEvent {
  id: string;
  competitions?: {
    competitors?: {
      homeAway?: string;
      team?: EspnTeam;
      score?: string;
    }[];
  }[];
}

export interface TeamStat {
  readonly name: string;
  readonly label: string;
  readonly displayValue: string;
}

export interface PlayerLeader {
  readonly statName: string;
  readonly statLabel: string;
  readonly athleteName: string;
  readonly displayValue: string;
  readonly headshot: string | null;
}

export interface GameSide {
  readonly name: string;
  readonly score: string;
  readonly logo: string | null;
  readonly stats: readonly TeamStat[];
  readonly leaders: readonly PlayerLeader[];
}

export interface GameStats {
  readonly league: string;
  readonly state: string;
  readonly statusDetail: string;
  readonly home: GameSide;
  readonly away: GameSide;
}

async function espnRequest<T>(url: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error(`ESPN API responded ${response.status}`);
    }
    return (await response.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------- raw (server) helpers -------------------------- */
/* Used by the /api/espn proxy routes, which run where the server talks to
   ESPN directly. They return the raw ESPN JSON — response parsing stays
   client-side in the functions below. */

async function espnRaw(url: string) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error(`ESPN API responded ${response.status}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function espnScoreboardJson(sport: string, league: string, dates?: string) {
  const query = dates ? `?dates=${encodeURIComponent(dates)}` : '';
  const data = await espnRaw(`${ESPN_BASE}/${sport}/${league}/scoreboard${query}`);
  if (!data || typeof data !== 'object') throw new Error('Malformed ESPN scoreboard');
  return (data as { events?: EspnScoreboardEvent[] }).events ?? [];
}

export async function espnSummaryJson(sport: string, league: string, eventId: string) {
  const data = await espnRaw(`${ESPN_BASE}/${sport}/${league}/summary?event=${encodeURIComponent(eventId)}`);
  if (!data || typeof data !== 'object') throw new Error('Malformed ESPN summary');
  return data;
}

// ESPN scopes its scoreboard to a day in US Eastern time, so queries are
// pinned to the fixture's local date — otherwise late-night games slip
// outside the API's default "today" window.
export function espnDateParam(timestamp: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .format(new Date(timestamp))
    .replace(/-/g, '');
}

export function espnScoreboard(sport: string, league: string, dates?: string): Promise<EspnScoreboardEvent[]> {
  const params = new URLSearchParams({ sport, league });
  if (dates) params.set('dates', dates);
  return espnRequest<{ events?: EspnScoreboardEvent[] }>(
    `${PROXY_BASE}/scoreboard?${params.toString()}`,
  ).then((data) => data.events ?? []);
}

/**
 * The ways two boards write the same city.
 *
 * One board writes "LA Clippers" and another writes "Los Angeles Clippers",
 * and the two names are the same team. The abbreviations are expanded before
 * the names are compared - otherwise the app shows the same match twice, and
 * asks one provider about a match the other provider knows.
 */
const CITY_ABBREVIATIONS: Record<string, string> = {
  la: 'los angeles',
  ny: 'new york',
  nyc: 'new york',
  sf: 'san francisco',
  tb: 'tampa bay',
  kc: 'kansas city',
  no: 'new orleans',
  ne: 'new england',
  sj: 'san jose',
  nsh: 'nashville',
  phx: 'phoenix',
  okc: 'oklahoma city',
  psg: 'paris saintgermain',
  byu: 'brigham young',
  uconn: 'connecticut',
  ucf: 'central florida',
  smu: 'southern methodist',
  tcu: 'texas christian',
  lsu: 'louisiana state',
  pitt: 'pittsburgh',
};

// Provider boards occasionally name a college team by a different mascot or
// with an extra "State" suffix. These aliases normalise the provider's name
// to the school name so the opponent still decides which team it is.
const TEAM_ALIASES: Record<string, string> = {
  'miami redhawk': 'miami',
  'miami redhawks': 'miami',
  'stephen f austin state': 'stephen f austin',
};

function normalizeTeamName(name: string): string {
  const text = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  const aliased = TEAM_ALIASES[text];
  if (aliased) return aliased;
  // The abbreviations are expanded one word at a time, so "LA Clippers" and
  // "Los Angeles Clippers" become the same name.
  return text
    .split(' ')
    .map((token) => CITY_ABBREVIATIONS[token] ?? token)
    .join(' ');
}

// Words shared by half the clubs on any scoreboard — matching on these alone
// paired e.g. "FC Barcelona" with "FC Porto" and "Real Madrid" with "Real Sociedad".
const GENERIC_TOKENS = new Set([
  'fc', 'cf', 'sc', 'ac', 'afc', 'cd', 'fk', 'sk', 'club', 'de', 'the',
  'real', 'athletic', 'sporting', 'st',
]);

/** The school in "University of Georgia" or "Ohio State University". */
function universitySchool(normalized: string): string | null {
  return /^university of (.+)$/.exec(normalized)?.[1] ?? /^(.+) university$/.exec(normalized)?.[1] ?? null;
}

function teamNameScore(a: string, b: string): number {
  const na = normalizeTeamName(a);
  const nb = normalizeTeamName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 3;
  // A scraped board occasionally splits one word ("Tenne Ssee"). Compare the
  // complete compact names, never fuzzy prefixes or individual fragments, so
  // that typo cannot pair two different teams.
  if (na.replace(/ /g, '') === nb.replace(/ /g, '')) return 3;

  // Provider boards often use the institution while ESPN adds the mascot.
  // Remove only that final mascot: making "university" generic would also
  // pair Georgia with Georgia Tech and Texas with Texas A&M.
  const schoolA = universitySchool(na);
  const schoolB = universitySchool(nb);
  if (schoolA || schoolB) {
    const school = schoolA ?? schoolB ?? '';
    const other = schoolA ? nb : na;
    const tokens = other.split(' ');
    if (tokens.length > 1 && tokens.slice(0, -1).join(' ') === school) return 2;
  }

  const tokensA = na.split(' ').filter((token) => !GENERIC_TOKENS.has(token));
  const tokensB = new Set(nb.split(' ').filter((token) => !GENERIC_TOKENS.has(token)));
  // Whole-word containment ("Arsenal" in "Arsenal FC" and "Vitoria Guimaraes"
  // in "Vitória de Guimaraes"), never substring or generic-token matching.
  if (
    tokensA.length > 0 && tokensB.size > 0 &&
    (tokensA.every((token) => tokensB.has(token)) || [...tokensB].every((token) => tokensA.includes(token)))
  ) {
    return 2;
  }
  return tokensA.some((token) => tokensB.has(token)) ? 1 : 0;
}

export interface MatchedEvent {
  readonly sport: string;
  readonly league: string;
  readonly eventId: string;
}

/**
 * True when two names are the same team.
 *
 * "New Mexico" and "New Mexico Lobos" are the same team; "Nevada" and "New
 * Mexico" are not. The carriers name teams their own way, so the match
 * between a carrier's list and the app's board is made on names.
 */
export function sameTeam(a: string, b: string): boolean {
  return teamNameScore(a, b) >= 2;
}

export interface Scoreboard {
  readonly sport: string;
  readonly league: string;
  readonly events: readonly EspnScoreboardEvent[];
}

export function matchEvent(
  homeName: string,
  awayName: string,
  boards: readonly Scoreboard[],
): MatchedEvent | null {
  let best: { eventId: string; score: number; sport: string; league: string } | null = null;
  for (const board of boards) {
    for (const event of board.events) {
      const competition = event.competitions?.[0];
      if (!competition) continue;
      const competitors = competition.competitors ?? [];
      const home = competitors.find((entry) => entry.homeAway === 'home') ?? competitors[0];
      const away = competitors.find((entry) => entry.homeAway === 'away') ?? competitors[1];
      if (!home?.team?.displayName || !away?.team?.displayName) continue;
      // StreamFree and ESPN disagree on which side is "home" for US sports,
      // so both orientations are scored. Both teams must match, unless one
      // is an exact name hit (covers nicknames like "Wolves" on the other side).
      const pair = (first: string, second: string) => {
        const a = teamNameScore(homeName, first);
        const b = teamNameScore(awayName, second);
        return (a > 0 && b > 0) || a === 3 || b === 3 ? a + b : 0;
      };
      const score = Math.max(
        pair(home.team.displayName, away.team.displayName),
        pair(away.team.displayName, home.team.displayName),
      );
      if (score < 2) continue;
      if (best && best.score >= score) continue;
      best = { eventId: event.id, score, sport: board.sport, league: board.league };
    }
  }
  if (!best) return null;
  return { eventId: best.eventId, sport: best.sport, league: best.league };
}

interface EspnHeaderCompetitor {
  homeAway?: string;
  score?: string;
  team?: EspnTeam;
}

interface EspnSummary {
  header?: {
    competitions?: {
      status?: { type?: { state?: string; shortDetail?: string; detail?: string } };
      competitors?: EspnHeaderCompetitor[];
    }[];
  };
  boxscore?: {
    teams?: {
      team?: EspnTeam;
      statistics?: { name?: string; label?: string; abbreviation?: string; displayValue?: string }[];
    }[];
  };
  leaders?: {
    team?: EspnTeam;
    leaders?: {
      name?: string;
      displayName?: string;
      label?: string;
      displayValue?: string;
      athlete?: { displayName?: string; headshot?: { href?: string } };
      // Some sports (e.g. NFL) nest the athlete entries one level deeper,
      // grouped per stat category.
      leaders?: {
        displayValue?: string;
        athlete?: { displayName?: string; headshot?: { href?: string } };
      }[];
    }[];
  }[];
}

const STAT_ORDER = [
  'possessionPct',
  'totalShots',
  'shotsOnTarget',
  'wonCorners',
  'saves',
  'foulsCommitted',
  'yellowCards',
  'redCards',
  'offsides',
];

const HIGHER_IS_BETTER = new Set(['possessionPct', 'totalShots', 'shotsOnTarget', 'wonCorners', 'saves']);

function sortStats(stats: readonly TeamStat[]): TeamStat[] {
  return [...stats].sort((a, b) => {
    const indexA = STAT_ORDER.indexOf(a.name);
    const indexB = STAT_ORDER.indexOf(b.name);
    const rankA = indexA === -1 ? STAT_ORDER.length : indexA;
    const rankB = indexB === -1 ? STAT_ORDER.length : indexB;
    return rankA - rankB;
  });
}

function parseLeaders(leaders: EspnSummary['leaders'], teamId: string): PlayerLeader[] {
  for (const entry of leaders ?? []) {
    if (entry.team?.id !== teamId) continue;
    const out: PlayerLeader[] = [];
    for (const category of entry.leaders ?? []) {
      if (out.length >= 4) break;
      const nested = category.leaders?.[0];
      const athlete = category.athlete ?? nested?.athlete;
      if (!athlete?.displayName) continue;
      out.push({
        statName: category.name ?? '',
        statLabel: category.displayName ?? category.label ?? category.name ?? '',
        athleteName: athlete.displayName,
        displayValue: category.displayValue ?? nested?.displayValue ?? '',
        headshot: athlete.headshot?.href ?? null,
      });
    }
    return out;
  }
  return [];
}

export function parseGameStats(data: EspnSummary, league: string): GameStats | null {
  const competition = data.header?.competitions?.[0];
  const competitors = competition?.competitors ?? [];
  if (competitors.length < 2) return null;
  const homeComp = competitors.find((entry) => entry.homeAway === 'home') ?? competitors[0];
  const awayComp = competitors.find((entry) => entry.homeAway === 'away') ?? competitors[1];
  if (!homeComp?.team || !awayComp?.team) return null;

  const statsByTeam = new Map<string, TeamStat[]>();
  for (const entry of data.boxscore?.teams ?? []) {
    if (!entry.team?.id) continue;
    const stats = (entry.statistics ?? []).map((stat) => ({
      name: stat.name ?? '',
      label: stat.label ?? stat.abbreviation ?? stat.name ?? '',
      displayValue: stat.displayValue ?? '',
    }));
    statsByTeam.set(entry.team.id, sortStats(stats));
  }

  const toSide = (comp: EspnHeaderCompetitor): GameSide => ({
    name: comp.team?.displayName ?? '',
    score: comp.score ?? '',
    logo: comp.team?.logo ?? null,
    stats: statsByTeam.get(comp.team?.id ?? '') ?? [],
    leaders: parseLeaders(data.leaders, comp.team?.id ?? ''),
  });

  return {
    league,
    state: competition?.status?.type?.state ?? '',
    statusDetail: competition?.status?.type?.shortDetail ?? competition?.status?.type?.detail ?? '',
    home: toSide(homeComp),
    away: toSide(awayComp),
  };
}

export function espnSummary(sport: string, league: string, eventId: string): Promise<GameStats> {
  const params = new URLSearchParams({ sport, league, event: eventId });
  return espnRequest<EspnSummary>(`${PROXY_BASE}/summary?${params.toString()}`).then((data) => {
    const stats = parseGameStats(data, league);
    if (!stats) throw new Error('No box score in ESPN summary');
    return stats;
  });
}

export function betterSide(stat: TeamStat, home: GameSide, away: GameSide): 'home' | 'away' | null {
  if (!HIGHER_IS_BETTER.has(stat.name)) return null;
  const homeValue = parseFloat(home.stats.find((entry) => entry.name === stat.name)?.displayValue ?? '');
  const awayValue = parseFloat(away.stats.find((entry) => entry.name === stat.name)?.displayValue ?? '');
  if (Number.isNaN(homeValue) || Number.isNaN(awayValue) || homeValue === awayValue) return null;
  return homeValue > awayValue ? 'home' : 'away';
}

export function fixtureTeamNames(fixture: Fixture): { home: string; away: string } {
  const fallback = splitTitle(fixture.title);
  return {
    home: fixture.home?.name ?? fallback.home,
    away: fixture.away?.name ?? fallback.away,
  };
}
