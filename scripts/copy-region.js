import { cpSync, existsSync, mkdirSync, rmSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const regionId = process.argv[2] ?? 'alps';

const src = join(root, 'data', 'regions', regionId);
const dest = join(root, 'apps', 'web', 'public', 'cache', 'regions', regionId);

if (!existsSync(join(src, 'manifest.json'))) {
  console.error(`Region "${regionId}" missing. Run: pnpm demo-alps`);
  process.exit(1);
}

rmSync(dest, { recursive: true, force: true });
mkdirSync(join(root, 'apps', 'web', 'public', 'cache', 'regions'), { recursive: true });
cpSync(src, dest, { recursive: true });

const count = readdirSync(dest, { recursive: true }).filter((f) => String(f).endsWith('.chunk')).length;
console.log(`Copied region "${regionId}" to ${dest} (${count} tiles)`);
