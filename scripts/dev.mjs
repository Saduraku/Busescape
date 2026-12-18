// Dev server with live rebuild: http://localhost:8080
import { context } from 'esbuild';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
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
const { host } = await ctx.serve({ servedir: join(root, 'web'), port });
console.log(`dev server on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
