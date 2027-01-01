import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';

export function stageMobileServer(root) {
  const android = join(root, 'android');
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
  return mobileDir;
}
