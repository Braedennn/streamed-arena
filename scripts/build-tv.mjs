// Builds the TV app: Streamed Arena TV.
//
// The TV app is the same app - the same server bundle, the same scrapers -
// in a shell of its own that serves the TV pages. Building it reuses the
// standalone build on disk and packages a second executable from it, with
// the TV entry in place of the desktop one.

import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

const packOnly = process.argv.includes('--pack-only');
const standaloneDir = join(root, '.next-standalone', 'standalone');

if (packOnly) {
  if (!existsSync(join(standaloneDir, 'server.js'))) {
    throw new Error('--pack-only needs an existing standalone build in .next-standalone');
  }
  console.log('[1/3] Reusing the standalone build on disk (--pack-only)');
} else {
  console.log('[1/3] Building standalone Next.js server...');
  const buildMedia = join(root, '.next', 'build-media');
  const buildTemp = join(root, '.next', 'build-temp');
  mkdirSync(buildMedia, { recursive: true });
  mkdirSync(buildTemp, { recursive: true });
  execFileSync(process.execPath, [join(root, 'node_modules', 'next', 'dist', 'bin', 'next'), 'build'], {
    cwd: root,
    env: {
      ...process.env,
      BUILD_STANDALONE: '1',
      NODE_ENV: 'production',
      ARENA_MEDIA_CACHE: process.env.ARENA_MEDIA_CACHE || buildMedia,
      TEMP: buildTemp,
      TMP: buildTemp,
      TMPDIR: buildTemp,
    },
    stdio: 'inherit',
  });
}

console.log('[2/3] Copying client assets into standalone bundle...');
cpSync(join(root, '.next-standalone', 'static'), join(standaloneDir, '.next-standalone', 'static'), {
  recursive: true,
});

const runtimeCache = join(standaloneDir, '.next-standalone', 'cache');
if (existsSync(runtimeCache)) {
  rmSync(runtimeCache, { recursive: true, force: true });
}

if (process.argv.includes('--server-only')) {
  console.log('[3/3] Standalone server bundle is ready (--server-only)');
} else {
console.log('[3/3] Packaging the TV executable...');
const packagerModule = require('@electron/packager');
const packager = packagerModule.packager ?? packagerModule.default ?? packagerModule;
const electronVersion = require('electron/package.json').version;

// The project's own manifest is never changed: a killed build cannot leave
// the desktop entry replaced by the TV one. The packager copies it into each
// output, and only that packaged copy is pointed at the TV shell.
const appPaths = await packager({
  dir: root,
  out: join(root, 'release'),
  name: 'Streamed Arena TV',
  platform: 'win32',
  arch: 'x64',
  electron: electronVersion,
  overwrite: true,
  icon: join(root, 'electron', 'icon.ico'),
  appBundleId: 'com.streamed.arena.tv',
  appCopyright: 'TotallyNoire',
  win32metadata: {
    CompanyName: 'TotallyNoire',
    FileDescription: 'Streamed Arena TV — live sports on the big screen',
    ProductName: 'Streamed Arena TV',
    OriginalFilename: 'Streamed Arena TV.exe',
  },
  asar: false,
  ignore: (filePath) => {
    const rel = filePath.replace(/^\//, '').replace(/\\/g, '/');
    if (rel === 'package.json' || rel === '') return false;
    if (rel === 'electron' || rel.startsWith('electron/')) return false;
    if (rel === '.next-standalone') return false;
    if (/^\.next-standalone\/standalone\/(personal-sources|mirror-schedule)\.json$/.test(rel)) return true;
    if (rel.startsWith('.next-standalone/')) return !rel.startsWith('.next-standalone/standalone');
    return true;
  },
});

for (const appPath of appPaths) {
  const manifestPath = join(appPath, 'resources', 'app', 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.main = 'electron/tv-main.cjs';
  manifest.productName = 'Streamed Arena TV';
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

console.log('DONE');
for (const appPath of appPaths) {
  console.log('  ' + appPath);
}
}
