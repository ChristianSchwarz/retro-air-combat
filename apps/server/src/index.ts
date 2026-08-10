import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { mkdir, readdir, readFile, writeFile, cp } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  importRegion,
  ImportProgress,
  RegionImportOptions,
} from '@retro/pipeline';
import { RegionBounds, MANIFEST_FILENAME } from '@retro/shared';

const rootDir = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const regionsDir = join(rootDir, 'data', 'regions');
const publicRegionsDir = join(rootDir, 'apps', 'web', 'public', 'cache', 'regions');
const uploadsDir = join(rootDir, 'data', 'uploads');

async function publishRegionToWeb(regionId: string): Promise<void> {
  const src = join(regionsDir, regionId);
  const dest = join(publicRegionsDir, regionId);
  await mkdir(publicRegionsDir, { recursive: true });
  await cp(src, dest, { recursive: true, force: true });
}

interface ImportJob {
  id: string;
  status: ImportProgress;
  promise: Promise<void>;
}

const jobs = new Map<string, ImportJob>();

const app = new Hono();
app.use('*', cors());

app.get('/api/regions', async (c) => {
  await mkdir(regionsDir, { recursive: true });
  const dirs = await readdir(regionsDir, { withFileTypes: true });
  const regions: Array<{ id: string; name?: string; bounds?: RegionBounds }> = [];

  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    try {
      const manifest = JSON.parse(
        await readFile(join(regionsDir, d.name, MANIFEST_FILENAME), 'utf-8'),
      );
      regions.push({
        id: d.name,
        name: manifest.regionName,
        bounds: manifest.bounds,
      });
    } catch {
      // skip invalid
    }
  }
  return c.json(regions);
});

app.get('/api/regions/:id/status', async (c) => {
  const regionId = c.req.param('id');
  const job = jobs.get(regionId);
  if (job) return c.json(job.status);

  // Job finished (or server restarted): only report done if the region cache exists.
  try {
    await readFile(join(regionsDir, regionId, MANIFEST_FILENAME), 'utf-8');
    return c.json({ stage: 'done', progress: 1, regionId } satisfies ImportProgress);
  } catch {
    return c.json({
      stage: 'error',
      progress: 0,
      error: 'Import job not found — restart import',
      regionId,
    } satisfies ImportProgress);
  }
});

app.post('/api/regions/import', async (c) => {
  const body = await c.req.json<{
    bounds: RegionBounds;
    maxLod?: number;
    name?: string;
    demPath?: string;
    osmPath?: string;
  }>();

  const regionId = crypto.randomUUID().slice(0, 8);
  const outDir = join(regionsDir, regionId);

  const job: ImportJob = {
    id: regionId,
    status: { stage: 'queued', progress: 0, regionId },
    promise: Promise.resolve(),
  };
  jobs.set(regionId, job);

  const options: RegionImportOptions = {
    bounds: body.bounds,
    outDir,
    regionId,
    regionName: body.name,
    maxLod: body.maxLod,
    demPath: body.demPath,
    osmPath: body.osmPath,
    onProgress: (p) => {
      // Pipeline reports "done" before tiles are copied into the web public cache.
      // Keep the job non-done until publishRegionToWeb finishes below.
      if (p.stage === 'done') {
        job.status = {
          stage: 'building_tiles',
          progress: 0.98,
          message: 'Publishing region cache…',
          regionId,
        };
        return;
      }
      job.status = { ...p, regionId };
    },
  };

  job.promise = importRegion(options)
    .then(async () => {
      job.status = {
        stage: 'building_tiles',
        progress: 0.99,
        message: 'Publishing region cache…',
        regionId,
      };
      await publishRegionToWeb(regionId);
      job.status = { stage: 'done', progress: 1, regionId };
    })
    .catch((err: Error) => {
      job.status = { stage: 'error', progress: 0, error: err.message, regionId };
    });

  return c.json({ regionId, status: job.status });
});

app.post('/api/regions/upload', async (c) => {
  await mkdir(uploadsDir, { recursive: true });
  const form = await c.req.parseBody();
  const file = form['file'];
  if (!file || typeof file === 'string') {
    return c.json({ error: 'No file provided' }, 400);
  }
  const blob = file as File;
  const buffer = Buffer.from(await blob.arrayBuffer());
  const filename = `${Date.now()}-${blob.name}`;
  const path = join(uploadsDir, filename);
  await writeFile(path, buffer);
  return c.json({ path });
});

app.get('/cache/regions/:regionId/*', async (c) => {
  const regionId = c.req.param('regionId');
  const subpath = c.req.path.replace(`/cache/regions/${regionId}/`, '');
  const filePath = join(regionsDir, regionId, subpath);
  try {
    const buf = await readFile(filePath);
    const ext = subpath.split('.').pop();
    const type =
      ext === 'json' ? 'application/json' :
      ext === 'chunk' ? 'application/octet-stream' :
      'application/octet-stream';
    return c.body(buf, 200, { 'Content-Type': type });
  } catch {
    return c.notFound();
  }
});

app.get('/cache/earth/*', async (c) => {
  const earthDir = join(rootDir, 'data', 'earth');
  const subpath = c.req.path.replace('/cache/earth/', '');
  try {
    const buf = await readFile(join(earthDir, subpath));
    const ext = subpath.split('.').pop();
    const type = ext === 'json' ? 'application/json' : 'application/octet-stream';
    return c.body(buf, 200, { 'Content-Type': type });
  } catch {
    return c.notFound();
  }
});

const port = 3001;
console.log(`Region import server on http://localhost:${port}`);
serve({ fetch: app.fetch, port });
