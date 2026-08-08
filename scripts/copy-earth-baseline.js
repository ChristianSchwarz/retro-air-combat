import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'data', 'earth');
const dest = join(root, 'apps', 'web', 'public', 'cache', 'earth');

if (!existsSync(join(src, 'manifest.json'))) {
  console.error('Earth baseline missing. Run: pnpm earth-baseline');
  process.exit(1);
}

rmSync(dest, { recursive: true, force: true });
mkdirSync(join(root, 'apps', 'web', 'public', 'cache'), { recursive: true });
cpSync(src, dest, { recursive: true });

const { readdirSync } = await import('node:fs');
const count = readdirSync(dest, { recursive: true }).filter((f) => String(f).endsWith('.chunk')).length;
console.log(`Copied Earth baseline to ${dest} (${count} tiles)`);
