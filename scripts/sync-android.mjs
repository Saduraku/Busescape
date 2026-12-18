// Copies the production web build into the Android app's assets.
import { cpSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// fileURLToPath (not URL.pathname): handles spaces/percent-escapes and Windows drive letters.
const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');
const target = join(root, 'android/app/src/main/assets/www');
if (!existsSync(join(dist, 'index.html'))) {
  console.error('dist/ missing: run `npm run build` first');
  process.exit(1);
}
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
cpSync(dist, target, { recursive: true, filter: (src) => !/showcase/.test(src) });
console.log('synced', dist, '->', target);
