// The selected match must stay on the station that carries that match.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
import { isNamedBroadcast, preferNamedBroadcasts } from '../lib/server/sources/broadcast.ts';

const feeds = [
  'TSN3 (mirror player)',
  'ESPN USA (mirror player)',
  'TSN1',
  'ESPN USA',
];
const selected = preferNamedBroadcasts(feeds, ['ESPN', 'Disney+'], (feed) => feed);
assert.deepEqual(selected, ['ESPN USA (mirror player)', 'ESPN USA']);
assert.ok(isNamedBroadcast('ESPN USA', ['ESPN']));
assert.ok(isNamedBroadcast('ESPN2 USA', ['ESPN2']));
assert.ok(!isNamedBroadcast('ESPN2 USA', ['ESPN']));
assert.ok(!isNamedBroadcast('ESPN+ USA', ['ESPN']));
assert.ok(!isNamedBroadcast('TSN3', ['ESPN']));
assert.deepEqual(
  preferNamedBroadcasts(feeds, ['ABC'], (feed) => feed),
  feeds,
  'an unfamiliar station naming convention does not remove every door',
);
assert.deepEqual(preferNamedBroadcasts(feeds, [], (feed) => feed), feeds);
const foxFeeds = ['FOX USA', 'FOX Deportes (mirror player)', 'FOX Deportes', 'Event SD Stream'];
assert.deepEqual(
  preferNamedBroadcasts(foxFeeds, ['FOX'], (feed) => feed),
  ['FOX USA'],
  'FOX Deportes never displaces the English FOX station',
);
assert.deepEqual(
  preferNamedBroadcasts(['FOX Deportes'], ['FOX'], (feed) => feed),
  ['FOX Deportes'],
  'a Spanish station remains available when it is the only named option',
);

// Load the real comparator without its unrelated ESPN request dependencies.
const require = createRequire(import.meta.url);
const compiled = ts.transpileModule(await readFile(new URL('../lib/espn.ts', import.meta.url), 'utf8'), {
  compilerOptions: { esModuleInterop: true, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const module = { exports: {} };
const context = vm.createContext({
  exports: module.exports,
  module,
  require: (id) => id.startsWith('@/') ? {} : require(id),
});
vm.runInContext(compiled, context, { filename: 'espn.ts' });
const { sameTeam } = module.exports;
assert.ok(sameTeam('Alavés', 'Alaves'), 'accented and plain spellings remain the same exact team');
assert.ok(!sameTeam('Alavés', 'Almería'), 'accent folding does not turn different teams into a match');
assert.ok(sameTeam('Vitória de Guimaraes', 'Vitoria Guimaraes'), 'generic club words do not block an exact team');
assert.ok(!sameTeam('Real Madrid', 'Real Sociedad'), 'generic club words still cannot pair different teams');
assert.ok(sameTeam('Paris Saint-Germain', 'PSG'), 'the PSG acronym names Paris Saint-Germain');
assert.ok(sameTeam('PSG', 'Paris Saint-Germain'), 'the PSG alias works in either board order');
assert.ok(sameTeam('France Ligue 1 — PSG', 'Paris Saint-Germain'), 'a league prefix does not hide the exact team');
assert.ok(sameTeam('Georgia Bulldogs', 'University of Georgia'), 'the SEC Championship school name matches its ESPN name');
assert.ok(sameTeam('University of Georgia', 'Georgia Bulldogs'), 'the university alias works in either board order');
assert.ok(sameTeam('Texas Longhorns', 'University of Texas'), 'a university alias matches the school plus its mascot');
assert.ok(!sameTeam('University of Georgia', 'Georgia Tech Yellow Jackets'), 'a university alias does not pair different Georgia schools');
assert.ok(!sameTeam('University of Texas', 'Texas A&M Aggies'), 'a university alias does not pair different Texas schools');
assert.ok(sameTeam('Tenne Ssee Titans', 'Tennessee Titans'), 'an accidental space inside a team word does not hide its other providers');
assert.ok(!sameTeam('New York Giants', 'New York Jets'), 'compact matching still distinguishes different teams');

console.log('source matching checks passed: 24/24');
