// Dev server with live rebuild: http://localhost:8080
import { context } from 'esbuild';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// fileURLToPath (not URL.pathname): handles spaces/percent-escapes and Windows drive letters.
const root = fileURLToPath(new URL('..', import.meta.url));
const entries = [{ in: 'src/main.ts', out: 'game' }];
if (existsSync(join(root, 'src/showcase.ts'))) entries.push({ in: 'src/showcase.ts', out: 'showcase' });

const ctx = await context({
  absWorkingDir: root,
  entryPoints: entries,
  outdir: join(root, 'web'),
  write: false,
  bundle: true,
  format: 'iife',
  target: ['es2020'],
  sourcemap: 'inline',
});
await ctx.watch();
const port = Number(process.env.PORT || 8080);
const served = await ctx.serve({ servedir: join(root, 'web'), port });
// esbuild >= 0.25 reports `hosts` (an array) instead of `host`.
const host = served.host ?? served.hosts?.[0];
console.log(`dev server on http://${!host || host === '0.0.0.0' ? 'localhost' : host}:${served.port ?? port}`);
