// Checks the number the board puts on a card.
//
// The number has to mean one thing: the feeds the app has seen answer. It
// used to mean "what the providers publish", and a card could say "12 feeds"
// over a match that played nothing - which is the bug this number was.
//
// This compiles the count and checks it:
//   - a feed that answered is counted
//   - a door that did not answer is not counted
//   - the same feed through the site and its mirror is counted once
//   - the same feed through two of the app's own paths is counted once
//   - a feed published on a page is counted as the feed of that page
//   - the sharpness of a feed is read from its quality
//
// Run with: node scripts/count-check.mjs

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Module from 'node:module';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const OUT = mkdtempSync(join(tmpdir(), 'arena-count-check-'));

const results = [];
function check(name, condition, detail = '') {
  results.push({ name, pass: Boolean(condition), detail });
}

// --- compile the count -----------------------------------------------------
const tsconfigPath = join(OUT, 'tsconfig.check.json');
writeFileSync(
  tsconfigPath,
  JSON.stringify(
    {
      extends: join(ROOT, 'tsconfig.json'),
      compilerOptions: {
        noEmit: false,
        outDir: OUT,
        module: 'commonjs',
        moduleResolution: 'node',
        esModuleInterop: true,
        skipLibCheck: true,
        strict: true,
        declaration: false,
        incremental: false,
        isolatedModules: false,
        jsx: 'preserve',
        lib: ['es2022', 'dom', 'dom.iterable'],
      },
      files: [join(ROOT, 'lib', 'server', 'sources', 'verified.ts')],
    },
    null,
    2,
  ),
);
try {
  execFileSync(
    process.execPath,
    [join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', tsconfigPath],
    { cwd: ROOT, stdio: 'pipe' },
  );
} catch (error) {
  console.error(`${error.stdout ?? ''}${error.stderr ?? ''}`);
  console.error('count-check: the count did not compile');
  process.exit(1);
}

// The compiled output keeps the "@/..." path alias; point it at the output.
const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function patched(request, ...rest) {
  const target = request.startsWith('@/')
    ? join(OUT, request.slice(2).replace(/\.ts$/, '.js'))
    : request;
  return resolveFilename.call(this, target, ...rest);
};

const compiled = join(OUT, 'lib', 'server', 'sources', 'verified.js');
const { verifiedOf, isHdQuality, feedKey } = await import(pathToFileURL(compiled).href);

// --- fixtures ---------------------------------------------------------------

/** A door the app resolved: a playlist, a quality, and whether it answered. */
function door(manifestUrl, quality, alive) {
  return { manifestUrl, quality, alive };
}

/** A feed of a provider: measured or not, and the page it came from. */
function feed(manifestUrl, quality, unmeasured, identity, details = {}) {
  return { quality, unmeasured, candidate: { manifestUrl, identity, ...details } };
}

const SITE = 'https://strmfree.st/live/game-1080p/index.m3u8';
const MIRROR = 'https://streamfree.top/live/game-1080p/index.m3u8';
const CDN = 'https://vishnu.indianservers.st/live/abc123/index.m3u8';

// 1. One feed that answered is one feed.
let answer = verifiedOf([], [feed(SITE, '1080p', false)]);
check('a feed that answered is counted', answer.count === 1, `${answer.count}`);
check('a feed in 1080p is sharp', answer.hd === true, `${answer.hd}`);

// 2. A door that did not answer is not a feed.
answer = verifiedOf([door(SITE, '1080p', false)], []);
check('a door that did not answer is not counted', answer.count === 0, `${answer.count}`);
answer = verifiedOf([], [feed(SITE, '1080p', true)]);
check('a feed that did not answer is not counted', answer.count === 0, `${answer.count}`);

// 3. The same feed through the site and its mirror is one feed.
answer = verifiedOf([door(SITE, '1080p', true), door(MIRROR, '1080p', true)], []);
check('the site and its mirror are one feed', answer.count === 1, `${answer.count}`);

// 4. The same feed through two of the app's own paths is one feed.
answer = verifiedOf([door(SITE, '1080p', true)], [feed(SITE, '1080p', false)]);
check('one feed through two paths is counted once', answer.count === 1, `${answer.count}`);

// 5. Two feeds of one match are two feeds.
answer = verifiedOf(
  [door(SITE, '1080p', true), door(MIRROR, '1080p', true), door(CDN, '540p', true)],
  [],
);
check('two feeds of one match are two feeds', answer.count === 2, `${answer.count}`);
check('the sharpness of a feed is read from its quality', answer.hd === true, `${answer.hd}`);

answer = verifiedOf([door(CDN, '540p', true)], []);
check('a feed in 540p is not sharp', answer.hd === false, `${answer.hd}`);

// 6. A feed published on a page is the feed of that page.
answer = verifiedOf(
  [],
  [
    feed('', '1080p', false, 'https://taifood-blog.asia/embed/nba/2026-11-16/lal-bos'),
    feed('', '540p', false, 'https://taifood-blog.asia/embed/nba/2026-11-16/lal-bos_540p'),
  ],
);
check('two feeds on two pages are two feeds', answer.count === 2, `${answer.count}`);
answer = verifiedOf(
  [],
  [
    feed('', '1080p', false, 'https://taifood-blog.asia/embed/nba/2026-11-16/lal-bos'),
    feed('', '1080p', false, 'https://taifood-blog.asia/embed/nba/2026-11-16/lal-bos'),
  ],
);
check('the same page is one feed', answer.count === 1, `${answer.count}`);

// 7. DaddyLive's two player pages are doors of one channel, not two feeds.
const daddy = {
  providerId: 'api:daddylive',
  eventId: 'daddylive-2026-11-21-1',
  title: 'ESPN',
};
const primary = feed(
  'https://edge.example/premium51/index.m3u8?t=one',
  'HD',
  false,
  'https://dembed.st/premiumtv/daddy.php?id=51',
  daddy,
);
const wide = feed(
  'https://cdn.example/ESPN/index.m3u8?token=two',
  'HD',
  false,
  'https://wideiptv.top/player/ESPN',
  { ...daddy, title: 'ESPN (mirror player)' },
);
answer = verifiedOf([], [primary, wide]);
check('the DaddyLive player doors are one feed', answer.count === 1, `${answer.count}`);
const otherChannel = feed(
  'https://cdn.example/ESPN2/index.m3u8?token=three',
  'HD',
  false,
  'https://wideiptv.top/player/ESPN2',
  { ...daddy, title: 'ESPN 2 (mirror player)' },
);
answer = verifiedOf([], [primary, wide, otherChannel]);
check('another DaddyLive channel is still another feed', answer.count === 2, `${answer.count}`);

// 8. Nothing answered means nothing - and the board says "looking", never
//    "0 feeds", so the count itself has to be empty.
answer = verifiedOf([door(SITE, '1080p', false)], [feed(SITE, '1080p', true)]);
check('nothing answered is no feeds', answer.count === 0, `${answer.count}`);

// 9. The words a provider uses for a quality are read as well.
check('HD is sharp', isHdQuality('HD') === true);
check('FHD is sharp', isHdQuality('FHD') === true);
check('SD is not sharp', isHdQuality('SD') === false);
check('720p is sharp', isHdQuality('720p') === true);
check('540p is not sharp', isHdQuality('540p') === false);

// 10. The name of a feed is the tail of its address.
check(
  'the name of a feed is the tail of its address',
  feedKey(SITE, '') === 'game-1080p',
  feedKey(SITE, ''),
);
check('a page names its feed', feedKey('', 'https://example.test/embed/x') === 'https://example.test/embed/x');

// --- report -----------------------------------------------------------------
const failed = results.filter((result) => !result.pass);
for (const result of results) {
  console.log(`${result.pass ? 'ok  ' : 'FAIL'} ${result.name}${result.pass ? '' : ` — ${result.detail}`}`);
}
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
rmSync(OUT, { recursive: true, force: true });
process.exit(failed.length === 0 ? 0 : 1);
