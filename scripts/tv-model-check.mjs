import assert from 'node:assert/strict';
import { providerMayMarkLive } from '../lib/live-status.ts';
import {
  countdownLabel,
  isUpcoming,
  normalizePreferences,
  searchTeamNames,
  sportLabel,
  startedLabel,
  visibleGames,
} from '../lib/tv-model.ts';

const games = [
  { id: 'soccer', category: 'soccer' },
  { id: 'basketball', category: 'basketball' },
  { id: 'other', category: '' },
];

assert.deepEqual(
  visibleGames(games, { sports: ['soccer'], teams: [], asked: true }).map((game) => game.id),
  ['soccer'],
);
assert.deepEqual(
  visibleGames(games, { sports: ['soccer'], teams: [], asked: true }, 'basketball').map((game) => game.id),
  ['basketball'],
  'an explicit sport overrides saved sports',
);
assert.equal(visibleGames(games, { sports: [], teams: [], asked: true }).length, 3);
assert.deepEqual(visibleGames(games, null, 'other').map((game) => game.id), ['other']);
assert.deepEqual(normalizePreferences({
  sports: [' Soccer ', 'soccer', 4, 'BASKETBALL'],
  teams: [' Arsenal ', 'Arsenal', null],
  asked: 1,
}), { sports: ['soccer', 'basketball'], teams: ['Arsenal'], asked: false });
assert.deepEqual(normalizePreferences(null), { sports: [], teams: [], asked: false });

const teamBoard = [
  { homeName: 'Arsenal', awayName: 'Chelsea' },
  { homeName: ' arsenal ', awayName: 'Aris Thessaloniki' },
  { homeName: 'Charlton Athletic', awayName: 'FC' },
];
assert.deepEqual(searchTeamNames(teamBoard, ''), []);
assert.deepEqual(searchTeamNames(teamBoard, 'a'), []);
assert.deepEqual(searchTeamNames(teamBoard, 'ARSENAL'), ['Arsenal']);
assert.deepEqual(searchTeamNames(teamBoard, 'ar'), ['Aris Thessaloniki', 'Arsenal', 'Charlton Athletic']);
assert.deepEqual(searchTeamNames(teamBoard, 'chelsea'), ['Chelsea']);

const now = 2_000_000;
assert.equal(isUpcoming({ live: false, kickoff: now + 60 }, now), true);
assert.equal(isUpcoming({ live: false, kickoff: now - 14 * 60 }, now), true);
assert.equal(isUpcoming({ live: false, kickoff: now - 16 * 60 }, now), false);
assert.equal(isUpcoming({ live: true, kickoff: now - 60 }, now), false);
assert.equal(isUpcoming({ live: false, kickoff: 0 }, now), true);
assert.equal(countdownLabel(now + 65, now), '1m 05s');
assert.equal(countdownLabel(now - 1, now), 'NOW');
assert.equal(countdownLabel(0, now), 'TBD');
assert.equal(startedLabel(now - 90, now), '1m ago');
assert.equal(sportLabel('american-football'), 'American Football');

const texasTechTcu = { state: 'pre', date: Date.parse('2026-11-27T01:00:00.000Z') };
assert.equal(
  providerMayMarkLive(texasTechTcu, Date.parse('2026-11-26T02:00:00.000Z')),
  false,
  'a provider cannot mark Texas Tech vs TCU live a day before its ESPN date',
);
assert.equal(providerMayMarkLive(texasTechTcu, texasTechTcu.date), true);
assert.equal(
  providerMayMarkLive(texasTechTcu, texasTechTcu.date + 60_000),
  true,
  'a provider may still notice a start before ESPN changes its state',
);

console.log('TV model checks passed: 25/25');
