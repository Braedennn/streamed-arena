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

console.log('source matching checks passed: 15/15');
