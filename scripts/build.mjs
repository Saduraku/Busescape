// Production build: bundles TypeScript into classic IIFE scripts (loadable from file://,
// which is what the Android WebView uses) and copies static files into dist/.
import { build } from 'esbuild';
import { cpSync, mkdirSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// fileURLToPath (not URL.pathname): handles spaces/percent-escapes and Windows drive letters.
const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');
const dev = process.argv.includes('--dev');

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const entries = [{ in: 'src/main.ts', out: 'game' }];
if (existsSync(join(root, 'src/showcase.ts'))) entries.push({ in: 'src/showcase.ts', out: 'showcase' });

await build({
  absWorkingDir: root,
  entryPoints: entries.map((e) => ({ in: e.in, out: e.out })),
  outdir: dist,
  bundle: true,
  format: 'iife',
  target: ['es2020', 'chrome80'],
  minify: !dev,
  sourcemap: dev ? 'inline' : false,
  legalComments: 'none',
  logLevel: 'info',
});

for (const f of readdirSync(join(root, 'web'))) cpSync(join(root, 'web', f), join(dist, f), { recursive: true });
console.log('built ->', dist);
