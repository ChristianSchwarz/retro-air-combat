import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'cache');
const dest = join(root, 'apps/web/public/cache');

if (!existsSync(src)) {
  console.warn('No cache/ directory found. Run: pnpm pipeline demo --out cache');
  process.exit(0);
}

rmSync(dest, { recursive: true, force: true });
mkdirSync(join(root, 'apps/web/public'), { recursive: true });
cpSync(src, dest, { recursive: true });
console.log(`Copied cache to ${dest}`);
