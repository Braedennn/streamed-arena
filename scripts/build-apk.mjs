// Builds the standalone Android TV app, including its on-device Node server.
import { execFileSync, execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const android = join(root, 'android');
if (!existsSync(android)) throw new Error('Android project is missing. Run npx cap add android first.');

const gradleHome = process.env.GRADLE_USER_HOME || join(root, '.gradle');
const nodeVersion = '24.20.0-0';
const nodeSha256 = 'f5ffbaf4f2679fa9180b0758c637c2f8fc8828300f95129badf213a028fb37bb';
const nodeUrl = `https://github.com/digidem/nodejs-mobile/releases/download/v${nodeVersion}/nodejs-mobile-android-${nodeVersion}.zip`;
const downloads = join(gradleHome, 'downloads');
const nodeArchive = join(downloads, `nodejs-mobile-android-${nodeVersion}.zip`);
const checksum = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
mkdirSync(downloads, { recursive: true });
if (!existsSync(nodeArchive) || checksum(nodeArchive) !== nodeSha256) {
  console.log(`Downloading Node.js ${nodeVersion} for Android...`);
  const response = await fetch(nodeUrl);
  if (!response.ok) throw new Error(`Node.js download failed: HTTP ${response.status}`);
  writeFileSync(nodeArchive, Buffer.from(await response.arrayBuffer()));
}
if (checksum(nodeArchive) !== nodeSha256) throw new Error('Node.js for Android checksum verification failed.');

// Plugin 0.3.0 supports overriding the runtime URL and checksum, but keeps its
// original cache name. Seed that cache and force extraction of the pinned build.
const pluginCache = join(gradleHome, 'caches', 'capawesome-capacitor-nodejs');
const pluginCacheName = 'nodejs-mobile-v24.5.0-capawesome.1-android';
mkdirSync(pluginCache, { recursive: true });
copyFileSync(nodeArchive, join(pluginCache, `${pluginCacheName}.zip`));
rmSync(join(pluginCache, pluginCacheName), { recursive: true, force: true });

// Build the same production routes and scrapers as the desktop app. Android
// uses unoptimized images because the Windows sharp binary cannot run there.
execFileSync(process.execPath, [join(root, 'scripts', 'build-tv.mjs'), '--server-only'], {
  cwd: root,
  env: { ...process.env, ANDROID_SERVER: '1' },
  stdio: 'inherit',
});

const standalone = join(root, '.next-standalone', 'standalone');
const mobileDir = join(root, '.next-mobile');
const nodeProject = join(mobileDir, 'nodejs-project');
rmSync(mobileDir, { recursive: true, force: true });
mkdirSync(nodeProject, { recursive: true });

cpSync(standalone, nodeProject, {
  recursive: true,
  filter: (source) => {
    const relative = source.slice(standalone.length).replaceAll(sep, '/');
    if (relative === '/personal-sources.json' || relative === '/mirror-schedule.json') return false;
    if (relative.startsWith('/electron')) return false;
    if (relative.startsWith('/node_modules/@img')) return false;
    if (relative.startsWith('/node_modules/sharp')) return false;
    if (relative.startsWith('/node_modules/@next/swc-')) return false;
    return true;
  },
});
copyFileSync(join(android, 'server', 'bootstrap.cjs'), join(nodeProject, 'bootstrap.cjs'));
const manifestPath = join(nodeProject, 'package.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
manifest.main = 'bootstrap.cjs';
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

const publicDir = join(root, 'public');
if (existsSync(publicDir)) cpSync(publicDir, join(nodeProject, 'public'), { recursive: true });
copyFileSync(join(android, 'server', 'loading.html'), join(mobileDir, 'index.html'));

// Capacitor copies the loading page to assets/public and the complete server
// to assets/public/nodejs-project, where its Node plugin expects to find it.
rmSync(join(android, 'app', 'src', 'main', 'assets', 'nodejs-project'), { recursive: true, force: true });
const capacitor = join(root, 'node_modules', '@capacitor', 'cli', 'bin', 'capacitor');
execFileSync(process.execPath, [capacitor, 'sync', 'android'], { cwd: root, stdio: 'inherit' });

const projectSdk = join(root, '.android-sdk');
const standardSdk = process.platform === 'win32'
  ? join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk')
  : join(process.env.HOME ?? '', process.platform === 'darwin' ? 'Library/Android/sdk' : 'Android/Sdk');
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT
  || (existsSync(projectSdk) ? projectSdk : standardSdk);
if (!existsSync(join(sdk, 'platforms'))) {
  throw new Error(`Android SDK platforms were not found at ${sdk}. Set ANDROID_HOME or install the project-local SDK.`);
}
const windows = process.platform === 'win32';
const gradlew = join(android, windows ? 'gradlew.bat' : 'gradlew');
const options = {
  cwd: android,
  env: { ...process.env, ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk, GRADLE_USER_HOME: gradleHome },
  stdio: 'inherit',
};
if (windows) execSync(`call "${gradlew}" assembleDebug`, options);
else execFileSync(gradlew, ['assembleDebug'], options);

const built = join(android, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
const output = join(root, 'release', 'Streamed-Arena-TV.apk');
mkdirSync(dirname(output), { recursive: true });
copyFileSync(built, output);
console.log(`APK: ${output}`);
