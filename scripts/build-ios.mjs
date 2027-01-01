import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stageMobileServer } from './mobile-server.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
function node(script, ...args) {
  execFileSync(process.execPath, [join(root, script), ...args], {
    cwd: root, stdio: 'inherit', env: { ...process.env, ANDROID_SERVER: '1' },
  });
}
node('scripts/build-tv.mjs', '--server-only');
const mobile = stageMobileServer(root);
writeFileSync(join(mobile, 'nodejs-project', 'phone.flag'), 'phone');
copyFileSync(join(root, 'ios', 'loading.html'), join(mobile, 'index.html'));
node('node_modules/@capacitor/cli/bin/capacitor', 'sync', 'ios');
const file = join(root, 'ios/App/App/capacitor.config.json');
const config = JSON.parse(readFileSync(file, 'utf8'));
if (!config.packageClassList?.includes('NodejsPlugin')) throw Error('NodejsPlugin missing from iOS bridge');
config.appName = 'Streamed Arena';
config.ios = { ...config.ios, appendUserAgent: 'ArenaIOS', contentInset: 'never' };
writeFileSync(file, JSON.stringify(config, null, 2));
